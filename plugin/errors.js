// Errors with a fixed code (tool contract): programs without a language model decide by the code, people read
// the text. New codes only with a new contract version (server/contract.json).
// Runs in the UXP panel (via <script>, sets globalThis.BridgeErrors) and in Node (require).
(function () {
  const CODES = {
    INVALID_ARGUMENT: "argument missing or invalid (name, times, IDs …)",
    NOT_FOUND: "bin, timeline, clip or plan does not exist",
    ALREADY_EXISTS: "name is already taken",
    CONFLICT: "state does not fit (plan open, project switched, name ambiguous)",
    DENIED: "not allowed (allowlist, import root, eval lock, token, browser)",
    NOT_READY: "precondition missing (no project open, Project panel closed, panel or bridge not connected)",
    TIMEOUT: "no answer in time – check first, do not repeat",
    PARTIAL: "partly done – the message names what was created",
    UNSUPPORTED: "this Premiere version does not offer the function",
    PREMIERE_ERROR: "Premiere rejected the action, or an unexpected error in the panel",
    BRIDGE_ERROR: "unexpected error in the bridge",
  };

  // Error with a code; an unknown code is a programming error
  function error(code, text) {
    if (!Object.prototype.hasOwnProperty.call(CODES, code)) throw new Error(`unknown error code: ${code}`);
    const e = new Error(text);
    e.code = code;
    return e;
  }

  // Reply to the bridge: text + code; without a known code it was an unexpected error (mostly from Premiere)
  const toReply = (e) => ({ error: String((e && e.message) || e),
                            code: e && Object.prototype.hasOwnProperty.call(CODES, e.code) ? e.code : "PREMIERE_ERROR" });

  // A list from Premiere without gaps. Premiere can return an empty entry for a moment (once live on 2026-12-12, not
  // reproducible) – reject, do not skip: the gap could hide a name that is already taken.
  function complete(list) {
    if (list.some((x) => !x)) throw error("NOT_READY", "Premiere returned an incomplete list – try again");
    return list;
  }

  const api = { CODES, error, toReply, complete };
  if (typeof globalThis !== "undefined") globalThis.BridgeErrors = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
