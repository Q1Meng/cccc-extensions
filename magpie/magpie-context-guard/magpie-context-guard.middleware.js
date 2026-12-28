import { vocabulary } from "./o200k.js";
import { rules as configuredRules } from "./rules.js";

// o200k_base pre-tokenization, with explicit case variants for the contractions.
const pieces = /[^\r\n\p{L}\p{N}]?[\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}]*[\p{Ll}\p{Lm}\p{Lo}\p{M}]+(?:'[sStTdDmM]|'[vV][eE]|'[lL][lL]|'[rR][eE])?|[^\r\n\p{L}\p{N}]?[\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}]+[\p{Ll}\p{Lm}\p{Lo}\p{M}]*(?:'[sStTdDmM]|'[vV][eE]|'[lL][lL]|'[rR][eE])?|\p{N}{1,3}| ?[^\s\p{L}\p{N}]+[\r\n/]*|\s*[\r\n]+|\s+(?!\S)|\s+/gu;
let ranks;

function envValue(name) {
  try {
    return globalThis.process?.env?.[name];
  } catch {
    return undefined;
  }
}

export function normalizeModel(model) {
  return String(model || "").trim().replace(/^magpie\//, "");
}

export function resolveRules(fallbackRules = configuredRules) {
  const rawJson = envValue("MAGPIE_CONTEXT_GUARD_RULES");
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Ignore malformed env JSON and fall back to static rules.js.
    }
  }
  const envPrefix = envValue("MAGPIE_CONTEXT_GUARD_PREFIX");
  if (envPrefix) {
    const windowTokens = Number(envValue("MAGPIE_CONTEXT_GUARD_WINDOW")) || 272_000;
    const reserveTokens = Number(envValue("MAGPIE_CONTEXT_GUARD_RESERVE")) || 8_000;
    const prefixes = envPrefix.split(",").map(s => s.trim()).filter(Boolean);
    if (prefixes.length > 0) {
      return [{
        name: "env-context-guard",
        prefix: prefixes,
        exact: [],
        window: windowTokens,
        reserve: reserveTokens,
        dryRun: envValue("MAGPIE_CONTEXT_GUARD_DRY_RUN") === "1",
      }];
    }
  }
  return Array.isArray(fallbackRules) ? fallbackRules : [];
}

