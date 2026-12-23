import { describe, expect, it } from "vitest";
import {
  clampNudgeDelta,
  cloneOperationForPaste,
  duplicateOperation,
  reorderOperations,
} from "../src/editor/selectionModel";
import type {
  AnnotationOperation,
  EditOperation,
  InkOperation,
  ShapeOperation,
  TextOperation,
  WhiteoutOperation,
} from "../src/types/editor";

const baseOperation: TextOperation = {
  id: "text_1",
  type: "text",
  pageIndex: 0,
  rect: { x: 10, y: 20, width: 120, height: 30 },
  text: "Invoice total",
  fontFamily: "Inter",
  fontSize: 14,
  color: "#111827",
  align: "left",
  createdAt: 1,
};

describe("selection model", () => {
  it("duplicates operations with a fresh id and visible offset", () => {
    const copy = duplicateOperation(baseOperation);

    expect(copy.id).not.toBe(baseOperation.id);
    expect(copy.rect).toEqual({ x: 22, y: 8, width: 120, height: 30 });
    expect(copy.createdAt).toBeGreaterThanOrEqual(baseOperation.createdAt);
  });

  it("drops the source mask when duplicating a replacement text overlay", () => {
    const replacement: TextOperation = {
      ...baseOperation,
      whiteout: true,
      whiteoutColor: "#ffffff",
      sourceCoverRect: { x: 10, y: 20, width: 120, height: 30 },
    };

    const copy = duplicateOperation(replacement) as TextOperation;

    expect(copy.sourceCoverRect).toBeUndefined();
    expect(copy.whiteout).toBe(false);
  });

  it("translates ink points alongside the rect when duplicating", () => {
    const ink: InkOperation = {
      id: "ink_1",
      type: "ink",
      pageIndex: 0,
      rect: { x: 10, y: 20, width: 40, height: 40 },
      points: [
        { x: 10, y: 60 },
        { x: 50, y: 20 },
      ],
      stroke: "#111827",
      strokeWidth: 2,
      createdAt: 1,
    };

    const copy = duplicateOperation(ink) as InkOperation;

    expect(copy.points).toEqual([
      { x: 22, y: 48 },
      { x: 62, y: 8 },
    ]);
  });

  it("translates callout anchor and elbow alongside its box", () => {
    const callout: AnnotationOperation = {
      id: "callout_1",
      type: "annotation",
      kind: "callout",
      pageIndex: 0,
      rect: { x: 80, y: 120, width: 160, height: 60 },
      color: "#4f46e5",
      text: "Review this",
      anchor: { x: 35, y: 150 },
      elbow: { x: 62, y: 150 },
      createdAt: 1,
    };

    const copy = duplicateOperation(callout) as AnnotationOperation;
    expect(copy.rect).toEqual({ x: 92, y: 108, width: 160, height: 60 });
    expect(copy.anchor).toEqual({ x: 47, y: 138 });
    expect(copy.elbow).toEqual({ x: 74, y: 138 });
  });

  it("translates directed line endpoints alongside its box", () => {
    const line: ShapeOperation = {
      id: "line_1",
      type: "shape",
      kind: "line",
      pageIndex: 0,
      rect: { x: 10, y: 20, width: 40, height: 30 },
      start: { x: 50, y: 20 },
      end: { x: 10, y: 50 },
      stroke: "#111827",
      strokeWidth: 2,
      createdAt: 1,
    };

    const copy = duplicateOperation(line) as ShapeOperation;

    expect(copy.rect).toEqual({ x: 22, y: 8, width: 40, height: 30 });
    expect(copy.start).toEqual({ x: 62, y: 8 });
    expect(copy.end).toEqual({ x: 22, y: 38 });
  });

  it("preserves absent directed endpoints and callout leader points", () => {
    const line: ShapeOperation = {
      id: "line_defaults",
      type: "shape",
      kind: "arrow",
      pageIndex: 0,
      rect: { x: 10, y: 20, width: 40, height: 30 },
      stroke: "#111827",
      strokeWidth: 2,
      createdAt: 1,
    };
    const callout: AnnotationOperation = {
      id: "callout_defaults",
      type: "annotation",
      kind: "callout",
      pageIndex: 0,
      rect: { x: 80, y: 120, width: 160, height: 60 },
      color: "#4f46e5",
      createdAt: 1,
    };

    const lineCopy = duplicateOperation(line) as ShapeOperation;
    const calloutCopy = duplicateOperation(callout) as AnnotationOperation;
    expect(lineCopy.rect).toEqual({ x: 22, y: 8, width: 40, height: 30 });
    expect(lineCopy.start).toBeUndefined();
    expect(lineCopy.end).toBeUndefined();
    expect(calloutCopy.rect).toEqual({ x: 92, y: 108, width: 160, height: 60 });
    expect(calloutCopy.anchor).toBeUndefined();
    expect(calloutCopy.elbow).toBeUndefined();
  });

  it("preserves ink stroke shape when duplicated near the top edge", () => {
    // rect.y (5) is within DUPLICATE_OFFSET (12) of the top, so the clamped
    // delta must apply uniformly to rect AND points — a per-point Math.max would
    // shift points by different amounts and distort the stroke.
    const ink: InkOperation = {
      id: "ink_edge",
      type: "ink",
      pageIndex: 0,
      rect: { x: 10, y: 5, width: 40, height: 45 },
      points: [
        { x: 10, y: 5 },
        { x: 50, y: 50 },
      ],
      stroke: "#111827",
      strokeWidth: 2,
      createdAt: 1,
    };

    const copy = duplicateOperation(ink) as InkOperation;

    // Clamped delta: dy = max(0, 5 - 12) - 5 = -5, dx = +12.
    expect(copy.rect.x).toBe(22);
    expect(copy.rect.y).toBe(0);
    expect(copy.points).toEqual([
      { x: 22, y: 0 },
      { x: 62, y: 45 },
    ]);
    // Shape (point-to-point delta) is unchanged.
    expect(copy.points[1].x - copy.points[0].x).toBe(ink.points[1].x - ink.points[0].x);
    expect(copy.points[1].y - copy.points[0].y).toBe(ink.points[1].y - ink.points[0].y);
  });

  it("duplicates a non-ink, non-text operation without touching points or whiteout", () => {
    const shape = {
      id: "shape_1",
      type: "shape" as const,
      kind: "rectangle" as const,
      pageIndex: 0,
      rect: { x: 30, y: 40, width: 50, height: 60 },
      stroke: "#111827",
      fill: "transparent",
      strokeWidth: 1.5,
      createdAt: 1,
    };
    const copy = duplicateOperation(shape);
    expect(copy.id).not.toBe(shape.id);
    expect(copy.type).toBe("shape");
    expect(copy.rect).toEqual({ x: 42, y: 28, width: 50, height: 60 });
  });
});

