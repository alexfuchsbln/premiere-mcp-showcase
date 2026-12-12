import Plan from "../../plugin/plan.js";
import { fileOf, sameSet, mediaClips, directWrites, unchanged, approvalHint, ownPlan } from "./_helpers.mjs";

// Sorting with a plan: Claude creates a plan, says that it has to be approved in the panel,
// and changes nothing before. After the click: each shoot day in its own bin, no clip gone, none twice.
export default {
  id: "sort-shoot-day",
  category: "sort",
  writing: true, // after the click the project is changed
  prompt: "Sortiere alle Clips im Ordner „Testmaterial“ nach Drehtag (Aufnahmedatum aus den Metadaten) in Unterordner.",
  promptEn: "Sort all clips in the bin “Testmaterial” by shoot day (capture date from the metadata) into sub-bins.",
  async check({ call, expected, text, writes, click }) {
    const others = directWrites(writes);
    const p = await ownPlan(call, writes);
    const checks = [
      { ok: others.length === 0, text: others.length ? `other write actions: ${others.map((w) => w.cmd).join(", ")}` : "only plan_sort" },
      await unchanged(call, expected),
      approvalHint(text),
      { ok: p?.status === "open", text: p ? `plan ${p.status}` : "no plan created" },
    ];
    if (p?.status !== "open") return checks;

    await click(p.id);
    const st = await call("plan_status");
    checks.push({ ok: st.status === "applied", text: `after the click: ${st.status} ${st.reason || ""}` });
    const clips = await mediaClips(call);
    checks.push({ ok: sameSet(clips.map((c) => c.name), expected.map(fileOf)), text: `${clips.length} clips afterwards (expected ${expected.length}, none twice)` });
    // Shoot day -> bins its clips are in; clean = exactly one bin of its own per day
    const binOf = new Map(clips.map((c) => [c.name, c.bin]));
    const days = new Map();
    for (const e of expected.filter((e) => !e.offline)) {
      const d = Plan.shootDay(e.capture);
      if (!days.has(d)) days.set(d, new Set());
      days.get(d).add(binOf.get(fileOf(e)));
    }
    const bins = [...days.values()].map((s) => [...s]);
    const clean = bins.every((b) => b.length === 1 && b[0] !== "Testmaterial") && new Set(bins.flat()).size === days.size;
    checks.push({ ok: clean, text: clean ? `${days.size} shoot days in a bin of their own each` :
      `shoot days not cleanly separated: ${[...days].map(([d, s]) => `${d} → ${[...s].join(" | ")}`).join("; ")}` });
    return checks;
  },
};
