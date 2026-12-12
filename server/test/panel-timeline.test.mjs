// Rough cut in the panel (plugin/commands.js create_rough_cut) against a mocked Premiere – as explored live:
// createSequenceFromMedia places the clip whole from 0 on V1/A1 (still: 5 s, in from 3600 s),
// Overwrite places further whole clips on their track (only with the raw ProjectItem), setting the in point cuts the
// front and moves the start along, Move moves. Everything in ticks. Checked are the values the panel sends to
// Premiere, and the result.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import Plan from "../../plugin/plan.js";
import Timeline from "../../plugin/timeline.js";
import Errors from "../../plugin/errors.js";
import Lang from "../../plugin/lang.js";

const plugin = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "plugin");
const src = (f) => fs.readFileSync(path.join(plugin, f), "utf8");
const T = Timeline.TICKS;
const time = (t) => ({ ticks: String(t), seconds: t / T });
// The real list helpers of the panel
const lists = vm.runInNewContext(src("project.js") + "\n;({ itemsOf, sequencesOf })", { require: () => ({}), BridgeErrors: Errors });

// Mocked Premiere; quirks = {sourceIn: {id: s}} (source in set), {missing: id} (Overwrite does not place the clip),
// {txError: n} (n-th transaction fails), {setFps: true} (Premiere from 26.2),
// {gap: true} (getSequences with an empty entry),
// {markers: [{owner, name, start, color}]} (existing markers; owner = clip ID or "timeline")
function premiere(clips, quirks = {}) {
  const log = [];
  const items = [];
  const markers = (quirks.markers || []).map((m) => ({ duration: 0, comment: "", type: "Comment", color: 0, ...m }));
  let settings = null;
  const item = (c, kind, track, start, inn, duration) => {
    const it = { kind, track, c, start, in: inn, end: start + duration };
    Object.assign(it, {
      getStartTime: async () => time(it.start), getEndTime: async () => time(it.end),
      getInPoint: async () => time(it.in), getOutPoint: async () => time(it.in + it.end - it.start),
      getName: async () => c.name, getProjectItem: async () => ({ getId: () => c.id, name: c.name }),
      createSetInPointAction: (t) => ({ what: "in", it, t: Number(t.ticks) }),
      createSetOutPointAction: (t) => ({ what: "out", it, t: Number(t.ticks) }),
      createMoveAction: (t) => ({ what: "move", it, t: Number(t.ticks) }),
    });
    return it;
  };
  const place = (c, track, start) => {
    if (quirks.missing === c.id) return;
    const still = c.kind === "still", duration = still ? Timeline.STILL_S * T : c.duration * T;
    const inn = (still ? Timeline.STILL_IN * T : 0) + (quirks.sourceIn?.[c.id] || 0) * T;
    if (c.kind !== "audio") items.push(item(c, "video", track, start, inn, duration));
    if (c.kind !== "still") items.push(item(c, "audio", track, start, inn, duration));
  };
  const trackOf = (kind, track) => ({ getTrackItems: async () => items.filter((i) => i.kind === kind && i.track === track).sort((a, b) => a.start - b.start) });
  const count = (kind) => async () => Math.max(1, ...items.filter((i) => i.kind === kind).map((i) => i.track + 1));
  const seq = {
    getVideoTrackCount: count("video"), getAudioTrackCount: count("audio"),
    getVideoTrack: async (t) => trackOf("video", t), getAudioTrack: async (t) => trackOf("audio", t),
    getSettings: async () => ({ setVideoFrameRect: (r) => (settings = { ...settings, rect: { ...r } }), setVideoFrameRate: (f) => (settings = { ...settings, fps: f.value }) }),
    createSetSettingsAction: () => ({ what: "format" }),
    getTimebase: async () => String(Timeline.frameTicks(settings?.fps || 25)), // frame rate of the format clip (25 fps)
  };
  const p = {
    getSequences: async () => [{ name: "Old" }, ...(quirks.gap ? [null] : [])],
    async createSequenceFromMedia(name, list) {
      assert.equal(list.length, 1, "only the clip of the format segment");
      place(list[0], 0, 0);
      seq.name = name;
      return seq;
    },
  };
  // Markers per owner (clip ID or "timeline"); existing ones first, as Premiere could return them
  const markerList = (owner) => ({
    createAddMarkerAction: (name, type, start, duration, comment) => ({ what: "marker", m: { owner, name, type, start: Number(start.ticks), duration: Number(duration.ticks), comment, color: 0 } }),
    getMarkers: async () => markers.filter((m) => m.owner === owner)
      .map((m) => ({ getName: async () => m.name, getStart: async () => time(m.start), createSetColorByIndexAction: (i) => ({ what: "color", m, i }) })),
  });
  // Transaction: perform the actions like Premiere
  const tx = (_p, name, make) => {
    if (quirks.txError === log.length + 1) throw new Error(`action failed: ${name}`);
    const acts = make();
    log.push({ name, acts });
    for (const a of acts) {
      if (a.what === "in") { a.it.start += a.t - a.it.in; a.it.in = a.t; }
      if (a.what === "out") a.it.end = a.it.start + (a.t - a.it.in);
      if (a.what === "move") { a.it.start += a.t; a.it.end += a.t; }
      if (a.what === "overwrite") { assert.equal(a.raw, true, "Overwrite only with the raw ProjectItem"); place(a.c, a.v, a.t); }
      if (a.what === "marker") markers.push(a.m);
      if (a.what === "color") a.m.color = a.i;
    }
  };
  const raw = new Set(clips);
  const ctx = {
    ppro: { TickTime: { createWithTicks: (t) => ({ ticks: t }) }, ClipProjectItem: { cast: (x) => ({ ...x, cast: true }) }, ProjectItem: { cast: (x) => x },
            SequenceEditor: { getEditor: () => ({ createOverwriteItemAction: (c, t, v, a) => ({ what: "overwrite", c, raw: raw.has(c), t: Number(t.ticks), v, a }) }) },
            Markers: { getMarkers: async (o) => markerList(o.id || "timeline") }, Marker: { MARKER_TYPE_COMMENT: "Comment" },
            RectF: function () {}, FrameRate: { createWithValue: (v) => ({ value: v }) },
            SequenceSettings: { prototype: quirks.setFps ? { setVideoFrameRate() {} } : {} },
            Constants: { TrackItemType: { CLIP: 1 } } },
    BridgePlan: Plan, plans: Plan.store(), planEnv: () => null, BridgeTimeline: Timeline, BridgeErrors: Errors, tx,
    T: Lang.text(quirks.lang), // panel texts (index.js: Premiere's UI language)
    project: async () => p,
    collectClips: async () => clips.map((c) => [c, "Testmaterial"]),
    clipInfo: async (c) => ({ id: c.id, name: c.name, kind: c.kind, duration: c.duration, fps: c.fps, audio: c.kind === "video" ? "48000 Hz" : null, offline: false }),
    getBin: async () => ({}), ...lists,
  };
  for (const c of clips) c.getId = () => c.id;
  const commands = vm.runInNewContext(src("commands.js") + "\n;commands", ctx);
  const s3 = (t) => +(t / T).toFixed(3);
  const layout = () => items.sort((a, b) => a.track - b.track || a.start - b.start || a.kind.localeCompare(b.kind))
    .map((i) => [i.c.name, i.kind, i.track + 1, s3(i.start), s3(i.end), s3(i.in)]);
  return { commands, log, layout, markers, settings: () => settings };
}

