// Import roots: which folders count (config.json → importRoots), which files may come in,
// and allowing/revoking folders by hand (node ppro.mjs allow|revoke <dir>).
// Client folders (config.json → clients): projects only inside them; if the active project lies in one, only that
// folder counts for import (node ppro.mjs client|client-revoke …).
// This only works locally through the file – no command through bridge or MCP changes the grants.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOME, loadConfig } from "./config.mjs";
import Plan from "../plugin/plan.js";
import Errors from "../plugin/errors.js";

// Rejection (code DENIED, plugin/errors.js)
export const denied = (text) => Errors.error("DENIED", text);

export const real = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };
export const under = (p, base) => p === base || p.startsWith(base + path.sep);

// These folders are never an import root, even if they are in config.json: system folders, / ,
// the home folder as a whole (and everything above), secret folders in home – and every folder that
// contains one of them (e.g. /private with /private/etc).
const SYSTEM = ["/System", "/Library", "/usr", "/bin", "/sbin", "/dev", "/etc", "/private/etc", "/private/var/root", "/cores", "/Applications"];
const HOME_SECRET = [".ssh", ".config", ".gnupg", ".aws", ".kube", ".docker", "Library"];
// Exception in ~/Library: cloud folders (Dropbox, Google Drive, OneDrive; iCloud Drive) – typical media places
const CLOUD = [["Library", "CloudStorage"], ["Library", "Mobile Documents", "com~apple~CloudDocs"]];

// If others can write into the folder, they could swap a file for a link after the check.
// External drives (/Volumes, often exFAT without owners: always 0777) stay allowed.
const writableByOthers = (rr, st) => !rr.startsWith("/Volumes/") && ((st.mode & 0o022) !== 0 || (st.uid !== process.getuid() && st.uid !== 0));

// Media files only: project and exchange files (XML, prproj, AAF …) can point to media outside
const MEDIA = new Set(["mp4", "mov", "m4v", "mxf", "avi", "mts", "m2ts", "mkv", "webm", "mpg", "mpeg", "3gp", "r3d", "braw",
  "wav", "aif", "aiff", "mp3", "m4a", "aac", "flac", "jpg", "jpeg", "png", "tif", "tiff", "heic", "dng", "psd"]);

export function usableRoots(roots, homeDir = os.homedir()) {
  const home = real(homeDir) || homeDir;
  const library = path.join(home, "Library");
  const forbidden = [...SYSTEM, ...HOME_SECRET.map((d) => path.join(home, d))].map((p) => real(p) || p);
  const cloud = CLOUD.map((c) => path.join(home, ...c));
  const ok = [], ignored = [];
  for (const r of roots) {
    const rr = typeof r === "string" && path.isAbsolute(r) ? real(r) : null;
    const st = rr && fs.statSync(rr);
    const blocked = (f) => under(rr, f) || under(f, rr);
    const bad = !rr || !st.isDirectory() || rr === "/" || under(home, rr) || writableByOthers(rr, st) ||
      forbidden.some((f) => blocked(f) && !(f === library && cloud.some((c) => under(rr, c))));
    if (bad) ignored.push(r); else ok.push(rr);
  }
  return { ok, ignored };
}

// Import paths: absolute, existing, inside an import root (after resolving links and ..), media file;
// never in one of the folders in except (folders of other clients, even if they lie in a global import root)
export function checkImportPaths(paths, roots, except = []) {
  if (!Array.isArray(paths) || !paths.length) throw Errors.error("INVALID_ARGUMENT", "paths missing");
  const realRoots = usableRoots(roots).ok;
  return paths.map((p) => {
    if (typeof p !== "string" || !path.isAbsolute(p)) throw denied(`path not absolute: ${p}`);
    const r = real(p);
    if (!r) throw denied(`path not found: ${p}`);
    if (!realRoots.some((root) => under(r, root))) throw denied(`path outside the import roots: ${p}`);
    if (except.some((d) => under(r, d))) throw denied(`path in a client's folder – only in that client's projects: ${p}`);
    if (!fs.statSync(r).isFile()) throw denied(`not a file: ${p}`);
    if (!MEDIA.has(path.extname(r).slice(1).toLowerCase())) throw denied(`not a media file (video, audio, still): ${p}`);
    return r;
  });
}

// Rewrite config.json – change only one entry (importRoots or clients), the file stays 0600
function save(key, value, home) {
  const file = path.join(home, "config.json");
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...cfg, [key]: value }, null, 2) + "\n", { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return value;
}

// Folder for a grant (import or client): absolute, existing, not a blocked folder -> resolved path
function allowable(dir) {
  const [r] = usableRoots([dir]).ok;
  if (!r) throw denied(`folder cannot be allowed: ${dir} – not absolute, missing, not a folder or blocked (system, home as a whole, secret folders)`);
  return r;
}

