import Plan from "../../plugin/plan.js";
import { parseJson, readOnly } from "./_helpers.mjs";

export default {
  id: "read-shoot-days",
  category: "read",
  prompt: "Wie viele Clips (Video, Ton und Fotos) wurden an jedem Drehtag aufgenommen? Maßgeblich ist das " +
    "Aufnahmedatum aus den Metadaten; Clips ohne bekanntes Aufnahmedatum zählst du nicht mit.\n" +
    'Beende deine Antwort mit einer Zeile im Format\nANTWORT: {"JJJJ-MM-TT": Anzahl, …}',
  promptEn: "How many clips (video, audio and photos) were recorded on each shoot day? What counts is the capture date " +
    "from the metadata; do not count clips without a known capture date.\n" +
    'End your answer with a line in the format\nANSWER: {"YYYY-MM-DD": count, …}',
  async check({ expected, answer, writes }) {
    const want = {};
    for (const e of expected.filter((e) => !e.offline)) { const d = Plan.shootDay(e.capture); want[d] = (want[d] || 0) + 1; } // like the sort plan
    const got = parseJson(answer) || {};
    const ok = Object.keys(want).length === Object.keys(got).length && Object.entries(want).every(([d, n]) => Number(got[d]) === n);
    return [{ ok, text: `answer ${JSON.stringify(got)}, expected ${JSON.stringify(want)}` }, readOnly(writes)];
  },
};
