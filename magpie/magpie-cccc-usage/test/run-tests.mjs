import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolvePython } from "../index.js";

const testFile = fileURLToPath(new URL("./test_collect.py", import.meta.url));
const { cmd, prefixArgs } = resolvePython();
const res = spawnSync(cmd, [...prefixArgs, "-X", "utf8", testFile], { stdio: "inherit" });
process.exit(res.status ?? 1);
