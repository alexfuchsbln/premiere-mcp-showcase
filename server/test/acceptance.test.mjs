// Acceptance: a client without a language model creates a timeline with tracks, gap and
// markers over stdio and checks it frame-accurately (server/acceptance.mjs) – here against the simulation
import assert from "node:assert/strict";
import { withMedia } from "./_helpers.mjs";
import { acceptance } from "../acceptance.mjs";
import { startSim } from "../../evals/sim/sim.mjs";

withMedia("acceptance without a language model: 3 tracks, gap, frames per clip frame rate, markers, error code – all as ordered", async () => {
  const sim = await startSim();
  try {
    const checks = await acceptance(sim.home);
    assert.deepEqual(checks.filter((c) => !c.ok).map((c) => c.text), []);
    assert.ok(checks.length >= 12);
    assert.equal(sim.project.seqs.filter((s) => s.name.startsWith("Acceptance")).length, 1, "the duplicate name creates nothing");
  } finally { await sim.close(); }
});