function box(id: string, pageIndex = 0, rect = { x: 10, y: 10, width: 20, height: 20 }): WhiteoutOperation {
  return { id, type: "whiteout", pageIndex, rect, color: "#ffffff", createdAt: 1 };
}

const ids = (operations: EditOperation[]) => operations.map((operation) => operation.id);

describe("reorderOperations", () => {
  const a = box("a");
  const b = box("b");
  const c = box("c");
  const d = box("d");
  const other = box("other", 1);

  it("returns the same array when no ids are given", () => {
    const operations = [a, b, c];
    for (const direction of ["forward", "backward", "front", "back"] as const) {
      expect(reorderOperations(operations, [], direction)).toBe(operations);
    }
  });

  it("returns the same array when the selection cannot move", () => {
    const operations = [a, b, c];
    expect(reorderOperations(operations, ["c"], "forward")).toBe(operations);
    expect(reorderOperations(operations, ["c"], "front")).toBe(operations);
    expect(reorderOperations(operations, ["a"], "backward")).toBe(operations);
    expect(reorderOperations(operations, ["a"], "back")).toBe(operations);
    expect(reorderOperations(operations, ["b", "c"], "front")).toBe(operations);
    expect(reorderOperations(operations, ["ghost"], "forward")).toBe(operations);
  });

  it("moves one operation forward or backward by one step", () => {
    expect(ids(reorderOperations([a, b, c], ["a"], "forward"))).toEqual(["b", "a", "c"]);
    expect(ids(reorderOperations([a, b, c], ["c"], "backward"))).toEqual(["a", "c", "b"]);
  });

  it("moves a consecutive block one step as a unit, keeping its internal order", () => {
    expect(ids(reorderOperations([a, b, c, d], ["a", "b"], "forward"))).toEqual(["c", "a", "b", "d"]);
    expect(ids(reorderOperations([a, b, c, d], ["c", "d"], "backward"))).toEqual(["a", "c", "d", "b"]);
  });

  it("moves each operation of a split selection past its own unselected neighbour", () => {
    expect(ids(reorderOperations([a, b, c, d], ["a", "c"], "forward"))).toEqual(["b", "a", "d", "c"]);
    expect(ids(reorderOperations([a, b, c, d], ["b", "d"], "backward"))).toEqual(["b", "a", "d", "c"]);
  });

  it("steps past operations on other pages, which do not overlap on screen", () => {
    expect(ids(reorderOperations([a, other, b], ["a"], "forward"))).toEqual(["other", "b", "a"]);
    expect(ids(reorderOperations([a, other, b], ["b"], "backward"))).toEqual(["b", "a", "other"]);
  });

  it("does not move when the only operations ahead are on other pages", () => {
    const operations = [a, other];
    expect(reorderOperations(operations, ["a"], "forward")).toBe(operations);
    const behind = [other, b];
    expect(reorderOperations(behind, ["b"], "backward")).toBe(behind);
  });

  it("brings the selection to the front or sends it to the back, keeping relative order", () => {
    expect(ids(reorderOperations([a, b, other, c, d], ["c", "a"], "front"))).toEqual(["b", "other", "d", "a", "c"]);
    expect(ids(reorderOperations([a, b, other, c, d], ["d", "b"], "back"))).toEqual(["b", "d", "a", "other", "c"]);
  });

  it("keeps the operation objects themselves", () => {
    const moved = reorderOperations([a, b], ["a"], "forward");
    expect(moved[1]).toBe(a);
    expect(moved[0]).toBe(b);
  });
});

