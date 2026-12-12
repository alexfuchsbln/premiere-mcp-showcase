// The panel's commands – exactly the allowlist (allowed.js, checked by a test).
// None deletes, none changes existing timelines, none applies a sort plan.

const sequenceByName = async (p, name) => BridgeTimeline.byName(await sequencesOf(p), name);

// All clips of a timeline per track: track item x, its project clip pi, start st and in point ip (TickTime)
async function trackItems(seq) {
  const TT = (ppro.Constants && ppro.Constants.TrackItemType) || {};
  const CLIP = TT.CLIP !== undefined ? TT.CLIP : 1;
  const out = [];
  for (const [kind, cnt, get] of [["video", await seq.getVideoTrackCount(), (i) => seq.getVideoTrack(i)],
                                  ["audio", await seq.getAudioTrackCount(), (i) => seq.getAudioTrack(i)]])
    for (let track = 0; track < cnt; track++)
      for (const x of await (await get(track)).getTrackItems(CLIP, false))
        out.push({ kind, track, x, pi: await x.getProjectItem(), st: await x.getStartTime(), ip: await x.getInPoint() });
  return out;
}

const TICK = (t) => ppro.TickTime.createWithTicks(String(t));

// All clips of the project by ID (items: id -> [item, bin]) and the properties of the clips that list names
// ({id} per entry; unknown IDs are only reported by the check in timeline.js)
async function clipInfos(p, list) {
  const items = new Map((await collectClips(p, "", true)).map(([i, bp]) => [i.getId(), [i, bp]]));
  const infos = new Map();
  for (const x of Array.isArray(list) ? list : []) {
    const hit = x && typeof x.id === "string" && items.get(x.id);
    if (hit && !infos.has(x.id)) infos.set(x.id, await clipInfo(hit[0], hit[1]));
  }
  return { items, infos };
}

// Reply of open_project/create_project: the new active project
function activeProject(p, what, file) {
  if (!p) throw BridgeErrors.error("PREMIERE_ERROR", `project could not be ${what}: ${file}`);
  return { project: { name: p.name, path: p.path } };
}

// Project file as the bridge determined it: absolute, .prproj
function projectFile(p) {
  if (typeof p !== "string" || !p.startsWith("/") || !p.endsWith(".prproj")) throw BridgeErrors.error("INVALID_ARGUMENT", `not a project file: ${p}`);
  return p;
}

// Format of a timeline: ticks per frame, frame rate, size (null for a missing value)
async function format(seq) {
  let tb = null, size = null;
  try { tb = await seq.getTimebase(); } catch (e) {}
  try { size = await seq.getFrameSize(); } catch (e) {}
  return BridgeTimeline.formatInfo(tb, size && size.width, size && size.height);
}

// Set the format of the new timeline: resolution (25.6) and frame rate (from 26.2, rejected before in timeline.js)
function setFormat(p, seq, settings, wanted, undoName) {
  if (wanted.width) {
    const rect = new ppro.RectF();
    Object.assign(rect, { left: 0, top: 0, right: wanted.width, bottom: wanted.height, width: wanted.width, height: wanted.height });
    settings.setVideoFrameRect(rect);
  }
  if (wanted.tpf) settings.setVideoFrameRate(ppro.FrameRate.createWithValue(BridgeTimeline.TICKS / wanted.tpf));
  tx(p, undoName, () => [seq.createSetSettingsAction(settings)]);
}

// Markers of an owner with name and start (ticks)
async function markerList(list) {
  const out = [];
  for (const mk of await list.getMarkers()) out.push({ mk, name: await mk.getName(), start: Number((await mk.getStart()).ticks) });
  return out;
}

