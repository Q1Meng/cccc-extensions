# Contributing to cccc-extensions

Thank you for your interest in contributing!

## Repository Layout

- `cccc/` — Ordered patch layers (`01`–`15`) targeting upstream `ChesterRa/cccc` (`v0.4.91`).
- `magpie/` — Standalone Magpie gateway plugins (`magpie-cccc-usage`, `magpie-antigravity-usage`, `magpie-context-guard`).
- `plugins/` — Declarative CCCC Extension Center JSON plugins (`v1` schema) and the standalone `cccc-task-handoff` CLI/MCP plugin.
- `desktop/windows-tray/` — Optional Windows `.NET Framework 4.8` desktop tray companion.
- `scripts/` — Cross-platform patch replay, build, smoke test, and Magpie registration scripts.

## Before Opening a Pull Request

1. **Keep runtime data private.** Commit only the empty placeholder for `ui/snapshot.js`. Exclude `ui/preview-state.js`, `state/ownership.json`, credentials, and machine-specific paths.
2. **Run all plugin test suites**:
   ```bash
   node --test magpie/magpie-context-guard/test/guard.test.mjs
   node --test magpie/magpie-antigravity-usage/test/usage.test.mjs
   node magpie/magpie-cccc-usage/test/run-tests.mjs
   node --test plugins/agy-preview/bridge.test.cjs
   node --test plugins/cccc-task-handoff/tests/task-handoff.test.mjs plugins/cccc-task-handoff/tests/mcp-server.test.mjs
   ```
3. **Verify CCCC patch layers** (if modifying `cccc/`):
   ```bash
   python scripts/kit.py apply 0.4.91 /tmp/cccc-verify
   ```
   Make sure every `manifest.json` SHA-256 and `cccc/baseline.json` hash matches cleanly.
