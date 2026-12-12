// Output: render, XML/OTIO and package only in client projects, only into a NEW folder <client>/Output/<timestamp>/,
// which the bridge determines and creates. The package copies the project file and only allowed media – nothing else.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import Auth from "../../plugin/auth.js";
import { startBridge } from "../bridge.mjs";
import { ALLOWED, loadToken } from "../config.mjs";
import { client } from "./_helpers.mjs";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ppro-output-")));
const home = path.join(tmp, "home");
const A = path.join(tmp, "client_a"), archive = path.join(tmp, "archive"), foreign = path.join(tmp, "foreign"), B = path.join(archive, "client_b");
for (const d of [path.join(A, "Shoot"), archive, foreign, B]) fs.mkdirSync(d, { recursive: true });
const preset = path.join(tmp, "h264.epr");
fs.writeFileSync(preset, "epr");
fs.writeFileSync(path.join(B, "b.mov"), "client b");
fs.mkdirSync(home, { mode: 0o700 });
fs.writeFileSync(path.join(A, "Film.prproj"), "project");
fs.writeFileSync(path.join(A, "Shoot", "clip.mov"), "image");
fs.writeFileSync(path.join(archive, "music.wav"), "audio");
fs.writeFileSync(path.join(foreign, "secret.mov"), "secret");
fs.symlinkSync(path.join(foreign, "secret.mov"), path.join(A, "Shoot", "link.mov"));
fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ importRoots: [archive], clients: { "Client A": A, "Client B": B } }));

let bridge, active = path.join(A, "Film.prproj"), reply = {};
const received = [];
before(async () => {
  bridge = await startBridge({ home, port: 0, quiet: true, exportPreset: preset });
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
    const hs = Auth.clientHandshake(loadToken(home), { hello: "premiere", commands: ALLOWED }, bridge.port);
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      if (!hs.authed) { const r = hs.handle(m); if (r.reply) ws.send(JSON.stringify(r.reply)); else if (r.authed) resolve(); else reject(); return; }
      received.push(m);
      if (m.cmd === "status") return ws.send(JSON.stringify({ id: m.id, ok: true, result: { project: active ? { name: path.basename(active), path: active } : null } }));
      ws.send(JSON.stringify({ id: m.id, ...(reply[m.cmd] || { ok: true, result: { echo: m.cmd, args: m.args } }) }));
    });
  });
});
after(async () => { await bridge.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const call = client(home);
const last = (cmd) => received.filter((m) => m.cmd === cmd).at(-1);
const outputs = () => (fs.existsSync(path.join(A, "Output")) ? fs.readdirSync(path.join(A, "Output")) : []);

test("Render: new folder <client>/Output/<timestamp>/, file named after the timeline – path from the bridge, never from the caller", async () => {
  const r = await call("export_sequence", { sequence: "Film/Cut 1", path: "/etc/x.mp4" });
  assert.equal(r.ok, true, r.error);
  const { args } = last("export_sequence");
  assert.equal(args.sequence, "Film/Cut 1");
  assert.equal(path.dirname(path.dirname(args.path)), path.join(A, "Output"));
  assert.equal(path.basename(args.path), "Film_Cut 1.mp4"); // / in the timeline name defused
  assert.equal(fs.statSync(path.dirname(args.path)).isDirectory(), true);
  assert.equal(args.preset, preset);
  // once more right away: another, new folder – never overwrite
  await call("export_sequence", { sequence: "Film/Cut 1" });
  assert.notEqual(path.dirname(last("export_sequence").args.path), path.dirname(args.path));
});

test("Attack: output without a client project (foreign project, none open) → DENIED, no folder, nothing at the panel", async () => {
  const notStatus = () => received.filter((m) => m.cmd !== "status").length;
  const prior = [outputs().length, notStatus()];
  for (const p of [path.join(foreign, "X.prproj"), null]) {
    active = p;
    for (const cmd of ["export_sequence", "export_xml", "package"]) {
      const r = await call(cmd, { sequence: "Film", type: "fcpxml" });
      assert.deepEqual([r.ok, r.code], [false, "DENIED"], `${cmd} ${p}`);
    }
  }
  active = path.join(A, "Film.prproj");
  assert.deepEqual([outputs().length, notStatus()], prior);
});

test("If the output fails in the panel (e.g. XML only from Premiere 26.2), no empty folder is left behind", async () => {
  const prior = outputs();
  reply.export_xml = { ok: false, error: "Premiere can export XML only from version 26.2", code: "UNSUPPORTED" };
  const r = await call("export_xml", { sequence: "Film", type: "fcpxml" });
  assert.deepEqual([r.ok, r.code], [false, "UNSUPPORTED"]);
  assert.deepEqual(outputs(), prior);
  delete reply.export_xml;
  assert.equal((await call("export_xml", { sequence: "Film", type: "doc" })).code, "INVALID_ARGUMENT"); // only fcpxml or otio
  assert.match(last("export_xml")?.args.path || "", /\.xml$/);
});

test("Package: project file and allowed media copied, foreign files and links pointing outside only listed – nothing overwritten", async () => {
  reply.package = { ok: true, result: { path: path.join(A, "Film.prproj"),
    media: [path.join(A, "Shoot", "clip.mov"), path.join(archive, "music.wav"), path.join(foreign, "secret.mov"), path.join(A, "Shoot", "link.mov"), "/etc/hosts",
            path.join(B, "b.mov")] } };
  const r = await call("package");
  assert.equal(r.ok, true, r.error);
  const target = r.result.folder;
  assert.equal(path.dirname(target), path.join(A, "Output"));
  assert.equal(fs.readFileSync(path.join(target, "Film.prproj"), "utf8"), "project");
  assert.equal(fs.readFileSync(path.join(target, "Media", "Shoot", "clip.mov"), "utf8"), "image");
  assert.equal(fs.readFileSync(path.join(target, "Media", "external", "music.wav"), "utf8"), "audio");
  assert.deepEqual(r.result.copied, 2);
  // never media of another client – not even if its folder lies in a global import root
  assert.deepEqual(r.result.notCopied.sort(), [path.join(A, "Shoot", "link.mov"), path.join(foreign, "secret.mov"), "/etc/hosts", path.join(B, "b.mov")].sort());
  const all = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : all.push(e.name); })(target);
  assert.equal(all.includes("secret.mov") || all.includes("hosts") || all.includes("link.mov") || all.includes("b.mov"), false);
  delete reply.package;
});

