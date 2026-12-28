#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_LIMITS } from "../src/handoff/constants.mjs";
import { loadFromCcccApi, loadFromSourceFile } from "../src/handoff/source.mjs";
import {
  buildSelfMarkedNoticeEvent,
  loadFreshSessionRecovery,
  readHandoffStatus,
  rebuildDerivedOutputs,
  runTaskHandoff,
} from "../src/handoff/store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STORE_DIR = path.resolve(__dirname, "..", ".cccc-handoffs");

function printHelp() {
  console.log(`CCCC Task Handoff & Fresh-Session Recovery CLI

Usage:
  node scripts/task-handoff.mjs handoff --group <group_id> --task <task_id> [options]
  node scripts/task-handoff.mjs resume  --group <group_id> --task <task_id> [options]
  node scripts/task-handoff.mjs rebuild --group <group_id> --task <task_id> [options]
  node scripts/task-handoff.mjs status  --group <group_id> --task <task_id> [options]

Common options:
  --group <id>              Target CCCC group ID (defaults to env CCCC_GROUP_ID)
  --task <id>               Target CCCC task ID (required; safe identifier)
  --store <dir>             Out-of-session handoff directory (default: .cccc-handoffs)
  --json                    Print JSON result

Handoff options:
  --cccc-url <url>          Live CCCC Web API base URL (default: http://127.0.0.1:8848)
  --token <token>           Optional Bearer access token (or env CCCC_ACCESS_TOKEN)
  --source-file <path>      Read snapshot from JSON file instead of live CCCC API
  --goal <text>             Explicit goal override (still scrubbed & length-bounded)
  --next-step <text>        Explicit next step override (highest priority on resume)
  --decision <text>         Add explicit decision (repeatable)
  --evidence <text>         Add explicit evidence (repeatable)
  --open <text>             Add explicit open item / blocker (repeatable)
  --progress <text>         Add explicit progress item (repeatable)
  --max-input-events <n>    Max eligible events retained (default: ${DEFAULT_LIMITS.maxInputEvents})
  --max-summary-chars <n>   Hard cap on handoff Markdown length (default: ${DEFAULT_LIMITS.maxSummaryChars})
  --emit-marker-event <p>   Optional path to write self-marked notice event JSON
  --fail-stage <stage>      Test-only failure injection: before_checkpoint_rename | after_snapshot_before_derived

Resume options:
  --format <markdown|json>  Output format for fresh session (default: markdown)
`);
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {
    decisions: [],
    evidence: [],
    openItems: [],
    progress: [],
    json: false,
    format: "markdown",
  };

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
      continue;
    }
    if (arg === "--json") {
      opts.json = true;
      continue;
    }
    const nextValue = () => {
      if (i + 1 >= rest.length) {
        throw new Error(`Missing value for option ${arg}`);
      }
      i += 1;
      return rest[i];
    };
    switch (arg) {
      case "--group":
        opts.group = nextValue();
        break;
      case "--task":
        opts.task = nextValue();
        break;
      case "--store":
        opts.store = nextValue();
        break;
      case "--cccc-url":
        opts.ccccUrl = nextValue();
        break;
      case "--token":
        opts.token = nextValue();
        break;
      case "--source-file":
        opts.sourceFile = nextValue();
        break;
      case "--goal":
        opts.goal = nextValue();
        break;
      case "--next-step":
        opts.nextStep = nextValue();
        break;
      case "--decision":
        opts.decisions.push(nextValue());
        break;
      case "--evidence":
        opts.evidence.push(nextValue());
        break;
      case "--open":
        opts.openItems.push(nextValue());
        break;
      case "--progress":
        opts.progress.push(nextValue());
        break;
      case "--max-input-events":
        opts.maxInputEvents = Number(nextValue());
        break;
      case "--max-event-chars":
        opts.maxEventTextChars = Number(nextValue());
        break;
      case "--max-items":
        opts.maxItemsPerSection = Number(nextValue());
        break;
      case "--max-summary-chars":
        opts.maxSummaryChars = Number(nextValue());
        break;
      case "--emit-marker-event":
        opts.emitMarkerEvent = nextValue();
        break;
      case "--fail-stage":
        opts.failStage = nextValue();
        break;
      case "--format":
        opts.format = nextValue();
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { command, opts };
}

