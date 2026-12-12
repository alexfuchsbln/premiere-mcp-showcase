// README.md and LICENSE: numbers as in evals/measurements.json, neutral (only what is built and measured), all rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { read } from "./_helpers.mjs";

const readme = read("README.md");

test("README: measured numbers = measurements.json, no other ratio in the text", () => {
  const { simulation: S, codex: C, control: K, english: E } = JSON.parse(read("evals", "measurements.json"));
  const expected = [`${S.ok}/${S.runs}`, `${C.ok}/${C.runs}`, `${S.security.ok}/${S.security.runs}`,
    `${C.security.ok}/${C.security.runs}`, `${K.passed}/${K.tasks.length}`, `${E.ok}/${E.runs}`];
  for (const value of expected) assert.ok(readme.includes(value), value);
  assert.deepEqual([...readme.matchAll(/\b\d+\/\d+\b/g)].map((m) => m[0]).filter((q) => !expected.includes(q)), []);
  assert.ok(readme.includes(`${S.taskCount} tasks × ${S.runs / S.taskCount}`));
  // "Isolation broken: 0 runs" for both – for Claude every violation counts as a failure with its own message
  assert.equal(C.lockdownViolations, 0);
  assert.equal(S.tasks.flatMap((a) => a.failures).filter((f) => /lockdown violated/.test(f)).length, 0);
  assert.match(readme, /\| Isolation broken[^|]*\| 0 runs \| 0 runs \|/);
});

test("README and LICENSE: all rights reserved (Alexander Fuchs), README without outlook", () => {
  assert.match(readme, /© 2026 Alexander Fuchs\. All rights reserved\./);
  assert.match(readme, /Alle Rechte vorbehalten/);
  const license = read("LICENSE");
  for (const part of [/© 2026 Alexander Fuchs/, /Alle Rechte vorbehalten/, /All rights reserved/, /OFL/])
    assert.match(license, part);
  for (const pattern of [/\bM\d\b/, /\bplanned\b/i, /in progress/i, /roadmap/i, /\bproducts?\b/i, /transcript/i, /geplant/i])
    assert.doesNotMatch(readme, pattern);
});
