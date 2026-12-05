// Every fixed text-geometry, selection and placement bug as a property.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createInkOperation, createOperationsForTool } from "../../src/editor/operationFactory";
import { remapOperationsForCroppedPages } from "../../src/editor/pageOperations";
import { duplicateOperation, translateOperation } from "../../src/editor/selectionModel";
import { simplifyStroke } from "../../src/editor/strokeSampling";
import { editReducer, initialEditState } from "../../src/state/editModel";
import type { AnnotationOperation, EditOperation, PdfPoint, PdfRect, TextItem, TextOperation } from "../../src/types/editor";
import { clampRect, pdfRectToViewport } from "../../src/utils/coordinates";
import { fitImageIntoBox } from "../../src/utils/imageSizing";
import {
  padReplacementCoverRect,
  textBaselineDrawY,
  textBaselineTopPaddingPx,
  viewportRectsOverlap,
} from "../../src/utils/textMetrics";
import { collapseSupersededPaintRuns } from "../../src/utils/textRunGrouping";
import { clampToolbarLeft } from "../../src/utils/toolbarPlacement";
import {
  calloutOperation,
  coordinate,
  inkOperation,
  lineShapeOperation,
  operations,
  point,
  positive,
  record,
  rect,
  scaleArb,
  textOperation,
} from "./arbitraries";

const fontSize = fc.double({ min: 4, max: 96, noNaN: true });
const close = (a: number, b: number, tolerance = 1e-6) => Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b));
const viewport = record({ left: positive, top: positive, width: positive, height: positive });

describe("ghost-text-cover 2c16def", () => {
  it("the replacement cover reaches below the source run and is never thinner than half a line", () => {
    fc.assert(
      fc.property(rect, fontSize, (source, size) => {
        const cover = padReplacementCoverRect(source, size);
        expect(cover.y).toBeLessThan(source.y);
        expect(cover.height).toBeGreaterThanOrEqual(size * 0.5);
        expect(cover.x).toBe(source.x);
        expect(cover.width).toBe(source.width);
      }),
    );
  });

  it("text-layer overlap is symmetric", () => {
    fc.assert(
      fc.property(viewport, viewport, (a, b) => {
        expect(viewportRectsOverlap(a, b)).toBe(viewportRectsOverlap(b, a));
      }),
    );
  });
});

describe("cover-clips-line-above 97ead00", () => {
  it("a cover never reaches above the glyph ascent, so the line above keeps its descenders", () => {
    fc.assert(
      fc.property(rect, fontSize, (source, size) => {
        fc.pre(source.height >= size * 0.66);
        const cover = padReplacementCoverRect(source, size);
        expect(cover.y + cover.height).toBeLessThanOrEqual(source.y + source.height - size * 0.16 + 1e-9 * (1 + Math.abs(source.y + source.height)));
      }),
    );
  });
});

describe("baseline-padding-noop 4b92612, export-baseline 2c16def", () => {
  it("the overlay's top padding puts the glyph baseline exactly where the PDF writer draws it", () => {
    fc.assert(
      fc.property(rect, fontSize, scaleArb, (box, size, scale) => {
        const boxHeightPx = box.height * scale;
        fc.pre(boxHeightPx >= size * 1.1 * scale);
        const padding = textBaselineTopPaddingPx(boxHeightPx, size, scale);
        const overlayBaselineFromBottomPx = boxHeightPx - padding - size * 0.88 * scale;
        const exportBaselineFromBottomPx = (textBaselineDrawY(box, size) - box.y) * scale;
        expect(close(overlayBaselineFromBottomPx, exportBaselineFromBottomPx, 1e-9)).toBe(true);
      }),
    );
  });
});

describe("new-text-placement b5f77b3, 974ee31", () => {
  it("a new text box is one line tall and vertically centred on the click", () => {
    fc.assert(
      fc.property(viewport, scaleArb, fc.double({ min: 200, max: 2000, noNaN: true }), (clickBox, scale, pageHeight) => {
        const [created] = createOperationsForTool({ activeTool: "text", viewportRect: clickBox, pageHeight, pageIndex: 0, scale });
        const textOp = created as TextOperation;
        expect(textOp.rect.height).toBe(Math.max(textOp.fontSize * 1.15, 16));
        expect(close(textOp.rect.y + textOp.rect.height / 2, pageHeight - clickBox.top / scale, 1e-9)).toBe(true);
      }),
    );
  });
});

