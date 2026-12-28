import test from "node:test";
import assert from "node:assert/strict";
import { extract, resolveAgyCli } from "../usage.js";

test("extract parses dynamic groups and legacy buckets while stripping account fields", () => {
  const parsed = extract({
    status: "SUCCESS",
    account_email: "private@example.com",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini",
            buckets: [
              { id: "gemini-5h", window: "5h", remaining_fraction: 0.875, reset_time: "2027-01-01T12:00:00Z" },
              { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.5, reset_time: "invalid" },
            ],
          },
          {
            name: "Extra Models",
            buckets: [
              { id: "extra-daily", name: "Daily Pool", window: "daily", remaining_fraction: 0.42 },
            ],
          },
        ],
      },
    },
  });

  assert.equal(parsed.values["gemini-5h"][0], 87.5);
  assert.equal(parsed.values["gemini-weekly"][0], 50);
  assert.equal(parsed.values["gemini-weekly"][1], null);
  assert.equal(parsed.groups.length, 2);
  assert.equal(parsed.groups[1].buckets[0].id, "extra-daily");
  assert.equal(parsed.groups[1].buckets[0].percent, 42);
  assert.ok(!JSON.stringify(parsed).includes("private@example.com"));
});

test("extract rejects non-success or empty responses", () => {
  assert.throws(() => extract({ status: "ERROR", command: { name: "usage", data: { groups: [] } } }));
  assert.throws(() => extract({ status: "SUCCESS", command: { name: "usage", data: { groups: [] } } }));
});

test("resolveAgyCli honors AGY_EXE and platform defaults", async () => {
  assert.equal(await resolveAgyCli({ AGY_EXE: "/custom/agy" }, "linux"), "/custom/agy");
  assert.equal(await resolveAgyCli({}, "linux"), "agy");
  assert.equal(await resolveAgyCli({}, "win32"), "agy.exe");
});
