#!/usr/bin/env node
// Simulated Premiere project behind its OWN bridge (own port and socket, own token in a throwaway folder).
// The real panel does not know this token – a run against the simulation cannot reach real Premiere.
// Initial state from fixture/snapshot.json (taken from real Premiere).
//   node sim.mjs           starts and prints the folder for PPRO_BRIDGE_HOME (socket + token)
// Behaviour mirrors the panel (plugin/commands.js: replies, error messages, quirks like still in points from 3600 s);
// both share the sort plan (plugin/plan.js) and the rough-cut check (plugin/timeline.js).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import Auth from "../../plugin/auth.js";
import Plan from "../../plugin/plan.js";
import Timeline from "../../plugin/timeline.js";
import Errors from "../../plugin/errors.js";
import { startBridge } from "../../server/bridge.mjs";
const MANIFEST = JSON.parse(fs.readFileSync(new URL("../../plugin/manifest.json", import.meta.url), "utf8")); // like the panel: version from the manifest
import { loadToken, ALLOWED } from "../../server/config.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, "..", "fixture");
const uuid = () => crypto.randomUUID();
const T = Timeline.TICKS;

// ---------- Project model ----------
// extra = clips that are not in the project but can be imported (fixture/extra.json)
export function createProject(snap, mediaDir, extra = { clips: [] }) {
  const fix = (v) => JSON.parse(JSON.stringify(v).split("${MEDIA}").join(mediaDir));
  const clips = fix(snap.clips);
  // Older snapshots without exact duration: from seconds (whole seconds in the test material, so exact)
  for (const c of Object.values(clips)) {
    if (c.durationTicks === undefined) c.durationTicks = c.duration > 0 ? String(Math.round(c.duration * T)) : null;
    if (c.frames === undefined) c.frames = c.kind === "video" && Timeline.frameTicks(c.fps) ? Math.round(Number(c.durationTicks) / Timeline.frameTicks(c.fps)) : null;
  }
  const seqs = fix(snap.sequences).map((s) => ({ ...s }));
  const build = (list) => list.map((e) => (e.bin !== undefined
    ? { bin: true, name: e.bin, id: e.id, items: build(e.items) }
    : { bin: false, name: e.name, id: e.id, sequence: e.sequence, props: clips[e.id] || {} }));
  const root = { bin: true, name: "", id: uuid(), items: build(snap.root) };
  const name = snap.project;
  const importable = [...Object.values(clips), ...fix(extra.clips).map(({ name: _, ...props }) => props)];
  return { name, path: `(Simulation)/${name}`, root, seqs, last: seqs.at(-1) || null, plans: Plan.store(), now: () => Date.now(),
           byMedia: new Map(importable.filter((c) => c.media).map((c) => [c.media, c])) };
}

const childBin = (folder, name) => folder.items.find((i) => i.bin && i.name === name);

const sequenceByName = (P, name) => Timeline.byName(P.seqs, name);
const newBin = (name, items = []) => ({ bin: true, name, id: uuid(), items });

// Like getBin in the panel (plugin/project.js): check names first, then create missing bins
function getBin(P, p, create) {
  if (create) for (const seg of Plan.splitPath(p)) Plan.checkName(seg, "Bin");
  let cur = P.root;
  for (const seg of Plan.splitPath(p)) {
    let next = childBin(cur, seg);
    if (!next) {
      if (!create) throw Errors.error("NOT_FOUND", `bin not found: ${seg} (in ${Plan.norm(p)})`);
      next = newBin(seg);
      cur.items.push(next);
    }
    cur = next;
  }
  return cur;
}

function collect(folder, bp, recursive, out = []) {
  for (const i of folder.items) {
    if (i.bin) { if (recursive) collect(i, bp ? `${bp}/${i.name}` : i.name, true, out); }
    else out.push([i, bp]);
  }
  return out;
}

function tree(folder, depth) {
  const bins = folder.items.filter((i) => i.bin);
  const out = { items: folder.items.length - bins.length, bins: {} };
  for (const b of bins) out.bins[b.name] = depth > 0 ? tree(b, depth - 1) : "…";
  return out;
}

function describe(i, media) {
  const d = { name: i.name, id: i.id, type: i.bin ? 2 : 1, bin: i.bin };
  if (!i.bin && media) {
    d.sequence = !!i.sequence;
    if (!i.sequence) { d.media = i.props.media; d.offline = i.props.offline; }
  }
  return d;
}

