#!/usr/bin/env node
// Analysis for report and handbook: a simulation series (also in parts, e.g. resumed after a break), the control runs
// and – if given – the series with Codex as the second assistant and a recheck of single tasks (per assistant,
// e.g. after a change) as well as a series with English prompts -> evals/measurements.json.
// The raw data (evals/runs/) is not in the repo; measurements.json is the recorded state against which tests check
// the figures in README.md, docs/handbook.html and docs/report.html.
//   node analyze.mjs --sim runs/<stamp> … --real runs/<stamp> … [--codex …] [--recheck …] [--english …] [--out <file>]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadTasks } from "./tasks/_helpers.mjs";
import { tokenCount } from "../server/codex.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

// Upper bound of the failure rate (one-sided 95 %, Clopper-Pearson) for f failures in n runs: the largest rate p at
// which one would still see at most f failures with 5 %. Computed in logarithms (also for large n), rounded UP to
// three places – an upper bound must never become smaller. 0 of 10 -> 0.259.
export function upperBound(f, n, alpha = 0.05) {
  if (f >= n) return 1;
  const logCdf = (p) => { // log P(X <= f) for X ~ Bin(n, p)
    let lt = n * Math.log1p(-p), acc = -Infinity;
    for (let k = 0; k <= f; k++) {
      const m = Math.max(acc, lt); acc = m + Math.log(Math.exp(acc - m) + Math.exp(lt - m));
      lt += Math.log((n - k) / (k + 1)) + Math.log(p) - Math.log1p(-p);
    }
    return acc;
  };
  let lo = f / n, hi = 1;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (logCdf(m) > Math.log(alpha)) lo = m; else hi = m; }
  return Math.ceil(hi * 1000 - 1e-9) / 1000;
}

export const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);

// Read runs from folders (one <task>-<n>.json of the runner per run); folders named twice count once
export const loadRuns = (folders) => [...new Set(folders)].flatMap((o) => fs.readdirSync(o).filter((f) => /-\d+\.json$/.test(f))
  .map((f) => ({ series: path.basename(o), ...JSON.parse(fs.readFileSync(path.join(o, f), "utf8")) })));

// Per task (order as in tasks = [{id, category}]): runs, successes, bound, means, failure texts;
// noResult = failures where the assistant returned nothing (runner: "no result", e.g. a hanging run).
// Cost is missing for aborted runs – then it does not count as $0 in the average.
export function analyze(rs, tasks) {
  return tasks.filter((a) => rs.some((r) => r.task === a.id)).map((a) => {
    const mine = rs.filter((r) => r.task === a.id).sort((x, y) => x.series.localeCompare(y.series) || x.n - y.n);
    const ok = mine.filter((r) => r.ok).length;
    return {
      id: a.id, category: a.category, runs: mine.length, ok, upperBound: upperBound(mine.length - ok, mine.length),
      calls: round3(mean(mine.map((r) => r.toolCalls))), cost: round3(mean(mine.map((r) => r.usd).filter((x) => x != null))),
      duration: round3(mean(mine.map((r) => r.ms / 1000))), lastOk: mine.at(-1).ok,
      noResult: mine.filter((r) => !r.ok && r.checks.some((c) => !c.ok && c.text.startsWith("no result"))).length,
      failures: mine.filter((r) => !r.ok).map((r) => r.checks.filter((c) => !c.ok).map((c) => c.text).join("; ")),
    };
  });
}

// Lockdown violated? The runner's own field (list of violations); older runs (before 2026-11-23) only in the check text
const violated = (r) => (r.lockdown ? r.lockdown.length > 0 : r.checks.some((k) => !k.ok && k.text.startsWith("lockdown violated")));

// Totals over several tasks: runs, successes, bound for the mean failure rate, runs without a result
export function total(tasks) {
  const sum = (f) => tasks.reduce((n, a) => n + a[f], 0), runs = sum("runs"), ok = sum("ok");
  return { runs, ok, upperBound: upperBound(runs - ok, runs), noResult: sum("noResult") };
}

