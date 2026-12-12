# docs/ – handbook, report, video

`handbook.html` (all tools, panel, rules), `report.html` (measurement), shared style and language switch in `page.css` and
`page.js`, `video/` (how it was made: `video.md`), `watch.html` (player for the video). All three pages are published with GitHub
Pages, and the README links to them; each starts with a link back to GitHub.

- Bilingual: English in the markup, German as a dictionary via `data-i18n`. A new text gets its German version right away.
- Readable from 360 px without sideways scrolling, light and dark, with a jump to the top. Before committing, check in the browser
  at 360 px and on the desktop.
- Worded generally (not “this Mac”), naming the supported operating systems. Nothing is loaded from other servers.
- Measured values come unchanged from `evals/measurements.json`; tests compare the pages and `README.md` with it. New measurements
  → update the report; the end card of the video names figures too.
- New tool, command or rule → update the handbook in the same commit.
- Under both pages, in `README.md` and `LICENSE`: “© 2026 Alexander Fuchs · Alle Rechte vorbehalten / All rights reserved”. No
  open-source licence.
