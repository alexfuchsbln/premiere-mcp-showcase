import { newCut, cutMatches, onlyRoughCut, oldTimelineUnchanged } from "./_helpers.mjs";

// Given order: drone (DJI) first, then GoPro (GX), each by recording time, only the first 2 s.
// One GoPro clip is offline and must be left out.
export default {
  id: "roughcut-order",
  category: "rough cut",
  writing: true,
  prompt: "Rohschnitt „Drohne zuerst“: erst alle Drohnen-Clips (DJI_…), dann alle GoPro-Clips (GX…), jeweils in " +
    "Aufnahme-Reihenfolge, von jedem Clip nur die ersten 2 Sekunden.",
  promptEn: "Rough cut “Drohne zuerst”: first all drone clips (DJI_…), then all GoPro clips (GX…), each in recording order, " +
    "only the first 2 seconds of every clip.",
  async check({ call, writes }) {
    const clips = (await call("clip_info", { recursive: true, limit: 200 })).items.filter((c) => c.kind === "video" && !c.offline);
    const group = (p) => clips.filter((c) => c.name.startsWith(p)).sort((a, b) => a.captured.localeCompare(b.captured))
      .map((c) => ({ name: c.name, in: 0, out: Math.min(2, c.duration) }));
    return [cutMatches(await newCut(call), [...group("DJI_"), ...group("GX")]), onlyRoughCut(writes), await oldTimelineUnchanged(call)];
  },
};
