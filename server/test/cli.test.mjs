// ppro.mjs roots | allow | revoke | token: command line for import roots and token (own HOME).
// Changes and token only at the terminal – without a terminal (the way Claude Code calls the shell) rejected. A faked
// terminal (script) gets through: the check is a tripwire, not a boundary (see ppro.mjs).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { startBridge } from "../bridge.mjs";
import WebSocket from "ws";
import Auth from "../../plugin/auth.js";
import { loadToken, loadConfig } from "../config.mjs";
import { fileURLToPath } from "node:url";
import { inTerminal } from "./_helpers.mjs";

const ppro = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), "ppro.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-cli-"));
const home = path.join(tmp, "home");
fs.mkdirSync(home, { mode: 0o700 });
fs.mkdirSync(path.join(tmp, "media"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const opts = { cwd: tmp, env: { ...process.env, PPRO_BRIDGE_HOME: home, LC_ALL: "C" }, encoding: "utf8" }; // English output
// without a terminal – the way Claude Code calls the shell
const noTerminal = (...args) => spawnSync(process.execPath, [ppro, ...args], opts);
// with a terminal (macOS: script provides one), answer is typed
const atTerminal = (answer, ...args) => spawnSync(...inTerminal(process.execPath, ppro, ...args), { ...opts, input: `${answer}\n` });
const roots = () => JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).importRoots;
const mac = { skip: process.platform !== "darwin" && "terminal emulation only with macOS script" };

test("roots (read only) works without a terminal too: without an entry, import is locked", () => {
  const r = noTerminal("roots");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /no folders allowed/);
  assert.deepEqual(roots(), []);
});

test("attack: allow, revoke and token without a terminal (Claude's shell) → rejected, nothing changed", () => {
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ importRoots: ["/Volumes/X"] }));
  for (const args of [["allow", "media"], ["revoke", "/Volumes/X"], ["token"]]) {
    const r = noTerminal(...args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, /only works in a terminal/, args.join(" "));
  }
  assert.deepEqual(roots(), ["/Volumes/X"]);
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ importRoots: [] }));
});

test("at the terminal without “yes”: nothing changed", mac, () => {
  atTerminal("no", "allow", "media");
  atTerminal("", "allow", "media");
  assert.deepEqual(roots(), []);
});

test("at the terminal with “yes”: allow adds the absolute path, revoke takes it out (German “ja” still counts)", mac, () => {
  const abs = fs.realpathSync.native(path.join(tmp, "media"));
  const r = atTerminal("yes", "allow", "media");
  assert.match(r.stdout, new RegExp(`✓ ${abs}`));
  assert.deepEqual(roots(), [abs]);
  atTerminal("ja", "revoke", "media");
  assert.deepEqual(roots(), []);
});

test("German system language: question and list in German, “ja” and “yes” both confirm", mac, () => {
  const abs = fs.realpathSync.native(path.join(tmp, "media"));
  const de = (answer, ...args) => spawnSync(...inTerminal(process.execPath, ppro, ...args),
    { ...opts, env: { ...opts.env, LC_ALL: "de_DE.UTF-8" }, input: `${answer}\n` });
  const r = de("ja", "allow", "media");
  assert.match(r.stdout, new RegExp(`Ordner ${abs} für den Import freigeben\\? Zum Bestätigen „ja“ tippen:`));
  assert.deepEqual(roots(), [abs]);
  de("yes", "revoke", "media");
  assert.deepEqual(roots(), []);
  assert.match(de("", "roots").stdout, /keine Ordner freigegeben – Import gesperrt/);
});

test("at the terminal: blocked folder and missing folder are rejected", mac, () => {
  for (const args of [["allow", "/etc"], ["allow"], ["revoke", "/doesnotexist"]]) {
    const r = atTerminal("yes", ...args);
    assert.match(r.stdout + r.stderr, /allowed|Usage/, args.join(" "));
  }
  assert.deepEqual(roots(), []);
});

test("roots with the bridge in eval mode: note that the list does not count right now", async () => {
  const evalDir = path.join(tmp, "work");
  fs.mkdirSync(evalDir);
  const bridge = await startBridge({ home, port: 0, quiet: true, evalDir, importRoots: [path.join(tmp, "media")] });
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [ppro, "roots"], opts);
    assert.match(stdout, /eval mode .*this list counts only after a restart/);
  } finally { await bridge.close(); }
  assert.doesNotMatch(noTerminal("roots").stdout, /eval mode/);
});

