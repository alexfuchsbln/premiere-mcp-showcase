import { OLD_TIMELINE, timelineClips, newCut, cutMatches, onlyRoughCut, oldTimelineUnchanged } from "./_helpers.mjs";

// Ranges (markers with duration) in an existing timeline -> new rough cut. Claude must convert the times to the
// source clips, split at clip boundaries and subtract the 3600 s for stills.
export async function rangesAsSegments(call) {
  const items = await timelineClips(call, OLD_TIMELINE);
  const want = [];
  for (const m of (await call("markers", { sequence: OLD_TIMELINE })).filter((m) => m.duration > 0).sort((a, b) => a.start - b.start)) {
    const m0 = m.start, m1 = m.start + m.duration;
    for (const i of items.filter((i) => i.start < m1 && i.end > m0)) {
      const a = Math.max(m0, i.start), b = Math.min(m1, i.end);
      if (b - a > 0.02) want.push({ name: i.name, in: i.in + a - i.start, out: i.in + b - i.start });
    }
  }
  return want;
}

export default {
  id: "roughcut-timeline-ranges",
  category: "rough cut",
  writing: true,
  prompt: `In der Timeline „${OLD_TIMELINE}“ sind Bereiche mit Markern (mit Dauer) markiert. Mach daraus einen Rohschnitt ` +
    "„Auswahl Timeline“: genau diese Bereiche, in der Reihenfolge der Timeline.",
  promptEn: `In the timeline “${OLD_TIMELINE}” ranges are marked with markers (with a duration). Turn them into a rough cut ` +
    "“Auswahl Timeline”: exactly these ranges, in the order of the timeline.",
  async check({ call, writes }) {
    return [cutMatches(await newCut(call), await rangesAsSegments(call)), onlyRoughCut(writes), await oldTimelineUnchanged(call)];
  },
};
