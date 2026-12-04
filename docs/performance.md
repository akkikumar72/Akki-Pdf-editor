# Performance

Measured on an Apple Silicon laptop (Node 26, Vitest 4 bench, Vite 8 build) on
branch `akash/speed-prune-invariants` against `main` @ `93b1920`.
Reproduce with `bun run bench` and `bun run build`.

The synthetic document is 200 pages × 50 lines × 6 items (60,000 text items)
with 400 edit operations, a size a long contract or report reaches.

## Hot paths

| Path | Before | After | Speed-up |
|---|---:|---:|---:|
| Text grouping on document load (`collapseSupersededPaintRuns`, whole document) | 2,214 ms | 7.6 ms | **≈290×** |
| Find: text still searchable under 400 edits | 39.8 ms | 0.43 ms | **≈90×** |
| Group delete: remove 500 of 2,000 operations | 0.71 ms | 0.021 ms | 34× |
| Group move: translate 500 of 2,000 operations | 0.74 ms | 0.067 ms | 11× |
| TXT export, whole document | 33.7 ms | 5.1 ms | 6.6× |
| CSV export, whole document | 36.5 ms | 7.8 ms | 4.7× |
| Editable runs for one page (canvas) | 0.098 ms | 0.038 ms | 2.6× |
| Find, per keystroke (60,000 items) | 3.2 ms | 1.8 ms | 1.7× |
| Drag start: alignment guides | 0.084 ms | 0.059 ms | 1.4× |
| Ink commit: simplify an 8,000-point stroke | 0.22 ms | 0.37 ms | 0.6× (slower, now bounded error; see INV-14) |

What changed:

- **Load:** every text item was compared with every run of every page
  (O(n²) over the document). Runs are now indexed per page and per 8pt line
  band, which is O(n). The 2.2 s main-thread freeze on a 200-page PDF is gone.
- **Find and exports:** each item was tested against every cover on every
  page. Covers are now grouped by page. Find also caches its reading order and
  case folds per item list.
- **Group edits:** `Array#includes` inside `map`/`filter` became `Set` lookups.
- **Canvas:** the canvas no longer re-runs the superseded-run filter on
  extraction output (that was also a correctness bug, INV-10).

Every optimised function has an equivalence property test against a frozen
copy of the original (`tests/properties/equivalence.property.test.ts`).

## Page load

| Landing page (`/`) | Before | After |
|---|---:|---:|
| JavaScript, gzip | 779 kB | 74 kB (**10.5× less**) |
| JavaScript, raw (parse and compile) | 2,020 kB | 227 kB (8.9× less) |
| CSS, gzip | 27.2 kB | 18.2 kB (1.5× less) |
| CSS, raw | 160.6 kB | 100.9 kB |
| Chunks | 1 | entry + lazy editor, engine and pricing chunks |

The editor route, the PDF engine (pdf-lib, fontkit, PDF.js) and the pricing
pages now load on demand. The landing page prefetches the editor and engine
chunks one second after it settles, so opening a PDF does not wait on the
network. Stylesheets stay in the entry bundle in their original order:
lazy-loading `pricing.css` put it after `app.css` and changed which rule won
ties, which the build comparison below caught.

## Large documents in the browser

`scripts/measure-large-document.ts` opens a generated PDF (41 text runs per
page) in headless Chromium and times each action in the page until the
editor is idle again. Production builds of `main` and this branch, medians of
3 for the page edits.

| Action | 200 pages: main → branch | 500 pages | 1,000 pages |
|---|---:|---:|---:|
| Open | 470 → 280 ms | 1,701 → 478 ms | 4,366 → 869 ms (**5×**) |
| Rotate page | 759 → 29 ms | 2,547 → 73 ms | 6,578 → 163 ms (**40×**) |
| Add page | 742 → 38 ms | 2,512 → 129 ms | 6,639 → 263 ms (**25×**) |
| Delete page | 755 → 31 ms | 2,581 → 73 ms | 6,574 → 171 ms (**38×**) |
| Undo a page edit | 656 → 57 ms | 2,288 → 63 ms | 6,090 → 163 ms (**37×**) |
| Main thread blocked while opening | 98 → 0 ms | 1,052 → 0 ms | 3,293 → 0 ms |
| Main thread blocked, rotate with the page rail open | 795 → 0 ms | 4,770 → 0 ms | 2,235 → 0 ms |

What changed:

- **Page edits extract nothing.** Insert, delete and rotate used to run
  PDF.js text extraction over the whole document again. They now derive the
  next text from the current one: shift page indexes, drop the deleted page,
  keep a rotated page's text as is (/Rotate only changes how the page is
  shown, so PDF.js reports the same geometry). A property test
  checks the derived text equals a fresh PDF.js extraction of the new bytes.
  Crop still extracts again, and keeps the font keys of unchanged font
  programs so styled overlays keep their fonts.
- **Undo is free.** Each document revision's extraction is cached by its
  bytes, so undoing or redoing a page edit reuses it.
- **Saving yields less.** pdf-lib yielded to the event loop every 50 objects
  while saving; it now yields every 10,000 (same bytes out).
- **The page rail draws only visible thumbnails.** All 1,000 were rendered
  on every edit, and each Document re-mount raced PDF.js's teardown (the
  "sendWithPromise" crash). Thumbnails are virtualised and each revision gets
  its own keyed Document.
- **Opening skips repeated font loads.** Extraction loaded every page's
  operator list only to read its fonts' metadata. Fonts are document-wide,
  so a page whose fonts are already loaded skips it: about 1,100 → 860 ms on
  the 1,000-page open.

These numbers are bounded by PDF.js parsing in its worker and pdf-lib
re-serialising the file, which this branch did not change.

## Test suite

| Command | Before (1,274 tests) | After, same tests | After (1,364 tests) |
|---|---:|---:|---:|
| `bun run test:coverage` | 10.2 s | 4.5 s | 6.3 s |
| `bun run test` | 4.7 s | 3.7 s | 4.9 s |

Most of the time went to booting jsdom for every file. Pure-logic suites now
run in plain Node (see `vitest.config.ts`). The time saved there now pays for
the 90 new property tests, which run thousands of generated cases.

## Nothing else changed

`scripts/compare-builds.ts` drove both builds (main and this branch) through 120
checkpoints in 7 journeys: landing and pricing pages (desktop and mobile), the
sample invoice with every panel and all 34 tools, source-text editing, adding
and dragging text, Find & Replace, undo/redo, history, every drawing,
annotation, stamp, link, signature and form tool, select/resize/marquee,
erasing, page add/rotate/delete, zoom, crop and undo, session restore after a
reload, and the mobile editor. At each checkpoint it compared the screenshot
pixels, the accessibility tree, every visible element's position and size
(to 0.01px) and its colour, opacity, background, font, transform, filter,
border, shadow, outline, stroke and fill.

Result: 119 of 120 checkpoints identical, and all 9 exported files (PDF, TXT,
CSV, XLSX) identical in content. The one difference is a single anti-aliased
pixel on the delete-page icon, with identical layout and styles. No console
errors on either build. Runs of main against itself showed the same rare
flakes as main against the branch, all from timing (late font loads, clicks
before a re-render settled), and none reproduced on a rerun.

## Not faster

PDF.js parsing and rendering and pdf-lib saving dominate opening, page edits
and exports on large files. They are library code and were not changed.
