"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const z = require("node:zlib"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { EventEmitter } = require("node:events");
const { Member } = require("./bridge.cjs");
const { measure } = require("./transport.cjs");
const body = { kind: "agent", plain_bytes: 321, encoded_bytes: 184 };
const frame = (id, automatic = false, sid = "a") => ({
  id,
  params: { sessionId: sid },
  _ccccAutomatic: automatic,
});
function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agyp-unit-"));
  let n = 0;
  const m = new Member(home, "test", "neon", { now: () => n, ttl: 20, publishState: () => {} });
  t.after(() => {
    m.stop();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const choose = (answer) => {
    fs.writeFileSync(m.turn.choice, answer, { flag: "wx" });
    m.tick();
  };
  return {
    m,
    choose,
    clock: (v) => {
      n = v;
    },
    hold: (item) => m.hold(item, m.turn, new EventEmitter()),
  };
}
test("exact bytes, compression and unsupported coding", async () => {
  const raw = Buffer.from('  {"requestType":"agent", "text":"🌏中文"}\n');
  for (const [e, b] of [
    ["identity", raw],
    ["gzip", z.gzipSync(raw)],
    ["br", z.brotliCompressSync(raw)],
    ["deflate", z.deflateSync(raw)],
  ]) {
    const s = await measure(b, e);
    assert.equal(s.plain_bytes, raw.length);
    assert.equal(s.encoded_bytes, b.length);
    assert.equal(s.kind, "agent");
  }
  assert.equal((await measure(raw, "unknown")).plain_bytes, null);
  assert.equal((await measure(Buffer.from("bad"), "gzip")).plain_bytes, null);
});
test("timeout, checkpoint first, cancel both, refuse stale choice, isolate session", async (t) => {
  const { m, clock, hold, choose } = setup(t);
  m.begin(frame(1));
  const aux = hold({ ...body, kind: "checkpoint" });
  assert.equal(m.status().phase, "assembling");
  const main = hold(body);
  const stale = m.turn.choice;
  clock(21);
  m.tick();
  assert.deepEqual(await Promise.all([main, aux]), [false, false]);
  assert.equal(m.status().phase, "expired");
  m.finish({ id: 1 });
  m.begin(frame(2, true));
  assert.ok(m.turn.manual);
  assert.equal(m.status().prior_cancel, true);
  const second = hold(body);
  fs.writeFileSync(stale, "1");
  m.tick();
  assert.equal(m.turn.allowed, false);
  choose("1");
  assert.equal(await second, false);
  m.finish({ id: 2 });
  m.begin(frame(3, true, "new"));
  assert.equal(m.turn.manual, false);
  assert.equal(await hold(body), true);
  m.finish({ id: 3 });
  assert.equal(await hold(body), false);
  m.begin(frame(4, false));
  const p = hold(body);
  choose("2");
  assert.equal(await p, true);
  assert.equal(await hold(body), true);
  m.finish({ id: 4 });
  m.begin(frame(5, false));
  assert.equal(m.turn.allowed, false);
});
test("only the current request may be approved and only once", async (t) => {
  const { m, hold, choose } = setup(t);
  m.begin(frame(1));
  const p = hold(body);
  assert.throws(() => m.begin(frame(2)));
  choose("1");
  assert.equal(await p, true);
  assert.equal(m.status().count, 1);
  m.finish({ id: 1 });
  const previous = m.turn;
  m.begin(frame(2));
  assert.equal(await m.hold(body, previous, new EventEmitter()), false);
  const main = hold(body);
  choose("0");
  assert.equal(await main, false);
  assert.equal(await hold(body), false);
});
test("a disconnected client cannot release a pending preview", async (t) => {
  const { m } = setup(t);
  m.begin(frame(1));
  const e = new EventEmitter();
  const result = m.hold(body, m.turn, e);
  e.emit("close");
  assert.equal(await result, false);
});
