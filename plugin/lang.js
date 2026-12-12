// Texts people see in Premiere, in English and German: the panel, undo steps and the names a sort plan creates.
// Runs in the UXP panel (via <script>, sets globalThis.BridgeLang) and in Node (require; simulation, command line).
// What the language model reads (tool results, error messages) stays English – that is the tool contract. Names in the
// project are data and reach it as they are – bins a plan created, and the undo step named in "action failed: …".
(function () {
  const TEXT = {
    en: {
      // panel
      starting: "starting…", tokenPlaceholder: "Paste token", save: "Save",
      tokenFormat: "Token must be 64 hex characters", saveFailed: "Saving failed: ", tokenSaved: "Token saved",
      tokenMissing: "Token missing – in the terminal: node ppro.mjs token", connecting: "connecting…", error: "error",
      tokenMismatch: "Token does not match the bridge – paste it again", connected: "connected ✓",
      foreign: "foreign server rejected – retrying in 3 s", disconnected: "disconnected – retrying in 3 s",
      // sort plan in the panel
      project: "Project", source: "Source", newBin: "New bin", stays: "Stays in place", reason: "Reason",
      topLevel: "(top level)", withSubBins: " (with sub-bins)",
      result: (n, m) => `Result: ${n} clips in ${m} sub-bins`,
      planHead: (id, status, until) => `Sort plan ${id} · ${status}${until ? ` until ${until}` : ""}`,
      status: { open: "open", running: "running", applied: "applied", discarded: "discarded", expired: "expired", failed: "failed" },
      discard: "Discard", applyLabel: "Apply", applyN: (n) => `Apply: move ${n} clips`,
      readFirst: "The plan has only just appeared – please read it and click again",
      applied: (id) => `✓ plan ${id} applied`, notApplied: (id, why) => `✗ plan ${id}: ${why}`, discarded: (id) => `plan ${id} discarded`,
      // undo steps (Premiere's History panel)
      undoCreateBin: (name) => `Create bin ${name}`,
      undoSortBin: (name) => `Sort 1/3: bin ${name}`, undoSortSubBins: (n) => `Sort 2/3: ${n} sub-bins`,
      undoSortMove: (n) => `Sort 3/3: move ${n} clips`,
      undoRoughCut: (name, step) => `Rough cut ${name}: ${{ format: "format", place: "place", trim: "trim", move: "move", markers: "markers" }[step]}`,
      undoClipMarkers: (n) => `Clip markers (${n})`, undoColors: (what) => `${what}: colors`,
      // names a sort plan creates in the project
      sortedBy: { shoot_day: "Sorted by shoot day", media_type: "Sorted by media type", disk_folder: "Sorted by folder on disk" },
      sorted: "Sorted", kind: { video: "Video", audio: "Audio", still: "Photos" }, other: "Other",
      noDate: "no date", noFile: "no file", rootLevel: "top level",
    },
    de: {
      starting: "startet …", tokenPlaceholder: "Token einfügen", save: "Speichern",
      tokenFormat: "Der Token besteht aus 64 Hex-Zeichen", saveFailed: "Speichern fehlgeschlagen: ", tokenSaved: "Token gespeichert",
      tokenMissing: "Token fehlt – im Terminal: node ppro.mjs token", connecting: "verbinde …", error: "Fehler",
      tokenMismatch: "Token passt nicht zur Brücke – neu einfügen", connected: "verbunden ✓",
      foreign: "fremder Server abgewiesen – neuer Versuch in 3 s", disconnected: "getrennt – neuer Versuch in 3 s",
      project: "Projekt", source: "Quelle", newBin: "Neuer Ordner", stays: "Bleibt, wo er ist", reason: "Grund",
      topLevel: "(oberste Ebene)", withSubBins: " (mit Unterordnern)",
      result: (n, m) => `Ergebnis: ${n} Clips in ${m} Unterordnern`,
      planHead: (id, status, until) => `Sortier-Plan ${id} · ${status}${until ? ` bis ${until}` : ""}`,
      status: { open: "offen", running: "läuft", applied: "ausgeführt", discarded: "verworfen", expired: "verfallen", failed: "fehlgeschlagen" },
      discard: "Verwerfen", applyLabel: "Ausführen", applyN: (n) => `Ausführen: ${n} Clips verschieben`,
      readFirst: "Der Plan ist gerade erst erschienen – bitte lesen und noch einmal klicken",
      applied: (id) => `✓ Plan ${id} ausgeführt`, notApplied: (id, why) => `✗ Plan ${id}: ${why}`, discarded: (id) => `Plan ${id} verworfen`,
      undoCreateBin: (name) => `Ordner ${name} anlegen`,
      undoSortBin: (name) => `Sortieren 1/3: Ordner ${name}`, undoSortSubBins: (n) => `Sortieren 2/3: ${n} Unterordner`,
      undoSortMove: (n) => `Sortieren 3/3: ${n} Clips verschieben`,
      undoRoughCut: (name, step) => `Rohschnitt ${name}: ${{ format: "Format", place: "einsetzen", trim: "trimmen", move: "schieben", markers: "Marker" }[step]}`,
      undoClipMarkers: (n) => `Clip-Marker (${n})`, undoColors: (what) => `${what}: Farben`,
      sortedBy: { shoot_day: "Sortiert nach Drehtag", media_type: "Sortiert nach Medientyp", disk_folder: "Sortiert nach Ordner auf der Platte" },
      sorted: "Sortiert", kind: { video: "Video", audio: "Ton", still: "Fotos" }, other: "Sonstiges",
      noDate: "ohne Datum", noFile: "ohne Datei", rootLevel: "oberste Ebene",
    },
  };
  const LANGUAGES = Object.keys(TEXT);

  // Locale of Premiere or of the system ("de_DE", "de-AT", "de_DE.UTF-8") -> "de"; everything else -> "en"
  const pick = (locale) => (/^de([_.-]|$)/i.test(String(locale || "")) ? "de" : "en");
  const text = (lang) => TEXT[lang] || TEXT.en;

  const api = { LANGUAGES, pick, text };
  if (typeof globalThis !== "undefined") globalThis.BridgeLang = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
