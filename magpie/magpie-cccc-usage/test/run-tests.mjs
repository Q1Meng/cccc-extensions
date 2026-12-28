import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolvePython } from "../collector.js";
import * as plugin from "../index.js";

// Magpie invokes all exported functions with a host object and plugin options.
const entries = Object.values(plugin).filter(value => typeof value === "function");
assert.deepEqual(entries, [plugin.CcccGroupUsage]);
assert.deepEqual(await entries[0]({ client: {}, directory: "." }, {}), {});

const testDir = fileURLToPath(new URL(".", import.meta.url));
const { cmd, prefixArgs } = resolvePython();
const args = [...prefixArgs, "-X", "utf8", "-m", "unittest", "discover", "-s", testDir, "-p", "test_*.py"];
const res = spawnSync(cmd, args, { stdio: "inherit" });
process.exit(res.status ?? 1);
