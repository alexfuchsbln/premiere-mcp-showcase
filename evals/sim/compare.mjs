#!/usr/bin/env node
// Simulation <-> real Premiere: the same command sequence on both, replies compared.
//   node compare.mjs      the real project must lie in evals/work/ and match snapshot.json
// Changes the real (test) project: creates bins/timelines (rough cuts too), sorts by plan. Nothing is deleted.
// Five clicks are needed in the panel (3 × Discard, 2 × Apply); the script waits for each.
// Requires the bridge in eval mode (evals/real.mjs) – then it checks the project for every write command.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOME, bridgeCmd } from "../../server/config.mjs";
import { startSim } from "./sim.mjs";
import { realTarget } from "../real.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const media = path.join(here, "..", "fixture", "media");
const MEDIA = fs.existsSync(media) ? fs.realpathSync.native(media) : media; // not generated yet: the tests of this file still load

const client = (home) => async (cmd, args = {}) => {
  const j = await bridgeCmd(cmd, args, home);
  return j.ok ? { result: j.result } : { error: j.error, code: j.code };
};

// IDs and GUIDs necessarily differ for new items – do not compare them (nor the plan's clock time)
const norm = (v) => JSON.parse(JSON.stringify(v, (k, x) => (["id", "guid", "piId", "validUntil"].includes(k) ? undefined : x)));

async function ids(call, bin, pred) {
  const r = await call("clip_info", { path: bin, limit: 200 });
  return r.result.items.filter(pred).map((c) => c.id);
}

// Rough cut arguments with the IDs of each side: parts = [[clip name, in?, out?], …]; the name "Erkundung Timeline"
// stands for the timeline itself (not allowed as a source)
export const cut = (name, parts) => async (call) => {
  const all = [...(await call("clip_info", { recursive: true, limit: 200 })).result.items, ...(await call("list", { path: "" })).result];
  const id = (n) => { const c = all.find((x) => x.name === n); if (!c) throw new Error(`clip missing: ${n}`); return c.id; };
  return { name, target: "Rough cuts", segments: parts.map(([n, a, b]) => ({ id: id(n), ...(a !== undefined && { in: a }), ...(b !== undefined && { out: b }) })) };
};

// Segments as objects with clip names instead of IDs ({clip, …fields}), plus further arguments (markers, format)
const idOf = async (call) => {
  const all = (await call("clip_info", { recursive: true, limit: 200 })).result.items;
  return (n) => { const c = all.find((x) => x.name === n); if (!c) throw new Error(`clip missing: ${n}`); return c.id; };
};
export const film = (name, parts, extra = {}) => async (call) => {
  const id = await idOf(call);
  return { name, target: "Rough cuts", ...extra, segments: parts.map(({ clip, ...f }) => ({ id: id(clip), ...f })) };
};
const M8 = ["KINO_2398.MOV", "TV_2997.MP4", "HOCH_0001.MP4", "MUSIK_01.WAV"].map((f) => path.join(MEDIA, "m8", f));

