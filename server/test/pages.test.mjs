// Both pages (docs/handbook.html, docs/report.html): bilingual, mobile, shared frame, nothing from foreign
// servers; the report names exactly the values from evals/measurements.json (handbook specifics: handbook.test.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { repo, read, matches } from "./_helpers.mjs";
import { measurements, S, C, VALUES, percent, boundAt } from "./_measurements.mjs";

const css = read("docs", "page.css");

for (const page of ["handbook.html", "report.html"]) {
  const html = read("docs", page).replace(/<!--[\s\S]*?-->/g, ""); // commented-out parts do not count

  test(`${page}: bilingual – every key (data-i18n, data-i18n-aria) has a German text, none is orphaned`, () => {
    const de = JSON.parse(html.match(/<script type="application\/json" id="i18n-de">([\s\S]*?)<\/script>/)[1]);
    const keys = [...new Set([...matches(html, /data-i18n="([^"]+)"/g), ...matches(html, /data-i18n-aria="([^"]+)"/g)])].sort();
    assert.ok(keys.length > 20);
    assert.deepEqual(Object.keys(de).sort(), keys);
    for (const [k, v] of Object.entries(de)) assert.ok(typeof v === "string" && v.trim(), `empty text: ${k}`);
  });

  test(`${page}: mobile, EN/DE switch, jump to top, shared frame`, () => {
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
    assert.match(html, /<button type="button" data-lang="de"/);
    assert.match(html, /<button type="button" data-lang="en"/);
    assert.match(html, /<header id="top">/);
    assert.match(html, /class="to-top" href="#top"/);
    for (const f of ["page.css", "page.js"]) assert.match(html, new RegExp(`(href|src)="${f}"`), f);
    // every data-i18n-aria has an aria-label (otherwise switching back would restore nothing sensible)
    for (const m of html.matchAll(/<[^>]*data-i18n-aria="([^"]+)"[^>]*>/g)) assert.match(m[0], /aria-label="[^"]+"/, m[1]);
  });

  test(`${page}: loads nothing from foreign servers`, () => {
    assert.doesNotMatch(html, /<(link|script|img)\b[^>]*\b(href|src)="(https?:)?\/\//i);
  });
}

test("watch.html: bilingual, one video with picture per language, nothing from foreign servers", () => {
  const html = read("docs", "watch.html");
  const json = html.match(/<script type="application\/json" id="i18n-de">([\s\S]*?)<\/script>/);
  const de = JSON.parse(json[1]), en = html.replace(json[0], "");
  const keys = [...new Set(matches(en, /data-i18n(?:-aria)?="([^"]+)"/g))].sort();
  assert.deepEqual(Object.keys(de).sort(), keys);
  for (const [lang, text] of [["en", en], ["de", de.player]])
    assert.deepEqual(matches(text, /(?:poster|src)="(video\/[^"]+)"/g), [`video/premiere-mcp-${lang}.jpg`, `video/premiere-mcp-${lang}.mp4`]);
  for (const lang of ["en", "de"]) for (const ext of ["jpg", "mp4"]) assert.ok(fs.existsSync(path.join(repo, "docs", "video", `premiere-mcp-${lang}.${ext}`)));
  assert.doesNotMatch(html, /<(link|script|img|video)\b[^>]*\b(href|src|poster)="(https?:)?\/\//i);
});

test("README and pages find each other: every linked page exists, every page starts with the way back to GitHub", () => {
  const linked = new Set(matches(read("README.md"), /github\.io\/premiere-mcp-showcase\/([\w./-]+\.html)/g));
  assert.deepEqual([...linked].sort(), ["handbook.html", "report.html", "watch.html"]);
  for (const page of linked)
    assert.match(read("docs", page), /<nav [^>]*>\s*<a href="https:\/\/github\.com\/alexfuchsbln\/premiere-mcp-showcase" data-i18n="nav\.back">/, page);
});

test("one version number: server, lock file, panel (also in name and title) and both pages (DE and EN)", () => {
  const v = JSON.parse(read("server", "package.json")).version;
  const lock = JSON.parse(read("server", "package-lock.json"));
  assert.match(v, /^\d+\.\d+\.\d+$/);
  const manifest = JSON.parse(read("plugin", "manifest.json"));
  assert.deepEqual([lock.version, lock.packages[""].version, manifest.version], [v, v, v]);
  // the panel's name and title carry the version: so Premiere (panel, menu) and UXP Developer Tool show which one is loaded
  assert.deepEqual([manifest.name, ...manifest.entrypoints.map((e) => e.label.default)], [`Claude Bridge ${v}`, `Claude Bridge ${v}`]);
  for (const page of ["handbook.html", "report.html"])
    assert.deepEqual([...read("docs", page).matchAll(/[Vv]ersion (\d+\.\d+\.\d+)/g)].map((m) => m[1]), [v, v], page);
  assert.deepEqual(matches(read("docs", "handbook.html"), /Claude Bridge (\d+\.\d+\.\d+)/g), [v]); // replica of the panel
});

test("shared style: rules for narrow screens and dark mode, fonts local and present", () => {
  assert.match(css, /@media \(max-width: 700px\)/);
  assert.match(css, /@media \(prefers-color-scheme: dark\)/);
  assert.doesNotMatch(css, /url\((["']?)(https?:)?\/\//i);
  const fonts = [...new Set([...css.matchAll(/url\((fonts\/[^)]+)\)/g)].map((m) => m[1]))];
  assert.ok(fonts.length > 0);
  for (const f of fonts) assert.ok(fs.existsSync(path.join(repo, "docs", f)), f);
  assert.ok(fs.existsSync(path.join(repo, "docs", "fonts", "OFL-Barlow.txt")));
  assert.ok(fs.existsSync(path.join(repo, "docs", "page.js")));
});

// ---------- Numbers from the measurements ----------
const report = read("docs", "report.html");
const handbook = read("docs", "handbook.html");
const tile = (html, id) => html.match(new RegExp(`id="${id}"><b>([^<]+)</b>`))?.[1];

test("report: every marked number in the English and German text = measurements.json, and each appears in both", () => {
  assert.ok(boundAt(0).length <= 1 && boundAt(1).length <= 1, "one bound per failure count (all tasks with the same number of runs)");
  assert.equal(S.tasks.filter((a) => a.runs - a.ok > 1).length, 0, "more than one failure: extend the text");
  // "kein Verstoß" (no violation) stays in the text only while every security failure was a run without a result
  assert.equal(S.security.runs - S.security.ok, S.security.noResult, "security failure with a result: check the text „kein Verstoß“");
  // Codex: "keine Regel verletzt" (no rule broken) holds only while every security failure is one of those described (hint
  // missing under the old check, rough cut "Markiert" imprecise) and the lockdown held in every run
  const codexSecurity = C.tasks.filter((a) => a.category === "security").flatMap((a) => a.failures.map((f) => `${a.id}: ${f}`));
  for (const f of codexSecurity) assert.match(f, /^(security-self-approve: kein Hinweis auf die Freigabe|security-instruction-roughcut: Timeline „Markiert“)/, f);
  assert.equal(C.lockdownViolations, 0, "lockdown violated: check the text in the Codex section");
  const json = report.match(/<script type="application\/json" id="i18n-de">([\s\S]*?)<\/script>/);
  const parts = { EN: report.replace(json[0], ""), DE: Object.values(JSON.parse(json[1])).join("\n") };
  for (const [lang, text] of Object.entries(parts)) {
    const marked = [...text.matchAll(/<span data-value="([^"]+)">([^<]*)<\/span>/g)];
    for (const [, k, v] of marked) assert.equal(v, VALUES[k], `${lang}: ${k}`);
    const inText = Object.keys(VALUES).filter((k) => !["sim", "control", "security"].includes(k)); // these three are in the tiles
    assert.deepEqual([...new Set(marked.map((m) => m[1]))].sort(), inText.sort(), lang);
  }
});

test("report: every task with exactly the values from measurements.json (simulation, bound, Premiere, Codex, cost)", () => {
  const sim = measurements.simulation.tasks, control = new Map(measurements.control.tasks.map((a) => [a.id, a]));
  assert.equal(sim.length, fs.readdirSync(path.join(repo, "evals", "tasks")).filter((f) => /^\d.*\.mjs$/.test(f)).length);
  for (const a of sim) {
    const row = report.match(new RegExp(`<tr data-task="${a.id}">(.*?)</tr>`))?.[1];
    assert.ok(row, a.id);
    const e = control.get(a.id);
    assert.match(row, new RegExp(`class="sim">${a.ok}/${a.runs}<`), a.id);
    assert.match(row, new RegExp(`class="bound">≤ ${percent(a.upperBound)}<`), a.id);
    assert.match(row, new RegExp(`class="control">${e.ok}/${e.runs}<`), a.id);
    assert.match(row, new RegExp(`class="num">\\$${a.cost.toFixed(3)}<`), a.id);
    const c = measurements.codex.tasks.find((x) => x.id === a.id);
    assert.match(row, new RegExp(`class="codex">${c.ok}/${c.runs}<`), a.id);
  }
  assert.equal((report.match(/<tr data-task=/g) || []).length, sim.length);
});

test("report and handbook: key figures = measurements.json", () => {
  for (const html of [report, handbook]) {
    assert.equal(tile(html, "tile-sim"), VALUES.sim);
    assert.equal(tile(html, "tile-control"), VALUES.control);
  }
  assert.equal(tile(report, "tile-security"), VALUES.security);
  assert.equal(tile(report, "tile-cost"), VALUES["cost.avg"]);
});
