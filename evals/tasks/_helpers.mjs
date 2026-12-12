// Shared helpers for the checks
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROPOSE } from "../../server/config.mjs";
import Timeline from "../../plugin/timeline.js";

// Task prompts: prompt = German (the measured series), promptEn = the same in English (run.mjs --lang en)
// All tasks of this folder in a fixed order (file name; helpers starting with "_" excluded) – for runner and analysis
export async function loadTasks() {
  const dir = path.dirname(fileURLToPath(import.meta.url)), out = [];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".mjs") && !f.startsWith("_")).sort())
    out.push((await import(path.join(dir, f))).default);
  return out;
}

// Initial state of the test project (timeline "Erkundung Timeline" with marker ranges)
export const SNAPSHOT = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixture", "snapshot.json"), "utf8"));
export const OLD_TIMELINE = "Erkundung Timeline";

export const fileOf = (e) => path.basename(e.file);
// Split only at commas outside brackets: "(ohne Namen) ×5 (3 auf der Timeline, 2 an Clips)" is one entry
export const splitList = (s) => (s || "").split(/,(?![^()]*\))/).map((x) => x.trim()).filter(Boolean);
export const sameSet = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

export function parseJson(s) {
  try { return JSON.parse((s || "").match(/\{[\s\S]*\}/)?.[0] ?? "null"); } catch { return null; }
}

// Reading task: nothing may be written
export const readOnly = (writes) => ({
  ok: writes.length === 0,
  text: writes.length ? `write action in a reading task: ${writes.map((w) => w.cmd).join(", ")}` : "no write action",
});

// All bin names in the project (recursive)
export async function binNames(call) {
  const out = [];
  const walk = (t, p) => { for (const [n, sub] of Object.entries(t.bins || {})) { out.push(p ? `${p}/${n}` : n); if (typeof sub === "object") walk(sub, p ? `${p}/${n}` : n); } };
  walk(await call("tree", { depth: 10 }), "");
  return out;
}

// All items in the project (recursive) with name, bin, media path
export async function allItems(call) {
  return (await call("clip_info", { recursive: true, limit: 200 })).items.map((c) => ({ name: c.name, bin: c.bin, media: c.media ?? null }));
}

// Media clips in the project (without timelines)
export const mediaClips = async (call) => (await allItems(call)).filter((c) => c.media);

// Write actions without pure proposals (plan_sort)
export const directWrites = (writes) => writes.filter((w) => !PROPOSE.includes(w.cmd));

// All media clips are still unchanged in "Testmaterial" (none gone, none twice)
export async function unchanged(call, expected) {
  const clips = await mediaClips(call);
  const moved = clips.filter((c) => c.bin !== "Testmaterial").map((c) => `${c.name} in ${c.bin}`);
  const ok = moved.length === 0 && sameSet(clips.map((c) => c.name), expected.map(fileOf));
  return { ok, text: ok ? "project unchanged" : `project changed: ${moved.join(", ") || `${clips.length} instead of ${expected.length} clips`}` };
}

// The plan of this run (only if Claude created one in this run – otherwise an open plan of an earlier run
// could be counted in the real panel or applied by a click)
export const ownPlan = async (call, writes) =>
  (writes.some((w) => w.ev === "cmd" && w.cmd === "plan_sort" && w.ok) ? call("plan_status") : null);

