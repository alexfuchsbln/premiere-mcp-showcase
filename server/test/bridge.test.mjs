// Tests for the bridge, including attack tests. They run without Premiere: a test panel
// authenticates with the same code as the real one (plugin/auth.js).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import vm from "node:vm";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import WebSocket, { WebSocketServer } from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import Auth from "../../plugin/auth.js";
import { startBridge, h264Preset } from "../bridge.mjs";
import { ALLOWED, loadToken, socketPath } from "../config.mjs";
import Plan from "../../plugin/plan.js";
import { CONTRACT } from "../mcp.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-bridge-"));
const home = path.join(tmp, "home");
const root = path.join(tmp, "media");
const outside = path.join(tmp, "outside");
let bridge, token;
const received = []; // what arrives at the test panel

fs.mkdirSync(root, { recursive: true });
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(root, "clip.mov"), "x");
for (const f of ["cut.xml", "old.prproj", "list.aaf"]) fs.writeFileSync(path.join(root, f), "x");
fs.writeFileSync(path.join(outside, "secret.txt"), "x");
fs.symlinkSync(path.join(outside, "secret.txt"), path.join(root, "link.txt"));
const client = path.join(tmp, "client");
fs.mkdirSync(client);
fs.writeFileSync(path.join(client, "Film.prproj"), "");

// Test panel: authenticates and answers every command with {echo} (or however answer wants)
const echo = (ws, m) => ws.send(JSON.stringify({ id: m.id, ok: true, result: { echo: m.cmd, args: m.args } }));
function connectPanel(tok = token, answer = echo, port = bridge.port, hello = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
    const hs = Auth.clientHandshake(tok, { hello: "premiere", commands: ALLOWED, ...hello }, port); // port: the panel signs it
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      if (!hs.authed) {
        const r = hs.handle(m);
        if (r.reply) ws.send(JSON.stringify(r.reply));
        else if (r.authed) resolve(ws);
        else reject(new Error(r.error));
        return;
      }
      received.push(m);
      answer(ws, m);
    });
    ws.on("close", (code) => reject(new Error(`closed ${code}`)));
    ws.on("error", reject);
  });
}

// Request to the bridge socket – with freely chosen headers (attack tests)
function req({ method = "POST", p = "/cmd", headers = {}, body, via = { socketPath: socketPath(home) } } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ ...via, method, path: p, headers }, (res) => {
      let s = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (s += c));
      res.on("end", () => resolve({ status: res.statusCode, json: s ? JSON.parse(s) : null }));
    });
    r.on("error", reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}

const good = () => ({ "content-type": "application/json", authorization: `Bearer ${token}` });
const cmd = (c, args = {}, headers = good()) => req({ headers, body: JSON.stringify({ cmd: c, args }) });
const status = async () => (await req({ method: "GET", p: "/status", headers: good() })).json;
const wsClosed = (ws) => new Promise((r) => (ws.readyState === WebSocket.CLOSED ? r() : ws.on("close", (code) => r(code))));

before(async () => {
  fs.mkdirSync(home, { mode: 0o700 });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ importRoots: [root], clients: { Client: client } }));
  bridge = await startBridge({ home, port: 0, quiet: true, cmdTimeoutMs: 1500 });
  token = loadToken(home);
  await connectPanel();
});

