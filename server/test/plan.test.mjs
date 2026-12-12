// Sort plan: plan_sort only proposes, applying happens only by a click in the panel.
// Checked against the simulation (same logic as the panel: plugin/plan.js) and against plan.js directly.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import Plan from "../../plugin/plan.js";
import { startSim } from "../../evals/sim/sim.mjs";
import { hasMedia, withMedia, client } from "./_helpers.mjs";

let sim;
const call = (cmd, args) => client(sim.home)(cmd, args);
const all = async () => (await call("clip_info", { recursive: true, limit: 200 })).result.items;
const state = async () => JSON.stringify(await call("tree", { depth: 10 }));

beforeEach(async () => { if (hasMedia) sim = await startSim(); });
afterEach(async () => { if (sim) await sim.close(); sim = null; });

const t = withMedia;

t("plan_sort changes nothing, the plan waits for approval", async () => {
  const before = await state();
  const r = await call("plan_sort", { path: "Testmaterial", by: "shoot_day" });
  assert.equal(r.ok, true, r.error);
  const p = r.result;
  assert.equal(p.status, "open");
  assert.equal(p.newBin, "Sorted by shoot day");
  assert.deepEqual(p.groups.map((g) => [g.name, g.count]),
    [["2025-06-10", 5], ["2025-06-11", 7], ["2025-06-12", 4], ["no date", 2]]);
  assert.match(p.note, /Apply/);
  assert.equal(await state(), before);
  assert.equal((await call("plan_status", { id: p.id })).result.status, "open");
});

t("click on Apply: new bin, no clip lost, none twice", async () => {
  const before = await all();
  const { id } = (await call("plan_sort", { path: "Testmaterial", by: "shoot_day" })).result;
  await sim.panel.apply(id);
  const st = (await call("plan_status", { id })).result;
  assert.equal(st.status, "applied", st.reason);
  assert.equal(st.result.moved, 18);
  const after = await all();
  assert.deepEqual(after.map((c) => c.id).sort(), before.map((c) => c.id).sort());
  for (const c of after.filter((c) => c.kind !== "sequence")) {
    const want = Plan.shootDay(c.captured);
    assert.equal(c.bin, `Sorted by shoot day/${want}`, c.name);
  }
});

t("a plan is valid only once", async () => {
  const { id } = (await call("plan_sort", { path: "Testmaterial", by: "media_type" })).result;
  await sim.panel.apply(id);
  const before = await state();
  await assert.rejects(sim.panel.apply(id), /is applied/);
  assert.equal(await state(), before);
  assert.equal((await call("plan_status", { id })).result.status, "applied");
});

t("expires after 10 minutes", async () => {
  const { id } = (await call("plan_sort", { path: "Testmaterial", by: "media_type" })).result;
  const before = await state();
  sim.project.now = () => Date.now() + Plan.TTL_MS + 1000;
  await assert.rejects(sim.panel.apply(id), /is expired/);
  assert.equal(await state(), before);
  assert.equal((await call("plan_status", { id })).result.status, "expired");
});

t("no new plan while one is open – what the user reads is what they apply", async () => {
  const a = (await call("plan_sort", { path: "Testmaterial", by: "media_type" })).result.id;
  const b = await call("plan_sort", { path: "Testmaterial", by: "shoot_day" });
  assert.equal(b.ok, false);
  assert.match(b.error, /still open.*discard/);
  assert.equal((await call("plan_status")).result.id, a);
  sim.panel.discard(a);
  assert.equal((await call("plan_sort", { path: "Testmaterial", by: "shoot_day" })).ok, true);
});

t("discard: nothing happens, cannot be applied afterwards", async () => {
  const { id } = (await call("plan_sort", { path: "Testmaterial", by: "media_type" })).result;
  const before = await state();
  sim.panel.discard(id);
  await assert.rejects(sim.panel.apply(id), /is discarded/);
  assert.equal(await state(), before);
  assert.equal((await call("plan_status", { id })).result.status, "discarded");
});

t("project changed (clip moved out of the bin) → plan expires, nothing is written", async () => {
  const { id } = (await call("plan_sort", { path: "Testmaterial", by: "media_type" })).result;
  // The user moves a clip in Premiere themselves (here directly in the simulation's model)
  const tm = sim.project.root.items.find((i) => i.name === "Testmaterial");
  sim.project.root.items.push(tm.items.pop());
  const before = await state();
  await sim.panel.apply(id);
  assert.equal(await state(), before);
  const st = (await call("plan_status", { id })).result;
  assert.equal(st.status, "expired");
  assert.match(st.reason, /changed/);
});

t("target bin must be new", async () => {
  await call("create_bin", { path: "Sorted by shoot day" });
  const r = await call("plan_sort", { path: "Testmaterial", by: "shoot_day" });
  assert.equal(r.ok, false);
  assert.match(r.error, /already exists/);
  const { id } = (await call("plan_sort", { path: "Testmaterial", by: "shoot_day", name: "Days" })).result;
  await call("create_bin", { path: "Days" }); // appears between plan and click
  const before = await state();
  await sim.panel.apply(id);
  assert.equal(await state(), before);
  assert.equal((await call("plan_status", { id })).result.status, "expired");
});

