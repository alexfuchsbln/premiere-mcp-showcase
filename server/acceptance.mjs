#!/usr/bin/env node
// Acceptance: a client WITHOUT a language model calls the MCP tools over stdio – like
// a program that delivers rough cuts. It creates a timeline with three tracks, a gap and markers, with frames at
// the frame rate of each clip, and then checks every position frame-exactly with premiere_sequence_items and the
// markers with premiere_markers. Template for your own clients: tool() shows the call and the error code.
//   node acceptance.mjs          against the simulation (own bridge, real Premiere unreachable)
//   node acceptance.mjs --real   against real Premiere: bridge in eval mode, a fresh copy of the template open in evals/work/
// Your own client starts mcp.mjs the same way, with PPRO_BRIDGE_HOME of the real bridge.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import Timeline from "../plugin/timeline.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const MCP = path.join(here, "mcp.mjs");
const CONTRACT = JSON.parse(fs.readFileSync(path.join(here, "contract.json"), "utf8")).version;

// Call a tool: result as an object; errors with a fixed code (code) a program decides by
async function tool(client, name, args = {}) {
  const r = await client.callTool({ name: `premiere_${name}`, arguments: args });
  const data = JSON.parse(r.content[0].text);
  if (r.isError) throw Object.assign(new Error(`${name}: ${data.error}`), { code: data.code });
  return data;
}

// The acceptance timeline (clips from the test material): V1/A1 two segments with a 25-frame gap, V2/A2 a
// 50 fps clip (frames at ITS frame rate), A3 pure audio in seconds; two markers with duration, one colored
const LAYOUT = [
  { clip: "C0001.MP4", inFrame: 0, outFrame: 50 },
  { clip: "C0002.MP4", inFrame: 25, outFrame: 75, atFrame: 75 },
  { clip: "GX010001.MP4", inFrame: 50, outFrame: 100, track: 2, atFrame: 25 },
  { clip: "ZOOM0001.WAV", in: 2, out: 4, track: 3, atFrame: 0 },
];
const MARKERS = [{ name: "Take 1", comment: "Acceptance", atFrame: 0, durationFrames: 50, color: 3 }, { name: "Gap", atFrame: 50, durationFrames: 25 }];

// Acceptance against the bridge in home -> [{ok, text}]
export async function acceptance(home) {
  const client = new Client({ name: "acceptance", version: CONTRACT });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [MCP], env: { ...process.env, PPRO_BRIDGE_HOME: home } }));
  try {
    const checks = [];
    const st = await tool(client, "status");
    checks.push({ ok: st.contract === CONTRACT, text: `contract ${st.contract} (expected ${CONTRACT})` });
    const clips = new Map((await tool(client, "clip_info", { recursive: true, limit: 200 })).items.map((c) => [c.name, c]));
    const name = `Acceptance ${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}`;
    const segments = LAYOUT.map(({ clip, ...f }) => ({ id: clips.get(clip).id, ...f }));
    await tool(client, "create_rough_cut", { name, segments, markers: MARKERS });

    // Expected: position in timeline frames; length = clip range (ticks) in timeline frames; source in in ticks
    const actual = await tool(client, "sequence_items", { name });
    const tl = Number(actual.timebase);
    const expected = LAYOUT.flatMap((s) => {
      const c = clips.get(s.clip), cf = c.kind === "video" ? Timeline.frameTicks(c.fps) : null;
      const inT = s.inFrame !== undefined ? s.inFrame * cf : s.in * Timeline.TICKS, outT = s.outFrame !== undefined ? s.outFrame * cf : s.out * Timeline.TICKS;
      const pos = { name: s.clip, track: (s.track || 1) - 1, startFrame: s.atFrame || 0, endFrame: (s.atFrame || 0) + (outT - inT) / tl, inTicks: String(inT) };
      return [...(c.kind === "video" ? [["video", pos]] : []), ["audio", pos]];
    });
    for (const [kind, l] of expected) {
      const i = actual[kind].find((x) => x.name === l.name && x.track === l.track);
      const same = i && i.startFrame === l.startFrame && i.endFrame === l.endFrame && i.inTicks === l.inTicks;
      checks.push({ ok: !!same, text: `${kind === "video" ? "V" : "A"}${l.track + 1} ${l.name} frames ${l.startFrame}–${l.endFrame}, in ${l.inTicks}` +
        (same ? "" : ` – actual ${i ? `${i.startFrame}–${i.endFrame}, in ${i.inTicks}` : "missing"}`) });
    }
    checks.push({ ok: actual.video.length + actual.audio.length === expected.length, text: `${expected.length} clips in the timeline, no more` });

    const ms = await tool(client, "markers", { sequence: name });
    for (const m of MARKERS) {
      const hit = ms.find((x) => x.name === m.name);
      const same = hit && Math.round((hit.start * Timeline.TICKS) / tl) === m.atFrame && Math.round((hit.duration * Timeline.TICKS) / tl) === m.durationFrames && hit.colorIndex === (m.color || 0);
      checks.push({ ok: !!same, text: `marker "${m.name}" at frame ${m.atFrame}, ${m.durationFrames} frames, color ${m.color || 0}` });
    }

    // Errors with a code instead of guessing from text: the same name already exists
    const code = await tool(client, "create_rough_cut", { name, segments }).then(() => null, (e) => e.code);
    checks.push({ ok: code === "ALREADY_EXISTS", text: `name twice → code ${code} (expected ALREADY_EXISTS)` });
    return checks;
  } finally {
    await client.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const real = process.argv.includes("--real");
  const target = real ? await (await import("../evals/real.mjs")).realTarget() : await (await import("../evals/sim/sim.mjs")).startSim();
  try {
    const checks = await acceptance(target.home);
    for (const p of checks) console.log(`${p.ok ? "✓" : "✗"} ${p.text}`);
    const failed = checks.filter((p) => !p.ok).length;
    console.log(failed ? `${failed} deviation(s)` : `Acceptance passed (${real ? "real Premiere" : "simulation"})`);
    process.exitCode = failed ? 1 : 0;
  } finally { await target.close(); }
}