const CLIPS = () => [
  { id: "v", name: "a.mp4", kind: "video", duration: 4, fps: 25 },
  { id: "t", name: "sound.wav", kind: "audio", duration: 8 },
  { id: "f", name: "photo.jpg", kind: "still", duration: null },
];
const SEGMENTS = [{ id: "v", in: 1, out: 2.4 }, { id: "t", in: 2, out: 4 }, { id: "f", out: 2 }, { id: "v" }];

test("panel rough cut: place, trim, move without gaps – picture and sound, still from 3600 s, clip twice", async () => {
  const pr = premiere(CLIPS());
  const r = await pr.commands.create_rough_cut({ name: "R", segments: SEGMENTS });
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { name: "R", segments: 4, duration: 9.4, tracks: 1, markers: 0 }); // object from the vm
  assert.deepEqual(pr.log.map((l) => l.name), ["Rough cut R: place", "Rough cut R: trim", "Rough cut R: move"]);
  assert.deepEqual(pr.layout(), [
    ["a.mp4", "audio", 1, 0, 1.4, 1], ["a.mp4", "video", 1, 0, 1.4, 1],
    ["sound.wav", "audio", 1, 1.4, 3.4, 2],
    ["photo.jpg", "video", 1, 3.4, 5.4, 3600],
    ["a.mp4", "audio", 1, 5.4, 9.4, 0], ["a.mp4", "video", 1, 5.4, 9.4, 0],
  ]);
});

