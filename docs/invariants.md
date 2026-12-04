# Invariants

The rules below were implicit: the code relied on them, but nothing stated or
checked them. Each one is now stated here and checked in
`tests/properties/invariants.property.test.ts` (`INV-nn` in the test names).

How each one is established:

- **Proof**: a short argument over real numbers from the code itself. Floating
  point can add rounding, so the property test checks it with a tolerance.
- **Machine-checked (Z3)**: `tests/proofs/invariants.proof.test.ts` writes the
  function and its claim in SMT and asks the Z3 solver for a counterexample.
  "unsat" means none exists for any real (or integer) input. A "sat" answer
  is replayed on the shipped function before it counts, and a property test
  checks each SMT transcription against its TypeScript function.
- **Exhaustive**: every input in a bounded domain is checked (bounded model
  checking).
- **Property**: falsification with fast-check over hundreds to thousands of
  random and adversarial inputs per run. Not a proof.
- **Counterexample**: the invariant was false on `main`. The test pins the
  counterexample, and the fix is on this branch unless marked "kept".

| ID | Invariant | Status |
|---|---|---|
| INV-01 | Viewport ↔ PDF coordinate conversions are inverse | Z3 + property |
| INV-02 | `clampRect` keeps a box on the page | Z3 for pages ≥ 1pt; counterexamples below 1pt and by one float64 ulp (kept) |
| INV-03 | Moving an operation is a group action | Proof + property |
| INV-04 | Undo exactly reverses a fresh step; redo reapplies it | Exhaustive (59,049 sessions) + property |
| INV-05 | Every undo step records a visible change | Counterexample, fixed; exhaustive |
| INV-06 | The selection only holds live operations | Counterexample, fixed; exhaustive |
| INV-07 | Coalescing never reaches across an undo | Counterexample, fixed |
| INV-08 | Page insert/delete keep every page reference on the same page | Counterexample, fixed; Z3 |
| INV-09 | Reading order does not depend on extraction order | Counterexample, fixed; proof |
| INV-10 | The canvas edits exactly the text Find and exports see | Counterexample, fixed |
| INV-11 | XLSX output is well-formed XML | Counterexample, fixed; proof |
| INV-12 | Link sanitizers are idempotent and round-trip the dialog | Proof + property |
| INV-13 | An emitted `mailto:` is one bare address, even percent-decoded | Counterexample, fixed |
| INV-14 | Stroke simplification stays within √2 × tolerance | Counterexample, fixed; proof, key lemma by Z3 |
| INV-15 | The eraser removes exactly the ink it touches | Property (precision limit stated) |
| INV-16 | Snapping moves a box ≤ tolerance and never resizes it | Proof + property |
| INV-17 | Cover significance is monotone in overlap | Z3 + property |
| INV-18 | Case-sensitive Replace All equals `split/join` | Proof + property |
| INV-19 | Form-field names are stable and unique | Property |
| INV-20 | Stamp dates parse back; export names are safe | Property |
| EQ-1..4 | Each optimised hot path equals the original it replaced | Proof sketch (EQ-1 bucket bound by Z3) + property; EQ-4 float64 counterexample, fixed |
| EQ-5 | Text derived after a page edit equals re-extracting the new bytes | Counterexample (font keys), fixed; property with real PDF.js |
| EQ-6 | Skipping already-loaded fonts' operator lists extracts the same content | Property with real PDF.js |

## Proofs and counterexamples

### INV-01 Coordinate round trips

`pdfPointToViewport` maps `(x, y)` to `(x·s, (H − y)·s)`, and
`viewportPointToPdf` maps `(u, v)` to `(u/s, H − v/s)`. For `s ≠ 0`:
`(x·s)/s = x` and `H − ((H − y)·s)/s = y`. Rects are the same per corner. Z3
proves both round trips for every `s > 0`. In floating point the test checks
relative error ≤ 1e-9.

### INV-02 `clampRect`

For page width `W ≥ 1`: `w' = max(1, min(w, W))` lies in `[1, W]`, so
`W − w' ≥ 0` and `x' = max(0, min(x, W − w'))` lies in `[0, W − w']`, giving
`x' + w' ≤ W`. Applying it again leaves `w'` and `x'` unchanged (both already
inside their clamps), so it is idempotent. Same for height.

**Counterexample (kept):** for `W < 1`, `w' = 1 > W`, so the box overflows the
page. PDF pages narrower than 1pt are not a real input.

**Counterexample in float64 (kept):** Z3, searching IEEE doubles with
round-to-nearest, found `W = 4095.9999999999995`, `w = 3.9999999999997726`:
`W − w'` rounds down to 4092, and `4092 + w'` rounds up to 4096, past the
page by 5e-13pt. Far below anything visible.

### INV-03 Translation

`translateOperation` adds `(dx, dy)` to the rect and to every point it draws:
ink points, line `start`/`end`, callout `anchor`/`elbow`. Real addition is
associative, so moving by `a` then `b` equals moving by `a + b`, and moving by
0 is the identity. A replacement's `sourceCoverRect` is deliberately not moved:
the mask stays over the original glyphs.

### INV-04..06 Undo stack