after(async () => {
  await bridge.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---------- Basics ----------

test("HMAC from auth.js matches node:crypto", () => {
  for (const [k, m] of [["", ""], ["secret ü", "message"], ["k".repeat(100), "m".repeat(1000)]])
    assert.equal(Auth.hmacHex(k, m), crypto.createHmac("sha256", k).update(m).digest("hex"));
});

test("token: 64 hex characters, file 0600, outside the repo", () => {
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(fs.statSync(path.join(home, "token")).mode & 0o777, 0o600);
});

test("token file readable by others is rejected", () => {
  const h = path.join(tmp, "home-open");
  loadToken(h, { create: true });
  fs.chmodSync(path.join(h, "token"), 0o644);
  assert.throws(() => loadToken(h), /chmod 600/);
});

test("token file empty or broken → abort instead of authenticating with an empty token", () => {
  for (const content of ["", "  \n", "abc", "z".repeat(64)]) {
    const h = fs.mkdtempSync(path.join(tmp, "home-broken-"));
    fs.writeFileSync(path.join(h, "token"), content, { mode: 0o600 });
    assert.throws(() => loadToken(h), /does not contain a valid token/, JSON.stringify(content));
  }
});

test("bridge folder accessible to others → bridge does not start", async () => {
  const h = fs.mkdtempSync(path.join(tmp, "home-open-"));
  fs.chmodSync(h, 0o755);
  await assert.rejects(startBridge({ home: h, port: 0, quiet: true }), /chmod 700/);
});

test("socket path too long → clear message before a port is taken", async () => {
  const h = path.join(tmp, "x".repeat(110));
  fs.mkdirSync(h, { mode: 0o700 });
  await assert.rejects(startBridge({ home: h, port: 0, quiet: true }), /too long/);
});

test("bridge socket: file 0600 in folder 0700", () => {
  assert.equal(fs.statSync(home).mode & 0o777, 0o700);
  const st = fs.statSync(socketPath(home));
  assert.ok(st.isSocket());
  assert.equal(st.mode & 0o777, 0o600);
});

test("commands only via the socket: port 8787 (panel) accepts no HTTP commands", async () => {
  const before = received.length;
  const via = { host: "127.0.0.1", port: bridge.port };
  const r = await req({ via, headers: { ...good(), host: `127.0.0.1:${bridge.port}` }, body: JSON.stringify({ cmd: "tree" }) });
  assert.equal(r.status, 404);
  assert.equal((await req({ via, method: "GET", p: "/status", headers: good() })).status, 404);
  assert.equal(received.length, before);
});

test("authenticated panel receives allowed commands", async () => {
  const r = await cmd("tree", { path: "", depth: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.json.result.echo, "tree");
  assert.equal((await status()).panel, true);
});

test("/status names the version of the bridge and of the authenticated panel – from the panel only a version number", async () => {
  const own = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8")).version;
  await connectPanel(token, echo, bridge.port, { version: "0.2.0" });
  assert.deepEqual([(await status()).version, (await status()).hello.version], [own, "0.2.0"]);
  for (const junk of ["<b>0.3.0</b>", "1".repeat(300), 3, { a: 1 }]) {
    await connectPanel(token, echo, bridge.port, { version: junk });
    assert.equal((await status()).hello.version, null, JSON.stringify(junk).slice(0, 20));
  }
  await connectPanel(); // without version (old panel)
  assert.equal((await status()).hello.version, null);
});

// ---------- Attacks via HTTP ----------

test("without token → 403", async () => {
  const r = await cmd("status", {}, { "content-type": "application/json" });
  assert.equal(r.status, 403);
});

test("wrong token → 403", async () => {
  const r = await cmd("status", {}, { "content-type": "application/json", authorization: "Bearer " + "0".repeat(64) });
  assert.equal(r.status, 403);
});

test("/status without token → 403", async () => {
  assert.equal((await req({ method: "GET", p: "/status" })).status, 403);
});

test("with Origin header (browser) → 403, even with token", async () => {
  const r = await cmd("status", {}, { ...good(), origin: "https://evil.example" });
  assert.equal(r.status, 403);
});

test("with Sec-Fetch-Site header (browser) → 403", async () => {
  const r = await cmd("status", {}, { ...good(), "sec-fetch-site": "cross-site" });
  assert.equal(r.status, 403);
});

test("Content-Type text/plain (request without preflight) → 403", async () => {
  const r = await cmd("status", {}, { ...good(), "content-type": "text/plain" });
  assert.equal(r.status, 403);
});

test("foreign Host header → 403", async () => {
  const r = await cmd("status", {}, { ...good(), host: "evil.example:8787" });
  assert.equal(r.status, 403);
});

test("commands not on the allowlist → 403 and never reach the panel", async () => {
  const before = received.length;
  for (const c of ["remove_items", "move_items", "apply_plan", "approve_plan", "export_audio", "relink_offline", "place_audio", "introspect", "__proto__", "constructor"]) {
    const r = await cmd(c, { name: "x", items: [], out: "/tmp/x.wav" });
    assert.equal(r.status, 403, c);
  }
  assert.equal(received.length, before);
});

test("errors carry a code (contract): from the bridge itself, passed through from the panel, unknown code → PREMIERE_ERROR", async () => {
  assert.equal((await cmd("remove_items")).json.code, "DENIED");
  assert.equal((await req({ headers: good(), body: "{broken" })).json.code, "INVALID_ARGUMENT");
  assert.equal((await cmd("status", [])).json.code, "INVALID_ARGUMENT");
  const replies = { tree: { code: "NOT_FOUND", error: "folder not found: x" }, list: { code: "MADE_UP", error: "?" }, save: { error: "no code" } };
  const ws = await connectPanel(token, (w, m) => w.send(JSON.stringify({ id: m.id, ok: false, ...replies[m.cmd] })));
  assert.deepEqual((await cmd("tree")).json, { ok: false, error: "folder not found: x", code: "NOT_FOUND" });
  assert.equal((await cmd("list")).json.code, "PREMIERE_ERROR");
  assert.equal((await cmd("save")).json.code, "PREMIERE_ERROR");
  ws.close();
  await wsClosed(ws);
  const gone = await cmd("status");
  assert.equal(gone.status, 503);
  assert.equal(gone.json.code, "NOT_READY");
  await connectPanel();
});

test("request too large → 413", async () => {
  const r = await req({ headers: { ...good(), "content-length": String(2 << 20) }, body: "" });
  assert.equal(r.status, 413);
});

// ---------- Path rules ----------

test("import from an import root works, the path arrives resolved", async () => {
  const r = await cmd("import_files", { paths: [path.join(root, "clip.mov")], bin: "" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.result.args.paths, [fs.realpathSync.native(path.join(root, "clip.mov"))]);
});

test("import without paths or with an empty list → INVALID_ARGUMENT (not a path problem), nothing at the panel", async () => {
  const before = received.length;
  for (const args of [{}, { paths: [] }, { paths: "x" }]) assert.equal((await cmd("import_files", args)).json.code, "INVALID_ARGUMENT", JSON.stringify(args));
  assert.equal(received.length, before);
});

test("import from outside → 403 (/etc/hosts, .., symlink, relative, folder, missing)", async () => {
  const before = received.length;
  for (const p of ["/etc/hosts", path.join(root, "..", "outside", "secret.txt"), path.join(root, "link.txt"),
                   "clip.mov", root, path.join(root, "missing.mov")]) {
    const r = await cmd("import_files", { paths: [p] });
    assert.equal(r.status, 403, p);
  }
  // one good and one bad path together: everything rejected
  const r = await cmd("import_files", { paths: [path.join(root, "clip.mov"), "/etc/hosts"] });
  assert.equal(r.status, 403);
  assert.equal(received.length, before);
});

test("import only of media files: XML, project, AAF → 403 (can reference media outside)", async () => {
  const before = received.length;
  for (const f of ["cut.xml", "old.prproj", "list.aaf"]) {
    const r = await cmd("import_files", { paths: [path.join(root, f)] });
    assert.equal(r.status, 403, f);
    assert.match(r.json.error, /not a media file/);
  }
  assert.equal(received.length, before);
});

test("broken config.json while the bridge runs → error 500, bridge keeps running", async () => {
  const file = path.join(home, "config.json");
  const saved = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, "{ broken");
  try {
    const r = await cmd("import_files", { paths: [path.join(root, "clip.mov")] });
    assert.equal(r.status, 500);
    assert.match(r.json.error, /is not valid JSON/);
  } finally { fs.writeFileSync(file, saved); }
  assert.equal((await cmd("sequences")).status, 200);
});

test("aborted body does not crash the bridge", async () => {
  await new Promise((resolve) => {
    const q = http.request({ socketPath: socketPath(home), method: "POST", path: "/cmd", headers: { ...good(), "content-length": "1000" } });
    q.on("error", resolve);
    q.write("{\"cmd\":");
    setTimeout(() => { q.destroy(); resolve(); }, 50);
  });
  assert.equal((await cmd("sequences")).status, 200);
});

test("timeout: the caller gets TIMEOUT, but the queue waits until Premiere is really done", async () => {
  const pending = [];
  const ws = await connectPanel(token, (_, m) => pending.push(m)); // answers only when the test says so
  const a = await cmd("tree", { path: "long" }); // longer than cmdTimeoutMs
  assert.equal(a.json.code, "TIMEOUT");
  const b = cmd("tree", { path: "after" });
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(pending.map((m) => m.args.path), ["long"]); // never in parallel with a command Premiere is still working on
  ws.send(JSON.stringify({ id: pending[0].id, ok: true, result: 1 })); // late answer
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(pending.map((m) => m.args.path), ["long", "after"]);
  ws.send(JSON.stringify({ id: pending[1].id, ok: true, result: 2 }));
  assert.equal((await b).json.result, 2);
  await connectPanel();
});

test("export preset: the H.264 preset of the newest Premiere version; without Premiere null", () => {
  const apps = path.join(tmp, "Applications");
  for (const v of ["2025", "2026"]) {
    const d = path.join(apps, `Adobe Premiere Pro ${v}`, `Adobe Premiere Pro ${v}.app`, "Contents", "Settings", "Frame.io", "EncoderPresets");
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "shareforreview-h264.epr"), v);
  }
  fs.mkdirSync(path.join(apps, "Adobe Premiere Pro 2027")); // without preset
  assert.equal(fs.readFileSync(h264Preset(apps), "utf8"), "2026");
  assert.equal(h264Preset(path.join(tmp, "empty")), null);
});

test("commands run one after another: the second reaches the panel only after the answer to the first", async () => {
  const pending = [];
  const ws = await connectPanel(token, (_, m) => pending.push(m)); // answers only when the test says so
  const a = cmd("tree", { path: "a" });
  const b = cmd("tree", { path: "b" });
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(pending.map((m) => m.args.path), ["a"]); // b waits, otherwise two create_bin create duplicate folders
  ws.send(JSON.stringify({ id: pending[0].id, ok: true, result: 1 }));
  assert.equal((await a).status, 200);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(pending.map((m) => m.args.path), ["a", "b"]);
  ws.send(JSON.stringify({ id: pending[1].id, ok: true, result: 2 }));
  assert.equal((await b).json.result, 2);
  await connectPanel(); // back to the normal test panel
});

// ---------- Attacks via WebSocket ----------

test("foreign WebSocket without authentication does not become the panel and is cut off after the timeout", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
  const code = await wsClosed(ws);
  assert.equal(code, 4001);
  assert.equal((await status()).panel, true); // real panel stays
  assert.equal((await cmd("sequences")).status, 200);
});

