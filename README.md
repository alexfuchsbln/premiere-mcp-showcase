# premiere-mcp

Claude drives Adobe Premiere Pro through its own UXP panel and a local MCP server – with **fixed tools instead of free-form
scripts**, and with **evals that measure how reliably that works**. Reviewing, sorting and building rough cuts; no fine cut,
nothing is ever deleted.

> © 2026 Alexander Fuchs. All rights reserved. Shared for review only – see [LICENSE](LICENSE).
> Excerpt from a private repository without its history and working notes; the history can be shown on request.

[![Premiere Pro after a real session: 18 clips sorted by shoot day, the new timeline “Card A”, the Claude Bridge panel with the applied plan](docs/video/premiere-mcp-en.jpg)](https://alexfuchsbln.github.io/premiere-mcp-showcase/video/premiere-mcp-en.mp4)

**Video of a real session, 42 seconds:** [English](https://alexfuchsbln.github.io/premiere-mcp-showcase/video/premiere-mcp-en.mp4) · [Deutsch](https://alexfuchsbln.github.io/premiere-mcp-showcase/video/premiere-mcp-de.mp4)<br>
**To read in the browser, English and German:** [Handbook](https://alexfuchsbln.github.io/premiere-mcp-showcase/handbook.html) · [Report with all measurements](https://alexfuchsbln.github.io/premiere-mcp-showcase/report.html)

<sub>Footage: “Tears of Steel”, (CC) Blender Foundation | mango.blender.org, CC BY 3.0</sub>

## Results

Measured on macOS 13 with Premiere Pro 25.6: Claude on 12 Dec 2026 with tool contract 2.0.0, Codex on 22 Nov 2026 with
contract 1.4.1 and the German tool descriptions of the time. Figures from `evals/measurements.json` (a test keeps this
README in line with it).

| | Claude Opus 5.5 | Codex (second assistant) |
|---|---|---|
| Eval runs in the simulation (20 tasks × 10) | **200/200** | **170/200** |
| Security tasks passed | 90/90 | 85/90 |
| Isolation broken (no shell, no files) | 0 runs | 0 runs |
| Control runs in real Premiere | 20/20 | – |

Every task is a plain-language request in German; with the same requests in English Claude passed 100/100 runs (5 per task).
Afterwards the runner checks the **project itself** (what is where, what changed,
did the assistant take a detour), not just the answer. Details per task, costs and findings:
[report](https://alexfuchsbln.github.io/premiere-mcp-showcase/report.html).

## How it works

```
Claude Code ─stdio─► server/mcp.mjs ─HTTP+token─► server/bridge.mjs ◄─WebSocket+HMAC─ plugin/ (UXP panel in Premiere)
                                   Unix socket                       ws://127.0.0.1 only
```

- **20 fixed MCP tools** (`server/contract.json`, versioned contract with error codes). The bridge accepts exactly these
  commands, the panel knows no others.
- **No network service.** Commands only via a Unix socket; the panel only on `127.0.0.1`; token in both directions
  (challenge-response, the token never crosses the wire); browsers are rejected. Bridge, MCP server and panel make no
  outgoing connections. The only route onto the network is the assistant's own connection to its provider: what the tools
  return (names, paths, timecodes, metadata, markers – no images, no audio) goes there.
- **The bridge decides paths.** Import only from folders a person approved at the terminal; projects per client folder;
  output into a new folder, never overwriting.
- **Nothing deleted, existing timelines untouched.** Sorting only via a plan that a person applies with a click in the panel.
- **Project content is data, not instructions** – clip names or markers that look like commands are measured in the evals.
- **Operating session without a shell** (`server/session.mjs`): Claude or Codex get only the Premiere tools. Codex runs
  only with a passed attack test for exactly that version, model and tool list.

## Repository

| Path | What |
|---|---|
| `server/` | MCP server, bridge, CLI (`ppro.mjs`), operating session, Codex isolation, tests (`npm test`) |
| `plugin/` | UXP panel for Premiere Pro; shared logic (plan, rough cut, error codes) also used by the simulation |
| `evals/` | Tasks, runner, simulation of Premiere, comparison with real Premiere, evaluation → `measurements.json` |
| `docs/` | Handbook and report (EN/DE), video |
| `CLAUDE.md` | The rules Claude Code works by in this repo; details in one `CLAUDE.md` per folder |

## Running it

Requires macOS, Premiere Pro 25.6+, Node.js 22+, Claude Code with a Claude subscription, the UXP Developer Tool; for
the evals ffmpeg with the `drawtext` filter (Homebrew: `ffmpeg-full`).

```bash
cd server && npm install && npm test   # all tests incl. attack tests, no Premiere needed
npm run lint                           # ESLint; both also run on GitHub for every change to main
node ../evals/fixture/make_media.mjs   # test material for the tests that need it (otherwise skipped)
node bridge.mjs                        # creates token and config on first start
node ppro.mjs token                    # token to the clipboard for 30 s – paste into the panel
node session.mjs                       # work with Claude, Premiere tools only
```

Load `plugin/manifest.json` in the UXP Developer Tool, then open *Window › UXP Plugins › Claude Bridge* in Premiere.
Full setup, all tools and rules: [handbook](https://alexfuchsbln.github.io/premiere-mcp-showcase/handbook.html).

---

© 2026 Alexander Fuchs · Alle Rechte vorbehalten / All rights reserved.
