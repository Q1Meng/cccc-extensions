import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, stat, mkdir, rmdir, rename, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL(".", import.meta.url));
const out = join(root, "ui", "snapshot.js");
const lock = join(root, ".refreshing");
const prefix = "window.usageSnapshot=";
const legacyKeys = ["gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly"];

function clampPercent(fraction) {
  return Math.round(Math.min(1, Math.max(0, fraction)) * 1000) / 10;
}

/**
 * Allow-list quota fields only (never retain account email, conversation IDs, or tokens).
 * Extracts both structured `groups` (supports any future buckets) and backward-compatible `values`.
 */
export function extract(result) {
  if (result?.status !== "SUCCESS" || result?.command?.name !== "usage") {
    throw new Error("unavailable");
  }
  const rawGroups = result?.command?.data?.groups;
  if (!Array.isArray(rawGroups)) {
    throw new Error("no recognized usage data");
  }
  const values = {};
  const groups = [];
  for (const rawGroup of rawGroups.slice(0, 16)) {
    const buckets = [];
    for (const b of (rawGroup?.buckets || []).slice(0, 16)) {
      if (!Number.isFinite(b?.remaining_fraction) || b.remaining_fraction < 0 || b.remaining_fraction > 1) {
        continue;
      }
      const pct = clampPercent(b.remaining_fraction);
      const ts = Date.parse(b.reset_time);
      const reset = Number.isFinite(ts) ? ts : null;
      const id = typeof b.id === "string" ? b.id.slice(0, 80) : "";
      if (legacyKeys.includes(id)) {
        values[id] = [pct, reset];
      }
      buckets.push({
        id: id || `${buckets.length}`,
        name: String(b.name || b.window || id || "Quota").slice(0, 120),
        window: String(b.window || "").slice(0, 32),
        percent: pct,
        reset,
      });
    }
    if (buckets.length > 0) {
      groups.push({
        name: String(rawGroup?.name || "Subscription").slice(0, 120),
        buckets,
      });
    }
  }
  if (groups.length === 0 && Object.keys(values).length === 0) {
    throw new Error("no recognized usage data");
  }
  return { values, groups };
}

export async function resolveAgyCli(env = process.env, platform = process.platform) {
  if (env.AGY_EXE && env.AGY_EXE.trim()) {
    return env.AGY_EXE.trim();
  }
  const exeName = platform === "win32" ? "agy.exe" : "agy";
  const siblingCandidates = [
    join(root, "..", "..", "CCCC", exeName),
    join(root, "..", "..", "..", "CCCC", exeName),
  ];
  for (const candidate of siblingCandidates) {
    try {
      await stat(candidate);
      return candidate;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  return exeName;
}

async function query() {
  const env = {};
  for (const key of [
    "SystemRoot", "WINDIR", "USERPROFILE", "HOME", "LOCALAPPDATA", "APPDATA",
    "XDG_CONFIG_HOME", "TEMP", "TMP", "PATH", "PATHEXT", "ProgramData",
    "HOMEDRIVE", "HOMEPATH", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const cli = await resolveAgyCli();
  const { stdout } = await promisify(execFile)(cli, ["usage", "--json"], {
    cwd: root,
    env,
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 512 * 1024,
    encoding: "utf8",
  });
  return extract(JSON.parse(stdout));
}

async function cached() {
  try {
    const raw = (await readFile(out, "utf8")).trim();
    if (!raw.startsWith(prefix)) return null;
    const data = JSON.parse(raw.slice(prefix.length).replace(/;\s*$/, ""));
    const values = {};
    for (const id of legacyKeys) {
      const b = data.values?.[id];
      if (Number.isFinite(b?.[0])) {
        values[id] = [b[0], Number.isFinite(b[1]) ? b[1] : null];
      }
    }
    const groups = Array.isArray(data.groups) ? data.groups : [];
    return {
      at: Number(data.at) || 0,
      checked: Number(data.checked) || 0,
      values,
      groups,
      failed: !!data.failed,
    };
  } catch {
    return null;
  }
}

export async function refresh(manual = false) {
  const cooldownMs = manual
    ? Number(process.env.MAGPIE_ANTIGRAVITY_COOLDOWN_MS) || 60_000
    : Number(process.env.MAGPIE_ANTIGRAVITY_CACHE_MS) || 900_000;
  const previous = await cached();
  if (Date.now() - (previous?.checked || 0) < cooldownMs) return previous;

  try {
    await mkdir(lock);
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    const info = await stat(lock).catch(() => null);
    if (info && Date.now() - info.mtimeMs > 90_000) {
      await rmdir(lock).catch(() => {});
    }
    return previous;
  }

  const temp = `${out}.tmp.${process.pid}`;
  try {
    let data;
    try {
      const parsed = await query();
      data = {
        values: parsed.values,
        groups: parsed.groups,
        at: Date.now(),
        checked: Date.now(),
        failed: false,
      };
    } catch {
      data = {
        values: previous?.values ?? {},
        groups: previous?.groups ?? [],
        at: previous?.at || 0,
        checked: Date.now(),
        failed: true,
      };
    }
    await writeFile(temp, `${prefix}${JSON.stringify(data)};\n`, "utf8");
    await rename(temp, out);
    return data;
  } finally {
    await unlink(temp).catch(() => {});
    await rmdir(lock).catch(() => {});
  }
}