// Command sequence; entries with a function get the IDs of each side
const STEPS = [
  ["tree", { depth: 3 }],
  ["list", { path: "Testmaterial" }],
  ["clip_info", { path: "", recursive: true, limit: 200 }],
  ["sequences", {}],
  ["markers", { sequence: "Erkundung Timeline" }],
  ["markers", { path: "Testmaterial" }],
  ["markers", { path: "", recursive: true, limit: 1, offset: 1 }],
  ["markers", {}],
  ["create_bin", { path: "Empty/Sub" }],
  ["plan_sort", { path: "Testmaterial", by: "shoot_day" }],
  ["discard", {}],
  ["plan_sort", { path: "Testmaterial", by: "disk_folder" }],
  ["discard", {}],
  ["plan_sort", { path: "", recursive: true, by: "media_type" }],
  ["discard", {}],
  ["plan_sort", async (call) => ({ path: "Testmaterial", name: "Days",
     groups: { "Day 1": await ids(call, "Testmaterial", (c) => (c.captured || "").startsWith("2025-06-10")) } })],
  ["apply", {}],
  ["tree", { depth: 3 }],
  ["list", { path: "Days/Day 1" }],
  ["create_sequence_from_bin", { name: "Day 1", bin: "Days/Day 1", target: "Days" }],
  ["sequence_items", { name: "Day 1" }],
  ["sequences", {}],
  ["list", { path: "Days" }],
  ["create_rough_cut", cut("Selection", [["C0005.MP4", 1.8, 3.28], ["ZOOM0001.WAV", 2, 4], ["IMG_0102.JPG", undefined, 2], ["C0001.MP4"]])],
  ["create_rough_cut", cut("Range", [["DJI_0001.MP4", 2.68, 5], ["DJI_0002.MP4", 0, 2.68]])],
  ["sequence_items", { name: "Selection" }],
  ["sequence_items", { name: "Range" }],
  ["sequence_items", { name: "Erkundung Timeline" }],
  ["create_rough_cut", cut("Day 1", [["C0002.MP4"]])],
  ["create_rough_cut", cut("X", [["C0002.MP4"], ["C0006.MP4"]])],
  ["create_rough_cut", cut("X", [["C0002.MP4", 0, 99]])],
  ["create_rough_cut", cut("X", [["Erkundung Timeline"]])],
  ["tree", { depth: 3 }],
  ["plan_sort", async (call) => ({ path: "Testmaterial", name: "Offline", groups: { gone: await ids(call, "Testmaterial", (c) => c.offline) } })],
  ["apply", {}],
  ["plan_status", {}],
  ["clip_info", { path: "Offline/gone" }],
  ["import_files", { paths: [path.join(MEDIA, "card_A", "C0001.MP4")], bin: "Newly imported" }],
  ["clip_info", { path: "Newly imported" }],
  ["list", { path: "doesnotexist" }],
  ["sequence_items", { name: "doesnotexist" }],
  ["plan_sort", { path: "Testmaterial", groups: { x: [] } }],
  ["plan_sort", { path: "Testmaterial", by: "camera" }],
  ["plan_sort", { path: "Testmaterial", by: "shoot_day", name: "Days" }],
  ["plan_sort", { path: "Empty" }],
  ["plan_sort", { path: "Empty", by: "shoot_day" }],
  ["create_sequence_from_bin", { name: "empty", bin: "Offline/doesnotexist" }],
  ["create_sequence_from_bin", { name: "Day 1", bin: "Days/Day 1" }],
  ["tree", { depth: 3 }],
  // Extra clips, tracks, gaps, frames, markers, format
  ["import_files", { paths: M8, bin: "M8" }],
  ["clip_info", { path: "M8" }],
  ["create_rough_cut", film("Film", [
    { clip: "KINO_2398.MOV", inFrame: 10, outFrame: 58 }, { clip: "TV_2997.MP4", inFrame: 30, outFrame: 90 },
    { clip: "KINO_2398.MOV", atFrame: 120, outFrame: 24 }, { clip: "MUSIK_01.WAV", track: 3, in: 5, out: 15 },
    { clip: "KINO_2398.MOV", track: 2, atFrame: 24, inFrame: 72, outFrame: 96 }], {
    markers: [{ name: "Take 3", comment: "Review: good", atFrame: 24, durationFrames: 48, color: 3 }, { name: "Point", at: 3 }] })],
  ["sequence_items", { name: "Film" }],
  ["markers", { sequence: "Film" }],
  ["create_rough_cut", film("Portrait", [{ clip: "HOCH_0001.MP4" }, { clip: "C0001.MP4", out: 2 }], { format: { width: 1080, height: 1920 } })],
  ["sequence_items", { name: "Portrait" }],
  ["create_rough_cut", film("Frame rate", [{ clip: "C0001.MP4" }], { format: { fps: 23.976 } })],
  ["create_rough_cut", film("Audio first", [{ clip: "MUSIK_01.WAV", out: 4 }, { clip: "C0002.MP4", track: 2 }])],
  ["create_rough_cut", film("Still first", [{ clip: "IMG_0103.JPG" }, { clip: "C0002.MP4" }])],
  ["sequences", {}],
  ["add_clip_markers", async (call) => { const id = await idOf(call);
    return { markers: [{ id: id("KINO_2398.MOV"), name: "Take 7", comment: "soft focus", atFrame: 24, durationFrames: 24, color: 1 },
                       { id: id("MUSIK_01.WAV"), name: "Chorus", at: 10 }] }; }],
  ["markers", { path: "M8" }],
  ["add_clip_markers", async (call) => { const id = await idOf(call);
    return { markers: [{ id: id("KINO_2398.MOV"), name: "too late", atFrame: 140, durationFrames: 10 }] }; }],
  ["sequence_items", { name: "Film" }],
];

// Button in the panel ("apply"/"discard") for the plan created last on each side.
// If none is open (the previous plan_sort failed), abort – otherwise the run would wait for an old plan.
const BUTTONS = ["apply", "discard"];
export async function pressButton(call, panel, which) {
  const p = (await call("plan_status")).result;
  if (p?.status !== "open") throw new Error(`no open plan (last: ${p?.id} ${p?.status}) – did the previous plan_sort fail? Aborting.`);
  await panel[which](p.id);
  return call("plan_status", { id: p.id });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const target = await realTarget();
  const real = client(HOME);
  const sim = await startSim();
  const simCall = client(sim.home);

  let diffs = 0;
  for (const [cmd, args] of STEPS) {
    const out = [];
    for (const [call, panel] of [[real, target.panel], [simCall, sim.panel]])
      out.push(BUTTONS.includes(cmd) ? await pressButton(call, panel, cmd) : await call(cmd, typeof args === "function" ? await args(call) : args));
    const [a, b] = out.map((o) => JSON.stringify(norm(o)));
    const same = a === b;
    if (!same) diffs++;
    console.log(`${same ? "✓" : "✗"} ${cmd} ${typeof args === "function" ? "(ids)" : JSON.stringify(args)}`);
    if (!same) { console.log("   real:", a.slice(0, 700)); console.log("   sim :", b.slice(0, 700)); }
  }
  await sim.close();
  console.log(diffs ? `${diffs} deviation(s)` : "simulation = Premiere in every step");
  process.exitCode = diffs ? 1 : 0;
}
