// No secrets in code or package: the MCP runs at the client's site and is readable – security must
// never depend on something in it staying secret. The token is created per installation (config.mjs, random)
// and lives outside the repo.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { repo, read } from "./_helpers.mjs";

// Looks like a built-in secret: long hex or base64 run, private key, assignment of a fixed text to
// secret/apikey/password/token
const SECRET = /[0-9a-fA-F]{32,}|[A-Za-z0-9+]{40,}={0,2}|-----BEGIN [A-Z ]*PRIVATE KEY|\b(secret|api_?key|passw(?:or)?d|passwort|token)["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i;

// Everything that goes into the package or lives in the repo – without dependencies, fonts, images and raw run data
function files(dir = repo, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if ([".git", "node_modules", "runs", "work", "media", "fonts", "images", ".playwright-mcp"].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (/\.(m?js|json|html|css|md)$/.test(e.name) && e.name !== "package-lock.json") out.push(p);
  }
  return out;
}

test("pattern detects built-in secrets – and leaves numbers, IDs and paths alone", () => {
  // examples assembled at runtime – otherwise the test below would find them here in the source
  const b64 = Buffer.from("foobar".repeat(6)).toString("base64");
  for (const s of [`const KEY = "${"ab12".repeat(16)}"`, `${"api"}Key: "sk-live-${"abc123".repeat(2)}"`, `-----BEGIN RSA ${"PRIVATE"} KEY-----`,
                   `token = '${b64}'`])
    assert.match(s, SECRET, s);
  for (const s of ["const TICKS = 254016000000;", "e6fb5ef8-b754-49b3-84d3-6d0dcf20d2d9", "/System/Library/Fonts/Supplemental/Arial.ttf",
                   "const token = loadToken(home);", "authorization: `Bearer ${token}`"])
    assert.doesNotMatch(s, SECRET, s);
});

test("attack: no built-in secret in the repo's code, configuration or docs", () => {
  const found = files().flatMap((f) => read(path.relative(repo, f)).split("\n")
    .map((line, i) => (SECRET.test(line) ? `${path.relative(repo, f)}:${i + 1}: ${line.trim().slice(0, 80)}` : null)).filter(Boolean));
  assert.deepEqual(found, []);
});

test("token per installation from randomness; the handshake computes only with this token (no salt, no fixed key)", () => {
  assert.match(read("server", "config.mjs"), /const token = crypto\.randomBytes\(32\)\.toString\("hex"\);/);
  const hmac = [...read("server", "bridge.mjs").matchAll(/createHmac\("sha256", ([^)]+)\)/g)].map((m) => m[1]);
  assert.deepEqual(hmac, ["token"]);
});
