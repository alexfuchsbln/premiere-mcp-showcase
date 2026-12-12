// Rough cut: premiere_create_rough_cut creates a NEW timeline from segments – all or nothing.
// Checked against plugin/timeline.js (check, position) and against the simulation through the bridge.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import Timeline from "../../plugin/timeline.js";
import { startSim } from "../../evals/sim/sim.mjs";
import { hasMedia, withMedia, client } from "./_helpers.mjs";

const T = Timeline.TICKS;
const infos = new Map([
  ["v", { id: "v", name: "a.mp4", kind: "video", duration: 4, fps: 25, audio: "48000 Hz", offline: false }],
  ["k", { id: "k", name: "cinema.mov", kind: "video", duration: 5.964, durationTicks: "1515025512000", fps: 24000 / 1001, audio: "48000 Hz", offline: false }],
  ["t", { id: "t", name: "sound.wav", kind: "audio", duration: 8, offline: false }],
  ["f", { id: "f", name: "photo.jpg", kind: "still", duration: null, offline: false }],
  ["o", { id: "o", name: "gone.mp4", kind: "video", duration: 3, offline: true }],
  ["s", { id: "s", name: "Old", kind: "sequence" }],
  ["u", { id: "u", name: "none.mp4", kind: null, duration: null, offline: false }], // Premiere returned no columns
]);
const check = (args) => Timeline.check(args, infos, ["Old"]);
const secs = (l) => l.map((x) => x / T);

test("timeline.js: segments in order without gaps; without in/out the whole clip, still 5 s, clip several times", () => {
  const r = check({ name: " Rough cut ", segments: [{ id: "v", in: 1, out: 2.4 }, { id: "f" }, { id: "t", in: 6 }, { id: "v" }] });
  assert.equal(r.name, "Rough cut");
  assert.deepEqual(r.segments.map((a) => [a.id, ...secs([a.in, a.out, a.at])]), [["v", 1, 2.4, 0], ["f", 0, 5, 1.4], ["t", 6, 8, 6.4], ["v", 0, 4, 8.4]]);
  assert.equal(r.duration, 12.4);
  assert.equal(r.tpf, 10160640000); // 25 fps from the first clip on track 1
});

test("timeline.js: seconds land on whole frames (clip frames for in/out, timeline frames for at); audio without frame rate exact", () => {
  const r = check({ name: "N", segments: [{ id: "v", in: 0.01, out: 2.5 }, { id: "t", track: 2, in: 0.01, out: 1.005, at: 1.01 }] });
  const [v, t] = r.segments;
  assert.deepEqual([v.in, v.out], [0, 63 * 10160640000]); // 0.01 s → frame 0; 2.5 s = 62.5 frames → 63
  assert.deepEqual([t.in, t.out, t.at], [Math.round(0.01 * T), Math.round(1.005 * T), 25 * 10160640000]); // audio exact, position on frame 25
});

test("timeline.js: frame rates → integer ticks per frame (NTSC too); unknown rate → null", () => {
  assert.deepEqual([25, 24000 / 1001, 30000 / 1001, 50, 60000 / 1001, 24, 30, 60].map(Timeline.frameTicks),
    [10160640000, 10594584000, 8475667200, 5080320000, 4237833600, 10584000000, 8467200000, 4233600000]);
  assert.equal(Timeline.frameTicks(23.976023976023978), 10594584000); // how Premiere reports 23.976
  for (const fps of [0, null, undefined, NaN, 12.345, -25]) assert.equal(Timeline.frameTicks(fps), null, String(fps));
});

test("timeline.js: frames exact – source frames at the clip's frame rate, position in timeline frames", () => {
  const r = check({ name: "N", segments: [{ id: "k", inFrame: 10, outFrame: 58 }, { id: "k", inFrame: 0, outFrame: 143 }] });
  assert.deepEqual(r.segments.map((a) => [a.in, a.out, a.at]), [[10 * 10594584000, 58 * 10594584000, 0], [0, 1515025512000, 48 * 10594584000]]);
  const g = check({ name: "N", segments: [{ id: "k" }, { id: "v", atFrame: 240, track: 2 }] });
  assert.equal(g.segments[1].at, 240 * 10594584000); // frame 240 of the 23.976 timeline
  assert.throws(() => check({ name: "N", segments: [{ id: "k", outFrame: 144 }] }), /in\/out invalid/); // the clip has 143 frames
});

