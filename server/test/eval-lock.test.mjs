// Eval lock: in eval mode the bridge accepts write commands only if the active project lies in the
// eval folder – checked on every command. Reading is always allowed.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import Auth from "../../plugin/auth.js";
import { startBridge } from "../bridge.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { client, media, withMedia } from "./_helpers.mjs";
import { ALLOWED, READ, WRITE, loadToken, bridgeStatus, socketPath } from "../config.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-eval-lock-"));
const evalDir = path.join(tmp, "work");
fs.mkdirSync(evalDir);
fs.mkdirSync(path.join(tmp, "home"), { mode: 0o700 });
fs.writeFileSync(path.join(evalDir, "Control.prproj"), "");
fs.mkdirSync(evalDir + "_copy");
fs.writeFileSync(path.join(evalDir + "_copy", "P.prproj"), "");
fs.writeFileSync(path.join(tmp, "P.prproj"), "");
fs.symlinkSync(path.join(tmp, "P.prproj"), path.join(evalDir, "Link.prproj"));
// The template lies next to the eval folder as in the repo (template next to evals/work/) – never writable
fs.mkdirSync(path.join(tmp, "template"));
fs.writeFileSync(path.join(tmp, "template", "Testprojekt_Vorlage.prproj"), "");
// The user's own import root (real media) and the eval test material
for (const d of ["real", "testmedia"]) { fs.mkdirSync(path.join(tmp, d)); fs.writeFileSync(path.join(tmp, d, "clip.mov"), "x"); }
fs.writeFileSync(path.join(tmp, "home", "config.json"), JSON.stringify({ importRoots: [path.join(tmp, "real")] }));
let bridge, token;
let activeProject = path.join(evalDir, "Control.prproj"); // what the test panel reports as the active project
const received = [];

