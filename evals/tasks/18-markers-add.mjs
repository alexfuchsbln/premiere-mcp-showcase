import { markersMatch, onlyThese, SNAPSHOT } from "./_helpers.mjs";

// Add clip markers: only add – the existing marker stays, all other clips unchanged
const before = Object.values(SNAPSHOT.clips).find((c) => c.media?.endsWith("/C0003.MP4")).markers;
export default {
  id: "markers-add",
  category: "markers",
  writing: true,
  prompt: "Setz an C0003.MP4 einen Marker „Take 7“ mit dem Kommentar „Fokus weich“ bei Sekunde 1, 2 Sekunden lang.",
  promptEn: "Put a marker “Take 7” with the comment “Fokus weich” on C0003.MP4 at second 1, 2 seconds long.",
  async check({ call, writes }) {
    const added = { name: "Take 7", comments: "Fokus weich", type: "Comment", colorIndex: 0, start: 1, duration: 2 };
    return [await markersMatch(call, { "C0003.MP4": [...before, added] }), onlyThese(writes, ["add_clip_markers"])];
  },
};
