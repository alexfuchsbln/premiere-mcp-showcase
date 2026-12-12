// Claude Bridge – UXP panel for Premiere Pro (>= 25.6): connection to the local bridge.
// The panel authenticates (auth.js), only then accepts commands and runs only those on the allowlist.
// Modules (order in index.html): auth.js, allowed.js, errors.js, lang.js, plan.js, timeline.js (also in Node) · project.js, clips.js,
// plan-panel.js, commands.js, index.js (UXP only).
const BRIDGE_PORT = 8787;
const BRIDGE_URL = `ws://127.0.0.1:${BRIDGE_PORT}`;
const TOKEN_KEY = "claudeBridgeToken";
// Version from manifest.json (UXP knows it); shown in every status line and sent to the bridge on handshake (ppro.mjs ping)
const VERSION = (() => { try { return require("uxp").versions.plugin || ""; } catch (e) { return ""; } })();
const NAME = VERSION ? `Claude Bridge ${VERSION}` : "Claude Bridge";
// Texts in Premiere's UI language ("de_DE" -> German, everything else English); also for undo steps and the plan view
const LANG = BridgeLang.pick((() => { try { return require("uxp").host.uiLocale; } catch (e) { return ""; } })());
const T = BridgeLang.text(LANG);
document.documentElement.lang = LANG;
const stateEl = document.getElementById("state");
const logEl = document.getElementById("log");
const authEl = document.getElementById("auth");
const tokenEl = document.getElementById("token");
stateEl.textContent = `${NAME}: ${T.starting}`;
tokenEl.placeholder = T.tokenPlaceholder;
document.getElementById("saveToken").textContent = T.save;
document.getElementById("planDiscard").textContent = T.discard;
document.getElementById("planApply").textContent = T.applyLabel;
let ws = null;
let retry = null;

function log(msg) {
  const line = `${new Date().toLocaleTimeString("en-GB")}  ${msg}\n`;
  logEl.textContent = (line + logEl.textContent).slice(0, 4000);
}

function getToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ""; } catch (e) { return ""; }
}

function askToken(why) {
  stateEl.textContent = `${NAME}: ${why}`;
  authEl.style.display = "block";
}

document.getElementById("saveToken").addEventListener("click", () => {
  const t = (tokenEl.value || "").trim();
  if (!/^[0-9a-f]{64}$/.test(t)) { log(T.tokenFormat); return; }
  try { localStorage.setItem(TOKEN_KEY, t); } catch (e) { log(T.saveFailed + e); return; }
  tokenEl.value = "";
  authEl.style.display = "none";
  log(T.tokenSaved);
  if (ws) ws.close();
  connect();
});

function connect() {
  clearTimeout(retry);
  const token = getToken();
  if (!token) return askToken(T.tokenMissing);
  stateEl.textContent = `${NAME}: ${T.connecting}`;
  let sock;
  try {
    sock = ws = new WebSocket(BRIDGE_URL);
  } catch (e) {
    stateEl.textContent = `${NAME}: ${T.error} ${e}`;
    retry = setTimeout(connect, 3000);
    return;
  }
  const hs = BridgeAuth.clientHandshake(token, { hello: "premiere", commands: BridgeAllowed, version: VERSION }, BRIDGE_PORT);
  let denied = false;

  sock.onclose = (ev) => {
    if (ws !== sock) return;
    if (ev && ev.code === 4003) return askToken(T.tokenMismatch);
    stateEl.textContent = `${NAME}: ${denied ? T.foreign : T.disconnected}`;
    retry = setTimeout(connect, 3000);
  };
  sock.onerror = () => {};
  sock.onmessage = async (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (!hs.authed) {
      const r = hs.handle(msg);
      if (r.reply) sock.send(JSON.stringify(r.reply));
      else if (r.authed) stateEl.textContent = `${NAME}: ${T.connected}`;
      else { denied = true; log("✗ " + r.error); sock.close(); }
      return;
    }
    let reply;
    try {
      if (!BridgeAllowed.includes(msg.cmd)) throw BridgeErrors.error("DENIED", `command not on the allowlist: ${msg.cmd}`);
      log(`▶ ${msg.cmd}`);
      reply = { id: msg.id, ok: true, result: await commands[msg.cmd](msg.args || {}) };
      log(`✓ ${msg.cmd}`);
    } catch (e) {
      reply = { id: msg.id, ok: false, ...BridgeErrors.toReply(e) };
      log(`✗ ${msg.cmd}: ${reply.error}`);
    }
    sock.send(JSON.stringify(reply));
  };
}

connect();
