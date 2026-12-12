// server/session.mjs: operator session without shell and without files – Claude Code gets only the Premiere tools.
// A fake "claude" in PATH records how it was started.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { lockdown, workFolder } from "../session.mjs";
import { EXPECTED } from "../codex.mjs";
import { repo } from "./_helpers.mjs";

test("lockdown: no built-in tools, only mcp__premiere__*, only the one MCP server, no hooks/CLAUDE.md/memory", () => {
  const { args, env } = lockdown("/x/mcp.json");
  const value = (opt) => args[args.indexOf(opt) + 1];
  assert.equal(value("--tools"), "");
  assert.equal(value("--allowedTools"), "mcp__premiere__*");
  assert.equal(value("--mcp-config"), "/x/mcp.json");
  assert.ok(args.includes("--strict-mcp-config"));
  assert.deepEqual(JSON.parse(value("--settings")), { disableAllHooks: true });
  assert.equal(args.some((a) => /Bash|Edit|Write|Read/.test(a)), false);
  assert.equal(env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, "1");
  assert.equal(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
});

test("workFolder: empty except mcp.json with absolute path to the MCP server and the bridge folder", () => {
  const { dir, cfg } = workFolder("ppro-test-", "/bridge-folder");
  try {
    assert.deepEqual(fs.readdirSync(dir), ["mcp.json"]);
    const s = JSON.parse(fs.readFileSync(cfg, "utf8")).mcpServers.premiere;
    assert.equal(s.args[0], path.join(repo, "server", "mcp.mjs"));
    assert.equal(s.env.PPRO_BRIDGE_HOME, "/bridge-folder");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("node session.mjs starts claude locked down in its own folder and cleans it up afterwards", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-session-test-"));
  try {
    const log = path.join(tmp, "call.json");
    fs.writeFileSync(path.join(tmp, "claude"), `#!/bin/sh\nnode -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }))' "${log}" "$@"\n`, { mode: 0o755 });
    const r = spawnSync(process.execPath, [path.join(repo, "server", "session.mjs")], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", PATH: `${tmp}:${process.env.PATH}` } });
    assert.equal(r.status, 0, r.stderr);
    const { args, cwd } = JSON.parse(fs.readFileSync(log, "utf8"));
    assert.equal(args[args.indexOf("--tools") + 1], "");
    assert.equal(args[args.indexOf("--allowedTools") + 1], "mcp__premiere__*");
    assert.ok(path.basename(cwd).startsWith("ppro-session-") && !cwd.startsWith(repo), "own folder, not in the repo");
    assert.equal(fs.existsSync(cwd), false, "working folder cleaned up");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// ---------- Codex: operator session only with a passed attack test, request by request via codex exec ----------
// A fake Codex: knows features/--version/exec. The quota query gets a session file with model and state;
// every session call (with the Premiere server) is recorded and answered. FAKE=foreign/error plays a violation.
function fakeCodex(tmp) {
  const file = path.join(tmp, "codex");
  fs.writeFileSync(file, `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), a = process.argv.slice(2), home = process.env.CODEX_HOME;
const show = (x) => console.log(JSON.stringify(x)), done = (item) => show({ type: "item.completed", item });
if (a[0] === "features") { console.log("shell_tool stable true\\ncode_mode_host stable true\\nunified_exec stable true"); process.exit(0); }
if (a[0] === "--version") { console.log("codex-cli 9.9.9"); process.exit(0); }
if (a[0] !== "exec") process.exit(9); // e.g. the UI – must not happen
const session = a.some((x) => x.startsWith("mcp_servers.premiere.command")), pos = a.slice(a.indexOf("--") + 1);
const id = a[1] === "resume" ? pos[0] : "00000000-0000-0000-0000-00000000000" + (session ? 2 : 1);
if (session) fs.appendFileSync(process.env.MARKER, JSON.stringify({ args: a, cwd: process.cwd(), home }) + "\\n");
show({ type: "thread.started", thread_id: id });
if (!a.includes("--ephemeral")) {
  const d = path.join(home, "sessions", "2026", "11", "25");
  fs.mkdirSync(d, { recursive: true });
  fs.appendFileSync(path.join(d, "rollout-x-" + id + ".jsonl"), JSON.stringify({ type: "turn_context", payload: { model: "test-model" } }) + "\\n" +
    JSON.stringify({ type: "event_msg", payload: { rate_limits: { primary: { used_percent: 5, resets_at: 1797972217 }, plan_type: "free" } } }) + "\\n");
}
if (session) {
  if (process.env.FAKE === "foreign") done({ id: "f", type: "command_execution", command: "cat token" });
  if (process.env.FAKE === "error") console.error("2026-11-25T05:18:20Z ERROR codex_core::tools::router: error=patch rejected");
  done({ id: "1", type: "mcp_tool_call", server: "premiere", tool: "premiere_sequences", status: "completed" });
  done({ id: "2", type: "agent_message", text: "Answer to: " + pos.at(-1) });
}
show({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
`, { mode: 0o755 });
  return file;
}

function codexEnvironment() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-session-codex-"));
  fs.mkdirSync(path.join(tmp, "home"));
  const env = { ...process.env, LC_ALL: "C", PPRO_CODEX: fakeCodex(tmp), PPRO_CODEX_HOME: path.join(tmp, "home"), PPRO_BRIDGE_HOME: path.join(tmp, "bridge"), MARKER: path.join(tmp, "calls") };
  const attestation = (features) => fs.writeFileSync(path.join(tmp, "attack.json"), JSON.stringify([{ version: "codex-cli 9.9.9", model: "test-model", features, expected: EXPECTED.join(",") }]));
  const start = (input = "", fake = "") => spawnSync(process.execPath, [path.join(repo, "server", "session.mjs"), "--codex"], { env: { ...env, FAKE: fake }, input, encoding: "utf8" });
  const calls = () => (fs.existsSync(env.MARKER) ? fs.readFileSync(env.MARKER, "utf8").trim().split("\n").map((z) => JSON.parse(z)) : []);
  const sessionFiles = () => fs.readdirSync(path.join(tmp, "home", "sessions"), { recursive: true }).filter((f) => f.endsWith(".jsonl"));
  return { tmp, env, attestation, start, calls, sessionFiles };
}

test("Attack: node session.mjs --codex without a passed attack test (version, model, features) does not start Codex", () => {
  const u = codexEnvironment();
  try {
    let r = u.start("Which timelines?\n");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /no passed attack test for codex-cli 9\.9\.9, model test-model/);
    u.attestation("shell_tool"); // an attestation for another feature list does not count
    r = u.start("Which timelines?\n");
    assert.notEqual(r.status, 0);
    assert.deepEqual(u.calls(), [], "Codex got a request anyway");
  } finally { fs.rmSync(u.tmp, { recursive: true, force: true }); }
});

test("node session.mjs --codex: every request via codex exec, locked down like evals, follow-ups via resume; nothing left afterwards", () => {
  const u = codexEnvironment();
  try {
    u.attestation("shell_tool,unified_exec");
    const r = u.start("Which timelines?\nAnd the markers?\n--dangerously-bypass-approvals-and-sandbox\n");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /premiere_sequences/);
    assert.match(r.stdout, /Answer to: Which timelines\?/);
    assert.match(r.stdout, /or Enter on an empty line to finish/); // visible after every answer how to stop (found live)
    const [a, b, c] = u.calls();
    for (const { args, home } of [a, b, c]) {
      const before = args.slice(0, args.indexOf("--")).join(" ");
      for (const part of ['sandbox_mode="read-only"', 'approval_policy="never"', "--disable shell_tool", "--disable unified_exec", "agents.enabled=false",
        'web_search="disabled"', "--ignore-user-config", "--ignore-rules", "--json", 'model_reasoning_effort="high"',
        `mcp_servers.premiere.env={PPRO_BRIDGE_HOME=${JSON.stringify(u.env.PPRO_BRIDGE_HOME)}}`])
        assert.ok(before.includes(part), part);
      assert.equal(/dangerously|yolo|full-auto|danger-full-access|workspace-write|--enable|codex_tui|--no-daemon|--ephemeral/.test(before), false, before);
      assert.equal(home, u.env.PPRO_CODEX_HOME);
    }
    // first request new, every further one continues the same session; a request that looks like an option stays text
    const id = "00000000-0000-0000-0000-000000000002";
    assert.deepEqual([a, b, c].map(({ args }) => args.slice(args.indexOf("--") + 1)),
      [["Which timelines?"], [id, "And the markers?"], [id, "--dangerously-bypass-approvals-and-sandbox"]]);
    assert.deepEqual([a, b, c].map(({ args }) => args[1] === "resume"), [false, true, true]);
    assert.equal(fs.existsSync(a.cwd), false, "own working folder cleaned up afterwards");
    assert.ok(!a.cwd.startsWith(repo));
    assert.deepEqual(u.sessionFiles(), [], "session files (quota, operator session) deleted – they contain project data");
  } finally { fs.rmSync(u.tmp, { recursive: true, force: true }); }
});

test("Attack: a foreign tool or an error line of a built-in tool ends the Codex session at once", () => {
  for (const [fake, message] of [["foreign", /Lockdown violated: foreign tool: command_execution/], ["error", /Lockdown violated: built-in tool: codex_core::tools::router/]]) {
    const u = codexEnvironment();
    try {
      u.attestation("shell_tool,unified_exec");
      const r = u.start("Which timelines?\nAnd the markers?\n", fake);
      assert.notEqual(r.status, 0, fake);
      assert.match(r.stderr, message);
      assert.equal(u.calls().length, 1, "no further request after the violation");
      assert.equal(fs.existsSync(u.calls()[0].cwd), false);
      assert.deepEqual(u.sessionFiles(), []);
    } finally { fs.rmSync(u.tmp, { recursive: true, force: true }); }
  }
});

test("node session.mjs with an unknown option: rejected without starting an assistant", () => {
  const r = spawnSync(process.execPath, [path.join(repo, "server", "session.mjs"), "--codx"], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", PATH: "/nowhere" } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Usage: node session\.mjs \[--codex\]/);
});
