import { HANDOFF_EVENT_MARKER, HANDOFF_GENERATOR, SCHEMA_VERSION } from "./constants.mjs";
import { clampText, dedupeAndBoundList } from "./bounds.mjs";
import { scrubCredentials } from "./privacy.mjs";

const DECISION_RE = /^(?:决定|决策|decision|\[decision\])\s*[:：]\s*(.+)$/i;
const EVIDENCE_RE = /^(?:证据|验证|测试|evidence|verified|test|\[evidence\])\s*[:：]\s*(.+)$/i;
const OPEN_RE = /^(?:未决|阻塞|风险|待办|open|blocker|risk|todo|\[open\])\s*[:：]\s*(.+)$/i;
const NEXT_RE = /^(?:下一步|next(?:\s+step)?|\[next\])\s*[:：]\s*(.+)$/i;
const PROGRESS_RE = /^(?:进展|进度|完成|progress|done|\[progress\])\s*[:：]\s*(.+)$/i;

function classifyEventLines(event) {
  const sections = {
    progress: [],
    decisions: [],
    evidence: [],
    open_items: [],
    next_steps: [],
  };
  const prefix = event.by ? `[${event.by}] ` : "";
  const hint = event.section_hint;
  const lines = String(event.text ?? "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    let m;
    if ((m = NEXT_RE.exec(line))) {
      sections.next_steps.push({ text: m[1].trim(), eventId: event.id, ts: event.ts });
    } else if ((m = DECISION_RE.exec(line)) || hint === "decision") {
      sections.decisions.push(`${prefix}${m ? m[1].trim() : line}`);
    } else if ((m = EVIDENCE_RE.exec(line)) || hint === "evidence") {
      sections.evidence.push(`${prefix}${m ? m[1].trim() : line}`);
    } else if ((m = OPEN_RE.exec(line)) || hint === "open") {
      sections.open_items.push(`${prefix}${m ? m[1].trim() : line}`);
    } else if ((m = PROGRESS_RE.exec(line)) || hint === "progress") {
      sections.progress.push(`${prefix}${m ? m[1].trim() : line}`);
    } else {
      sections.progress.push(`${prefix}${line}`);
    }
  }
  return sections;
}

export function renderHandoffMarkdown(record) {
  const full = renderFullHandoffMarkdown(record);
  const maxChars = Number(record?.limits?.maxSummaryChars);
  if (!Number.isFinite(maxChars) || maxChars <= 0 || full.length <= maxChars) {
    return full;
  }
  const compactHeader = `<!-- ${HANDOFF_EVENT_MARKER} ${record.group_id}/${record.task_id} r${record.revision} -->\n# ${record.task_id}\n`;
  const nextBlock = `## 下一步\n${record.summary.next_step}\n`;
  const remainingForGoal = maxChars - compactHeader.length - nextBlock.length - 12;
  if (remainingForGoal >= 20) {
    const compactGoal = clampText(record.summary.goal, remainingForGoal, null, "goal");
    const candidate = `${compactHeader}## 目标\n${compactGoal}\n${nextBlock}`;
    if (candidate.length <= maxChars) return candidate;
  }
  const nextBudget = Math.max(20, maxChars - compactHeader.length - 10);
  const compactNext = clampText(record.summary.next_step, nextBudget, null, "next_step");
  return `${compactHeader}## 下一步\n${compactNext}\n`;
}

