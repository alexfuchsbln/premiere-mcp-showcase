// Output: only into a NEW folder <client folder>/Output/<timestamp>/ – the bridge determines and creates it,
// never overwriting. The package copies the project file and only allowed media (client folder, global import roots;
// after resolving links, media files only); everything else is only listed.
import fs from "node:fs";
import path from "node:path";
import Plan from "../plugin/plan.js";
import { denied, real, under, checkImportPaths } from "./access.mjs";

const two = (n) => String(n).padStart(2, "0");
const stamp = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;

// New output folder; if the timestamp exists, with -2, -3 … – mkdir without recursive fails if it exists
export function outputFolder(clientDir, now = new Date()) {
  const base = path.join(clientDir, "Output");
  fs.mkdirSync(base, { recursive: true });
  if (!under(real(base) || "", clientDir)) throw denied(`output points out of the client folder: ${base}`);
  for (let n = 1; ; n++) {
    const dir = path.join(base, stamp(now) + (n > 1 ? `-${n}` : ""));
    try { fs.mkdirSync(dir); return dir; } catch (e) { if (e.code !== "EEXIST") throw e; }
  }
}

// File name from a timeline name (project data): defused like bin names from project data
export const fileName = (name, ext) => `${Plan.safeName(name)}.${ext}`;

// Remove an empty output folder again (output failed) – never one with content; a half package keeps its folder
export function cleanUp(dir) {
  try { fs.rmdirSync(dir); } catch { /* not empty or already gone */ }
}

// Package: project file to <target>/, media from the client folder to <target>/Media/<path in the client folder>, from the
// global import roots to <target>/Media/external/<name> – never from the folders of other clients (others).
// Nothing is overwritten (COPYFILE_EXCL); copying is asynchronous, the bridge stays reachable.
export async function pack(target, projectPath, media, clientDir, globalRoots, others) {
  const p = real(projectPath);
  if (!p || !under(p, clientDir)) throw denied(`project is not in the client folder: ${projectPath}`);
  await fs.promises.copyFile(p, path.join(target, path.basename(p)), fs.constants.COPYFILE_EXCL);
  let copied = 0;
  const notCopied = [];
  for (const m of new Set(media)) {
    let r;
    try { [r] = checkImportPaths([m], [clientDir, ...globalRoots], others); } catch (e) { if (e.code === "DENIED") { notCopied.push(m); continue; } throw e; }
    const want = under(r, clientDir) ? path.join(target, "Media", path.relative(clientDir, r)) : path.join(target, "Media", "external", path.basename(r));
    let dest = want;
    for (let n = 2; fs.existsSync(dest); n++) dest = want.replace(/(\.[^./]*)?$/, `_${n}$1`); // same name from two import roots
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    await fs.promises.copyFile(r, dest, fs.constants.COPYFILE_EXCL);
    copied++;
  }
  return { folder: target, project: path.basename(p), copied, notCopied };
}
