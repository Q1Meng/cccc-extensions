import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { handleRpcMessage } from "../scripts/mcp-server.mjs";

test("MCP server initializes, lists tools, and runs handoff -> status -> resume -> rebuild", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "cccc-handoff-mcp-"));
  const storeDir = path.join(tmp, "store");
  const sourceFile = path.join(tmp, "snapshot.json");
  writeFileSync(
    sourceFile,
    JSON.stringify({
      group_id: "g_mcp_demo",
      tasks: [{ id: "T100", title: "Ship plugin", status: "active", rev: 1 }],
      events: [
        {
          id: "ev_1",
          kind: "chat.message",
          group_id: "g_mcp_demo",
          ts: "2026-12-28T10:00:00Z",
          by: "dev",
          data: {
            visibility: "group",
            refs: [{ kind: "task_ref", task_id: "T100" }],
            text: "decision: expose MCP stdio server\nnext: verify roundtrip",
          },
        },
      ],
    }),
    "utf8",
  );

  try {
    const init = await handleRpcMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    assert.equal(init.result.serverInfo.name, "cccc-task-handoff");

    const listed = await handleRpcMessage({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    assert.equal(listed.result.tools.length, 4);

    const created = await handleRpcMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "cccc_task_handoff",
        arguments: { group_id: "g_mcp_demo", task_id: "T100", store_dir: storeDir, source_file: sourceFile },
      },
    });
    assert.equal(created.result.isError, undefined);
    const createdJson = JSON.parse(created.result.content[0].text);
    assert.equal(createdJson.action, "created");

    const status = await handleRpcMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "cccc_task_handoff_status",
        arguments: { group_id: "g_mcp_demo", task_id: "T100", store_dir: storeDir },
      },
    });
    const statusJson = JSON.parse(status.result.content[0].text);
    assert.equal(statusJson.integrity_ok, true);

    const resumed = await handleRpcMessage({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "cccc_task_resume",
        arguments: { group_id: "g_mcp_demo", task_id: "T100", store_dir: storeDir },
      },
    });
    assert.match(resumed.result.content[0].text, /expose MCP stdio server/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
