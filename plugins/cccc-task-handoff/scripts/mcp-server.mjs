#!/usr/bin/env node
/**
 * Zero-dependency MCP (Model Context Protocol) stdio server plugin for cccc-task-handoff.
 * Exposes read/write out-of-session task checkpoint tools to any MCP-compatible client
 * (Magpie MCP Hub, Codex, Pi, Claude Code, Antigravity, etc.).
 *
 * Environment variables:
 *   CCCC_HANDOFF_STORE  - Out-of-session handoff root directory (default: ./.cccc-handoffs)
 *   CCCC_URL            - Local CCCC Web API URL (default: http://127.0.0.1:8848)
 *   CCCC_ACCESS_TOKEN   - Optional Bearer token for CCCC Web API
 *   CCCC_GROUP_ID       - Optional default group ID
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_LIMITS } from "../src/handoff/constants.mjs";
import { loadFromCcccApi, loadFromSourceFile } from "../src/handoff/source.mjs";
import {
  loadFreshSessionRecovery,
  readHandoffStatus,
  rebuildDerivedOutputs,
  runTaskHandoff,
} from "../src/handoff/store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STORE = path.resolve(
  process.env.CCCC_HANDOFF_STORE || path.resolve(__dirname, "..", ".cccc-handoffs"),
);

const SERVER_INFO = {
  name: "cccc-task-handoff",
  version: "1.1.0",
};

const TOOLS = [
  {
    name: "cccc_task_handoff",
    description:
      "Compact public group chat and task state for one CCCC task into an out-of-session atomic checkpoint and handoff summary (default-deny privacy scrubbing; never mutates live sessions).",
    inputSchema: {
      type: "object",
      properties: {
        group_id: { type: "string", description: "Target CCCC group ID (defaults to env CCCC_GROUP_ID)." },
        task_id: { type: "string", description: "Target CCCC task ID (safe identifier)." },
        store_dir: { type: "string", description: "Optional override for handoff store directory." },
        cccc_url: { type: "string", description: "Optional CCCC API base URL (default: http://127.0.0.1:8848)." },
        source_file: { type: "string", description: "Optional offline JSON snapshot file path instead of live API." },
        goal: { type: "string", description: "Optional explicit goal override." },
        next_step: { type: "string", description: "Optional explicit highest-priority next step." },
        decisions: { type: "array", items: { type: "string" } },
        evidence: { type: "array", items: { type: "string" } },
        open_items: { type: "array", items: { type: "string" } },
        progress: { type: "array", items: { type: "string" } },
        max_summary_chars: { type: "integer" },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "cccc_task_resume",
    description:
      "Load a fresh-session recovery brief strictly from the committed atomic checkpoint (requires zero prior chat context).",
    inputSchema: {
      type: "object",
      properties: {
        group_id: { type: "string" },
        task_id: { type: "string" },
        store_dir: { type: "string" },
        format: { type: "string", enum: ["markdown", "json"] },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "cccc_task_handoff_status",
    description: "Inspect checkpoint existence, SHA-256 integrity, and derived output sync status for a CCCC task.",
    inputSchema: {
      type: "object",
      properties: {
        group_id: { type: "string" },
        task_id: { type: "string" },
        store_dir: { type: "string" },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "cccc_task_handoff_rebuild",
    description: "Rebuild derived handoff.json, handoff.md, and history.jsonl directly from checkpoint.json.",
    inputSchema: {
      type: "object",
      properties: {
        group_id: { type: "string" },
        task_id: { type: "string" },
        store_dir: { type: "string" },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
];

function resolveGroupAndStore(args = {}) {
  const groupId = String(args.group_id || process.env.CCCC_GROUP_ID || "").trim();
  const taskId = String(args.task_id || "").trim();
  if (!groupId || !taskId) {
    throw new Error("Both group_id (or env CCCC_GROUP_ID) and task_id are required.");
  }
  const storeDir = args.store_dir ? path.resolve(String(args.store_dir)) : DEFAULT_STORE;
  return { groupId, taskId, storeDir };
}

export async function handleToolCall(name, args = {}) {
  const { groupId, taskId, storeDir } = resolveGroupAndStore(args);

  if (name === "cccc_task_handoff") {
    const limits = {
      maxSummaryChars: args.max_summary_chars,
    };
    const snapshot = args.source_file
      ? loadFromSourceFile(path.resolve(String(args.source_file)))
      : await loadFromCcccApi({
          ccccUrl: args.cccc_url || process.env.CCCC_URL || "http://127.0.0.1:8848",
          groupId,
          taskId,
          maxFetchEvents: DEFAULT_LIMITS.maxInputEvents * 4,
          token: process.env.CCCC_ACCESS_TOKEN || "",
        });
    const result = runTaskHandoff({
      storeDir,
      groupId,
      taskId,
      snapshot,
      explicitOverrides: {
        goal: args.goal,
        nextStep: args.next_step,
        decisions: Array.isArray(args.decisions) ? args.decisions : [],
        evidence: Array.isArray(args.evidence) ? args.evidence : [],
        openItems: Array.isArray(args.open_items) ? args.open_items : [],
        progress: Array.isArray(args.progress) ? args.progress : [],
      },
      limits,
    });
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              action: result.action,
              changed: result.changed,
              group_id: result.group_id,
              task_id: result.task_id,
              revision: result.revision,
              source_fingerprint: result.source_fingerprint,
              next_step: result.record.summary.next_step,
              paths: result.paths,
            },
            null,
            2,
          ),
        },
      ],
    };
  }

  if (name === "cccc_task_resume") {
    const recovered = loadFreshSessionRecovery({ storeDir, groupId, taskId });
    const text =
      args.format === "json"
        ? JSON.stringify(recovered, null, 2)
        : recovered.markdown;
    return { content: [{ type: "text", text }] };
  }

  if (name === "cccc_task_handoff_status") {
    const status = readHandoffStatus({ storeDir, groupId, taskId });
    return { content: [{ type: "text", text: JSON.stringify(status, null, 2) }] };
  }

  if (name === "cccc_task_handoff_rebuild") {
    const rebuilt = rebuildDerivedOutputs({ storeDir, groupId, taskId });
    return { content: [{ type: "text", text: JSON.stringify(rebuilt, null, 2) }] };
  }

  throw new Error(`Unknown tool: ${name}`);
}

export async function handleRpcMessage(msg) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return null;
  const { id, method, params } = msg;
  if (id === undefined) {
    // JSON-RPC notification (e.g. notifications/initialized): no response required.
    return null;
  }
  try {
    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }
    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }
    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    }
    if (method === "tools/call") {
      const toolResult = await handleToolCall(params?.name, params?.arguments || {});
      return { jsonrpc: "2.0", id, result: toolResult };
    }
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (error) {
    if (method === "tools/call") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
        },
      };
    }
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
    };
  }
}

function startStdioServer() {
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", async (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const msg = JSON.parse(trimmed);
        const reply = await handleRpcMessage(msg);
        if (reply) {
          process.stdout.write(`${JSON.stringify(reply)}\n`);
        }
      } catch (error) {
        process.stdout.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: error instanceof Error ? error.message : "Parse error" },
          })}\n`,
        );
      }
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startStdioServer();
}
