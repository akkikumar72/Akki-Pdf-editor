# Property tests for every fixed bug

Every bug fixed in this repository's history, mined from `git log` (including
fixes bundled inside feature and audit commits) and from the audit notes in
`plans/README.md`, restated as a property: a statement over all inputs that
fails on the code before the fix and passes after it. The tests live in
`tests/properties/regressions.*.property.test.ts(x)`; each `describe` names
the bug id and its fix commit.

Bugs that look like fixed values (copy text, a CSS z-index, one key on one
menu) are stated over the inputs around them: every checkout setting, every
screen width, every focus position. Two need real layout and run as
properties in Chromium.

The geometry fixes below marked "Z3" are also proved for every real input
in `tests/proofs/invariants.proof.test.ts` (see `docs/invariants.md`).

## Data export and Find — `regressions.export.property.test.ts`

| Bug | Fix | Property |
|---|---|---|
| csv-formula-basic | f1e7d6b | CSV and XLSX prefix exactly the cells a spreadsheet could evaluate, and keep every other cell verbatim |
| csv-formula-lf | 755d07e | (same property; inputs include a leading `\n`, `\r`, `\t`) |
| csv-formula-ws | e9a7d80 | (same property; inputs include leading spaces and NBSP) |
| export-edit-aware | 2dafdba | A replacement covering a source run exports its own text, never the original |
| export-zero-area | 2dafdba | A zero-area run is never counted as covered |
| manual-whiteout-leak | e9a7d80 | A whiteout text op without a source rect hides the originals under its rect from exports and Find |
| later-cover-hides-added | c899419 | Added text is hidden by a later whiteout and kept when the whiteout came first |
| find-narrow-cover | c899419 | A cover smaller than half the run never hides it; growing a cover never un-hides a run |
| find-case-fold | e9a7d80 | Every match is an in-bounds slice that folds to the query; Replace All changes length by exactly (\|r\| − \|q\|) per match |
| row-grouping-first-match | e9a7d80 | Binary-search row grouping equals the original first-match scan (`equivalence.property.test.ts`) |

## PDF writers — `regressions.writers.property.test.ts`

Run against real pdf-lib documents and real WinAnsi standard fonts.

| Bug | Fix | Property |
|---|---|---|
| per-op-isolation | e9a7d80 | `savePdf` always resolves and reports exactly the operations it could not encode |
| mask-opaque | 357e47a | A whiteout replacement's mask is fully opaque at any opacity |
| mask-fail-closed | 2925759 | …and is painted first, even when the text cannot be encoded |
| mask-anchor | 09ccb76 | …at the source rect, wherever the text was moved |
| atomic-writers | 2fd4c03, c899419 | A stamp, note or callout with unencodable text throws before painting anything |
| tab-probe | 246c0a6 | Tabs, line separators, backspace and vertical tab never make an encodable edit fail |
| redaction-text-clean | 765b56d | A redaction draws exactly its cleaned, trimmed overlay text over a full-strength mask |
| callout-text-clean | 765b56d | A callout draws exactly its cleaned text and always keeps its box |
| text-no-maxwidth | cac1a75 | Replacement text is never soft-wrapped by pdf-lib |
| fill-nan | f1e7d6b | Any fill string yields no fill or a finite in-gamut colour |
| link-export-sanitize | f1e7d6b, 412a49b | A URL link is written only when it survives `sanitizeUrl` |
| line-direction | 765b56d | A line runs start → end; arrowheads open back from the end |
| multiline-export | plan 024 (fixed on this branch) | Multi-line text exports every line, aligned on its own, one font size apart |

## Text geometry, selection and placement — `regressions.geometry.property.test.ts`

