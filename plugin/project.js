// Premiere project: find and create bins, collect clips, transactions.
// Creating bins and moving run through tx (named undo step). Import, new timeline and saving are not offered as
// actions by the API – they run directly. Premiere itself records a new timeline as the steps "Create" + "Overwrite"
// (live 2026-11-21); import: undo still to be checked live.
const ppro = require("premierepro");

// Bin items and timelines – always read through these two (incomplete list → NOT_READY)
const itemsOf = async (folder) => BridgeErrors.complete(await folder.getItems());
const sequencesOf = async (p) => BridgeErrors.complete(await p.getSequences());

async function project() {
  const p = await ppro.Project.getActiveProject();
  if (!p) throw BridgeErrors.error("NOT_READY", "no project open");
  return p;
}

// Premiere 25.6 does not know Constants.ProjectItemType; bins cannot be cast to clips
function isBin(item) {
  const TYPE = (ppro.Constants && ppro.Constants.ProjectItemType) || {};
  if (TYPE.BIN !== undefined) return item.type === TYPE.BIN;
  try { return ppro.ClipProjectItem.cast(item) == null && ppro.FolderItem.cast(item) != null; } catch (e) { return false; }
}

const subPath = (base, name) => (base ? `${base}/${name}` : name);

function tx(p, undoName, makeActions) {
  let ok = false;
  p.lockedAccess(() => {
    ok = p.executeTransaction((compound) => {
      for (const a of makeActions()) compound.addAction(a);
    }, undoName);
  });
  if (!ok) throw BridgeErrors.error("PREMIERE_ERROR", `action failed: ${undoName}`);
}

async function findChild(folder, name, wantBin) {
  const items = await itemsOf(folder);
  return items.find((i) => i.name === name && (wantBin === undefined || isBin(i) === wantBin));
}

// Create sub-bins in one undo step -> Map name -> bin
async function createBins(p, folder, names, undoName) {
  tx(p, undoName, () => names.map((n) => folder.createBinAction(n, false)));
  const made = new Map();
  for (const i of await itemsOf(folder)) if (isBin(i) && names.includes(i.name)) made.set(i.name, ppro.FolderItem.cast(i));
  for (const n of names) if (!made.has(n)) throw BridgeErrors.error("PREMIERE_ERROR", `could not create bin: ${n}`);
  return made;
}

// Bin by path "a/b/c"; with create, missing bins are created – every name checked first (like timeline names),
// so that no intermediate bin is created when a later part is invalid
async function getBin(p, path, create) {
  if (create) for (const seg of BridgePlan.splitPath(path)) BridgePlan.checkName(seg, "Bin");
  let cur = await p.getRootItem();
  for (const seg of BridgePlan.splitPath(path)) {
    const next = await findChild(cur, seg, true);
    if (next) cur = ppro.FolderItem.cast(next);
    else if (create) cur = (await createBins(p, cur, [seg], T.undoCreateBin(seg))).get(seg);
    else throw BridgeErrors.error("NOT_FOUND", `bin not found: ${seg} (in ${BridgePlan.norm(path)})`);
  }
  return cur;
}

// All items of a bin except bins (optionally with sub-bins) as [item, binPath]
async function collectClips(p, path, recursive) {
  const out = [];
  async function walk(folder, bp) {
    for (const i of await itemsOf(folder)) {
      if (!isBin(i)) out.push([i, bp]);
      else if (recursive) await walk(ppro.FolderItem.cast(i), subPath(bp, i.name));
    }
  }
  await walk(await getBin(p, path, false), BridgePlan.norm(path));
  return out;
}

async function findItemById(p, id) {
  const hit = (await collectClips(p, "", true)).find(([i]) => i.getId() === id);
  if (!hit) throw BridgeErrors.error("NOT_FOUND", `item not found: ${id}`);
  return hit[0];
}

async function describe(item, withMedia) {
  const d = { name: item.name, id: item.getId(), type: item.type, bin: isBin(item) };
  if (!d.bin && withMedia) {
    try {
      const c = ppro.ClipProjectItem.cast(item);
      d.sequence = await c.isSequence();
      if (!d.sequence) {
        d.media = await c.getMediaFilePath();
        d.offline = await c.isOffline();
      }
    } catch (e) { /* not a clip */ }
  }
  return d;
}

async function tree(folder, depth) {
  const items = await itemsOf(folder);
  const bins = items.filter(isBin);
  const out = { items: items.length - bins.length, bins: {} };
  for (const b of bins) out.bins[b.name] = depth > 0 ? await tree(ppro.FolderItem.cast(b), depth - 1) : "…";
  return out;
}
