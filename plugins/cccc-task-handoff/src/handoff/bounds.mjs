import { DEFAULT_LIMITS } from "./constants.mjs";

export function resolveLimits(overrides = {}) {
  const positiveInt = (value, fallback, min = 1) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < min) return fallback;
    return Math.floor(parsed);
  };
  return {
    maxInputEvents: positiveInt(overrides.maxInputEvents, DEFAULT_LIMITS.maxInputEvents),
    maxEventTextChars: positiveInt(overrides.maxEventTextChars, DEFAULT_LIMITS.maxEventTextChars, 20),
    maxItemsPerSection: positiveInt(overrides.maxItemsPerSection, DEFAULT_LIMITS.maxItemsPerSection),
    maxItemChars: positiveInt(overrides.maxItemChars, DEFAULT_LIMITS.maxItemChars, 20),
    maxGoalChars: positiveInt(overrides.maxGoalChars, DEFAULT_LIMITS.maxGoalChars, 20),
    maxNextStepChars: positiveInt(overrides.maxNextStepChars, DEFAULT_LIMITS.maxNextStepChars, 20),
    maxSummaryChars: positiveInt(overrides.maxSummaryChars, DEFAULT_LIMITS.maxSummaryChars, 200),
  };
}

const TRUNCATION_SUFFIX = "…[truncated]";

export function clampText(raw, maxChars, truncationState, fieldName) {
  const normalized = String(raw ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\s+/g, " ")
    .trim();
  if (normalized.length <= maxChars) return normalized;
  if (truncationState) {
    truncationState.text_truncated = true;
    if (fieldName && !truncationState.truncated_fields.includes(fieldName)) {
      truncationState.truncated_fields.push(fieldName);
    }
  }
  if (maxChars <= TRUNCATION_SUFFIX.length) {
    return normalized.slice(0, maxChars);
  }
  return normalized.slice(0, maxChars - TRUNCATION_SUFFIX.length).trimEnd() + TRUNCATION_SUFFIX;
}

/**
 * Clamp multi-line event text while preserving explicit newline structure so
 * multi-line messages (e.g. decision + next + evidence on separate lines) keep
 * their line boundaries for downstream section classification.
 */
export function clampMultilineText(raw, maxChars, truncationState, fieldName) {
  const lines = String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);
  const normalized = lines.join("\n");
  if (normalized.length <= maxChars) return normalized;
  if (truncationState) {
    truncationState.text_truncated = true;
    if (fieldName && !truncationState.truncated_fields.includes(fieldName)) {
      truncationState.truncated_fields.push(fieldName);
    }
  }
  if (maxChars <= TRUNCATION_SUFFIX.length) {
    return normalized.slice(0, maxChars);
  }
  return normalized.slice(0, maxChars - TRUNCATION_SUFFIX.length).trimEnd() + TRUNCATION_SUFFIX;
}

export function boundInputEvents(events, limits, truncationState) {
  let list = Array.isArray(events) ? events : [];
  let droppedEvents = 0;
  if (list.length > limits.maxInputEvents) {
    droppedEvents = list.length - limits.maxInputEvents;
    // Keep the most recent events in chronological order.
    list = list.slice(list.length - limits.maxInputEvents);
    if (truncationState) {
      truncationState.input_events_dropped += droppedEvents;
    }
  }
  return list.map((event) => ({
    ...event,
    text: clampMultilineText(event.text, limits.maxEventTextChars, truncationState, "event_text"),
  }));
}

export function dedupeAndBoundList(items, maxItems, maxItemChars, truncationState, sectionName) {
  const seen = new Set();
  const out = [];
  for (const raw of items) {
    const clamped = clampText(raw, maxItemChars, truncationState, sectionName);
    if (!clamped) continue;
    const normKey = clamped.toLowerCase();
    if (seen.has(normKey)) continue;
    seen.add(normKey);
    out.push(clamped);
  }
  if (out.length > maxItems) {
    if (truncationState) {
      truncationState.section_items_dropped += out.length - maxItems;
      if (!truncationState.truncated_fields.includes(sectionName)) {
        truncationState.truncated_fields.push(sectionName);
      }
    }
    return out.slice(out.length - maxItems);
  }
  return out;
}

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys
    .filter((key) => value[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}