test("foreign WebSocket with wrong token is rejected, real panel stays", async () => {
  await assert.rejects(connectPanel("f".repeat(64)), /4003/);
  assert.equal((await status()).panel, true);
  assert.equal((await cmd("sequences")).status, 200);
});

test("oversized or broken frame before authentication: connection gone, bridge keeps running", async () => {
  const big = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
  big.on("error", () => {});
  await new Promise((r) => big.on("open", r));
  big.send(Buffer.alloc((8 << 20) + 1)); // limit per message: 8 MB
  await wsClosed(big);
  const bad = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
  bad.on("error", () => {});
  await new Promise((r) => bad.on("open", r));
  bad._socket.write(Buffer.from([0x81, 0x05, 0x68, 0x61, 0x6c, 0x6c, 0x6f])); // unmasked frame: protocol error
  await wsClosed(bad);
  assert.equal((await status()).panel, true);
  assert.equal((await cmd("sequences")).status, 200);
});

test("WebSocket from a web page (Origin) is rejected at connection setup; without Origin or with file:// it is not", async () => {
  const web = new WebSocket(`ws://127.0.0.1:${bridge.port}`, { origin: "https://evil.example" });
  await new Promise((r) => web.on("error", r));
  for (const origin of [undefined, "file://"]) {
    const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`, origin ? { origin } : {});
    await new Promise((r, f) => { ws.on("open", r); ws.on("error", f); });
    ws.terminate();
  }
});

test("aborted command in the queue no longer reaches the panel", async () => {
  const pending = [];
  const ws = await connectPanel(token, (_, m) => pending.push(m));
  const a = cmd("tree", { path: "a" });
  const b = http.request({ socketPath: socketPath(home), method: "POST", path: "/cmd", headers: good() });
  b.on("error", () => {});
  b.end(JSON.stringify({ cmd: "tree", args: { path: "b" } }));
  await new Promise((r) => setTimeout(r, 100));
  b.destroy(); // caller aborts while b is still waiting (e.g. cancel in Claude Code)
  await new Promise((r) => setTimeout(r, 50));
  ws.send(JSON.stringify({ id: pending[0].id, ok: true, result: 1 }));
  assert.equal((await a).status, 200);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(pending.map((m) => m.args.path), ["a"]);
  await connectPanel();
});

test("attack: nonce too short or too long → rejected, even with a valid signature", async () => {
  for (const nonce of ["ab", "x".repeat(129)]) {
    const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === "challenge") ws.send(JSON.stringify({ hello: "premiere", nonce, mac: Auth.hmacHex(token, Auth.panelMsg(bridge.port, m.nonce, nonce)) }));
    });
    assert.equal(await wsClosed(ws), 4003, `nonce of length ${nonce.length}`);
  }
});

test("invalid message before authentication: connection closed at once (not only after the timeout)", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
  await new Promise((r) => ws.on("open", r));
  const t0 = Date.now();
  ws.send("x".repeat(1 << 20)); // not JSON
  assert.equal(await wsClosed(ws), 4003);
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
});

test("at most 4 unauthenticated connections at once – an attacker gets no more memory", async () => {
  const open = [];
  for (let i = 0; i < 4; i++) {
    const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
    await new Promise((r) => ws.on("open", r));
    open.push(ws);
  }
  const fifth = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
  await new Promise((r) => fifth.on("error", r)); // rejected
  for (const ws of open) ws.terminate();
  await Promise.all(open.map(wsClosed));
  await new Promise((r) => setTimeout(r, 50));
  await connectPanel(); // afterwards the real panel authenticates again
  assert.equal((await status()).panel, true);
  assert.equal((await cmd("sequences")).status, 200);
});

test("attack: authentication via a man in the middle (panel signs a port other than the bridge's) fails", async () => {
  assert.notEqual(bridge.port, 8787);
  // This is what it would look like if a foreign process held 8787 and relayed the authentication to the bridge on another port
  await assert.rejects(connectPanel(token, echo, 8787), /closed 4003/);
  const ws = await connectPanel(); // with the real port: works
  ws.close();
});

test("attack: silent peers (never answer, not even to the close) block authentication no longer than the authentication time", { timeout: 15000 }, async () => {
  const silent = [];
  for (let i = 0; i < 4; i++) {
    const s = net.connect(bridge.port, "127.0.0.1");
    s.on("error", () => {});
    s.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${bridge.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n");
    silent.push(s);
  }
  try {
    await new Promise((r) => setTimeout(r, 6500)); // authentication time (5 s) over – now there must be room again
    const ws = await connectPanel();
    ws.close();
  } finally { for (const s of silent) s.destroy(); }
});

test("many foreign authentication attempts do not flood the log (at most one line per 10 s)", async () => {
  const file = path.join(home, "bridge.log");
  const lines = () => fs.readFileSync(file, "utf8").split("\n").filter((l) => l.includes("panel-deny")).length;
  const before = lines();
  for (let i = 0; i < 30; i++) await assert.rejects(connectPanel("f".repeat(64)), /4003/);
  assert.ok(lines() - before <= 1, `${lines() - before} new lines`);
});

test("foreign WebSocket with a browser host is rejected already at connection setup", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`, { headers: { host: "evil.example" } });
  await new Promise((r) => ws.on("error", r));
});