| Bug | Fix | Property |
|---|---|---|
| ghost-text-cover | 2c16def | The cover reaches below the run and is never thinner than half a line; overlap is symmetric (Z3) |
| cover-clips-line-above | 97ead00 | The cover never reaches above the glyph ascent (Z3) |
| baseline-padding-noop, export-baseline | 4b92612, 2c16def | The overlay baseline equals the export baseline at any size and zoom (Z3) |
| new-text-placement | b5f77b3, 974ee31 | A new text box is one line tall and centred on the click |
| font-size-rounding | cac1a75 | Editing a run keeps its fractional font size exactly |
| false-bold | ae1005b | A real font name's weight wins over pixel sampling |
| reimport-duplicate-text | 9b09e2f | Text repainted at a run's origin supersedes the whole run; collapsing only ever drops items |
| ink-drag | 92bfdea, 71b731a | Moving any operation moves every point it draws by the same delta |
| leader-endpoint-translate | cac1a75, 765b56d | …absent endpoints stay absent; cropping shifts every kept point by the crop origin |
| ink-duplicate-skew | 71b731a | A duplicate stays on the page, keeps its stroke shape, gets a new id |
| duplicate-remask | 92bfdea | A duplicated replacement never carries the source mask |
| crop-callout-leader | 765b56d | A crop keeps a callout exactly when its box or any part of its leader is visible (exact integer reference) |
| toolbar-overflow | 599d317 | The inline toolbar always fits the page and only moves when it would not (Z3) |
| drag-clamp | f1e7d6b | Clamping keeps a box on any page ≥ 1pt and is idempotent |
| remove-keeps-selection | 6a7e1f1 / 51ce799 | Deleting operations deselects exactly them |
| image-fit guard | e264f5a | A placed image keeps its aspect ratio, fits its box, is never upscaled |
| ink-page-clamp guard | cac1a75 | Every committed ink point stays half a stroke inside the page |
| stroke-simplify guard | cac1a75 | Simplifying keeps both endpoints and only input points, in order |
| check-mark guard | d0384b1 | A check or cross mark is centred on the click |

## State, persistence and input validation — `regressions.state.property.test.ts`

| Bug | Fix | Property |
|---|---|---|
| undo-survives-page-ops | 2fd4c03, c899419 | Undoing a document edit restores operations and selection; history stays ≤ 80 steps, ≤ 6 snapshots, ≤ 256 MB |
| retired-table-region | e9a7d80 | Restored sessions never contain a retired type and keep the rest in order |
| session-count-parity | 2925759 | The recent list reports exactly the number of edits a restore brings back (fake IndexedDB) |
| patch-id-type | d40aa6d (runtime hole fixed on this branch) | An update can never re-key or re-type an operation |
| sanitize-url | f1e7d6b | A sanitized URL is http(s) or a bare mailto, and sanitizing is idempotent |
| url-credentials | 2fd4c03 | …with no username or password |
| mailto-delegation | 2fd4c03 | …a mailto equals the strict email sanitizer's output |
| mailto-query | 246c0a6 | …and never carries `?` |
| (control characters) | f1e7d6b | A control character anywhere rejects the link |
| phone targets | 412a49b | A phone link is `tel:` + 3–15 digits, idempotently |
| atob-guard | f1e7d6b | Data URLs round-trip any bytes; malformed ones fail with a readable error |
| img-src-guard | f1e7d6b, e264f5a | Only PNG/JPEG base64 data URLs reach an `<img>`, unchanged |
| ink-point-clamp | d328c6d | A signature sample is clamped inside the pad, keeps its pressure, idempotently |
| file-magic-bytes | f1e7d6b | A file is accepted exactly when non-empty, within the limit, and starting with the right magic bytes |
| checkout-link guard | 8716862 | Only persistent Polar checkout links over plain https are used |
| spa-rewrite | 04eb4e6, 246c0a6 | Deep links fall back to the app; assets and licence files never do |
| hsts | 755d07e | Every path gets the two-year HSTS header with preload |

## Components, gestures and hooks — `regressions.ui.property.test.tsx`

Rendered in jsdom through the same harnesses as the example tests.