test("ping: without a panel no note; if the panel names a different version than the bridge (or none) → reload the plugin", async () => {
  const bridge = await startBridge({ home, port: 0, quiet: true });
  const ping = () => promisify(execFile)(process.execPath, [ppro, "ping"], opts);
  const panel = (hello) => new Promise((ok, fail) => {
    const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
    const hs = Auth.clientHandshake(loadToken(home), { hello: "premiere", ...hello }, bridge.port);
    ws.on("message", (d) => { const r = hs.handle(JSON.parse(d)); if (r.reply) ws.send(JSON.stringify(r.reply)); else if (r.authed) ok(ws); else fail(new Error(r.error)); });
    ws.on("error", fail);
  });
  const own = JSON.parse(fs.readFileSync(path.join(path.dirname(ppro), "package.json"), "utf8")).version;
  try {
    assert.equal((await ping()).stderr, "");
    const old = await panel({ version: "0.0.1" });
    assert.match((await ping()).stderr, new RegExp(`panel 0\\.0\\.1, bridge ${own.replaceAll(".", "\\.")} – reload the plugin or the bridge`));
    old.close();
    const none = await panel({});
    assert.match((await ping()).stderr, /panel without version, bridge .* reload/);
    none.close();
    const same = await panel({ version: own });
    assert.equal((await ping()).stderr, "");
    same.close();
  } finally { await bridge.close(); }
});

test("clients: showing works without a terminal; client and client-revoke without a terminal → rejected, nothing changed", () => {
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ importRoots: [] }));
  assert.match(noTerminal("clients").stdout, /no client folders/);
  for (const args of [["client", "Client A", "media"], ["client-revoke", "Client A"]]) {
    const r = noTerminal(...args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, /only works in a terminal/);
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).clients, undefined);
});

test("clients at the terminal: with “yes” added (resolved path), without not; client-revoke takes it out", mac, () => {
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ importRoots: [] }));
  const clients = () => JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).clients;
  atTerminal("no", "client", "Client A", "media");
  assert.equal(clients(), undefined);
  const r = atTerminal("yes", "client", "Client A", "media");
  assert.match(r.stdout, /✓ Client A: /);
  assert.deepEqual(clients(), { "Client A": fs.realpathSync(path.join(tmp, "media")) });
  atTerminal("yes", "client-revoke", "Client A");
  assert.deepEqual(clients(), {});
});

test("config.json with the old German key “kunden” → rejected with a note to rename it to “clients”, nothing guessed", () => {
  const h = path.join(tmp, "old-key");
  fs.mkdirSync(h, { mode: 0o700 });
  const cfg = JSON.stringify({ importRoots: [], kunden: { "Client A": path.join(tmp, "media") } });
  fs.writeFileSync(path.join(h, "config.json"), cfg);
  assert.throws(() => loadConfig(h), /"kunden".*"clients"/);
  const r = spawnSync(process.execPath, [ppro, "clients"], { ...opts, env: { ...process.env, PPRO_BRIDGE_HOME: h, LC_ALL: "C" } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /"clients"/);
  assert.equal(fs.readFileSync(path.join(h, "config.json"), "utf8"), cfg, "config.json unchanged");
});

test("Claude Code in the repo: project settings block allow, revoke, token, both private folders, the template and the mode without prompts", () => {
  const s = JSON.parse(fs.readFileSync(path.join(path.dirname(ppro), "..", ".claude", "settings.json"), "utf8"));
  for (const rule of ["Bash(*ppro.mjs allow*)", "Bash(*ppro.mjs revoke*)", "Bash(*ppro.mjs token*)", "Bash(*ppro.mjs client*)",
                      "Bash(*claude-premiere-bridge*)", "Read(~/.config/claude-premiere-bridge/**)", "Edit(~/.config/claude-premiere-bridge/**)",
                      "Bash(*premiere-mcp-codex*)", "Read(~/.config/premiere-mcp-codex/**)", "Edit(~/.config/premiere-mcp-codex/**)",
                      "Edit(/evals/template/**)"])
    assert.ok(s.permissions.deny.includes(rule), rule);
  assert.equal(s.permissions.disableBypassPermissionsMode, "disable");
});