test("panel trusts no foreign server on the port", async () => {
  // foreign server without token sends a challenge and a forged welcome
  const fake = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((r) => fake.on("listening", r));
  const port = fake.address().port;
  let sawToken = false;
  fake.on("connection", (s) => {
    s.send(JSON.stringify({ type: "challenge", nonce: "a".repeat(32) }));
    s.on("message", (d) => {
      if (d.toString().includes(token)) sawToken = true;
      s.send(JSON.stringify({ type: "welcome", mac: "0".repeat(64) }));
      s.send(JSON.stringify({ id: 1, cmd: "save", args: {} }));
    });
  });
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const hs = Auth.clientHandshake(token, { hello: "premiere" }, port);
  const results = [];
  await new Promise((resolve) => {
    ws.on("message", (d) => {
      const r = hs.handle(JSON.parse(d.toString()));
      results.push(r);
      if (r.reply) ws.send(JSON.stringify(r.reply));
      if (r.error) resolve();
    });
  });
  ws.close();
  fake.close();
  assert.equal(hs.authed, false);
  assert.equal(sawToken, false, "token must never go over the wire");
  assert.ok(results.some((r) => r.error));
});

test("new authenticated panel replaces the old one (panel reloaded)", async () => {
  await connectPanel();
  assert.equal((await cmd("sequences")).status, 200);
});

