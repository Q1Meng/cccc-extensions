/**
 * Active rules for magpie-context-guard.
 * Customize the entries below (or set MAGPIE_CONTEXT_GUARD_RULES /
 * MAGPIE_CONTEXT_GUARD_PREFIX / MAGPIE_CONTEXT_GUARD_WINDOW /
 * MAGPIE_CONTEXT_GUARD_RESERVE in the Magpie process environment).
 *
 * See `rules.example.js` for additional examples.
 */
export const rules = [
  {
    name: "default-272k",
    prefix: ["gpt/"],
    exact: [],
    window: 272_000,
    reserve: 8_000,
  },
];
