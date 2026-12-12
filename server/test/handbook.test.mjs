// The handbook (docs/handbook.html): exactly the MCP tools from mcp.mjs, version, tool count.
// What applies to both pages (bilingual, mobile, frame, measurements): pages.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { read, matches } from "./_helpers.mjs";

const html = read("docs", "handbook.html");

test("handbook names every MCP tool and none that does not exist", () => {
  const mcp = read("server", "mcp.mjs");
  const offered = [...mcp.matchAll(/server\.tool\("([a-z_]+)"/g)].map((m) => m[1]).sort();
  assert.ok(offered.length > 0);
  assert.deepEqual(matches(html, /(premiere_[a-z_]+)/g), offered);
});

test("version at the top of the handbook = server/package.json (DE and EN)", () => {
  const { version } = JSON.parse(read("server", "package.json"));
  assert.match(html, new RegExp(`data-i18n="version">Version ${version.replaceAll(".", "\\.")} · as of `));
  assert.match(html, new RegExp(`"version": "Version ${version.replaceAll(".", "\\.")} · Stand `));
});

test("tool count in the handbook (DE and EN) = tools in the MCP server", () => {
  const n = (read("server", "mcp.mjs").match(/server\.tool\(/g) || []).length;
  const named = [...html.matchAll(/(\d+) (?:feste |fixed )?(?:Werkzeuge|tools)\b/g)].map((m) => Number(m[1]));
  assert.ok(named.length >= 4);
  assert.deepEqual([...new Set(named)], [n]);
});

test("handbook names exactly the error codes of the contract (DE and EN)", async () => {
  const { default: Errors } = await import("../../plugin/errors.js");
  const codes = Object.keys(Errors.CODES).sort();
  assert.deepEqual(matches(html, /data-i18n="code\.([A-Z_]+)"/g), codes);
  assert.deepEqual(matches(html, /"code\.([A-Z_]+)": "/g), codes);
});

test("operating modes: the figures apply to the strict mode – the eval runner uses the lockdown of the operating session", () => {
  assert.match(html, /<section id="modes">/);
  assert.match(html, /data-i18n="modes\.measured\.n">No\./);
  assert.match(html, /data-i18n="modes\.measured\.s">Yes /);
  assert.match(read("evals", "run.mjs"), /import \{ lockdown, workFolder \} from "\.\.\/server\/session\.mjs"/);
  assert.match(read("server", "session.mjs"), /"--tools", ""/); // no built-in tools: no shell, no files, no web
});