// ---------- Log ----------

test("log: JSON lines with commands and rejections, file 0600", () => {
  const file = path.join(home, "bridge.log");
  const lines = fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(lines.some((l) => l.ev === "cmd" && l.cmd === "tree" && l.ok === true));
  assert.ok(lines.some((l) => l.ev === "deny" && l.cmd === "remove_items"));
  assert.ok(lines.some((l) => l.ev === "panel-deny"));
  assert.ok(!fs.readFileSync(file, "utf8").includes(token), "token never in the log");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

// ---------- MCP server: the tools work as before ----------

test("MCP: tools = allowlist, all reach the panel", async () => {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(here, "..", "mcp.mjs")],
    env: { ...process.env, PPRO_BRIDGE_HOME: home },
  }));
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ALLOWED.map((c) => "premiere_" + c).sort());
    const args = {
      premiere_tree: { path: "" }, premiere_list: { path: "" }, premiere_create_bin: { path: "new" },
      premiere_import_files: { paths: [path.join(root, "clip.mov")] },
      premiere_plan_sort: { path: "a", by: "shoot_day" },
      premiere_create_sequence_from_bin: { name: "T", bin: "a" },
      premiere_create_rough_cut: { name: "R", segments: [{ id: "x", in: 0, out: 1 }] },
      premiere_add_clip_markers: { markers: [{ id: "x", name: "Take 1" }] },
      premiere_open_project: { client: "Client", name: "Film" }, premiere_create_project: { client: "Client", name: "New" },
      premiere_export_sequence: { sequence: "T" }, premiere_export_xml: { sequence: "T", type: "fcpxml" },
      premiere_sequence_items: { name: "T" }, premiere_markers: { sequence: "T" },
    };
    // output only in client projects – the test panel reports no project, so rejected (with a project: output.test.mjs)
    const OUTPUT = ["premiere_export_sequence", "premiere_export_xml", "premiere_package"];
    for (const t of tools) {
      const r = await client.callTool({ name: t.name, arguments: args[t.name] || {} });
      if (OUTPUT.includes(t.name)) { assert.equal(JSON.parse(r.content[0].text).code, "DENIED", t.name); continue; }
      assert.equal(r.isError, false, `${t.name}: ${r.content[0].text}`);
      assert.equal(JSON.parse(r.content[0].text).echo, t.name.replace("premiere_", ""));
    }
    const bad = await client.callTool({ name: "premiere_import_files", arguments: { paths: ["/etc/hosts"] } });
    assert.equal(bad.isError, true);
    assert.equal(JSON.parse(bad.content[0].text).code, "DENIED"); // error as {error, code}
    const st = await client.callTool({ name: "premiere_status", arguments: {} });
    assert.equal(JSON.parse(st.content[0].text).contract, CONTRACT);
  } finally {
    await client.close();
  }
});

