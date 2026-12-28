import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_ROOT = path.resolve(__dirname, "..");
const CLI_PATH = path.join(DEMO_ROOT, "scripts", "task-handoff.mjs");
const FIXTURE_PATH = path.join(DEMO_ROOT, "fixtures", "synthetic-handoff-scenarios.json");

function runCli(args, { cleanEnv = false, extraEnv = {} } = {}) {
  const env = cleanEnv
    ? {
        PATH: process.env.PATH || "",
        SystemRoot: process.env.SystemRoot || "",
        COMSPEC: process.env.COMSPEC || "",
        TEMP: process.env.TEMP || os.tmpdir(),
        TMP: process.env.TMP || os.tmpdir(),
        ...extraEnv,
      }
    : { ...process.env, ...extraEnv };
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: DEMO_ROOT,
    env,
    encoding: "utf8",
  });
}

function collectAllFileTexts(dir) {
  const texts = [];
  if (!existsSync(dir)) return texts;
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      texts.push(...collectAllFileTexts(full));
    } else {
      texts.push({ file: full, content: readFileSync(full, "utf8") });
    }
  }
  return texts;
}

describe("CCCC per-task handoff compaction and fresh-session recovery", () => {
  let tmpDir;
  let storeDir;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "cccc-handoff-test-"));
    storeDir = path.join(tmpDir, "store");
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1 & 2. runs synthetic handoff out-of-session and recovers exact next step in a brand-new child process", () => {
    const handoffProc = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      FIXTURE_PATH,
      "--json",
    ]);
    assert.equal(handoffProc.status, 0, handoffProc.stderr);
    const handoffOut = JSON.parse(handoffProc.stdout);

    assert.equal(handoffOut.action, "created");
    assert.equal(handoffOut.changed, true);
    assert.equal(handoffOut.revision, 1);
    assert.equal(existsSync(handoffOut.paths.handoff_json), true);
    assert.equal(existsSync(handoffOut.paths.handoff_md), true);
    assert.equal(existsSync(handoffOut.paths.checkpoint), true);

    // Verify all 5 required sections are present in the saved out-of-session record.
    const summary = handoffOut.record.summary;
    assert.match(summary.goal, /网关灰度发布与回滚演练/);
    assert.ok(summary.progress.length > 0);
    assert.ok(summary.decisions.some((d) => d.includes("先放量 10% 灰度")));
    assert.ok(summary.evidence.some((e) => e.includes("12/12 冒烟用例通过")));
    assert.ok(summary.open_items.some((o) => o.includes("5xx 告警阈值")));
    assert.equal(summary.next_step, "执行灰度流量切换并核对 5xx 告警阈值");

    // Brand-new child process with stripped environment and NO source-file or old chat context.
    const freshJsonProc = runCli(
      [
        "resume",
        "--group",
        "g_alpha",
        "--task",
        "T101",
        "--store",
        storeDir,
        "--format",
        "json",
      ],
      { cleanEnv: true },
    );
    assert.equal(freshJsonProc.status, 0, freshJsonProc.stderr);
    const recovered = JSON.parse(freshJsonProc.stdout);

    assert.equal(recovered.recovered, true);
    assert.equal(recovered.group_id, "g_alpha");
    assert.equal(recovered.task_id, "T101");
    assert.equal(recovered.revision, 1);
    assert.equal(recovered.source_fingerprint, handoffOut.source_fingerprint);
    assert.equal(recovered.next_step, "执行灰度流量切换并核对 5xx 告警阈值");

    // Also verify human/agent-readable Markdown recovery brief in a fresh process.
    const freshMdProc = runCli(
      ["resume", "--group", "g_alpha", "--task", "T101", "--store", storeDir],
      { cleanEnv: true },
    );
    assert.equal(freshMdProc.status, 0, freshMdProc.stderr);
    assert.match(freshMdProc.stdout, /## 任务目标/);
    assert.match(freshMdProc.stdout, /## 进度与决定/);
    assert.match(freshMdProc.stdout, /## 已验证证据/);
    assert.match(freshMdProc.stdout, /## 未决与阻塞/);
    assert.match(freshMdProc.stdout, /## 下一步（新会话直接执行）/);
    assert.match(freshMdProc.stdout, /执行灰度流量切换并核对 5xx 告警阈值/);
  });

  it("3. survives mid-commit failure without corrupting committed checkpoints and converges identically on retry", () => {
    // Baseline clean store for exact comparison.
    const cleanStore = path.join(tmpDir, "clean-store");
    const cleanRun = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      cleanStore,
      "--source-file",
      FIXTURE_PATH,
      "--json",
    ]);
    assert.equal(cleanRun.status, 0, cleanRun.stderr);
    const cleanResult = JSON.parse(cleanRun.stdout);

    // 3a. Initial commit fails before checkpoint rename -> checkpoint must NOT exist yet.
    const failedFirst = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      FIXTURE_PATH,
      "--fail-stage",
      "before_checkpoint_rename",
      "--json",
    ]);
    assert.notEqual(failedFirst.status, 0);
    assert.match(failedFirst.stderr, /Injected failure/);

    const statusDuringFail = runCli([
      "status",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--json",
    ]);
    assert.equal(statusDuringFail.status, 0);
    assert.equal(JSON.parse(statusDuringFail.stdout).exists, false);

    // Retry succeeds and matches the clean baseline handoff payload byte-for-byte.
    const retriedFirst = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      FIXTURE_PATH,
      "--json",
    ]);
    assert.equal(retriedFirst.status, 0, retriedFirst.stderr);
    const retriedResult = JSON.parse(retriedFirst.stdout);
    assert.equal(retriedResult.revision, cleanResult.revision);
    assert.equal(retriedResult.source_fingerprint, cleanResult.source_fingerprint);
    assert.equal(
      readFileSync(retriedResult.paths.handoff_json, "utf8"),
      readFileSync(cleanResult.paths.handoff_json, "utf8"),
    );

    // 3b. Update to rev 2 fails before checkpoint rename -> rev 1 remains 100% readable!
    const updatedSourcePath = path.join(tmpDir, "source-v2.json");
    const docV2 = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
    docV2.events.push({
      id: "ev_05_v2",
      kind: "chat.message",
      group_id: "g_alpha",
      ts: "2026-12-27T17:15:00Z",
      by: "builder",
      data: {
        visibility: "group",
        refs: [{ kind: "task_ref", task_id: "T101" }],
        text: "下一步：灰度 10% 观察满 15 分钟后提交 reviewer 复核",
      },
    });
    writeFileSync(updatedSourcePath, JSON.stringify(docV2, null, 2), "utf8");

    const failedUpdate = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      updatedSourcePath,
      "--fail-stage",
      "before_checkpoint_rename",
      "--json",
    ]);
    assert.notEqual(failedUpdate.status, 0);

    // Fresh process resume during crash window still recovers intact rev 1!
    const resumeDuringUpdateCrash = runCli(
      ["resume", "--group", "g_alpha", "--task", "T101", "--store", storeDir, "--format", "json"],
      { cleanEnv: true },
    );
    assert.equal(resumeDuringUpdateCrash.status, 0, resumeDuringUpdateCrash.stderr);
    const recoveredV1 = JSON.parse(resumeDuringUpdateCrash.stdout);
    assert.equal(recoveredV1.revision, 1);
    assert.equal(recoveredV1.next_step, "执行灰度流量切换并核对 5xx 告警阈值");

    // Retry commits rev 2 cleanly.
    const retriedUpdate = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      updatedSourcePath,
      "--json",
    ]);
    assert.equal(retriedUpdate.status, 0, retriedUpdate.stderr);
    const v2Result = JSON.parse(retriedUpdate.stdout);
    assert.equal(v2Result.action, "updated");
    assert.equal(v2Result.revision, 2);
    assert.equal(v2Result.record.summary.next_step, "灰度 10% 观察满 15 分钟后提交 reviewer 复核");

    // 3c. Post-snapshot interruption: commit rev 3 into atomic checkpoint.json, fail BEFORE syncing derived files!
    const docV3 = JSON.parse(readFileSync(updatedSourcePath, "utf8"));
    docV3.events.push({
      id: "ev_06_v3",
      kind: "chat.message",
      group_id: "g_alpha",
      ts: "2026-12-27T17:18:00Z",
      by: "builder",
      data: {
        visibility: "group",
        refs: [{ kind: "task_ref", task_id: "T101" }],
        text: "下一步：从原子快照直接恢复并重建派生输出",
      },
    });
    const sourceV3Path = path.join(tmpDir, "source-v3.json");
    writeFileSync(sourceV3Path, JSON.stringify(docV3, null, 2), "utf8");

    const partialPostCommit = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      sourceV3Path,
      "--fail-stage",
      "after_snapshot_before_derived",
      "--json",
    ]);
    assert.notEqual(partialPostCommit.status, 0);

    // Even before derived files sync (or if handoff.md/json were deleted), fresh-process resume recovers rev 3 cleanly from checkpoint.json!
    rmSync(v2Result.paths.handoff_md, { force: true });
    rmSync(v2Result.paths.handoff_json, { force: true });
    const statusDesynced = JSON.parse(
      runCli(["status", "--group", "g_alpha", "--task", "T101", "--store", storeDir, "--json"]).stdout,
    );
    assert.equal(statusDesynced.integrity_ok, true);
    assert.equal(statusDesynced.derived_in_sync, false);

    const resumeFromAtomicOnly = runCli(
      ["resume", "--group", "g_alpha", "--task", "T101", "--store", storeDir, "--format", "json"],
      { cleanEnv: true },
    );
    assert.equal(resumeFromAtomicOnly.status, 0, resumeFromAtomicOnly.stderr);
    const recoveredV3 = JSON.parse(resumeFromAtomicOnly.stdout);
    assert.equal(recoveredV3.revision, 3);
    assert.equal(recoveredV3.next_step, "从原子快照直接恢复并重建派生输出");
    assert.match(recoveredV3.markdown, /从原子快照直接恢复并重建派生输出/);

    // Rebuild (or retrying handoff) reconstructs derived files without bumping revision!
    const rebuildProc = runCli([
      "rebuild",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--json",
    ]);
    assert.equal(rebuildProc.status, 0, rebuildProc.stderr);
    assert.equal(JSON.parse(rebuildProc.stdout).repaired, true);

    const statusSynced = JSON.parse(
      runCli(["status", "--group", "g_alpha", "--task", "T101", "--store", storeDir, "--json"]).stdout,
    );
    assert.equal(statusSynced.derived_in_sync, true);

    // Re-running handoff after rebuild is a pure no-op at revision 3!
    const retryAfterRebuild = JSON.parse(
      runCli([
        "handoff",
        "--group",
        "g_alpha",
        "--task",
        "T101",
        "--store",
        storeDir,
        "--source-file",
        sourceV3Path,
        "--json",
      ]).stdout,
    );
    assert.equal(retryAfterRebuild.action, "noop_unchanged");
    assert.equal(retryAfterRebuild.revision, 3);

    const historyLines = readFileSync(v2Result.paths.history, "utf8")
      .split(/\r?\n/)
      .filter(Boolean);
    assert.equal(historyLines.length, 3);
  });

  it("4. is idempotent on duplicate/no-change runs and blocks self-trigger feedback loops", () => {
    const markerPath = path.join(tmpDir, "marker-event.json");
    const first = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      FIXTURE_PATH,
      "--emit-marker-event",
      markerPath,
      "--json",
    ]);
    assert.equal(first.status, 0, first.stderr);
    const firstOut = JSON.parse(first.stdout);
    assert.equal(firstOut.revision, 1);

    // 4a. Exact duplicate retry -> noop_unchanged.
    const second = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      FIXTURE_PATH,
      "--json",
    ]);
    assert.equal(second.status, 0, second.stderr);
    const secondOut = JSON.parse(second.stdout);
    assert.equal(secondOut.action, "noop_unchanged");
    assert.equal(secondOut.changed, false);
    assert.equal(secondOut.revision, 1);
    assert.equal(secondOut.source_fingerprint, firstOut.source_fingerprint);

    // 4b. Feed back emitted self-marked notice + synthetic handoff events + volatile updated_at.
    const markerEvent = JSON.parse(readFileSync(markerPath, "utf8"));
    const loopDoc = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
    loopDoc.tasks[0].updated_at = "2026-12-27T18:59:59Z";
    loopDoc.events.push(
      markerEvent,
      {
        id: "ev_self_kind",
        kind: "handoff.record",
        group_id: "g_alpha",
        ts: "2026-12-27T17:20:00Z",
        by: "antigravity",
        data: {
          visibility: "group",
          refs: [{ kind: "task_ref", task_id: "T101" }],
          text: "自动交接事件",
        },
      },
      {
        id: "ev_self_text",
        kind: "chat.message",
        group_id: "g_alpha",
        ts: "2026-12-27T17:21:00Z",
        by: "antigravity",
        data: {
          visibility: "group",
          refs: [{ kind: "task_ref", task_id: "T101" }],
          text: "[cccc-task-handoff] 转发交接摘要",
        },
      },
    );
    const loopSource = path.join(tmpDir, "loop-source.json");
    writeFileSync(loopSource, JSON.stringify(loopDoc, null, 2), "utf8");

    const third = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      loopSource,
      "--json",
    ]);
    assert.equal(third.status, 0, third.stderr);
    const thirdOut = JSON.parse(third.stdout);
    assert.equal(thirdOut.action, "noop_unchanged");
    assert.equal(thirdOut.changed, false);
    assert.equal(thirdOut.revision, 1);
    assert.equal(thirdOut.filtered_counts.self_generated_skipped, 3);

    const historyLines = readFileSync(firstOut.paths.history, "utf8")
      .split(/\r?\n/)
      .filter(Boolean);
    assert.equal(historyLines.length, 1);
  });

  it("5. enforces strict (group_id, task_id) isolation and rejects path traversal", () => {
    // Handoff (g_alpha, T101) and (g_alpha, T102)
    const r1 = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      FIXTURE_PATH,
      "--json",
    ]);
    assert.equal(r1.status, 0, r1.stderr);

    const r2 = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T102",
      "--store",
      storeDir,
      "--source-file",
      FIXTURE_PATH,
      "--json",
    ]);
    assert.equal(r2.status, 0, r2.stderr);

    // Handoff (g_beta, T101) — same task ID in a different group!
    const betaSource = path.join(tmpDir, "beta-source.json");
    writeFileSync(
      betaSource,
      JSON.stringify(
        {
          group_id: "g_beta",
          tasks: [
            {
              id: "T101",
              title: "Beta 组独立缓存迁移",
              status: "active",
              assignee: "builder",
              rev: 1,
              checklist: [{ id: "b1", status: "in_progress", text: "验证 Beta 组独立缓存切流" }],
            },
          ],
          agent_states: [],
          events: [
            {
              id: "beta_ev_1",
              kind: "chat.message",
              group_id: "g_beta",
              ts: "2026-12-27T17:12:00Z",
              by: "builder",
              data: {
                visibility: "group",
                refs: [{ kind: "task_ref", task_id: "T101" }],
                text: "下一步：完成 BETA_ONLY_NEXT_STEP 验证",
              },
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const r3 = runCli([
      "handoff",
      "--group",
      "g_beta",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      betaSource,
      "--json",
    ]);
    assert.equal(r3.status, 0, r3.stderr);

    const alphaT101 = runCli(
      ["resume", "--group", "g_alpha", "--task", "T101", "--store", storeDir],
      { cleanEnv: true },
    ).stdout;
    const alphaT102 = runCli(
      ["resume", "--group", "g_alpha", "--task", "T102", "--store", storeDir],
      { cleanEnv: true },
    ).stdout;
    const betaT101 = runCli(
      ["resume", "--group", "g_beta", "--task", "T101", "--store", storeDir],
      { cleanEnv: true },
    ).stdout;

    // Zero cross-task or cross-group contamination.
    assert.doesNotMatch(alphaT101, /T102_CROSS_TASK_CANARY|T102_ISOLATION_TOKEN|T102_STATE_ONLY|OTHER_GROUP_CANARY_9001|BETA_ONLY_NEXT_STEP/);
    assert.match(alphaT102, /T102_CROSS_TASK_CANARY/);
    assert.doesNotMatch(alphaT102, /网关灰度发布|5xx 告警阈值|BETA_ONLY_NEXT_STEP/);
    assert.match(betaT101, /BETA_ONLY_NEXT_STEP/);
    assert.doesNotMatch(betaT101, /网关灰度发布|T102_CROSS_TASK_CANARY/);

    // Reject snapshot group mismatch and path traversal identifiers.
    const mismatch = runCli([
      "handoff",
      "--group",
      "g_beta",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      FIXTURE_PATH,
    ]);
    assert.notEqual(mismatch.status, 0);
    assert.match(mismatch.stderr, /Group isolation mismatch/);

    for (const [badGroup, badTask] of [
      ["../escape", "T101"],
      ["g_alpha", "../T102"],
      ["g_alpha/sub", "T101"],
      ["g_alpha", "T101\\evil"],
    ]) {
      const rejected = runCli([
        "resume",
        "--group",
        badGroup,
        "--task",
        badTask,
        "--store",
        storeDir,
      ]);
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stderr, /Invalid (group_id|task_id)/);
    }
  });

  it("6. strips private chats, personal fields, and credentials, and enforces input & summary length caps", () => {
    const oversizedDoc = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
    for (let i = 0; i < 65; i += 1) {
      oversizedDoc.events.push({
        id: `ev_bulk_${String(i).padStart(3, "0")}`,
        kind: "chat.message",
        group_id: "g_alpha",
        ts: `2026-12-27T17:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z`,
        by: "builder",
        data: {
          visibility: "group",
          refs: [{ kind: "task_ref", task_id: "T101" }],
          text: `进展：批量条目 ${i} ` + "X".repeat(900),
        },
      });
    }
    const oversizedPath = path.join(tmpDir, "oversized.json");
    writeFileSync(oversizedPath, JSON.stringify(oversizedDoc, null, 2), "utf8");

    const maxSummaryChars = 900;
    const proc = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      oversizedPath,
      "--max-input-events",
      "12",
      "--max-summary-chars",
      String(maxSummaryChars),
      "--json",
    ]);
    assert.equal(proc.status, 0, proc.stderr);
    const out = JSON.parse(proc.stdout);

    // Check filtering and truncation counters.
    assert.equal(out.filtered_counts.private_events_skipped, 4);
    assert.equal(out.filtered_counts.private_states_skipped, 1);
    assert.ok(out.filtered_counts.personal_fields_stripped >= 4);
    assert.ok(out.filtered_counts.redacted_credentials >= 2);
    assert.ok(out.record.truncation.input_events_dropped > 0);
    assert.ok(out.record.summary_chars <= maxSummaryChars);
    assert.equal(out.record.summary.next_step, "执行灰度流量切换并核对 5xx 告警阈值");

    // Exhaustively scan EVERY persisted artifact and fresh-process resume output for private leaks!
    const allFiles = collectAllFileTexts(path.join(storeDir, "g_alpha", "T101"));
    assert.ok(allFiles.length >= 4);
    const resumeStdout = runCli(
      ["resume", "--group", "g_alpha", "--task", "T101", "--store", storeDir],
      { cleanEnv: true },
    ).stdout;
    assert.ok(resumeStdout.length <= maxSummaryChars);

    const forbiddenCanaries = [
      "PRIVATE_CHAT_CANARY_8821",
      "LEGACY_DM_CANARY_7742",
      "UNKNOWN_VIS_SHAREABLE_CANARY_6109",
      "NO_SHARE_CANARY_5510",
      "PERSONA_CANARY_9911",
      "USER_MODEL_CANARY_3319",
      "PRIVATE_NOTE_CANARY_6612",
      "ENV_CANARY_4408",
      "UNMARKED_ACTOR_STATE_CANARY_4490",
      "UNMARKED_BLOCKER_CANARY_4491",
      "UNMARKED_WHAT_CHANGED_CANARY_4492",
      "TASK_PRIV_CANARY_1234",
      "TASK_SECRET_CANARY_5678",
      "topsecret_jwt_token_99887766",
      "sk-live-canarysecret123456",
      "super_secret_key_42",
    ];

    for (const canary of forbiddenCanaries) {
      assert.equal(
        resumeStdout.includes(canary),
        false,
        `Forbidden canary leaked into resume output: ${canary}`,
      );
      for (const { file, content } of allFiles) {
        assert.equal(
          content.includes(canary),
          false,
          `Forbidden canary ${canary} leaked into persisted file ${file}`,
        );
      }
    }
  });

  it("7. done tasks with stale pending checklist items or old next-step events do not suggest reopening", () => {
    const doneSource = path.join(tmpDir, "done-task.json");
    writeFileSync(
      doneSource,
      JSON.stringify(
        {
          group_id: "g_alpha",
          tasks: [
            {
              id: "T200",
              title: "历史已完成发布任务",
              status: "done",
              assignee: "antigravity",
              outcome: "已全量发布并通过验收",
              rev: 5,
              checklist: [
                { id: "c1", status: "done", text: "完成发布" },
                { id: "c2", status: "pending", text: "STALE_PENDING_CHECKLIST_ITEM" },
              ],
            },
          ],
          agent_states: [
            {
              id: "antigravity",
              shareable: true,
              hot: {
                active_task_id: "T200",
                next_action: "STALE_ACTOR_NEXT_ACTION",
              },
            },
          ],
          events: [
            {
              id: "ev_done_old_next",
              kind: "chat.message",
              group_id: "g_alpha",
              ts: "2026-12-27T16:00:00Z",
              by: "antigravity",
              data: {
                visibility: "group",
                refs: [{ kind: "task_ref", task_id: "T200" }],
                text: "下一步：STALE_EVENT_NEXT_STEP",
              },
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const handoffProc = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T200",
      "--store",
      storeDir,
      "--source-file",
      doneSource,
      "--json",
    ]);
    assert.equal(handoffProc.status, 0, handoffProc.stderr);

    const resumeProc = runCli(
      ["resume", "--group", "g_alpha", "--task", "T200", "--store", storeDir, "--format", "json"],
      { cleanEnv: true },
    );
    assert.equal(resumeProc.status, 0, resumeProc.stderr);
    const recovered = JSON.parse(resumeProc.stdout);

    assert.match(recovered.next_step, /任务已标记完成/);
    assert.match(recovered.next_step, /不建议重开/);
    assert.doesNotMatch(
      recovered.next_step,
      /STALE_PENDING_CHECKLIST_ITEM|STALE_ACTOR_NEXT_ACTION|STALE_EVENT_NEXT_STEP|开始执行|继续推进/,
    );
  });

  it("8. reclaims stale .lock from a crashed PID and preserves next_step even under minimal maxSummaryChars=200", () => {
    const taskDir = path.join(storeDir, "g_alpha", "T101");
    const lockPath = path.join(taskDir, ".lock");
    // Simulate a stale lock left behind by a dead PID (99999999) + expired timestamp.
    runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      FIXTURE_PATH,
      "--json",
    ]);
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 99999999, created_at: "2020-01-01T00:00:00Z" }),
      "utf8",
    );

    const compactRun = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      FIXTURE_PATH,
      "--max-summary-chars",
      "200",
      "--json",
    ]);
    assert.equal(compactRun.status, 0, compactRun.stderr);
    const out = JSON.parse(compactRun.stdout);
    assert.equal(existsSync(lockPath), false);
    assert.ok(out.record.summary_chars <= 200);

    const resumed = runCli(
      ["resume", "--group", "g_alpha", "--task", "T101", "--store", storeDir],
      { cleanEnv: true },
    );
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.ok(resumed.stdout.length <= 200);
    assert.match(resumed.stdout, /执行灰度流量切换并核对 5xx 告警阈值/);

    // Verify a lock held by a LIVE PID is NOT stolen even if created_at is >60s old (e.g. 90s ago).
    const agedLiveLockContent = JSON.stringify({
      pid: process.pid,
      created_at: new Date(Date.now() - 90_000).toISOString(),
    });
    writeFileSync(lockPath, agedLiveLockContent, "utf8");
    try {
      const blockedByAgedLiveLock = runCli([
        "handoff",
        "--group",
        "g_alpha",
        "--task",
        "T101",
        "--store",
        storeDir,
        "--source-file",
        FIXTURE_PATH,
      ]);
      assert.notEqual(blockedByAgedLiveLock.status, 0);
      assert.match(blockedByAgedLiveLock.stderr, /locked/i);
      assert.equal(existsSync(lockPath), true);
      assert.equal(readFileSync(lockPath, "utf8"), agedLiveLockContent);
    } finally {
      rmSync(lockPath, { force: true });
    }

    // Verify a lock without a valid PID IS reclaimed once expired (>60s), while a dead PID with fresh timestamp is also reclaimed.
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 0, created_at: new Date(Date.now() - 90_000).toISOString() }),
      "utf8",
    );
    const reclaimedInvalidPid = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      FIXTURE_PATH,
      "--json",
    ]);
    assert.equal(reclaimedInvalidPid.status, 0, reclaimedInvalidPid.stderr);
    assert.equal(existsSync(lockPath), false);

    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 99999999, created_at: new Date().toISOString() }),
      "utf8",
    );
    const reclaimedFreshDeadPid = runCli([
      "handoff",
      "--group",
      "g_alpha",
      "--task",
      "T101",
      "--store",
      storeDir,
      "--source-file",
      FIXTURE_PATH,
      "--json",
    ]);
    assert.equal(reclaimedFreshDeadPid.status, 0, reclaimedFreshDeadPid.stderr);
    assert.equal(existsSync(lockPath), false);
  });

  it("9. preserves multiline event fields, carries forward decisions/evidence across incremental & non-chat tails, blocks stale task_rev, and defaults to CCCC_GROUP_ID", () => {
    const baseTask = {
      id: "T301",
      title: "配色方案与灰度验证",
      status: "active",
      assignee: "antigravity",
      rev: 3,
      checklist: [{ id: "c1", status: "pending", text: "旧清单项：检查默认配色" }],
    };

    // Round 1: Single multiline group message containing decision + next + evidence.
    const round1Path = path.join(tmpDir, "round1.json");
    writeFileSync(
      round1Path,
      JSON.stringify({
        group_id: "g_cont",
        tasks: [baseTask],
        agent_states: [],
        events: [
          {
            id: "ev_r1",
            kind: "chat.message",
            group_id: "g_cont",
            ts: "2026-12-27T17:30:00Z",
            by: "test",
            data: {
              visibility: "group",
              refs: [{ kind: "task_ref", task_id: "T301" }],
              text: "decision: use blue\nnext: test blue\nevidence: screenshot A",
            },
          },
        ],
      }),
      "utf8",
    );

    // Invoke WITHOUT --group, relying solely on env CCCC_GROUP_ID!
    const r1Proc = runCli(
      ["handoff", "--task", "T301", "--store", storeDir, "--source-file", round1Path, "--json"],
      { cleanEnv: true, extraEnv: { CCCC_GROUP_ID: "g_cont" } },
    );
    assert.equal(r1Proc.status, 0, r1Proc.stderr);
    const r1 = JSON.parse(r1Proc.stdout);
    assert.equal(r1.group_id, "g_cont");
    assert.deepEqual(r1.record.summary.decisions, ["[test] use blue"]);
    assert.deepEqual(r1.record.summary.evidence, ["[test] screenshot A"]);
    assert.equal(r1.record.summary.next_step, "test blue");

    // Verify Round 1 via brand-new child process `resume` (using CCCC_GROUP_ID default).
    const r1ResumeProc = runCli(
      ["resume", "--task", "T301", "--store", storeDir, "--format", "json"],
      { cleanEnv: true, extraEnv: { CCCC_GROUP_ID: "g_cont" } },
    );
    assert.equal(r1ResumeProc.status, 0, r1ResumeProc.stderr);
    const r1Recovered = JSON.parse(r1ResumeProc.stdout);
    assert.deepEqual(r1Recovered.summary.decisions, ["[test] use blue"]);
    assert.deepEqual(r1Recovered.summary.evidence, ["[test] screenshot A"]);
    assert.equal(r1Recovered.next_step, "test blue");

    // Round 2: Incremental window contains ONLY a new progress message (old decision/evidence rolled out).
    const round2Path = path.join(tmpDir, "round2.json");
    writeFileSync(
      round2Path,
      JSON.stringify({
        group_id: "g_cont",
        tasks: [{ ...baseTask, rev: 4 }],
        agent_states: [],
        events: [
          {
            id: "ev_r2",
            kind: "chat.message",
            group_id: "g_cont",
            ts: "2026-12-27T17:32:00Z",
            by: "builder",
            data: {
              visibility: "group",
              refs: [{ kind: "task_ref", task_id: "T301" }],
              text: "progress: deployed blue preview build",
            },
          },
        ],
      }),
      "utf8",
    );
    const r2Proc = runCli(
      ["handoff", "--task", "T301", "--store", storeDir, "--source-file", round2Path, "--json"],
      { cleanEnv: true, extraEnv: { CCCC_GROUP_ID: "g_cont" } },
    );
    assert.equal(r2Proc.status, 0, r2Proc.stderr);
    const r2 = JSON.parse(r2Proc.stdout);
    assert.equal(r2.action, "updated");
    assert.equal(r2.revision, 2);
    // Verify Round 2 via brand-new child process `resume`: prior decision, evidence & next_step survive!
    const r2ResumeProc = runCli(
      ["resume", "--task", "T301", "--store", storeDir, "--format", "json"],
      { cleanEnv: true, extraEnv: { CCCC_GROUP_ID: "g_cont" } },
    );
    assert.equal(r2ResumeProc.status, 0, r2ResumeProc.stderr);
    const r2Recovered = JSON.parse(r2ResumeProc.stdout);
    assert.deepEqual(r2Recovered.summary.decisions, ["[test] use blue"]);
    assert.deepEqual(r2Recovered.summary.evidence, ["[test] screenshot A"]);
    assert.ok(r2Recovered.summary.progress.some((p) => p.includes("deployed blue preview build")));
    assert.equal(r2Recovered.next_step, "test blue");

    // Repeating Round 2 with the same progress-only window MUST be noop_unchanged!
    const r2RepeatProc = runCli(
      ["handoff", "--task", "T301", "--store", storeDir, "--source-file", round2Path, "--json"],
      { cleanEnv: true, extraEnv: { CCCC_GROUP_ID: "g_cont" } },
    );
    assert.equal(r2RepeatProc.status, 0, r2RepeatProc.stderr);
    const r2Repeat = JSON.parse(r2RepeatProc.stdout);
    assert.equal(r2Repeat.action, "noop_unchanged");
    assert.equal(r2Repeat.changed, false);
    assert.equal(r2Repeat.revision, 2);

    // Round 3: Ledger tail contains 200 non-chat events and ZERO chat messages!
    const round3Path = path.join(tmpDir, "round3-nonchat.json");
    const nonChatEvents = Array.from({ length: 200 }, (_, idx) => ({
      id: `sys_${idx}`,
      kind: "delivery.ack",
      group_id: "g_cont",
      ts: "2026-12-27T17:34:00Z",
      by: "daemon",
      data: { actor_id: "antigravity" },
    }));
    writeFileSync(
      round3Path,
      JSON.stringify({
        group_id: "g_cont",
        tasks: [{ ...baseTask, rev: 4 }],
        agent_states: [],
        events: nonChatEvents,
      }),
      "utf8",
    );
    const r3Proc = runCli(
      ["handoff", "--task", "T301", "--store", storeDir, "--source-file", round3Path, "--json"],
      { cleanEnv: true, extraEnv: { CCCC_GROUP_ID: "g_cont" } },
    );
    assert.equal(r3Proc.status, 0, r3Proc.stderr);
    const r3 = JSON.parse(r3Proc.stdout);
    // Semantic no-op: no spurious revision bump, and prior decision/evidence/next_step stay intact!
    assert.equal(r3.action, "noop_unchanged");
    assert.equal(r3.revision, 2);

    const resumedViaEnv = runCli(
      ["resume", "--task", "T301", "--store", storeDir, "--format", "json"],
      { cleanEnv: true, extraEnv: { CCCC_GROUP_ID: "g_cont" } },
    );
    assert.equal(resumedViaEnv.status, 0, resumedViaEnv.stderr);
    const recovered = JSON.parse(resumedViaEnv.stdout);
    assert.equal(recovered.next_step, "test blue");
    assert.ok(recovered.summary.decisions.some((d) => d.includes("use blue")));
    assert.ok(recovered.summary.evidence.some((e) => e.includes("screenshot A")));

    // Round 4: New explicit next-step updates next_step while retaining prior decision & evidence!
    const round4Path = path.join(tmpDir, "round4-new-next.json");
    writeFileSync(
      round4Path,
      JSON.stringify({
        group_id: "g_cont",
        tasks: [{ ...baseTask, rev: 5 }],
        agent_states: [],
        events: [
          {
            id: "ev_r4",
            kind: "chat.message",
            group_id: "g_cont",
            ts: "2026-12-27T17:36:00Z",
            by: "antigravity",
            data: {
              visibility: "group",
              refs: [{ kind: "task_ref", task_id: "T301" }],
              text: "next: ship blue to 100%\nevidence: screenshot B",
            },
          },
        ],
      }),
      "utf8",
    );
    const r4Proc = runCli(
      ["handoff", "--task", "T301", "--store", storeDir, "--source-file", round4Path, "--json"],
      { cleanEnv: true, extraEnv: { CCCC_GROUP_ID: "g_cont" } },
    );
    assert.equal(r4Proc.status, 0, r4Proc.stderr);
    const r4 = JSON.parse(r4Proc.stdout);
    assert.equal(r4.revision, 3);
    assert.equal(r4.record.summary.next_step, "ship blue to 100%");
    assert.ok(r4.record.summary.decisions.some((d) => d.includes("use blue")));
    assert.ok(r4.record.summary.evidence.some((e) => e.includes("screenshot A")));
    assert.ok(r4.record.summary.evidence.some((e) => e.includes("screenshot B")));

    // Round 5: Stale older task_rev (rev: 2 < committed rev: 5) MUST be rejected!
    const staleRevPath = path.join(tmpDir, "round5-stale.json");
    writeFileSync(
      staleRevPath,
      JSON.stringify({
        group_id: "g_cont",
        tasks: [{ ...baseTask, rev: 2 }],
        agent_states: [],
        events: [],
      }),
      "utf8",
    );
    const staleProc = runCli(
      ["handoff", "--task", "T301", "--store", storeDir, "--source-file", staleRevPath],
      { cleanEnv: true, extraEnv: { CCCC_GROUP_ID: "g_cont" } },
    );
    assert.notEqual(staleProc.status, 0);
    assert.match(staleProc.stderr, /Stale task snapshot rejected/);
  });
});