// Add markers, never change: entries = [{owner (timeline or clip), m: {name, comment, start, duration, color}}]
// (ticks), all in one undo step. Name + start are unique per owner, also against existing markers (timeline.js) –
// so the color (second step; Premiere does not return the new marker, so it is found again by name and start)
// never hits an existing marker.
async function addMarkers(p, entries, undoName) {
  const lists = new Map(), before = new Map();
  for (const { owner } of entries) {
    if (lists.has(owner)) continue;
    lists.set(owner, await ppro.Markers.getMarkers(owner));
    before.set(owner, await markerList(lists.get(owner)));
  }
  BridgeTimeline.uniqueMarkers(entries, (o) => before.get(o));
  const type = (ppro.Marker && ppro.Marker.MARKER_TYPE_COMMENT) || "Comment";
  tx(p, undoName, () => entries.map(({ owner, m }) => lists.get(owner).createAddMarkerAction(m.name, type, TICK(m.start), TICK(m.duration), m.comment)));
  const colored = entries.filter(({ m }) => m.color);
  if (!colored.length) return;
  // From here on the markers exist – every error says so (otherwise a second attempt would add them twice)
  try {
    const now = new Map();
    for (const owner of new Set(colored.map((e) => e.owner))) now.set(owner, await markerList(lists.get(owner)));
    tx(p, T.undoColors(undoName), () => colored.map(({ owner, m }) => {
      const hit = now.get(owner).find((x) => x.name === m.name && x.start === m.start);
      if (!hit) throw BridgeErrors.error("PREMIERE_ERROR", `marker ${m.name} not found again`);
      return hit.mk.createSetColorByIndexAction(m.color);
    }));
  } catch (e) {
    throw BridgeErrors.error("PARTIAL", `markers added, colors not (${(e && e.message) || e}) – remove them with Undo`);
  }
}

