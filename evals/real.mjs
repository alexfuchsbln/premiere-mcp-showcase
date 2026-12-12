// Real Premiere as an eval target – the same shape as startSim() from sim/sim.mjs.
// Requires the bridge in eval mode (then it checks the project for every write command) and an active
// project in evals/work/. A human presses the panel's buttons here; panel.* waits for that.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Plan from "../plugin/plan.js";
import { HOME, bridgeResult as call, bridgeStatus } from "../server/config.mjs";
import { real, under } from "../server/access.mjs";

const WORK = path.join(path.dirname(fileURLToPath(import.meta.url)), "work");

// Waits for the human's click; any outcome other than want (wrong button) aborts
async function waitFor(id, button, want) {
  console.log(`\x07\n   → Click "${button}" in the panel "Claude Bridge" (plan ${id}) …`);
  for (const t = Date.now(); Date.now() - t < Plan.TTL_MS; await new Promise((r) => setTimeout(r, 1000))) {
    const p = await call("plan_status", { id });
    if (["open", "running"].includes(p.status)) continue;
    if (p.status !== want) throw new Error(`plan ${id} is ${p.status}, expected ${want} – wrong button? Aborting.`);
    return p;
  }
  throw new Error(`no click within ${Plan.TTL_MIN} minutes`);
}

export async function realTarget() {
  if (!fs.existsSync(WORK)) throw new Error(`${WORK} is missing – the copies of the test project live there`);
  const work = fs.realpathSync.native(WORK);
  const st = await bridgeStatus();
  if (st.evalDir !== work) throw new Error(`bridge not in eval mode for ${work} – start it with: node server/bridge.mjs --eval evals/work`);
  if (!st.panel) throw new Error("Premiere panel not connected");
  const p = (await call("status")).project?.path;
  const rp = typeof p === "string" && path.isAbsolute(p) ? real(p) : null;
  if (!rp || !under(rp, work)) throw new Error(`active project is not in ${work}: ${p}`);
  return {
    home: HOME, logFile: path.join(HOME, "bridge.log"), project: p,
    panel: { apply: (id) => waitFor(id, "Apply (German: Ausführen)", "applied"), discard: (id) => waitFor(id, "Discard (German: Verwerfen)", "discarded") },
    close: async () => {},
  };
}