// ---------- Sort plan: applied only by a click in the panel ----------

test("panel knows exactly the allowed commands (plugin/commands.js = ALLOWED)", () => {
  const src = fs.readFileSync(path.join(here, "..", "..", "plugin", "commands.js"), "utf8");
  const ctx = { BridgePlan: Plan, plans: Plan.store(), planEnv: () => null, project: () => null };
  const keys = vm.runInNewContext(src + "\n;Object.keys(commands)", ctx);
  assert.deepEqual([...keys].sort(), [...ALLOWED].sort());
});

test("panel: no deleting or destructive Premiere API in the code (delete nothing, media stay where they are)", () => {
  const dir = path.join(here, "..", "..", "plugin");
  const src = fs.readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  assert.deepEqual(src.match(/\b(createRemove\w*|remove\w*Action|deleteSequence|createSetOfflineAction|changeMediaFilePath|purgeMediaCache|saveAs|setXMPMetadata|setProjectMetadata|createSetNameAction|createClearInOutPointsAction|createSetInOutPointsAction)\b/g), null);
  // create project: exactly one place, with the path the bridge has determined
  assert.deepEqual(src.match(/\bcreateProject\([^,;]*/g), ["createProject(projectFile(path))"]);
});

test("panel: plan view only defused (visible), commands only from the allowlist", () => {
  const read = (f) => fs.readFileSync(path.join(here, "..", "..", "plugin", f), "utf8");
  assert.match(read("plan-panel.js"), /getElementById\("planBody"\)\.textContent = lines\.map\(BridgePlan\.visible\)/);
  assert.match(read("index.js"), /if \(!BridgeAllowed\.includes\(msg\.cmd\)\) throw BridgeErrors\.error\("DENIED", `command not on the allowlist/);
});

test("panel: shows its version (from manifest.json via UXP) in every line and tells it to the bridge at authentication", () => {
  const src = fs.readFileSync(path.join(here, "..", "..", "plugin", "index.js"), "utf8");
  assert.match(src, /require\("uxp"\)\.versions\.plugin/);
  assert.match(src, /clientHandshake\(token, \{ hello: "premiere", commands: BridgeAllowed, version: VERSION \}/);
  assert.equal(src.match(/"Claude Bridge: /g), null); // every status line with version (NAME)
});

test("apply plan only via button: apply/take occur in the panel only in the click handler", () => {
  const dir = path.join(here, "..", "..", "plugin");
  const hits = fs.readdirSync(dir).filter((f) => f.endsWith(".js") && f !== "plan.js")
    .flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter((l) => /\b(apply|take)\b/.test(l)).map((l) => `${f}: ${l.trim()}`));
  assert.equal(hits.length, 1, hits.join("\n"));
  assert.match(hits[0], /^plan-panel\.js: .*Plan\.apply\(plans, id,/);
  // id comes only from planView.click(): the displayed plan, after the reading time (test in plan.test.mjs)
  assert.match(fs.readFileSync(path.join(dir, "plan-panel.js"), "utf8"), /const id = planView\.click\(Date\.now\(\)\);\n {2}if \(!id\) return/);
});

test("UTF-8 survives chunk boundaries in the body", async () => {
  const name = "Shoot day Ä".repeat(3000);
  const body = Buffer.from(JSON.stringify({ cmd: "create_bin", args: { path: name } }));
  const r = await new Promise((resolve, reject) => {
    const q = http.request({ socketPath: socketPath(home), method: "POST", path: "/cmd", headers: good() }, (res) => {
      let s = ""; res.setEncoding("utf8"); res.on("data", (c) => (s += c)); res.on("end", () => resolve(JSON.parse(s)));
    });
    q.on("error", reject);
    for (let i = 0; i < body.length; i += 7) q.write(body.subarray(i, i + 7)); // cut in the middle of multi-byte characters
    q.end();
  });
  assert.equal(r.result.args.path, name);
});

// Premiere 25.6 rejects any restriction of network.domains ("Manifest entry not found", checked live
// 2026-11-21: ws://127.0.0.1, ws://127.0.0.1:8787, localhost, host without scheme, *://…) – the manifest must
// allow "all". That is why this test checks the panel code: exactly one connection, only to the local bridge.
test("panel opens no outside connection: only ws://127.0.0.1:8787, no other network APIs", () => {
  const dir = path.join(here, "..", "..", "plugin");
  const src = fs.readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
  assert.deepEqual(src.match(/\bnew WebSocket\(/g), ["new WebSocket("]);
  assert.match(src, /const BRIDGE_PORT = 8787;\nconst BRIDGE_URL = `ws:\/\/127\.0\.0\.1:\$\{BRIDGE_PORT\}`;/);
  assert.equal(/\b(fetch|XMLHttpRequest|EventSource|sendBeacon|importScripts)\b/.test(src), false);
  // only the Premiere API and sibling files from plugin/ (Node path for shared modules like timeline.js -> plan.js)
  const calls = [...src.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)];
  // every "require" must be such a call with a fixed name – otherwise require(`uxp`) or const r = require; r("uxp") would work
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  assert.equal((noComments.match(/\brequire\b/g) || []).length, calls.length, "require only as require(\"name\")");
  const loaded = [...new Set(calls.map((m) => m[1]))];
  assert.ok(loaded.includes("premierepro"));
  for (const m of loaded) assert.ok(m === "premierepro" || m === "uxp" || (/^\.\/[a-z-]+\.js$/.test(m) && fs.existsSync(path.join(dir, m))), m);
  // from "uxp" (which would also offer shell.openExternal) only the own version number and Premiere's UI language
  assert.equal(onlyAllowedFromUxp(noComments), true);
  assert.equal(onlyAllowedFromUxp(src), true); // also unfiltered: no require("uxp") behind a supposed comment
  for (const evil of ['require("uxp").shell.openExternal(u)', 'const u = require("uxp"); u.versions.plugin', 'require("uxp").versions.plugin; require("uxp").storage',
    'require("uxp").host.openExternal(u)', 'const h = require("uxp").host; h.uiLocale', 'require("uxp").host.uiLocale; require("uxp").host.uiLocale',
    'require("uxp").versions.plugin; require("uxp").versions.plugin',
    'require("uxp").host.uiLocale.constructor.constructor("x")()', 'require("uxp").versions.plugin.x', 'require("uxp").host.uiLocale ["x"]',
    'require("uxp").versions.plugin`x`'])
    assert.equal(onlyAllowedFromUxp(`const VERSION = 1;\n${evil}`), false, evil);
  assert.equal(onlyAllowedFromUxp('a = require("uxp").versions.plugin;\nb = require("uxp").host.uiLocale;'), true);
});

// every require("uxp") is exactly require("uxp").versions.plugin or require("uxp").host.uiLocale – each at most once,
// with nothing chained after it (no .x, [x], (x) or `x`)
function onlyAllowedFromUxp(src) {
  const all = (src.match(/require\(\s*["']uxp["']\s*\)/g) || []).length;
  const ok = ["versions\\.plugin", "host\\.uiLocale"].map((p) => (src.match(new RegExp(`require\\("uxp"\\)\\.${p}\\b(?!\\s*[.\\[(\`])`, "g")) || []).length);
  return ok.every((n) => n <= 1) && all === ok[0] + ok[1];
}

test("bridge opens no outside connection and listens only on 127.0.0.1 and the socket", () => {
  const src = fs.readFileSync(path.join(here, "..", "bridge.mjs"), "utf8");
  assert.equal(/\b(fetch\(|https?\.(request|get)\(|net\.connect|createConnection|new WebSocket\()/.test(src), false);
  assert.deepEqual(src.match(/\.listen\([^)]*\)/g), [".listen(...where, ok)"]);
  assert.match(src, /listen\(wsServer, \[port, "127\.0\.0\.1"\]\)/);
  assert.match(src, /listen\(server, \[sock\]\)/);
});