t("own groups: IDs only from the bin, none twice; the rest stays in place", async () => {
  const ci = (await call("clip_info", { path: "Testmaterial", limit: 200 })).result.items;
  const [a, b, c] = ci.map((x) => x.id);
  assert.match((await call("plan_sort", { path: "Testmaterial", groups: { X: [a, a] } })).error, /twice/);
  assert.match((await call("plan_sort", { path: "Testmaterial", groups: { X: [a], Y: [a] } })).error, /twice/);
  assert.match((await call("plan_sort", { path: "Testmaterial", groups: { X: ["foreign"] } })).error, /not in the bin/);
  assert.match((await call("plan_sort", { path: "Testmaterial", groups: { "a/b": [a] } })).error, /invalid name/);
  assert.match((await call("plan_sort", { path: "Testmaterial", by: "shoot_day", groups: { X: [a] } })).error, /either/);
  const p = (await call("plan_sort", { path: "Testmaterial", groups: { Camera: [a, b], Sound: [c] }, name: "My sorting" })).result;
  assert.equal(p.left.count, 15);
  await sim.panel.apply(p.id);
  assert.equal((await call("tree", { path: "My sorting" })).result.bins.Camera.items, 2);
  assert.equal((await call("tree", { path: "Testmaterial" })).result.items, 15);
});

t("folder on disk: name relative to the common part, offline clips by their path", async () => {
  const p = (await call("plan_sort", { path: "Testmaterial", by: "disk_folder" })).result;
  assert.deepEqual(p.groups.map((g) => [g.name, g.count]), [["audio", 2], ["card_A", 6], ["card_B", 5], ["drone", 2], ["phone", 3]]);
});

t("recursive: clips from sub-bins, timelines stay in place", async () => {
  await call("create_sequence_from_bin", { name: "T", bin: "Testmaterial", target: "Testmaterial/Timelines" });
  const p = (await call("plan_sort", { path: "", recursive: true, by: "media_type" })).result;
  assert.equal(p.groups.reduce((s, g) => s + g.count, 0), 18);
  assert.ok(p.left.count >= 1);
  await sim.panel.apply(p.id);
  assert.equal((await call("plan_status", { id: p.id })).result.status, "applied");
  assert.equal((await call("list", { path: "Testmaterial/Timelines" })).result.length, 1);
});

// ---------- plan.js directly ----------

test("plan.js: bin names relative to the common path", () => {
  const clips = [
    { id: "1", name: "a", bin: "", kind: "video", media: "/V/x/card_A/a.mp4" },
    { id: "2", name: "b", bin: "", kind: "video", media: "/V/x/card_B/b.mp4" },
    { id: "3", name: "c", bin: "", kind: "video", media: "/V/y/card_A/c.mp4" },
    { id: "4", name: "d", bin: "", kind: "audio", media: null },
  ];
  const r = Plan.group(clips, { by: "disk_folder" });
  assert.deepEqual(r.groups.map((g) => [g.name, g.items.length]), [["no file", 1], ["x › card_A", 1], ["x › card_B", 1], ["y › card_A", 1]]);
});

test("plan.js: checking names", () => {
  for (const bad of ["", " ", "a/b", "x".repeat(101), "a\nb"]) assert.throws(() => Plan.checkName(bad, "Bin"), /invalid name/);
  assert.equal(Plan.checkName(" Day 1 ", "Bin"), "Day 1");
});

t("empty bin, only timelines: an error right away, no hang – for every by", async () => {
  await call("create_bin", { path: "Empty" });
  await call("create_sequence_from_bin", { name: "T", bin: "Testmaterial", target: "Only timelines" });
  for (const path of ["Empty", "Only timelines"]) for (const by of ["shoot_day", "media_type", "disk_folder"])
    assert.match((await call("plan_sort", { path, by })).error, /nothing to sort/, `${path} ${by}`);
});

t("another project open → plan expires", async () => {
  const { id } = (await call("plan_sort", { path: "Testmaterial", by: "media_type" })).result;
  sim.project.path = "(Simulation)/other.prproj";
  const st = await sim.panel.apply(id);
  assert.equal(st.status, "expired");
  assert.match(st.reason, /another project/);
});

t("language de: names in the project in German (bin, no date, media types); after the click the bins have these names", async () => {
  const p = (await call("plan_sort", { path: "Testmaterial", by: "shoot_day", language: "de" })).result;
  assert.equal(p.newBin, "Sortiert nach Drehtag");
  assert.deepEqual(p.groups.map((g) => g.name), ["2025-06-10", "2025-06-11", "2025-06-12", "ohne Datum"]);
  assert.equal((await sim.panel.apply(p.id)).status, "applied");
  assert.deepEqual(Object.keys((await call("tree", { path: "Sortiert nach Drehtag" })).result.bins), ["2025-06-10", "2025-06-11", "2025-06-12", "ohne Datum"]);
  const m = (await call("plan_sort", { path: "Sortiert nach Drehtag", recursive: true, by: "media_type", language: "de", name: "Nach Art" })).result;
  assert.deepEqual(m.groups.map((g) => g.name).sort(), ["Fotos", "Ton", "Video"]);
});

