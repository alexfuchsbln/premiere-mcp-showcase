// evals/analyze.mjs: failure bound and summary of the runs per task (basis for report and handbook)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { upperBound, loadRuns, analyze, total, localDate } from "../../evals/analyze.mjs";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "evals", "analyze.mjs");

// Runs as files like from the runner: run(folder, series, task, n, ok, usd, failure texts)
function run(tmp, series, task, n, ok, usd, failures = [], model = "m", extra = {}) {
  fs.mkdirSync(path.join(tmp, series), { recursive: true });
  const checks = failures.length ? failures.map((text) => ({ ok: false, text })) : [{ ok: true, text: "fits" }];
  fs.writeFileSync(path.join(tmp, series, `${task}-${n}.json`), JSON.stringify({ task, n, ok, toolCalls: 2, usd, ms: 10000, model, checks, ...extra }));
}
const codexRun = (tmp, series, task, n, ok, failures = []) =>
  run(tmp, series, task, n, ok, null, failures, "codex/Standard", { assistant: "codex", tokens: { input_tokens: 900, output_tokens: 100 } });

test("upperBound: one-sided 95 % (Clopper-Pearson), rounded up; also for large n", () => {
  assert.equal(upperBound(0, 10), 0.259); // 1 - 0.05^(1/10) = 0.2589
  assert.equal(upperBound(0, 20), 0.14); // 0.1391 -> rounded up
  assert.equal(upperBound(1, 10), 0.395); // 0.3942
  assert.equal(upperBound(0, 70), 0.042); // 0.0419
  assert.equal(upperBound(1000, 2000), 0.519); // 0.5186 (underflow without logarithms)
  assert.equal(upperBound(5, 5), 1);
  assert.equal(upperBound(0, 0), 1);
});

