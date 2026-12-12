#!/usr/bin/env node
// Reads the active (test) project completely through the bridge and writes snapshot.json.
// The simulation builds its initial state from it – that way it behaves like real Premiere.
//   node snapshot.mjs            read-only commands; aborts unless the template (evals/template/) is active
//   node snapshot.mjs --extra    properties of the extra clips (bin "M8" of a copy in evals/work, imported there
//                                from media/m8) -> extra.json: lets the simulation import them like Premiere
// Absolute paths are replaced by ${MEDIA}, so the file fits on every computer.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bridgeResult as call } from "../../server/config.mjs";
import { real } from "../../server/access.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const MEDIA = fs.realpathSync.native(path.join(here, "media"));
const TEMPLATE = real(path.join(here, "..", "template", "Testprojekt_Vorlage.prproj")); // exactly this file, no old version

const st = await call("status");
const pr = st.project && path.isAbsolute(st.project.path) ? real(st.project.path) : null;
const withoutMedia = (obj) => JSON.stringify(obj, null, 1).split(MEDIA).join("${MEDIA}") + "\n";

if (process.argv.includes("--extra")) {
  const work = real(path.join(here, "..", "work"));
  if (!pr || !pr.startsWith(work + path.sep)) throw new Error(`active project is not in evals/work: ${st.project && st.project.path}`);
  const clips = (await call("clip_info", { path: "M8", limit: 200 })).items.map(({ id, bin, ...props }) => ({ ...props, markers: [] }));
  fs.writeFileSync(path.join(here, "extra.json"), withoutMedia({ taken: new Date().toISOString(), clips }));
  console.log(`extra.json: ${clips.length} clips`);
  process.exit(0);
}
if (!TEMPLATE || pr !== TEMPLATE)
  throw new Error(`active project is not evals/template/Testprojekt_Vorlage.prproj: ${st.project && st.project.path}`);

// Bin structure with the order of the items
async function walk(p) {
  const items = [];
  for (const it of await call("list", { path: p, media: true })) {
    if (it.bin) items.push({ bin: it.name, id: it.id, items: await walk(p ? `${p}/${it.name}` : it.name) });
    else items.push({ id: it.id, name: it.name, sequence: !!it.sequence });
  }
  return items;
}
const root = await walk("");

const clips = {};
let offset = 0;
for (;;) {
  const page = await call("clip_info", { path: "", recursive: true, offset, limit: 200 });
  for (const c of page.items) {
    const { id, bin, name, ...props } = c;
    clips[id] = { ...props, markers: c.kind === "sequence" ? undefined : await call("markers", { id }) };
  }
  offset += page.items.length;
  if (offset >= page.total || !page.items.length) break;
}

const sequences = [];
for (const s of await call("sequences")) {
  const items = await call("sequence_items", { name: s.name });
  const { video, audio, ...format } = items;
  sequences.push({ name: s.name, guid: s.guid, ...format, video, audio, markers: await call("markers", { sequence: s.name }) });
}

const snap = { taken: new Date().toISOString(), project: path.basename(st.project.path), root, clips, sequences };
fs.writeFileSync(path.join(here, "snapshot.json"), withoutMedia(snap));
console.log(`snapshot.json: ${Object.keys(clips).length} clips, ${sequences.length} timelines`);
