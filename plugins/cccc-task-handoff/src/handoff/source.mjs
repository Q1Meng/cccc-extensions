import { readFileSync } from "node:fs";

async function fetchJson(url, token) {
  const headers = { accept: "application/json" };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  const response = await fetch(url, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(10_000),
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`Invalid JSON from CCCC endpoint ${url} (HTTP ${response.status})`);
  }
  if (!response.ok || payload?.ok === false) {
    const message = payload?.error?.message || `HTTP ${response.status}`;
    throw new Error(`CCCC API error from ${url}: ${message}`);
  }
  return payload?.result ?? payload;
}

/**
 * Load task, coordination brief, agent states, and chat history from an existing
 * local CCCC instance (read-only; never mutates or restarts member sessions).
 */
export async function loadFromCcccApi({ ccccUrl, groupId, taskId, maxFetchEvents = 200, token }) {
  const base = String(ccccUrl || "http://127.0.0.1:8848").replace(/\/+$/, "");
  const encodedGroup = encodeURIComponent(groupId);
  const encodedTask = encodeURIComponent(taskId);
  const limit = Math.max(1, Math.min(500, Number(maxFetchEvents) || 200));

  const [contextResult, tasksResult, tailResult] = await Promise.all([
    fetchJson(`${base}/api/v1/groups/${encodedGroup}/context?detail=overview`, token),
    fetchJson(`${base}/api/v1/groups/${encodedGroup}/tasks?task_id=${encodedTask}`, token),
    fetchJson(
      `${base}/api/v1/groups/${encodedGroup}/ledger/tail?kind=chat.message&limit=${limit}`,
      token,
    ),
  ]);

  const tasks = Array.isArray(tasksResult?.tasks)
    ? tasksResult.tasks
    : tasksResult?.task
      ? [tasksResult.task]
      : [];

  return {
    source_kind: "cccc_http_api",
    group_id: groupId,
    coordination: contextResult?.coordination ?? null,
    agent_states: Array.isArray(contextResult?.agent_states) ? contextResult.agent_states : [],
    tasks,
    events: Array.isArray(tailResult?.events) ? tailResult.events : [],
    explicit_handoff: null,
  };
}

/**
 * Load a CCCC-compatible snapshot from a JSON file (used for offline handoff or
 * reproducible synthetic verification).
 */
export function loadFromSourceFile(sourceFilePath) {
  const raw = readFileSync(sourceFilePath, "utf8");
  const doc = JSON.parse(raw);
  if (!doc || typeof doc !== "object") {
    throw new Error(`Source file ${sourceFilePath} must contain a JSON object`);
  }
  return {
    source_kind: "source_file",
    group_id: String(doc.group_id ?? "").trim(),
    coordination: doc.coordination ?? null,
    agent_states: Array.isArray(doc.agent_states) ? doc.agent_states : [],
    tasks: Array.isArray(doc.tasks) ? doc.tasks : doc.task ? [doc.task] : [],
    events: Array.isArray(doc.events) ? doc.events : [],
    explicit_handoff:
      doc.explicit_handoff && typeof doc.explicit_handoff === "object"
        ? doc.explicit_handoff
        : null,
  };
}