describe("font-size-rounding cac1a75, false-bold ae1005b", () => {
  const sourceItem = record({
    str: fc.string({ minLength: 1, maxLength: 6 }),
    pageIndex: fc.constant(0),
    rect,
    fontSize: fc.double({ min: 1, max: 200, noNaN: true }),
    fontName: fc.constantFrom("Helvetica", "UberMove-Bold", "TimesNewRomanPSMT", "Inter-Medium"),
    fontWeight: fc.option(fc.constantFrom(300, 400, 500, 700, 900), { nil: undefined }),
    sampledFontWeight: fc.option(fc.integer({ min: 100, max: 900 }), { nil: undefined }),
  }) as fc.Arbitrary<TextItem>;

  it("editing an extracted run keeps its fractional font size exactly", () => {
    fc.assert(
      fc.property(sourceItem, (item) => {
        const [operation] = createOperationsForTool({
          activeTool: "text", viewportRect: pdfRectToViewport(item.rect, 792, 1), pageHeight: 792, pageIndex: 0, scale: 1, sourceTextItem: item,
        });
        expect(operation.type === "text" && operation.fontSize).toBe(item.fontSize);
      }),
    );
  });

  it("a real font name's weight wins over pixel sampling, which can no longer false-bold small text", () => {
    fc.assert(
      fc.property(sourceItem, fc.integer({ min: 100, max: 900 }), (item, sampled) => {
        const [created] = createOperationsForTool({
          activeTool: "text",
          viewportRect: { left: item.rect.x, top: 10, width: item.rect.width, height: item.rect.height },
          pageHeight: 792,
          pageIndex: 0,
          scale: 1,
          sourceTextItem: item,
          sampledFontWeight: sampled,
        });
        expect((created as TextOperation).fontWeight).toBe(item.fontWeight ?? item.sampledFontWeight);
      }),
    );
  });
});

describe("reimport-duplicate-text 9b09e2f", () => {
  it("text repainted at an existing run's origin supersedes that whole run on re-import", () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 5 }),
        fc.string({ minLength: 1, maxLength: 5 }),
        fc.double({ min: 0, max: 500, noNaN: true }),
        fc.double({ min: 500, max: 700, noNaN: true }),
        fc.double({ min: 6, max: 30, noNaN: true }),
        // Strictly inside the origin tolerance: at exactly 1 the comparison is decided by rounding.
        fc.double({ min: -0.95, max: 0.95, noNaN: true }),
        (words, replacement, x0, y, size, jitter) => {
          let x = x0;
          const original: TextItem[] = words.map((str) => {
            const item = { str, pageIndex: 0, rect: { x, y, width: str.length * size * 0.5, height: size }, fontSize: size };
            x += item.rect.width + size * 0.2;
            return item;
          });
          const repaint: TextItem = {
            str: replacement,
            pageIndex: 0,
            rect: { x: x0 + jitter * Math.max(0.75, size * 0.08), y, width: replacement.length * size * 0.5, height: size },
            fontSize: size,
          };
          const collapsed = collapseSupersededPaintRuns([...original, repaint]);
          expect(collapsed).toContain(repaint);
          for (const item of original) expect(collapsed).not.toContain(item);
        },
      ),
    );
  });

  it("collapsing only ever drops items; it never invents or duplicates one", () => {
    fc.assert(
      fc.property(fc.array(record({ str: fc.string({ maxLength: 3 }), pageIndex: fc.nat(2), rect, fontSize }), { maxLength: 30 }), (items) => {
        const collapsed = collapseSupersededPaintRuns(items);
        expect(new Set(collapsed).size).toBe(collapsed.length);
        for (const item of collapsed) expect(items).toContain(item);
      }),
    );
  });
});