describe("cloneOperationForPaste", () => {
  it("offsets a same-page paste right and down, further for each repeat", () => {
    const first = cloneOperationForPaste(baseOperation, 0);
    const third = cloneOperationForPaste({ ...baseOperation, rect: { ...baseOperation.rect, y: 100 } }, 0, 3);

    expect(first.id).not.toBe(baseOperation.id);
    expect(first.pageIndex).toBe(0);
    expect(first.rect).toEqual({ x: 22, y: 8, width: 120, height: 30 });
    expect(third.rect).toEqual({ x: 46, y: 64, width: 120, height: 30 });
  });

  it("stops a same-page paste at the bottom edge of the page (PDF y = 0)", () => {
    const copy = cloneOperationForPaste({ ...baseOperation, rect: { ...baseOperation.rect, y: 30 } }, 0, 4);
    expect(copy.rect).toEqual({ x: 58, y: 0, width: 120, height: 30 });
  });

  it("keeps the exact position when pasting onto another page", () => {
    const copy = cloneOperationForPaste(baseOperation, 2, 5);
    expect(copy.id).not.toBe(baseOperation.id);
    expect(copy.pageIndex).toBe(2);
    expect(copy.rect).toEqual(baseOperation.rect);
  });

  it("leaves the source operation untouched", () => {
    const source = { ...baseOperation, rect: { ...baseOperation.rect } };
    cloneOperationForPaste(source, 0, 2);
    expect(source).toEqual(baseOperation);
  });

  it("pastes replacement text as free text without the source mask", () => {
    const replacement: TextOperation = {
      ...baseOperation,
      whiteout: true,
      sourceCoverRect: { x: 10, y: 20, width: 120, height: 30 },
    };
    for (const target of [0, 1]) {
      const copy = cloneOperationForPaste(replacement, target) as TextOperation;
      expect(copy.sourceCoverRect).toBeUndefined();
      expect(copy.whiteout).toBe(false);
      expect(copy.text).toBe("Invoice total");
    }
  });

  it("moves ink points, line endpoints and callout leaders with the box", () => {
    const ink: InkOperation = {
      id: "ink",
      type: "ink",
      pageIndex: 1,
      rect: { x: 10, y: 50, width: 40, height: 40 },
      points: [{ x: 10, y: 90 }, { x: 50, y: 50 }],
      stroke: "#111827",
      strokeWidth: 2,
      createdAt: 1,
    };
    const line: ShapeOperation = {
      id: "line",
      type: "shape",
      kind: "arrow",
      pageIndex: 1,
      rect: { x: 10, y: 50, width: 40, height: 30 },
      start: { x: 10, y: 50 },
      end: { x: 50, y: 80 },
      stroke: "#111827",
      strokeWidth: 2,
      createdAt: 1,
    };
    const callout: AnnotationOperation = {
      id: "callout",
      type: "annotation",
      kind: "callout",
      pageIndex: 1,
      rect: { x: 80, y: 120, width: 160, height: 60 },
      color: "#4f46e5",
      anchor: { x: 35, y: 150 },
      elbow: { x: 62, y: 150 },
      createdAt: 1,
    };

    const inkCopy = cloneOperationForPaste(ink, 1, 2) as InkOperation;
    expect(inkCopy.points).toEqual([{ x: 34, y: 66 }, { x: 74, y: 26 }]);
    const lineCopy = cloneOperationForPaste(line, 1, 2) as ShapeOperation;
    expect(lineCopy.start).toEqual({ x: 34, y: 26 });
    expect(lineCopy.end).toEqual({ x: 74, y: 56 });
    const calloutCopy = cloneOperationForPaste(callout, 1, 2) as AnnotationOperation;
    expect(calloutCopy.anchor).toEqual({ x: 59, y: 126 });
    expect(calloutCopy.elbow).toEqual({ x: 86, y: 126 });

    // Onto another page every drawn point stays put.
    expect((cloneOperationForPaste(ink, 0, 2) as InkOperation).points).toEqual(ink.points);
    expect((cloneOperationForPaste(line, 0, 2) as ShapeOperation).end).toEqual(line.end);
    expect((cloneOperationForPaste(callout, 0, 2) as AnnotationOperation).anchor).toEqual(callout.anchor);
  });
});

