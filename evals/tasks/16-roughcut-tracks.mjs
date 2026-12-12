import { newLayout, layoutMatches, onlyRoughCut, oldTimelineUnchanged } from "./_helpers.mjs";

// Several tracks: picture on V2 with offset, sound alone on A3 – timeline 25 fps (from C0001)
export default {
  id: "roughcut-tracks",
  category: "rough cut",
  writing: true,
  prompt: "Rohschnitt „Spuren“: C0001.MP4 ganz auf Spur 1. Darüber auf Spur 2, ab Sekunde 1, die ersten 2 Sekunden von " +
    "GX010001.MP4. Dazu auf Tonspur 3 ab dem Anfang der Timeline ZOOM0001.WAV von Sekunde 2 bis 6.",
  promptEn: "Rough cut “Spuren”: C0001.MP4 whole on track 1. Above it on track 2, from second 1, the first 2 seconds of " +
    "GX010001.MP4. Also, on audio track 3 from the start of the timeline, ZOOM0001.WAV from second 2 to 6.",
  async check({ call, writes }) {
    const want = ["V1 C0001.MP4 0–100 in 0", "A1 C0001.MP4 0–100 in 0", "V2 GX010001.MP4 25–75 in 0", "A2 GX010001.MP4 25–75 in 0",
                  "A3 ZOOM0001.WAV 0–100 in 2"];
    return [layoutMatches(await newLayout(call), want), onlyRoughCut(writes), await oldTimelineUnchanged(call)];
  },
};
