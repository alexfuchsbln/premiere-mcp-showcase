#!/usr/bin/env node
// Operator session for real projects: Claude Code ONLY with the Premiere tools – no shell, no files.
// Then Claude cannot reach grants, token and panel code: the boundary is hard, not just a hurdle
// (unlike a session in the repo, where Claude has a shell).
//   node session.mjs          starts Claude Code in its own empty working folder (deleted afterwards)
//   node session.mjs --codex  the same with Codex – only with a passed attack test for exactly this Codex version,
//                             this model and this feature list (codex.mjs), reasoning effort high. Without Codex's UI
//                             (it adds its own tools): request by request via codex exec, like evals and attack test
// The eval runner (evals/run.mjs) locks Claude down the same way.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { HOME } from "./config.mjs";
import { T } from "./texts.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

// Claude Code locked down: only the MCP server from cfg and its tools; no built-in tools (shell, files, web),
// no hooks, no CLAUDE.md, no memory
export function lockdown(cfg) {
  return {
    args: ["--strict-mcp-config", "--mcp-config", cfg, "--tools", "", "--allowedTools", "mcp__premiere__*",
           "--setting-sources", "project", "--settings", JSON.stringify({ disableAllHooks: true })],
    env: { ...process.env, CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
  };
}

// Empty working folder with mcp.json: the Premiere MCP server (absolute path) for the bridge in home
export function workFolder(prefix, home) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const cfg = path.join(dir, "mcp.json");
  fs.writeFileSync(cfg, JSON.stringify({ mcpServers: { premiere: { type: "stdio", command: process.execPath,
    args: [path.join(here, "mcp.mjs")], env: { PPRO_BRIDGE_HOME: home } } } }));
  return { dir, cfg };
}

// Codex: one request per line via codex exec (the first new, further ones via resume in the same session). Every round
// is checked like an eval run from inside (foreign tools, error output) – on a violation the session ends at once.
// Afterwards the working folder and the session file (requests, project data) are deleted.
async function codexSession() {
  const codex = await import("./codex.mjs");
  let start;
  try { start = await codex.beforeStart(); } catch (e) { console.error(e.message); return 1; } // no attestation, no start
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-session-"));
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
  console.log(T.sessionCodex(start.model));
  let id = null, code = 0, closed = false;
  rl.on("close", () => (closed = true)); // input ended (Ctrl-D): buffered requests still run, no new prompt
  const prompt = () => closed || rl.prompt();
  try {
    prompt();
    for await (const line of rl) {
      const request = line.trim();
      if (!request) break;
      console.log(T.codexWorking);
      const raw = await codex.runCodex(request, HOME, dir, start.on, { ephemeral: false, effort: "high", resume: id, timeoutMs: 15 * 60 * 1000 });
      id ??= codex.threadId(raw.out);
      const r = codex.parseEvents(raw.out);
      for (const t of r.tools) console.log(`  · ${t.name.replace("mcp__premiere__", "")} (${t.status})`);
      if (r.final) console.log(`\n${r.final}\n`);
      console.log(T.nextRequest);
      const violations = [...r.foreign.map((f) => `foreign tool: ${f}`), ...codex.toolErrors(raw.err)];
      if (violations.length) { console.error(T.violated(violations.join("; "))); code = 1; break; }
      if (!r.usage) console.error(T.noResult(raw.code, [...r.errors, raw.err.trim().split("\n").at(-1)].filter(Boolean).join("; ")));
      prompt();
    }
  } finally {
    rl.close();
    codex.takeSession(id);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return code;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const choice = process.argv.slice(2);
  if (choice.length > 1 || (choice.length && choice[0] !== "--codex")) { console.error(T.sessionUsage); process.exit(2); }
  if (choice[0] === "--codex") process.exitCode = await codexSession();
  else {
    const { dir, cfg } = workFolder("ppro-session-", HOME);
    const { args, env } = lockdown(cfg);
    console.log(T.sessionClaude);
    const p = spawn("claude", args, { cwd: dir, env, stdio: "inherit" });
    const cleanUp = () => fs.rmSync(dir, { recursive: true, force: true });
    p.on("error", (e) => { cleanUp(); console.error(T.claudeNotStarted(e.message)); process.exitCode = 1; });
    p.on("exit", (code) => { cleanUp(); process.exitCode = code ?? 1; });
  }
}