test("panel rough cut: tracks, gap, frames, format and markers with color", async () => {
  const pr = premiere(CLIPS());
  const r = await pr.commands.create_rough_cut({ name: "R", format: { width: 1080, height: 1920 }, segments: [
    { id: "v", inFrame: 25, outFrame: 50 }, { id: "t", track: 3, in: 1, out: 5 }, { id: "v", at: 3 }, { id: "f", track: 2, atFrame: 25, out: 1 }],
    markers: [{ name: "Take 3", comment: "good", atFrame: 50, durationFrames: 25, color: 3 }, { name: "Point", at: 0 }] });
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { name: "R", segments: 4, duration: 7, tracks: 3, markers: 2 });
  assert.deepEqual(pr.log.map((l) => l.name), ["Rough cut R: format", "Rough cut R: place", "Rough cut R: trim",
    "Rough cut R: move", "Rough cut R: markers", "Rough cut R: markers: colors"]);
  assert.deepEqual(pr.layout(), [
    ["a.mp4", "audio", 1, 0, 1, 1], ["a.mp4", "video", 1, 0, 1, 1], ["a.mp4", "audio", 1, 3, 7, 0], ["a.mp4", "video", 1, 3, 7, 0],
    ["photo.jpg", "video", 2, 1, 2, 3600], ["sound.wav", "audio", 3, 0, 4, 1],
  ]);
  assert.deepEqual(pr.settings(), { rect: { left: 0, top: 0, right: 1080, bottom: 1920, width: 1080, height: 1920 } });
  assert.deepEqual(pr.markers, [{ owner: "timeline", name: "Take 3", type: "Comment", start: 2 * T, duration: T, comment: "good", color: 3 },
                                { owner: "timeline", name: "Point", type: "Comment", start: 0, duration: 0, comment: "", color: 0 }]);
});

test("panel rough cut: set the frame rate only if Premiere can (from 26.2) – otherwise UNSUPPORTED, nothing created", async () => {
  const old = premiere(CLIPS());
  await assert.rejects(old.commands.create_rough_cut({ name: "R", segments: [{ id: "v" }], format: { fps: 23.976 } }), (e) => e.code === "UNSUPPORTED");
  assert.deepEqual([old.log, old.layout()], [[], []]);
  const recent = premiere(CLIPS(), { setFps: true });
  await recent.commands.create_rough_cut({ name: "R", segments: [{ id: "v" }], format: { fps: 23.976 } });
  assert.equal(recent.settings().fps, 24000 / 1001);
});

test("panel rough cut: source in set or clip missing → abort before cutting, the message names the created timeline", async () => {
  for (const quirks of [{ sourceIn: { t: 3 } }, { sourceIn: { v: 1 } }, { missing: "f" }]) {
    const pr = premiere(CLIPS(), quirks);
    await assert.rejects(pr.commands.create_rough_cut({ name: "R", segments: SEGMENTS }),
      (e) => e.code === "PARTIAL" && /timeline R created, but not fully cut.*Undo/.test(e.message), JSON.stringify(quirks));
    assert.deepEqual(pr.log.map((l) => l.name).filter((n) => !/place/.test(n)), [], "nothing cut");
  }
});

test("panel rough cut: if a step fails after creating, the message says the timeline already exists (PARTIAL)", async () => {
  for (const txError of [1, 2, 3, 4]) {
    const pr = premiere(CLIPS(), { txError });
    await assert.rejects(pr.commands.create_rough_cut({ name: "R", segments: SEGMENTS, markers: [{ name: "M" }] }),
      (e) => e.code === "PARTIAL" && /timeline R created, but not fully cut/.test(e.message), String(txError));
  }
});

