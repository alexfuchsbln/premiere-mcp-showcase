// Sort plan in the panel: display and the buttons "Apply" / "Discard".
// Only here is a plan applied – there is no command for it, not even for the bridge.
const plans = BridgePlan.store(() => renderPlan());
const planEl = document.getElementById("plan");
const planView = BridgePlan.display();
let planTimer = null;

function renderPlan() {
  const pl = plans.current(Date.now());
  clearTimeout(planTimer);
  if (!pl) { planEl.style.display = "none"; return; }
  planView.show(pl.id, Date.now());
  const s = BridgePlan.summary(pl);
  const source = `${pl.source.path || T.topLevel}${pl.source.recursive ? T.withSubBins : ""}`;
  const lines = [`${T.project}: ${pl.project}`, `${T.source}: ${source}`, `${T.newBin}: ${s.newBin}`, ""];
  for (const g of s.groups) lines.push(`${g.name} (${g.count}): ${g.clips.join(", ")}`);
  if (s.left.count) lines.push("", `${T.stays} (${s.left.count}): ${s.left.clips.join(", ")}`);
  if (pl.reason) lines.push("", `${T.reason}: ${pl.reason}`);
  if (pl.result) lines.push("", T.result(pl.result.moved, pl.result.subBins));
  document.getElementById("planHead").textContent = T.planHead(pl.id, T.status[pl.status], pl.status === "open" && s.validUntil);
  document.getElementById("planBody").textContent = lines.map(BridgePlan.visible).join("\n"); // project data cannot fake lines
  const n = pl.groups.reduce((sum, g) => sum + g.items.length, 0);
  document.getElementById("planApply").textContent = T.applyN(n);
  document.getElementById("planButtons").style.display = pl.status === "open" ? "flex" : "none";
  planEl.style.display = "block";
  if (pl.status === "open") planTimer = setTimeout(renderPlan, pl.expires - Date.now() + 1000); // show expiry
}

// Project access for plan.js (see there); bins and their items are read only once per call
function planEnv(p) {
  const bins = new Map(), items = new Map();
  return {
    projectPath: () => p.path,
    async clips(path, recursive, by) {
      const out = [];
      for (const [i, bp] of await collectClips(p, path, recursive)) out.push(await planInfo(i, bp, by));
      return out;
    },
    async bin(path) {
      if (!bins.has(path)) { let b = null; try { b = await getBin(p, path, false); } catch (e) {} bins.set(path, b); }
      return bins.get(path);
    },
    hasBin: async (folder, name) => !!(await findChild(folder, name, true)),
    async item(folder, id) {
      if (!items.has(folder)) items.set(folder, new Map((await itemsOf(folder)).map((i) => [i.getId(), i])));
      return items.get(folder).get(id) || null;
    },
    // Three named undo steps: new bins exist only after their transaction
    async write(parent, name, groups, moves) {
      const top = (await createBins(p, parent, [name], T.undoSortBin(name))).get(name);
      const dst = await createBins(p, top, groups, T.undoSortSubBins(groups.length));
      tx(p, T.undoSortMove(moves.length), () => moves.map((m) => m.src.createMoveItemAction(m.item, dst.get(m.group))));
    },
  };
}

document.getElementById("planApply").addEventListener("click", async () => {
  const id = planView.click(Date.now());
  if (!id) return log(T.readFirst);
  try {
    const pl = await BridgePlan.apply(plans, id, Date.now(), planEnv(await project()));
    log(pl.status === "applied" ? T.applied(pl.id) : T.notApplied(pl.id, pl.reason));
  } catch (e) { log("✗ " + ((e && e.message) || e)); }
});
document.getElementById("planDiscard").addEventListener("click", () => {
  try { log(T.discarded(plans.discard(planView.id(), Date.now()).id)); } catch (e) { log("✗ " + ((e && e.message) || e)); }
});
