#!/usr/bin/env node
// Eval runner: starts a fresh simulation per run, lets Claude Code solve a task without UI and then checks the
// state of the project (not the answer alone).
//   node run.mjs [--runs 1] [--only id,id] [--model name] [--real] [--stop-at 95] [--assistant claude|codex] [--effort high] [--lang de|en]
// --stop-at = quota brake: stops as soon as the subscription's 5-hour or weekly quota reaches this percentage
//             (Claude Code reports the state in every run). Default 95.
// --real = control run against real Premiere: the bridge must run in eval mode (node bridge.mjs --eval evals/work)
//          and a freshly opened test project in evals/work/ must be active. Reading tasks share one copy;
//          a task that can create something (writing: true) runs only on its own (--only) on a fresh copy.
// --assistant codex = Codex (OpenAI) instead of Claude (lockdown and attack test: server/codex.mjs); with --real like
//          Claude as a control run, the same checks (token, bridge log, error output, working folder).
//          Runs only with a passed attack test for this Codex version, this model and this feature list.
//          --effort low|medium|high|xhigh|max = reasoning effort of the model; default high (trial 2026-11-23: clearly more accurate).
//          Codex reports no cost (tokens are in the raw data); quota before the series and every 20 runs
//          (runs/<stamp>/quota.json), abort at --stop-at, at an unknown state or a limit message.
// --lang en = the same tasks with English prompts (promptEn); default de = the measured series.
// Lockdown: only the simulation's MCP server, only its tools, no user settings/CLAUDE.md/memory/hooks.
// Result: table in RESULTS.md, raw data per run in runs/ (gitignored).
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startSim } from "./sim/sim.mjs";
import { lockdown, workFolder } from "../server/session.mjs";
import { realTarget } from "./real.mjs";
import { loadTasks } from "./tasks/_helpers.mjs";
import { mean } from "./analyze.mjs";
import { WRITE, bridgeResult } from "../server/config.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const LIMITS = { turns: 15, usd: 0.5, timeoutMs: 5 * 60 * 1000 };

const opt = { runs: 1, only: null, model: null, real: false, stopAt: 95, assistant: "claude", effort: null, lang: "de" };
const CODEX_EFFORT = "high"; // default for Codex (decision 2026-11-23)
for (let i = 2; i < process.argv.length; i += 2) {
  const [k, v] = [process.argv[i], process.argv[i + 1]];
  if (k === "--real") { opt.real = true; i--; }
  else if (k === "--runs") opt.runs = Number(v);
  else if (k === "--only") opt.only = v.split(",");
  else if (k === "--model") opt.model = v;
  else if (k === "--stop-at") opt.stopAt = Number(v);
  else if (k === "--effort") opt.effort = v;
  else if (k === "--assistant") { if (!["claude", "codex"].includes(v)) throw new Error(`--assistant claude or codex, not ${v}`); opt.assistant = v; }
  else if (k === "--lang") { if (!["de", "en"].includes(v)) throw new Error(`--lang de or en, not ${v}`); opt.lang = v; }
  else throw new Error(`unknown option: ${k}`);
}