test("timeline.js: tracks and gaps – without at right after the previous segment on the same track; audio on its own track", () => {
  const r = check({ name: "N", segments: [{ id: "v" }, { id: "t", track: 3, in: 2, out: 6 }, { id: "v", at: 6 }, { id: "v", track: 2, at: 1, out: 2 }, { id: "t", track: 3 }] });
  assert.deepEqual(r.segments.map((a) => [a.track, a.video, a.audio, ...secs([a.at])]), [[1, true, true, 0], [3, false, true, 0], [1, true, true, 6], [2, true, true, 1], [3, false, true, 4]]);
  assert.equal(r.duration, 12);
  // Stage: format clip from 0, the others right of everything (end 12 s, +1 s), each whole clip + 1 s
  assert.deepEqual(secs(r.segments.map((a) => a.stage)), [0, 13, 22, 27, 32]);
  assert.equal(r.formatIndex, 0);
});

test("timeline.js: the stage lies on timeline frames – Premiere snaps when placing (live: 11.000 s → 11.011 s at 23.976)", () => {
  const r = check({ name: "N", segments: [{ id: "k", outFrame: 48 }, { id: "v", track: 2 }, { id: "t", track: 3 }] });
  for (const a of r.segments) assert.equal(a.stage % 10594584000, 0, a.name);
  assert.ok(r.segments[1].stage >= Number(infos.get("k").durationTicks) + T); // right of the whole format clip
  Timeline.stage(r.segments, r.formatIndex, 10160640000); // panel: again with the real frame rate (here 25 fps)
  for (const a of r.segments) assert.equal(a.stage % 10160640000, 0, a.name);
});

test("attack timeline.js: overlap on the same track, no track 1, track out of range, seconds and frames at once", () => {
  const cases = [
    [[{ id: "v" }, { id: "v", at: 3 }], /segment 2: overlaps segment 1 on track V1/],
    [[{ id: "v" }, { id: "t", at: 1 }], /segment 2: overlaps segment 1 on track A1/], // the video's sound is on A1
    [[{ id: "v", track: 2 }], /at least one segment on track 1/],
    [[{ id: "v", track: 0 }], /track 1–20/], [[{ id: "v", track: 21 }], /track 1–20/], [[{ id: "v", track: "1" }], /track/], [[{ id: "v", track: 1.5 }], /track/],
    [[{ id: "v", in: 1, inFrame: 25 }], /seconds or frames/],
    [[{ id: "v", inFrame: 1.5 }], /frames must be an integer/], [[{ id: "v", inFrame: -1 }], /frames must be an integer/],
    [[{ id: "f", outFrame: 10 }], /needs a frame rate/], [[{ id: "t" }, { id: "v", track: 2, atFrame: 5 }], /needs a frame rate/],
    [[{ id: "v", at: -1 }], /seconds ≥ 0/], [[{ id: "v", at: "1" }], /seconds ≥ 0/], [[{ id: "v", at: Infinity }], /seconds ≥ 0/],
    [[{ id: "v", at: 40000 }], /too much material/],
  ];
  for (const [segments, err] of cases) assert.throws(() => check({ name: "N", segments }), err, JSON.stringify(segments));
  // Track 2 may overlap track 1, picture track and sound track count separately
  assert.equal(check({ name: "N", segments: [{ id: "v" }, { id: "v", track: 2, at: 1 }, { id: "f", track: 3, at: 0 }, { id: "t", track: 3, at: 0 }] }).segments.length, 4);
});

test("timeline.js: markers of the new timeline – seconds or timeline frames, comment with lines, color 0–7", () => {
  const r = check({ name: "N", segments: [{ id: "k" }], markers: [{ name: "Take 3", comment: "good\nline 2", atFrame: 24, durationFrames: 48, color: 3 }, { name: "S01/T04", at: 1 }] });
  assert.deepEqual(r.markers, [{ name: "Take 3", comment: "good\nline 2", start: 24 * 10594584000, duration: 48 * 10594584000, color: 3 },
                               { name: "S01/T04", comment: "", start: 24 * 10594584000, duration: 0, color: 0 }]); // 1 s → frame 24 (23.976)
});

test("attack timeline.js: markers – invisible characters, too long, no name, wrong color, too many → nothing created", () => {
  for (const m of [{ name: "Good‮exe" }, { name: "a\nb" }, { name: "x".repeat(101) }, { name: "" }, { name: "  " }, { name: 5 }, {},
    { name: "a", comment: "\u0007" }, { name: "a", comment: "x".repeat(2001) }, { name: "a", comment: 5 }, { name: "a", color: 8 },
    { name: "a", color: -1 }, { name: "a", color: "3" }, { name: "a", at: -1 }, { name: "a", atFrame: 1, at: 1 }, null, "Take"])
    assert.throws(() => check({ name: "N", segments: [{ id: "v" }], markers: [m] }), /marker 1|markers/, JSON.stringify(m));
  assert.throws(() => check({ name: "N", segments: [{ id: "v" }], markers: Array(201).fill({ name: "a" }) }), /at most 200/);
  assert.throws(() => check({ name: "N", segments: [{ id: "v" }], markers: "Take 1" }), /list/);
});