function asList(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

export function matchRule(modelId, ruleList = resolveRules()) {
  const model = normalizeModel(modelId);
  if (!model) return null;
  for (const rule of ruleList) {
    if (!rule || typeof rule !== "object") continue;
    const windowTokens = Number(rule.window);
    if (!Number.isFinite(windowTokens) || windowTokens <= 0) continue;
    const reserveTokens = Math.max(0, Number.isFinite(Number(rule.reserve)) ? Number(rule.reserve) : 8000);
    const budget = windowTokens - reserveTokens;
    if (budget <= 0) continue;

    const prefixes = asList(rule.prefix);
    const exacts = asList(rule.exact);
    const matchedPrefix = prefixes.some(p => typeof p === "string" && p.length > 0 && model.startsWith(p));
    const matchedExact = exacts.some(e => typeof e === "string" && e.length > 0 && model === e);
    const matchedRegex = rule.regex instanceof RegExp
      ? rule.regex.test(model)
      : (typeof rule.regex === "string" && rule.regex.length > 0 && new RegExp(rule.regex).test(model));

    if (matchedPrefix || matchedExact || matchedRegex) {
      return {
        name: rule.name || "context-guard",
        window: windowTokens,
        reserve: reserveTokens,
        budget,
        dryRun: Boolean(rule.dryRun),
        message: rule.message ||
          `context_length_exceeded: ${rule.name || model} 的上下文窗口为 ${windowTokens} tokens，已预留 ${reserveTokens}。请压缩会话或减少本次输入。`,
      };
    }
  }
  return null;
}

// The vocabulary maps byte strings to merge priority. Bound the work on very long
// undelimited output by processing it in blocks rather than rescanning a whole line.
function countBytes(bytes) {
  if (bytes.length <= 1 || ranks[bytes] !== undefined) return 1;
  const parts = bytes.split("");
  const pairs = [];
  for (let i = 0; i < parts.length - 1; i++) pairs.push(ranks[parts[i] + parts[i + 1]]);
  while (parts.length > 1) {
    let index = -1;
    let best = Infinity;
    for (let i = 0; i < pairs.length; i++) {
      if (pairs[i] < best) {
        best = pairs[i];
        index = i;
      }
    }
    if (index < 0) break;
    parts[index] += parts[index + 1];
    parts.splice(index + 1, 1);
    pairs.splice(index, 1);
    if (index > 0) pairs[index - 1] = ranks[parts[index - 1] + parts[index]];
    if (index < pairs.length) pairs[index] = ranks[parts[index] + parts[index + 1]];
  }
  return parts.length;
}

function toUtf8ByteString(str) {
  let out = "";
  for (let i = 0; i < str.length; i++) {
    let cp = str.charCodeAt(i);
    if (cp < 0x80) {
      out += String.fromCharCode(cp);
    } else if (cp < 0x800) {
      out += String.fromCharCode(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if ((cp & 0xfc00) === 0xd800 && i + 1 < str.length && (str.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      cp = 0x10000 + ((cp & 0x3ff) << 10) + (str.charCodeAt(++i) & 0x3ff);
      out += String.fromCharCode(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    } else {
      out += String.fromCharCode(
        0xe0 | (cp >> 12),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return out;
}

export function countPiece(piece, budget = Infinity) {
  if (!ranks) ranks = Object.setPrototypeOf(JSON.parse(vocabulary), null);
  if (piece.length === 1 && piece.charCodeAt(0) < 128) return 1;
  const bytes = /[^\x00-\x7f]/.test(piece) ? toUtf8ByteString(piece) : piece;
  if (bytes.length <= 96) return countBytes(bytes);
  let tokens = 0;
  for (let i = 0; i < bytes.length; i += 96) {
    tokens += countBytes(bytes.slice(i, i + 96));
    if (tokens > budget) break;
  }
  return tokens;
}

// Decode just the header. Do not fetch referenced media from the network.
export function dimensions(data) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes = [];
  const limit = data.startsWith("/9j/") ? 32768 : 40;
  for (let i = 0; i + 4 <= Math.min(data.length, limit); i += 4) {
    let n = 0;
    for (let j = 0; j < 4; j++) {
      const symbol = alphabet.indexOf(data[i + j]);
      if (symbol < 0) return;
      n = n * 64 + symbol;
    }
    bytes.push(n >> 16, (n >> 8) & 255, n & 255);
  }
  if (bytes.length < 24) return;
  const be16 = i => bytes[i] * 256 + bytes[i + 1];
  const le16 = i => bytes[i] + bytes[i + 1] * 256;
  if (data.startsWith("iVBORw0KGgo")) return [be16(16) * 65536 + be16(18), be16(20) * 65536 + be16(22)];
  if (data.startsWith("R0lGOD")) return [le16(6), le16(8)];
  if (data.startsWith("/9j/")) {
    for (let i = 2; i + 9 < bytes.length && bytes[i] === 255;) {
      const marker = bytes[i + 1];
      if (marker >= 192 && marker <= 195) return [be16(i + 7), be16(i + 5)];
      i += 2 + be16(i + 2);
    }
  }
  if (data.startsWith("UklGR") && bytes.length >= 30) {
    const kind = String.fromCharCode(...bytes.slice(12, 16));
    if (kind === "VP8 ") return [le16(26) & 16383, le16(28) & 16383];
    if (kind === "VP8X") return [1 + le16(24) + bytes[26] * 65536, 1 + le16(27) + bytes[29] * 65536];
    if (kind === "VP8L") return [1 + (le16(21) & 16383), 1 + ((le16(22) >> 6) | (bytes[24] & 15) << 10)];
  }
}

export function imageTokens(part) {
  const detail = part.detail || part.image_url?.detail;
  if (detail === "low") return 320;
  const max = detail === "high" ? 2600 : 30100;
  const url = part.image_url?.url || part.image_url || part.url;
  const data = typeof url === "string" && url.startsWith("data:image/")
    ? url.slice(url.indexOf(",") + 1) : part.source?.data;
  if (typeof data !== "string") return max;
  const size = dimensions(data);
  if (!size || !size[0] || !size[1]) return max;
  const patches = Math.ceil(size[0] / 32) * Math.ceil(size[1] / 32);
  return Math.min(max, patches + 96);
}

export function estimateBodyTokens(body, budget = Infinity) {
  // Never retain prompts, tools or previous conversations between calls.
  const memo = new Map();
  let total = 0;

  function text(value) {
    if (!value || total > budget) return;
    if (!ranks) ranks = Object.setPrototypeOf(JSON.parse(vocabulary), null);
    for (let start = 0; start < value.length;) {
      let end = Math.min(value.length, start + 16384);
      if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end++;
      for (const piece of value.slice(start, end).match(pieces) || []) {
        let count = memo.get(piece);
        if (count === undefined) {
          count = countPiece(piece, budget);
          if (memo.size < 50000) memo.set(piece, count);
        }
        total += count;
        if (total > budget) return;
      }
      start = end;
    }
  }

  function visit(value) {
    if (total > budget || value == null) return;
    if (typeof value === "string") return text(value);
    if (typeof value !== "object") return text(String(value));
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item);
        if (total > budget) return;
      }
      return;
    }
    if (value.type === "input_image" || value.type === "image_url" || value.type === "image") {
      total += imageTokens(value);
      return;
    }
    // Tokenize message content, function arguments and outputs as text rather
    // than charging the JSON protocol envelope for every field and call ID.
    if (value.role || value.type) total += 4;
    for (const key of Object.keys(value)) {
      if (key === "encrypted_content" && value.type === "reasoning") continue;
      if (key === "encrypted_content" && value.type === "compaction" && typeof value[key] === "string") {
        total += Math.ceil(value[key].length / 5);
        continue;
      }
      if (key === "id" || key === "call_id" || key === "status" || key === "type") continue;
      visit(value[key]);
    }
  }

  for (const key of Object.keys(body)) {
    if (key === "tools" || key === "functions" || key === "response_format") {
      text(JSON.stringify(body[key]));
    } else {
      visit(body[key]);
    }
    if (total > budget) return total;
  }
  return total;
}

export function overBudget(body, budget) {
  // A UTF-16 unit needs at most three UTF-8 bytes. Short text requests don't
  // require loading the vocabulary. An image URL can expand into many patches.
  const raw = JSON.stringify(body);
  if (raw.length * 3 < budget && !/"(?:image|input_image|image_url|file_id|input_file)"/.test(raw)) {
    return false;
  }
  return estimateBodyTokens(body, budget) > budget;
}

export function onRequest(body, ctx, ruleList = resolveRules()) {
  const model = ctx?.model || body?.model || "";
  const rule = matchRule(model, ruleList);
  if (!rule) return;
  try {
    if (overBudget(body, rule.budget)) {
      if (rule.dryRun) {
        console.warn(`[magpie-context-guard] dry-run exceeded budget (${rule.budget}) for ${normalizeModel(model)}`);
        return;
      }
      ctx.reject(400, rule.message);
    }
  } catch {
    if (!rule.dryRun) {
      ctx.reject(400, `magpie-context-guard: 上下文计数失败 (${rule.name})，请检查本机网关插件。`);
    }
  }
}