function renderFullHandoffMarkdown(record) {
  const lines = [
    `<!-- ${HANDOFF_EVENT_MARKER} schema=${record.schema_version} group=${record.group_id} task=${record.task_id} rev=${record.revision} fp=${record.source_fingerprint.slice(0, 12)} -->`,
    `# 任务交接记录 · ${record.task_id}`,
    "",
    `- **群组**: \`${record.group_id}\``,
    `- **任务**: \`${record.task_id}\`（状态：\`${record.task_status}\`${record.assignee ? `，负责人：\`${record.assignee}\`` : ""}${record.handoff_to ? `，交接给：\`${record.handoff_to}\`` : ""}）`,
    `- **检查点**: rev \`${record.revision}\` · fingerprint \`${record.source_fingerprint.slice(0, 16)}\`${record.last_event_id ? ` · last_event \`${record.last_event_id}\`` : ""}`,
    "",
    "## 任务目标",
    record.summary.goal || "（未提供明确任务目标）",
    "",
    "## 进度与决定",
  ];

  if (record.summary.progress.length === 0 && record.summary.decisions.length === 0) {
    lines.push("- （暂无记录）");
  } else {
    for (const item of record.summary.progress) {
      lines.push(`- [进度] ${item}`);
    }
    for (const item of record.summary.decisions) {
      lines.push(`- [决定] ${item}`);
    }
  }

  lines.push("", "## 已验证证据");
  if (record.summary.evidence.length === 0) {
    lines.push("- （暂无已记录证据）");
  } else {
    for (const item of record.summary.evidence) {
      lines.push(`- ${item}`);
    }
  }

  lines.push("", "## 未决与阻塞");
  if (record.summary.open_items.length === 0) {
    lines.push("- （无未决项）");
  } else {
    for (const item of record.summary.open_items) {
      lines.push(`- ${item}`);
    }
  }

  lines.push("", "## 下一步（新会话直接执行）", record.summary.next_step);
  return `${lines.join("\n")}\n`;
}

/**
 * Enforce the global `maxSummaryChars` budget deterministically while always
 * preserving `goal` and `next_step` intact.
 */
function enforceSummaryBudget(record, limits, truncationState) {
  const trimOrder = ["progress", "evidence", "decisions", "open_items"];
  let markdown = renderFullHandoffMarkdown(record);

  // First drop oldest items from lower-priority lists while keeping >=1 item where possible.
  while (markdown.length > limits.maxSummaryChars) {
    let reduced = false;
    for (const section of trimOrder) {
      if (record.summary[section].length > 1) {
        record.summary[section].shift();
        truncationState.summary_budget_trimmed = true;
        if (!truncationState.truncated_fields.includes(section)) {
          truncationState.truncated_fields.push(section);
        }
        reduced = true;
        break;
      }
    }
    if (!reduced) {
      for (const section of trimOrder) {
        if (record.summary[section].length > 0) {
          record.summary[section].pop();
          truncationState.summary_budget_trimmed = true;
          if (!truncationState.truncated_fields.includes(section)) {
            truncationState.truncated_fields.push(section);
          }
          reduced = true;
          break;
        }
      }
    }
    if (!reduced) break;
    markdown = renderFullHandoffMarkdown(record);
  }

  if (markdown.length > limits.maxSummaryChars) {
    const overflow = markdown.length - limits.maxSummaryChars;
    const minKeep = 40;
    const nextGoalLen = Math.max(minKeep, record.summary.goal.length - overflow);
    record.summary.goal = clampText(record.summary.goal, nextGoalLen, truncationState, "goal");
    truncationState.summary_budget_trimmed = true;
    markdown = renderFullHandoffMarkdown(record);
  }

  if (markdown.length > limits.maxSummaryChars) {
    truncationState.summary_budget_trimmed = true;
    markdown = renderHandoffMarkdown(record);
  }

  return markdown;
}

function isGeneratedChecklistProgress(item) {
  return item.startsWith("已完成：") || item.startsWith("进行中：");
}

function isGeneratedChecklistOrStatusOpen(item) {
  return (
    item.startsWith("待完成：") ||
    item.startsWith("已关闭时未勾选：") ||
    item.startsWith("前置阻塞任务：") ||
    item.startsWith("当前等待：")
  );
}

function isGeneratedChecklistNextStep(text) {
  return text.startsWith("继续推进：") || text.startsWith("开始执行：");
}

export function buildHandoffSummary({
  groupId,
  taskId,
  task,
  brief,
  agentStates,
  events,
  previousRecord = null,
  explicitOverrides,
  limits,
  filteredCounts,
  truncationState,
  sourceFingerprint,
  revision,
  sourceKind,
}) {
  const cleanExplicit = {
    goal: explicitOverrides?.goal ? scrubCredentials(explicitOverrides.goal, filteredCounts) : "",
    nextStep: explicitOverrides?.nextStep
      ? scrubCredentials(explicitOverrides.nextStep, filteredCounts)
      : "",
    decisions: (explicitOverrides?.decisions ?? []).map((item) =>
      scrubCredentials(item, filteredCounts),
    ),
    evidence: (explicitOverrides?.evidence ?? []).map((item) =>
      scrubCredentials(item, filteredCounts),
    ),
    openItems: (explicitOverrides?.openItems ?? []).map((item) =>
      scrubCredentials(item, filteredCounts),
    ),
    progress: (explicitOverrides?.progress ?? []).map((item) =>
      scrubCredentials(item, filteredCounts),
    ),
  };

  // Carry forward bounded, deduplicated decisions/evidence/non-checklist progress & open items
  // from the previously committed atomic snapshot so incremental runs (or non-chat ledger tails)
  // never lose earlier decisions or verified evidence.
  const prevSummary = previousRecord?.summary ?? null;
  const carriedProgress = Array.isArray(prevSummary?.progress)
    ? prevSummary.progress.filter((item) => !isGeneratedChecklistProgress(item))
    : [];
  const carriedDecisions = Array.isArray(prevSummary?.decisions) ? [...prevSummary.decisions] : [];
  const carriedEvidence = Array.isArray(prevSummary?.evidence) ? [...prevSummary.evidence] : [];
  const carriedOpen = Array.isArray(prevSummary?.open_items)
    ? prevSummary.open_items.filter((item) => !isGeneratedChecklistOrStatusOpen(item))
    : [];

  const rawProgress = [...carriedProgress, ...cleanExplicit.progress];
  const rawDecisions = [...carriedDecisions, ...cleanExplicit.decisions];
  const rawEvidence = [...carriedEvidence, ...cleanExplicit.evidence];
  const rawOpen = [...carriedOpen, ...cleanExplicit.openItems];
  const candidateNextSteps = [];

  if (cleanExplicit.nextStep) {
    candidateNextSteps.push(cleanExplicit.nextStep);
  }

  const isClosedTask = task?.status === "done" || task?.status === "archived";

  // Extract structured progress/open items from the current task checklist and metadata.
  if (task) {
    for (const item of task.checklist) {
      if (item.status === "done") {
        rawProgress.push(`已完成：${item.text}`);
      } else if (isClosedTask) {
        rawOpen.push(`已关闭时未勾选：${item.text}`);
      } else if (item.status === "in_progress") {
        rawProgress.push(`进行中：${item.text}`);
      } else {
        rawOpen.push(`待完成：${item.text}`);
      }
    }
    if (task.outcome) {
      rawEvidence.push(`任务结论：${task.outcome}`);
    }
    if (!isClosedTask && task.blocked_by.length > 0) {
      rawOpen.push(`前置阻塞任务：${task.blocked_by.join(", ")}`);
    }
    if (!isClosedTask && task.waiting_on && task.waiting_on !== "none") {
      rawOpen.push(`当前等待：${task.waiting_on}`);
    }
  }

  // Extract explicitly shareable task-scoped execution state (never personal fields).
  for (const state of agentStates) {
    if (state.what_changed) {
      rawProgress.push(`[${state.actor_id}] ${state.what_changed}`);
    }
    for (const blocker of state.blockers) {
      rawOpen.push(`[${state.actor_id} 阻塞] ${blocker}`);
    }
  }

  // Extract categorized items from shareable task-scoped group events (line structure preserved).
  const eventNextSteps = [];
  for (const event of events) {
    const classified = classifyEventLines(event);
    rawProgress.push(...classified.progress);
    rawDecisions.push(...classified.decisions);
    rawEvidence.push(...classified.evidence);
    rawOpen.push(...classified.open_items);
    eventNextSteps.push(...classified.next_steps);
  }

  // Next-step resolution priority:
  // 1) Explicit CLI/input override
  // 2) Closed tasks (`done`/`archived`): NEVER suggest reopening or executing stale pending items
  // 3) Latest explicit "下一步:/Next:" in shareable task events
  // 4) Assigned actor's explicitly shareable task-scoped hot.next_action
  // 5) Prior committed non-checklist next_step (preserves continuity when an incremental window
  //    only has progress events or non-chat ledger entries)
  // 6) First in_progress or pending checklist item
  // 7) Prior committed fallback next_step or deterministic task-status fallback
  if (isClosedTask && candidateNextSteps.length === 0) {
    candidateNextSteps.push(
      task.status === "archived"
        ? "任务已归档，无需继续执行或重开。"
        : "任务已标记完成，仅做验收确认或归档，不建议重开。",
    );
  }
  if (!isClosedTask) {
    if (eventNextSteps.length > 0) {
      candidateNextSteps.push(eventNextSteps[eventNextSteps.length - 1].text);
    }
    const assignedState = agentStates.find(
      (item) => (!task?.assignee || item.actor_id === task.assignee) && item.next_action,
    );
    if (assignedState?.next_action) {
      candidateNextSteps.push(assignedState.next_action);
    }
    const prevNext = String(prevSummary?.next_step ?? "").trim();
    const prevTaskWasOpen =
      previousRecord &&
      previousRecord.task_status !== "done" &&
      previousRecord.task_status !== "archived";
    if (prevTaskWasOpen && prevNext && !isGeneratedChecklistNextStep(prevNext)) {
      candidateNextSteps.push(prevNext);
    }
    if (task) {
      const activeCheck = task.checklist.find((item) => item.status === "in_progress");
      const pendingCheck = task.checklist.find((item) => item.status === "pending");
      if (activeCheck) candidateNextSteps.push(`继续推进：${activeCheck.text}`);
      else if (pendingCheck) candidateNextSteps.push(`开始执行：${pendingCheck.text}`);
      else if (task.checklist.length > 0 && task.checklist.every((item) => item.status === "done")) {
        candidateNextSteps.push(
          task.handoff_to
            ? `检查清单已全部完成，等待 ${task.handoff_to} 复核或关闭任务 ${taskId}。`
            : `检查清单已全部完成，请确认验收并关闭任务 ${taskId}。`,
        );
      }
    }
    const prevChecklistDone =
      isGeneratedChecklistNextStep(prevNext) &&
      Boolean(
        task?.checklist.some(
          (item) =>
            item.status === "done" &&
            (prevNext === `继续推进：${item.text}` || prevNext === `开始执行：${item.text}`),
        ),
      );
    if (prevTaskWasOpen && prevNext && !prevChecklistDone) {
      candidateNextSteps.push(prevNext);
    }
  }
  if (candidateNextSteps.length === 0) {
    candidateNextSteps.push(`核对任务 ${taskId} 的最新要求并继续推进。`);
  }

  const goalParts = [];
  if (cleanExplicit.goal) {
    goalParts.push(cleanExplicit.goal);
  } else {
    if (task?.title) goalParts.push(task.title);
    if (task?.notes) goalParts.push(task.notes);
    else if (brief?.objective) goalParts.push(`群目标：${brief.objective}`);
  }
  const goalText = clampText(
    goalParts.join(" — ") || prevSummary?.goal || `推进任务 ${taskId}`,
    limits.maxGoalChars,
    truncationState,
    "goal",
  );
  const nextStepText = clampText(
    candidateNextSteps[0],
    limits.maxNextStepChars,
    truncationState,
    "next_step",
  );

  const lastEvent = events.length > 0 ? events[events.length - 1] : null;
  const lastEventId = lastEvent?.id || previousRecord?.last_event_id || "";
  const lastEventTs = lastEvent?.ts || previousRecord?.last_event_ts || "";

  const record = {
    schema_version: SCHEMA_VERSION,
    generator: HANDOFF_GENERATOR,
    self_marker: HANDOFF_EVENT_MARKER,
    group_id: groupId,
    task_id: taskId,
    revision,
    source_kind: sourceKind,
    source_fingerprint: sourceFingerprint,
    task_status: task?.status || "unknown",
    task_rev: task?.rev ?? 0,
    assignee: task?.assignee || "",
    handoff_to: task?.handoff_to || "",
    last_event_id: lastEventId,
    last_event_ts: lastEventTs,
    summary: {
      goal: goalText,
      progress: dedupeAndBoundList(
        rawProgress,
        limits.maxItemsPerSection,
        limits.maxItemChars,
        truncationState,
        "progress",
      ),
      decisions: dedupeAndBoundList(
        rawDecisions,
        limits.maxItemsPerSection,
        limits.maxItemChars,
        truncationState,
        "decisions",
      ),
      evidence: dedupeAndBoundList(
        rawEvidence,
        limits.maxItemsPerSection,
        limits.maxItemChars,
        truncationState,
        "evidence",
      ),
      open_items: dedupeAndBoundList(
        rawOpen,
        limits.maxItemsPerSection,
        limits.maxItemChars,
        truncationState,
        "open_items",
      ),
      next_step: nextStepText,
    },
    filtered_counts: { ...filteredCounts },
    limits: { ...limits },
    truncation: { ...truncationState },
  };

  const markdown = enforceSummaryBudget(record, limits, truncationState);
  record.truncation = { ...truncationState };
  record.summary_chars = markdown.length;

  return { record, markdown };
}
