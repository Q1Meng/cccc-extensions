import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  CHECKPOINT_SCHEMA_VERSION,
  HANDOFF_EVENT_MARKER,
  HANDOFF_GENERATOR,
} from "./constants.mjs";
import { boundInputEvents, canonicalJson, resolveLimits } from "./bounds.mjs";
import {
  assertSafeId,
  filterShareableEvents,
  sanitizeAgentStates,
  sanitizeCoordinationBrief,
  sanitizeTask,
  scrubCredentials,
} from "./privacy.mjs";
import { buildHandoffSummary, renderHandoffMarkdown } from "./summarize.mjs";

const STALE_LOCK_MS = 60_000;

function sha256Hex(content) {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function serializeRecord(record) {
  return `${JSON.stringify(record, null, 2)}\n`;
}

function semanticContentFingerprint(record) {
  return sha256Hex(
    canonicalJson({
      group_id: record.group_id,
      task_id: record.task_id,
      task_status: record.task_status,
      task_rev: record.task_rev,
      assignee: record.assignee,
      handoff_to: record.handoff_to,
      last_event_id: record.last_event_id,
      summary: record.summary,
      limits: record.limits,
    }),
  );
}

export function resolveTaskDir(storeDir, groupId, taskId) {
  const safeGroup = assertSafeId(groupId, "group_id");
  const safeTask = assertSafeId(taskId, "task_id");
  const root = path.resolve(storeDir);
  const taskDir = path.resolve(root, safeGroup, safeTask);
  const rel = path.relative(root, taskDir);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Resolved task handoff path escapes store directory");
  }
  return {
    root,
    taskDir,
    handoffJsonPath: path.join(taskDir, "handoff.json"),
    handoffMdPath: path.join(taskDir, "handoff.md"),
    checkpointPath: path.join(taskDir, "checkpoint.json"),
    historyPath: path.join(taskDir, "history.jsonl"),
    lockPath: path.join(taskDir, ".lock"),
  };
}

function writeAtomic(targetPath, content) {
  mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  try {
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, targetPath);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
}

function readJsonIfExists(filePath) {
  if (!existsSync(filePath)) return null;
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === "EPERM");
  }
}

function tryClearStaleLock(lockPath) {
  try {
    const raw = readFileSync(lockPath, "utf8").trim();
    let pid = 0;
    let createdAtMs = 0;
    if (raw.startsWith("{")) {
      try {
        const meta = JSON.parse(raw);
        const parsedPid = Number(meta?.pid);
        if (Number.isInteger(parsedPid) && parsedPid > 0) {
          pid = parsedPid;
        }
        createdAtMs = Date.parse(String(meta?.created_at || "")) || 0;
      } catch {
        // Malformed/truncated JSON: fall back to lock mtime expiry check below.
      }
    } else if (/^\d+$/.test(raw)) {
      const parsedPid = Number.parseInt(raw, 10);
      if (Number.isInteger(parsedPid) && parsedPid > 0) {
        pid = parsedPid;
      }
    }

    // Live-PID priority: never reclaim a lock while its recorded owner PID is alive,
    // regardless of created_at age; reclaim immediately once the owner PID is gone.
    if (pid > 0) {
      if (isPidAlive(pid)) {
        return false;
      }
      rmSync(lockPath, { force: true });
      return true;
    }

    // Without a valid PID, only reclaim once expired beyond STALE_LOCK_MS.
    const lockTimeMs = createdAtMs > 0 ? createdAtMs : statSync(lockPath).mtimeMs;
    const expired = lockTimeMs > 0 && Date.now() - lockTimeMs > STALE_LOCK_MS;
    if (expired) {
      rmSync(lockPath, { force: true });
      return true;
    }
  } catch {
    // If lock disappeared or is unreadable, let retry determine current state.
  }
  return false;
}

