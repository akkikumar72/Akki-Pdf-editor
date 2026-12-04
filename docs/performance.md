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
| Group delete: remove 500 of 2,000 operations | 0.71 ms | 0.021 ms | 34× |
| Group move: translate 500 of 2,000 operations | 0.74 ms | 0.067 ms | 11× |
| Editable runs for one page (canvas) | 0.098 ms | 0.038 ms | 2.6× |
| Drag start: alignment guides | 0.084 ms | 0.059 ms | 1.4× |
| Ink commit: simplify an 8,000-point stroke | 0.22 ms | 0.37 ms | 0.6× (slower, now bounded error; see INV-14) |

What changed:

- **Load:** every text item was compared with every run of every page
  (O(n²) over the document). Runs are now indexed per page and per 8pt line
  band, which is O(n). The 2.2 s main-thread freeze on a 200-page PDF is gone.
- **Group edits:** `Array#includes` inside `map`/`filter` became `Set` lookups.
- **Canvas:** the canvas no longer re-runs the superseded-run filter on
  extraction output (that was also a correctness bug, INV-10).

Every optimised function has an equivalence property test against a frozen
copy of the original (`tests/properties/equivalence.property.test.ts`).

## Page load and bundle

Production builds (`bun run build`), all JavaScript and CSS the app can load:

| | `main` | This branch |
|---|---:|---:|
| JavaScript, gzip | 772 kB, one chunk | 391 kB (**−49%**), of which the start page loads 73 kB |
| JavaScript, raw | 2,020 kB | 1,129 kB (−44%) |
| CSS, gzip | 27.3 kB | 15.0 kB (−45%) |
| Production packages in the licence notices | 98 | 25 |

The editor route and the PDF engine (pdf-lib, PDF.js) load on demand, so the
start page needs 73 kB instead of 772 kB. The start page prefetches the editor
and engine chunks one second after it settles, so opening a PDF does not wait
on the network. Removing features dropped react-select (and its styling
packages), fflate and perfect-freehand from the bundle, and fontkit to a
test-only dependency. Stylesheets stay in the entry bundle in their original
order: lazy-loading a stylesheet moves it after `app.css` and changes which
rule wins ties.

## Large documents in the browser

`scripts/measure-large-document.ts` opens a generated PDF (41 text runs per
page) in headless Chromium and times each action in the page until the
editor is idle again. Production builds of `main` and this branch, medians of
3 for the page edits.

| Action | 200 pages: main → branch | 500 pages | 1,000 pages |
|---|---:|---:|---:|
| Open | 471 → 266 ms | 1,629 → 425 ms | 4,366–5,421 → 807 ms (**5–7×**) |
| Rotate page | 723 → 30 ms | 2,432 → 81 ms | 7,115 → 173 ms (**41×**) |
| Add page | 709 → 39 ms | 2,435 → 112 ms | 7,064 → 255 ms (**28×**) |
| Delete page | 714 → 32 ms | 2,454 → 80 ms | 7,059 → 163 ms (**43×**) |
| Undo a page edit | 614 → 64 ms | 2,181 → 79 ms | 6,799 → 162 ms (**42×**) |
| Main thread blocked while opening | 110 → 0 ms | 1,022 → 0 ms | 4,395 → 0 ms |
| Main thread blocked, rotate with the page rail open | 672 → 0 ms | 4,680 → 0 ms | 1,380 → 0 ms |

`main`'s times vary by about 25% between runs (two 1,000-page opens took
4,366 and 5,421 ms); the branch's stay within a few percent.

What changed:

- **Page edits extract nothing.** Insert, delete and rotate used to run
  PDF.js text extraction over the whole document again. They now derive the
  next text from the current one: shift page indexes, drop the deleted page,
  keep a rotated page's text as is (/Rotate only changes how the page is
  shown, so PDF.js reports the same geometry). A property test
  checks the derived text equals a fresh PDF.js extraction of the new bytes.
  Crop still extracts again.
- **Undo is free.** Each document revision's extraction is cached by its
  bytes, so undoing or redoing a page edit reuses it.
- **Saving yields less.** pdf-lib yielded to the event loop every 50 objects
  while saving; it now yields every 10,000 (same bytes out).
- **The page rail draws only visible thumbnails.** All 1,000 were rendered
  on every edit, and each Document re-mount raced PDF.js's teardown (the
  "sendWithPromise" crash). Thumbnails are virtualised and each revision gets
  its own keyed Document.
- **Opening skips repeated font loads.** Extraction loaded every page's
  operator list only to read its fonts' names. Fonts are document-wide, so a
  page whose fonts are already loaded skips it: about 1,100 → 860 ms on the
  1,000-page open. Extraction also no longer asks PDF.js to keep every
  embedded font program in memory.

These numbers are bounded by PDF.js parsing in its worker and pdf-lib
re-serialising the file, which this branch did not change.

## Test suite

| Command | `main` (1,274 tests) | This branch (1,068 tests) |
|---|---:|---:|
| `bun run test:coverage` | 10.2 s | 5.2 s |
| `bun run test` | 4.7 s | 4.1 s |

Most of the time went to booting jsdom for every file. Pure-logic suites now
run in plain Node (see `vitest.config.ts`). The branch has fewer tests because
the removed features took about 350 with them, and adds property tests, Z3
proofs and real-browser properties, which run thousands of generated cases.

## What changed for users, and what did not

`scripts/compare-builds.ts` drives both builds through the same journeys:
the start page (desktop and mobile), the sample invoice with every panel and
every tool, source-text editing, adding and dragging text, undo/redo,
history, every drawing, annotation, stamp and link tool,
select/resize/marquee, erasing, page add/rotate/delete, zoom, crop and undo,
session restore after a reload, and the mobile editor. At each checkpoint it
compares the screenshot pixels, the accessibility tree, and every visible
element's position and size (to 0.01px) with its colour, font, transform and
other key styles.

Before any feature was removed: 119 of 120 checkpoints identical (the one
difference was one anti-aliased pixel), and all 9 exported files identical.

After removing seven features, the comparison runs with
`COMPARE_HIDE=".app-header, .workspace-nav"`, which hides the header and the
sidebar's panel buttons on both builds, because both lost controls on
purpose. Result:

- **Identical to main:** all three exported PDFs; the page, zoom, crop and
  reload screens pixel for pixel; every drawing, shape, annotation, link and
  selection screen except the 93 px at the bottom of the All-tools list,
  which now ends with "Stamps & marks" instead of the signature and form
  tools.
- **Different, intended:** the start page copy (no Support links, "Stamp &
  mark" instead of "Sign & fill", "Export your PDF"); the Annotate panel
  (it now holds stamps and marks); the Export panel (PDF only); Help (no
  Find shortcut); edited text, which renders in the catalog font the picker
  shows instead of the PDF's own font; the inline toolbar's font picker,
  now a plain select of the same width.

No console errors on either build.

## Not faster

PDF.js parsing and rendering and pdf-lib saving dominate opening, page edits
and exports on large files. They are library code and were not changed.
