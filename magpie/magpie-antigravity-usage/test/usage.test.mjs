import test from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { extract } from "../usage.js";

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

test("resolveAgyCli prefers AGY_EXE, then a sibling installation, then PATH", async t => {
  // A real CCCC install may already be next to this plugin. Probe an isolated layout.
  const root = await mkdtemp(join(tmpdir(), "agy-usage-"));
  const plugins = join(root, "extensions", "magpie", "panel");
  const modulePath = join(plugins, "usage.mjs");
  const sibling = join(root, "CCCC", "agy.exe");
  t.after(async () => {
    for (const file of [sibling, modulePath]) {
      await unlink(file).catch(error => { if (error.code !== "ENOENT") throw error; });
    }
    for (const dir of [join(root, "CCCC"), plugins, join(root, "extensions", "magpie"), join(root, "extensions"), root]) {
      await rmdir(dir);
    }
  });
  await mkdir(plugins, { recursive: true });
  await mkdir(join(root, "CCCC"));
  await copyFile(new URL("../usage.js", import.meta.url), modulePath);
  const { resolveAgyCli } = await import(pathToFileURL(modulePath).href);
  assert.equal(await resolveAgyCli({}, "linux"), "agy");
  assert.equal(await resolveAgyCli({}, "win32"), "agy.exe");
  await writeFile(sibling, "");
  assert.equal(await resolveAgyCli({}, "win32"), sibling);
  assert.equal(await resolveAgyCli({ AGY_EXE: "/custom/agy" }, "win32"), "/custom/agy");
});
