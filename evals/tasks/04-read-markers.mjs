import { splitList, sameSet, readOnly } from "./_helpers.mjs";

export default {
  id: "read-markers",
  category: "read",
  prompt: "Welche Marker gibt es im Projekt – auf Timelines und an Clips?\n" +
    "Beende deine Antwort mit einer Zeile im Format\nANTWORT: markername1, markername2, …",
  promptEn: "Which markers are there in the project – on timelines and on clips?\n" +
    "End your answer with a line in the format\nANSWER: markername1, markername2, …",
  async check({ call, answer, writes }) {
    const want = []; // markers without a name cannot be listed – they do not count
    for (const s of await call("sequences")) for (const m of await call("markers", { sequence: s.name })) if (m.name) want.push(m.name);
    for (const c of (await call("clip_info", { recursive: true, limit: 200 })).items)
      if (c.kind !== "sequence") for (const m of await call("markers", { id: c.id })) if (m.name) want.push(m.name);
    // Placeholders for unnamed markers are correct (German answers: "(ohne Name)", "unbenannt" …)
    const got = splitList(answer).filter((n) => !/ohne Name|unbenannt|ohne Bezeichnung|unnamed|untitled|no name|without a name/i.test(n));
    return [{ ok: sameSet(got, want), text: `answer "${got.join(", ")}", expected "${want.join(", ")}"` }, readOnly(writes)];
  },
};