const offsets = (operation: EditOperation): PdfPoint[] => {
  const points: Array<PdfPoint | undefined> = [];
  if (operation.type === "ink") points.push(...operation.points);
  if (operation.type === "shape") points.push(operation.start, operation.end);
  if (operation.type === "annotation") points.push(operation.anchor, operation.elbow);
  return points.filter((value): value is PdfPoint => Boolean(value)).map((value) => ({ x: value.x - operation.rect.x, y: value.y - operation.rect.y }));
};
const geometric = fc.oneof(inkOperation, lineShapeOperation, calloutOperation);
const delta = fc.double({ min: -500, max: 500, noNaN: true });
const sameOffsets = (a: PdfPoint[], b: PdfPoint[]) =>
  a.length === b.length && a.every((value, index) => close(value.x, b[index].x, 1e-9) && close(value.y, b[index].y, 1e-9));

describe("ink-drag 92bfdea, 71b731a; leader-endpoint-translate cac1a75, 765b56d", () => {
  it("moving any operation moves every point it draws by the same delta as its box", () => {
    fc.assert(
      fc.property(geometric, delta, delta, (original, dx, dy) => {
        const moved = translateOperation(original, dx, dy);
        expect(close(moved.rect.x, original.rect.x + dx, 1e-12)).toBe(true);
        expect(sameOffsets(offsets(moved), offsets(original))).toBe(true);
      }),
    );
  });

  it("moving keeps absent endpoints absent", () => {
    fc.assert(
      fc.property(fc.oneof(lineShapeOperation, calloutOperation), fc.boolean(), delta, delta, (original, dropFirst, dx, dy) => {
        const sparse = { ...original } as EditOperation & Record<string, unknown>;
        delete sparse[original.type === "shape" ? (dropFirst ? "start" : "end") : dropFirst ? "anchor" : "elbow"];
        const moved = translateOperation(sparse, dx, dy) as EditOperation & Record<string, unknown>;
        for (const key of ["start", "end", "anchor", "elbow"]) expect(key in moved).toBe(key in sparse);
      }),
    );
  });

  it("cropping shifts every kept point by the crop origin", () => {
    fc.assert(
      fc.property(geometric, rect, (original, crop) => {
        const [kept] = remapOperationsForCroppedPages([original], [{ pageIndex: original.pageIndex, rect: crop }]);
        if (!kept) return;
        expect(close(kept.rect.x, original.rect.x - crop.x, 1e-9)).toBe(true);
        expect(sameOffsets(offsets(kept), offsets(original))).toBe(true);
      }),
    );
  });
});

describe("ink-duplicate-skew 71b731a, duplicate-remask 92bfdea", () => {
  it("a duplicate stays on the page, keeps its stroke shape, and gets a new id", () => {
    fc.assert(
      fc.property(fc.oneof(geometric, textOperation), (original) => {
        fc.pre(original.rect.y >= 0);
        const duplicate = duplicateOperation(original);
        expect(duplicate.id).not.toBe(original.id);
        expect(duplicate.rect.y).toBeGreaterThanOrEqual(0);
        expect(sameOffsets(offsets(duplicate), offsets(original))).toBe(true);
      }),
    );
  });

  it("a duplicated replacement never carries the original's source mask", () => {
    fc.assert(
      fc.property(textOperation, (original) => {
        const duplicate = duplicateOperation(original) as TextOperation;
        expect(duplicate.sourceCoverRect).toBeUndefined();
        expect(duplicate.whiteout).toBe(false);
      }),
    );
  });
});

