import { runCollector } from "./collector.js";

runCollector(["--force"], (error, stdout, stderr) => {
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  if (error) {
    console.error("[magpie-cccc-usage] Refresh failed:", error.message);
    process.exitCode = 1;
  } else {
    console.log("[magpie-cccc-usage] Snapshot refreshed.");
  }
});