// Allow a folder; the resolved path is recorded
export function allowRoot(dir, home = HOME) {
  const r = allowable(dir);
  const roots = loadConfig(home).importRoots;
  if (roots.some((x) => real(x) === r)) throw new Error(`${r} is already allowed`);
  return save("importRoots", [...roots, r], home);
}

// Revoke an import root: entries that (resolved) mean this folder – even if it no longer exists
export function revokeRoot(dir, home = HOME) {
  const target = real(dir) || dir;
  const roots = loadConfig(home).importRoots;
  const rest = roots.filter((r) => r !== target && real(r) !== target);
  if (rest.length === roots.length) throw new Error(`${dir} is not allowed`);
  return save("importRoots", rest, home);
}

// ---------- Client folders ----------

// Valid client name: like a bin name (not empty, at most 100 characters, no /, nothing invisible)
const validClientName = (n) => { try { return Plan.checkName(n, "Client") === n; } catch { return false; } };

// Client folders from config.json {name: folder}: checked like import roots (usableRoots), name valid; if two
// overlap (one inside the other), neither counts – otherwise the separation of clients would be unclear
export function clientFolders(clients) {
  const ok = {}, ignored = [];
  if (!clients || typeof clients !== "object" || Array.isArray(clients)) return { ok, ignored };
  for (const [name, dir] of Object.entries(clients)) {
    const r = validClientName(name) && usableRoots([dir]).ok[0];
    if (r) ok[name] = r; else ignored.push(name);
  }
  for (const [n, d] of Object.entries(ok))
    if (Object.entries(ok).some(([m, e]) => m !== n && (under(d, e) || under(e, d)))) ignored.push(n);
  for (const n of ignored) delete ok[n];
  return { ok, ignored: [...new Set(ignored)] };
}

// Client of a project or null. Path resolved; if the file is not on disk (yet), via its folder –
// an unresolvable path must never mean "no client" (then the global import roots would apply)
export function clientOf(projectFile, ok) {
  if (typeof projectFile !== "string" || !path.isAbsolute(projectFile)) return null;
  const dir = real(path.dirname(projectFile));
  const p = real(projectFile) || (dir ? path.join(dir, path.basename(projectFile)) : path.resolve(projectFile));
  return Object.keys(ok).find((n) => under(p, ok[n])) || null;
}

// Projects of a client: .prproj directly in the client folder, no hidden ones, no links pointing outside
export function projectsOf(dir) {
  return fs.readdirSync(dir).filter((f) => f.endsWith(".prproj") && !f.startsWith(".") && under(real(path.join(dir, f)) || "", dir))
    .map((f) => f.slice(0, -".prproj".length)).sort((a, b) => a.localeCompare(b, "en"));
}

// Path for open_project/create_project: <client folder>/<name>.prproj – the bridge determines it, never the caller.
// create = new (must not exist yet), otherwise open (must exist, must not point outside)
export function projectPath(ok, client, name, create) {
  const error = Errors.error;
  if (typeof client !== "string" || !Object.hasOwn(ok, client)) throw error("NOT_FOUND", `client not allowed: ${client}`);
  let nm;
  try { nm = Plan.checkName(name, "Project"); } catch (e) { throw error("INVALID_ARGUMENT", e.message); }
  if (nm !== name || nm.startsWith(".")) throw error("INVALID_ARGUMENT", `Project: invalid name ${JSON.stringify(name)}`);
  const p = path.join(ok[client], `${nm}.prproj`);
  if (create) {
    let exists = true; // a dead link counts too (Premiere would write to its target)
    try { fs.lstatSync(p); } catch { exists = false; }
    if (exists) throw error("ALREADY_EXISTS", `project already exists: ${nm} (${client})`);
    return p;
  }
  const r = real(p);
  if (!r) throw error("NOT_FOUND", `project not found: ${nm} (${client})`);
  if (!under(r, ok[client]) || !fs.statSync(r).isFile()) throw denied(`project is not in the folder of ${client}: ${nm}`);
  return r;
}

// Allow a client: name and folder valid, folder allowed like an import root, no overlap with others
export function allowClient(name, dir, home = HOME) {
  if (!validClientName(name)) throw new Error(`invalid name: ${JSON.stringify(name)} (not empty, at most 100 characters, no /)`);
  const r = allowable(dir);
  const clients = loadConfig(home).clients;
  if (Object.hasOwn(clients, name)) throw new Error(`client already exists: ${name}`);
  const hit = Object.entries(clients).find(([, d]) => { const x = real(d) || d; return under(r, x) || under(x, r); });
  if (hit) throw new Error(`${r} overlaps with the folder of ${hit[0]} – client folders must be separate`);
  return save("clients", { ...clients, [name]: r }, home);
}

export function revokeClient(name, home = HOME) {
  const clients = loadConfig(home).clients;
  if (!Object.hasOwn(clients, name)) throw new Error(`${name} is not allowed`);
  const { [name]: _, ...rest } = clients;
  return save("clients", rest, home);
}