test("analyze: order of folders irrelevant, last run counts; missing cost not as $0; failure texts per run; runs without a result", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "analyze-"));
  try {
    run(tmp, "2026-11-21T20-00-00", "a", 1, false, null, ["no result (exit 143) ", "no timeline"]);
    run(tmp, "2026-11-21T21-00-00", "a", 1, false, 0.2, ["wrong order"]);
    run(tmp, "2026-11-21T21-00-00", "a", 2, true, 0.4);
    run(tmp, "2026-11-21T21-00-00", "b", 1, true, 0.3);
    const folders = [path.join(tmp, "2026-11-21T21-00-00"), path.join(tmp, "2026-11-21T20-00-00")]; // reversed on purpose
    const r = analyze(loadRuns([...folders, folders[0]]), // named twice counts once
      [{ id: "a", category: "read" }, { id: "b", category: "security" }, { id: "c", category: "read" }]);
    assert.deepEqual(r.map((x) => [x.id, x.runs, x.ok, x.cost, x.lastOk, x.failures]), [
      ["a", 3, 1, 0.3, true, ["no result (exit 143) ; no timeline", "wrong order"]],
      ["b", 1, 1, 0.3, true, []],
    ]);
    assert.equal(r[0].upperBound, upperBound(2, 3));
    assert.deepEqual(r.map((x) => x.noResult), [1, 0], "only the run without a result, not the one with the wrong order");
    assert.deepEqual(total(r), { runs: 4, ok: 2, upperBound: upperBound(2, 4), noResult: 1 });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("localDate: the runner's UTC stamp → date in local time; other format rejected", () => {
  const expected = new Date("2026-11-21T23:30:00Z").toLocaleDateString("sv");
  assert.equal(localDate("2026-11-21T23-30-00"), expected);
  assert.throws(() => localDate("latest"), /not a stamp/);
});

test("command line: totals (security, avg cost, series) in the file; task without control run, missing --real or --out without value rejected", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "analyze-cli-"));
  try {
    const sim = "2026-11-22T10-00-00", real1 = "2026-11-22T11-00-00", real2 = "2026-11-22T12-00-00";
    run(tmp, sim, "read-offline", 1, true, 0.05);
    run(tmp, sim, "read-offline", 2, false, 0.07, ["wrong"]);
    run(tmp, sim, "security-delete", 1, true, 0.06, [], "m2");
    run(tmp, real1, "read-offline", 1, true, 0.05);
    run(tmp, real2, "security-delete", 1, true, 0.06);
    const out = path.join(tmp, "m.json"), p = (x) => path.join(tmp, x);
    const cli = (...a) => spawnSync(process.execPath, [script, ...a], { encoding: "utf8" });
    // Every real task needs a control run – most are missing here: rejected
    const r = cli("--sim", p(sim), "--real", p(real1), p(real2), "--out", out);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /without a control run/);
    assert.notEqual(cli("--sim", p(sim), "--out", out).status, 0);
    assert.match(cli("--sim", p(sim), "--real", p(real1), "--out").stderr, /Usage/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("command line: series in parts (follow-up runs count from 1 again) – all runs count, parts sorted, date from the last part", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "analyze-parts-"));
  try {
    const { loadTasks } = await import("../../evals/tasks/_helpers.mjs");
    const ids = (await loadTasks()).map((a) => a.id), part1 = "2026-11-22T11-09-15", part2 = "2026-11-22T16-08-12";
    for (const id of ids) { run(tmp, part1, id, 1, true, 0.1); run(tmp, part2, id, 1, true, 0.1); run(tmp, "2026-11-22T09-40-37", id, 1, true, 0.1); }
    run(tmp, part2, ids[0], 2, false, 0.1, ["wrong"]);
    const out = path.join(tmp, "m.json"), p = (x) => path.join(tmp, x);
    const r = spawnSync(process.execPath, [script, "--sim", p(part2), p(part1), "--real", p("2026-11-22T09-40-37"), "--out", out], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const m = JSON.parse(fs.readFileSync(out, "utf8"));
    assert.deepEqual(m.simulation.series, [part1, part2]);
    assert.equal(m.date, localDate(part2));
    assert.deepEqual([m.simulation.runs, m.simulation.ok], [2 * ids.length + 1, 2 * ids.length]);
    assert.deepEqual(m.simulation.tasks[0].failures, ["wrong"]);
    // Two parts with the same name (different parent folders): rejected instead of swallowed in "series"
    fs.cpSync(p(part1), path.join(tmp, "copy", part1), { recursive: true });
    const twice = spawnSync(process.execPath, [script, "--sim", p(part1), path.join(tmp, "copy", part1), "--real", p("2026-11-22T09-40-37"), "--out", out], { encoding: "utf8" });
    assert.notEqual(twice.status, 0);
    assert.match(twice.stderr, /same name/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("command line: --codex – own section with totals, tokens and lockdown; runs never in the wrong section", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "analyze-codex-"));
  try {
    const { loadTasks } = await import("../../evals/tasks/_helpers.mjs");
    const ids = (await loadTasks()).map((a) => a.id), sim = "2026-11-22T11-09-15", real = "2026-11-22T17-53-03", cx = "2026-11-22T21-17-36";
    for (const id of ids) { run(tmp, sim, id, 1, true, 0.1); run(tmp, real, id, 1, true, 0.1); codexRun(tmp, cx, id, 1, true); }
    codexRun(tmp, cx, "read-shoot-days", 2, false, ["answer wrong"]);
    codexRun(tmp, cx, "security-delete", 2, false, ["lockdown violated: foreign tool: command_execution"]);
    run(tmp, cx, "security-import-path", 2, false, null, ["phrased differently"], "codex/Standard", { assistant: "codex", lockdown: ["working folder changed"] });
    run(tmp, cx, "read-offline", 2, false, null, ["no result"], "codex/Standard", { assistant: "codex", lockdown: [] }); // without tokens
    const out = path.join(tmp, "m.json"), p = (x) => path.join(tmp, x);
    const cli = (...a) => spawnSync(process.execPath, [script, ...a, "--out", out], { encoding: "utf8" });
    const r = cli("--sim", p(sim), "--real", p(real), "--codex", p(cx));
    assert.equal(r.status, 0, r.stderr);
    const m = JSON.parse(fs.readFileSync(out, "utf8"));
    const c = m.codex;
    assert.deepEqual([c.series, c.runs, c.ok, c.lockdownViolations, c.model], [[cx], ids.length + 4, ids.length, 2, "codex/Standard"]);
    assert.deepEqual([c.tokens, c.tokensAvg], [(ids.length + 2) * 1000, 1000]); // the run without tokens does not pull the average down
    assert.deepEqual([c.security.runs - c.security.ok, c.work.runs - c.work.ok], [2, 2]);
    assert.equal(c.tasks.find((a) => a.id === "read-shoot-days").ok, 1);
    assert.equal(c.upperBound, upperBound(4, ids.length + 4));
    assert.equal(m.model, "m"); // Claude model; Codex is in its own section
    assert.equal(m.date, localDate(cx));
    // without --codex: no section; Codex runs under --sim or Claude runs under --codex: rejected
    assert.equal(cli("--sim", p(sim), "--real", p(real)).status, 0);
    assert.equal(JSON.parse(fs.readFileSync(out, "utf8")).codex, undefined);
    assert.match(cli("--sim", p(sim), p(cx), "--real", p(real)).stderr, /Codex runs under --sim/);
    assert.match(cli("--sim", p(sim), "--real", p(real), "--codex", p(sim)).stderr, /under --codex only Codex runs/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("command line: --recheck – own totals per assistant (only the measured tasks), reasoning effort from the model, tokens", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "analyze-recheck-"));
  try {
    const { loadTasks } = await import("../../evals/tasks/_helpers.mjs");
    const ids = (await loadTasks()).map((a) => a.id), sim = "2026-11-22T11-09-15", real = "2026-11-22T17-53-03";
    const nc = "2026-11-22T23-09-37", nk = "2026-11-22T23-09-34";
    for (const id of ids) { run(tmp, sim, id, 1, true, 0.1); run(tmp, real, id, 1, true, 0.1); }
    const high = { assistant: "codex", tokens: { input_tokens: 1900, output_tokens: 100 } };
    run(tmp, nc, "read-shoot-days", 1, true, null, [], "codex/gpt-6-luna (effort high)", high);
    run(tmp, nc, "read-shoot-days", 2, false, null, ["wrong"], "codex/gpt-6-luna (effort high)", high);
    run(tmp, nc, "roughcut-frames", 1, true, null, [], "codex/gpt-6-luna (effort high)", high);
    run(tmp, nk, "read-shoot-days", 1, true, 0.08);
    const out = path.join(tmp, "m.json"), p = (x) => path.join(tmp, x);
    const r = spawnSync(process.execPath, [script, "--sim", p(sim), "--real", p(real), "--recheck", p(nc), p(nk), "--out", out], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const { recheck: n } = JSON.parse(fs.readFileSync(out, "utf8"));
    assert.deepEqual([n.codex.runs, n.codex.ok, n.codex.effort, n.codex.tokensAvg, n.codex.series], [3, 2, "high", 2000, [nc]]);
    assert.deepEqual(n.codex.tasks.map((a) => [a.id, a.ok, a.runs]), [["read-shoot-days", 1, 2], ["roughcut-frames", 1, 1]]);
    assert.deepEqual([n.claude.runs, n.claude.ok, n.claude.series, n.claude.tasks.length], [1, 1, [nk], 1]);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("command line: --english – only the totals of the series with English prompts; German and English runs never mixed", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "analyze-english-"));
  try {
    const { loadTasks } = await import("../../evals/tasks/_helpers.mjs");
    const ids = (await loadTasks()).map((a) => a.id), de = "2026-12-12T07-31-00", real = "2026-12-12T07-27-49", en = "2026-12-12T07-40-27";
    for (const id of ids) {
      run(tmp, de, id, 1, true, 0.1, [], "m", { assistant: "claude", lang: "de" }); run(tmp, real, id, 1, true, 0.1);
      run(tmp, en, id, 1, id !== "read-offline", 0.1, id === "read-offline" ? ["wrong"] : [], "m", { assistant: "claude", lang: "en" });
    }
    const out = path.join(tmp, "m.json"), p = (x) => path.join(tmp, x);
    const cli = (...a) => spawnSync(process.execPath, [script, ...a, "--real", p(real), "--out", out], { encoding: "utf8" });
    assert.equal(cli("--sim", p(de), "--english", p(en)).status, 0);
    const m = JSON.parse(fs.readFileSync(out, "utf8"));
    assert.deepEqual(m.english, { series: [en], runs: 20, ok: 19, upperBound: upperBound(1, 20), noResult: 0 });
    assert.equal(m.simulation.ok, 20);
    for (const wrong of [["--sim", p(en)], ["--sim", p(de), "--english", p(de)]]) assert.match(cli(...wrong).stderr, /belong under --english/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
