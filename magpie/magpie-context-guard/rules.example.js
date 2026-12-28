/**
 * Example rule configuration for magpie-context-guard.
 * Copy or edit `rules.js` to match your own Magpie providers / model routes.
 *
 * Each rule supports:
 *   - name:    string             (identifier shown in default error / dryRun log)
 *   - prefix:  string | string[]  (model ID prefix after stripping optional "magpie/")
 *   - exact:   string | string[]  (exact model ID match)
 *   - regex:   RegExp             (optional custom model matcher)
 *   - window:  number             (total context window in tokens)
 *   - reserve: number             (reserved tokens for output & protocol overhead, default 8000)
 *   - message: string             (optional custom HTTP 400 message)
 *   - dryRun:  boolean            (if true, only warn in console without rejecting)
 */
export const rules = [
  {
    name: "relay-272k",
    prefix: ["gpt/"],
    exact: ["my-custom-272k-model"],
    window: 272_000,
    reserve: 8_000,
  },
  {
    name: "compact-128k-relay",
    prefix: ["my-128k-relay/"],
    window: 128_000,
    reserve: 6_000,
    dryRun: false,
  },
];
