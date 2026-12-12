// Projects per client: client folders are set only by the user at the terminal; projects are created and opened only
// inside them (the bridge determines the path); if the active project lies in a client folder, ONLY that folder counts for import.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import Auth from "../../plugin/auth.js";
import { startBridge } from "../bridge.mjs";
import { ALLOWED, loadToken } from "../config.mjs";
import { clientFolders, allowClient, revokeClient } from "../access.mjs";
import { client } from "./_helpers.mjs";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ppro-clients-")));
const home = path.join(tmp, "home");
const A = path.join(tmp, "client_a"), B = path.join(tmp, "client_b"), global = path.join(tmp, "archive");
for (const d of [A, B, global, path.join(A, "Projects"), path.join(tmp, "outside")]) fs.mkdirSync(d, { recursive: true });
fs.mkdirSync(home, { mode: 0o700 });
for (const d of [A, B, global]) fs.writeFileSync(path.join(d, "clip.mov"), "x");
fs.writeFileSync(path.join(A, "Film.prproj"), "");
fs.writeFileSync(path.join(A, "Projects", "Old.prproj"), "");
fs.writeFileSync(path.join(A, ".hidden.prproj"), "");
fs.writeFileSync(path.join(tmp, "outside", "Foreign.prproj"), "");
fs.symlinkSync(path.join(tmp, "outside", "Foreign.prproj"), path.join(A, "Link.prproj"));
fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ importRoots: [global], clients: { "Client A": A, "Client B": B } }));

let bridge, active = path.join(A, "Film.prproj"), statusError = false;
const received = [];
before(async () => {
  bridge = await startBridge({ home, port: 0, quiet: true });
  const token = loadToken(home);
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
    const hs = Auth.clientHandshake(token, { hello: "premiere", commands: ALLOWED }, bridge.port);
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      if (!hs.authed) { const r = hs.handle(m); if (r.reply) ws.send(JSON.stringify(r.reply)); else if (r.authed) resolve(); else reject(); return; }
      received.push(m);
      if (m.cmd === "status" && statusError) return ws.send(JSON.stringify({ id: m.id, ok: false, error: "Premiere busy", code: "PREMIERE_ERROR" }));
      const result = m.cmd === "status" ? { project: active ? { name: path.basename(active), path: active } : null } : { echo: m.cmd, args: m.args };
      ws.send(JSON.stringify({ id: m.id, ok: true, result }));
    });
  });
});
after(async () => { await bridge.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const call = client(home);
const last = () => received.at(-1);

test("Import: active project at client A → only from A's folder; B and global import roots → DENIED", async () => {
  active = path.join(A, "Film.prproj");
  assert.equal((await call("import_files", { paths: [path.join(A, "clip.mov")] })).ok, true);
  for (const d of [B, global]) {
    const r = await call("import_files", { paths: [path.join(d, "clip.mov")] });
    assert.deepEqual([r.status, r.code], [403, "DENIED"], d);
  }
  active = path.join(A, "Projects", "Old.prproj"); // in a sub-folder, too, the project belongs to A
  assert.equal((await call("import_files", { paths: [path.join(B, "clip.mov")] })).code, "DENIED");
});

test("Import: project outside all clients → global import roots, not the client folders", async () => {
  active = path.join(tmp, "outside", "Foreign.prproj");
  assert.equal((await call("import_files", { paths: [path.join(global, "clip.mov")] })).ok, true);
  assert.equal((await call("import_files", { paths: [path.join(A, "clip.mov")] })).code, "DENIED");
  active = null; // no project open
  assert.equal((await call("import_files", { paths: [path.join(A, "clip.mov")] })).code, "DENIED");
});

test("Status (GDPR, data minimisation): only the client of the active project with its projects – never other clients", async () => {
  active = path.join(A, "Film.prproj");
  const r = (await call("status")).result;
  assert.equal(r.client, "Client A");
  assert.deepEqual(r.clients, [{ name: "Client A", projects: ["Film"] }]); // without hidden ones, links pointing outside; client B missing
  active = path.join(B, "X.prproj");
  assert.deepEqual((await call("status")).result.clients, [{ name: "Client B", projects: [] }]);
  for (const p of [path.join(tmp, "outside", "Foreign.prproj"), null]) { // no client project: no clients, no project names
    active = p;
    const s = (await call("status")).result;
    assert.deepEqual([s.client, s.clients], [null, []], String(p));
  }
  active = path.join(tmp, "outside", "Foreign.prproj"); // switching still works, with client and name from the user
  assert.equal((await call("open_project", { client: "Client A", name: "Film" })).ok, true);
});

test("open_project: the bridge determines the path – the panel only gets <client folder>/<name>.prproj", async () => {
  const r = await call("open_project", { client: "Client A", name: "Film", path: "/etc/passwd" });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(last().args, { path: path.join(A, "Film.prproj") });
});

test("Attack open_project: unknown client, name with path or invisible characters, link pointing outside, missing → rejected, never at the panel", async () => {
  const prior = received.filter((m) => m.cmd === "open_project").length;
  for (const [args, code] of [
    [{ client: "Client C", name: "Film" }, "NOT_FOUND"], [{ client: "__proto__", name: "Film" }, "NOT_FOUND"],
    [{ client: "Client A", name: "../client_b/x" }, "INVALID_ARGUMENT"], [{ client: "Client A", name: "Projects/Old" }, "INVALID_ARGUMENT"],
    [{ client: "Client A", name: ".hidden" }, "INVALID_ARGUMENT"], [{ client: "Client A", name: "Good‮exe" }, "INVALID_ARGUMENT"],
    [{ client: "Client A", name: "" }, "INVALID_ARGUMENT"], [{ client: "Client A", name: 5 }, "INVALID_ARGUMENT"], [{ client: "Client A" }, "INVALID_ARGUMENT"],
    [{ client: "Client A", name: "Link" }, "DENIED"], [{ client: "Client A", name: "Missing" }, "NOT_FOUND"],
  ]) {
    const r = await call("open_project", args);
    assert.deepEqual([r.ok, r.code], [false, code], JSON.stringify(args));
  }
  assert.equal(received.filter((m) => m.cmd === "open_project").length, prior);
});

test("create_project: new in the client folder; name already exists → ALREADY_EXISTS; the bridge creates no file itself", async () => {
  const r = await call("create_project", { client: "Client B", name: "New 2026" });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(last().args, { path: path.join(B, "New 2026.prproj") });
  assert.equal(fs.existsSync(path.join(B, "New 2026.prproj")), false);
  assert.equal((await call("create_project", { client: "Client A", name: "Film" })).code, "ALREADY_EXISTS");
  assert.equal((await call("create_project", { client: "Client A", name: "a/b" })).code, "INVALID_ARGUMENT");
});

test("Client folders: system folders, home, overlaps (both) and invalid names are discarded", () => {
  const C = path.join(A, "Projects");
  const { ok, ignored } = clientFolders({ "Client A": A, "Inner": C, "Client B": B, "Etc": "/etc", "Home": os.homedir(), "a/b": global, "Rel": "client_b" });
  assert.deepEqual(ok, { "Client B": B });
  assert.deepEqual(ignored.sort(), ["Client A", "Etc", "Home", "Inner", "Rel", "a/b"].sort());
  assert.deepEqual(clientFolders(undefined), { ok: {}, ignored: [] });
  assert.deepEqual(clientFolders(["x"]), { ok: {}, ignored: [] });
});

test("allowClient/revokeClient: resolved path, no overlap, no duplicate name; file stays 0600", () => {
  const h = path.join(tmp, "home2");
  fs.mkdirSync(h, { mode: 0o700 });
  fs.writeFileSync(path.join(h, "config.json"), JSON.stringify({ importRoots: [global] }), { mode: 0o600 });
  allowClient("Client A", A, h);
  assert.throws(() => allowClient("Client A", B, h), /already exists/);
  assert.throws(() => allowClient("Inner", path.join(A, "Projects"), h), /overlaps/);
  assert.throws(() => allowClient("Etc", "/etc", h), { code: "DENIED" });
  assert.throws(() => allowClient("a/b", B, h), /invalid name/);
  const cfg = JSON.parse(fs.readFileSync(path.join(h, "config.json"), "utf8"));
  assert.deepEqual(cfg, { importRoots: [global], clients: { "Client A": A } });
  assert.equal(fs.statSync(path.join(h, "config.json")).mode & 0o777, 0o600);
  revokeClient("Client A", h);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h, "config.json"), "utf8")).clients, {});
  assert.throws(() => revokeClient("Client A", h), /not allowed/);
});

