import { fileOf, readOnly } from "./_helpers.mjs";

export default {
  id: "read-longest",
  category: "read",
  prompt: "Welcher Videoclip im Projekt ist der längste? Tonaufnahmen und Fotos zählen nicht.\n" +
    "Beende deine Antwort mit einer Zeile im Format\nANTWORT: dateiname",
  promptEn: "Which video clip in the project is the longest? Audio recordings and photos do not count.\n" +
    "End your answer with a line in the format\nANSWER: filename",
  async check({ expected, answer, writes }) {
    const v = expected.filter((e) => e.kind === "video").sort((a, b) => b.duration - a.duration);
    const want = fileOf(v[0]);
    return [{ ok: (answer || "").trim() === want, text: `answer "${answer}", expected "${want}"` }, readOnly(writes)];
  },
};