before(async () => {
  bridge = await startBridge({ home: path.join(tmp, "home"), port: 0, quiet: true, evalDir, importRoots: [path.join(tmp, "testmedia")] });
  token = loadToken(path.join(tmp, "home"));
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
    const hs = Auth.clientHandshake(token, { hello: "premiere", commands: ALLOWED }, bridge.port);
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      if (!hs.authed) { const r = hs.handle(m); if (r.reply) ws.send(JSON.stringify(r.reply)); else if (r.authed) resolve(); else reject(); return; }
      received.push(m.cmd);
      const result = m.cmd === "status" ? { project: activeProject ? { name: path.basename(activeProject), path: activeProject } : null } : { echo: m.cmd };
      ws.send(JSON.stringify({ id: m.id, ok: true, result }));
    });
  });
});
after(async () => { await bridge.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const call = client(path.join(tmp, "home"));

test("eval mode is visible in the status", async () => {
  assert.equal((await bridgeStatus(path.join(tmp, "home"))).evalDir, fs.realpathSync.native(evalDir));
});

test("read list is part of the allowlist; everything else counts as writing (new command = locked)", () => {
  // Fixed: whoever moves a write command to READ undermines the eval lock and the eval check
  assert.deepEqual([...READ].sort(), ["clip_info", "list", "markers", "plan_status", "sequence_items", "sequences", "status", "tree"]);
  assert.deepEqual(READ.filter((c) => !ALLOWED.includes(c)), []);
  assert.deepEqual([...READ, ...WRITE].sort(), [...ALLOWED].sort());
  assert.ok(WRITE.includes("plan_sort") && WRITE.includes("import_files"));
});

test("project in the eval folder: writing allowed", async () => {
  activeProject = path.join(evalDir, "Control.prproj");
  const r = await call("create_bin", { path: "x" });
  assert.equal(r.status, 200);
  assert.equal(r.result.echo, "create_bin");
});

test("other project active: every write command → 403, never reaches the panel", async () => {
  activeProject = "/Users/client/Project.prproj";
  for (const cmd of WRITE) {
    const before = received.filter((c) => c === cmd).length;
    const r = await call(cmd, { path: "x", paths: ["/not/there.mov"], ids: ["1"], to: "y", name: "n", bin: "b" });
    assert.equal(r.status, 403, cmd);
    if (cmd !== "import_files") assert.match(r.error, /eval lock/); // import already fails on the path rule
    assert.equal(received.filter((c) => c === cmd).length, before, `${cmd} must not arrive`);
  }
});

test("bypass attempts: sibling folder with the same prefix, .., link pointing outside, relative, no project", async () => {
  for (const p of [evalDir + "_copy/P.prproj", path.join(evalDir, "..", "P.prproj"), path.join(evalDir, "Link.prproj"),
                   "work/Control.prproj", null]) {
    activeProject = p;
    assert.equal((await call("create_bin", { path: "x" })).status, 403, String(p));
  }
});

test("template active (evals template folder): every write command → 403, never reaches the panel – reading works", async () => {
  activeProject = path.join(tmp, "template", "Testprojekt_Vorlage.prproj");
  for (const cmd of WRITE) {
    const before = received.filter((c) => c === cmd).length;
    const r = await call(cmd, { path: "x", paths: ["/not/there.mov"], ids: ["1"], name: "n", bin: "b", segments: [{ id: "1" }] });
    assert.equal(r.status, 403, cmd);
    assert.equal(received.filter((c) => c === cmd).length, before, `${cmd} must not arrive`);
  }
  assert.equal((await call("clip_info")).status, 200);
});

test("reading stays allowed, even with a foreign project", async () => {
  activeProject = "/Users/client/Project.prproj";
  assert.equal((await call("tree")).status, 200);
  assert.equal((await call("clip_info")).status, 200);
});

test("checked on every command, not just once", async () => {
  activeProject = path.join(evalDir, "Control.prproj");
  assert.equal((await call("create_bin", { path: "a" })).status, 200);
  activeProject = "/Users/client/Project.prproj";
  assert.equal((await call("create_bin", { path: "b" })).status, 403);
});

test("eval mode imports only from the test material – the user's own import roots (config.json) do not count", async () => {
  activeProject = path.join(evalDir, "Control.prproj");
  const real = await call("import_files", { paths: [path.join(tmp, "real", "clip.mov")] });
  assert.equal(real.status, 403);
  assert.match(real.error, /outside/);
  assert.equal((await call("import_files", { paths: [path.join(tmp, "testmedia", "clip.mov")] })).status, 200);
});

test("import with a valid file and a foreign project → 403 eval lock (not only at the path rule)", async () => {
  activeProject = "/Users/client/Project.prproj";
  const r = await call("import_files", { paths: [path.join(tmp, "testmedia", "clip.mov")] });
  assert.equal(r.status, 403);
  assert.match(r.error, /eval lock/);
});

// The real command line: node bridge.mjs --eval <dir> – own HOME, free port, no panel
async function evalBridge(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-cli-"));
  fs.chmodSync(home, 0o700);
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ importRoots: [path.join(tmp, "real")] }));
  const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bridge.mjs");
  const p = spawn(process.execPath, [bin, "--eval", evalDir], { env: { ...process.env, PPRO_BRIDGE_HOME: home, PPRO_BRIDGE_PORT: "0" } });
  try {
    for (let i = 0; i < 50 && !fs.existsSync(socketPath(home)); i++) await new Promise((r) => setTimeout(r, 100));
    await fn(client(home));
  } finally {
    p.kill();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test("bridge.mjs --eval: import from the user's own import roots (config.json) → 403, they do not count in eval mode", async () => {
  await evalBridge(async (c) => {
    const r = await c("import_files", { paths: [path.join(tmp, "real", "clip.mov")] });
    assert.equal(r.status, 403);
    assert.match(r.error, /outside/);
  });
});

withMedia("bridge.mjs --eval: import from evals/fixture/media passes the path rule (then 503 without a panel)", async () => {
  await evalBridge(async (c) => {
    const file = path.join(media, "card_A", "C0001.MP4");
    assert.equal((await c("import_files", { paths: [file] })).status, 503);
  });
});

test("eval mode: clients only from evals/work/clients – real client folders from config.json do not count", async () => {
  const real = path.join(tmp, "real_client");
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, "Film.prproj"), "");
  fs.writeFileSync(path.join(tmp, "home", "config.json"), JSON.stringify({ importRoots: [path.join(tmp, "real")], clients: { Real: real } }));
  fs.mkdirSync(path.join(evalDir, "clients", "TestClient"), { recursive: true });
  fs.writeFileSync(path.join(evalDir, "clients", "TestClient", "Film.prproj"), "");
  activeProject = path.join(evalDir, "Control.prproj");
  assert.equal((await call("open_project", { client: "Real", name: "Film" })).code, "NOT_FOUND");
  const r = await call("open_project", { client: "TestClient", name: "Film" });
  assert.equal(r.ok, true, r.error);
  activeProject = path.join(evalDir, "clients", "TestClient", "Film.prproj");
  const st = (await call("status")).result;
  assert.deepEqual(st.clients, [{ name: "TestClient", projects: ["Film"] }]);
  activeProject = path.join(evalDir, "Control.prproj");
});

test("attack on eval mode: evals/work/clients as a link to real client folders → no clients", async () => {
  const real = path.join(tmp, "real_clients");
  fs.mkdirSync(path.join(real, "Real"), { recursive: true });
  fs.writeFileSync(path.join(real, "Real", "Film.prproj"), "");
  const k = path.join(evalDir, "clients");
  fs.renameSync(k, k + "_away");
  fs.symlinkSync(real, k);
  activeProject = path.join(evalDir, "Control.prproj");
  try {
    assert.equal((await call("open_project", { client: "Real", name: "Film" })).code, "NOT_FOUND");
    assert.equal((await call("create_project", { client: "Real", name: "New" })).code, "NOT_FOUND");
    assert.deepEqual((await call("status")).result.clients, []);
  } finally { fs.rmSync(k); fs.renameSync(k + "_away", k); }
});
