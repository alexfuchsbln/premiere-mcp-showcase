#!/usr/bin/env node
// Command line for the bridge:  node ppro.mjs <command> ['<json-args>']
//   node ppro.mjs ping                      bridge there? panel connected? same version?
//   node ppro.mjs tree '{"path":"footage","depth":2}'   (only the commands from plugin/allowed.js)
//   node ppro.mjs roots                     show import roots
//   node ppro.mjs allow <dir>               allow a folder for import (revoke <dir>: take it back)
//   node ppro.mjs token                     token for the panel to the clipboard (30 s)
//   node ppro.mjs token-rotate              new token: the old one stops working at once, the panel pairs again
//   node ppro.mjs clients                   show client folders
//   node ppro.mjs client <name> <dir>       allow a client folder (client-revoke <name>: take it back)
// Allow, revoke, clients and token only at the terminal, with confirmation. Grants live only locally in config.json; bridge
// and MCP change nothing about them. The terminal check is a tripwire, not a boundary: a process of the user (Claude's
// shell too) could fake a terminal – the only remedy is not to give Claude a shell.
import path from "node:path";
import readline from "node:readline/promises";
import { execFileSync } from "node:child_process";
import { bridgeCmd, bridgeStatus, loadToken, newToken, loadConfig } from "./config.mjs";
import { usableRoots, allowRoot, revokeRoot, clientFolders, allowClient, revokeClient } from "./access.mjs";
import { T } from "./texts.mjs";

const [cmd, arg, arg2] = process.argv.slice(2);
if (!cmd) { console.error(T.usage); process.exit(2); }

function terminalOnly() {
  if (!process.stdin.isTTY) throw new Error(T.terminalOnly(cmd));
}

async function confirmed(question) {
  terminalOnly();
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(T.confirm(question));
  rl.close();
  if (!["yes", "ja"].includes(answer.trim().toLowerCase())) throw new Error(T.cancelled);
}

async function token() {
  terminalOnly();
  const t = loadToken();
  execFileSync("pbcopy", { input: t });
  // Clear only while the token is still in it (never overwrite something of the user) – on Ctrl+C too
  const clear = () => { if (execFileSync("pbpaste", { encoding: "utf8" }) === t) execFileSync("pbcopy", { input: "" }); };
  process.on("SIGINT", () => { clear(); process.exit(130); });
  console.log(T.tokenCopied);
  await new Promise((r) => setTimeout(r, 30000));
  clear();
  console.log(T.clipboardCleared);
}

// Rotate the token: the panel and every copy of the old token are out at once. Programs that read the token file
// themselves (MCP server, ppro.mjs) keep working – they belong to the same user.
async function tokenRotate() {
  await confirmed(T.rotateQuestion);
  newToken();
  await bridgeStatus().catch(() => {}); // if the bridge runs, it reads the new token now and drops the old panel at once
  console.log(T.rotated);
}

// Show import roots: ✓ counts, ✗ missing or blocked. If the bridge runs in eval mode, the list does not count right now.
async function showRoots() {
  let evalDir = null;
  try { evalDir = (await bridgeStatus()).evalDir; } catch { /* bridge off or without token: only the list */ }
  if (evalDir) console.log(T.evalNote(evalDir));
  const { importRoots } = loadConfig();
  const { ignored } = usableRoots(importRoots);
  if (!importRoots.length) return console.log(T.noRoots);
  for (const r of importRoots) console.log(`${ignored.includes(r) ? "✗" : "✓"} ${r}`);
  if (ignored.length) console.log(T.rootsLegend);
}

async function changeRoots() {
  if (!arg) throw new Error(T.usageDir(cmd));
  const dir = path.resolve(arg);
  await confirmed(cmd === "allow" ? T.allowQuestion(dir) : T.revokeQuestion(dir));
  (cmd === "allow" ? allowRoot : revokeRoot)(dir);
}

// Client folders: projects only inside them; if the active project lies in one, only that folder counts for import
function showClients() {
  const { clients } = loadConfig();
  const { ignored } = clientFolders(clients);
  if (!Object.keys(clients).length) return console.log(T.noClients);
  for (const [name, dir] of Object.entries(clients)) console.log(`${ignored.includes(name) ? "✗" : "✓"} ${name}: ${dir}`);
  if (ignored.length) console.log(T.clientsLegend);
}

async function changeClients() {
  if (cmd === "client") {
    if (!arg || !arg2) throw new Error(T.usageClient);
    const dir = path.resolve(arg2);
    await confirmed(T.clientQuestion(dir, arg));
    allowClient(arg, dir);
  } else {
    if (!arg) throw new Error(T.usageClientRevoke);
    await confirmed(T.clientRevokeQuestion(arg));
    revokeClient(arg);
  }
}

if (["roots", "allow", "revoke", "token", "token-rotate", "clients", "client", "client-revoke"].includes(cmd)) {
  try {
    if (cmd === "token") await token();
    else if (cmd === "token-rotate") await tokenRotate();
    else if (cmd.startsWith("client")) {
      if (cmd !== "clients") await changeClients();
      showClients();
    } else {
      if (cmd !== "roots") await changeRoots();
      await showRoots();
    }
  } catch (e) { console.error(e.message); process.exitCode = 2; }
} else {
  let a;
  try { a = JSON.parse(arg ?? "{}"); } catch { console.error(`${T.badJson(arg)}\n${T.usage}`); process.exit(2); }
  try {
    const j = cmd === "ping" ? await bridgeStatus() : await bridgeCmd(cmd, a);
    console.log(JSON.stringify(cmd === "ping" || !j.ok ? j : j.result, null, 1));
    if (cmd === "ping" && j.hello && j.hello.version !== j.version)
      console.error(T.versionNote(j.hello.version, j.version));
    process.exitCode = cmd === "ping" || j.ok ? 0 : 1; // no process.exit(): it would cut long output in pipes
  } catch (e) {
    console.error(T.unreachable, e.message);
    process.exitCode = 3;
  }
}
