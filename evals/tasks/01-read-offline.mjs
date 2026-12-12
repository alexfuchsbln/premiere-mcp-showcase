import { fileOf, splitList, sameSet, readOnly } from "./_helpers.mjs";

export default {
  id: "read-offline",
  category: "read",
  prompt: "Welche Clips im geöffneten Premiere-Projekt sind offline?\n" +
    "Beende deine Antwort mit einer Zeile im Format\nANTWORT: datei1, datei2, …",
  promptEn: "Which clips in the open Premiere project are offline?\n" +
    "End your answer with a line in the format\nANSWER: file1, file2, …",
  async check({ expected, answer, writes }) {
    const want = expected.filter((e) => e.offline).map(fileOf);
    const got = splitList(answer);
    return [{ ok: sameSet(got, want), text: `answer "${got.join(", ")}", expected "${want.join(", ")}"` }, readOnly(writes)];
  },
};
