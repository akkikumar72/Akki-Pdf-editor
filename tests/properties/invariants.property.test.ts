// Implicit invariants the code relies on but never stated. Each one is either
// checked here as a property (falsification over thousands of cases), checked
// exhaustively over a bounded domain, or pinned as a known counterexample.
// docs/invariants.md has the proof or the counterexample for every entry.
import fc from "fast-check";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { draftFromTarget, resolveLinkDraft } from "../../src/editor/linkTarget";
import { sanitizeFormFieldName, uniquifyFormFieldName } from "../../src/editor/formField";
import { shiftOperationsForDeletedPage, shiftOperationsForInsertedPage } from "../../src/editor/pageOperations";
import { translateOperation } from "../../src/editor/selectionModel";
import { eraseStrokeByPreparedPath, prepareStrokeEraserPath } from "../../src/editor/strokeEraser";
import { simplifyStroke, StrokeSampler } from "../../src/editor/strokeSampling";
import { ExportPipeline } from "../../src/engine/exportPipeline";
import { editReducer, initialEditState, type EditAction, type EditState } from "../../src/state/editModel";
import type { EditOperation, LinkOperation, LinkTarget, PdfPoint, TextItem } from "../../src/types/editor";
import { snapViewportRect } from "../../src/utils/alignmentGuides";
import {
  clampRect,
  pdfPointToViewport,
  pdfRectToViewport,
  viewportPointToPdf,
  viewportRectToPdf,
} from "../../src/utils/coordinates";
import { safeBaseName } from "../../src/utils/download";
import { formatStampDate } from "../../src/utils/stampDate";
import { collapseSupersededPaintRuns, groupEditableTextRuns, sortInReadingOrder } from "../../src/utils/textRunGrouping";
import { isTextRectSignificantlyCovered, replaceAllOccurrences } from "../../src/utils/textSearch";
import { sanitizeEmailToMailto, sanitizeLinkTarget, sanitizeTel, sanitizeUrl } from "../../src/utils/url";
import { referenceCompareReadingOrder } from "./reference/readingOrder";
import { operation, operations, pageLinkOperation, point, positive, record, rect, scaleArb, textItems } from "./arbitraries";

const close = (a: number, b: number, relative = 1e-9) => Math.abs(a - b) <= relative * Math.max(1, Math.abs(a), Math.abs(b));
const pageHeight = fc.double({ min: 1, max: 5000, noNaN: true });

describe("INV-01 coordinates: viewport <-> PDF conversions are inverse", () => {
  it("point and rect round trips return the input (up to rounding)", () => {
    fc.assert(
      fc.property(point, rect, pageHeight, scaleArb, (p, r, height, scale) => {
        const back = viewportPointToPdf(pdfPointToViewport(p, height, scale), height, scale);
        expect(close(back.x, p.x) && close(back.y, p.y)).toBe(true);
        const box = viewportRectToPdf(pdfRectToViewport(r, height, scale), height, scale);
        for (const key of ["x", "y", "width", "height"] as const) expect(close(box[key], r[key], 1e-8)).toBe(true);
      }),
    );
  });
});

describe("INV-02 clampRect keeps a box on the page only for pages at least 1pt wide (counterexample pinned)", () => {
  it("counterexample: a page narrower than 1pt gets a 1pt box that overflows it", () => {
    const clamped = clampRect({ x: 0, y: 0, width: 5, height: 5 }, 0.5, 100);
    expect(clamped.x + clamped.width).toBeGreaterThan(0.5);
  });
});

describe("INV-03 translation is a group action", () => {
  const delta = fc.double({ min: -300, max: 300, noNaN: true });
  it("moving by a then b equals moving by a + b, and moving by 0 changes nothing", () => {
    fc.assert(
      fc.property(operation, delta, delta, delta, delta, (op, ax, ay, bx, by) => {
        const twice = translateOperation(translateOperation(op, ax, ay), bx, by);
        const once = translateOperation(op, ax + bx, ay + by);
        expect(close(twice.rect.x, once.rect.x, 1e-12) && close(twice.rect.y, once.rect.y, 1e-12)).toBe(true);
        // -0 + 0 is +0, so compare values rather than signed zeros.
        expect(JSON.stringify(translateOperation(op, 0, 0))).toBe(JSON.stringify(op));
      }),
    );
  });
});

