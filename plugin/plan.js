// Sort plan: pure logic, shared by panel and simulation.
// Runs in the UXP panel (via <script>, sets globalThis.BridgePlan) and in Node (require).
//
// plan_sort only computes and remembers the plan. apply runs exclusively on a click in the panel –
// once, at most TTL_MIN minutes after the plan was created, and only while the project still fits.
// While a plan is open there is no new one: what the user reads is what they apply.
//
// Access to the project via env (panel: Premiere API, simulation: model):
//   projectPath()                    path of the active project
//   clips(path, recursive, by)       [{id, name, bin, kind?, <FIELD[by]>}] – kind only needed for timelines
//   bin(path)                        bin or null
//   hasBin(bin, name)                is there already a sub-bin of that name?
//   item(bin, id)                    item or null
//   write(parent, name, groups, moves)  create new bin + sub-bins, moves = [{src, item, group}]
(function () {
  const { error } = typeof BridgeErrors !== "undefined" ? BridgeErrors : require("./errors.js");
  const Lang = typeof BridgeLang !== "undefined" ? BridgeLang : require("./lang.js");
  const TTL_MIN = 10;
  const TTL_MS = TTL_MIN * 60 * 1000;
  const MAX_ITEMS = 2000;
  const READ_TIME_MS = 1500;
  const PAUSE_MS = 5000; // after expiry: no new plan until the panel has hidden the buttons
  const FIELD = { shoot_day: "captured", media_type: "kind", disk_folder: "media" }; // the values of by and the clip field each needs
  const APPLY = { en: Lang.text("en").applyLabel, de: Lang.text("de").applyLabel }; // the button, as the user sees it

  const INVISIBLE = /[\p{Cc}\p{Cf}\u2028\u2029]/u; // control, format and line separator characters
  const join = (a, b) => (a ? `${a}/${b}` : b);
  const splitPath = (p) => (p || "").split("/").filter(Boolean); // bin path "a/b" -> ["a", "b"]
  const norm = (p) => splitPath(p).join("/");
  const page = (list, offset, limit) => list.slice(offset, offset + Math.min(limit, 200)); // paged, at most 200
  const dir = (m) => m.slice(0, m.lastIndexOf("/"));
  const pad = (n) => String(n).padStart(2, "0");

  // Text for display: nothing that can fake lines or reading direction
  const visible = (s) => String(s).replace(new RegExp(INVISIBLE, "gu"), "�");

  // Bin name from Claude: not empty, at most 100 characters, no / and nothing invisible
  function checkName(n, what) {
    const s = typeof n === "string" ? n.trim() : "";
    if (!s || s.length > 100 || s.includes("/") || INVISIBLE.test(s))
      throw error("INVALID_ARGUMENT", `${what}: invalid name ${JSON.stringify(n)} (not empty, at most 100 characters, no /)`);
    return s;
  }

  // Bin name from project data (date, disk path): defuse instead of reject
  const safeName = (s) => visible(s).replace(/\//g, "_").trim().slice(0, 100) || "unnamed";

  // Capture time -> shoot day YYYY-MM-DD. Times with a zone (Z, +01:00) count in this computer's local time.
  function shootDay(v, lang = "en") {
    if (!/^\d{4}-\d{2}-\d{2}/.test(v || "")) return Lang.text(lang).noDate;
    const d = new Date(v);
    if (!/(Z|[+-]\d{2}:?\d{2})$/.test(v) || isNaN(d)) return v.slice(0, 10);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // Folders of the media files -> name relative to the common part ("card_A", "x › card_A")
  function diskNames(dirs) {
    const segs = dirs.map((d) => d.split("/").filter(Boolean));
    let k = 0;
    while (segs.length && segs.every((s) => k < s.length - 1 && s[k] === segs[0][k])) k++;
    return new Map(dirs.map((d, i) => [d, segs[i].slice(k).join(" › ")]));
  }

  // Key per by: clip -> name of the sub-bin (in the language of the plan)
  function keyOf(by, own, lang) {
    const T = Lang.text(lang);
    if (by === "shoot_day") return (c) => shootDay(c.captured, lang);
    if (by === "media_type") return (c) => T.kind[c.kind] || T.other;
    const names = diskNames([...new Set(own.filter((c) => c.media).map((c) => dir(c.media)))]);
    return (c) => (c.media ? names.get(dir(c.media)) || T.rootLevel : T.noFile);
  }

  // Split clips into groups (by or groups, checked before) -> {groups: [{name, items: [{id, name, bin}]}], left}
  function group(clips, { by, groups, language = "en" }) {
    const out = new Map();
    const add = (g, c) => { if (!out.has(g)) out.set(g, []); out.get(g).push({ id: c.id, name: c.name, bin: c.bin }); };
    const own = clips.filter((c) => c.kind !== "sequence");
    const left = clips.filter((c) => c.kind === "sequence").map((c) => ({ name: c.name, bin: c.bin, reason: "timeline" }));
    if (by) {
      const key = keyOf(by, own, language);
      for (const c of own) add(safeName(key(c)), c);
    } else {
      const byId = new Map(own.map((c) => [c.id, c]));
      const seen = new Set();
      for (const [g, ids] of Object.entries(groups)) {
        const name = checkName(g, "Sub-bin");
        if (out.has(name)) throw error("INVALID_ARGUMENT", `sub-bin twice: ${name}`);
        if (!Array.isArray(ids) || !ids.length) throw error("INVALID_ARGUMENT", `sub-bin ${name}: list of IDs expected`);
        for (const id of ids) {
          if (seen.has(id)) throw error("INVALID_ARGUMENT", `ID twice: ${id}`);
          const c = byId.get(id);
          if (!c) throw error("NOT_FOUND", `ID not in the bin (or a timeline): ${id}`);
          seen.add(id);
          add(name, c);
        }
      }
      for (const c of own) if (!seen.has(c.id)) left.push({ name: c.name, bin: c.bin, reason: "not assigned" });
    }
    const list = [...out].map(([name, items]) => ({ name, items })).sort((a, b) => a.name.localeCompare(b.name, "en"));
    const n = list.reduce((s, g) => s + g.items.length, 0);
    if (!n) throw error("INVALID_ARGUMENT", "nothing to sort");
    if (n > MAX_ITEMS) throw error("INVALID_ARGUMENT", `too many clips for one plan: ${n} (at most ${MAX_ITEMS})`);
    return { groups: list, left };
  }

  // Remembers the last plans; at most one is open. onChange reports every change (display in the panel).
  function store(onChange = () => {}) {
    const plans = new Map();
    let current = null;
    const expire = (p, now) => {
      if (p.status === "open" && now > p.expires) { p.status = "expired"; p.reason = `older than ${TTL_MIN} minutes`; }
      return p;
    };
    const get = (id, now) => {
      const p = plans.get(id);
      if (!p) throw error("NOT_FOUND", `plan not found: ${id}`);
      return expire(p, now);
    };
    const ensureFree = (now) => {
      const p = current && expire(plans.get(current), now);
      if (p && p.status === "open") throw error("CONFLICT", `plan ${p.id} is still open – the user must apply or discard ` +
        `it in the panel (or it expires at ${new Date(p.expires).toLocaleTimeString("en-GB")})`);
      if (p && p.status === "running") throw error("CONFLICT", `plan ${p.id} is being applied – wait a moment, then plan again`);
      // Otherwise a click meant for the plan that just expired could hit the new one
      if (p && p.status === "expired" && now > p.expires && now < p.expires + PAUSE_MS)
        throw error("CONFLICT", `plan ${p.id} has just expired – try again in a few seconds`);
    };
    return {
      ensureFree,
      create(fields, now) {
        ensureFree(now);
        const id = "P-" + now.toString(36).toUpperCase() + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
        const p = { ...fields, id, status: "open", expires: now + TTL_MS };
        plans.set(id, p);
        current = id;
        while (plans.size > 10) plans.delete(plans.keys().next().value);
        onChange();
        return p;
      },
      get,
      current: (now) => (current ? expire(plans.get(current), now) : null),
      // Click on "Apply": only an open plan that has not expired; never again afterwards
      take(id, now) {
        const p = get(id, now);
        if (p.status !== "open") throw error("CONFLICT", `plan ${p.id} is ${p.status}`);
        p.status = "running";
        onChange();
        return p;
      },
      discard(id, now) { const p = get(id, now); if (p.status === "open") p.status = "discarded"; onChange(); return p; },
      changed: onChange,
    };
  }

  // What Claude gets to see
  function summary(p) {
    const names = (xs, n) => xs.slice(0, n).map((x) => x.name).concat(xs.length > n ? [`… (+${xs.length - n})`] : []);
    const s = {
      id: p.id, status: p.status, validUntil: new Date(p.expires).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }),
      source: `${p.source.path || "(top level)"}${p.source.recursive ? " (with sub-bins)" : ""}`,
      newBin: join(p.parent, p.name),
      groups: p.groups.map((g) => ({ name: g.name, count: g.items.length, clips: names(g.items, 30) })),
      left: { count: p.left.length, clips: names(p.left, 10) },
    };
    if (p.status === "open") s.note = `Nothing has changed. The plan waits for approval: the user must click "${APPLY.en}" ` +
      `(in a German Premiere "${APPLY.de}") in the Premiere panel "Claude Bridge" (valid for ${TTL_MIN} minutes, once). ` +
      "You cannot apply it yourself. " +
      "Check with premiere_plan_status.";
    if (p.reason) s.reason = p.reason;
    if (p.result) s.result = p.result;
    return s;
  }

  // plan_sort: cheap checks first, then read the clips; changes nothing in the project
  async function propose(plans, now, { path = "", recursive = false, by, groups, name, parent = "", language = "en" }, env) {
    plans.ensureFree(now);
    if (!by === !groups) throw error("INVALID_ARGUMENT", "give either by or groups");
    if (by && !Object.prototype.hasOwnProperty.call(FIELD, by)) throw error("INVALID_ARGUMENT", `unknown by: ${by} (${Object.keys(FIELD).join(", ")})`);
    if (!Lang.LANGUAGES.includes(language)) throw error("INVALID_ARGUMENT", `unknown language: ${language} (${Lang.LANGUAGES.join(", ")})`);
    if (groups && (typeof groups !== "object" || Array.isArray(groups))) throw error("INVALID_ARGUMENT", "groups must be {sub-bin: [IDs]}");
    const T = Lang.text(language);
    const nm = checkName(name == null ? (by ? T.sortedBy[by] : T.sorted) : name, "Bin");
    const src = norm(path), par = norm(parent); // normalized once: read like this, planned like this
    const pb = await env.bin(par);
    if (!pb) throw error("NOT_FOUND", `bin not found: ${par}`);
    if (await env.hasBin(pb, nm)) throw error("ALREADY_EXISTS", `bin already exists: ${join(par, nm)} – choose another name`);
    const r = group(await env.clips(src, recursive, by), { by, groups, language });
    const source = { path: src, recursive: !!recursive };
    return plans.create({ project: await env.projectPath(), source, parent: par, name: nm, groups: r.groups, left: r.left }, now);
  }

  // Click on "Apply": check everything first, then write. If something no longer fits, the plan expires.
  async function apply(plans, id, now, env) {
    const p = plans.take(id, now);
    let wrote = false;
    try {
      if ((await env.projectPath()) !== p.project) throw error("CONFLICT", "another project is open");
      const parent = await env.bin(p.parent);
      if (!parent) throw error("NOT_FOUND", `bin not found: ${p.parent}`);
      if (await env.hasBin(parent, p.name)) throw error("ALREADY_EXISTS", `bin already exists: ${p.name}`);
      const moves = [];
      for (const g of p.groups) for (const it of g.items) {
        const src = await env.bin(it.bin);
        const item = src && (await env.item(src, it.id));
        if (!item) throw error("CONFLICT", `project has changed: ${it.name} is no longer in ${it.bin || "(top level)"}`);
        moves.push({ src, item, group: g.name });
      }
      wrote = true; // from here on Premiere may already have created something
      await env.write(parent, p.name, p.groups.map((g) => g.name), moves);
      p.status = "applied";
      p.result = { bin: join(p.parent, p.name), subBins: p.groups.length, moved: moves.length };
    } catch (e) {
      p.status = wrote ? "failed" : "expired";
      p.reason = String((e && e.message) || e);
    }
    plans.changed();
    return p;
  }

  // What the panel shows and which plan a click hits: always the one shown, and only after READ_TIME_MS –
  // a plan that has just appeared (or just been replaced) cannot be applied yet
  function display() {
    let shown = { id: null, at: 0 };
    return {
      show(id, now) { if (shown.id !== id) shown = { id, at: now }; },
      id: () => shown.id,
      click: (now) => (now - shown.at < READ_TIME_MS ? null : shown.id),
    };
  }

  // The two commands for the bridge – the same for panel and simulation. Applying is deliberately not one.
  // envOf() returns the project access, now() the clock.
  function commands(plans, envOf, now = Date.now) {
    return {
      plan_sort: async (args) => summary(await propose(plans, now(), args, await envOf())),
      // without id: the plan created last (null if there is none)
      plan_status: ({ id } = {}) => {
        const p = id ? plans.get(id, now()) : plans.current(now());
        return p && summary(p);
      },
    };
  }

  const api = { TTL_MIN, TTL_MS, FIELD, INVISIBLE, splitPath, norm, page, checkName, safeName, visible, shootDay, group, store, summary, apply, display, commands };
  if (typeof globalThis !== "undefined") globalThis.BridgePlan = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