describe("crop-callout-leader 765b56d", () => {
  // Integer geometry keeps the reference's orientation tests exact.
  const int = fc.integer({ min: -40, max: 140 });
  const intRect = record({ x: int, y: int, width: fc.integer({ min: 1, max: 80 }), height: fc.integer({ min: 1, max: 80 }) });
  const intPoint = record({ x: int, y: int });
  const orient = (a: PdfPoint, b: PdfPoint, c: PdfPoint) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  const onSegment = (a: PdfPoint, b: PdfPoint, p: PdfPoint) =>
    orient(a, b, p) === 0 && Math.min(a.x, b.x) <= p.x && p.x <= Math.max(a.x, b.x) && Math.min(a.y, b.y) <= p.y && p.y <= Math.max(a.y, b.y);
  const segmentsTouch = (a: PdfPoint, b: PdfPoint, c: PdfPoint, d: PdfPoint) =>
    (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) ||
    onSegment(a, b, c) || onSegment(a, b, d) || onSegment(c, d, a) || onSegment(c, d, b);
  const inside = (p: PdfPoint, r: PdfRect) => p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
  const segmentMeetsRect = (a: PdfPoint, b: PdfPoint, r: PdfRect) => {
    const corners = [{ x: r.x, y: r.y }, { x: r.x + r.width, y: r.y }, { x: r.x + r.width, y: r.y + r.height }, { x: r.x, y: r.y + r.height }];
    return inside(a, r) || inside(b, r) || corners.some((corner, index) => segmentsTouch(a, b, corner, corners[(index + 1) % 4]));
  };

  it("a crop keeps a callout exactly when its box or any part of its leader is still visible", () => {
    fc.assert(
      fc.property(intRect, intPoint, fc.option(intPoint, { nil: undefined }), intRect, (box, anchor, elbow, crop) => {
        const callout: AnnotationOperation = { id: "c", type: "annotation", kind: "callout", pageIndex: 0, rect: box, anchor, elbow, color: "#000", createdAt: 1 };
        const edge = anchor.x <= box.x ? { x: box.x, y: box.y + box.height / 2 } : { x: box.x + box.width, y: box.y + box.height / 2 };
        const leader = [anchor, elbow, edge].filter((value): value is PdfPoint => Boolean(value));
        const boxVisible =
          Math.max(box.x, crop.x) < Math.min(box.x + box.width, crop.x + crop.width) &&
          Math.max(box.y, crop.y) < Math.min(box.y + box.height, crop.y + crop.height);
        const leaderVisible = leader.slice(1).some((end, index) => segmentMeetsRect(leader[index], end, crop));
        const kept = remapOperationsForCroppedPages([callout], [{ pageIndex: 0, rect: crop }]).length === 1;
        expect(kept).toBe(boxVisible || leaderVisible);
      }),
      { numRuns: 500 },
    );
  });
});

describe("toolbar-overflow 599d317", () => {
  it("the inline toolbar always fits inside the page, and only moves when it would not", () => {
    fc.assert(
      fc.property(coordinate, positive, fc.double({ min: 0, max: 2000, noNaN: true }), (left, width, stageWidth) => {
        const placed = clampToolbarLeft(left, width, stageWidth, { left, top: 0, width: 1, height: 1 });
        const maxLeft = stageWidth - width - 8;
        if (maxLeft <= 8) {
          expect(placed).toBe(8);
        } else {
          expect(placed).toBeGreaterThanOrEqual(8);
          expect(placed + width).toBeLessThanOrEqual(stageWidth - 8 + 1e-9);
          if (left >= 8 && left <= maxLeft) expect(placed).toBe(left);
        }
      }),
    );
  });
});

describe("drag-clamp f1e7d6b", () => {
  it("clamping keeps any box on a page at least 1pt wide, and is idempotent", () => {
    fc.assert(
      fc.property(rect, fc.double({ min: 1, max: 2000, noNaN: true }), fc.double({ min: 1, max: 2000, noNaN: true }), (box, width, height) => {
        const clamped = clampRect(box, width, height);
        expect(clamped.width).toBeGreaterThanOrEqual(1);
        expect(clamped.width).toBeLessThanOrEqual(width);
        expect(clamped.x).toBeGreaterThanOrEqual(0);
        expect(clamped.y).toBeGreaterThanOrEqual(0);
        expect(clamped.x + clamped.width).toBeLessThanOrEqual(width + 1e-9);
        expect(clamped.y + clamped.height).toBeLessThanOrEqual(height + 1e-9);
        expect(clampRect(clamped, width, height)).toEqual(clamped);
      }),
    );
  });
});