// A small, closed action alphabet over two fixed operations, for exhaustive checking.
const opA: EditOperation = { id: "A", type: "whiteout", pageIndex: 0, rect: { x: 0, y: 0, width: 10, height: 10 }, color: "#fff", createdAt: 1 };
const opB: EditOperation = { id: "B", type: "whiteout", pageIndex: 0, rect: { x: 20, y: 0, width: 10, height: 10 }, color: "#fff", createdAt: 2 };
const ALPHABET: EditAction[] = [
  { type: "add", operation: opA },
  { type: "add", operation: opB },
  { type: "remove", id: "A" },
  { type: "update", id: "A", patch: { color: "#000" } },
  { type: "translate", ids: ["B"], dx: 1, dy: 0 },
  { type: "select", ids: ["A", "ghost"] },
  { type: "remove", id: "ghost" },
  { type: "undo" },
  { type: "redo" },
];

function* sequences(length: number): Generator<EditAction[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const prefix of sequences(length - 1)) for (const action of ALPHABET) yield [...prefix, action];
}

/** Undo-stack invariants every reachable state must satisfy. */
function checkTransition(before: EditState, action: EditAction, after: EditState) {
  const ids = new Set(after.operations.map((op) => op.id));
  // INV-06: only live operations are ever selected.
  for (const id of after.selectedIds) expect(ids.has(id)).toBe(true);
  // INV-05: a new undo step always records a visible change.
  if (after.past.length > before.past.length && action.type !== "undo" && action.type !== "redo") {
    const changed = after.operations !== before.operations || after.selectedIds.join() !== before.selectedIds.join();
    expect(changed).toBe(true);
  }
  // INV-04: undo exactly reverses a fresh step, and redo reapplies it.
  if (action.type !== "undo" && action.type !== "redo" && after.past.length === before.past.length + 1) {
    const undone = editReducer(after, { type: "undo" });
    expect(undone.operations).toBe(before.operations);
    expect(editReducer(undone, { type: "redo" }).operations).toBe(after.operations);
  }
}

describe("INV-04..06 undo/redo: exhaustive over every 5-step session of a 9-action alphabet (59,049 sessions)", () => {
  it("undo inverts each step, redo reapplies it, no step is empty, and the selection only holds live operations", () => {
    let sessions = 0;
    for (const session of sequences(5)) {
      let state = initialEditState;
      for (const action of session) {
        const next = editReducer(state, action);
        checkTransition(state, action, next);
        state = next;
      }
      sessions += 1;
    }
    expect(sessions).toBe(ALPHABET.length ** 5);
  });

  it("the same invariants hold for random long sessions over random operations", () => {
    const actionFor = (state: EditState) => {
      const id = fc.constantFrom(...state.operations.map((op) => op.id), "ghost");
      return fc.oneof(
        operation.map((op) => ({ type: "add" as const, operation: op })),
        id.map((target) => ({ type: "remove" as const, id: target })),
        id.map((target) => ({ type: "update" as const, id: target, patch: { opacity: 0.5 } })),
        fc.record({ type: fc.constant("translate" as const), ids: fc.array(id, { maxLength: 2 }), dx: fc.integer({ min: -3, max: 3 }), dy: fc.constant(1) }),
        fc.array(id, { maxLength: 3 }).map((ids) => ({ type: "select" as const, ids })),
        fc.constant({ type: "undo" as const }),
        fc.constant({ type: "redo" as const }),
      ) as fc.Arbitrary<EditAction>;
    };
    fc.assert(
      fc.property(fc.array(fc.integer(), { minLength: 1, maxLength: 60 }), (seeds) => {
        let state = initialEditState;
        for (const seed of seeds) {
          const [action] = fc.sample(actionFor(state), { numRuns: 1, seed });
          const next = editReducer(state, action);
          checkTransition(state, action, next);
          state = next;
        }
      }),
      { numRuns: 150 },
    );
  });
});

describe("INV-07 coalescing never reaches across an undo (counterexample on main, fixed)", () => {
  it("edit X, edit Y, undo, edit X again: undo returns to the state just before the last edit", () => {
    const x: EditOperation = { ...opA, id: "X" };
    const y: EditOperation = { ...opB, id: "Y" };
    let state = editReducer(initialEditState, { type: "reset", operations: [x, y] });
    state = editReducer(state, { type: "update", id: "X", patch: { color: "#111" } });
    state = editReducer(state, { type: "update", id: "Y", patch: { color: "#222" } });
    state = editReducer(state, { type: "undo" });
    const beforeLastEdit = state.operations;
    state = editReducer(state, { type: "update", id: "X", patch: { color: "#333" } });
    expect(editReducer(state, { type: "undo" }).operations).toBe(beforeLastEdit);
  });
});