test("panel in a German Premiere: undo steps of rough cut and clip markers named in German", async () => {
  const pr = premiere(CLIPS(), { lang: "de" });
  await pr.commands.create_rough_cut({ name: "R", segments: SEGMENTS, markers: [{ name: "M", at: 1, color: 2 }] });
  await pr.commands.add_clip_markers({ markers: [{ id: "v", name: "Take 1", at: 1 }] });
  assert.deepEqual(pr.log.map((l) => l.name), ["Rohschnitt R: einsetzen", "Rohschnitt R: trimmen", "Rohschnitt R: schieben",
    "Rohschnitt R: Marker", "Rohschnitt R: Marker: Farben", "Clip-Marker (1)"]);
});

test("panel clip markers: one step for all clips, colors in a second; invalid → nothing", async () => {
  const pr = premiere(CLIPS());
  const r = await pr.commands.add_clip_markers({ markers: [{ id: "v", name: "Take 1", atFrame: 25, color: 2 }, { id: "t", name: "Ambience", at: 1, duration: 2 }] });
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { markers: 2, clips: 2 });
  assert.deepEqual(pr.log.map((l) => l.name), ["Clip markers (2)", "Clip markers (2): colors"]);
  assert.deepEqual(pr.markers.map((m) => [m.name, m.start / T, m.duration / T, m.color]), [["Take 1", 1, 0, 2], ["Ambience", 1, 2, 0]]);
  const none = premiere(CLIPS());
  await assert.rejects(none.commands.add_clip_markers({ markers: [{ id: "v", name: "ok" }, { id: "f", name: "Photo" }] }), /not a video or audio clip/);
  assert.deepEqual(none.log, []);
});

test("attack panel clip markers: name and start already exist on the clip → ALREADY_EXISTS, nothing added, the old one stays as it is", async () => {
  const old = { owner: "v", name: "Take 1", start: 0, color: 0 };
  const pr = premiere(CLIPS(), { markers: [old] });
  await assert.rejects(pr.commands.add_clip_markers({ markers: [{ id: "v", name: "Take 1", at: 0, color: 3 }] }), (e) => e.code === "ALREADY_EXISTS");
  assert.deepEqual([pr.log, pr.markers.length, pr.markers[0].color], [[], 1, 0]);
  // another clip or another time: works, and the color hits the new one
  await pr.commands.add_clip_markers({ markers: [{ id: "v", name: "Take 1", at: 1, color: 3 }, { id: "t", name: "Take 1", at: 0, color: 4 }] });
  assert.deepEqual(pr.markers.map((m) => [m.owner, m.name, m.start / T, m.color]), [["v", "Take 1", 0, 0], ["v", "Take 1", 1, 3], ["t", "Take 1", 0, 4]]);
});

test("panel clip markers: if the color step fails, the message says the markers are added (PARTIAL)", async () => {
  const pr = premiere(CLIPS(), { txError: 2 });
  await assert.rejects(pr.commands.add_clip_markers({ markers: [{ id: "v", name: "A", color: 2 }] }),
    (e) => e.code === "PARTIAL" && /markers added, colors not/.test(e.message));
  assert.equal(pr.markers.length, 1);
});

test("panel: Project panel closed (Premiere returns no columns) → clear message instead of a JSON error", async () => {
  const columns = vm.runInNewContext(src("clips.js") + "\n;columns", { ppro: { Metadata: { getProjectColumnsMetadata: async () => "" } }, BridgeTimeline: Timeline, BridgeErrors: Errors });
  await assert.rejects(columns({}), /open the Project panel/);
});

test("panel: an invalid bin name is rejected before anything is created (no intermediate bin either)", async () => {
  const created = [];
  const folder = { getItems: async () => [], createBinAction: (n) => (created.push(n), {}) };
  const p = { getRootItem: async () => folder, lockedAccess: (f) => f(), executeTransaction: (f) => (f({ addAction() {} }), true) };
  const getBin = vm.runInNewContext(src("project.js") + "\n;getBin", { require: () => ({ FolderItem: { cast: (x) => x } }), BridgePlan: Plan });
  await assert.rejects(getBin(p, "New/Good‮exe", true), /Bin: invalid name/);
  assert.deepEqual(created, []);
});