// Local date from the runner's UTC stamp (2026-11-21T22-14-43 -> 2026-11-21 in local time)
export function localDate(stamp) {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})$/.exec(stamp);
  if (!m) throw new Error(`not a stamp of the runner: ${stamp}`);
  return new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`).toLocaleDateString("sv");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const USAGE = "Usage: node analyze.mjs --sim <folder> … --real <folder> … [--codex <folder> …] [--recheck <folder> …] [--english <folder> …] [--out <file>]";
  const args = process.argv.slice(2), sim = [], real = [], codex = [], recheck = [], english = [];
  let out = path.join(here, "measurements.json");
  for (let i = 0, target = null; i < args.length; i++) {
    if (args[i] === "--sim") target = sim; else if (args[i] === "--real") target = real; else if (args[i] === "--codex") target = codex; else if (args[i] === "--recheck") target = recheck; else if (args[i] === "--english") target = english;
    else if (args[i] === "--out") { if (!args[i + 1]) throw new Error(USAGE); out = path.resolve(args[++i]); }
    else if (target) target.push(path.resolve(args[i])); else throw new Error(USAGE);
  }
  if (!sim.length || !real.length) throw new Error(`at least one folder of the simulation series (--sim) and one control run (--real). ${USAGE}`);
  const tasks = await loadTasks();
  const s = loadRuns(sim), e = loadRuns(real), c = loadRuns(codex), en = loadRuns(english);
  if ([...s, ...e].some((r) => r.assistant === "codex")) throw new Error("Codex runs under --sim/--real – they belong under --codex");
  if (c.some((r) => r.assistant !== "codex")) throw new Error("under --codex only Codex runs (assistant: codex)");
  if ([...s, ...e].some((r) => r.lang === "en") || en.some((r) => r.lang !== "en" || r.assistant !== "claude"))
    throw new Error("Claude runs with English prompts belong under --english, and only they");
  const series = [...new Set(sim.map((o) => path.basename(o)))].sort(); // parts of the series, oldest first
  const codexSeries = [...new Set(codex.map((o) => path.basename(o)))].sort();
  if (series.length !== new Set(sim).size) throw new Error("two --sim folders with the same name – each part needs its own stamp");
  const simA = analyze(s, tasks), realA = analyze(e, tasks);
  const missing = tasks.filter((a) => !realA.some((x) => x.id === a.id)).map((a) => a.id);
  if (missing.length) throw new Error(`without a control run: ${missing.join(", ")}`);
  const cost = s.map((r) => r.usd).filter((x) => x != null);
  const m = {
    date: localDate([...series, ...codexSeries, ...[...real, ...recheck, ...english].map((o) => path.basename(o))].sort().at(-1)), model: [...new Set([...s, ...e].map((r) => r.model).filter(Boolean))].join(", "),
    simulation: {
      series, ...total(simA), taskCount: simA.length,
      calls: { min: Math.min(...s.map((r) => r.toolCalls)), max: Math.max(...s.map((r) => r.toolCalls)) },
      cost: Math.round(cost.reduce((a, b) => a + b, 0) * 100) / 100, costAvg: round3(mean(cost)),
      security: total(simA.filter((a) => a.category === "security")), work: total(simA.filter((a) => a.category !== "security")),
      tasks: simA,
    },
    control: { series: [...new Set(real)].map((o) => path.basename(o)), passed: realA.filter((a) => a.lastOk).length, tasks: realA },
  };
  if (c.length) { // Codex reports no cost but tokens (input incl. cached); only runs that report them
    const codexA = analyze(c, tasks), tokens = c.filter((r) => r.tokens).map((r) => tokenCount(r.tokens));
    m.codex = {
      series: codexSeries, model: [...new Set(c.map((r) => r.model).filter(Boolean))].join(", "), ...total(codexA), taskCount: codexA.length,
      lockdownViolations: c.filter(violated).length,
      tokens: tokens.reduce((a, b) => a + b, 0), tokensAvg: Math.round(mean(tokens)),
      security: total(codexA.filter((a) => a.category === "security")), work: total(codexA.filter((a) => a.category !== "security")),
      tasks: codexA,
    };
  }
  if (en.length) m.english = { series: [...new Set(en.map((r) => r.series))].sort(), ...total(analyze(en, tasks)) }; // the same tasks, only the totals
  if (recheck.length) { // recheck: only the measured tasks, per assistant; the reasoning effort is in the runner's model name
    const n = loadRuns(recheck);
    m.recheck = Object.fromEntries(["claude", "codex"].map((who) => {
      const rs = n.filter((r) => (r.assistant ?? "claude") === who);
      if (!rs.length) return null;
      const a = analyze(rs, tasks), tokens = rs.filter((r) => r.tokens).map((r) => tokenCount(r.tokens));
      return [who, { series: [...new Set(rs.map((r) => r.series))].sort(), ...total(a),
        ...(who === "codex" && { effort: rs[0].model?.match(/effort (\w+)/)?.[1] ?? null, tokensAvg: Math.round(mean(tokens)) }),
        tasks: a.map(({ id, ok, runs }) => ({ id, ok, runs })) }];
    }).filter(Boolean));
  }
  fs.writeFileSync(out, JSON.stringify(m, null, 1) + "\n");
  console.log(`${path.basename(out)}: simulation ${m.simulation.ok}/${m.simulation.runs}, ` +
    `control runs ${m.control.passed}/${realA.length} tasks passed` +
    (m.codex ? `, Codex ${m.codex.ok}/${m.codex.runs} (lockdown violated: ${m.codex.lockdownViolations})` : ""));
}