async function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  if (!command || command === "-h" || command === "--help" || opts.help) {
    printHelp();
    process.exit(0);
  }
  const groupId = opts.group || process.env.CCCC_GROUP_ID || "";
  if (!groupId || !opts.task) {
    throw new Error("--group <group_id> (or env CCCC_GROUP_ID) and --task <task_id> are required.");
  }

  const storeDir = opts.store ? path.resolve(opts.store) : DEFAULT_STORE_DIR;

  if (command === "handoff") {
    const limits = {
      maxInputEvents: opts.maxInputEvents,
      maxEventTextChars: opts.maxEventTextChars,
      maxItemsPerSection: opts.maxItemsPerSection,
      maxSummaryChars: opts.maxSummaryChars,
    };
    const snapshot = opts.sourceFile
      ? loadFromSourceFile(path.resolve(opts.sourceFile))
      : await loadFromCcccApi({
          ccccUrl: opts.ccccUrl || process.env.CCCC_URL || "http://127.0.0.1:8848",
          groupId,
          taskId: opts.task,
          maxFetchEvents: Math.max(200, (Number(opts.maxInputEvents) || DEFAULT_LIMITS.maxInputEvents) * 4),
          token: opts.token || process.env.CCCC_ACCESS_TOKEN || "",
        });

    const result = runTaskHandoff({
      storeDir,
      groupId,
      taskId: opts.task,
      snapshot,
      explicitOverrides: {
        goal: opts.goal,
        nextStep: opts.nextStep,
        decisions: opts.decisions,
        evidence: opts.evidence,
        openItems: opts.openItems,
        progress: opts.progress,
      },
      limits,
      failStage: opts.failStage || "",
    });

    if (opts.emitMarkerEvent) {
      const markerEvent = buildSelfMarkedNoticeEvent(result);
      writeFileSync(path.resolve(opts.emitMarkerEvent), `${JSON.stringify(markerEvent, null, 2)}\n`, "utf8");
    }

    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `[${result.action}] group=${result.group_id} task=${result.task_id} rev=${result.revision} fp=${result.source_fingerprint.slice(0, 16)}`,
      );
      console.log(`handoff_md: ${result.paths.handoff_md}`);
      console.log(`checkpoint: ${result.paths.checkpoint}`);
      console.log(`next_step:  ${result.record.summary.next_step}`);
    }
    return;
  }

  if (command === "resume") {
    const recovered = loadFreshSessionRecovery({
      storeDir,
      groupId,
      taskId: opts.task,
    });
    if (opts.json || opts.format === "json") {
      console.log(JSON.stringify(recovered, null, 2));
    } else {
      process.stdout.write(recovered.markdown);
    }
    return;
  }

  if (command === "rebuild") {
    const result = rebuildDerivedOutputs({
      storeDir,
      groupId,
      taskId: opts.task,
    });
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `[rebuilt] group=${result.group_id} task=${result.task_id} rev=${result.revision} repaired=${result.repaired}`,
      );
    }
    return;
  }

  if (command === "status") {
    const status = readHandoffStatus({
      storeDir,
      groupId,
      taskId: opts.task,
    });
    if (opts.json) {
      console.log(JSON.stringify(status, null, 2));
    } else if (!status.exists) {
      console.log(`No handoff checkpoint for group=${status.group_id} task=${status.task_id}`);
    } else {
      console.log(
        `exists=${status.exists} integrity_ok=${status.integrity_ok} derived_in_sync=${status.derived_in_sync} rev=${status.checkpoint.revision} fp=${status.checkpoint.source_fingerprint.slice(0, 16)} committed_at=${status.checkpoint.committed_at}`,
      );
    }
    return;
  }

  throw new Error(`Unknown command: "${command}" (expected handoff | resume | rebuild | status)`);
}

main().catch((error) => {
  console.error(`[task-handoff] ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