const commands = {
  ...BridgePlan.commands(plans, async () => planEnv(await project())),

  async status() {
    const p = await ppro.Project.getActiveProject();
    return { project: p ? { name: p.name, path: p.path } : null };
  },

  async tree({ path = "", depth = 2 }) {
    return tree(await getBin(await project(), path, false), depth);
  },

  async list({ path = "", media = true }) {
    const out = [];
    for (const i of await itemsOf(await getBin(await project(), path, false))) out.push(await describe(i, media));
    return out;
  },

  async create_bin({ path }) {
    await getBin(await project(), path, true);
    return { created: BridgePlan.norm(path) };
  },

  // The bridge has checked the paths (only from the import roots)
  async import_files({ paths, bin = "" }) {
    if (!Array.isArray(paths) || !paths.length) throw BridgeErrors.error("INVALID_ARGUMENT", "paths missing");
    const p = await project();
    const target = await getBin(p, bin, true);
    const ok = await p.importFiles(paths, true, ppro.ProjectItem.cast(target), false);
    if (ok === false) throw BridgeErrors.error("PREMIERE_ERROR", "Premiere rejected the import");
    return { ok, count: paths.length, bin: BridgePlan.norm(bin) };
  },

  // Premiere does not return a stable order (observed 2026-11-19) – so sorted by name
  async sequences() {
    const out = [];
    for (const s of await sequencesOf(await project())) out.push({ name: s.name, guid: String(s.guid), ...(await format(s)) });
    return out.sort((a, b) => a.name.localeCompare(b.name, "en"));
  },

  // Always a new timeline with a new name; order as in the bin
  async create_sequence_from_bin({ name: wanted, bin, target = "" }) {
    const p = await project();
    const name = BridgeTimeline.newName(wanted, (await sequencesOf(p)).map((s) => s.name));
    const clips = [];
    for (const [i] of await collectClips(p, bin, false)) {
      const c = ppro.ClipProjectItem.cast(i);
      if (!(await c.isSequence())) clips.push(c);
    }
    if (!clips.length) throw BridgeErrors.error("INVALID_ARGUMENT", "no clips in the bin");
    const tgt = await getBin(p, target, true);
    const seq = await p.createSequenceFromMedia(name, clips, ppro.ProjectItem.cast(tgt));
    if (!seq) throw BridgeErrors.error("PREMIERE_ERROR", `could not create timeline: ${name}`);
    return { name: seq.name, clips: clips.length };
  },

  // Rough cut: NEW timeline from segments on tracks, checked in plugin/timeline.js (all or nothing).
  // Approach (explored live): timeline from the clip of the first segment on track 1 (gives the format),
  // then one undo step each: format, place the other whole clips to the right of it ("stage"; Overwrite only works
  // with the raw ProjectItem), trim all, move all to their target, markers. The clips in the project stay untouched.
  async create_rough_cut({ name, segments, markers, format, target = "" }) {
    const p = await project();
    const { items, infos } = await clipInfos(p, segments);
    const SS = ppro.SequenceSettings && ppro.SequenceSettings.prototype;
    const r = BridgeTimeline.check({ name, segments, markers, format }, infos, (await sequencesOf(p)).map((s) => s.name),
                                   !!(SS && SS.setVideoFrameRate));
    const first = r.segments[r.formatIndex];
    const seq = await p.createSequenceFromMedia(r.name, [ppro.ClipProjectItem.cast(items.get(first.id)[0])], ppro.ProjectItem.cast(await getBin(p, target, true)));
    if (!seq) throw BridgeErrors.error("PREMIERE_ERROR", `could not create timeline: ${r.name}`);
    // From here on the timeline exists – every error says so (otherwise Claude believes nothing was created)
    try {
      if (r.settings.width || r.settings.tpf) setFormat(p, seq, await seq.getSettings(), r.settings, T.undoRoughCut(r.name, "format"));
      BridgeTimeline.stage(r.segments, r.formatIndex, Number(await seq.getTimebase())); // on real timeline frames
      const others = r.segments.filter((a) => a !== first);
      if (others.length) {
        const ed = ppro.SequenceEditor.getEditor(seq);
        tx(p, T.undoRoughCut(r.name, "place"), () => others.map((a) => ed.createOverwriteItemAction(items.get(a.id)[0], TICK(a.stage), a.track - 1, a.track - 1)));
      }
      // Each segment: on its track, at its place on the stage, the expected clip from the very start
      // (a source in/out set on the clip would silently shift all times); no other clips
      const placed = await trackItems(seq);
      const groups = r.segments.map((a) => ({ a, items: placed.filter((i) => i.track === a.track - 1 && Number(i.st.ticks) === a.stage) }));
      for (const { a, items: its } of groups) {
        const ip0 = a.kind === "still" ? BridgeTimeline.STILL_IN * BridgeTimeline.TICKS : 0;
        if (its.length !== Number(a.video) + Number(a.audio) || its.some((i) => i.pi.getId() !== a.id || Number(i.ip.ticks) !== ip0))
          throw BridgeErrors.error("PREMIERE_ERROR", `${a.name} is not in the timeline as expected – source in/out set on the clip?`);
      }
      if (groups.reduce((n, g) => n + g.items.length, 0) !== placed.length) throw BridgeErrors.error("PREMIERE_ERROR", "unexpected clips in the timeline");
      tx(p, T.undoRoughCut(r.name, "trim"), () => groups.flatMap(({ a, items: its }) => its.flatMap((i) => [
        i.x.createSetInPointAction(TICK(Number(i.ip.ticks) + a.in)), i.x.createSetOutPointAction(TICK(Number(i.ip.ticks) + a.out))])));
      tx(p, T.undoRoughCut(r.name, "move"), () => groups.flatMap(({ a, items: its }) => its.map((i) => i.x.createMoveAction(TICK(a.at - (a.stage + a.in))))));
      if (r.markers.length) await addMarkers(p, r.markers.map((m) => ({ owner: seq, m })), T.undoRoughCut(r.name, "markers"));
    } catch (e) {
      throw BridgeErrors.error("PARTIAL", `timeline ${r.name} created, but not fully cut (${(e && e.message) || e}) – remove it with Undo`);
    }
    return BridgeTimeline.result(r);
  },

  // Add clip markers: add only, all or nothing, one undo step (colors: a second one).
  // A clip marker appears in every timeline that uses the clip – accepted deliberately.
  async add_clip_markers({ markers }) {
    const p = await project();
    const { items, infos } = await clipInfos(p, markers);
    const ms = BridgeTimeline.checkClipMarkers(markers, infos);
    const owner = new Map([...new Set(ms.map((m) => m.id))].map((id) => [id, ppro.ClipProjectItem.cast(items.get(id)[0])]));
    await addMarkers(p, ms.map((m) => ({ owner: owner.get(m.id), m })), T.undoClipMarkers(ms.length));
    return { markers: ms.length, clips: owner.size };
  },

  // Projects per client: the bridge determines the path (only in the client folder, name checked, never
  // overwrite); here only the extension is checked. Opening and creating make the project the active one
  // (live 2026-11-22); the previously active one stays open.
  async open_project({ path }) {
    return activeProject(await ppro.Project.open(projectFile(path)), "opened", path);
  },

  async create_project({ path }) {
    return activeProject(await ppro.Project.createProject(projectFile(path)), "created", path);
  },

  // Output: the bridge determines folder and file name (client projects only, new folder under Output/).
  // Rendering in Premiere itself (IMMEDIATELY), with the export preset the bridge passes along.
  async export_sequence({ sequence, path, preset }) {
    const seq = await sequenceByName(await project(), sequence);
    const ok = await ppro.EncoderManager.getManager().exportSequence(seq, ppro.Constants.ExportType.IMMEDIATELY, path, preset, true);
    if (!ok) throw BridgeErrors.error("PREMIERE_ERROR", `rendering failed: ${sequence}`);
    return { sequence };
  },

  // FCP XML or OpenTimelineIO of the timeline – only from Premiere 26.2 (ProjectConverter), UNSUPPORTED before
  async export_xml({ sequence, type, path }) {
    if (!ppro.ProjectConverter) throw BridgeErrors.error("UNSUPPORTED", "Premiere can export XML and OTIO only from version 26.2");
    const seq = await sequenceByName(await project(), sequence);
    const f = type === "otio" ? "exportAsOpenTimelineIO" : "exportAsFinalCutProXML";
    if (!(await ppro.ProjectConverter[f](seq, path, true))) throw BridgeErrors.error("PREMIERE_ERROR", `export failed: ${sequence}`);
    return { sequence, type };
  },

  // Package: save, then name the project path and all media files – the bridge copies (only allowed media)
  async package() {
    const p = await project();
    if (!(await p.save())) throw BridgeErrors.error("PREMIERE_ERROR", "could not save the project");
    const media = [];
    for (const [i] of await collectClips(p, "", true)) {
      const c = ppro.ClipProjectItem.cast(i);
      try { if (!(await c.isSequence())) media.push(await c.getMediaFilePath()); } catch (e) { /* not a clip with a file */ }
    }
    return { path: p.path, media: [...new Set(media.filter(Boolean))] };
  },

  async save() {
    const p = await project();
    if (!(await p.save())) throw BridgeErrors.error("PREMIERE_ERROR", "could not save the project");
    return { saved: true, path: p.path };
  },

  // Clip properties of a bin, paged (ids filters)
  async clip_info({ path = "", recursive = false, ids, offset = 0, limit = 50 }) {
    let all = await collectClips(await project(), path, recursive);
    if (Array.isArray(ids)) { const want = new Set(ids); all = all.filter(([i]) => want.has(i.getId())); }
    const items = [];
    for (const [i, bp] of BridgePlan.page(all, offset, limit)) items.push(await clipInfo(i, bp));
    return { total: all.length, offset, items };
  },

  // Markers of a timeline ({sequence}), a clip ({id}) or all clips of a bin ({path}, paged,
  // only clips with markers)
  async markers({ sequence, id, path, recursive = false, offset = 0, limit = 50 }) {
    const p = await project();
    if (path !== undefined) {
      const hits = [];
      for (const [i, bp] of await collectClips(p, path, recursive)) {
        const c = ppro.ClipProjectItem.cast(i);
        if (await c.isSequence()) continue;
        const ms = await readMarkers(c);
        if (ms.length) hits.push({ id: i.getId(), name: i.name, bin: bp, markers: ms });
      }
      return { total: hits.length, offset, items: BridgePlan.page(hits, offset, limit) };
    }
    let owner;
    if (sequence) {
      owner = await sequenceByName(p, sequence);
    } else if (id) {
      owner = ppro.ClipProjectItem.cast(await findItemById(p, id));
    } else throw BridgeErrors.error("INVALID_ARGUMENT", "give sequence, id or path");
    return readMarkers(owner);
  },

  // Clips of a timeline per track: start, end, in/out in seconds and ticks, position in timeline frames; timeline format
  async sequence_items({ name }) {
    const seq = await sequenceByName(await project(), name);
    const f = await format(seq);
    const out = { ...f, video: [], audio: [] };
    for (const { kind, track, x, pi, st, ip } of await trackItems(seq)) {
      let media = null;
      try { media = await ppro.ClipProjectItem.cast(pi).getMediaFilePath(); } catch (e) {}
      let op = null; try { op = await x.getOutPoint(); } catch (e) {}
      const en = await x.getEndTime();
      out[kind].push({ track, name: await x.getName(), start: st.seconds, end: en.seconds, in: ip.seconds, inTicks: ip.ticks,
                       out: op && op.seconds, media, piName: pi && pi.name, piId: pi && pi.getId && pi.getId(),
                       startTicks: st.ticks, endTicks: en.ticks, outTicks: op && op.ticks,
                       startFrame: BridgeTimeline.frame(st.ticks, f.timebase), endFrame: BridgeTimeline.frame(en.ticks, f.timebase) });
    }
    return out;
  },
};