test("timeline.js: timeline format – resolution (e.g. 9:16); frame rate only if Premiere can set it (from 26.2)", () => {
  assert.deepEqual(check({ name: "N", segments: [{ id: "v" }], format: { width: 1080, height: 1920 } }).settings, { width: 1080, height: 1920 });
  assert.throws(() => check({ name: "N", segments: [{ id: "v" }], format: { fps: 23.976 } }), (e) => e.code === "UNSUPPORTED" && /26\.2/.test(e.message));
  const r = Timeline.check({ name: "N", segments: [{ id: "v" }, { id: "v", atFrame: 120 }], format: { fps: 23.976 } }, infos, [], true);
  assert.equal(r.tpf, 10594584000); // timeline frames at the new frame rate
  assert.equal(r.segments[1].at, 120 * 10594584000);
  for (const format of [null, [], "9:16", { width: 1080 }, { width: 1080, height: 0 }, { width: 10000, height: 1080 }, { width: 1080.5, height: 1920 }, { fps: 12.3 }])
    assert.throws(() => Timeline.check({ name: "N", segments: [{ id: "v" }], format }, infos, [], true), /format/, JSON.stringify(format));
});

test("attack timeline.js: name already taken, empty, with / or invisible characters, too long → rejected", () => {
  for (const name of ["Old", " Old ", "", "  ", "a/b", "Good‮exe", "x".repeat(101), 5, null])
    assert.throws(() => check({ name, segments: [{ id: "v" }] }), /[Tt]imeline/, JSON.stringify(name));
});

test("attack timeline.js: segments missing, not an array, more than 500", () => {
  for (const segments of [undefined, [], "v", { id: "v" }, Array(501).fill({ id: "v" })])
    assert.throws(() => check({ name: "N", segments }), /segments/);
  assert.equal(check({ name: "N", segments: Array(500).fill({ id: "v", out: 0.1 }) }).segments.length, 500);
});

test("attack timeline.js: unknown ID, timeline as source, offline, broken times → rejected", () => {
  const cases = [
    [{ id: "doesnotexist" }, /not found/], [{ id: "s" }, /timeline, not a clip/], [{ id: "o" }, /offline/],
    [null, /invalid/], [{}, /not found/], [{ id: ["v"] }, /not found/], [{ id: "__proto__" }, /not found/],
    [{ id: "v", in: 2, out: 2 }, /in\/out/], [{ id: "v", in: 3, out: 1 }, /in\/out/], [{ id: "v", out: 4.5 }, /in\/out/],
    [{ id: "v", in: -1 }, /seconds ≥ 0/], [{ id: "v", in: NaN }, /seconds ≥ 0/], [{ id: "v", out: Infinity }, /seconds ≥ 0/],
    [{ id: "v", in: "1" }, /seconds ≥ 0/], [{ id: "f", out: 6 }, /in\/out/], [{ id: "u" }, /duration of none\.mp4 unknown.*Project panel/],
  ];
  for (const [seg, err] of cases)
    assert.throws(() => check({ name: "N", segments: [{ id: "v" }, { ...(seg || {}), ...(seg ? { at: 10 } : {}) }].map((x, i) => (i === 1 && !seg ? null : x)) }),
      (e) => err.test(e.message) && /segment 2/.test(e.message), JSON.stringify(seg));
});

// ---------- through bridge and simulation ----------
let sim;
const call = (cmd, args) => client(sim.home)(cmd, args);
before(async () => { if (hasMedia) sim = await startSim(); });
after(async () => { if (sim) await sim.close(); });
const t = withMedia;

const clips = async () => Object.fromEntries((await call("clip_info", { recursive: true, limit: 200 })).result.items.map((c) => [c.name, c]));
const state = async () => JSON.stringify([(await call("tree", { depth: 10 })).result, (await call("sequences")).result,
  (await call("sequence_items", { name: "Erkundung Timeline" })).result]);