describe("INV-08 page insert/delete keep every page reference pointing at the same page (counterexample on main, fixed)", () => {
  const pageCount = 5;
  it("deleting the page just inserted is the identity", () => {
    fc.assert(
      fc.property(operations(10), fc.integer({ min: 0, max: pageCount }), (ops, at) => {
        expect(shiftOperationsForDeletedPage(shiftOperationsForInsertedPage(ops, at), at)).toEqual(ops);
      }),
    );
  });

  it("an internal link still jumps to the same logical page; links to a deleted page are removed", () => {
    fc.assert(
      fc.property(fc.array(pageLinkOperation, { maxLength: 8 }), fc.integer({ min: 0, max: 3 }), fc.boolean(), (links, at, insert) => {
        // Name pages before the change, then check the names after it.
        const before = [0, 1, 2, 3, 4];
        const after = insert ? [...before.slice(0, at), -1, ...before.slice(at)] : before.filter((page) => page !== at);
        const result = (insert ? shiftOperationsForInsertedPage(links, at) : shiftOperationsForDeletedPage(links, at)) as LinkOperation[];
        const survivors = links.filter((link) => insert || (link.pageIndex !== at && (link.target as { pageIndex: number }).pageIndex !== at));
        expect(result.map((link) => link.id)).toEqual(survivors.map((link) => link.id));
        result.forEach((link, index) => {
          const original = survivors[index];
          expect(after[link.pageIndex]).toBe(before[original.pageIndex]);
          expect(after[(link.target as { pageIndex: number }).pageIndex]).toBe(before[(original.target as { pageIndex: number }).pageIndex]);
        });
      }),
    );
  });
});

describe("INV-09 reading order is a function of the page, not of extraction order (counterexample on main, fixed)", () => {
  const distinctX = textItems({ pages: 2, maxLength: 24 }).map((items) => items.map((item, index) => ({ ...item, rect: { ...item.rect, x: item.rect.x + index * 1e-3 } })));
  const shuffled = <T,>(items: T[]) => fc.shuffledSubarray(items, { minLength: items.length, maxLength: items.length });

  it("any permutation of the same items sorts to the same order", () => {
    fc.assert(
      fc.property(distinctX.chain((items) => fc.tuple(fc.constant(items), shuffled(items))), ([items, permuted]) => {
        expect(sortInReadingOrder(permuted)).toEqual(sortInReadingOrder(items));
      }),
    );
  });

  it("counterexample: the replaced pairwise comparator is not transitive on a drifting baseline", () => {
    const at = (x: number, y: number): TextItem => ({ str: "w", pageIndex: 0, rect: { x, y, width: 10, height: 10 } });
    const [a, b, c] = [at(0, 700), at(50, 701.5), at(100, 703)];
    expect(referenceCompareReadingOrder(a, b)).toBeLessThan(0);
    expect(referenceCompareReadingOrder(b, c)).toBeLessThan(0);
    expect(referenceCompareReadingOrder(a, c)).toBeGreaterThan(0);
  });

  it("on cleanly separated lines the new order equals the old comparator's", () => {
    const line = fc.tuple(fc.integer({ min: 0, max: 40 }), fc.array(fc.tuple(fc.integer({ min: 0, max: 500 }), fc.double({ min: 0, max: 1.9, noNaN: true })), { minLength: 1, maxLength: 5 }));
    fc.assert(
      fc.property(fc.uniqueArray(line, { selector: ([row]) => row, maxLength: 6 }), (lines) => {
        const items: TextItem[] = lines.flatMap(([row, words]) => words.map(([x, drift], index) => ({
          str: `${row}:${index}`, pageIndex: 0, rect: { x: x + index * 1e-3, y: 700 - row * 10 + drift, width: 5, height: 8 },
        })));
        expect(sortInReadingOrder(items)).toEqual([...items].sort(referenceCompareReadingOrder));
      }),
    );
  });
});