function withTaskLock(lockPath, fn) {
  mkdirSync(path.dirname(lockPath), { recursive: true });
  const payload = `${JSON.stringify({ pid: process.pid, created_at: new Date().toISOString() })}\n`;
  let fd;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fd = openSync(lockPath, "wx");
      writeFileSync(fd, payload, "utf8");
      break;
    } catch (error) {
      if (error && error.code === "EEXIST") {
        if (attempt === 0 && tryClearStaleLock(lockPath)) {
          continue;
        }
        throw new Error(`Handoff store is locked: ${lockPath}`);
      }
      throw error;
    }
  }
  try {
    return fn();
  } finally {
    try {
      if (fd !== undefined) closeSync(fd);
    } finally {
      rmSync(lockPath, { force: true });
    }
  }
}

function appendHistoryOnce(historyPath, entry) {
  if (existsSync(historyPath)) {
    const lines = readFileSync(historyPath, "utf8")
      .split(/\r?\n/)
      .filter(Boolean);
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (
          parsed.revision === entry.revision &&
          parsed.source_fingerprint === entry.source_fingerprint
        ) {
          return false;
        }
      } catch {
        // Ignore malformed trailing line and continue safely.
      }
    }
  }
  appendFileSync(historyPath, `${JSON.stringify(entry)}\n`, "utf8");
  return true;
}

function verifySnapshot(snapshot, safeGroup, safeTask) {
  if (!snapshot || typeof snapshot !== "object") {
    throw new Error(`Corrupted checkpoint snapshot for (${safeGroup}, ${safeTask})`);
  }
  if (snapshot.group_id !== safeGroup || snapshot.task_id !== safeTask) {
    throw new Error(
      `Checkpoint isolation mismatch: expected (${safeGroup}, ${safeTask}), found (${snapshot.group_id}, ${snapshot.task_id})`,
    );
  }
  if (!snapshot.record || typeof snapshot.record !== "object") {
    throw new Error(`Checkpoint snapshot missing embedded handoff record for (${safeGroup}, ${safeTask})`);
  }
  if (snapshot.record.group_id !== safeGroup || snapshot.record.task_id !== safeTask) {
    throw new Error("Embedded handoff record isolation mismatch");
  }
  const serialized = serializeRecord(snapshot.record);
  const actualSha = sha256Hex(serialized);
  if (actualSha !== snapshot.handoff_sha256) {
    throw new Error(
      `Snapshot integrity check failed for (${safeGroup}, ${safeTask}): expected sha256 ${snapshot.handoff_sha256}, got ${actualSha}`,
    );
  }
  const markdown = renderHandoffMarkdown(snapshot.record);
  return { serialized, markdown };
}

function syncDerivedOutputs(paths, snapshot, serialized, markdown) {
  let repaired = false;
  if (
    !existsSync(paths.handoffJsonPath) ||
    sha256Hex(readFileSync(paths.handoffJsonPath, "utf8")) !== snapshot.handoff_sha256
  ) {
    writeAtomic(paths.handoffJsonPath, serialized);
    repaired = true;
  }
  const expectedMdSha = sha256Hex(markdown);
  if (
    !existsSync(paths.handoffMdPath) ||
    sha256Hex(readFileSync(paths.handoffMdPath, "utf8")) !== expectedMdSha
  ) {
    writeAtomic(paths.handoffMdPath, markdown);
    repaired = true;
  }
  const appended = appendHistoryOnce(paths.historyPath, {
    revision: snapshot.revision,
    source_fingerprint: snapshot.source_fingerprint,
    last_event_id: snapshot.last_event_id,
    task_rev: snapshot.task_rev,
    handoff_sha256: snapshot.handoff_sha256,
    committed_at: snapshot.committed_at,
  });
  return repaired || appended;
}

