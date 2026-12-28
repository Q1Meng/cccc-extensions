import test from "node:test";
import assert from "node:assert/strict";
import {
  dimensions,
  estimateBodyTokens,
  imageTokens,
  matchRule,
  onRequest,
  overBudget,
} from "../magpie-context-guard.middleware.js";

// Valid 1x1 PNG base64 header (width=1, height=1)
const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
// Valid 2x3 GIF89a header
const GIF_2X3 = "R0lGODlhAgADAIAAAAAAAAAAACH5BAEAAAAALAAAAAACAAMAAAIChF8AOw==";

test("matchRule strips magpie/ prefix and matches prefix, exact, and regex rules", () => {
  const rules = [
    { name: "relay-a", prefix: ["relay-a/"], window: 272_000, reserve: 8_000 },
    { name: "exact-b", exact: "special-model", window: 128_000, reserve: 4_000 },
    { name: "regex-c", regex: "^custom-[0-9]+$", window: 64_000, reserve: 2_000 },
  ];
  assert.equal(matchRule("magpie/relay-a/gpt-x", rules)?.budget, 264_000);
  assert.equal(matchRule("special-model", rules)?.budget, 124_000);
  assert.equal(matchRule("magpie/custom-42", rules)?.budget, 62_000);
  assert.equal(matchRule("other/model", rules), null);
});

test("dimensions decodes PNG and GIF headers without network access", () => {
  assert.deepEqual(dimensions(PNG_1X1), [1, 1]);
  assert.deepEqual(dimensions(GIF_2X3), [2, 3]);
  assert.equal(imageTokens({ type: "image_url", image_url: { url: `data:image/png;base64,${PNG_1X1}` } }), 97);
  assert.equal(imageTokens({ type: "image_url", detail: "low", image_url: { url: "https://example.com/a.png" } }), 320);
});

test("overBudget fast-paths small text and catches large text + compaction payloads", () => {
  const small = { model: "gpt/test", messages: [{ role: "user", content: "Hello world 你好世界" }] };
  assert.equal(overBudget(small, 2000), false);
  const count = estimateBodyTokens(small, 2000);
  assert.ok(count > 5 && count < 40, `unexpected token estimate: ${count}`);

  const large = {
    model: "gpt/test",
    messages: [{ role: "user", content: "token ".repeat(400) }],
  };
  assert.equal(overBudget(large, 150), true);
  assert.equal(overBudget(large, 1000), false);

  // Reasoning encrypted_content is skipped; compaction encrypted_content is charged ~length/5.
  const reasoning = {
    input: [{ type: "reasoning", encrypted_content: "x".repeat(5000) }],
  };
  assert.equal(overBudget(reasoning, 500), false);

  const compaction = {
    input: [{ type: "compaction", encrypted_content: "x".repeat(5000) }],
  };
  assert.equal(overBudget(compaction, 500), true);
});

test("onRequest rejects over-budget requests and honors dryRun", () => {
  const rules = [{ name: "tight", prefix: "relay/", window: 120, reserve: 20 }];
  let rejected = null;
  const ctx = {
    model: "magpie/relay/model-1",
    reject(status, message) {
      rejected = { status, message };
    },
  };
  const body = { model: "relay/model-1", messages: [{ role: "user", content: "word ".repeat(200) }] };
  onRequest(body, ctx, rules);
  assert.equal(rejected?.status, 400);
  assert.match(rejected?.message, /120/);

  let dryRejected = null;
  onRequest(body, { model: "relay/model-1", reject: (s, m) => { dryRejected = { s, m }; } }, [
    { ...rules[0], dryRun: true },
  ]);
  assert.equal(dryRejected, null);
});