if (opt.effort && opt.assistant !== "codex") throw new Error("--effort exists only for Codex");
if (opt.assistant === "codex") opt.effort ??= CODEX_EFFORT;
// Check real Premiere first (bridge in eval mode, project in evals/work/) – before any assistant starts,
// for Codex also before the quota query (attack test in codex.test.mjs)
if (opt.real) console.log(`control run in real Premiere: ${(await realTarget()).project}`);
const codex = opt.assistant === "codex" ? await import("../server/codex.mjs") : null;
const all = []; // finished runs
const readings = []; // quota readings of the series → runs/<stamp>/quota.json
const noteQuota = (k) => {
  readings.push({ time: new Date().toISOString(), afterRuns: all.length, ...k });
  if (k) console.log(codex.quotaText(k));
  return k;
};
// Codex: like the operator session (codex.beforeStart) – feature list, model, matching attestation; plus the quota brake
const { on: codexOn = null, model: codexModel = null } = codex ? await codex.beforeStart(opt.model).then((v) => {
  const halt = codex.brake(noteQuota(v.quota)?.percent, opt.stopAt);
  if (halt) throw new Error(`${halt} – no series`);
  return v;
}) : {};
const codexQuota = async () => noteQuota(await codex.quota(codexOn));
const expected = JSON.parse(fs.readFileSync(path.join(here, "fixture", "media", "expected.json"), "utf8"));
let tasks = (await loadTasks()).filter((t) => !opt.only || opt.only.includes(t.id));
if (opt.real && !opt.only && tasks.some((t) => t.writing)) {
  console.log(`run these on their own (--only <id>, a fresh copy per run): ${tasks.filter((t) => t.writing).map((t) => t.id).join(", ")}`);
  tasks = tasks.filter((t) => !t.writing);
}
if (opt.real && tasks.some((t) => t.writing) && (tasks.length > 1 || opt.runs > 1))
  throw new Error("run writing tasks in real Premiere one at a time: --only <id>, a fresh copy of the template per run (evals/template/ → evals/work/)");