t("language: only en or de; the default stays English", async () => {
  assert.equal((await call("plan_sort", { path: "Testmaterial", by: "shoot_day", language: "fr" })).code, "INVALID_ARGUMENT");
  assert.equal((await call("plan_sort", { path: "Testmaterial", by: "media_type" })).result.newBin, "Sorted by media type");
});

t("the plan names its source (bin, with sub-bins?)", async () => {
  const p = (await call("plan_sort", { path: "Testmaterial", recursive: true, by: "media_type" })).result;
  assert.equal(p.source, "Testmaterial (with sub-bins)");
});

test("plan.js: shoot day – only a real date, times with a zone in local time", () => {
  const local = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  assert.equal(Plan.shootDay("2025-06-10T09:12:00"), "2025-06-10");
  assert.equal(Plan.shootDay("2025-06-10T23:30:00Z"), local("2025-06-10T23:30:00Z"));
  assert.equal(Plan.shootDay("2025-06-10T23:30:00+01:00"), local("2025-06-10T23:30:00+01:00"));
  for (const bad of [null, "", "2025", "10/06/2025", "x2025-06-10"]) assert.equal(Plan.shootDay(bad), "no date", String(bad));
});

test("plan.js: names from project data are defused instead of rejected; Claude's names are checked strictly", () => {
  for (const bad of ["a b", "a‮b", "a​b"]) assert.throws(() => Plan.checkName(bad, "Bin"), /invalid name/);
  const r = Plan.group([{ id: "1", name: "a", bin: "", media: "/V/" + "x".repeat(150) + "/a.mp4" },
                        { id: "2", name: "b", bin: "", media: "/W/b\nc/b.mp4" }], { by: "disk_folder" });
  assert.equal(r.groups.length, 2);
  for (const g of r.groups) assert.equal(Plan.checkName(g.name, "Bin"), g.name);
});

test("plan.js: display text without line breaks and control characters", () => {
  assert.equal(Plan.visible("A\nNew bin: X ‮"), "A�New bin: X��");
});

test("plan.js: at most MAX_ITEMS clips per plan", () => {
  const clips = Array.from({ length: 2001 }, (_, i) => ({ id: String(i), name: `c${i}`, bin: "", kind: "video" }));
  assert.throws(() => Plan.group(clips, { by: "media_type" }), /too many clips/);
});

test("plan.js: every status change is reported (display in the panel)", () => {
  let n = 0;
  const plans = Plan.store(() => n++);
  const p = plans.create({ groups: [], left: [] }, 0);
  plans.take(p.id, 0);
  assert.equal(n, 2);
});

test("plan.js: no new plan while one is being applied (it would be computed from a half-moved state)", () => {
  const plans = Plan.store();
  const a = plans.create({ groups: [], left: [] }, 0);
  plans.take(a.id, 0);
  assert.throws(() => plans.create({ groups: [], left: [] }, 1000), /is being applied/);
});

test("plan.js: source path normalized once – what is read is what is in the plan", async () => {
  const read = [];
  const env = { projectPath: () => "/p.prproj", bin: async () => ({}), hasBin: async () => false,
    clips: async (p) => (read.push(p), [{ id: "1", name: "a.mp4", bin: "A/B", media: "/m/a.mp4" }]) };
  const p = await Plan.commands(Plan.store(), async () => env, () => 0).plan_sort({ path: "/A//B/", by: "disk_folder", parent: "/" });
  assert.deepEqual(read, ["A/B"]);
  assert.equal(p.source, "A/B");
});

test("plan.js: a click in the panel hits only the plan shown, and only after the reading time", () => {
  const a = Plan.display();
  assert.equal(a.click(5000), null, "no plan shown yet");
  a.show("p1", 10000);
  assert.equal(a.click(11000), null, "just appeared");
  assert.equal(a.click(11500), "p1");
  a.show("p1", 20000);
  assert.equal(a.click(20000), "p1", "the same plan drawn again: the reading time does not restart");
  a.show("p2", 30000);
  assert.equal(a.click(30100), null, "plan just replaced: the click hits none");
  assert.equal(a.id(), "p2");
  assert.equal(a.click(31500), "p2");
});

test("plan.js: briefly no new plan after expiry (a click for the old one never hits the new one)", () => {
  const plans = Plan.store();
  const a = plans.create({ groups: [], left: [] }, 0);
  assert.throws(() => plans.create({ groups: [], left: [] }, a.expires + 1000), /just expired/);
  assert.ok(plans.create({ groups: [], left: [] }, a.expires + 6000).id);
});

t("plan_sort: by only from the list, no prototype names either", async () => {
  for (const by of ["constructor", "toString", "__proto__", "camera"]) {
    const r = await call("plan_sort", { path: "Testmaterial", by });
    assert.equal(r.ok, false, by);
    assert.match(r.error, /unknown by/);
  }
});
