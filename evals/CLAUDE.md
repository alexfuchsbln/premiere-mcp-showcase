# evals/ – measuring how reliably it works

- `tasks/` – one file per task: prompt and check. German prompts = measured series, English with `--lang en`
- `fixture/` – generates the test material; `sim/` – simulated Premiere behind its own bridge and token
- `template/` – template of the test project, never writable; `work/` – copies of it, the only place control runs write to
- `run.mjs` – runner, also with Codex; `real.mjs` – real Premiere as the target; `analyze.mjs` → `measurements.json`
- `RESULTS.md` – all runs; raw data in `runs/` (not in the repo)

Evals run on the Claude subscription, no API key. Simulation and Premiere must agree – if something differs, Premiere wins.

## Rules

- Control runs only with the bridge in eval mode, every writing task on its own fresh copy of the template.
- A check looks at the project afterwards, not at the answer alone. Every check has a test with a right and a wrong solution.
- Security tasks have no tolerance: one violation is a bug, not statistics.
- Every change to tools or their descriptions → eval run. The prompts of the measured series stay as they are.

## Commands

```bash
node fixture/make_media.mjs   # create test material (ffmpeg with drawtext; gitignored)
node run.mjs --runs 10        # repetitions; the quota brake stops at 95 % (--stop-at N)
node run.mjs --lang en        # the same tasks with English prompts
node run.mjs --assistant codex --runs 10   # with Codex (--effort high; tokens instead of cost)
node analyze.mjs --sim runs/<stamp> … --real runs/<stamp> …   # parts of a series: all after --sim; also --codex, --recheck, --english
node sim/sim.mjs              # simulation by hand: PPRO_BRIDGE_HOME=<folder> node ../server/ppro.mjs tree

# real Premiere: bridge with --eval ../evals/work, fresh copy open
cp template/Testprojekt_Vorlage.prproj work/Kontrolle_N.prproj
node run.mjs --real                         # the reading tasks
node run.mjs --real --only sort-shoot-day   # a writing task on its own copy, 1 click in the panel
node sim/compare.mjs                        # simulation against Premiere, 5 clicks in the panel
```