`commit` pushes an entry holding the operations from *before* the action, and
`undo` restores exactly that array (the same reference), so undo inverts every
step that was not merged into a coalesced run. The test checks this, plus
"every new step changed something" and "only live operations are selected",
after every action of all 9⁵ = 59,049 five-step sessions over a nine-action
alphabet (add, remove, update, translate, select with a ghost id, removing a
missing id, undo, redo), and over random 60-step sessions.

**Counterexamples on `main` (fixed):**
- Removing or updating a missing id (or raising the top layer, through the
  layer-order action that nothing dispatched and that is now deleted) pushed
  an undo step that changed nothing. `commit` now returns the state unchanged when
  neither the operations nor the selection changed.
- `select` accepted ids of operations that do not exist. It now keeps only
  live ids.

### INV-07 Coalescing and undo

**Counterexample on `main` (fixed):** edit X, edit Y, undo, then edit X again
within 1.4 s. The last edit merged into X's old undo step, so undo jumped past
the state the user had just returned to, and that state was lost. A new edit
now only coalesces while the redo stack is empty.

### INV-08 Page references

**Counterexample on `main` (fixed):** a link to page 4 (index 3) kept index 3
after a page was inserted before it, so it jumped to the wrong page. Insert
and delete now renumber both the page an operation sits on and an internal
link's target with the same map. A link whose target page is deleted is
removed, as the export would drop it anyway.

Proof that deleting the page just inserted at `k` is the identity: the insert
map sends `i < k` to `i` and `i ≥ k` to `i + 1`. The delete map at `k` sends
`j < k` to `j` and `j > k` to `j − 1`, and never sees `j = k` because nothing
maps there. Composed, every `i` returns to `i`. Z3 also proves, over all
integers, that both maps keep page order and nothing lands on the new page.

### INV-09 Reading order

**Counterexample on `main` (fixed):** the comparator called two items on the
same line when their middles were within 2pt, and then compared x. That is not
transitive: with middles at 705, 706.5 and 708 and x at 0, 50 and 100,
`A < B` and `B < C` by x, but `C < A` by y. `Array#sort` with such a comparator
returns an order that depends on the input order, which changed Find's match
order and could change run grouping.

`sortInReadingOrder` now sorts by a total order on `(page, −midY, x, input
index)`, sweeps down each page to assign line numbers (a new line starts when
an item's middle is more than 2pt below the current line's first item), then
sorts by `(line, x, input index)`. Line numbers depend only on the set of
items, so for distinct x the result does not depend on input order. When
lines are cleanly separated (within-line spread ≤ 2pt, gaps between lines
> 2pt), every line's first item is within 2pt of all its members and more
than 2pt from the next line, so the result equals the old comparator's on the
inputs where that comparator was consistent. The property test checks both.

### INV-10 Canvas runs versus Find and exports

**Counterexample on `main` (fixed):** extraction filters superseded paint runs
once, and the canvas filtered the result a second time. The filter depends on
order and is not idempotent: three items at one origin with heights 8, 14 and
3.92 keep two items after the first pass and one after the second. The canvas
then hid text that Find and the data exports still treated as visible.
`groupEditableTextRuns` now takes extraction output as is, and it partitions
its input into consecutive groups, so every extracted item lands in exactly
one run.

### INV-11 XLSX well-formedness

**Counterexample on `main` (fixed):** a cell containing U+0001 (which broken
PDF ToUnicode maps produce) made `sheet1.xml` invalid XML, so the whole
workbook failed to open. Cells are now stripped of every character outside
XML 1.0's `Char` production before formula neutralization and escaping. The
remaining characters match that production by construction, and the
stripping happens first so a leading control character cannot hide `=`.

### INV-12 Link sanitizers

`sanitizeUrl` returns the WHATWG serialization of a parsed URL, and
re-parsing a serialization yields the same URL, so it is idempotent. Emails
and phone numbers re-run the same checks on the same address or digits. The
properties dialog stores each kind's raw value and resolves it through the
same sanitizer, so `resolveLinkDraft(draftFromTarget(t))` returns `t` for any
sanitized `t` (pages within range).

### INV-13 `mailto:` smuggling

**Counterexample on `main` (fixed):** `victim@example.com%3Fbcc=attacker%40evil.com`
has no literal `?` and one literal `@`, so it passed. A mail client that
percent-decodes the address reads a hidden `bcc`. Raw control characters such
as U+0000 also passed and reached the PDF's `/URI`. The address is now checked
both raw and percent-decoded, and a malformed escape is rejected.

### INV-14 Stroke simplification error bound

**Counterexample on `main` (fixed):** simplification only tested the latest
dropped point against the newest segment, so on a smooth arc each point always
looked close enough. A 300pt-radius circle committed as 7 points with 54pt of
error.

The simplifier now keeps, for the current anchor `A`, the range of directions
that keeps every dropped point within tolerance `t` of the line from `A`, and
the farthest distance `r` any dropped point reached. A dropped point `Q` with
`|AQ| > t` constrains the direction of the next endpoint `P` to within
`asin(t/|AQ|)` of the direction of `Q`. Then:

1. The distance from `Q` to line `AP` is `|AQ|·|sin Δθ| ≤ t`.
2. `Δθ < 90°`, and `P` is kept only if `|AP| + t ≥ r`, so `Q` projects inside
   `[0, |AP| + t]` along `AP`.
3. So `Q` is within `√(t² + t²) = √2·t` of segment `AP`. Z3 proves this step
   over the reals from the assumptions in 1 and 2.

Points with `|AQ| ≤ t` are within `t` of `A`. Hard corners (> 35° turns) are
still kept. The 300pt circle now commits as 33 points with 1.47pt error. The
bound holds up to 4,096 output points; longer strokes are then evenly
decimated, which can exceed it.

### INV-15 Eraser

Property only: every kept fragment point lies on the original stroke and at
least `radius + strokeWidth/2` from the eraser path. Precision limit: the
eraser treats segments shorter than √1e-9 ≈ 3.2e-5pt as points, and radii
below about 1e-8pt round to zero, so the test allows 3.2e-5pt of slack and
radii ≥ 0.01pt. Both are far below a pixel.

### INV-16 Snapping

`snapViewportRect` changes only `top` and `left`, each by a delta that
`nearestSnapDelta` has already limited to `|delta| ≤ tolerance`. When it moves
an edge, `delta = line − edge`, so that edge lands exactly on the guide.

### INV-17 Cover significance

The overlap width and height are `max(0, min(right edges) − max(left edges))`,
which never shrink when the cover grows. A cover containing the run overlaps
its whole area (ratio 1 ≥ ½); a disjoint cover overlaps nothing. Z3 proves
that a cover containing a significant cover is itself significant.

### INV-18 Replace All

With `matchCase`, `replaceAllOccurrences` scans left to right, replacing the
leftmost occurrence and continuing after it. `String#split` with a string
separator finds the same non-overlapping occurrences, so `split(q).join(r)`
gives the same string.

### INV-19 and INV-20

Property only: `sanitizeFormFieldName` is idempotent and never empty;
`uniquifyFormFieldName` never returns an existing name. A time-stamped stamp
date parses back to the same minute. `safeBaseName` only emits
`[A-Za-z0-9_-]` and never an empty name.

## Equivalence of the optimised hot paths

`tests/properties/equivalence.property.test.ts` checks that each optimised
function returns exactly what the frozen original in
`tests/properties/reference/` returns.

- **EQ-1 `collapseSupersededPaintRuns`** (per-page line-band index).
  `sameTextLine(first, item)` needs `|midY(first) − midY(item)| ≤
  max(2, max(1, min(sizes))·0.42)`, which is at most the item-only bound
  `max(2, max(1, size(item))·0.42)` used for the bucket range. Floor and
  division are monotone, so every run that can match is in the scanned
  buckets, and a spare bucket on each side covers rounding. Non-finite or
  unsafe-integer ranges fall back to scanning the whole page. The candidates
  are visited in creation order with the original predicates, so the result
  is the original's. Checked with NaN, ±Infinity, -0 and 1e300 inputs; that
  check is how the `bucket += 1` infinite loop at 1e300 was caught before
  commit.
- **EQ-2 `searchableTextItems`** and **EQ-3 data-export visibility**: covers
  are grouped by page. The original only compared covers with
  `pageIndex ===`, which never holds for NaN, so NaN pages are skipped.
- **EQ-4 export row grouping** (binary search, from `e9a7d80`).
  **Counterexample in float64 (fixed):** the search looked for the first row
  head with `head ≤ y + tolerance`, while the original tested
  `|head − y| ≤ tolerance`. Over the reals these agree (every head is at or
  above the item), but they round differently, and Z3 found doubles where
  one holds and the other does not. The search now tests `head − y ≤
  tolerance`, the original's own expression, and the witness is replayed on
  the export. **Counterexample (kept):** with NaN `y` the sort comparator is
  inconsistent and the two can differ. PDF.js transforms are always finite,
  so this never happens.
- **EQ-5 page edits** (`tests/properties/equivalence.pages.property.test.ts`):
  after any sequence of rotate, insert and delete on generated PDFs, the text,
  font programs and links derived from the previous extraction equal a fresh
  PDF.js extraction of the new bytes. **Counterexample on `main` (fixed):**
  every page edit re-extracted the document, and PDF.js names fonts per
  loaded document (`g_d3_f1` became `g_d4_f1`), so the keys text overlays
  used to find their embedded font changed under them. Derived text keeps
  its keys; crop, which still re-extracts, maps each font program back to the
  key it had.
- **EQ-6 font loading on open**: extraction loaded every page's operator list
  only to read font metadata. Fonts are document-wide, so a page whose fonts
  are already loaded now skips it. The property compares against a PDF.js
  wrapper that forces every page's operator list.

## Known divergences (kept)

- **Find versus standalone whiteout.** Data exports drop text under a
  `whiteout` operation; Find still matches it. An existing test
  (`textSearch.test.ts`, "is false for non-text operations") locks this in,
  so it is treated as a product decision rather than changed here.
- **Plans 015 and 022** (rotated-view overlay coordinates, FontFace eviction)
  remain open; see `plans/`.
