import { execFile, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const collector = fileURLToPath(new URL("./collect.py", import.meta.url));

/**
 * Resolve a working Python 3 executable without hardcoding local drive paths.
 * Priority: CCCC_PYTHON -> PYTHON -> py -3 (Windows) -> python3 -> python.
 */
export function resolvePython(env = process.env, platform = process.platform) {
  const candidates = [];
  if (env.CCCC_PYTHON?.trim()) candidates.push([env.CCCC_PYTHON.trim(), []]);
  if (env.PYTHON?.trim()) candidates.push([env.PYTHON.trim(), []]);
  if (platform === "win32") {
    candidates.push(["py", ["-3"]], ["python", []], ["python3", []]);
  } else {
    candidates.push(["python3", []], ["python", []]);
  }
  for (const [cmd, prefixArgs] of candidates) {
    const probe = spawnSync(cmd, [...prefixArgs, "--version"], {
      windowsHide: true,
      timeout: 5000,
      stdio: "ignore",
    });
    if (!probe.error && probe.status === 0) {
      return { cmd, prefixArgs };
    }
  }
  return { cmd: platform === "win32" ? "python" : "python3", prefixArgs: [] };
}

export function runCollector(extraArgs = [], callback) {
  const { cmd, prefixArgs } = resolvePython();
  const args = [...prefixArgs, "-I", "-B", "-X", "utf8", collector, ...extraArgs];
  return execFile(
    cmd,
    args,
    {
      windowsHide: true,
      timeout: 50_000,
      maxBuffer: 128 * 1024,
    },
    callback,
  );
}

// Magpie loads this as a page plugin. Keep the work off its request path.
export const CcccGroupUsage = async () => {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    runCollector([], (error) => {
      running = false;
      if (error) console.warn("[magpie-cccc-usage] 统计更新失败，保留上次快照");
    });
  };
  setTimeout(tick, 3500).unref?.();
  setInterval(tick, 60_000).unref?.();
  return {};
};
