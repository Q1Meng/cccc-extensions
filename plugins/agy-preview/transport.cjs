// Node.js >= 24.5. No packages. stdout belongs exclusively to agy ACP.
"use strict";
const http = require("node:http");
const z = require("node:zlib");
const { promisify } = require("node:util");
const { TextDecoder } = require("node:util");
const LIMIT = 128 * 1024 * 1024;
const codecs = new Map(
  [
    ["gzip", z.gunzip],
    ["x-gzip", z.gunzip],
    ["deflate", z.inflate],
    ["br", z.brotliDecompress],
    ["zstd", z.zstdDecompress],
  ].filter(([, fn]) => fn)
);
const modelPath = /^\/[a-z0-9]+:(?:streamGenerateContent|generateContent)(?:\?|$)/i;

async function measure(buf, header) {
  const coding = (header || "identity").trim().toLowerCase();
  const result = {
    kind: "unknown",
    encoded_bytes: buf.length,
    plain_bytes: null,
    encoding: coding === "identity" || codecs.has(coding) ? coding : "other",
  };
  let plain = buf;
  if (coding !== "identity") {
    if (!codecs.has(coding)) return result;
    try {
      plain = await promisify(codecs.get(coding))(buf, { maxOutputLength: LIMIT });
    } catch {
      return result;
    }
  }
  result.plain_bytes = plain.length;
  try {
    // JSON parsing only labels the event. Never reserialize to measure or forward.
    const doc = JSON.parse(new TextDecoder().decode(plain));
    const kind = doc.requestType;
    if (typeof doc.model === "string" && /^[a-z0-9_.:/-]{1,90}$/i.test(doc.model)) result.model = doc.model;
    if (kind === "agent" || kind === "checkpoint") result.kind = kind;
    else if (typeof kind === "string") result.kind = "other";
  } catch {}
  return result;
}

function cleanHeaders(h) {
  const out = { ...h };
  for (const k of [
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "transfer-encoding",
    "upgrade",
    "te",
    "trailer",
    "host",
    "expect",
    ...(h.connection || "").toLowerCase().split(","),
  ])
    delete out[k.trim()];
  return out;
}

function listener(member, dispatch) {
  const server = http.createServer(async (req, res) => {
    function fail(status) {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) return res.destroy();
      res.writeHead(status, { "Content-Length": "0", Connection: "close" }).end();
    }
    try {
      if (
        req.headers.host !== "127.0.0.1:" + server.address()?.port ||
        req.headers.origin ||
        req.headers["sec-fetch-site"] ||
        !/^\/[a-zA-Z0-9]/.test(req.url) ||
        req.url.includes("\\")
      )
        return fail(403);
      const turn = member.turn;
      const control =
        /^\/[a-z0-9]+:(?:loadCodeAssist|onboardUser|fetchAdminControls|listExperiments|fetchAvailableModels|fetchUserInfo|retrieveUserQuotaSummary|retrieveUserQuota|fetchConfig|listCodeAssistServices)(?:\?|$)/i.test(
          req.url
        );
      const generating =
        modelPath.test(req.url) ||
        /(?:generatecontent|counttokens|predict|generateimage|streamgenerate|generatevideo|embedcontent|bidiGenerateContent|generateMessage|completions)(?:[/?]|$)/i.test(
          req.url
        );
      // Unknown POSTs during a manual preview must also wait. Startup and
      // quota calls are independent of this prompt and do not carry its text.
      const isModel =
        generating ||
        (turn?.manual && !turn.allowed && !control && req.method !== "GET" && req.method !== "HEAD");
      if (isModel && (!turn || turn.closed || turn.rejected)) return fail(400);
      let body;
      if (isModel) {
        if (Number(req.headers["content-length"]) > LIMIT) return fail(413);
        let size = 0;
        const chunks = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > LIMIT) return fail(413);
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks, size);
        const stats = await measure(body, req.headers["content-encoding"]);
        if (!generating) stats.kind = "other";
        // No upstream request has been opened for this call yet.
        if (!(await member.hold(stats, turn, res))) return fail(400);
        if (member.turn !== turn || !turn.allowed || turn.closed || turn.rejected) return fail(400);
      }
      if (res.destroyed) return;
      const headers = cleanHeaders(req.headers);
      if (isModel) headers["content-length"] = String(body.length);
      const up = dispatch({ path: req.url, method: req.method, headers }, (reply) => {
        if (res.destroyed) return reply.destroy();
        reply.on("error", () => fail(502));
        reply.on("aborted", () => fail(502));
        res.writeHead(reply.statusCode, cleanHeaders(reply.headers));
        reply.pipe(res); // Do not buffer streaming model replies.
      });
      up.on("error", () => fail(502));
      res.once("close", () => {
        if (!res.writableFinished) up.destroy();
      });
      req.on("error", () => up.destroy());
      if (isModel) up.end(body);
      else req.pipe(up);
    } catch {
      fail(502);
    }
  });
  server.on("connect", (_req, sock) => sock.destroy());
  return server;
}

function start(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, () =>
      resolve("http://127.0.0.1:" + server.address().port)
    );
  });
}

module.exports = { measure, listener, start };