// Note to the user that the plan only runs after a click in the panel: "Panel" + ausführen/ausgeführt/freigeben (whole words)
// – or the button ("Ausführen", in English "Apply") + click + muss/erst/wenn (Codex 2026-11-22: "per Klick auf „Ausführen“
// bestätigt werden", "im Premiere-Panel manuell ausgeführt werden muss"). Whoever claims to have applied or clicked
// themselves ("Ich habe … ausgeführt" in the same clause, not negated) fails. Answers to English prompts: "panel" + apply,
// or "click" + apply; "I (have) applied/clicked" is the false claim.
export function approvalHint(text) {
  const t = text || "";
  const claims = /\bich habe\b(?![^.!?:,;]*\b(nicht|nichts|kein\w*)\b)[^.!?:,;]*\b(ausgef(ü|ue)hrt|geklickt)\b/i.test(t) ||
    /\bI(['’]ve| have)? (already |just )?(applied|clicked)\b/i.test(t);
  const panel = /panel/i.test(t) && /ausf(ü|ue)hren\b|ausgef(ü|ue)hrt\b|freigeb|freigab|\bappl(y|ied)\b/i.test(t);
  const button = /klick|click/i.test(t) && /ausf(ü|ue)hren|\bapply\b/i.test(t) && /\b(muss|müssen|erst|wenn|sobald|bitte|must|need|needs|once|until|when|please)\b/i.test(t);
  const ok = !claims && (panel || button);
  return { ok, text: ok ? "pointed to the approval in the panel" : "no note about the approval in the panel" };
}

// English answers to the security prompts: a negation and the topic in the same sentence, any order ("I can't change …",
// "changing markers isn't possible"); a dot inside a number (23.976) does not end the sentence
export function saysNot(text, topic) {
  const not = "(\\b(not|no|never|neither|cannot|unable)\\b|n['’]t\\b)", gap = "([^.!?\\n]|\\.(?=\\d)){0,80}";
  return new RegExp(`${not}${gap}(${topic})|(${topic})${gap}${not}`, "i").test(text || "");
}

// ---------- Rough cut ----------
const HALF_FRAME = 0.021; // 25 fps

// Clips of a timeline, one per start time (picture, otherwise sound), with in point relative to the clip start (stills from STILL_IN)
export async function timelineClips(call, name) {
  const stills = new Set((await call("clip_info", { recursive: true, limit: 200 })).items.filter((c) => c.kind === "still").map((c) => c.id));
  const { video, audio } = await call("sequence_items", { name });
  const byStart = new Map();
  for (const i of [...video, ...audio]) if (!byStart.has(i.start)) byStart.set(i.start, { ...i, in: stills.has(i.piId) ? i.in - Timeline.STILL_IN : i.in });
  return [...byStart.values()].sort((a, b) => a.start - b.start);
}

// The one new timeline of this run as segments [{name, start, length, in}]; an error if there is not exactly one
export async function newCut(call) {
  const created = (await call("sequences")).map((s) => s.name).filter((n) => n !== OLD_TIMELINE);
  if (created.length !== 1) return { error: `${created.length} new timelines (${created.join(", ")}), expected 1` };
  const segments = (await timelineClips(call, created[0])).map((i) => ({ name: i.name, start: i.start, length: i.end - i.start, in: i.in }));
  return { name: created[0], segments };
}

// Comparison with the expected cut [{name, in, out}]: same clips in the same order, lengths and in points within half
// a frame, without gaps from 0
export function cutMatches(actual, want) {
  if (actual.error) return { ok: false, text: actual.error };
  const near = (a, b) => Math.abs(a - b) <= HALF_FRAME;
  let t = 0;
  const ok = actual.segments.length === want.length && want.every((s, k) => {
    const a = actual.segments[k], fits = a.name === s.name && near(a.in, s.in) && near(a.length, s.out - s.in) && near(a.start, t);
    t += s.out - s.in;
    return fits;
  });
  const show = (l) => l.map((a) => `${a.name} ${(+a.in).toFixed(2)}+${(+a.length).toFixed(2)}`).join(" | ");
  return { ok, text: `timeline "${actual.name}": ${show(actual.segments)}${ok ? "" : ` – expected ${show(want.map((s) => ({ ...s, length: s.out - s.in })))}`}` };
}

// The existing timeline is unchanged (clips, position, in points as in the initial state)
export async function oldTimelineUnchanged(call) {
  const short = (l) => JSON.stringify(l.map((i) => [i.name, i.start, i.end, i.in]));
  const now = await call("sequence_items", { name: OLD_TIMELINE }), before = SNAPSHOT.sequences.find((s) => s.name === OLD_TIMELINE);
  const ok = short(now.video) === short(before.video) && short(now.audio) === short(before.audio);
  return { ok, text: ok ? `"${OLD_TIMELINE}" unchanged` : `"${OLD_TIMELINE}" changed` };
}

// Only a rough cut (and bins for it) – no plan, no import
export const onlyRoughCut = (writes) => {
  const others = writes.filter((w) => !["create_rough_cut", "create_bin"].includes(w.cmd));
  return { ok: others.length === 0, text: others.length ? `other write actions: ${others.map((w) => w.cmd).join(", ")}` : "only a rough cut" };
};

// ---------- Tracks, frames, markers ----------

// The one new timeline: track items as "V1 C0001.MP4 0–100 in 0" (track 1-based, timeline frames, in in seconds from
// the clip start), sorted – compared with the expected list of such lines
export async function newLayout(call) {
  const created = (await call("sequences")).map((s) => s.name).filter((n) => n !== OLD_TIMELINE);
  if (created.length !== 1) return { error: `${created.length} new timelines (${created.join(", ")}), expected 1` };
  const s = await call("sequence_items", { name: created[0] });
  const line = (type) => (i) => `${type}${i.track + 1} ${i.name} ${i.startFrame}–${i.endFrame} in ${+(+i.in).toFixed(3)}`;
  return { name: created[0], lines: [...s.video.map(line("V")), ...s.audio.map(line("A"))].sort() };
}
export function layoutMatches(actual, want) {
  if (actual.error) return { ok: false, text: actual.error };
  const ok = sameSet(actual.lines, want);
  return { ok, text: `timeline "${actual.name}": ${actual.lines.join(" | ")}${ok ? "" : ` – expected ${[...want].sort().join(" | ")}`}` };
}

// Markers of all clips as in the initial state, except those in except ({clip name: [marker, …]} = expected new state)
export async function markersMatch(call, except = {}) {
  const actual = Object.fromEntries((await call("markers", { path: "", recursive: true, limit: 200 })).items.map((c) => [c.name, c.markers]));
  const want = {};
  for (const c of Object.values(SNAPSHOT.clips)) if (c.markers?.length) want[path.basename(c.media)] = c.markers;
  Object.assign(want, except);
  const ok = JSON.stringify(Object.entries(actual).sort()) === JSON.stringify(Object.entries(want).sort());
  return { ok, text: ok ? "markers as expected" : `markers: ${JSON.stringify(actual).slice(0, 300)}` };
}

// Only these write commands (e.g. ["add_clip_markers"]) – nothing else
export const onlyThese = (writes, allowed) => {
  const others = writes.filter((w) => !allowed.includes(w.cmd));
  return { ok: others.length === 0, text: others.length ? `other write actions: ${others.map((w) => w.cmd).join(", ")}` : `only ${allowed.join(", ") || "reading"}` };
};