t("rough cut from clip marker and selection: new timeline, order and lengths right, existing ones unchanged", async () => {
  const c = await clips();
  const good = (await call("markers", { id: c["C0005.MP4"].id })).result[0];
  const old = await call("sequence_items", { name: "Erkundung Timeline" });
  const r = await call("create_rough_cut", { name: "Selection", target: "Rough cuts", segments: [
    { id: c["C0005.MP4"].id, in: good.start, out: good.start + good.duration }, { id: c["ZOOM0001.WAV"].id, in: 2, out: 4 },
    { id: c["IMG_0102.JPG"].id, out: 2 }, { id: c["C0001.MP4"].id }] });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.result, { name: "Selection", segments: 4, duration: 8.16, tracks: 1, markers: 0 });
  const made = (await call("sequence_items", { name: "Selection" })).result;
  const rows = (l) => l.map((i) => [i.name, i.start, i.end, i.in]); // exactly like Premiere (ticks), no rounding residue
  assert.deepEqual(rows(made.video), [["C0005.MP4", 0, 0.16, 1.8], ["IMG_0102.JPG", 2.16, 4.16, 3600], ["C0001.MP4", 4.16, 8.16, 0]]);
  assert.deepEqual(rows(made.audio), [["C0005.MP4", 0, 0.16, 1.8], ["ZOOM0001.WAV", 0.16, 2.16, 2], ["C0001.MP4", 4.16, 8.16, 0]]);
  assert.equal((await call("tree", { path: "Rough cuts" })).result.items, 1);
  assert.deepEqual(await call("sequence_items", { name: "Erkundung Timeline" }), old);
});

t("rough cut with tracks, gap, frames, markers and format: position in ticks and timeline frames, markers readable", async () => {
  const c = await clips();
  const r = await call("create_rough_cut", { name: "Film", format: { width: 1080, height: 1920 }, segments: [
    { id: c["C0001.MP4"].id, inFrame: 25, outFrame: 75 },                 // 25 fps: 1–3 s
    { id: c["ZOOM0001.WAV"].id, track: 3, in: 1, out: 7 },               // music alone on A3
    { id: c["C0003.MP4"].id, atFrame: 100, outFrame: 50 },              // gap 2–4 s on track 1
    { id: c["GX010001.MP4"].id, track: 2, atFrame: 25, outFrame: 50 }], // 50 fps clip: 50 source frames = 1 s
    markers: [{ name: "Take 3", comment: "Review: good", atFrame: 50, durationFrames: 25, color: 3 }] });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.result, { name: "Film", segments: 4, duration: 6, tracks: 3, markers: 1 });
  const s = (await call("sequence_items", { name: "Film" })).result;
  assert.deepEqual([s.timebase, s.fps, s.width, s.height], ["10160640000", 25, 1080, 1920]);
  const pos = (l) => l.map((i) => [i.track, i.name, i.startFrame, i.endFrame, i.inTicks]);
  assert.deepEqual(pos(s.video), [[0, "C0001.MP4", 0, 50, String(25 * 10160640000)], [0, "C0003.MP4", 100, 150, "0"], [1, "GX010001.MP4", 25, 50, "0"]]);
  assert.deepEqual(pos(s.audio).map((x) => x.slice(0, 4)), [[0, "C0001.MP4", 0, 50], [0, "C0003.MP4", 100, 150], [1, "GX010001.MP4", 25, 50], [2, "ZOOM0001.WAV", 0, 150]]);
  assert.deepEqual((await call("markers", { sequence: "Film" })).result, [{ name: "Take 3", comments: "Review: good", type: "Comment", colorIndex: 3, start: 2, duration: 1 }]);
  const fps = await call("create_rough_cut", { name: "Film 2", format: { fps: 23.976 }, segments: [{ id: c["C0001.MP4"].id }] });
  assert.deepEqual([fps.ok, fps.code], [false, "UNSUPPORTED"]); // Premiere 25.6
});

