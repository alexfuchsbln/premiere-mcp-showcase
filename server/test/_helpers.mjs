// Shared helpers for the tests (no tests of their own)
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bridgeCmd } from "../config.mjs";

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const read = (...p) => fs.readFileSync(path.join(repo, ...p), "utf8");
// All (distinct, sorted) first capture groups of re in text
export const matches = (text, re) => [...new Set([...text.matchAll(re)].map((m) => m[1]))].sort();
export const media = path.join(repo, "evals", "fixture", "media");
export const hasMedia = fs.existsSync(path.join(media, "expected.json"));

// Test only if the test media exist
export const withMedia = (name, fn) => test(name, { skip: !hasMedia && "test media missing (node evals/fixture/make_media.mjs)" }, fn);

// Command and arguments that run cmd at a faked terminal (macOS script), for spawn(...inTerminal(…)). Two things newer macOS
// needs: a real pipe as input (Node uses sockets, script rejects them), and one that stays open until cmd has ended –
// otherwise script sends Ctrl+D before cmd has read the answer.
const TERMINAL = `done=$(mktemp -u)
{ cat; until [ -e "$done" ]; do sleep 0.05; done; } | { script -q /dev/null "$@"; code=$?; : > "$done"; exit $code; }
code=$?; rm -f "$done"; exit $code`;
export const inTerminal = (...cmd) => ["sh", ["-c", TERMINAL, "sh", ...cmd]];

// Command to the bridge in this folder (socket + token) -> {status, ok, result, error}
export const client = (home) => (cmd, args = {}) => bridgeCmd(cmd, args, home);