test("Package: if the panel names a project outside the client folder → DENIED, no folder is left", async () => {
  const prior = outputs();
  reply.package = { ok: true, result: { path: path.join(foreign, "X.prproj"), media: [] } };
  fs.writeFileSync(path.join(foreign, "X.prproj"), "");
  const r = await call("package");
  delete reply.package;
  assert.deepEqual([r.ok, r.code], [false, "DENIED"]);
  assert.deepEqual(outputs(), prior);
});

test("Attack: output is a link pointing outside → DENIED, nothing at the panel", async () => {
  const prior = received.length;
  const old = path.join(A, "Output_old");
  if (fs.existsSync(path.join(A, "Output"))) fs.renameSync(path.join(A, "Output"), old);
  fs.symlinkSync(foreign, path.join(A, "Output"));
  try {
    const r = await call("export_sequence", { sequence: "Film" });
    assert.deepEqual([r.ok, r.code], [false, "DENIED"]);
    assert.equal(received.filter((m) => m.cmd !== "status").length, received.slice(0, prior).filter((m) => m.cmd !== "status").length);
  } finally { fs.rmSync(path.join(A, "Output")); if (fs.existsSync(old)) fs.renameSync(old, path.join(A, "Output")); }
});

test("Render without an export preset (Premiere not found) → UNSUPPORTED, no folder, nothing at the panel", async () => {
  const prior = [outputs(), received.filter((m) => m.cmd === "export_sequence").length];
  fs.renameSync(preset, preset + ".gone");
  const r = await call("export_sequence", { sequence: "Film" });
  fs.renameSync(preset + ".gone", preset);
  assert.deepEqual([r.ok, r.code], [false, "UNSUPPORTED"]);
  assert.deepEqual([outputs(), received.filter((m) => m.cmd === "export_sequence").length], prior);
});
