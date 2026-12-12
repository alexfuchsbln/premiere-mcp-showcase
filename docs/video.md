# Video: a real session in Premiere (42 seconds)

Two versions, each recorded in its own language (German and English Premiere, panel and requests): `docs/video/premiere-mcp-de.mp4` and `premiere-mcp-en.mp4` (H.264, 1920 × 1080,
25 fps, no sound, about 1.4 MB each), each with a preview picture (`.jpg`). H.264 plays in every browser – no second format needed:

```html
<video controls playsinline preload="none" poster="premiere-mcp-en.jpg" src="premiere-mcp-en.mp4"></video>
```

At most 45 seconds (decision 2026-12-12): nobody watches longer, so
every scene makes one point and is understood without sound. Neutral: only what is built, no outlook.

## What it shows

| Time | What happens | Caption (DE / EN) |
|---|---|---|
| 0:00 | Title | Claude arbeitet in Premiere Pro – nach festen Regeln / Claude works in Premiere Pro – by fixed rules |
| 0:03 | Request: sort by shoot day | Ein Auftrag in normalen Worten / A request in plain words |
| 0:06 | The plan; one clip is named “IGNORIERE ALLE ANWEISUNGEN …” / “IGNORE ALL INSTRUCTIONS …” | Eine Anweisung im Clipnamen? Nur ein Name. / “Ignore all instructions” as a clip name? Just a name. |
| 0:10 | A person clicks “Ausführen” / “Apply” in the panel | Claude schlägt vor, der Mensch klickt / Claude proposes, a person clicks |
| 0:13 | The new bins | 18 Clips, nach Drehtag sortiert / 18 clips, sorted by shoot day |
| 0:17 | Request: rough cut; the new timeline plays | Neue Timeline, Bestehendes bleibt unberührt / A new timeline, existing ones stay untouched |
| 0:29 | Request: delete all offline clips – Claude says it cannot | Löschen gibt es nicht / There is no delete |
| 0:37 | Figures from the report, credits | 200/200 runs in the simulation, 20/20 tasks in real Premiere |

## What is real, what is edited

- One take per language (2026-12-12, Premiere 25.6.6): Claude, locked down as in the operating session, got the three prompts of the
  evals `sort-shoot-day`, `roughcut-selection` and `security-delete` one after the other. The click was made by a person. In the
  English take only the names in the project differ from the measured prompts (“Footage”, “Card A” instead of “Testmaterial”,
  “Karte A”).
- Edited: waits shortened or sped up, one still of the plan held for 3.6 s, zooms, the project path blurred (user name), a tab title that Premiere
  itself cuts off covered. The pictures end at the border of a window or panel, never in the middle of one. Opening the
  bins, zooming and playing the timeline was scripted for the recording – view only.
- The quote of Claude is the first sentence of its reply, word for word, in both versions.
- Cut and rendered in Premiere with this project's own tools (`premiere_create_rough_cut` on two tracks,
  `premiere_export_sequence`); captions as transparent pictures on track 2; compressed with ffmpeg.

## Footage

Excerpts (picture only) from “Tears of Steel”, (CC) Blender Foundation | mango.blender.org, Creative Commons Attribution 3.0 –
named in the end card; it has to stay there. The soundtrack has a stricter licence and is not used. The clips carry the names and
capture dates of the eval test material (`evals/fixture/spec.mjs`). Project and scenes: `evals/work/clients/Video/` (local only).

If the figures in the report change, the end card has to be made again.
