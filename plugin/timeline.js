// Timelines and rough cut: check new names, find a timeline by name, check segments and markers and compute
// their position in the new timeline – the same logic for panel and simulation. Runs in the UXP panel (via <script>,
// sets globalThis.BridgeTimeline) and in Node (require).
// All or nothing: an invalid segment aborts before anything is created.
// Everything is computed in Premiere ticks (integers) – that way frames land exactly (checked live).
(function () {
  const Plan = typeof BridgePlan !== "undefined" ? BridgePlan : require("./plan.js");
  const { error } = typeof BridgeErrors !== "undefined" ? BridgeErrors : require("./errors.js");
  const MAX = 500;
  const MAX_TRACK = 20;
  const MAX_MARKERS = 200;
  const TICKS = 254016000000; // Premiere time units per second
  const STILL_S = 5; // how long Premiere places a still in a new timeline
  const STILL_IN = 3600; // ... and counts its in/out from 3600 s (Premiere 25.6)
  const round3 = (x) => Math.round(x * 1000) / 1000; // to three decimals
  const secs = (t) => round3(t / TICKS); // ticks -> seconds

  // Ticks per frame of a frame rate: integer for the usual rates (25 -> 10160640000, 23.976 -> 10594584000);
  // null if it is no such rate (then no values in frames)
  function frameTicks(fps) {
    if (!(fps > 0)) return null;
    const r = Math.round(fps);
    for (const [n, d] of [[r * 1000, 1001], [r, 1]]) // NTSC (24000/1001 …) or integer
      if (Math.abs(fps - n / d) < 1e-3 && Number.isInteger((TICKS * d) / n)) return (TICKS * d) / n;
    return null;
  }

  // Time value in ticks: seconds OR frames (integer, at the frame rate tpf); undefined if neither.
  // Seconds land on the nearest whole frame when the frame rate is known – otherwise Premiere snaps by itself
  // (live 2026-11-22), and check and result would drift apart
  function toTicks(seconds, frames, tpf, what) {
    if (seconds !== undefined && frames !== undefined) throw error("INVALID_ARGUMENT", `${what}: seconds or frames, not both`);
    if (frames !== undefined) {
      if (!Number.isInteger(frames) || frames < 0) throw error("INVALID_ARGUMENT", `${what}: frames must be an integer ≥ 0`);
      if (!tpf) throw error("INVALID_ARGUMENT", `${what} in frames needs a frame rate (video clip)`);
      return frames * tpf;
    }
    if (seconds === undefined) return undefined;
    if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) throw error("INVALID_ARGUMENT", `${what}: seconds ≥ 0`);
    return tpf ? Math.round((seconds * TICKS) / tpf) * tpf : Math.round(seconds * TICKS);
  }

  // Name for a NEW timeline: valid (Plan.checkName) and not taken yet
  function newName(name, existing) {
    const nm = Plan.checkName(name, "Timeline");
    if (existing.includes(nm)) throw error("ALREADY_EXISTS", `timeline already exists: ${nm}`);
    return nm;
  }

  // Timeline by name from a list [{name, …}] – Premiere allows equal names, then the hit would be arbitrary
  function byName(list, name) {
    const hits = list.filter((s) => s.name === name);
    if (!hits.length) throw error("NOT_FOUND", `timeline not found: ${name}`);
    if (hits.length > 1) throw error("CONFLICT", `several timelines are named ${name}`);
    return hits[0];
  }

  // Text for a marker: name on one line (at most 100 characters), comment may have lines (at most 2000)
  function markerText(s, what, max, lines) {
    if (typeof s !== "string" || s.length > max || Plan.INVISIBLE.test(lines ? s.replace(/[\n\t]/g, "") : s))
      throw error("INVALID_ARGUMENT", `${what}: text up to ${max} characters${lines ? "" : ", one line"}, nothing invisible`);
    return s;
  }

  // One marker {name, comment?, at?|atFrame?, duration?|durationFrames?, color?} -> {name, comment, start, duration, color}
  // (ticks); tpf = frame rate for frames (timeline or clip); until = latest end time (length of timeline or clip)
  function oneMarker(m, k, tpf, until) {
    const what = `marker ${k + 1}`;
    if (!m || typeof m !== "object") throw error("INVALID_ARGUMENT", `${what}: invalid – expected {name, comment?, at?, duration?}`);
    const name = markerText(m.name, `${what} name`, 100, false);
    if (!name.trim()) throw error("INVALID_ARGUMENT", `${what}: name missing`);
    const color = m.color === undefined ? 0 : m.color;
    if (!Number.isInteger(color) || color < 0 || color > 7) throw error("INVALID_ARGUMENT", `${what}: color 0–7`);
    const start = toTicks(m.at, m.atFrame, tpf, `${what} at`) || 0, duration = toTicks(m.duration, m.durationFrames, tpf, `${what} duration`) || 0;
    if (start + duration > until) throw error("INVALID_ARGUMENT", `${what}: ends after ${secs(until)} s`);
    return { name, comment: m.comment === undefined ? "" : markerText(m.comment, `${what} comment`, 2000, true), start, duration, color };
  }

  // Markers unique per owner (timeline or clip) by name and start – otherwise new and existing ones could not be told
  // apart when coloring (an existing one would get the color). added = [{owner, m}], existing(owner) = [{name, start}]
  function uniqueMarkers(added, existing = () => []) {
    const seen = new Map();
    for (const [k, { owner, m }] of added.entries()) {
      if (!seen.has(owner)) seen.set(owner, new Set(existing(owner).map((x) => `${x.name}\n${x.start}`)));
      const key = `${m.name}\n${m.start}`;
      if (seen.get(owner).has(key)) throw error("ALREADY_EXISTS", `marker ${k + 1}: "${m.name}" at ${secs(m.start)} s already exists – change name or time`);
      seen.get(owner).add(key);
    }
  }

  const asList = (x, what, max) => {
    if (!Array.isArray(x)) throw error("INVALID_ARGUMENT", `${what}: list expected`);
    if (x.length > max) throw error("INVALID_ARGUMENT", `at most ${max} ${what}`);
    return x;
  };

  // Clip markers [{id, name, …}] (time from clip start, frames at the clip's frame rate) -> [{id, name, comment, …}]
  // Add only; only video and audio clips (stills have no time), all or nothing
  function checkClipMarkers(markers, infos) {
    if (!asList(markers, "markers", MAX_MARKERS).length) throw error("INVALID_ARGUMENT", "markers missing: [{id, name, at?, duration?}]");
    const ms = markers.map((m, k) => {
      const c = m && typeof m.id === "string" ? infos.get(m.id) : undefined;
      if (!c) throw error("NOT_FOUND", `marker ${k + 1}: clip not found: ${m && m.id}`);
      if (c.kind !== "video" && c.kind !== "audio") throw error("INVALID_ARGUMENT", `marker ${k + 1}: ${c.name} is not a video or audio clip`);
      return { id: m.id, ...oneMarker(m, k, c.kind === "video" ? frameTicks(c.fps) : null, clipTicks(c)) };
    });
    uniqueMarkers(ms.map((m) => ({ owner: m.id, m })));
    return ms;
  }

  // Duration of a clip in ticks: exact (durationTicks), still 5 s, otherwise from seconds
  const clipTicks = (c) => (c.kind === "still" ? STILL_S * TICKS : c.durationTicks ? Number(c.durationTicks) : c.duration > 0 ? Math.round(c.duration * TICKS) : 0);

  // Format of the new timeline {width?, height?, fps?}: Premiere 25.6 sets the resolution, the frame rate only from 26.2
  // (canSetFps) – otherwise UNSUPPORTED, before anything is created. -> {width, height, tpf} (only what was given)
  function checkFormat(format, canSetFps) {
    if (format === undefined) return {};
    if (!format || typeof format !== "object" || Array.isArray(format)) throw error("INVALID_ARGUMENT", "format: {width?, height?, fps?}");
    const { width, height, fps } = format;
    if ((width === undefined) !== (height === undefined)) throw error("INVALID_ARGUMENT", "format: give width and height together");
    for (const v of [width, height])
      if (v !== undefined && (!Number.isInteger(v) || v < 16 || v > 8192)) throw error("INVALID_ARGUMENT", "format: width/height 16–8192 pixels");
    const out = width === undefined ? {} : { width, height };
    if (fps !== undefined) {
      out.tpf = frameTicks(fps);
      if (!out.tpf) throw error("INVALID_ARGUMENT", `format: unknown frame rate ${fps} (e.g. 23.976, 25, 29.97, 50)`);
      if (!canSetFps) throw error("UNSUPPORTED", "format.fps: Premiere can set the frame rate only from version 26.2 – without fps the timeline takes the frame rate of the first clip on track 1");
    }
    return out;
  }

  // args = {name, segments: [{id, in?|inFrame?, out?|outFrame?, track?, at?|atFrame?}], markers?, format?}
  // infos = Map id -> {name, kind, duration, durationTicks?, fps, audio, offline}; timelines = existing names;
  // canSetFps = Premiere can set the frame rate of a timeline (from 26.2).
  // -> {name, segments: [{id, name, kind, track, video, audio, in, out, at, length, stage}], formatIndex, settings, tpf, markers, duration}
  // Track 1 is required: the first segment there gives the timeline its format (Premiere creates it from that clip).
  // The other whole clips are first placed to the right, outside ("stage"), trimmed and then moved to their target.
  function check({ name, segments, markers = [], format }, infos, timelines, canSetFps = false) {
    const nm = newName(name, timelines);
    const settings = checkFormat(format, canSetFps);
    if (!Array.isArray(segments) || !segments.length) throw error("INVALID_ARGUMENT", "segments missing: [{id, in?, out?}]");
    if (segments.length > MAX) throw error("INVALID_ARGUMENT", `at most ${MAX} segments`);
    const raw = segments.map((s, k) => {
      const fail = (code, text) => error(code, `segment ${k + 1}: ${text}`);
      if (!s || typeof s !== "object") throw fail("INVALID_ARGUMENT", "invalid – expected {id, in?, out?}");
      const c = typeof s.id === "string" ? infos.get(s.id) : undefined;
      if (!c) throw fail("NOT_FOUND", `clip not found: ${s.id}`);
      if (c.kind === "sequence") throw fail("INVALID_ARGUMENT", `${c.name} is a timeline, not a clip`);
      if (c.offline) throw fail("INVALID_ARGUMENT", `${c.name} is offline`);
      const track = s.track === undefined ? 1 : s.track;
      if (!Number.isInteger(track) || track < 1 || track > MAX_TRACK) throw fail("INVALID_ARGUMENT", `track 1–${MAX_TRACK}`);
      return { s, c, track, fail };
    });
    const first = raw.find((r) => r.track === 1);
    if (!first) throw error("INVALID_ARGUMENT", "at least one segment on track 1 – its clip gives the timeline its format");
    const tpf = settings.tpf || (first.c.kind === "video" ? frameTicks(first.c.fps) : null); // frames of the timeline

    const end = {}, taken = {};
    const checked = raw.map(({ s, c, track, fail }, k) => {
      const length = clipTicks(c);
      if (!(length > 0)) throw fail("NOT_READY", `duration of ${c.name} unknown – open the Project panel in Premiere (Window › Project, Shift+1)`);
      let inT, outT, at;
      try {
        const ctpf = c.kind === "video" ? frameTicks(c.fps) : null;
        inT = toTicks(s.in, s.inFrame, ctpf, "in");
        outT = toTicks(s.out, s.outFrame, ctpf, "out");
        at = toTicks(s.at, s.atFrame, tpf, "at");
      } catch (e) { throw fail(e.code, e.message); }
      inT = inT === undefined ? 0 : inT;
      outT = outT === undefined ? length : outT;
      if (inT >= outT || outT > length) throw fail("INVALID_ARGUMENT", `in/out invalid for ${c.name} (0 ≤ in < out ≤ ${secs(length)} s)`);
      at = at === undefined ? end[track] || 0 : at; // without at: right after the previous segment on the same track
      const video = c.kind === "video" || c.kind === "still", audio = c.kind === "audio" || (c.kind === "video" && c.audio != null);
      for (const [type, on] of [["V", video], ["A", audio]]) {
        if (!on) continue;
        const key = `${type}${track}`;
        const hit = (taken[key] || []).find((b) => at < b.to && b.from < at + outT - inT);
        if (hit) throw fail("INVALID_ARGUMENT", `overlaps segment ${hit.k + 1} on track ${key}`);
        (taken[key] = taken[key] || []).push({ from: at, to: at + outT - inT, k });
      }
      end[track] = at + outT - inT;
      return { id: s.id, name: c.name, kind: c.kind, track, video, audio, in: inT, out: outT, at, length };
    });

    const formatIndex = raw.indexOf(first);
    stage(checked, formatIndex, tpf);
    const duration = Math.max(...checked.map((a) => a.at + a.out - a.in));
    const ms = asList(markers, "markers", MAX_MARKERS).map((m, k) => oneMarker(m, k, tpf, duration));
    uniqueMarkers(ms.map((m) => ({ owner: "new", m })));
    return { name: nm, segments: checked, formatIndex, settings, tpf, markers: ms, duration: secs(duration) };
  }

  // Format of a timeline (sequences, sequence_items): ticks per frame -> frame rate; position in ticks -> frame
  // (fractional if it does not lie on a frame – that way it shows)
  const formatInfo = (timebase, width, height) => ({ timebase: timebase ? String(timebase) : null,
    fps: Number(timebase) > 0 ? round3(TICKS / Number(timebase)) : null, width: width || null, height: height || null });
  const frame = (ticks, timebase) => (Number(timebase) > 0 ? round3(Number(ticks) / Number(timebase)) : null);

  // Stage: the format clip lies whole from 0 on track 1, the other whole clips behind it, right of all targets.
  // Premiere snaps to timeline frames when placing (live 2026-11-22) – so round up to frames (tpf);
  // after creating the timeline the panel computes again with its real frame rate.
  function stage(segments, formatIndex, tpf) {
    const up = (t) => (tpf ? Math.ceil(t / tpf) * tpf : t);
    let x = up(Math.max(...segments.map((a) => a.at + a.out - a.in), segments[formatIndex].length) + TICKS);
    for (const [k, a] of segments.entries()) {
      a.stage = k === formatIndex ? 0 : x;
      if (k !== formatIndex) x = up(x + a.length + TICKS);
    }
    // Limit of exact arithmetic (Number): the stage holds the whole clip for each segment
    if (x > Number.MAX_SAFE_INTEGER) throw error("INVALID_ARGUMENT", "too much material: the whole clips of all segments together at most about 9 hours (each segment briefly places its whole clip in the timeline)");
  }

  // Reply of create_rough_cut (the same for panel and simulation)
  const result = (r) => ({ name: r.name, segments: r.segments.length, duration: r.duration,
                           tracks: Math.max(...r.segments.map((a) => a.track)), markers: r.markers.length });

  const api = { stage, result, formatInfo, frame, MAX, MAX_TRACK, MAX_MARKERS, TICKS, STILL_S, STILL_IN, secs, frameTicks, newName, byName, uniqueMarkers, checkClipMarkers, check };
  if (typeof globalThis !== "undefined") globalThis.BridgeTimeline = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
