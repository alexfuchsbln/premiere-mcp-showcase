// Claude Bridge – local server between Claude and the Premiere panel. No outgoing connections.
//   Unix socket HOME/bridge.sock   <- MCP server and ppro.mjs (folder 0700: this user only)
//     POST /cmd {cmd, args}          command to Premiere (token as Bearer, JSON, no Origin)
//     GET  /status                   is the panel connected?
//   WebSocket ws://127.0.0.1:8787   <- the panel authenticates (plugin/auth.js, mutual)
// Rules: docs/handbook.html, section "Security rules".
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import Auth from "../plugin/auth.js";
import Errors from "../plugin/errors.js";
import { HOME, PORT, ALLOWED, READ, loadToken, loadConfig, socketPath } from "./config.mjs";
import { denied, real, under, usableRoots, checkImportPaths, clientFolders, clientOf, projectsOf, projectPath } from "./access.mjs";
import { outputFolder, fileName, cleanUp, pack } from "./output.mjs";

const MAX_BODY = 1 << 20;   // 1 MB
const MAX_LOG = 1 << 20;    // rotate after that
const AUTH_TIMEOUT_MS = 5000;
const CMD_TIMEOUT_MS = 5 * 60 * 1000;
const DENY_LOG_MS = 10000;  // foreign handshake attempts: at most one log line per 10 s
const MAX_FRAME = 8 << 20;  // per message from the panel (clip_info with 200 clips stays far below)
const MAX_UNAUTH = 4;       // simultaneous connections without handshake – limits the memory strangers can take
const VERSION = JSON.parse(fs.readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;
// Version the panel names on handshake: only a version number, otherwise null (passed on via /status)
const panelVersion = (v) => (typeof v === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v) ? v : null);

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const mac = (token, msg) => crypto.createHmac("sha256", token).update(msg).digest("hex");

// Start a server; errors (e.g. port taken) as a rejected promise
const listen = (srv, where) => new Promise((ok, fail) => { srv.once("error", fail); srv.listen(...where, ok); });

// H.264 preset from the newest installed Premiere version (macOS; live 2026-11-22) or null
export function h264Preset(apps = "/Applications") {
  let dirs;
  try { dirs = fs.readdirSync(apps).filter((d) => d.startsWith("Adobe Premiere Pro")).sort().reverse(); } catch { return null; }
  for (const d of dirs) {
    const f = path.join(apps, d, `${d}.app`, "Contents", "Settings", "Frame.io", "EncoderPresets", "shareforreview-h264.epr");
    if (fs.existsSync(f)) return f;
  }
  return null;
}

// HTTP status per error code of the bridge
const STATUS = { INVALID_ARGUMENT: 400, DENIED: 403, NOT_FOUND: 404, ALREADY_EXISTS: 409, NOT_READY: 503, UNSUPPORTED: 501, PARTIAL: 500 };

