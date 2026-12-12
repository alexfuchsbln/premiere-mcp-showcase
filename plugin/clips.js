// Clip properties and markers (explored live 2026-11-19):
// project columns give MediaStart/MediaDuration (ticks), VideoInfo (resolution), AudioInfo – by ColumnID: the column names
// are in the language the project was created in (live 2026-12-12);
// the capture date is only in the XMP (video xmp:CreateDate, WAV bext:*, still exif:DateTimeOriginal).
const secs = (t) => (t == null || t === "" ? null : BridgeTimeline.secs(Number(t)));

// Value as an attribute in a tag or as its own element – not anywhere in the text (e.g. in a description)
function xmpValue(xmp, tag) {
  const m = xmp.match(new RegExp(`<[^>]*\\s${tag}="([^"]*)"`)) || xmp.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  return m ? m[1].trim() : null;
}

function captured(xmp) {
  const v = xmpValue(xmp, "xmp:CreateDate") || xmpValue(xmp, "exif:DateTimeOriginal") || xmpValue(xmp, "photoshop:DateCreated");
  if (v) return v;
  const d = xmpValue(xmp, "bext:originationDate"), t = xmpValue(xmp, "bext:originationTime");
  return d ? (t ? `${d}T${t}` : d) : null;
}

// Built-in project columns of a clip by ID without its prefix (only filled ones) and the media type from them. If the Project panel is closed, Premiere
// returns nothing (live 2026-11-21) – then say clearly what to do.
async function columns(item) {
  const raw = await ppro.Metadata.getProjectColumnsMetadata(item);
  if (!raw) throw BridgeErrors.error("NOT_READY", "Premiere returns no columns – open the Project panel (Window › Project, Shift+1)");
  const col = {};
  for (const x of JSON.parse(raw) || [])
    if (x.ColumnValue !== "" && x.ColumnValue != null) col[String(x.ColumnID).replace("Column.Intrinsic.", "")] = x.ColumnValue;
  return col;
}
const videoSize = (col) => (col.VideoInfo || "").match(/(\d+)\s*x\s*(\d+)/);
const kindOf = (col) => (videoSize(col) ? (col.MediaStart != null ? "video" : "still") : col.AudioInfo ? "audio" : null);

// All properties (premiere_clip_info); a missing value is reported in errors instead of aborting
async function clipInfo(item, bin) {
  const d = { id: item.getId(), name: item.name, bin };
  const errors = {};
  const get = async (k, f) => { try { return await f(); } catch (e) { errors[k] = String((e && e.message) || e); return null; } };
  const c = ppro.ClipProjectItem.cast(item);
  if (await get("sequence", () => c.isSequence())) { d.kind = "sequence"; return d; }
  d.media = await get("media", () => c.getMediaFilePath());
  d.offline = await get("offline", () => c.isOffline());
  const col = (await get("columns", () => columns(item))) || {};
  const vi = videoSize(col);
  d.kind = kindOf(col);
  d.captured = captured((await get("xmp", () => ppro.Metadata.getXMPMetadata(item))) || "");
  d.mediaStart = d.kind === "still" ? null : secs(col.MediaStart);
  d.duration = d.kind === "still" ? null : secs(col.MediaDuration);
  d.durationTicks = d.kind === "still" || col.MediaDuration == null ? null : String(col.MediaDuration); // exact
  d.fps = d.kind === "video" ? await get("fps", async () => (await c.getFootageInterpretation()).getFrameRate()) : null;
  const tpf = BridgeTimeline.frameTicks(d.fps);
  d.frames = tpf && d.durationTicks ? Math.round(Number(d.durationTicks) / tpf) : null;
  d.width = vi ? Number(vi[1]) : null;
  d.height = vi ? Number(vi[2]) : null;
  d.audio = col.AudioInfo || null;
  if (Object.keys(errors).length) d.errors = errors;
  return d;
}

// Only the one field the sort plan needs for by (BridgePlan.FIELD) – saves Premiere calls
async function planInfo(item, bin, by) {
  const d = { id: item.getId(), name: item.name, bin };
  const c = ppro.ClipProjectItem.cast(item);
  const read = {
    captured: async () => captured((await ppro.Metadata.getXMPMetadata(item)) || ""),
    kind: async () => kindOf(await columns(item)),
    media: () => c.getMediaFilePath(),
  };
  try {
    if (await c.isSequence()) return { ...d, kind: "sequence" };
    const f = BridgePlan.FIELD[by];
    if (f) d[f] = await read[f]();
  } catch (e) { /* if the value is missing, the clip lands in "no date" / "Other" / "no file" */ }
  return d;
}

async function readMarkers(owner) {
  const list = await (await ppro.Markers.getMarkers(owner)).getMarkers();
  const out = [];
  for (const mk of list) {
    const d = {};
    for (const [k, f] of [["name", "getName"], ["comments", "getComments"], ["type", "getType"], ["colorIndex", "getColorIndex"]])
      try { const v = await mk[f](); d[k] = typeof v === "string" ? v.trim() : v; } catch (e) {}
    try { d.start = (await mk.getStart()).seconds; d.duration = (await mk.getDuration()).seconds; } catch (e) {}
    out.push(d);
  }
  return out;
}
