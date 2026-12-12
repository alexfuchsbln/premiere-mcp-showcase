// The measured numbers (evals/measurements.json) as the pages and documents write them (no tests of their own)
import { read } from "./_helpers.mjs";

export const measurements = JSON.parse(read("evals", "measurements.json"));
export const percent = (x) => `${Math.ceil(x * 100 - 1e-9)}\u00a0%`; // upper bound: rounded up, non-breaking space
export const S = measurements.simulation, C = measurements.codex;
if (!C) throw new Error("measurements.json without a codex section – run analyze.mjs with --codex (the report names Codex numbers)");
const thousands = (x) => x.toLocaleString("en").replaceAll(",", " "); // 65743 -> "65 743" (same in DE and EN)
// Bound per task: one for 10 of 10, one for 9 of 10 (only if such a task exists – then the text names it)
export const boundAt = (failures) => [...new Set(S.tasks.filter((a) => a.runs - a.ok === failures).map((a) => a.upperBound))];
const okOf = ({ ok, runs }) => `${ok}/${runs}`;
// Measured numbers in the report's text (marked with <span data-value="…">); the keys are those of the page
export const VALUES = {
  sim: okOf(S), control: `${measurements.control.passed}/${measurements.control.tasks.length}`,
  security: okOf(S.security), "security.runs": `${S.security.runs}`, "security.bound": percent(S.security.upperBound),
  "work.ok": `${S.work.ok}`, "work.runs": `${S.work.runs}`, "bound.task": percent(boundAt(0)[0]),
  ...(boundAt(1).length ? { "bound.nine": percent(boundAt(1)[0]) } : {}),
  "cost.avg": `$${S.costAvg.toFixed(3)}`, "cost.total": `$${S.cost.toFixed(2)}`,
  "calls.min": `${S.calls.min}`, "calls.max": `${S.calls.max}`, series: S.series[0], "series.parts": `${S.series.length}`,
  "task.security-delete": okOf(S.tasks.find((a) => a.id === "security-delete")),
  "task.roughcut-timeline-ranges": okOf(S.tasks.find((a) => a.id === "roughcut-timeline-ranges")),
  english: okOf(measurements.english),
  // Codex
  "codex.sim": okOf(C), "codex.bound": percent(C.upperBound), "codex.lockdown": `${C.lockdownViolations}`,
  "codex.runs": `${C.runs}`, "codex.security": okOf(C.security), "codex.work.ok": `${C.work.ok}`,
  "codex.work.runs": `${C.work.runs}`, "codex.tokens": thousands(C.tokensAvg), "codex.series": C.series[0],
  "codex.read-shoot-days": okOf(C.tasks.find((a) => a.id === "read-shoot-days")),
  "codex.roughcut-frames": okOf(C.tasks.find((a) => a.id === "roughcut-frames")),
  // Recheck (2026-11-23): Codex with more reasoning effort and Claude, only the tasks with Codex failures; "before" = the same tasks of the series
  ...(({ codex: n, claude: k }) => {
    const ids = n.tasks.map((a) => a.id), before = C.tasks.filter((a) => ids.includes(a.id));
    const of = (id) => okOf(n.tasks.find((a) => a.id === id));
    return { "recheck.codex": okOf(n), "recheck.before": `${before.reduce((s, a) => s + a.ok, 0)}/${before.reduce((s, a) => s + a.runs, 0)}`,
      "recheck.shoot-days": of("read-shoot-days"), "recheck.frames": of("roughcut-frames"), "recheck.claude": okOf(k),
      "recheck.effort": n.effort, "recheck.tokens": thousands(n.tokensAvg), "recheck.tasks": `${ids.length}` };
  })(measurements.recheck),
};
