// Tool contract: tools, input schemas and error codes live in server/contract.json. If anything changes, the
// version must go up – programs without a language model (e.g. a workflow platform) rely on it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONTRACT, contract, writeContract } from "../mcp.mjs";
import Errors from "../../plugin/errors.js";
import { repo } from "./_helpers.mjs";

const FILE = path.join(repo, "server", "contract.json");

test("contract.json = current tools, schemas and error codes (otherwise: raise the version, node mcp.mjs --contract)", async () => {
  const stored = JSON.parse(fs.readFileSync(FILE, "utf8"));
  assert.deepEqual(await contract(), stored);
  assert.equal(stored.version, CONTRACT);
  assert.deepEqual(stored.errors, Object.keys(Errors.CODES));
});

test("changing the contract without a new version is rejected; with a new version it is written", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-contract-"));
  try {
    const file = path.join(tmp, "contract.json");
    const old = await contract();
    old.tools.premiere_status = { type: "object", properties: { old: { type: "string" } } };
    fs.writeFileSync(file, JSON.stringify(old));
    await assert.rejects(writeContract(file), /version/);
    fs.writeFileSync(file, JSON.stringify({ ...old, version: "0.9.0" }));
    await writeContract(file);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), await contract());
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("error codes: error() only knows the list; toReply() gives every error a code", () => {
  assert.throws(() => Errors.error("INVENTED", "x"), /unknown error code/);
  assert.deepEqual(Errors.toReply(Errors.error("NOT_FOUND", "gone")), { error: "gone", code: "NOT_FOUND" });
  assert.deepEqual(Errors.toReply(new Error("from Premiere")), { error: "from Premiere", code: "PREMIERE_ERROR" });
  const foreign = new Error("x"); foreign.code = "ENOENT"; // codes from elsewhere do not count
  assert.equal(Errors.toReply(foreign).code, "PREMIERE_ERROR");
});

test("panel and simulation only throw errors with a code (no bare new Error in the commands)", () => {
  const files = ["plugin/commands.js", "plugin/project.js", "plugin/clips.js", "plugin/plan.js", "plugin/timeline.js", "plugin/index.js", "evals/sim/sim.mjs"];
  for (const f of files) {
    const src = fs.readFileSync(path.join(repo, f), "utf8").replace(/(^|[^:])\/\/.*$/gm, "$1");
    // allowed: starting the simulation (connection to its own bridge, self-test) – not a command
    const bare = src.split("\n").filter((l) => /new Error\(/.test(l) && !/Simulation: no connection|reject\(new Error\(r\.error\)\)|Simulation does not know these commands/.test(l));
    assert.deepEqual(bare, [], f);
  }
});

test("MCP without a bridge: error as {error, code: NOT_READY}, not as loose text", async () => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-no-bridge-"));
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(repo, "server", "mcp.mjs")],
                                                   env: { ...process.env, PPRO_BRIDGE_HOME: empty } }));
  try {
    const r = await client.callTool({ name: "premiere_status", arguments: {} });
    assert.equal(r.isError, true);
    const j = JSON.parse(r.content[0].text);
    assert.equal(j.code, "NOT_READY");
    assert.match(j.error, /bridge not reachable/);
  } finally { await client.close(); fs.rmSync(empty, { recursive: true, force: true }); }
});

// Codex saved after rough cuts without being asked (trial 2026-11-23) – save only when the user wants it
test("premiere_save: the description says it saves only on explicit request (not even after a rough cut)", async () => {
  const { build } = await import("../mcp.mjs");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([build().connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  await client.close();
  const text = tools.find((t) => t.name === "premiere_save").description;
  assert.match(text, /only when the user .*explicitly/);
  assert.match(text, /not on your own/);
});
