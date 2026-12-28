import {
  CREDENTIAL_PATTERNS,
  HANDOFF_EVENT_MARKER,
  HANDOFF_GENERATOR,
  STRICT_ID_RE,
} from "./constants.mjs";

export function assertSafeId(value, label) {
  const normalized = String(value ?? "").trim();
  if (!STRICT_ID_RE.test(normalized) || normalized.includes("..")) {
    throw new Error(`Invalid ${label}: "${normalized}" (must match ${STRICT_ID_RE} without "..")`);
  }
  return normalized;
}

export function scrubCredentials(text, counts) {
  let out = String(text ?? "");
  let redactedHere = 0;
  for (const pattern of CREDENTIAL_PATTERNS) {
    pattern.lastIndex = 0;
    out = out.replace(pattern, () => {
      redactedHere += 1;
      return "[REDACTED_CREDENTIAL]";
    });
  }
  if (redactedHere > 0 && counts) {
    counts.redacted_credentials += redactedHere;
  }
  return out;
}

export function isSelfGeneratedEvent(event) {
  if (!event || typeof event !== "object") return false;
  const kind = String(event.kind ?? "").trim().toLowerCase();
  if (kind === "handoff.record" || kind.startsWith("handoff.")) return true;

  const data = event.data && typeof event.data === "object" ? event.data : {};
  if (data.generated_by === HANDOFF_GENERATOR) return true;
  if (data.handoff_marker === true) return true;

  const refs = Array.isArray(data.refs) ? data.refs : [];
  if (refs.some((ref) => ref && ref.kind === "handoff_self_marker")) return true;

  const text = String(data.text ?? "");
  if (text.includes(HANDOFF_EVENT_MARKER)) return true;

  return false;
}

/**
 * Default-deny shareability gate for chat events.
 * Strictly requires explicit `visibility === "group"` (rejects missing/unknown visibility
 * even if `shareable: true` is present, as well as any private/DM/opt-out markers).
 */