/**
 * Create or update an out-of-session task handoff + checkpoint.
 * - Single atomic commit point: `checkpoint.json` embeds both checkpoint metadata and
 *   the canonical handoff `record`. Derived outputs (`handoff.json`, `handoff.md`,
 *   `history.jsonl`) are written after commit and can always be rebuilt identically
 *   from `checkpoint.json`.
 * - Incremental continuity: inherits bounded, deduplicated decisions/evidence/progress
 *   and prior active next_step from the committed snapshot so incremental updates or
 *   non-chat ledger tails never erase prior decisions/evidence.
 * - Regression guard: rejects older task snapshots whose `task_rev` is strictly less
 *   than the committed checkpoint's `task_rev`.
 */
export function runTaskHandoff({
  storeDir,
  groupId,
  taskId,
  snapshot,
  explicitOverrides = {},
  limits: rawLimits = {},
  failStage = "",
  nowIso,
}) {
  const safeGroup = assertSafeId(groupId, "group_id");
  const safeTask = assertSafeId(taskId, "task_id");
  const limits = resolveLimits(rawLimits);
  const paths = resolveTaskDir(storeDir, safeGroup, safeTask);

  const filteredCounts = {
    private_events_skipped: 0,
    self_generated_skipped: 0,
    non_chat_events_skipped: 0,
    other_group_events_skipped: 0,
    other_task_events_skipped: 0,
    personal_fields_stripped: 0,
    private_states_skipped: 0,
    redacted_credentials: 0,
  };
  const truncationState = {
    input_events_dropped: 0,
    section_items_dropped: 0,
    text_truncated: false,
    summary_budget_trimmed: false,
    truncated_fields: [],
  };

  if (snapshot.group_id && snapshot.group_id !== safeGroup) {
    throw new Error(
      `Group isolation mismatch: requested "${safeGroup}" but source snapshot belongs to "${snapshot.group_id}"`,
    );
  }

  const matchedRawTask = (snapshot.tasks ?? []).find(
    (item) => item && String(item.id ?? "").trim() === safeTask,
  );
  if (!matchedRawTask) {
    throw new Error(`Task "${safeTask}" not found in group "${safeGroup}"`);
  }

  const task = sanitizeTask(matchedRawTask, safeTask, filteredCounts);
  const brief = sanitizeCoordinationBrief(snapshot.coordination, filteredCounts);
  const agentStates = sanitizeAgentStates(snapshot.agent_states, safeTask, filteredCounts);
  const shareableEvents = filterShareableEvents(
    snapshot.events,
    safeGroup,
    safeTask,
    filteredCounts,
  );
  const boundedEvents = boundInputEvents(shareableEvents, limits, truncationState);

  const mergedExplicit = {
    goal: explicitOverrides.goal || snapshot.explicit_handoff?.goal || "",
    nextStep: explicitOverrides.nextStep || snapshot.explicit_handoff?.next_step || "",
    decisions: [
      ...(Array.isArray(snapshot.explicit_handoff?.decisions)
        ? snapshot.explicit_handoff.decisions
        : []),
      ...(Array.isArray(explicitOverrides.decisions) ? explicitOverrides.decisions : []),
    ],
    evidence: [
      ...(Array.isArray(snapshot.explicit_handoff?.evidence)
        ? snapshot.explicit_handoff.evidence
        : []),
      ...(Array.isArray(explicitOverrides.evidence) ? explicitOverrides.evidence : []),
    ],
    openItems: [
      ...(Array.isArray(snapshot.explicit_handoff?.open_items)
        ? snapshot.explicit_handoff.open_items
        : []),
      ...(Array.isArray(explicitOverrides.openItems) ? explicitOverrides.openItems : []),
    ],
    progress: [
      ...(Array.isArray(snapshot.explicit_handoff?.progress)
        ? snapshot.explicit_handoff.progress
        : []),
      ...(Array.isArray(explicitOverrides.progress) ? explicitOverrides.progress : []),
    ],
  };

  // Canonical fingerprint covers only normalized shareable inputs + limits (no wall-clock time).
  const fingerprintInput = {
    group_id: safeGroup,
    task_id: safeTask,
    task: {
      ...task,
      updated_at: undefined,
    },
    brief,
    agent_states: agentStates,
    events: boundedEvents,
    explicit: {
      goal: scrubCredentials(mergedExplicit.goal, null),
      nextStep: scrubCredentials(mergedExplicit.nextStep, null),
      decisions: mergedExplicit.decisions.map((item) => scrubCredentials(item, null)),
      evidence: mergedExplicit.evidence.map((item) => scrubCredentials(item, null)),
      openItems: mergedExplicit.openItems.map((item) => scrubCredentials(item, null)),
      progress: mergedExplicit.progress.map((item) => scrubCredentials(item, null)),
    },
    limits,
  };
  const sourceFingerprint = sha256Hex(canonicalJson(fingerprintInput));

  return withTaskLock(paths.lockPath, () => {
    const existingCheckpoint = readJsonIfExists(paths.checkpointPath);
    let previousRecord = null;
    if (existingCheckpoint) {
      const { serialized, markdown } = verifySnapshot(existingCheckpoint, safeGroup, safeTask);
      previousRecord = existingCheckpoint.record;

      // Prevent stale older task snapshots from regressing a newer committed checkpoint.
      const committedTaskRev = Number(existingCheckpoint.task_rev) || 0;
      const incomingTaskRev = Number(task?.rev) || 0;
      if (committedTaskRev > 0 && incomingTaskRev > 0 && incomingTaskRev < committedTaskRev) {
        throw new Error(
          `Stale task snapshot rejected for (${safeGroup}, ${safeTask}): incoming task_rev=${incomingTaskRev} < committed task_rev=${committedTaskRev}`,
        );
      }

      // Fast-path no-op when normalized incoming inputs are byte-identical to last commit.
      if (existingCheckpoint.source_fingerprint === sourceFingerprint) {
        const derivedRepaired = syncDerivedOutputs(paths, existingCheckpoint, serialized, markdown);
        return {
          action: "noop_unchanged",
          changed: false,
          derived_repaired: derivedRepaired,
          group_id: safeGroup,
          task_id: safeTask,
          revision: existingCheckpoint.revision,
          source_fingerprint: existingCheckpoint.source_fingerprint,
          filtered_counts: filteredCounts,
          paths: {
            handoff_json: paths.handoffJsonPath,
            handoff_md: paths.handoffMdPath,
            checkpoint: paths.checkpointPath,
            history: paths.historyPath,
          },
          checkpoint: existingCheckpoint,
          record: existingCheckpoint.record,
        };
      }
    }

    const nextRevision =
      existingCheckpoint && Number.isFinite(Number(existingCheckpoint.revision))
        ? Number(existingCheckpoint.revision) + 1
        : 1;

    const { record, markdown } = buildHandoffSummary({
      groupId: safeGroup,
      taskId: safeTask,
      task,
      brief,
      agentStates,
      events: boundedEvents,
      previousRecord,
      explicitOverrides: mergedExplicit,
      limits,
      filteredCounts,
      truncationState,
      sourceFingerprint,
      revision: nextRevision,
      sourceKind: snapshot.source_kind || "unknown",
    });

    const contentFingerprint = semanticContentFingerprint(record);

    // Semantic no-op: e.g. ledger tail rolled over with 200 non-chat events (0 matching chat
    // messages) while the carried-forward summary & task metadata remained 100% identical.
    if (existingCheckpoint && previousRecord) {
      const existingContentFp =
        existingCheckpoint.content_fingerprint || semanticContentFingerprint(previousRecord);
      if (existingContentFp === contentFingerprint) {
        const { serialized, markdown: existingMd } = verifySnapshot(
          existingCheckpoint,
          safeGroup,
          safeTask,
        );
        const derivedRepaired = syncDerivedOutputs(paths, existingCheckpoint, serialized, existingMd);
        return {
          action: "noop_unchanged",
          changed: false,
          derived_repaired: derivedRepaired,
          group_id: safeGroup,
          task_id: safeTask,
          revision: existingCheckpoint.revision,
          source_fingerprint: existingCheckpoint.source_fingerprint,
          filtered_counts: filteredCounts,
          paths: {
            handoff_json: paths.handoffJsonPath,
            handoff_md: paths.handoffMdPath,
            checkpoint: paths.checkpointPath,
            history: paths.historyPath,
          },
          checkpoint: existingCheckpoint,
          record: existingCheckpoint.record,
        };
      }
    }

    const handoffJsonText = serializeRecord(record);
    const handoffSha256 = sha256Hex(handoffJsonText);
    const committedAt = nowIso || new Date().toISOString();

    const atomicSnapshot = {
      schema_version: CHECKPOINT_SCHEMA_VERSION,
      generator: HANDOFF_GENERATOR,
      self_marker: HANDOFF_EVENT_MARKER,
      group_id: safeGroup,
      task_id: safeTask,
      revision: nextRevision,
      source_fingerprint: sourceFingerprint,
      content_fingerprint: contentFingerprint,
      idempotency_key: `${safeGroup}:${safeTask}:${sourceFingerprint.slice(0, 24)}`,
      last_event_id: record.last_event_id,
      last_event_ts: record.last_event_ts,
      task_rev: record.task_rev,
      handoff_sha256: handoffSha256,
      handoff_md_sha256: sha256Hex(markdown),
      committed_at: committedAt,
      record,
    };

    if (
      failStage === "before_handoff_rename" ||
      failStage === "before_checkpoint_rename" ||
      failStage === "after_handoff_before_checkpoint"
    ) {
      const stagedTmp = `${paths.checkpointPath}.tmp.injected`;
      mkdirSync(paths.taskDir, { recursive: true });
      writeFileSync(stagedTmp, `${JSON.stringify(atomicSnapshot, null, 2)}\n`, "utf8");
      rmSync(stagedTmp, { force: true });
      throw new Error(`Injected failure at stage: ${failStage}`);
    }

    // Step 1: Single atomic commit point — checkpoint.json (contains full verified snapshot).
    writeAtomic(paths.checkpointPath, `${JSON.stringify(atomicSnapshot, null, 2)}\n`);

    if (failStage === "after_snapshot_before_derived") {
      throw new Error("Injected failure at stage: after_snapshot_before_derived");
    }

    // Step 2: Sync purely derived human/JSON convenience outputs from the committed atomic snapshot.
    syncDerivedOutputs(paths, atomicSnapshot, handoffJsonText, markdown);

    return {
      action: nextRevision === 1 ? "created" : "updated",
      changed: true,
      group_id: safeGroup,
      task_id: safeTask,
      revision: nextRevision,
      source_fingerprint: sourceFingerprint,
      filtered_counts: filteredCounts,
      paths: {
        handoff_json: paths.handoffJsonPath,
        handoff_md: paths.handoffMdPath,
        checkpoint: paths.checkpointPath,
        history: paths.historyPath,
      },
      checkpoint: atomicSnapshot,
      record,
      markdown,
    };
  });
}

