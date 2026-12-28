import { refresh } from "./usage.js";

const data = await refresh(true).catch(() => null);
if (!data?.at || data.failed) {
  console.error("Quota unavailable. Check the official Antigravity CLI (agy) sign-in or set AGY_EXE.");
  process.exitCode = 1;
} else {
  console.log("Subscription limits checked:", new Date(data.at).toLocaleString(), data.values);
}