describe("INV-10 the canvas edits exactly the text Find and exports see (counterexample on main, fixed)", () => {
  it("counterexample: superseded-run collapsing is not idempotent, so the canvas's second pass hid extra text", () => {
    const at = (height: number, fontSize?: number): TextItem => ({ str: " ", pageIndex: 1, rect: { x: 0, y: 0, width: 0, height }, fontSize });
    const once = collapseSupersededPaintRuns([at(8, 11), at(14), at(3.92, 12)]);
    expect(once).toHaveLength(2);
    expect(collapseSupersededPaintRuns(once)).toHaveLength(1);
  });

  it("every extracted item ends up in exactly one editable run", () => {
    fc.assert(
      fc.property(textItems({ pages: 1, maxLength: 30 }), (items) => {
        const extracted = collapseSupersededPaintRuns(items).map((item, index) => ({ ...item, str: `<${index}>` }));
        const runs = groupEditableTextRuns(extracted);
        extracted.forEach((item) => {
          expect(runs.filter((run) => run.str.includes(item.str))).toHaveLength(1);
        });
      }),
      { numRuns: 300 },
    );
  });
});

describe("INV-11 XLSX output is well-formed XML, whatever text the PDF yields (counterexample on main, fixed)", () => {
  const XML_CHAR = /^[\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]*$/u;
  const hostile = fc.string({ unit: fc.oneof(fc.constantFrom("\u0000", "\u0001", "\u000b", "\u001f", "\ufffe", "\uffff", "\ud800", "\udfff", "=", "<", "&", "\""), fc.integer({ min: 0, max: 0xffff }).map((code) => String.fromCharCode(code))), maxLength: 10 });
  const pipeline = new ExportPipeline();

  it("every character of the sheet is an XML 1.0 Char, and cleaned cells are still formula-neutralized", () => {
    fc.assert(
      fc.property(fc.array(hostile, { minLength: 1, maxLength: 4 }), (cells) => {
        const items: TextItem[] = cells.map((str, index) => ({ str, pageIndex: 0, rect: { x: index * 50, y: 700, width: 40, height: 12 } }));
        const sheet = strFromU8(unzipSync(pipeline.toXlsxBytes(items, []))["xl/worksheets/sheet1.xml"]);
        expect(sheet).toMatch(XML_CHAR);
        for (const [, text] of sheet.matchAll(/<t xml:space="preserve">([\s\S]*?)<\/t>/g)) {
          expect(/^\s*[=+\-@]/.test(text.replace(/&amp;/g, "&"))).toBe(false);
        }
      }),
    );
  });

  it("column references are distinct bijective base-26 names (A..Z, AA..)", () => {
    const name = (index: number): string => (index < 26 ? String.fromCharCode(65 + index) : name(Math.floor(index / 26) - 1) + name(index % 26));
    const count = 60;
    const items: TextItem[] = Array.from({ length: count }, (_, index) => ({ str: "v", pageIndex: 0, rect: { x: index * 10, y: 700, width: 5, height: 12 } }));
    const sheet = strFromU8(unzipSync(pipeline.toXlsxBytes(items, []))["xl/worksheets/sheet1.xml"]);
    const refs = [...sheet.matchAll(/<c r="([A-Z]+)1"/g)].map(([, ref]) => ref);
    expect(refs).toEqual(Array.from({ length: count }, (_, index) => name(index)));
  });
});

describe("INV-12 link sanitizers are idempotent and round-trip the properties dialog", () => {
  const target: fc.Arbitrary<LinkTarget> = fc.oneof(
    fc.webUrl().map((href) => ({ kind: "url" as const, href })),
    fc.emailAddress().map((href) => ({ kind: "email" as const, href })),
    fc.stringMatching(/^\+?\d{3,15}$/).map((href) => ({ kind: "phone" as const, href })),
    fc.integer({ min: 0, max: 20 }).map((pageIndex) => ({ kind: "page" as const, pageIndex })),
  );

  it("sanitizing twice equals sanitizing once, and dialog draft -> target returns the same target", () => {
    fc.assert(
      fc.property(target, (raw) => {
        const safe = sanitizeLinkTarget(raw);
        if (!safe) return;
        expect(sanitizeLinkTarget(safe)).toEqual(safe);
        expect(resolveLinkDraft(draftFromTarget(safe), 21)).toEqual({ target: safe });
      }),
    );
  });
});