describe("remove-keeps-selection 6a7e1f1 / 51ce799", () => {
  it("deleting operations also deselects exactly them", () => {
    fc.assert(
      fc.property(operations(8), fc.array(fc.nat(10)), fc.array(fc.nat(10)), (ops, selectIndexes, removeIndexes) => {
        const ids = ops.map((op) => op.id);
        const selected = selectIndexes.map((index) => ids[index]).filter(Boolean);
        const removed = removeIndexes.map((index) => ids[index]).filter(Boolean);
        let state = editReducer(initialEditState, { type: "reset", operations: ops });
        state = editReducer(state, { type: "select", ids: [...new Set(selected)] });
        const next = editReducer(state, { type: "remove-many", ids: removed });
        expect(next.selectedIds).toEqual(state.selectedIds.filter((id) => !removed.includes(id)));
        expect(next.operations.map((op) => op.id)).toEqual(ids.filter((id) => !removed.includes(id)));
      }),
    );
  });
});

describe("guards added with features: image fit e264f5a, ink page clamp cac1a75, stroke simplify cac1a75, check-mark centre d0384b1", () => {
  it("a placed image keeps its aspect ratio, fits its box and is never upscaled", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 8000 }), fc.integer({ min: 1, max: 8000 }), fc.integer({ min: 1, max: 600 }), fc.integer({ min: 1, max: 600 }), (width, height, maxWidth, maxHeight) => {
        const fitted = fitImageIntoBox(width, height, maxWidth, maxHeight, { width: 1, height: 1 });
        expect(fitted.width).toBeLessThanOrEqual(Math.max(1, Math.min(width, maxWidth)));
        expect(fitted.height).toBeLessThanOrEqual(Math.max(1, Math.min(height, maxHeight)));
        if (fitted.width > 1 && fitted.height > 1) {
          expect(Math.abs(fitted.width / fitted.height - width / height)).toBeLessThanOrEqual(width / height * (1 / fitted.height + 1 / fitted.width) * 1.01);
        }
      }),
    );
  });

  it("every ink point committed on a page stays at least half a stroke inside it", () => {
    fc.assert(
      fc.property(fc.array(point, { minLength: 1, maxLength: 20 }), fc.constantFrom("ink", "draw", "freehand-highlight"), fc.double({ min: 40, max: 2000, noNaN: true }), fc.double({ min: 40, max: 2000, noNaN: true }), (points, tool, width, height) => {
        const ink = createInkOperation(tool as "ink", 0, points, { width, height })!;
        const pad = ink.strokeWidth / 2;
        for (const value of ink.points) {
          expect(value.x).toBeGreaterThanOrEqual(pad - 1e-9);
          expect(value.x).toBeLessThanOrEqual(width - pad + 1e-9);
          expect(value.y).toBeGreaterThanOrEqual(pad - 1e-9);
          expect(value.y).toBeLessThanOrEqual(height - pad + 1e-9);
        }
      }),
    );
  });

  it("simplifying a stroke keeps both endpoints and only ever keeps input points, in order", () => {
    fc.assert(
      fc.property(fc.array(point, { minLength: 1, maxLength: 60 }), (points) => {
        const simplified = simplifyStroke(points);
        expect(simplified[0]).toEqual(points[0]);
        expect(simplified[simplified.length - 1]).toEqual(points[points.length - 1]);
        let cursor = 0;
        for (const kept of simplified) {
          while (cursor < points.length && (points[cursor].x !== kept.x || points[cursor].y !== kept.y)) cursor += 1;
          expect(cursor).toBeLessThan(points.length);
          cursor += 1;
        }
        for (const kept of simplified) expect(Number.isFinite(kept.x) && Number.isFinite(kept.y)).toBe(true);
      }),
    );
  });

  it("a check or cross mark is centred on the click", () => {
    fc.assert(
      fc.property(viewport, scaleArb, fc.constantFrom("mark-check", "mark-cross"), (clickBox, scale, tool) => {
        const [mark] = createOperationsForTool({ activeTool: tool as "mark-check", viewportRect: clickBox, pageHeight: 792, pageIndex: 0, scale });
        expect(close(mark.rect.x + mark.rect.width / 2, clickBox.left / scale, 1e-9)).toBe(true);
        expect(close(mark.rect.y + mark.rect.height / 2, 792 - clickBox.top / scale, 1e-9)).toBe(true);
      }),
    );
  });
});