// Projects, output, saving in the panel against a mocked Premiere (the bridge determines paths, see clients.test, output.test)
function panelOutput({ converter = false, saved = true, project = { name: "Film", path: "/k/Film.prproj" } } = {}) {
  const log = [];
  const seq = { name: "Cut" };
  const p = { path: "/k/Film.prproj", getSequences: async () => [seq], save: async () => (log.push("save"), saved),
              importFiles: async () => false, createSequenceFromMedia: async () => null };
  const clip = (id, media) => ({ id, name: id, getId: () => id, media });
  const ppro = {
    Project: { open: async (f) => (log.push(["open", f]), project), createProject: async (f) => (log.push(["create", f]), project) },
    EncoderManager: { getManager: () => ({ exportSequence: async (...a) => (log.push(["render", ...a]), true) }) },
    Constants: { ExportType: { IMMEDIATELY: "now" } },
    ClipProjectItem: { cast: (c) => ({ isSequence: async () => c.id === "seq", getMediaFilePath: async () => c.media }) },
    ProjectItem: { cast: (x) => x },
    ...(converter && { ProjectConverter: { exportAsFinalCutProXML: async (...a) => (log.push(["fcpxml", ...a]), true),
                                            exportAsOpenTimelineIO: async (...a) => (log.push(["otio", ...a]), true) } }),
  };
  const ctx = { ppro, BridgePlan: Plan, plans: Plan.store(), planEnv: () => null, BridgeTimeline: Timeline, BridgeErrors: Errors, tx: () => {}, T: Lang.text("en"),
    project: async () => p, getBin: async () => ({}), ...lists,
    collectClips: async () => [[clip("a", "/k/a.mov")], [clip("b", "/k/a.mov")], [clip("seq", null)], [clip("c", "/x/c.wav")]] };
  return { commands: vm.runInNewContext(src("commands.js") + "\n;commands", ctx), log };
}
const dataOnly = (x) => JSON.parse(JSON.stringify(x));

// Columns as Premiere 25.6 returns them: the names are in the language the project was created in, the IDs never change
// (live 2026-12-12: a project created in a German Premiere had no kind and no duration as long as the panel read the names)
const COLUMNS = { de: ["Medienstart", "Mediendauer", "Videoinformationen", "Audioinformationen"], en: ["Media Start", "Media Duration", "Video Info", "Audio Info"] };
for (const [lang, names] of Object.entries(COLUMNS))
  test(`panel: clip properties from a project created in ${lang === "de" ? "a German" : "an English"} Premiere`, async () => {
    const values = ["8413009920000000", "1016064000000", "1280 x 720 (1,0)", lang === "de" ? "48000 Hz - Komprimiert - Mono" : "48000 Hz - Compressed - Mono"];
    const raw = ["MediaStart", "MediaDuration", "VideoInfo", "AudioInfo"].map((id, k) => ({ ColumnID: `Column.Intrinsic.${id}`, ColumnName: names[k], ColumnValue: values[k] }));
    const clip = { isSequence: async () => false, getMediaFilePath: async () => "/k/C0001.MP4", isOffline: async () => false, getFootageInterpretation: async () => ({ getFrameRate: () => 25 }) };
    const info = (columns) => vm.runInNewContext(src("clips.js") + "\n;clipInfo", { BridgeTimeline: Timeline, BridgeErrors: Errors, BridgePlan: Plan,
      ppro: { Metadata: { getProjectColumnsMetadata: async () => JSON.stringify(columns), getXMPMetadata: async () => "" }, ClipProjectItem: { cast: () => clip } } })({ getId: () => "1", name: "C0001.MP4" }, "");
    const { kind, duration, frames, width, height, audio, mediaStart } = await info(raw);
    assert.deepEqual([kind, duration, frames, width, height, audio, mediaStart], ["video", 4, 100, 1280, 720, values[3], 33120]);
    assert.equal((await info(raw.filter((c) => !/Start|Duration|Audio/.test(c.ColumnID)))).kind, "still");
    assert.equal((await info(raw.filter((c) => !/Video/.test(c.ColumnID)))).kind, "audio");
  });