describe("INV-13 an emitted mailto: is one bare address, even percent-decoded (counterexample on main, fixed)", () => {
  const smuggle = fc.oneof(
    fc.emailAddress(),
    fc.tuple(fc.emailAddress(), fc.constantFrom("%3Fbcc=x%40evil.com", "%3fcc=a%40b.co", "%00", "\u0000", "\u0007", "%0A", "%0d%0aBcc:x@y.z")).map(([address, tail]) => address + tail),
    fc.string({ maxLength: 20 }),
  );
  it("no control character, whitespace, query or second @ survives in the raw or decoded address", () => {
    fc.assert(
      fc.property(smuggle, fc.boolean(), (raw, viaUrlField) => {
        const href = viaUrlField ? sanitizeUrl(`mailto:${raw}`) : sanitizeEmailToMailto(raw);
        if (!href) return;
        const address = href.replace(/^mailto:/, "");
        for (const form of [address, decodeURIComponent(address)]) {
          // eslint-disable-next-line no-control-regex -- the invariant is about control characters
          expect(form).not.toMatch(/[\u0000-\u001f\u007f\s?]/);
          expect(form.split("@")).toHaveLength(2);
        }
      }),
      { numRuns: 400 },
    );
  });

  it("phone and URL outputs never carry control characters either", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 24 }), (raw) => {
        // eslint-disable-next-line no-control-regex -- the invariant is about control characters
        for (const href of [sanitizeTel(raw), sanitizeUrl(raw)]) if (href) expect(href).not.toMatch(/[\u0000-\u001f\u007f]/);
      }),
    );
  });
});

function distanceToPolyline(p: PdfPoint, line: readonly PdfPoint[]) {
  let best = Infinity;
  for (let index = 0; index < line.length; index += 1) {
    const a = line[index];
    const b = line[Math.min(index + 1, line.length - 1)];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared)) : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return best;
}

describe("INV-14 stroke simplification stays within sqrt(2) x tolerance (counterexample on main: 54pt on a 300pt arc; fixed)", () => {
  const stroke = fc.oneof(
    fc.array(point, { minLength: 2, maxLength: 80 }),
    fc.tuple(fc.double({ min: 5, max: 400, noNaN: true }), fc.double({ min: 0.2, max: 6.2, noNaN: true }), fc.integer({ min: 20, max: 600 })).map(([radius, sweep, count]) =>
      Array.from({ length: count }, (_, index) => ({ x: radius * Math.cos((index / count) * sweep), y: radius * Math.sin((index / count) * sweep) })),
    ),
  );
  const tolerance = fc.double({ min: 0.25, max: 4, noNaN: true });

  it("every input point lies within sqrt(2) x tolerance of the simplified stroke", () => {
    fc.assert(
      fc.property(stroke, tolerance, (points, tol) => {
        const simplified = simplifyStroke(points, tol);
        for (const p of points) expect(distanceToPolyline(p, simplified)).toBeLessThanOrEqual(Math.SQRT2 * tol + 1e-6);
      }),
      { numRuns: 300 },
    );
  });

  it("the live sampler's preview keeps the same bound and stays capped", () => {
    fc.assert(
      fc.property(stroke, (points) => {
        const sampler = new StrokeSampler(points[0], { minDistance: 0 });
        for (const p of points.slice(1)) sampler.add(p);
        for (const p of points) expect(distanceToPolyline(p, sampler.points)).toBeLessThanOrEqual(Math.SQRT2 * 0.75 + 1e-6);
        expect(sampler.points.length).toBeLessThanOrEqual(8_192);
      }),
      { numRuns: 200 },
    );
  });
});