t("clip markers: add only, frames at the clip's frame rate, readable; invalid → not a single one added", async () => {
  const c = await clips();
  const id = c["C0003.MP4"].id, sound = c["ZOOM0002.WAV"].id;
  const before = (await call("markers", { id })).result;
  const r = await call("add_clip_markers", { markers: [{ id, name: "Take 7", comment: "soft focus", atFrame: 25, durationFrames: 50, color: 1 }, { id: sound, name: "Ambience", at: 2 }] });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.result, { markers: 2, clips: 2 });
  assert.deepEqual((await call("markers", { id })).result, [...before, { name: "Take 7", comments: "soft focus", type: "Comment", colorIndex: 1, start: 1, duration: 2 }]);
  const snapshot = JSON.stringify((await call("markers", { path: "", recursive: true, limit: 200 })).result);
  for (const [markers, code] of [
    [[{ id, name: "ok" }, { id, name: "too late", at: 4.5, duration: 1 }], "INVALID_ARGUMENT"], // C0003 is 5 s long
    [[{ id, name: "ok" }, { id: c["IMG_0102.JPG"].id, name: "Photo" }], "INVALID_ARGUMENT"],
    [[{ id, name: "ok" }, { id: "doesnotexist", name: "x" }], "NOT_FOUND"],
    [[{ id, name: "Good‮exe" }], "INVALID_ARGUMENT"], [[{ id, name: "ok", atFrame: 1, at: 1 }], "INVALID_ARGUMENT"],
    [[], "INVALID_ARGUMENT"], [Array(201).fill({ id, name: "x" }), "INVALID_ARGUMENT"],
  ]) {
    const x = await call("add_clip_markers", { markers });
    assert.deepEqual([x.ok, x.code], [false, code], JSON.stringify(markers).slice(0, 80));
  }
  assert.equal(JSON.stringify((await call("markers", { path: "", recursive: true, limit: 200 })).result), snapshot);
});

t("attack through the bridge: invalid segment → nothing created, no target bin either", async () => {
  const c = await clips();
  const before = await state();
  for (const args of [
    { name: "Erkundung Timeline", segments: [{ id: c["C0001.MP4"].id }] },
    { name: "X", target: "New", segments: [{ id: c["C0001.MP4"].id }, { id: c["C0006.MP4"].id }] },
    { name: "X", target: "New", segments: [{ id: c["C0001.MP4"].id, out: 99 }] },
    { name: "X", target: "New", segments: [{ id: (await call("list", { path: "" })).result.find((i) => i.sequence).id }] },
  ]) {
    const r = await call("create_rough_cut", args);
    assert.equal(r.ok, false, JSON.stringify(args));
  }
  assert.equal(await state(), before);
});

t("attack through the bridge: invalid target bin or timeline name → nothing created (in the simulation neither)", async () => {
  const c = await clips();
  const before = await state();
  for (const [cmd, args] of [
    ["create_rough_cut", { name: "Z", target: 5, segments: [{ id: c["C0001.MP4"].id }] }],
    ["create_sequence_from_bin", { name: "Z", bin: "Testmaterial", target: 5 }],
    ["create_sequence_from_bin", { name: "a/b", bin: "Testmaterial" }],
    ["create_sequence_from_bin", { name: " Erkundung Timeline ", bin: "Testmaterial" }],
    ["create_sequence_from_bin", { name: "", bin: "Testmaterial" }],
  ]) assert.equal((await call(cmd, args)).ok, false, `${cmd} ${JSON.stringify(args)}`);
  assert.equal(await state(), before);
});

t("attack: bin names checked on creation like timeline names – all or nothing, no intermediate bin either", async () => {
  const c = await clips();
  const before = await state();
  for (const [cmd, args] of [
    ["create_bin", { path: "Good‮exe" }],
    ["create_bin", { path: "New/" + "x".repeat(101) }],
    ["create_bin", { path: "New/line\ntwo" }],
    ["create_rough_cut", { name: "Z", target: "New/\u0007", segments: [{ id: c["C0001.MP4"].id }] }],
    ["create_sequence_from_bin", { name: "Z", bin: "Testmaterial", target: "New/‏" }],
  ]) {
    const r = await call(cmd, args);
    assert.equal(r.ok, false, `${cmd} ${JSON.stringify(args)}`);
    assert.match(r.error, /Bin: invalid name/, cmd);
  }
  assert.equal(await state(), before); // "New" was not created either
});

test("attack timeline.js: marker twice (name and start) in the request → ALREADY_EXISTS before anything is created", () => {
  assert.throws(() => check({ name: "N", segments: [{ id: "v" }], markers: [{ name: "A", at: 1 }, { name: "A", atFrame: 25 }] }), (e) => e.code === "ALREADY_EXISTS");
  assert.equal(check({ name: "N", segments: [{ id: "v" }], markers: [{ name: "A", at: 1 }, { name: "A", at: 2 }, { name: "B", at: 1 }] }).markers.length, 3);
  assert.throws(() => Timeline.checkClipMarkers([{ id: "v", name: "A" }, { id: "v", name: "A" }], infos), (e) => e.code === "ALREADY_EXISTS");
  assert.equal(Timeline.checkClipMarkers([{ id: "v", name: "A" }, { id: "t", name: "A" }], infos).length, 2); // different clips
  assert.throws(() => Timeline.uniqueMarkers([{ owner: "v", m: { name: "A", start: T } }], () => [{ name: "A", start: T }]), /already exists/);
});