| Bug | Fix | Property |
|---|---|---|
| download-revoke | 92bfdea | No object URL is revoked before timers run; each is revoked exactly once after |
| ink-png-guard | d328c6d | Whatever `toDataURL` returns (or throws), the signature export is null or passes `safeImageSrc` |
| font-ready-early, font-promise-leak | 85af05c, 4b92612 | Over any interleaving of register/ensure calls and load outcomes: one FontFace per key, consistent answers, nothing used before it loads, no reload after settling |
| multiline-flattened | 765b56d | `<br>` breaks and LF, CRLF or CR in `innerText` reach the model as `\n` |
| link-edit-blur | 755d07e | After blur the stored href is `sanitizeUrl(typed) ?? ""` |
| font-size-keystroke | 2dafdba | Typing shows exactly what was typed; only blur clamps to 6–96 |
| pointercancel-commit, escape-commit | 2fd4c03, 765b56d | A cancelled or escaped drag commits nothing, for any path and tool |
| cancelled-drag-click | this branch | After a cancelled drag the next real click still places (counterexample found here; fixed) |
| drag-single-commit, drag-any-tool | 61608af, b5f77b3 | A drag commits exactly one translate, the final pointer offset, with every tool |
| stray-op-after-drag | b5f77b3, 974ee31 | The click after a real drag creates nothing, with every tool |
| group-drag-clamp | 765b56d | A group moves by one shared offset and every member stays on the page |
| busy-disable (keyboard) | 765b56d | A disabled canvas ignores Delete, Backspace and arrow keys |
| hint-banner | fc15df6 | The hint shows for under 4 s, and stays while a drawing gesture lasts |
| group-dup-selection | 2fd4c03 | Duplicating n operations selects exactly the n clones |
| fingerprint-stable | 2fd4c03 | Any sequence of page edits, crops, undos and redos keeps the document fingerprint |
| concurrent-doc-mutation | 765b56d | A burst of document edits runs one engine call until the first settles |
| sig-pointer-isolation | 35d1af5, 0d6258b | Strokes only hold samples from one pointer; a cancelled stroke is dropped |
| error-boundary | 2fd4c03 | Any thrown value shows the recovery fallback, including `0`, `""` and `false` (counterexample found here; fixed) |
| placeholder-discard | 974ee31 | Ending an edit removes a new box left empty or at its placeholder, and never a replacement |
| stale-embedded-font | 24772c9 | After any catalog font pick, the overlay drops the embedded face in the same render |
| native-img-drag | 5657f47 | No image or signature overlay, selected or not, can start a native browser drag |
| busy-disable (pointer) | 765b56d | The canvas is `inert` exactly when disabled, with every tool |
| text-layer-observer | 4b92612 | Style changes outside the PDF text layer never re-run the span scan |
| png-export-chrome | 92bfdea, 71b731a | The selection never changes what any export receives (the PNG export is gone; the rule stays) |
| pricing-copy | 7b20a7f | For any checkout setting the tier shows "$29" and "$10 minimum", and links out only to a valid checkout |
| ribbon-escape | 2fd4c03 | From any focus inside the open history, Escape closes it and refocuses its button |
| escape-precedence | 765b56d | At any width and on any panel, Escape closes the sidebar only on narrow screens and only when nothing claimed it |

## Real layout — `tests/e2e/properties.spec.ts`

Run by Playwright in Chromium, because jsdom has no layout.

| Bug | Fix | Property |
|---|---|---|
| glyph-clip-css | 3f72b01 | No box between a text overlay and the page clips its glyphs, at any font size, zoom and text |
| tools-row-z-index | e3372dd | Nothing covers the centre of any tool button, at any screen width |

## Form fields and fonts — `regressions.forms.property.test.ts`

| Bug | Fix | Property |
|---|---|---|
| radio-group-merge | 765b56d | Radios share a field exactly when their sanitized group names match; names stay unique; each group keeps its own choices after save and reload |
| embedded-glyph-guard | 0cb46cb | The document's font is reused exactly when it has a glyph for every drawn character (line breaks and tabs excluded, counterexample found here; fixed); export always succeeds |

## Engine and persistence — `regressions.engine.property.test.ts`

| Bug | Fix | Property |
|---|---|---|
| pdfjs-destroy | f1e7d6b | Every PDF.js document opened for extraction or metadata is destroyed exactly once, whichever page call fails |
| imported-link suppression | 412a49b | Export strips exactly the source links mirrored as operations and keeps every other one |
| idb-self-heal | 2925759 | After any mix of forced closes and version changes every save lands, reopening only when needed |

## Bugs the properties found

Writing these properties surfaced bugs that were still open on `main`. All are
fixed on this branch, and the property now guards each one:

- Multi-line text failed PDF export (plan 024).
- An `update` could re-key or re-type an operation at runtime.
- The first click after a cancelled drag was swallowed.
- Throwing a falsy value blanked the page instead of showing the error fallback.
- Line breaks and tabs stopped multi-line text from reusing the document's font.

The invariant checks and Z3 found more, including a float64 rounding
difference in export row grouping; see `docs/invariants.md`.

Speeding up page edits also found one, now covered by
`tests/e2e/pageEdits.spec.ts`: two page edits in a row crashed the page
("Cannot read properties of null (reading 'sendWithPromise')"). React-pdf
re-used one Document for the new bytes while PDF.js was still tearing the
old one down. Each revision now gets its own keyed Document.

Kept as is: radio groups are identified by their sanitized name, so "a b", "a_b"
and "a.b" share one group. `formFieldWriter.test.ts` asserts this deliberately
("Approval status" and "Approval_status" are one group).