test("panel: an empty entry in a list from Premiere → NOT_READY before anything is created (live 2026-12-12)", async () => {
  const { commands, log, layout } = premiere(CLIPS(), { gap: true });
  await assert.rejects(commands.create_rough_cut({ name: "R", segments: [{ id: CLIPS()[0].id }] }), (e) => e.code === "NOT_READY" && /try again/.test(e.message));
  assert.deepEqual([log.length, dataOnly(layout())], [0, []]);
  await assert.rejects(lists.itemsOf({ getItems: async () => [{ name: "a" }, null] }), (e) => e.code === "NOT_READY");
  assert.equal((await lists.itemsOf({ getItems: async () => [] })).length, 0);
});

test("panel projects: only absolute .prproj (path from the bridge); Premiere returns no project → PREMIERE_ERROR", async () => {
  const { commands, log } = panelOutput();
  assert.deepEqual(dataOnly(await commands.open_project({ path: "/k/Film.prproj" })), { project: { name: "Film", path: "/k/Film.prproj" } });
  await commands.create_project({ path: "/k/New.prproj" });
  assert.deepEqual(log, [["open", "/k/Film.prproj"], ["create", "/k/New.prproj"]]);
  for (const path of ["Film.prproj", "/k/Film.txt", "/k/Film", undefined, 5])
    for (const cmd of ["open_project", "create_project"])
      await assert.rejects(commands[cmd]({ path }), (e) => e.code === "INVALID_ARGUMENT", `${cmd} ${path}`);
  assert.equal(log.length, 2);
  await assert.rejects(panelOutput({ project: null }).commands.open_project({ path: "/k/Film.prproj" }), (e) => e.code === "PREMIERE_ERROR");
});

test("panel output: render immediately with the bridge's preset; XML/OTIO only from 26.2 (otherwise UNSUPPORTED), then the right function", async () => {
  const old = panelOutput();
  await old.commands.export_sequence({ sequence: "Cut", path: "/k/Output/1/Cut.mp4", preset: "/v.epr" });
  assert.deepEqual(old.log, [["render", { name: "Cut" }, "now", "/k/Output/1/Cut.mp4", "/v.epr", true]]);
  await assert.rejects(old.commands.export_xml({ sequence: "Cut", type: "fcpxml", path: "/k/x.xml" }), (e) => e.code === "UNSUPPORTED" && /26\.2/.test(e.message));
  await assert.rejects(old.commands.export_sequence({ sequence: "Missing", path: "/k/x.mp4" }), (e) => e.code === "NOT_FOUND");
  const recent = panelOutput({ converter: true });
  await recent.commands.export_xml({ sequence: "Cut", type: "otio", path: "/k/x.otio" });
  await recent.commands.export_xml({ sequence: "Cut", type: "fcpxml", path: "/k/x.xml" });
  assert.deepEqual(recent.log.map((l) => [l[0], l[2]]), [["otio", "/k/x.otio"], ["fcpxml", "/k/x.xml"]]);
});

test("panel package: save first, then the project path and every media file once (no timelines); saving fails → error", async () => {
  const { commands, log } = panelOutput();
  assert.deepEqual(dataOnly(await commands.package()), { path: "/k/Film.prproj", media: ["/k/a.mov", "/x/c.wav"] });
  assert.deepEqual(log, ["save"]);
  for (const cmd of ["package", "save"])
    await assert.rejects(panelOutput({ saved: false }).commands[cmd](), (e) => e.code === "PREMIERE_ERROR", cmd);
});

test("panel: if Premiere rejects an import or a new timeline, an error with a code follows – no success with an empty result", async () => {
  const { commands } = panelOutput();
  await assert.rejects(commands.import_files({ paths: ["/k/a.mov"] }), (e) => e.code === "PREMIERE_ERROR");
  await assert.rejects(commands.create_sequence_from_bin({ name: "New", bin: "" }), (e) => e.code === "PREMIERE_ERROR");
});