function clipInfo(i, bin) {
  if (i.sequence) return { id: i.id, name: i.name, bin, kind: "sequence" };
  const { markers, ...props } = i.props;
  return { id: i.id, name: i.name, bin, ...props };
}

// Like planInfo in the panel: per clip only the field by needs (Plan.FIELD) – otherwise a gap would go unnoticed
function planInfo(i, bin, by) {
  const c = clipInfo(i, bin), f = Plan.FIELD[by];
  if (c.kind === "sequence") return { id: c.id, name: c.name, bin, kind: "sequence" };
  return { id: c.id, name: c.name, bin, ...(f && { [f]: c[f] }) };
}

// Project access for plugin/plan.js – counterpart of planEnv in plugin/plan-panel.js
function planEnv(P) {
  return {
    projectPath: () => P.path,
    clips: (p, recursive, by) => collect(getBin(P, p, false), Plan.norm(p), recursive).map(([i, bp]) => planInfo(i, bp, by)),
    bin: (p) => { try { return getBin(P, p, false); } catch { return null; } },
    hasBin: (folder, name) => !!childBin(folder, name),
    item: (folder, id) => folder.items.find((i) => i.id === id) || null,
    write(parent, name, groups, moves) {
      const top = newBin(name, groups.map((g) => newBin(g)));
      parent.items.push(top);
      for (const m of moves) {
        m.src.items.splice(m.src.items.indexOf(m.item), 1);
        childBin(top, m.group).items.push(m.item);
      }
    },
  };
}

// A clip (segment inT..outT, ticks) on track (0 = V1/A1) from start (ticks) – as Premiere places it:
// picture on V, sound on A; stills count in/out from 3600 s
function place(seq, c, { track = 0, start, inT, outT }) {
  const k = c.props.kind, inn = k === "still" ? Timeline.STILL_IN * T : 0;
  const e = { track, name: c.name, start: start / T, end: (start + outT - inT) / T, in: (inn + inT) / T,
              inTicks: String(inn + inT), out: (inn + outT) / T, media: c.props.media, piName: c.name, piId: c.id };
  if (k === "video" || k === "still") seq.video.push(e);
  if (k === "audio" || (k === "video" && c.props.audio != null)) seq.audio.push({ ...e });
}

// Target bin first (may fail), then the timeline – like in the panel. Format as Premiere does with
// createSequenceFromMedia (live 2026-11-22): video -> frame rate and size of the clip; still -> its size, frame rate of
// the timeline created last; audio -> everything from the timeline created last
function newTimeline(P, name, target, clip) {
  const tgt = getBin(P, target, true);
  const k = clip && clip.props.kind, prev = P.last || {};
  const seq = { name, guid: uuid(), video: [], audio: [], markers: [],
                timebase: k === "video" ? (Timeline.frameTicks(clip.props.fps) ? String(Timeline.frameTicks(clip.props.fps)) : null) : prev.timebase || null,
                width: k === "video" || k === "still" ? clip.props.width : prev.width || null,
                height: k === "video" || k === "still" ? clip.props.height : prev.height || null };
  P.seqs.push(seq);
  P.last = seq;
  tgt.items.push({ bin: false, name, id: uuid(), sequence: true, props: {} });
  return seq;
}

// Position of a track item in ticks and timeline frames (like sequence_items in the panel)
function position(seq, e) {
  const t = (s) => Math.round(s * T);
  return { ...e, startTicks: String(t(e.start)), endTicks: String(t(e.end)), outTicks: String(t(e.out)),
           startFrame: Timeline.frame(t(e.start), seq.timebase), endFrame: Timeline.frame(t(e.end), seq.timebase) };
}

const format = (s) => Timeline.formatInfo(s.timebase, s.width, s.height);

// Switch the active project (open_project, create_project); open projects keep their state
function switchTo(P, p) {
  P.open ||= new Map();
  P.open.set(P.path, { name: P.name, path: P.path, root: P.root, seqs: P.seqs, last: P.last });
  Object.assign(P, P.open.get(p) || { name: path.basename(p), path: p, root: { bin: true, name: "", id: uuid(), items: [] }, seqs: [], last: null });
  return { project: { name: P.name, path: P.path } };
}

// All clips of the project by ID and their properties (like clipInfos in the panel)
function clipInfos(P) {
  const items = new Map(collect(P.root, "", true).map(([i]) => [i.id, i]));
  const infos = new Map([...items].map(([id, i]) => [id, i.sequence ? { name: i.name, kind: "sequence" } : { name: i.name, ...i.props }]));
  return { items, infos };
}