/**
 * Rebuild derived outputs (`handoff.json`, `handoff.md`, `history.jsonl`) directly from
 * the single atomic `checkpoint.json` snapshot.
 */
export function rebuildDerivedOutputs({ storeDir, groupId, taskId }) {
  const safeGroup = assertSafeId(groupId, "group_id");
  const safeTask = assertSafeId(taskId, "task_id");
  const paths = resolveTaskDir(storeDir, safeGroup, safeTask);
  return withTaskLock(paths.lockPath, () => {
    if (!existsSync(paths.checkpointPath)) {
      throw new Error(
        `No committed atomic snapshot found for (${safeGroup}, ${safeTask}) in ${paths.taskDir}`,
      );
    }
    const snapshot = JSON.parse(readFileSync(paths.checkpointPath, "utf8"));
    const { serialized, markdown } = verifySnapshot(snapshot, safeGroup, safeTask);
    const repaired = syncDerivedOutputs(paths, snapshot, serialized, markdown);
    return {
      rebuilt: true,
      repaired,
      group_id: safeGroup,
      task_id: safeTask,
      revision: snapshot.revision,
      source_fingerprint: snapshot.source_fingerprint,
      paths: {
        handoff_json: paths.handoffJsonPath,
        handoff_md: paths.handoffMdPath,
        checkpoint: paths.checkpointPath,
        history: paths.historyPath,
      },
    };
  });
}