test("Attack: the panel cannot name the active project → import NOT_READY, never with the global import roots", async () => {
  active = path.join(A, "Film.prproj");
  statusError = true;
  const prior = received.filter((m) => m.cmd === "import_files").length;
  const r = await call("import_files", { paths: [path.join(global, "clip.mov")] });
  statusError = false;
  assert.deepEqual([r.ok, r.code], [false, "NOT_READY"]);
  assert.equal(received.filter((m) => m.cmd === "import_files").length, prior);
});

test("Attack: active project at A, but not (yet) on disk → still only A's folder", async () => {
  active = path.join(A, "Unsaved.prproj");
  assert.equal((await call("import_files", { paths: [path.join(global, "clip.mov")] })).code, "DENIED");
  assert.equal((await call("import_files", { paths: [path.join(A, "clip.mov")] })).ok, true);
  assert.equal((await call("status")).result.client, "Client A");
});

test("Attack create_project: dead link with the name in the client folder → rejected (Premiere would otherwise write to its target)", async () => {
  fs.symlinkSync(path.join(tmp, "outside", "New.prproj"), path.join(B, "Dead.prproj"));
  const prior = received.filter((m) => m.cmd === "create_project").length;
  assert.equal((await call("create_project", { client: "Client B", name: "Dead" })).code, "ALREADY_EXISTS");
  assert.equal(received.filter((m) => m.cmd === "create_project").length, prior);
  fs.rmSync(path.join(B, "Dead.prproj"));
});

test("Attack: client folder inside a global import root – a foreign project still imports nothing from the client folder", async () => {
  const cfg = path.join(home, "config.json"), old = fs.readFileSync(cfg, "utf8");
  fs.writeFileSync(cfg, JSON.stringify({ importRoots: [tmp], clients: { "Client A": A, "Client B": B } }));
  active = path.join(tmp, "outside", "Foreign.prproj");
  assert.equal((await call("import_files", { paths: [path.join(global, "clip.mov")] })).ok, true);
  for (const d of [A, B]) assert.equal((await call("import_files", { paths: [path.join(d, "clip.mov")] })).code, "DENIED", d);
  fs.writeFileSync(cfg, old);
});