export function isExplicitlyShareableEvent(event) {
  if (!event || typeof event !== "object") return false;
  const data = event.data && typeof event.data === "object" ? event.data : {};

  const visibility = String(data.visibility ?? "").trim().toLowerCase();
  if (visibility !== "group") {
    return false;
  }
  if (
    data.private === true ||
    data.is_private === true ||
    data.dm === true ||
    data.shareable === false ||
    String(data.channel ?? "").trim().toLowerCase() === "private"
  ) {
    return false;
  }

  return true;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strict task association gate so events from other groups or other tasks never leak in.
 */
export function eventMatchesGroupAndTask(event, groupId, taskId) {
  if (!event || typeof event !== "object") {
    return { matches: false, reason: "invalid_event" };
  }
  const eventGroup = String(event.group_id ?? "").trim();
  if (eventGroup && eventGroup !== groupId) {
    return { matches: false, reason: "other_group" };
  }

  const data = event.data && typeof event.data === "object" ? event.data : {};
  const refs = Array.isArray(data.refs) ? data.refs : [];
  const taskRefs = refs
    .filter((ref) => ref && ref.kind === "task_ref" && typeof ref.task_id === "string")
    .map((ref) => ref.task_id.trim());

  if (taskRefs.length > 0) {
    if (taskRefs.includes(taskId)) {
      return { matches: true, reason: "task_ref" };
    }
    return { matches: false, reason: "other_task_ref" };
  }

  const explicitTaskId = String(event.task_id ?? data.task_id ?? "").trim();
  if (explicitTaskId) {
    return explicitTaskId === taskId
      ? { matches: true, reason: "explicit_task_id" }
      : { matches: false, reason: "other_explicit_task_id" };
  }

  // Fallback: exact bounded token mention of taskId in shareable text (e.g. "T004").
  const text = String(data.text ?? "");
  const tokenRe = new RegExp(`(^|[^A-Za-z0-9_-])${escapeRegExp(taskId)}([^A-Za-z0-9_-]|$)`);
  if (tokenRe.test(text)) {
    return { matches: true, reason: "task_token" };
  }
  return { matches: false, reason: "unrelated_task" };
}

/**
 * Extract ONLY allowlisted public fields from a CCCC task object.
 * Ignores any private/personal/secret keys attached to the raw object.
 */
export function sanitizeTask(rawTask, taskId, counts) {
  if (!rawTask || typeof rawTask !== "object") return null;
  if (String(rawTask.id ?? "").trim() !== taskId) return null;

  const checklist = Array.isArray(rawTask.checklist)
    ? rawTask.checklist
        .filter((item) => item && typeof item === "object" && item.private !== true)
        .map((item) => ({
          id: String(item.id ?? "").trim(),
          status: String(item.status ?? "pending").trim().toLowerCase(),
          text: scrubCredentials(String(item.text ?? "").trim(), counts),
        }))
        .filter((item) => item.text.length > 0)
    : [];

  const blockedBy = Array.isArray(rawTask.blocked_by)
    ? rawTask.blocked_by.map((item) => String(item ?? "").trim()).filter(Boolean)
    : [];

  return {
    id: taskId,
    title: scrubCredentials(String(rawTask.title ?? "").trim(), counts),
    status: String(rawTask.status ?? "planned").trim().toLowerCase(),
    priority: String(rawTask.priority ?? "").trim(),
    assignee: String(rawTask.assignee ?? "").trim(),
    handoff_to: String(rawTask.handoff_to ?? "").trim(),
    waiting_on: String(rawTask.waiting_on ?? "none").trim(),
    blocked_by: blockedBy,
    checklist,
    notes: scrubCredentials(String(rawTask.notes ?? "").trim(), counts),
    outcome: scrubCredentials(String(rawTask.outcome ?? "").trim(), counts),
    rev: Number.isFinite(Number(rawTask.rev)) ? Number(rawTask.rev) : 0,
    updated_at: String(rawTask.updated_at ?? "").trim(),
  };
}

/**
 * Extract ONLY explicitly shareable (`shareable === true`), task-scoped execution fields
 * from agent_states. Ordinary per-actor working memory without explicit opt-in is skipped
 * by default so private-mail memos or stale personal blockers never leak into shared handoffs.
 * Personal fields (`persona_notes`, `user_model`, `private_notes`, `environment_summary`,
 * `commitments`, `open_loops`, credentials) are NEVER read or copied even when shareable.
 */
export function sanitizeAgentStates(rawStates, taskId, counts) {
  if (!Array.isArray(rawStates)) return [];
  const results = [];
  for (const state of rawStates) {
    if (!state || typeof state !== "object") continue;
    const hot = state.hot && typeof state.hot === "object" ? state.hot : {};
    const warm = state.warm && typeof state.warm === "object" ? state.warm : {};

    // Count dropped personal fields for audit transparency without storing their content.
    for (const personalKey of ["persona_notes", "user_model", "private_notes", "environment_summary"]) {
      if (warm[personalKey] || state[personalKey]) {
        counts.personal_fields_stripped += 1;
      }
    }

    if (String(hot.active_task_id ?? "").trim() !== taskId) continue;

    // Default-deny: per-actor working memory requires explicit `shareable: true` opt-in.
    if (state.shareable !== true || hot.private === true) {
      counts.private_states_skipped += 1;
      continue;
    }

    const blockers = Array.isArray(hot.blockers)
      ? hot.blockers
          .map((item) => scrubCredentials(String(item ?? "").trim(), counts))
          .filter(Boolean)
      : [];

    results.push({
      actor_id: String(state.id ?? state.actor_id ?? "").trim(),
      focus: scrubCredentials(String(hot.focus ?? "").trim(), counts),
      next_action: scrubCredentials(String(hot.next_action ?? "").trim(), counts),
      blockers,
      what_changed: scrubCredentials(String(warm.what_changed ?? "").trim(), counts),
    });
  }
  return results.sort((a, b) => a.actor_id.localeCompare(b.actor_id));
}

export function sanitizeCoordinationBrief(coordination, counts) {
  const brief =
    coordination && typeof coordination === "object" && coordination.brief && typeof coordination.brief === "object"
      ? coordination.brief
      : null;
  if (!brief || brief.shareable === false) return null;
  const constraints = Array.isArray(brief.constraints)
    ? brief.constraints
        .map((item) => scrubCredentials(String(item ?? "").trim(), counts))
        .filter(Boolean)
    : [];
  return {
    objective: scrubCredentials(String(brief.objective ?? "").trim(), counts),
    current_focus: scrubCredentials(String(brief.current_focus ?? "").trim(), counts),
    constraints,
  };
}

export function filterShareableEvents(rawEvents, groupId, taskId, counts) {
  if (!Array.isArray(rawEvents)) return [];
  const accepted = [];
  for (const event of rawEvents) {
    if (!event || typeof event !== "object") continue;

    if (isSelfGeneratedEvent(event)) {
      counts.self_generated_skipped += 1;
      continue;
    }

    const kind = String(event.kind ?? "chat.message").trim();
    if (kind !== "chat.message") {
      counts.non_chat_events_skipped += 1;
      continue;
    }

    if (!isExplicitlyShareableEvent(event)) {
      counts.private_events_skipped += 1;
      continue;
    }

    const scopeMatch = eventMatchesGroupAndTask(event, groupId, taskId);
    if (!scopeMatch.matches) {
      if (scopeMatch.reason === "other_group") {
        counts.other_group_events_skipped += 1;
      } else {
        counts.other_task_events_skipped += 1;
      }
      continue;
    }

    const data = event.data && typeof event.data === "object" ? event.data : {};
    const text = scrubCredentials(String(data.text ?? "").trim(), counts);
    if (!text) continue;

    accepted.push({
      id: String(event.id ?? "").trim(),
      ts: String(event.ts ?? "").trim(),
      by: String(event.by ?? data.actor_id ?? "").trim(),
      section_hint: String(data.handoff_section ?? "").trim().toLowerCase(),
      text,
    });
  }

  // Deterministic ordering by timestamp then event id.
  accepted.sort((a, b) => {
    const tsCmp = a.ts.localeCompare(b.ts);
    return tsCmp !== 0 ? tsCmp : a.id.localeCompare(b.id);
  });
  return accepted;
}
