// Shared settings for bridge, MCP server and ppro.mjs.
// Token, configuration and the bridge's socket live outside the repo in HOME
// (default ~/.config/claude-premiere-bridge, folder 0700).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import ALLOWED from "../plugin/allowed.js";

export const HOME = process.env.PPRO_BRIDGE_HOME || path.join(os.homedir(), ".config", "claude-premiere-bridge");
export const PORT = Number(process.env.PPRO_BRIDGE_PORT || 8787); // only for the panel (WebSocket)

// Commands the bridge accepts – the same list as in the panel (plugin/allowed.js)
export { ALLOWED };

// Commands that only read. Everything else counts as writing (eval lock) – so a new command is
// locked until it is deliberately listed here.
export const READ = ["status", "tree", "list", "sequences", "clip_info", "markers", "sequence_items", "plan_status"];
export const WRITE = ALLOWED.filter((c) => !READ.includes(c));

// Commands that only propose: the project changes only after the click in the panel
export const PROPOSE = ["plan_sort"];

// Unix socket of the bridge for MCP server and ppro.mjs – reachable only for this user
export const socketPath = (home = HOME) => path.join(home, "bridge.sock");

// Read the token; with create=true create it on first start (newToken).
export function loadToken(home = HOME, { create = false } = {}) {
  const file = path.join(home, "token");
  try {
    const st = fs.statSync(file);
    if (st.mode & 0o077) throw new Error(`${file} is readable by others – please run: chmod 600 "${file}"`);
    const token = fs.readFileSync(file, "utf8").trim();
    if (!/^[0-9a-f]{64}$/.test(token)) throw new Error(`${file} does not contain a valid token – delete the file, the bridge creates a new one`);
    return token;
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    if (!create) throw new Error(`no token in ${file} – start the bridge once (node bridge.mjs) or create a new one (node ppro.mjs token-rotate)`, { cause: e });
  }
  return newToken(home);
}

// New token (32 bytes, file 0600) – on first start and for ppro.mjs token-rotate: the old one stops working at once,
// the bridge reads the token per request. Written under another name first, then renamed – nobody reads half a file.
export function newToken(home = HOME) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const token = crypto.randomBytes(32).toString("hex");
  const tmp = path.join(home, `token.${crypto.randomBytes(4).toString("hex")}`);
  try {
    fs.writeFileSync(tmp, token + "\n", { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, path.join(home, "token"));
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  return token;
}

// config.json: { "importRoots": ["/path/to/project", "/Volumes/Media"], "clients": { "Name": "/path/client" } }
// Import only from these folders (for client projects only from their folder). If the file is missing, it is created
// empty (= no import allowed). The old German key "kunden" is rejected: rename it by hand, nothing is guessed.
export function loadConfig(home = HOME) {
  const file = path.join(home, "config.json");
  if (!fs.existsSync(file)) {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify({ importRoots: [] }, null, 2) + "\n", { mode: 0o600 });
  }
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { throw new Error(`${file} is not valid JSON: ${e.message}`, { cause: e }); }
  if (cfg && Object.hasOwn(cfg, "kunden")) throw new Error(`${file} uses the old key "kunden" – rename it to "clients" (the content stays the same)`);
  const clients = cfg?.clients && typeof cfg.clients === "object" && !Array.isArray(cfg.clients) ? cfg.clients : {};
  return { importRoots: Array.isArray(cfg?.importRoots) ? cfg.importRoots : [], clients };
}

// Request to the bridge over its socket -> {status, ...reply}. body = POST, otherwise GET.
function request(p, body, home) {
  const data = body === undefined ? null : JSON.stringify(body);
  const headers = { authorization: `Bearer ${loadToken(home)}`, ...(data ? { "content-type": "application/json" } : {}) };
  return new Promise((resolve, reject) => {
    const r = http.request({ socketPath: socketPath(home), path: p, method: data ? "POST" : "GET", headers }, (res) => {
      let s = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (s += c));
      res.on("end", () => { try { resolve({ status: res.statusCode, ...JSON.parse(s) }); } catch (e) { reject(e); } });
    });
    r.on("error", reject);
    r.end(data);
  });
}

// Command to Premiere -> {status, ok, result, error}
export const bridgeCmd = (cmd, args = {}, home = HOME) => request("/cmd", { cmd, args }, home);
// Is the panel connected? -> {status, panel, hello (with the panel's version), evalDir, version (of the bridge)}
export const bridgeStatus = (home = HOME) => request("/status", undefined, home);
// Only the result; throws on error (eval scripts)
export async function bridgeResult(cmd, args = {}, home = HOME) {
  const j = await bridgeCmd(cmd, args, home);
  if (!j.ok) throw new Error(`${cmd}: ${j.error}`);
  return j.result;
}