describe("clampNudgeDelta", () => {
  const page = { width: 600, height: 800 };
  const nudge = (operations: EditOperation[], dx: number, dy: number) =>
    clampNudgeDelta(operations, dx, dy, page.width, page.height);

  it("does not move an empty selection", () => {
    expect(nudge([], 10, -10)).toEqual({ dx: 0, dy: 0 });
  });

  it("passes a delta through when the box stays on the page", () => {
    const op = box("a", 0, { x: 100, y: 100, width: 50, height: 50 });
    expect(nudge([op], 10, -10)).toEqual({ dx: 10, dy: -10 });
  });

  it("stops at each page edge", () => {
    const op = box("a", 0, { x: 4, y: 3, width: 50, height: 50 });
    expect(nudge([op], -10, 0)).toEqual({ dx: -4, dy: 0 });
    expect(nudge([op], 0, -10)).toEqual({ dx: 0, dy: -3 });
    const corner = box("b", 0, { x: 545, y: 742, width: 50, height: 50 });
    expect(nudge([corner], 10, 0)).toEqual({ dx: 5, dy: 0 });
    expect(nudge([corner], 0, 10)).toEqual({ dx: 0, dy: 8 });
  });

  it("returns a plain zero, not -0, for an operation flush with an edge", () => {
    const op = box("a", 0, { x: 0, y: 0, width: 50, height: 50 });
    const { dx, dy } = nudge([op], -1, -1);
    expect(Object.is(dx, 0)).toBe(true);
    expect(Object.is(dy, 0)).toBe(true);
  });

  it("clamps a group by its combined bounds", () => {
    const left = box("left", 0, { x: 2, y: 400, width: 10, height: 10 });
    const right = box("right", 0, { x: 580, y: 400, width: 15, height: 10 });
    expect(nudge([left, right], -10, 0)).toEqual({ dx: -2, dy: 0 });
    expect(nudge([left, right], 10, 0)).toEqual({ dx: 5, dy: 0 });
  });

  it("never moves an oversized or off-page box further out, but lets it move back", () => {
    const wide = box("wide", 0, { x: -20, y: 100, width: 700, height: 50 });
    expect(nudge([wide], -5, 0)).toEqual({ dx: 0, dy: 0 });
    expect(nudge([wide], 5, 0)).toEqual({ dx: 0, dy: 0 });
    const below = box("below", 0, { x: 100, y: -30, width: 50, height: 20 });
    expect(nudge([below], 0, -10)).toEqual({ dx: 0, dy: 0 });
    expect(nudge([below], 0, 10)).toEqual({ dx: 0, dy: 10 });
    for (const result of [nudge([wide], -5, 0), nudge([below], 0, -10)]) {
      expect(Number.isNaN(result.dx) || Number.isNaN(result.dy)).toBe(false);
    }
  });
});
