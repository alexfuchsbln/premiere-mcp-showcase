// Rotate the token (ppro.mjs token-rotate, D2a): the old token stops working at once – at the socket as at the panel
// port –, a panel authenticated with it is disconnected and pairs again with the new one. This way a workstation can be locked out.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import Auth from "../../plugin/auth.js";
import { startBridge } from "../bridge.mjs";
import { ALLOWED, loadToken, newToken, socketPath } from "../config.mjs";
import { inTerminal } from "./_helpers.mjs";

const ppro = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ppro.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-token-"));
const home = path.join(tmp, "home");
let bridge;

// Test panel: authenticates with tok, records every command that arrives; with pending it does not answer (holds up the queue)
function panel(tok, received = [], pending = null) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
    const hs = Auth.clientHandshake(tok, { hello: "premiere", commands: ALLOWED }, bridge.port);
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      if (hs.authed) { received.push(m.cmd); return pending ? pending.push(m) : ws.send(JSON.stringify({ id: m.id, ok: true, result: [] })); }
      const r = hs.handle(m);
      if (r.reply) ws.send(JSON.stringify(r.reply));
      else if (r.authed) resolve(ws);
      else reject(new Error(r.error));
    });
    ws.on("close", (code) => { ws.closeCode = code; reject(new Error(`closed ${code}`)); });
    ws.on("error", reject);
  });
}

// Command over the socket with this token -> HTTP status
const cmd = (tok) => new Promise((resolve, reject) => {
  const r = http.request({ socketPath: socketPath(home), method: "POST", path: "/cmd",
    headers: { "content-type": "application/json", authorization: `Bearer ${tok}` } }, (res) => { res.resume(); resolve(res.statusCode); });
  r.on("error", reject);
  r.end(JSON.stringify({ cmd: "sequences", args: {} }));
});
const closed = (ws) => new Promise((r) => (ws.readyState === WebSocket.CLOSED ? r(ws.closeCode) : ws.once("close", r)));
const until = async (condition) => { while (!condition()) await new Promise((r) => setTimeout(r, 10)); };

before(async () => {
  fs.mkdirSync(home, { mode: 0o700 });
  bridge = await startBridge({ home, port: 0, quiet: true, importRoots: [] });
});
after(async () => {
  await bridge.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("attack: after the rotation the old token counts nowhere, the old panel gets no more commands", async () => {
  const oldTok = loadToken(home), received = [];
  const ws = await panel(oldTok, received);
  ws.on("error", () => {});
  assert.equal(await cmd(oldTok), 200);
  assert.deepEqual(received, ["sequences"]);

  const newTok = newToken(home);
  assert.notEqual(newTok, oldTok);
  assert.match(newTok, /^[0-9a-f]{64}$/);
  assert.equal(fs.statSync(path.join(home, "token")).mode & 0o777, 0o600);

  assert.equal(await cmd(oldTok), 403, "old token at the socket");
  assert.equal(await closed(ws), 4003, "old panel disconnected (4003: it asks for the new token)");
  assert.equal(await cmd(newTok), 503, "new token counts – only no panel is authenticated any more");
  assert.deepEqual(received, ["sequences"], "no more commands to the old panel");
  await assert.rejects(panel(oldTok), /4003/, "authentication with the old token");

  const newPanel = await panel(newTok);
  assert.equal(await cmd(newTok), 200);
  newPanel.close();
});

test("attack: a request with the old token waiting in the queue during the rotation does not reach the new panel", async () => {
  const oldTok = loadToken(home), pending = [], received = [];
  const a = await panel(oldTok, [], pending);
  a.on("error", () => {});
  const first = cmd(oldTok); // panel A does not answer – the queue stands still
  await until(() => pending.length === 1);
  const second = cmd(oldTok); // waits in the queue, accepted while the token was still valid
  await new Promise((r) => setTimeout(r, 50));
  const newTok = newToken(home);
  const b = await panel(newTok, received); // authenticating with the new token disconnects A, the queue moves on
  await first;
  assert.equal(await second, 403, "waiting request with the old token");
  assert.deepEqual(received, [], "the new panel gets nothing from the old token");
  b.close();
  await closed(b);
});

test("attack: token file missing or broken → everything rejected, an empty token too", async () => {
  const file = path.join(home, "token"), good = loadToken(home);
  for (const content of [null, "", "broken\n"]) {
    if (content === null) fs.rmSync(file); else fs.writeFileSync(file, content, { mode: 0o600 });
    for (const t of [good, "", (content ?? "").trim()]) assert.equal(await cmd(t), 403, `${JSON.stringify(content)} / ${JSON.stringify(t)}`);
    await assert.rejects(panel(""), /4003/);
  }
  fs.writeFileSync(file, good + "\n", { mode: 0o600 });
  assert.equal(await cmd(good), 503);
});

test("newToken: if writing fails, no half-written file is left behind", () => {
  const h = path.join(tmp, "broken");
  fs.mkdirSync(path.join(h, "token", "full"), { recursive: true }); // a folder where the token should go: the rename fails
  assert.throws(() => newToken(h));
  assert.deepEqual(fs.readdirSync(h), ["token"]);
});

// Command line – as in cli.test.mjs: without a terminal (Claude's shell) rejected, at the terminal only with "yes"
// Asynchronous (not spawnSync): the bridge runs in the same process and must be able to answer meanwhile
const run = (bin, args, input = "") => new Promise((resolve) => {
  const p = spawn(bin, args, { env: { ...process.env, PPRO_BRIDGE_HOME: home, LC_ALL: "C" }, timeout: 10000 });
  let stdout = "", stderr = "";
  p.stdout.on("data", (d) => (stdout += d));
  p.stderr.on("data", (d) => (stderr += d));
  p.on("close", (status) => resolve({ status, stdout, stderr }));
  p.stdin.end(input);
});
const noTerminal = () => run(process.execPath, [ppro, "token-rotate"]);
const atTerminal = (answer) => run(...inTerminal(process.execPath, ppro, "token-rotate"), `${answer}\n`);

test("attack: token-rotate without a terminal → rejected, token unchanged", async () => {
  const prev = loadToken(home);
  const r = await noTerminal();
  assert.equal(r.status, 2);
  assert.match(r.stderr, /only works in a terminal/);
  assert.equal(loadToken(home), prev);
});

test("token-rotate at the terminal: without “yes” nothing, with “yes” a new token, old panel disconnected at once, note on pairing", { skip: process.platform !== "darwin" && "terminal emulation only with macOS script" }, async () => {
  const prev = loadToken(home);
  const no = await atTerminal("no");
  assert.match(no.stdout + no.stderr, /Cancelled – nothing changed/);
  assert.equal(loadToken(home), prev);
  const oldPanel = await panel(prev);
  oldPanel.on("error", () => {});
  const r = await atTerminal("yes");
  assert.notEqual(loadToken(home), prev);
  assert.match(r.stdout, /ppro\.mjs token/);
  assert.equal(await closed(oldPanel), 4003, "disconnected without any further command");
  assert.equal(await cmd(prev), 403);
  assert.deepEqual(fs.readdirSync(home).filter((f) => f.startsWith("token")), ["token"], "no leftovers from writing");
});