/**
 * Recover a task strictly from the single atomic `checkpoint.json` snapshot.
 * Requires zero prior conversation history and works even if derived files (`handoff.md`,
 * `handoff.json`) are missing or out of sync.
 */
export function loadFreshSessionRecovery({ storeDir, groupId, taskId }) {
  const safeGroup = assertSafeId(groupId, "group_id");
  const safeTask = assertSafeId(taskId, "task_id");
  const paths = resolveTaskDir(storeDir, safeGroup, safeTask);

  if (!existsSync(paths.checkpointPath)) {
    throw new Error(
      `No committed handoff checkpoint found for (${safeGroup}, ${safeTask}) in ${paths.taskDir}`,
    );
  }

  const snapshot = JSON.parse(readFileSync(paths.checkpointPath, "utf8"));
  const { markdown } = verifySnapshot(snapshot, safeGroup, safeTask);
  const record = snapshot.record;

  return {
    recovered: true,
    group_id: safeGroup,
    task_id: safeTask,
    revision: snapshot.revision,
    source_fingerprint: snapshot.source_fingerprint,
    committed_at: snapshot.committed_at,
    next_step: record.summary.next_step,
    summary: record.summary,
    record,
    checkpoint: snapshot,
    markdown,
  };
}

export function readHandoffStatus({ storeDir, groupId, taskId }) {
  const safeGroup = assertSafeId(groupId, "group_id");
  const safeTask = assertSafeId(taskId, "task_id");
  const paths = resolveTaskDir(storeDir, safeGroup, safeTask);
  const snapshot = readJsonIfExists(paths.checkpointPath);
  let integrityOk = false;
  let derivedInSync = false;
  if (snapshot) {
    try {
      const { markdown } = verifySnapshot(snapshot, safeGroup, safeTask);
      integrityOk = true;
      derivedInSync =
        existsSync(paths.handoffJsonPath) &&
        existsSync(paths.handoffMdPath) &&
        sha256Hex(readFileSync(paths.handoffJsonPath, "utf8")) === snapshot.handoff_sha256 &&
        sha256Hex(readFileSync(paths.handoffMdPath, "utf8")) === sha256Hex(markdown);
    } catch {
      integrityOk = false;
    }
  }
  return {
    exists: Boolean(snapshot),
    integrity_ok: integrityOk,
    derived_in_sync: derivedInSync,
    group_id: safeGroup,
    task_id: safeTask,
    has_handoff_json: existsSync(paths.handoffJsonPath),
    has_handoff_md: existsSync(paths.handoffMdPath),
    checkpoint: snapshot,
    task_dir: paths.taskDir,
  };
}

/**
 * Construct a self-marked CCCC chat/ledger event representing a handoff notice.
 * Subsequent handoff runs ignore this event via `isSelfGeneratedEvent`, preventing loops.
 */
export function buildSelfMarkedNoticeEvent(handoffResult) {
  return {
    id: `handoff_${handoffResult.source_fingerprint.slice(0, 16)}_r${handoffResult.revision}`,
    kind: "chat.message",
    group_id: handoffResult.group_id,
    ts: handoffResult.checkpoint.committed_at,
    by: HANDOFF_GENERATOR,
    data: {
      visibility: "group",
      generated_by: HANDOFF_GENERATOR,
      handoff_marker: true,
      refs: [
        { kind: "task_ref", task_id: handoffResult.task_id },
        { kind: "handoff_self_marker", revision: handoffResult.revision },
      ],
      text: `${HANDOFF_EVENT_MARKER} 任务 ${handoffResult.task_id} 交接检查点已更新 (rev ${handoffResult.revision})`,
    },
  };
}
