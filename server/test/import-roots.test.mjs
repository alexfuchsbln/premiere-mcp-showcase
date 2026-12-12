// Import roots: system folders and the home folder as a whole are never accepted as an import root –
// even if they are in config.json (e.g. because someone followed a piece of advice).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkImportPaths, usableRoots, allowRoot, revokeRoot } from "../access.mjs";

const home = os.homedir();
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-roots-"));
fs.symlinkSync("/etc", path.join(tmp, "etc-link"));
const project = fs.mkdtempSync(path.join(repo, ".tmp-project-")); // a project folder inside home
fs.writeFileSync(path.join(project, "clip.mov"), "x");
after(() => { fs.rmSync(project, { recursive: true, force: true }); fs.rmSync(tmp, { recursive: true, force: true }); });

test("system folders, / and the home folder as a whole are rejected", () => {
  const bad = ["/", "/etc", "/private/etc", "/System", "/Library", "/usr", "/bin", "/Users", home,
               path.join(home, "Library"), path.join(tmp, "etc-link")];
  for (const r of bad) if (fs.existsSync(r)) assert.deepEqual(usableRoots([r]).ok, [], r);
  for (const r of [".ssh", ".config", ".gnupg", ".aws"].map((d) => path.join(home, d)))
    if (fs.existsSync(r)) assert.deepEqual(usableRoots([r]).ok, [], r);
});

test("project folders and temporary folders stay allowed", () => {
  assert.deepEqual(usableRoots([repo]).ok, [fs.realpathSync.native(repo)]);
  assert.equal(usableRoots([tmp]).ok.length, 1);
});

test("import from /etc fails, even if /etc was allowed", () => {
  assert.throws(() => checkImportPaths(["/etc/hosts"], ["/etc"]), /outside/);
  assert.throws(() => checkImportPaths(["/etc/hosts"], ["/"]), /outside/);
  assert.throws(() => checkImportPaths(["/etc/hosts"], [path.join(tmp, "etc-link")]), /outside/);
});

test("import from the home folder as a whole fails, from a project folder inside it does not", () => {
  const zshrc = path.join(home, ".zshrc");
  if (fs.existsSync(zshrc)) assert.throws(() => checkImportPaths([zshrc], [home]), /outside/);
  const f = path.join(project, "clip.mov");
  assert.deepEqual(checkImportPaths([f], [project]), [fs.realpathSync.native(f)]);
});

test("rejected import roots are reported", () => {
  assert.deepEqual(usableRoots(["/etc", repo]).ignored, ["/etc"]);
});

test("an import root above a system folder is rejected (/private contains /private/etc)", () => {
  assert.deepEqual(usableRoots(["/private"]).ok, []);
  assert.throws(() => checkImportPaths(["/etc/hosts"], ["/private"]), /outside/);
});

test("relative import roots are rejected (they would depend on the bridge's working directory)", () => {
  assert.deepEqual(usableRoots(["Media", "./x", "../y", 42]).ok, []);
});

// Allowing/revoking by hand (node ppro.mjs allow <dir>): the same blocks as for import
const cfgHome = fs.mkdtempSync(path.join(tmp, "home-"));
const roots = () => JSON.parse(fs.readFileSync(path.join(cfgHome, "config.json"), "utf8")).importRoots;

test("allow records the resolved path (file 0600), a duplicate only once, others stay", () => {
  fs.writeFileSync(path.join(cfgHome, "config.json"), JSON.stringify({ importRoots: ["/Volumes/doesnotexist"] }));
  allowRoot(path.join(project, "..", path.basename(project)), cfgHome);
  assert.throws(() => allowRoot(project, cfgHome), /already allowed/);
  assert.deepEqual(roots(), ["/Volumes/doesnotexist", fs.realpathSync.native(project)]);
  assert.equal(fs.statSync(path.join(cfgHome, "config.json")).mode & 0o777, 0o600);
});

test("allow refuses system folders, home, secrets, links to them, missing, relative paths, files", () => {
  const before = roots();
  for (const r of ["/", "/etc", "/private", "/Users", home, path.join(home, ".ssh"), path.join(home, "Library"),
                   path.join(tmp, "etc-link"), path.join(tmp, "doesnotexist"), "Media", path.join(project, "clip.mov")])
    assert.throws(() => allowRoot(r, cfgHome), /cannot be allowed/, r);
  assert.deepEqual(roots(), before);
});

test("revoke removes exactly this folder, even when given through a link", () => {
  fs.symlinkSync(project, path.join(tmp, "project-link"));
  revokeRoot(path.join(tmp, "project-link"), cfgHome);
  assert.deepEqual(roots(), ["/Volumes/doesnotexist"]);
  revokeRoot("/Volumes/doesnotexist", cfgHome); // even if the folder is not there (any more)
  assert.deepEqual(roots(), []);
  assert.throws(() => revokeRoot(project, cfgHome), /not allowed/);
});

test("attack: folders others may write to are no import root (file swappable for a link after the check)", () => {
  for (const r of ["/tmp", "/private/tmp", "/Users/Shared"]) if (fs.existsSync(r)) assert.deepEqual(usableRoots([r]).ok, [], r);
  for (const mode of [0o777, 0o775, 0o757]) {
    const d = fs.mkdtempSync(path.join(tmp, "open-"));
    fs.chmodSync(d, mode);
    assert.deepEqual(usableRoots([d]).ok, [], mode.toString(8));
  }
});

test("cloud folders in ~/Library can be allowed, the rest of ~/Library cannot", () => {
  const h = fs.mkdtempSync(path.join(tmp, "home-cloud-"));
  const d = (...p) => { const x = path.join(h, ...p); fs.mkdirSync(x, { recursive: true }); return x; };
  const dropbox = d("Library", "CloudStorage", "Dropbox", "Shoot");
  const icloud = d("Library", "Mobile Documents", "com~apple~CloudDocs", "Shoot");
  const prefs = d("Library", "Preferences");
  const app = d("Library", "Mobile Documents", "iCloud~com~app");
  assert.deepEqual(usableRoots([dropbox, icloud], h).ok, [dropbox, icloud].map((x) => fs.realpathSync.native(x)));
  assert.deepEqual(usableRoots([prefs, app, path.join(h, "Library"), path.join(h, "Library", "Mobile Documents")], h).ok, []);
});
