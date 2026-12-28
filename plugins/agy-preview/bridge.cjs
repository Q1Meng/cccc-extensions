"use strict";
// This process belongs to one CCCC member, not to the whole desktop.
// Only ACP control messages and byte counts cross the two interfaces.
const fs = require("node:fs"),
  path = require("node:path"),
  https = require("node:https");
const { randomBytes } = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const { createInterface } = require("node:readline");
const { listener, start } = require("./transport.cjs");
const nonce = () => randomBytes(16).toString("hex");
const key = (g, a) => Buffer.from(g).toString("hex") + "-" + Buffer.from(a).toString("hex");
const TTL = 90000;
function atomic(dest, body) {
  const tmp = dest + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, dest);
}
function read(f) {
  try {
    return fs.readFileSync(f, "utf8");
  } catch {
    return "";
  }
}
function proxyEnv() {
  if (process.env.HTTPS_PROXY || process.env.https_proxy || process.platform !== "win32") return process.env;
  const query = (name) =>
    execFileSync(
      path.join(process.env.SystemRoot, "System32", "reg.exe"),
      ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings", "/v", name],
      { windowsHide: true, timeout: 2500, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    );
  let on = false;
  try {
    on = /REG_DWORD\s+0x1\b/i.test(query("ProxyEnable"));
  } catch {}
  if (!on) return process.env;
  const spec = query("ProxyServer")
    .split(/REG_SZ\s+/i)
    .at(-1)
    .trim();
  const item =
    spec.split(";").find((s) => /^https=/i.test(s)) || spec.split(";").find((s) => !s.includes("="));
  if (!item) return process.env;
  const raw = item.replace(/^https=/i, "");
  const url = new URL(raw.includes("://") ? raw : "http://" + raw);
  if (!["http:", "https:"].includes(url.protocol)) throw Error("proxy");
  return { HTTPS_PROXY: url.href };
}
function publish(root) {
  // A Magpie page can load its own assets. Never publish an approval ID, path,
  // raw headers, transcript, request JSON or any CCCC access credentials.
  const ui = path.resolve(__dirname, "../../magpie/magpie-antigravity-usage/ui");
  if (!fs.existsSync(path.join(ui, "preview.js"))) return;
  const rows = [];
  for (const f of fs.readdirSync(root)) {
    if (!/^[a-f0-9]+-[a-f0-9]+$/.test(f)) continue;
    try {
      const s = JSON.parse(read(path.join(root, f, "state.json")));
      if (s.phase === "offline" || Date.now() - s.heartbeat > 16000) continue;
      const stats = (v) => (v ? { plain_bytes: v.plain_bytes, encoded_bytes: v.encoded_bytes } : null);
      let draft;
      try {
        const d = JSON.parse(read(path.join(root, f, "draft-count.json")));
        if (Date.now() - d.at < 12000 && d.raw > 0 && [d.raw, d.delta, d.files].every(Number.isSafeInteger))
          draft = { raw: d.raw, delta: d.delta, files: d.files };
      } catch {}
      rows.push({
        group: s.group,
        actor: s.actor,
        phase: s.phase,
        model: s.model,
        heartbeat: s.heartbeat,
        draft,
        expires: s.expires,
        main: stats(s.main),
        aux: stats(s.aux),
        last: stats(s.last),
        count: s.count,
      });
    } catch {}
  }
  atomic(
    path.join(ui, "preview-state.js"),
    "globalThis.agyPreviewUpdate?.(" + JSON.stringify(rows).replaceAll("<", "\\u003c") + ");\n"
  );
}
class Member {
  constructor(home, group, actor, { ttl = TTL, now = Date.now, publishState = publish } = {}) {
    this.publishState = publishState;
    this.now = now;
    this.ttl = ttl;
    this.group = group;
    this.actor = actor;
    this.base = path.join(home, "state", "agy-preview");
    this.dir = path.join(this.base, key(group, actor));
    fs.mkdirSync(this.dir, { recursive: true });
    this.owner = nonce();
    this.ownerFile = path.join(this.dir, "current");
    this.stateFile = path.join(this.dir, "state.json");
    this.prior = false;
    this.turn = null;
    this.last = null;
    atomic(this.ownerFile, this.owner);
    this.save();
  }
  owns() {
    return read(this.ownerFile) === this.owner;
  }
  status() {
    const t = this.turn;
    return {
      group: this.group,
      actor: this.actor,
      heartbeat: this.now(),
      phase: t?.phase || "ready",
      id: t?.id,
      expires: t?.expires,
      manual: t?.manual,
      prior_cancel: this.prior,
      model: t?.model,
      main: t?.main,
      aux: t?.aux,
      last: this.last,
      count: t?.count || 0,
    };
  }
  save() {
    if (!this.owns()) return;
    atomic(this.stateFile, JSON.stringify(this.status()));
    this.updatePanel();
  }
  updatePanel() {
    // The optional Magpie directory can be read-only or absent.
    try {
      this.publishState(this.base);
    } catch {}
  }
  begin(frame) {
    if (this.turn && !this.turn.closed) throw Error("overlapping ACP prompts");
    const sid = frame.params.sessionId;
    if (typeof sid !== "string" || !/^[a-z0-9_-]{1,90}$/i.test(sid)) throw Error("invalid ACP id");
    this.guard = path.join(this.dir, "review-" + sid);
    this.prior = fs.existsSync(this.guard);
    const manual = frame._ccccAutomatic !== true || this.prior;
    delete frame._ccccAutomatic;
    const t = {
      id: nonce(),
      rpc: frame.id,
      session: frame.params.sessionId,
      manual,
      count: 0,
      phase: manual ? "assembling" : "automatic",
      expires: this.now() + this.ttl,
      allowed: !manual,
      closed: false,
    };
    t.choice = path.join(this.dir, t.id + ".choice");
    t.signal = new Promise((resolve) => {
      t.resolve = resolve;
    });
    this.turn = t;
    if (manual) {
      // Unclean shutdown during preview also requires review on restart.
      atomic(this.guard, "review");
    } else t.resolve(true);
    this.save();
  }
  reject(reason = "denied") {
    const t = this.turn;
    if (!t || t.closed || t.rejected) return;
    t.rejected = true;
    t.allowed = false;
    t.phase = reason;
    if (t.manual) {
      this.prior = true;
      atomic(this.guard, "review");
    }
    if (reason === "denied" || reason === "expired") this.cancelPrompt?.(t.session);
    t.resolve(false);
    this.save();
  }
  tick() {
    const t = this.turn;
    if (!t || t.closed || t.rejected || t.allowed) return;
    if (!this.owns() || this.now() >= t.expires) {
      this.reject("expired");
      return;
    }
    if (!fs.existsSync(t.choice)) return;
    const answer = read(t.choice);
    if (!answer) return;
    // Leave the O_EXCL latch in place until the final state is visible. A
    // second tab must never recreate it between the read and the state write.
    if (answer !== (this.prior ? "2" : "1") || t.phase !== "waiting" || t.main?.plain_bytes == null) {
      this.reject();
      return;
    }
    t.allowed = true;
    t.phase = "approved";
    this.prior = false;
    try {
      fs.unlinkSync(this.guard);
    } catch {}
    this.save();
    t.resolve(true);
  }
  finish(frame) {
    const t = this.turn;
    if (!t || frame.method || t.rpc !== frame.id || t.closed) return;
    if (!t.allowed && !t.rejected) this.reject("failed");
    if (!t.rejected)
      t.phase = frame.error || frame.result?.stopReason === "cancelled" ? "failed" : "finished";
    t.closed = true;
    this.save();
    try {
      fs.unlinkSync(t.choice);
    } catch {}
  }
  async hold(info, owner, cancelled) {
    const t = owner;
    if (!t || t !== this.turn || t.closed || t.rejected || !this.owns()) return false;
    if (info.kind === "agent") {
      if (!t.main) t.main = info;
      if (info.model) t.model = info.model;
      if (!t.allowed) t.phase = "waiting";
    } else if (!t.aux) t.aux = info;
    if (!t.allowed) {
      // The auxiliary title request can arrive before the primary one.
      // Either request disconnecting before a decision invalidates the preview.
      this.save();
      cancelled.once("close", () => {
        if (this.turn === t && !t.allowed && !t.closed) this.reject("failed");
      });
    }
    const ok = await t.signal;
    if (!ok || cancelled.destroyed || t !== this.turn || t.closed || !t.allowed || !this.owns()) return false;
    if (info.kind === "agent") this.last = info;
    t.phase = "forwarded";
    t.count++;
    this.save();
    return true;
  }
  stop() {
    if (!this.owns()) return;
    if (this.turn && !this.turn.closed && !this.turn.allowed) this.reject("failed");
    atomic(this.stateFile, JSON.stringify({ ...this.status(), phase: "offline" }));
    this.updatePanel();
  }
}
async function main([home, group, actor, exe, ...args]) {
  if (
    !home ||
    !group ||
    !actor ||
    !exe ||
    args[0] !== "acp" ||
    args.some((a) => /^--?cloud[-_]code[-_]endpoint/.test(a))
  )
    throw Error("configuration");
  const member = new Member(home, group, actor);
  const agent = new https.Agent({ keepAlive: true, proxyEnv: proxyEnv() });
  const host = "daily-cloudcode-pa.googleapis.com";
  const server = listener(member, (options, cb) =>
    https.request(
      {
        ...options,
        hostname: host,
        servername: host,
        protocol: "https:",
        port: 443,
        agent,
        rejectUnauthorized: true,
      },
      cb
    )
  );
  const local = await start(server);
  const child = spawn(exe, [...args, "--disable-telemetry", "--cloud_code_endpoint=" + local], {
    stdio: ["pipe", "pipe", "ignore"],
    shell: false,
    windowsHide: true,
  });
  member.cancelPrompt = (sessionId) => {
    if (child.stdin.writable)
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }) + "\n"
      );
  };
  let stamp = 0;
  const poll = setInterval(() => {
    member.tick();
    try {
      const next = fs.statSync(path.join(member.dir, "draft-count.json")).mtimeMs;
      if (next !== stamp) {
        stamp = next;
        member.updatePanel();
      }
    } catch {}
  }, 200);
  const heartbeat = setInterval(() => {
    if (!member.owns()) child.kill();
    else member.save();
  }, 4000);
  const end = () => {
    if (child.exitCode === null) child.kill();
  };
  process.once("SIGINT", end);
  process.once("SIGTERM", end);
  process.once("exit", end);
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  input.on("line", (line) => {
    try {
      const frame = JSON.parse(line);
      if (frame.method === "session/prompt") {
        member.begin(frame);
        line = JSON.stringify(frame);
      }
      if (frame.method === "session/cancel") member.reject();
      if (!child.stdin.write(line + "\n")) {
        input.pause();
        child.stdin.once("drain", () => input.resume());
      }
    } catch {
      end();
    }
  });
  input.on("close", () => {
    if (!member.turn?.allowed) member.reject();
    child.stdin.end();
  });
  child.stdin.on("error", end);
  output.on("line", (line) => {
    try {
      member.finish(JSON.parse(line));
    } catch {
      end();
      return;
    }
    if (!process.stdout.write(line + "\n")) {
      output.pause();
      process.stdout.once("drain", () => output.resume());
    }
  });
  try {
    process.exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve(code ?? 1));
    });
  } finally {
    clearInterval(poll);
    clearInterval(heartbeat);
    input.close();
    process.stdin.pause();
    member.stop();
    server.close();
    server.closeAllConnections();
    agent.destroy();
    process.off("exit", end);
  }
}
if (require.main === module)
  main(process.argv.slice(2)).catch(() => {
    process.exit(1);
  });
module.exports = { Member, key };