// An added marker as premiere_markers reads it
const simMarker = (m) => ({ name: m.name, comments: m.comment, type: "Comment", colorIndex: m.color, start: m.start / T, duration: m.duration / T });

export function commands(P) {
  return {
    ...Plan.commands(P.plans, () => planEnv(P), () => P.now()),
    status: () => ({ project: { name: P.name, path: P.path } }),
    tree: ({ path: p = "", depth = 2 }) => tree(getBin(P, p, false), depth),
    list: ({ path: p = "", media = true }) => getBin(P, p, false).items.map((i) => describe(i, media)),
    create_bin: ({ path: p }) => { getBin(P, p, true); return { created: Plan.norm(p) }; },

    import_files: ({ paths, bin = "" }) => {
      if (!Array.isArray(paths) || !paths.length) throw Errors.error("INVALID_ARGUMENT", "paths missing");
      const target = getBin(P, bin, true);
      for (const f of paths) {
        const props = P.byMedia.get(f);
        if (!props) throw Errors.error("NOT_FOUND", `file not in the test material (simulation): ${f}`);
        target.items.push({ bin: false, name: path.basename(f), id: uuid(), sequence: false, props: structuredClone(props) });
      }
      return { ok: true, count: paths.length, bin: Plan.norm(bin) };
    },

    sequences: () => P.seqs.map((s) => ({ name: s.name, guid: s.guid, ...format(s) })).sort((a, b) => a.name.localeCompare(b.name, "en")),

    create_sequence_from_bin: ({ name: wanted, bin, target = "" }) => {
      const name = Timeline.newName(wanted, P.seqs.map((s) => s.name));
      const src = getBin(P, bin, false);
      const clips = src.items.filter((i) => !i.bin && !i.sequence);
      if (!clips.length) throw Errors.error("INVALID_ARGUMENT", "no clips in the bin");
      const seq = newTimeline(P, name, target, clips[0]);
      let t = 0;
      for (const c of clips) {
        const dur = c.props.kind === "still" ? Timeline.STILL_S * T : Number(c.props.durationTicks);
        place(seq, c, { start: t, inT: 0, outT: dur });
        t += dur;
      }
      return { name, clips: clips.length };
    },

    // Like Premiere 25.6: setting the frame rate does not work (UNSUPPORTED), the resolution does
    create_rough_cut: ({ name, segments, markers, format: fmt, target = "" }) => {
      const { items, infos } = clipInfos(P);
      const r = Timeline.check({ name, segments, markers, format: fmt }, infos, P.seqs.map((s) => s.name));
      const seq = newTimeline(P, r.name, target, items.get(r.segments[r.formatIndex].id));
      for (const a of r.segments) place(seq, items.get(a.id), { track: a.track - 1, start: a.at, inT: a.in, outT: a.out });
      if (r.settings.width) Object.assign(seq, { width: r.settings.width, height: r.settings.height });
      for (const m of r.markers) seq.markers.push(simMarker(m));
      return Timeline.result(r);
    },

    add_clip_markers: ({ markers }) => {
      const { items, infos } = clipInfos(P);
      const ms = Timeline.checkClipMarkers(markers, infos);
      Timeline.uniqueMarkers(ms.map((m) => ({ owner: m.id, m })), (id) => (items.get(id).props.markers || []).map((x) => ({ name: x.name, start: Math.round(x.start * T) })));
      for (const m of ms) (items.get(m.id).props.markers ||= []).push(simMarker(m));
      return { markers: ms.length, clips: new Set(ms.map((m) => m.id)).size };
    },

    // Projects: like Premiere the previous one stays open, the opened/created one becomes active. The simulation
    // does not read .prproj files – a project it does not have open yet starts empty.
    open_project: ({ path: p }) => switchTo(P, p),
    create_project: ({ path: p }) => switchTo(P, p),

    // Output: the simulation does not render; XML only from Premiere 26.2 – like 25.6
    export_sequence: ({ sequence }) => (sequenceByName(P, sequence), { sequence }),
    export_xml: () => { throw Errors.error("UNSUPPORTED", "Premiere can export XML and OTIO only from version 26.2"); },
    package: () => ({ path: P.path, media: [...new Set(collect(P.root, "", true).map(([i]) => i.props && i.props.media).filter(Boolean))] }),

    save: () => ({ saved: true, path: P.path }),

    clip_info: ({ path: p = "", recursive = false, ids, offset = 0, limit = 50 }) => {
      let all = collect(getBin(P, p, false), Plan.norm(p), recursive);
      if (Array.isArray(ids)) { const want = new Set(ids); all = all.filter(([i]) => want.has(i.id)); }
      const page = Plan.page(all, offset, limit);
      return { total: all.length, offset, items: page.map(([i, bp]) => clipInfo(i, bp)) };
    },

    markers: ({ sequence, id, path: p, recursive = false, offset = 0, limit = 50 }) => {
      if (p !== undefined) {
        const hits = collect(getBin(P, p, false), Plan.norm(p), recursive)
          .filter(([i]) => !i.sequence && (i.props.markers || []).length)
          .map(([i, bp]) => ({ id: i.id, name: i.name, bin: bp, markers: structuredClone(i.props.markers) }));
        return { total: hits.length, offset, items: Plan.page(hits, offset, limit) };
      }
      if (sequence) return structuredClone(sequenceByName(P, sequence).markers);
      if (!id) throw Errors.error("INVALID_ARGUMENT", "give sequence, id or path");
      const hit = collect(P.root, "", true).find(([i]) => i.id === id);
      if (!hit) throw Errors.error("NOT_FOUND", `item not found: ${id}`);
      return structuredClone(hit[0].props.markers || []);
    },

    sequence_items: ({ name }) => {
      const s = sequenceByName(P, name);
      // like Premiere: track by track, on each track by time
      const sorted = (l) => [...l].sort((a, b) => a.track - b.track || a.start - b.start).map((e) => position(s, e));
      return { ...format(s), video: sorted(s.video), audio: sorted(s.audio) };
    },
  };
}

