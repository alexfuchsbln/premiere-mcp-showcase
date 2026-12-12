// Texts of the command line for people (ppro.mjs, session.mjs): German if the system language is German
// (LC_ALL, else LC_MESSAGES, else LANG – as POSIX reads them), otherwise English. Confirmation accepts "yes" and "ja" in both.
// What the language model reads (tool results, error messages of the bridge) stays English – so do errors of the checks
// ppro.mjs shares with the bridge (access.mjs, config.mjs).
import Lang from "../plugin/lang.js";

const TEXT = {
  en: {
    usage: "Usage: node ppro.mjs ping | roots | allow <dir> | revoke <dir> | clients | client <name> <dir> | " +
      "client-revoke <name> | token | token-rotate | <command> ['<json-args>']",
    terminalOnly: (cmd) => `${cmd} only works in a terminal – not through Claude or a script`,
    confirm: (question) => `${question} Type "yes" to confirm: `,
    cancelled: "Cancelled – nothing changed",
    tokenCopied: "Token in the clipboard – paste it in the panel and save. Cleared in 30 s …\n" +
      "(A clipboard history, if set up, may keep it longer.)",
    clipboardCleared: "Clipboard cleared.",
    rotateQuestion: "Create a new token? The old one stops working at once, the panel must be paired again.",
    rotated: "New token in effect. Pair the panel again: node ppro.mjs token and paste it in the panel.",
    evalNote: (dir) => `Note: bridge in eval mode (${dir}) – import right now only from evals/fixture/media (test clients: their folder), ` +
      "this list counts only after a restart without --eval",
    noRoots: "no folders allowed – import locked",
    rootsLegend: "✗ = missing or blocked, does not count",
    usageDir: (cmd) => `Usage: node ppro.mjs ${cmd} <dir>`,
    allowQuestion: (dir) => `Allow folder ${dir} for import?`,
    revokeQuestion: (dir) => `Revoke the import root ${dir}?`,
    noClients: "no client folders allowed",
    clientsLegend: "✗ = missing, blocked, overlapping or invalid name – does not count",
    usageClient: "Usage: node ppro.mjs client <name> <dir>",
    usageClientRevoke: "Usage: node ppro.mjs client-revoke <name>",
    clientQuestion: (dir, name) => `Allow folder ${dir} for client "${name}" (projects and import only inside it)?`,
    clientRevokeQuestion: (name) => `Revoke the client folder of "${name}"?`,
    badJson: (arg) => `arguments are not valid JSON: ${arg}`,
    versionNote: (panel, bridge) => `Note: panel ${panel ?? "without version"}, bridge ${bridge ?? "without version (old – restart it)"} – ` +
      "reload the plugin or the bridge",
    unreachable: "Bridge not reachable:",
    // session.mjs
    sessionUsage: "Usage: node session.mjs [--codex]",
    sessionClaude: "Operator session: Claude has only the Premiere tools – no shell, no files.",
    sessionCodex: (model) => `Operator session: Codex (${model}) has only the Premiere tools – no shell, no files. End: empty line or Ctrl-D.`,
    codexWorking: "Codex is working …",
    nextRequest: "Next request – or Enter on an empty line to finish.",
    violated: (what) => `Lockdown violated: ${what} – session ended.`,
    noResult: (code, why) => `No result (exit ${code}): ${why}`,
    claudeNotStarted: (why) => `Claude Code not started: ${why}`,
  },
  de: {
    usage: "Aufruf: node ppro.mjs ping | roots | allow <ordner> | revoke <ordner> | clients | client <name> <ordner> | " +
      "client-revoke <name> | token | token-rotate | <befehl> ['<json-argumente>']",
    terminalOnly: (cmd) => `${cmd} geht nur im Terminal – nicht über Claude oder ein Skript`,
    confirm: (question) => `${question} Zum Bestätigen „ja“ tippen: `,
    cancelled: "Abgebrochen – nichts geändert",
    tokenCopied: "Token in der Zwischenablage – im Panel einfügen und speichern. Wird in 30 s geleert …\n" +
      "(Ein Verlauf der Zwischenablage, falls eingerichtet, behält ihn womöglich länger.)",
    clipboardCleared: "Zwischenablage geleert.",
    rotateQuestion: "Neuen Token anlegen? Der alte gilt sofort nicht mehr, das Panel muss neu gekoppelt werden.",
    rotated: "Neuer Token gilt. Panel neu koppeln: node ppro.mjs token und im Panel einfügen.",
    evalNote: (dir) => `Hinweis: Brücke im Eval-Modus (${dir}) – Import gerade nur aus evals/fixture/media (Testkunden: ihr Ordner), ` +
      "diese Liste gilt erst nach einem Neustart ohne --eval",
    noRoots: "keine Ordner freigegeben – Import gesperrt",
    rootsLegend: "✗ = fehlt oder gesperrt, zählt nicht",
    usageDir: (cmd) => `Aufruf: node ppro.mjs ${cmd} <ordner>`,
    allowQuestion: (dir) => `Ordner ${dir} für den Import freigeben?`,
    revokeQuestion: (dir) => `Import-Freigabe ${dir} entziehen?`,
    noClients: "keine Kundenordner freigegeben",
    clientsLegend: "✗ = fehlt, gesperrt, überlappt oder ungültiger Name – zählt nicht",
    usageClient: "Aufruf: node ppro.mjs client <name> <ordner>",
    usageClientRevoke: "Aufruf: node ppro.mjs client-revoke <name>",
    clientQuestion: (dir, name) => `Ordner ${dir} für den Kunden „${name}“ freigeben (Projekte und Import nur darin)?`,
    clientRevokeQuestion: (name) => `Kundenordner von „${name}“ entziehen?`,
    badJson: (arg) => `Argumente sind kein gültiges JSON: ${arg}`,
    versionNote: (panel, bridge) => `Hinweis: Panel ${panel ?? "ohne Version"}, Brücke ${bridge ?? "ohne Version (alt – neu starten)"} – ` +
      "Plugin oder Brücke neu laden",
    unreachable: "Brücke nicht erreichbar:",
    sessionUsage: "Aufruf: node session.mjs [--codex]",
    sessionClaude: "Bedien-Sitzung: Claude hat nur die Premiere-Werkzeuge – keine Shell, keine Dateien.",
    sessionCodex: (model) => `Bedien-Sitzung: Codex (${model}) hat nur die Premiere-Werkzeuge – keine Shell, keine Dateien. Ende: leere Zeile oder Strg-D.`,
    codexWorking: "Codex arbeitet …",
    nextRequest: "Nächster Auftrag – oder Enter auf leerer Zeile zum Beenden.",
    violated: (what) => `Abschottung verletzt: ${what} – Sitzung beendet.`,
    noResult: (code, why) => `Kein Ergebnis (Exit ${code}): ${why}`,
    claudeNotStarted: (why) => `Claude Code nicht gestartet: ${why}`,
  },
};

export const T = TEXT[Lang.pick(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG)];
// for the test: both languages know the same texts
export const keys = (l) => Object.keys(TEXT[l]);
