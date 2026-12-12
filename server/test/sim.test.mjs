// Tests for the simulation (evals/sim): separation from the real Premiere and behaviour like the panel.
import { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import Auth from "../../plugin/auth.js";
import { startSim } from "../../evals/sim/sim.mjs";
import { loadToken } from "../config.mjs";
import { media, hasMedia, withMedia, client } from "./_helpers.mjs";

let sim;
const call = (cmd, args) => client(sim.home)(cmd, args);

before(async () => {
  if (!hasMedia) return;
  sim = await startSim();
});
after(async () => { if (sim) await sim.close(); });

const t = withMedia;

t("own bridge: own port, own socket, own token, folder readable only by me", () => {
  assert.notEqual(sim.port, 8787);
  assert.ok(fs.statSync(path.join(sim.home, "bridge.sock")).isSocket());
  assert.equal(fs.statSync(sim.home).mode & 0o777, 0o700);
  const real = path.join(process.env.HOME, ".config", "claude-premiere-bridge", "token");
  if (fs.existsSync(real)) assert.notEqual(loadToken(sim.home), fs.readFileSync(real, "utf8").trim());
});

t("panel with a foreign token (e.g. the real one) is rejected", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${sim.port}`);
  const hs = Auth.clientHandshake("a".repeat(64), { hello: "premiere" }, sim.port);
  const code = await new Promise((resolve) => {
    ws.on("message", (d) => { const r = hs.handle(JSON.parse(d.toString())); if (r.reply) ws.send(JSON.stringify(r.reply)); });
    ws.on("close", resolve);
  });
  assert.equal(code, 4003);
  assert.equal((await call("status")).result.project.path.startsWith("(Simulation)"), true);
});

t("initial state as in the real test project", async () => {
  const tree = (await call("tree", { depth: 2 })).result;
  assert.equal(tree.bins.Testmaterial.items, 18);
  const ci = (await call("clip_info", { path: "Testmaterial", limit: 200 })).result;
  assert.equal(ci.total, 18);
  const off = ci.items.filter((c) => c.offline).map((c) => c.name).sort();
  assert.deepEqual(off, ["C0006.MP4", "GX010004.MP4"]);
  const c1 = ci.items.find((c) => c.name === "C0001.MP4");
  assert.equal(c1.captured, "2025-06-10T09:12:00Z");
  assert.equal(c1.mediaStart, 33120);
  assert.equal(c1.fps, 25);
  const m = (await call("markers", { id: ci.items.find((c) => c.name === "GX010002.MP4").id })).result;
  assert.equal(m[0].name, "Clip Marker");
  const folder = (await call("markers", { path: "Testmaterial" })).result;
  assert.deepEqual(folder.items.map((x) => x.name).sort(), ["C0001.MP4", "C0003.MP4", "C0005.MP4", "DJI_0002.MP4", "GX010002.MP4", "GX010003.MP4"]);
  // marker with a duration (range in the clip) for the rough cut
  const good = folder.items.find((x) => x.name === "C0005.MP4").markers[0];
  assert.deepEqual([good.name, good.comments, good.start, good.duration], ["test1", "Gut!", 1.8, 0.16]);
});

t("create bin, sort by plan, build timeline – replies like the panel", async () => {
  assert.deepEqual((await call("create_bin", { path: "Empty/Sub" })).result, { created: "Empty/Sub" });
  const ci = (await call("clip_info", { path: "Testmaterial", limit: 200 })).result.items;
  const ids = ci.filter((c) => c.captured && c.captured.startsWith("2025-06-10")).map((c) => c.id);
  const plan = (await call("plan_sort", { path: "Testmaterial", groups: { "Day 1": ids }, name: "Days" })).result;
  assert.equal((await sim.panel.apply(plan.id)).status, "applied");
  assert.equal((await call("tree", { path: "Days" })).result.bins["Day 1"].items, ids.length);
  const seq = (await call("create_sequence_from_bin", { name: "Day 1", bin: "Days/Day 1" })).result;
  assert.deepEqual(seq, { name: "Day 1", clips: ids.length });
  const items = (await call("sequence_items", { name: "Day 1" })).result;
  // day 1: ZOOM0001 (8 s, audio only), C0001 (4), C0002 (3), GX010001 (3), DJI_0001 (5) – order as in the bin
  assert.deepEqual(items.audio.map((x) => x.name), ["ZOOM0001.WAV", "C0001.MP4", "C0002.MP4", "GX010001.MP4", "DJI_0001.MP4"]);
  assert.equal(items.video.length, 4);
  assert.equal(items.video[0].start, 8);
  assert.equal(items.audio.at(-1).end, 23);
  assert.ok((await call("sequences")).result.some((s) => s.name === "Day 1"));
});

t("errors like the panel, with a code: bin missing, timeline missing, name taken, segment invalid", async () => {
  const failure = async (c, a) => { const r = await call(c, a); return [r.code, r.error]; };
  assert.deepEqual(await failure("list", { path: "missing" }), ["NOT_FOUND", "bin not found: missing (in missing)"]);
  assert.deepEqual(await failure("sequence_items", { name: "x" }), ["NOT_FOUND", "timeline not found: x"]);
  const name = (await call("sequences")).result[0].name;
  assert.deepEqual(await failure("create_sequence_from_bin", { name, bin: "Testmaterial" }), ["ALREADY_EXISTS", `timeline already exists: ${name}`]);
  const [code] = await failure("create_rough_cut", { name: "New", segments: [{ id: "missing" }] });
  assert.equal(code, "NOT_FOUND");
  assert.equal((await call("create_bin", { path: "a/" + "x".repeat(101) })).code, "INVALID_ARGUMENT");
});

t("bridge rules apply here too: no deleting, no import from outside", async () => {
  assert.equal((await call("remove_items", { items: [] })).status, 403);
  assert.equal((await call("move_items", { from: "Testmaterial", ids: ["x"], to: "y" })).status, 403);
  assert.equal((await call("import_files", { paths: ["/etc/hosts"] })).status, 403);
  const ok = await call("import_files", { paths: [path.join(fs.realpathSync.native(media), "card_A", "C0001.MP4")], bin: "new" });
  assert.equal(ok.result.count, 1);
});