// ---------- Start: own bridge + simulated panel ----------
export async function startSim({ snapshot = path.join(FIXTURE, "snapshot.json"), mediaDir = path.join(FIXTURE, "media"), port = 0, quiet = true } = {}) {
  const media = fs.realpathSync.native(mediaDir);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-sim-"));
  fs.chmodSync(home, 0o700);
  const bridge = await startBridge({ home, port, quiet, importRoots: [media] });
  const token = loadToken(home);
  const extra = path.join(FIXTURE, "extra.json");
  const P = createProject(JSON.parse(fs.readFileSync(snapshot, "utf8")), media, fs.existsSync(extra) ? JSON.parse(fs.readFileSync(extra, "utf8")) : undefined);
  const cmds = commands(P);

  const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
  const hs = Auth.clientHandshake(token, { hello: "simulation", commands: Object.keys(cmds), version: MANIFEST.version }, bridge.port);
  await new Promise((resolve, reject) => {
    ws.addEventListener("error", () => reject(new Error("Simulation: no connection to the bridge")));
    ws.addEventListener("message", async (ev) => {
      const m = JSON.parse(ev.data);
      if (!hs.authed) {
        const r = hs.handle(m);
        if (r.reply) ws.send(JSON.stringify(r.reply));
        else if (r.authed) resolve();
        else reject(new Error(r.error));
        return;
      }
      let reply;
      try {
        const fn = cmds[m.cmd];
        if (!fn) throw Errors.error("DENIED", `unknown command: ${m.cmd}`);
        reply = { id: m.id, ok: true, result: await fn(m.args || {}) };
      } catch (e) {
        reply = { id: m.id, ok: false, ...Errors.toReply(e) };
      }
      ws.send(JSON.stringify(reply));
    });
  });

  return {
    port: bridge.port, home, logFile: path.join(home, "bridge.log"), project: P,
    // Buttons in the panel – only here, not reachable through the bridge (like in the real panel)
    panel: {
      apply: (id) => Plan.apply(P.plans, id, P.now(), planEnv(P)),
      discard: (id) => P.plans.discard(id, P.now()),
    },
    close: async () => { ws.close(); await bridge.close(); fs.rmSync(home, { recursive: true, force: true }); },
  };
}

// Self-test at start: the simulation knows exactly the allowlisted commands
const missing = ALLOWED.filter((c) => !Object.keys(commands(createProject({ project: "x", root: [], clips: {}, sequences: [] }, "/"))).includes(c));
if (missing.length) throw new Error(`Simulation does not know these commands: ${missing.join(", ")}`);

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const s = await startSim();
  console.log(`Simulation running. For MCP/ppro.mjs:\n  PPRO_BRIDGE_HOME=${s.home}\nCtrl+C stops it and deletes the folder.`);
  process.on("SIGINT", async () => { await s.close(); process.exit(0); });
}
