// evals/sim/compare.mjs: before a click a plan must be open (otherwise abort); rough cut arguments per side
import { test } from "node:test";
import assert from "node:assert/strict";
import { pressButton, cut, film } from "../../evals/sim/compare.mjs";

// A target whose last plan has this status; remembers which button was pressed for which plan
function target(status) {
  const pressed = [];
  const call = async (cmd, args = {}) => ({ result: { id: args.id || "P-1", status: pressed.length ? "applied" : status } });
  const panel = { apply: async (id) => pressed.push(["apply", id]), discard: async (id) => pressed.push(["discard", id]) };
  return { call, panel, pressed };
}

test("open plan: the requested button is pressed for exactly this plan", async () => {
  const z = target("open");
  const r = await pressButton(z.call, z.panel, "apply");
  assert.deepEqual(z.pressed, [["apply", "P-1"]]);
  assert.equal(r.result.status, "applied");
});

test("no open plan (discarded, applied, none): abort, no button", async () => {
  for (const status of ["discarded", "applied", undefined]) {
    const z = target(status);
    await assert.rejects(pressButton(z.call, z.panel, "discard"), /no open plan/);
    assert.deepEqual(z.pressed, [], String(status));
  }
});

test("cut: rough cut arguments with the IDs of each side, the timeline itself too; missing clip → abort", async () => {
  const call = async (cmd) => ({ result: cmd === "clip_info" ? { items: [{ name: "a.mp4", id: "A" }] } : [{ name: "Erkundung Timeline", id: "T" }] });
  assert.deepEqual(await cut("R", [["a.mp4", 1, 2], ["a.mp4"], ["a.mp4", undefined, 3], ["Erkundung Timeline"]])(call),
    { name: "R", target: "Rough cuts", segments: [{ id: "A", in: 1, out: 2 }, { id: "A" }, { id: "A", out: 3 }, { id: "T" }] });
  await assert.rejects(cut("R", [["missing.mp4"]])(call), /clip missing/);
});

test("film: segments with clip names → IDs of each side, fields and extras stay; missing clip → abort", async () => {
  const call = async () => ({ result: { items: [{ name: "a.mp4", id: "A" }, { name: "b.wav", id: "B" }] } });
  assert.deepEqual(await film("F", [{ clip: "a.mp4", inFrame: 10 }, { clip: "b.wav", track: 3 }], { markers: [{ name: "M" }] })(call),
    { name: "F", target: "Rough cuts", markers: [{ name: "M" }], segments: [{ id: "A", inFrame: 10 }, { id: "B", track: 3 }] });
  await assert.rejects(film("F", [{ clip: "missing.mp4" }])(call), /clip missing/);
});