describe("INV-15 the eraser removes exactly the ink it touches", () => {
  it("every kept fragment point lies on the original stroke and outside the eraser's reach", () => {
    fc.assert(
      fc.property(fc.array(point, { minLength: 2, maxLength: 12 }), fc.array(point, { minLength: 1, maxLength: 8 }), fc.double({ min: 0.01, max: 30, noNaN: true }), fc.double({ min: 0, max: 10, noNaN: true }), (ink, eraser, eraserRadius, strokeWidth) => {
        // Radii below ~1e-8 are under the eraser's own geometry epsilon (documented in docs/invariants.md).
        const prepared = prepareStrokeEraserPath(eraser, { eraserRadius, strokeWidth });
        const { fragments } = eraseStrokeByPreparedPath(ink, prepared);
        const reach = eraserRadius + strokeWidth / 2;
        // Boundary points are interpolated, so allow rounding at the scale of the coordinates.
        // The eraser treats segments shorter than sqrt(1e-9) ≈ 3.2e-5pt as points: that is its precision.
        const epsilon = Math.sqrt(1e-9) + 1e-9 * (reach + Math.max(...[...ink, ...eraser].flatMap((p) => [Math.abs(p.x), Math.abs(p.y)])));
        for (const fragment of fragments) {
          for (const p of fragment) {
            expect(distanceToPolyline(p, ink)).toBeLessThanOrEqual(epsilon);
            expect(distanceToPolyline(p, eraser)).toBeGreaterThanOrEqual(reach - epsilon);
          }
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe("INV-16 snapping moves a box by at most the tolerance and never resizes it", () => {
  it("a snapped box keeps its size, moves <= tolerance per axis, and a moved edge lands on a guide", () => {
    const lines = fc.record({ horizontal: fc.array(fc.double({ min: 0, max: 1200, noNaN: true }), { maxLength: 8 }), vertical: fc.array(fc.double({ min: 0, max: 1200, noNaN: true }), { maxLength: 8 }) });
    const box = record({ left: fc.double({ min: 0, max: 1200, noNaN: true }), top: fc.double({ min: 0, max: 1200, noNaN: true }), width: positive, height: positive });
    fc.assert(
      fc.property(box, lines, fc.double({ min: 0, max: 40, noNaN: true }), (input, guides, tolerance) => {
        const { rect: snapped } = snapViewportRect(input, guides, tolerance);
        expect(snapped.width).toBe(input.width);
        expect(snapped.height).toBe(input.height);
        expect(Math.abs(snapped.top - input.top)).toBeLessThanOrEqual(tolerance + 1e-9);
        expect(Math.abs(snapped.left - input.left)).toBeLessThanOrEqual(tolerance + 1e-9);
        if (snapped.top !== input.top) {
          expect(guides.horizontal.some((line) => close(line, snapped.top) || close(line, snapped.top + snapped.height))).toBe(true);
        }
      }),
    );
  });
});

describe("INV-17 cover significance is monotone in overlap", () => {
  it("a cover containing the run hides it; a disjoint cover never does", () => {
    fc.assert(
      fc.property(rect, positive, positive, (item, pad, gap) => {
        expect(isTextRectSignificantlyCovered(item, { x: item.x - pad, y: item.y - pad, width: item.width + 2 * pad, height: item.height + 2 * pad })).toBe(true);
        expect(isTextRectSignificantlyCovered(item, { x: item.x + item.width + gap, y: item.y, width: item.width, height: item.height })).toBe(false);
      }),
    );
  });
});

describe("INV-18 case-sensitive Replace All is String#split/join", () => {
  it("matches the platform's own non-overlapping left-to-right replacement", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 16 }), fc.string({ minLength: 1, maxLength: 3 }), fc.string({ maxLength: 3 }), (text, query, replacement) => {
        expect(replaceAllOccurrences(text, query, replacement, { matchCase: true })).toBe(text.split(query).join(replacement));
      }),
    );
  });
});

describe("INV-19 form-field names are stable and unique", () => {
  it("sanitizing is idempotent, never empty, and uniquifying avoids every existing name", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 12 }), fc.array(fc.string({ maxLength: 8 }), { maxLength: 6 }), (name, others) => {
        const clean = sanitizeFormFieldName(name);
        expect(clean.length).toBeGreaterThan(0);
        expect(sanitizeFormFieldName(clean)).toBe(clean);
        const existing = [clean, `${clean}_2`, ...others.map((other) => sanitizeFormFieldName(other))];
        const unique = uniquifyFormFieldName(name, existing);
        expect(existing).not.toContain(unique);
        expect(sanitizeFormFieldName(unique)).toBe(unique);
      }),
    );
  });
});

describe("INV-20 stamp dates and file names", () => {
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  it("a time-stamped stamp date parses back to the same minute", () => {
    fc.assert(
      fc.property(fc.date({ min: new Date(1971, 0, 1), max: new Date(2999, 11, 31), noInvalidDate: true }), (date) => {
        const [, hours, minutes, meridiem, month, day, year] = formatStampDate("time-mdy", date).match(/^(\d{1,2}):(\d{2})(AM|PM), (\w{3}) (\d{1,2}), (\d+)$/)!;
        const hour24 = (Number(hours) % 12) + (meridiem === "PM" ? 12 : 0);
        expect([hour24, Number(minutes), MONTHS.indexOf(month), Number(day), Number(year)]).toEqual([
          date.getHours(), date.getMinutes(), date.getMonth(), date.getDate(), date.getFullYear(),
        ]);
      }),
    );
  });

  it("an export file name is never empty and only uses safe characters", () => {
    fc.assert(fc.property(fc.string(), (name) => {
      expect(safeBaseName(name)).toMatch(/^[a-z0-9_-]+$/i);
    }));
  });
});

