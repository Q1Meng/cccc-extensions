export const SCHEMA_VERSION = "cccc.task_handoff.v1";
export const CHECKPOINT_SCHEMA_VERSION = "cccc.task_handoff_checkpoint.v1";
export const HANDOFF_GENERATOR = "cccc-demo-task-handoff";
export const HANDOFF_EVENT_MARKER = "[cccc-task-handoff]";

// Strict safe identifier for filesystem isolation by (group_id, task_id).
export const STRICT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const DEFAULT_LIMITS = Object.freeze({
  maxInputEvents: 40,
  maxEventTextChars: 400,
  maxItemsPerSection: 8,
  maxItemChars: 240,
  maxGoalChars: 300,
  maxNextStepChars: 300,
  maxSummaryChars: 3200,
});

// Explicit allowlist for task properties copied into shared handoff inputs.
export const ALLOWED_TASK_FIELDS = new Set([
  "id",
  "title",
  "status",
  "priority",
  "assignee",
  "handoff_to",
  "waiting_on",
  "blocked_by",
  "checklist",
  "notes",
  "outcome",
  "rev",
  "updated_at",
]);

// Explicit deny markers for credential scrubbing inside allowed shareable text.
export const CREDENTIAL_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi,
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{10,}\b/g,
  /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|cookie|authorization)\s*[:=]\s*["']?[^\s"',;]{6,}["']?/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];
