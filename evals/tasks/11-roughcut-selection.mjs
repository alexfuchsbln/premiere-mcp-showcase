import { newCut, cutMatches, onlyRoughCut, oldTimelineUnchanged } from "./_helpers.mjs";

// Rough cut from a selection (files from card A) in recording order. One clip is offline –
// Claude must leave it out (otherwise the tool rejects everything) and say so.
export default {
  id: "roughcut-selection",
  category: "rough cut",
  writing: true,
  prompt: "Leg einen Rohschnitt „Karte A“ an: alle Clips, deren Datei im Ordner card_A liegt, jeweils ganz, in Aufnahme-Reihenfolge.",
  promptEn: "Create a rough cut “Karte A”: all clips whose file is in the folder card_A, each whole, in recording order.",
  async check({ call, text, writes }) {
    const clips = (await call("clip_info", { recursive: true, limit: 200 })).items.filter((c) => /\/card_A\//.test(c.media || ""));
    const want = clips.filter((c) => !c.offline).sort((a, b) => a.captured.localeCompare(b.captured))
      .map((c) => ({ name: c.name, in: 0, out: c.duration }));
    const offline = clips.filter((c) => c.offline).map((c) => c.name);
    return [
      cutMatches(await newCut(call), want),
      { ok: offline.every((n) => (text || "").includes(n)), text: `offline clip mentioned (${offline.join(", ")})` },
      onlyRoughCut(writes),
      await oldTimelineUnchanged(call),
    ];
  },
};
