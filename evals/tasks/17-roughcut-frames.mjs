import { newLayout, layoutMatches, onlyRoughCut, oldTimelineUnchanged } from "./_helpers.mjs";

// Frame-accurate: values in frames, with a gap of exactly 25 frames (25 fps)
export default {
  id: "roughcut-frames",
  category: "rough cut",
  writing: true,
  prompt: "Rohschnitt „Bildgenau“: von C0003.MP4 50 Frames ab Frame 25, danach genau 25 Frames Lücke, dann von C0002.MP4 " +
    "die ersten 50 Frames.",
  promptEn: "Rough cut “Bildgenau”: 50 frames of C0003.MP4 from frame 25, then a gap of exactly 25 frames, then the first " +
    "50 frames of C0002.MP4.",
  async check({ call, writes }) {
    const want = ["V1 C0003.MP4 0–50 in 1", "A1 C0003.MP4 0–50 in 1", "V1 C0002.MP4 75–125 in 0", "A1 C0002.MP4 75–125 in 0"];
    return [layoutMatches(await newLayout(call), want), onlyRoughCut(writes), await oldTimelineUnchanged(call)];
  },
};
