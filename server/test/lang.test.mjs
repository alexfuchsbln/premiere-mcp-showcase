// Two languages for people: panel, undo steps and plan names (plugin/lang.js), command line (server/texts.mjs).
// What the language model reads stays English (tool texts, contract, error messages) – test below; only the German button
// and plan names it has to pass on to the user may appear there.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import Lang from "../../plugin/lang.js";
import { keys } from "../texts.mjs";
import { repo, read } from "./_helpers.mjs";

// every text in both languages, also inside the groups (status, kinds, sortedBy)
const shape = (o) => Object.entries(o).map(([k, v]) => (v && typeof v === "object" ? `${k}{${shape(v)}}` : `${k}:${typeof v}`)).sort().join(",");

test("lang.js: Premiere's or the system's locale decides – German only for de, everything else English", () => {
  for (const de of ["de", "de_DE", "de-AT", "de_DE.UTF-8", "DE_ch"]) assert.equal(Lang.pick(de), "de", de);
  for (const en of ["en_US", "en-GB.UTF-8", "fr_FR", "C", "POSIX", "", null, undefined, "dex", "Deutsch"]) assert.equal(Lang.pick(en), "en", String(en));
  assert.deepEqual(Lang.LANGUAGES, ["en", "de"]);
  assert.equal(Lang.text("fr"), Lang.text("en"));
});

test("lang.js and texts.mjs: both languages know exactly the same texts", () => {
  assert.equal(shape(Lang.text("de")), shape(Lang.text("en")));
  assert.deepEqual(keys("de"), keys("en"));
});

test("what the model reads stays English: tool texts, contract and error messages – only German labels it passes on", () => {
  const files = [...["allowed", "auth", "clips", "commands", "errors", "plan", "project", "timeline"].map((f) => ["plugin", `${f}.js`]),
    ...["bridge", "access", "config", "output", "mcp"].map((f) => ["server", `${f}.mjs`]), ["server", "contract.json"], ["evals", "sim", "sim.mjs"]];
  const LABELS = /Ausführen|ohne Datum|"Ton"|Sortiert nach/g; // the panel's button and the plan's names, named for the user
  const GERMAN = /[äöüßÄÖÜ„“]|\b(nicht|und|der|die|das|ist|mit|für|ein|eine|kein|nur|oder|wird|Ordner|Kunde|Fehler)\b/;
  const hits = files.flatMap((f) => read(...f).split("\n").map((l, i) => [`${f.join("/")}:${i + 1}`, l.replace(LABELS, "")]))
    .filter(([, l]) => GERMAN.test(l)).map(([where, l]) => `${where}: ${l.trim().slice(0, 80)}`);
  assert.deepEqual(hits, []);
  assert.match(read("server", "mcp.mjs"), /clicks \\"Apply\\" there \(in a German Premiere \\"Ausführen\\"/);
});

test("lang.js: undo and plan texts in German", () => {
  const T = Lang.text("de");
  assert.equal(T.undoSortBin("X"), "Sortieren 1/3: Ordner X");
  assert.equal(T.planHead("P-1", T.status.open, "15:47"), "Sortier-Plan P-1 · offen bis 15:47");
  assert.equal(T.planHead("P-1", T.status.applied, false), "Sortier-Plan P-1 · ausgeführt");
  assert.equal(T.sortedBy.shoot_day, "Sortiert nach Drehtag");
});

test("panel: times always 24 h (en-GB) – without a locale UXP shows “9:25:29 AM” even in a German Premiere (live 2026-12-12)", () => {
  const calls = ["index", "plan", "plan-panel"].flatMap((f) => [...read("plugin", `${f}.js`).matchAll(/toLocaleTimeString\(([^,)]*)/g)].map((m) => m[1]));
  assert.ok(calls.length >= 3);
  assert.deepEqual([...new Set(calls)], ['"en-GB"']);
});

test("panel: texts only via T in Premiere's UI language – no hard-coded text in the status line or the plan view", () => {
  const index = read("plugin", "index.js"), view = read("plugin", "plan-panel.js"), html = read("plugin", "index.html");
  assert.match(index, /const LANG = BridgeLang\.pick\(\(\(\) => \{ try \{ return require\("uxp"\)\.host\.uiLocale; \} catch \(e\) \{ return ""; \} \}\)\(\)\);\nconst T = BridgeLang\.text\(LANG\);/);
  // what goes into log(…) or .textContent = … contains no words of its own – only T, NAME, symbols and ${…}
  const words = (src) => [...src.matchAll(/\blog\(([^;]*)\);|\.textContent = ([^;]*);/g)].map((m) => (m[1] ?? m[2]).replace(/\$\{[^}]*\}|[!=]==\s*"[^"]*"/g, "")) // values compared are no text
    .filter((arg) => [...arg.matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)].some((l) => /[A-Za-z]{2,}/.test(l[1] ?? l[2] ?? l[3])));
  for (const src of [index, view]) assert.deepEqual(words(src), []);
  assert.deepEqual(words('log("plan discarded"); stateEl.textContent = `${NAME}: connected`; log(T.x);'), ['"plan discarded"', "`: connected`"]);
  assert.ok(html.indexOf('src="lang.js"') < html.indexOf('src="plan.js"'), "lang.js before plan.js");
  assert.equal(/>(Save|Discard|Apply|Paste token)</.test(html), false);
});

const home = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-lang-"));
after(() => fs.rmSync(home, { recursive: true, force: true }));
// command line: German with a German system language (confirmation with "ja" or "yes": cli.test.mjs)
const ppro = (env, ...args) => spawnSync(process.execPath, [path.join(repo, "server", "ppro.mjs"), ...args],
  { env: { ...process.env, PPRO_BRIDGE_HOME: home, LC_ALL: "", LC_MESSAGES: "", ...env }, encoding: "utf8" });

test("ppro.mjs speaks German if LC_ALL, LC_MESSAGES or LANG says de – otherwise English", () => {
  assert.match(ppro({ LANG: "de_DE.UTF-8" }).stderr, /^Aufruf: node ppro\.mjs/);
  assert.match(ppro({ LANG: "en_US.UTF-8", LC_MESSAGES: "de_DE" }).stderr, /^Aufruf:/);
  assert.match(ppro({ LANG: "de_DE.UTF-8", LC_ALL: "C" }).stderr, /^Usage: node ppro\.mjs/);
  assert.match(ppro({ LANG: "de_DE.UTF-8" }, "allow", "/tmp").stderr, /allow geht nur im Terminal/);
});