// evalDir: eval mode – write commands only if the active project lies in this folder (checked per command);
// clients are then only the sub-folders of evalDir/clients (the real ones do not count)
// importRoots: fixed import roots instead of config.json (eval mode, simulation)
// exportPreset: export preset (.epr) for rendering – default: the H.264 preset Premiere ships with (macOS)
// cmdTimeoutMs: how long a caller waits for Premiere (then TIMEOUT; the queue keeps waiting, see ask)
export async function startBridge({ home = HOME, port = PORT, logFile = path.join(home, "bridge.log"), quiet = false, evalDir = null, importRoots = null,
                                    exportPreset = h264Preset(), cmdTimeoutMs = CMD_TIMEOUT_MS } = {}) {
  let token = loadToken(home, { create: true });
  if (fs.statSync(home).mode & 0o077) throw new Error(`${home} is accessible to others – please run: chmod 700 "${home}"`);
  const sock = socketPath(home);
  if (Buffer.byteLength(sock) > 103) throw new Error(`socket path too long (macOS: at most 103 bytes): ${sock} – choose a shorter PPRO_BRIDGE_HOME`);
  const evalReal = evalDir ? fs.realpathSync.native(evalDir) : null;
  // Client folders {name: folder} – read again per request (changes at the terminal apply at once).
  // Eval mode: only the sub-folders of evalDir/clients, and only what resolves inside it (no link pointing outside)
  function clients() {
    if (!evalReal) return clientFolders(loadConfig(home).clients).ok;
    const dir = path.join(evalReal, "clients");
    const list = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()) : [];
    const ok = clientFolders(Object.fromEntries(list.map((d) => [d.name, path.join(dir, d.name)]))).ok;
    return Object.fromEntries(Object.entries(ok).filter(([, d]) => under(d, evalReal)));
  }
  const globalRoots = () => importRoots || loadConfig(home).importRoots;
  const OUTPUT = ["export_sequence", "export_xml", "package"];
  const XML = { fcpxml: "xml", otio: "otio" }; // type -> extension
  // Arguments whose paths the bridge determines: import (import roots of the active project: in a client project only
  // the client folder, otherwise the global ones without client folders), open/create project, output (only in client
  // projects, new folder). -> {args, output: {folder, clientDir, others}?}
  async function resolvePaths(cmd, args, project) {
    if (cmd === "import_files") {
      const ok = clients(), k = clientOf(await project(), ok);
      return { args: { ...args, paths: k ? checkImportPaths(args.paths, [ok[k]]) : checkImportPaths(args.paths, globalRoots(), Object.values(ok)) } };
    }
    if (cmd === "open_project" || cmd === "create_project") return { args: { path: projectPath(clients(), args.client, args.name, cmd === "create_project") } };
    if (!OUTPUT.includes(cmd)) return { args };
    if (cmd === "export_xml" && !Object.hasOwn(XML, args.type)) throw Errors.error("INVALID_ARGUMENT", "type: fcpxml or otio");
    if (cmd !== "package" && typeof args.sequence !== "string") throw Errors.error("INVALID_ARGUMENT", "sequence missing (name of the timeline)");
    const ok = clients(), k = clientOf(await project(), ok);
    if (!k) throw denied("output only in client projects – the active project is in no client folder");
    const preset = cmd === "export_sequence" && exportPreset && fs.existsSync(exportPreset) ? exportPreset : null;
    if (cmd === "export_sequence" && !preset) throw Errors.error("UNSUPPORTED", "no export preset found (Premiere's H.264 preset under /Applications)");
    const folder = outputFolder(ok[k]);
    const out = cmd === "package" ? {} : { sequence: args.sequence, ...(args.type && { type: args.type }), path: path.join(folder, fileName(args.sequence, cmd === "export_xml" ? XML[args.type] : "mp4")) };
    if (preset) out.preset = preset;
    return { args: out, output: { folder, clientDir: ok[k], others: Object.values(ok).filter((d) => d !== ok[k]) } };
  }
  let panel = null;
  let hello = null;
  let nextId = 1;
  const pending = new Map(); // id -> {ws, done}
  let queue = Promise.resolve();
  const oneAtATime = (fn) => (queue = queue.then(fn, fn)); // one command after the other, also after an error

  function log(entry) {
    const line = JSON.stringify({ t: new Date().toISOString(), ...entry });
    if (!quiet) console.log(line);
    try {
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > MAX_LOG) fs.renameSync(logFile, logFile + ".1");
      fs.appendFileSync(logFile, line + "\n", { mode: 0o600 });
    } catch (e) { if (!quiet) console.error("Log:", e.message); }
  }
  const short = (o) => { const s = JSON.stringify(o); return s.length > 500 ? s.slice(0, 500) + "…" : s; };

  // Token read again per request, handshake and place in the queue: after `ppro.mjs token-rotate` the old one stops
  // working at once, a panel authenticated with it is disconnected (4003: it asks for the new one; if it does not
  // answer, hard after 1 s). File missing or broken → null, everything rejected.
  function currentToken() {
    let t = null;
    try { t = loadToken(home); } catch { /* fail closed */ }
    if (t !== token) {
      token = t;
      log({ ev: "token", changed: true, valid: !!t });
      if (panel) {
        const old = panel;
        old.close(4003, "token changed");
        setTimeout(() => old.terminate(), 1000).unref();
        panel = null; hello = null;
      }
    }
    return token;
  }

  // Any local process can connect to port 8787: log its rejections throttled,
  // so that nobody can rotate the log away
  let denyQuietUntil = 0, denySkipped = 0;
  function logPanelDeny(entry) {
    const now = Date.now();
    if (now < denyQuietUntil) { denySkipped++; return; }
    log({ ev: "panel-deny", ...entry, ...(denySkipped ? { skipped: denySkipped } : {}) });
    denySkipped = 0;
    denyQuietUntil = now + DENY_LOG_MS;
  }

  // Command to the panel. reply: the answer, or TIMEOUT after timeoutMs. done: only when the panel has really
  // answered or is disconnected – the queue waits that long, also after a timeout
  // (otherwise the next command would run in Premiere next to the old one, e.g. next to a long render)
  function ask(ws, cmd, args, timeoutMs) {
    if (ws.readyState !== ws.OPEN) { const r = Promise.resolve({ ok: false, error: "panel disconnected", code: "NOT_READY" }); return { reply: r, done: r }; }
    const id = nextId++;
    let finish;
    const done = new Promise((r) => (finish = r));
    pending.set(id, { ws, done: finish });
    ws.send(JSON.stringify({ id, cmd, args }));
    let t;
    const timeout = new Promise((r) => { t = setTimeout(() => r({ ok: false, error: "timeout – Premiere may still be working; check first, do not repeat", code: "TIMEOUT" }), timeoutMs); });
    done.then(() => clearTimeout(t));
    return { reply: Promise.race([done, timeout]), done };
  }

  const send = (res, code, obj) => {
    res.writeHead(code, { "content-type": "application/json; charset=utf-8", connection: "close" });
    res.end(JSON.stringify(obj));
  };

  async function handle(req, res) {
    // Every error reply carries a code (plugin/errors.js)
    const fail = (status, code, error) => send(res, status, { ok: false, error, code });
    const deny = (status, error, extra = {}) => {
      log({ ev: "deny", error, ...extra });
      fail(status, status === 413 ? "INVALID_ARGUMENT" : "DENIED", error);
    };

    // Reject browsers and strangers before the body is read. No browser reaches the Unix socket – this check is
    // extra protection in case the bridge ever runs on a network port again.
    // (Only browsers set Sec-Fetch-Site; our client sends Host "localhost".)
    if (req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined)
      return deny(403, "browser requests not allowed");
    if (req.headers.host !== "localhost") return deny(403, "host not allowed");
    const auth = req.headers.authorization || "";
    const t = currentToken();
    if (!t || !auth.startsWith("Bearer ") || !safeEqual(auth.slice(7), t)) return deny(403, "token missing or wrong");

    if (req.method === "GET" && req.url === "/status") return send(res, 200, { panel: !!panel, hello, evalDir: evalReal, version: VERSION });
    if (req.method !== "POST" || req.url !== "/cmd") return fail(404, "NOT_FOUND", "not found");
    if (!/^application\/json\s*(;|$)/i.test(req.headers["content-type"] || ""))
      return deny(403, "Content-Type must be application/json");

    if (Number(req.headers["content-length"] || 0) > MAX_BODY) return deny(413, "request too large");
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) return deny(413, "request too large");
      chunks.push(c);
    }
    let msg;
    try { msg = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return fail(400, "INVALID_ARGUMENT", "invalid json"); }
    const cmd = msg && msg.cmd;
    let args = (msg && msg.args) || {};
    if (!ALLOWED.includes(cmd)) return deny(403, `command not on the allowlist: ${cmd}`, { cmd });
    if (typeof args !== "object" || Array.isArray(args)) return fail(400, "INVALID_ARGUMENT", "args must be an object");
    // Pre-check without the panel: an import path outside all possible import roots is rejected at once
    // (which of them applies depends on the active project – resolvePaths checks that in the queue)
    try {
      if (cmd === "import_files") checkImportPaths(args.paths, [...globalRoots(), ...Object.values(clients())]);
    } catch (e) {
      if (e.code === "DENIED") return deny(403, e.message, { cmd });
      if (STATUS[e.code]) return fail(STATUS[e.code], e.code, e.message);
      throw e;
    }
    // One after the other to the panel: in parallel the commands would run in Premiere at the same time (e.g. duplicate
    // bins), and the project could switch between eval check and command
    return oneAtATime(async () => {
      if (req.socket.destroyed) return log({ ev: "cmd", cmd, aborted: true }); // caller gone while it waited
      if (currentToken() !== t) return deny(403, "token changed while the request was waiting", { cmd });
      if (!panel) return fail(503, "NOT_READY", "Premiere panel not connected (Window > UXP Plugins > Claude Bridge)");
      const ws = panel;
      const waiting = []; // replies the queue still waits for (after TIMEOUT)
      const query = async (c, a, ms) => { const { reply, done } = ask(ws, c, a, ms); waiting.push(done); return reply; };
      try {
        // active project (path or null) – only asked when a check needs it; if the panel cannot name it,
        // NOT_READY (never "no project": then the global import roots would apply)
        let active;
        const project = async () => {
          if (active === undefined) {
            const st = await query("status", {}, 10000);
            if (!st.ok) throw Errors.error("NOT_READY", `active project unknown – Premiere does not answer (${st.error})`);
            const p = st.result && st.result.project && st.result.project.path;
            active = typeof p === "string" && path.isAbsolute(p) ? p : null;
          }
          return active;
        };
        if (evalReal && !READ.includes(cmd)) {
          const rp = (await project()) && real(active);
          if (!rp || !under(rp, evalReal)) throw denied(`eval lock: active project is not in ${evalReal} (${active || "none"})`);
        }
        let output;
        ({ args, output } = await resolvePaths(cmd, args, project));
        await respond(cmd, args, output, query);
      } catch (e) {
        if (e.code === "DENIED") return deny(403, e.message, { cmd });
        if (STATUS[e.code]) return fail(STATUS[e.code], e.code, e.message);
        throw e;
      } finally {
        await Promise.all(waiting); // only when Premiere is really done does the next command come
      }
    });

    // Command to the panel, complete the result (output: file; package: copy; status: client), send the reply
    async function respond(cmd, args, output, query) {
      const t0 = Date.now();
      const r = await query(cmd, args, cmdTimeoutMs);
      log({ ev: "cmd", cmd, args: short(args), ok: !!r.ok, ms: Date.now() - t0, ...(r.ok ? {} : { error: r.error }) });
      if (output && !r.ok && r.code !== "TIMEOUT") cleanUp(output.folder); // failed: no empty folder remains
      if (r.ok && cmd === "package") {
        try { r.result = await pack(output.folder, r.result.path, r.result.media, output.clientDir, globalRoots(), output.others); }
        catch (e) {
          cleanUp(output.folder);
          if (e.code === "DENIED") throw e;
          throw Errors.error("PARTIAL", `package in ${output.folder} incomplete: ${e.message}`);
        }
      }
      if (r.ok && output && cmd !== "package") r.result = { ...r.result, file: args.path };
      // Status: plus the client of the active project with its projects – never other clients (GDPR, data
      // minimisation: everything here goes to the language model). Switching works with client and name the user gives.
      if (r.ok && cmd === "status") {
        const ok = clients(), k = clientOf(r.result && r.result.project && r.result.project.path, ok);
        r.result = { ...r.result, client: k, clients: k ? [{ name: k, projects: projectsOf(ok[k]) }] : [] };
      }
      if (r.ok) return send(res, 200, { ok: true, result: r.result });
      fail(500, Object.hasOwn(Errors.CODES, r.code) ? r.code : "PREMIERE_ERROR", r.error);
    }
  }

  // Commands: only over the socket. An error answers the one request, the bridge keeps running.
  const server = http.createServer((req, res) => handle(req, res).catch((e) => {
    log({ ev: "error", error: String((e && e.message) || e) });
    if (!res.headersSent) send(res, 500, { ok: false, error: `error in the bridge: ${(e && e.message) || e}`, code: "BRIDGE_ERROR" });
    else res.destroy();
  }));

  // Panel: only WebSocket on 127.0.0.1; plain HTTP requests to this port do not exist
  const wsServer = http.createServer((req, res) => send(res, 404, { ok: false, error: "not found", code: "NOT_FOUND" }));
  let actualPort = port;
  const hostOk = (h) => h === `127.0.0.1:${actualPort}` || h === `localhost:${actualPort}`;
  // Rejected already when connecting: foreign host, web pages (Origin; the panel sends none or file://),
  // more than MAX_UNAUTH connections without handshake
  let unauth = 0;
  const verifyClient = ({ req }) => hostOk(req.headers.host) && [undefined, "file://"].includes(req.headers.origin) && unauth < MAX_UNAUTH;
  const wss = new WebSocketServer({ server: wsServer, maxPayload: MAX_FRAME, verifyClient });
  wss.on("error", () => {}); // listen() below reports start errors
  wss.on("connection", (ws, req) => {
    const challenge = crypto.randomBytes(16).toString("hex");
    let authed = false;
    unauth++;
    const origin = req.headers.origin;
    // Before the handshake: send the reason (the panel recognises 4003 = wrong token), then disconnect hard –
    // a peer that does not answer the close would otherwise keep its place for another 30 s
    const drop = (code, reason) => { ws.close(code, reason); setTimeout(() => ws.terminate(), 1000).unref(); };
    const timer = setTimeout(() => { if (!authed) { logPanelDeny({ error: "no handshake", origin }); drop(4001, "auth timeout"); } }, AUTH_TIMEOUT_MS);
    ws.send(JSON.stringify({ type: "challenge", nonce: challenge }));

    // Protocol errors (too large, broken frame): disconnect only this connection
    ws.on("error", (e) => {
      if (authed) log({ ev: "panel", error: e.message }); else logPanelDeny({ error: e.message, origin });
      ws.terminate();
    });

    ws.on("message", (data) => {
      let m;
      try { m = JSON.parse(data.toString()); } catch { m = null; } // before the handshake: disconnect at once (below)
      if (!authed) {
        const okNonce = m && typeof m.nonce === "string" && m.nonce.length >= 16 && m.nonce.length <= 128;
        const t = currentToken();
        if (t && m && m.hello && okNonce && safeEqual(m.mac, mac(t, Auth.panelMsg(actualPort, challenge, m.nonce)))) {
          authed = true;
          unauth--;
          clearTimeout(timer);
          if (panel && panel !== ws) panel.close(4000, "replaced");
          panel = ws;
          hello = { hello: m.hello, commands: m.commands, version: panelVersion(m.version) };
          ws.send(JSON.stringify({ type: "welcome", mac: mac(t, Auth.bridgeMsg(actualPort, m.nonce, challenge)) }));
          log({ ev: "panel", connected: true, origin });
        } else {
          clearTimeout(timer);
          logPanelDeny({ error: "handshake wrong", origin });
          drop(4003, "auth failed");
        }
        return;
      }
      const p = pending.get(m && m.id);
      if (p && p.ws === ws) { pending.delete(m.id); p.done(m); }
    });

    ws.on("close", () => {
      clearTimeout(timer);
      if (!authed) unauth--;
      if (panel === ws) { panel = null; hello = null; log({ ev: "panel", connected: false }); }
      for (const [id, p] of pending) if (p.ws === ws) { pending.delete(id); p.done({ ok: false, error: "panel disconnected", code: "NOT_READY" }); }
    });
  });

  // First the port (taken = a bridge is already running), then the socket (a leftover of it is then orphaned)
  try { await listen(wsServer, [port, "127.0.0.1"]); }
  catch (e) { throw new Error(e.code === "EADDRINUSE" ? `port ${port} is taken – is the bridge already running?` : e.message, { cause: e }); }
  actualPort = wsServer.address().port;
  fs.rmSync(sock, { force: true });
  await listen(server, [sock]);
  fs.chmodSync(sock, 0o600);
  if (!quiet) console.log(`Claude Bridge running: socket ${sock}, panel ws://127.0.0.1:${actualPort}`);
  return {
    port: actualPort,
    close: async () => {
      for (const c of wss.clients) c.terminate();
      wss.close();
      await Promise.all([server, wsServer].map((s) => new Promise((r) => s.close(() => r()))));
      fs.rmSync(sock, { force: true });
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  try {
    const i = process.argv.indexOf("--eval");
    const evalDir = i > 0 ? process.argv[i + 1] : null;
    if (i > 0 && !evalDir) throw new Error("--eval needs a folder, e.g. --eval ../evals/work");
    // Eval mode: import only from the repo's test material, your own import roots do not count
    const importRoots = evalDir ? [path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "evals", "fixture", "media")] : null;
    const roots = usableRoots(importRoots || loadConfig().importRoots);
    if (evalDir) console.log(`Eval mode: writing only in projects under ${fs.realpathSync.native(evalDir)}, import only from ${importRoots[0]} (test clients in clients/: only their folder)`);
    if (roots.ignored.length) console.log(`Note: missing or not allowed, ignored: ${roots.ignored.join(", ")}`);
    if (!roots.ok.length) console.log("Note: no folder allowed – import locked");
    const b = await startBridge({ evalDir, importRoots });
    for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => b.close().then(() => process.exit(0)));
  } catch (e) {
    console.error(`Bridge not started: ${e.message}`);
    process.exit(1);
  }
}