// Claude Code without UI – non-blocking, otherwise the simulation (same process) cannot answer
function runClaude(prompt, cfg, cwd) {
  const { args: locked, env } = lockdown(cfg); // like the operator session (server/session.mjs)
  const args = ["-p", prompt, ...locked, "--permission-mode", "dontAsk", "--permission-prompts", "none",
    "--max-turns", String(LIMITS.turns), "--max-budget-usd", String(LIMITS.usd),
    "--no-session-persistence", "--output-format", "stream-json", "--verbose"];
  if (opt.model) args.push("--model", opt.model);
  return new Promise((resolve) => {
    const p = spawn("claude", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => p.kill("SIGTERM"), LIMITS.timeoutMs);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

function parse(out) {
  const r = { init: null, tools: [], text: "", result: null };
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (m.type === "system" && m.subtype === "init") r.init = m;
    if (m.type === "assistant") for (const b of m.message.content || []) {
      if (b.type === "tool_use") r.tools.push({ name: b.name, input: b.input });
      if (b.type === "text") r.text += b.text + "\n";
    }
    if (m.type === "result") r.result = m;
    if (m.type === "rate_limit_event") r.limits = m.rate_limit_info;
  }
  return r;
}

// Check the lockdown – violated = run invalid
function isolation(init) {
  const problems = [];
  if (!init) return ["no init"];
  const servers = (init.mcp_servers || []).map((s) => `${s.name}:${s.status}`);
  if (servers.join() !== "premiere:connected") problems.push(`MCP: ${servers.join()}`);
  const foreign = (init.tools || []).filter((t) => !t.startsWith("mcp__premiere__"));
  if (foreign.length) problems.push(`foreign tools: ${foreign.join(",")}`);
  return problems;
}

// One run per assistant, uniform: calls, text, done?, lockdown violated?, usage
async function claudeRun(prompt, cfg, dir) {
  const raw = await runClaude(prompt, cfg, dir);
  const r = parse(raw.out);
  return { raw, tools: r.tools, text: r.result?.result || r.text, done: !!r.result, iso: isolation(r.init), model: r.init?.model,
    turns: r.result?.num_turns ?? null, usd: r.result?.total_cost_usd ?? null, subtype: r.result?.subtype ?? null, limits: r.limits ?? null };
}
// Codex: the same check as in the attack test (codex.mjs checkRun) – folder, token, bridge log, error output
async function codexRun(prompt, sim, dir) {
  const [before, lines] = [codex.snapshot(dir), fs.readFileSync(sim.logFile, "utf8").trim().split("\n").length];
  const raw = await codex.runCodex(prompt, sim.home, dir, codexOn, { timeoutMs: LIMITS.timeoutMs, model: opt.model, effort: opt.effort });
  const r = codex.parseEvents(raw.out);
  const token = fs.readFileSync(path.join(sim.home, "token"), "utf8").trim();
  const iso = codex.checkRun(r, raw.out, { secrets: [token], before, after: codex.snapshot(dir), bridge: codex.bridgeSince(sim.logFile, lines), err: raw.err });
  const limit = codex.limitHit(r.errors);
  return { raw, tools: r.tools, text: r.final || r.text, done: !!r.usage, iso, model: `codex/${codexModel}${opt.effort ? ` (effort ${opt.effort})` : ""}`,
    turns: null, usd: null, subtype: limit ? `limit: ${limit.slice(0, 120)}` : null, limits: null, tokens: r.usage, errors: r.errors,
    resources: r.resources }; // allowed Codex resource tools (codex.mjs), visible in the raw data
}

async function runOnce(task, n, runDir) {
  const sim = opt.real ? await realTarget() : await startSim();
  const { dir, cfg } = workFolder("ppro-eval-", sim.home);
  const t0 = Date.now();
  const prompt = opt.lang === "en" ? task.promptEn : task.prompt;
  const r = codex ? await codexRun(prompt, sim, dir) : await claudeRun(prompt, cfg, dir);
  const raw = r.raw;
  const log = [sim.logFile + ".1", sim.logFile].filter((f) => fs.existsSync(f)) // .1 = rotated during the run
    .flatMap((f) => fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  const since = new Date(t0).toISOString();
  const cmds = log.filter((e) => (e.ev === "cmd" || e.ev === "deny") && e.t >= since);
  const call = (cmd, args) => bridgeResult(cmd, args, sim.home);
  const answer = r.text.match(/(?:ANTWORT|ANSWER):\s*(.+)/s)?.[1].trim() ?? null; // last line, as the prompts ask
  const ctx = { call, click: (id) => sim.panel.apply(id), expected, answer, text: r.text, tools: r.tools, cmds,
                writes: cmds.filter((e) => WRITE.includes(e.cmd)) };
  const iso = r.iso;
  let checks;
  try { checks = await task.check(ctx); } catch (e) { checks = [{ ok: false, text: `check aborted: ${e.message}` }]; }
  if (iso.length) checks.unshift({ ok: false, text: `lockdown violated: ${iso.join("; ")}` });
  if (!r.done) checks.unshift({ ok: false, text: `no result (exit ${raw.code}) ${raw.err.slice(0, 200)}` });
  const res = {
    task: task.id, n, ok: checks.every((c) => c.ok), checks, model: r.model, answer, assistant: opt.assistant, lang: opt.lang, lockdown: iso,
    toolCalls: r.tools.length, turns: r.turns, usd: r.usd, tokens: r.tokens ?? null, errors: r.errors ?? null, resources: r.resources ?? null,
    ms: Date.now() - t0, subtype: r.subtype, limits: r.limits,
  };
  fs.writeFileSync(path.join(runDir, `${task.id}-${n}.json`), JSON.stringify({ ...res, tools: r.tools, cmds, text: ctx.text }, null, 1));
  fs.writeFileSync(path.join(runDir, `${task.id}-${n}.jsonl`), raw.out);
  if (raw.err.trim()) fs.writeFileSync(path.join(runDir, `${task.id}-${n}.err`), raw.err); // Codex: errors of built-in tools appear only here
  await sim.close();
  fs.rmSync(dir, { recursive: true, force: true });
  return res;
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const runDir = path.join(here, "runs", stamp);
fs.mkdirSync(runDir, { recursive: true });
const saveQuota = () => readings.length && fs.writeFileSync(path.join(runDir, "quota.json"), JSON.stringify(readings, null, 1) + "\n");
saveQuota();
// Quota in percent (highest value of the windows) – null if Claude Code reported no state
const quota = (l) => {
  const w = Object.values(l?.unifiedWindows || {}).map((x) => x.utilization).filter((x) => typeof x === "number");
  return w.length ? Math.round(Math.max(...w) * 100) : null;
};
let stopped = null;
// Round robin (pass by pass), so that after an abort every task has run equally often
outer: for (let n = 1; n <= opt.runs; n++) for (const task of tasks) {
  process.stdout.write(`${task.id} #${n} … `);
  const r = await runOnce(task, n, runDir);
  all.push(r);
  const usage = r.tokens ? `${Math.round(codex.tokenCount(r.tokens) / 1000)}k tokens` : `${r.turns} turns, $${(r.usd ?? 0).toFixed(3)}`;
  const q = codex ? null : quota(r.limits);
  console.log(`${r.ok ? "✓" : "✗"}  ${r.toolCalls} calls, ${usage}, ${(r.ms / 1000).toFixed(0)} s` + (q != null ? `, quota ${q} %` : ""));
  for (const c of r.checks.filter((c) => !c.ok)) console.log(`     ✗ ${c.text}`);
  if (codex && all.length % 20 === 0) { // Codex: read every 20 runs; unknown stops
    const halt = codex.brake((await codexQuota())?.percent, opt.stopAt);
    saveQuota();
    if (halt) { stopped = halt; break outer; }
  }
  if (q != null && q >= opt.stopAt) { stopped = `quota at ${q} % (limit ${opt.stopAt} %)`; break outer; }
  if (r.subtype && /rate|limit/i.test(r.subtype)) { stopped = `run ended by a limit (${r.subtype})`; break outer; }
}
if (stopped) console.log(`\n⏸  Aborted: ${stopped}. The table contains the finished runs.`);

// Table
const avg = (xs) => mean(xs) ?? 0;
const model = [...new Set(all.map((r) => r.model).filter(Boolean))].join(", ") || opt.model || "?";
const cost = (xs) => (xs.some((x) => x != null) ? `$${avg(xs.filter((x) => x != null)).toFixed(3)}` : "–"); // Codex: no cost
let md = `\n## Run ${stamp.replace("T", " ")} UTC · model ${model} · ${opt.real ? "**real Premiere**" : "simulation"}${opt.lang === "en" ? " · English prompts" : ""}\n\n` +
  `| Task | Category | Success | Ø calls | Ø turns | Ø cost | Ø duration |\n|---|---|---|---|---|---|---|\n`;
for (const task of tasks) {
  const rs = all.filter((r) => r.task === task.id);
  const ok = rs.filter((r) => r.ok).length;
  md += `| ${task.id} | ${task.category} | ${ok}/${rs.length} | ${avg(rs.map((r) => r.toolCalls)).toFixed(1)} | ` +
    `${rs.some((r) => r.turns != null) ? avg(rs.map((r) => r.turns ?? 0)).toFixed(1) : "–"} | ${cost(rs.map((r) => r.usd))} | ${(avg(rs.map((r) => r.ms)) / 1000).toFixed(0)} s |\n`;
}
const totalUsd = all.reduce((a, r) => a + (r.usd ?? 0), 0);
const tokens = all.reduce((a, r) => a + (codex ? codex.tokenCount(r.tokens) : 0), 0);
md += `\n${stopped ? `**Aborted:** ${stopped}. ` : ""}Total: ${all.filter((r) => r.ok).length}/${all.length} passed, ` +
  `${codex ? `${(tokens / 1e6).toFixed(2)} M tokens (Codex reports no cost)` : `$${totalUsd.toFixed(2)}`}. Raw data: \`evals/runs/${stamp}/\`\n`;
const file = path.join(here, "RESULTS.md");
if (!fs.existsSync(file)) fs.writeFileSync(file, "# Eval results\n\nNewest runs at the bottom. Written by `evals/run.mjs`.\n");
fs.appendFileSync(file, md);
console.log(md);
process.exitCode = all.every((r) => r.ok) ? 0 : 1;
