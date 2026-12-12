# plugin/ – UXP panel

No modules: `index.html` loads the scripts one after the other, they share one scope.

- Also in Node (simulation, tests): `allowed.js` (allowlist `ALLOWED`), `auth.js` (handshake), `plan.js` (sort plan),
  `timeline.js` (rough cut: checks, placement), `errors.js` (error codes), `lang.js` (texts in English and German)
- Only in Premiere: `project.js` (bins, `tx`), `clips.js` (properties, markers), `commands.js` (exactly `ALLOWED`),
  `plan-panel.js` (plan and its buttons), `index.js` (connection)

## Rules

- A plan is applied only by the click in the panel; `plan_sort` itself changes nothing.
- Write only into new timelines and bins. Only exception: clip markers on source clips – add only; they appear in every timeline
  with the clip (accepted deliberately). Markers are unique per timeline or clip by name + start, so the colour step never hits an
  existing one.
- Check everything before the first write step: all or nothing.
- Every error carries a code from `errors.js`, no bare `new Error` in commands.
- Undo through `tx` with a name: one step per new bin, three for an applied plan, up to six for a rough cut (format, place, trim,
  move, markers, colours), one or two for clip markers. A new timeline is recorded by Premiere itself as “Create” + “Overwrite”;
  the API offers import and save as no action (import: undo still to be checked live).
- Read bin items and timelines only through `itemsOf`/`sequencesOf`, project columns only by `ColumnID` – column names are in the
  language the project was created in.
- The panel and its undo steps follow Premiere's UI language, the names a sort plan creates its `language` (default `en`). Every
  text in both languages.
- The simulation mimics the panel: if you change behaviour here, change `evals/sim/` too and compare with real Premiere.
