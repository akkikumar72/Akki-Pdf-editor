import { describe, expect, it } from "vitest";
import {
  duplicatePageSizes,
  extractedContentAfterDelete,
  extractedContentAfterDuplicate,
  extractedContentAfterInsert,
  extractedContentAfterMove,
  movePageIndex,
  remapOperationsForCroppedPages,
  reorderPageSizes,
  shiftOperationsForDeletedPage,
  shiftOperationsForDuplicatedPage,
  shiftOperationsForInsertedPage,
  shiftOperationsForMovedPage,
} from "../src/editor/pageOperations";
import type { EditOperation, TextItem, TextOperation } from "../src/types/editor";

function operation(id: string, pageIndex: number): TextOperation {
  return {
    id,
    type: "text",
    pageIndex,
    rect: { x: 10, y: 20, width: 100, height: 24 },
    text: id,
    fontFamily: "Inter",
    fontSize: 12,
    color: "#111827",
    align: "left",
    createdAt: 1,
  };
}

function pageLink(id: string, pageIndex: number, targetPage: number): EditOperation {
  return {
    id,
    type: "link",
    pageIndex,
    rect: { x: 10, y: 20, width: 100, height: 24 },
    target: { kind: "page", pageIndex: targetPage },
    createdAt: 1,
  };
}

describe("page operations: internal link targets", () => {
  const targetOf = (operation: EditOperation) =>
    operation.type === "link" && operation.target.kind === "page" ? operation.target.pageIndex : undefined;

  it("renumbers link targets when a page is inserted before them", () => {
    const shifted = shiftOperationsForInsertedPage([pageLink("to-0", 0, 0), pageLink("to-3", 0, 3), pageLink("from-2", 2, 0)], 1);
    expect(shifted.map((op) => [op.id, op.pageIndex, targetOf(op)])).toEqual([
      ["to-0", 0, 0],
      ["to-3", 0, 4],
      ["from-2", 3, 0],
    ]);
  });

  it("keeps an untouched link as the same object", () => {
    const link = pageLink("to-0", 0, 0);
    expect(shiftOperationsForInsertedPage([link], 3)[0]).toBe(link);
  });

  it("renumbers link targets after a deleted page and drops links to the deleted page", () => {
    const shifted = shiftOperationsForDeletedPage([pageLink("to-1", 0, 1), pageLink("to-2", 0, 2), pageLink("to-0", 2, 0)], 1);
    expect(shifted.map((op) => [op.id, op.pageIndex, targetOf(op)])).toEqual([
      ["to-2", 0, 1],
      ["to-0", 1, 0],
    ]);
  });
});

describe("page operations", () => {
  it("shifts overlays after an inserted page", () => {
    const shifted = shiftOperationsForInsertedPage([operation("a", 0), operation("b", 1), operation("c", 2)], 1);
    expect(shifted.map((item) => [item.id, item.pageIndex])).toEqual([
      ["a", 0],
      ["b", 2],
      ["c", 3],
    ]);
  });

  it("drops overlays on a deleted page and shifts following pages back", () => {
    const shifted = shiftOperationsForDeletedPage([operation("a", 0), operation("b", 1), operation("c", 2)], 1);
    expect(shifted.map((item) => [item.id, item.pageIndex])).toEqual([
      ["a", 0],
      ["c", 1],
    ]);
  });

  it("translates cropped-page rects while preserving the size of partially clipped objects", () => {
    const inside = operation("inside", 0);
    const partial = { ...operation("partial", 0), rect: { x: 80, y: 45, width: 50, height: 30 } };
    const untouched = operation("other-page", 1);
    const remapped = remapOperationsForCroppedPages(
      [inside, partial, untouched],
      [{ pageIndex: 0, rect: { x: 50, y: 40, width: 60, height: 80 } }],
    );

    expect(remapped.find((item) => item.id === "inside")?.rect).toEqual({ x: -40, y: -20, width: 100, height: 24 });
    expect(remapped.find((item) => item.id === "partial")?.rect).toEqual({ x: 30, y: 5, width: 50, height: 30 });
    expect(remapped.find((item) => item.id === "other-page")).toBe(untouched);
  });

  it("drops operations fully outside the crop but retains a text mask that still intersects", () => {
    const masked = {
      ...operation("masked", 0),
      rect: { x: 0, y: 0, width: 10, height: 10 },
      sourceCoverRect: { x: 55, y: 45, width: 15, height: 10 },
    };
    const remapped = remapOperationsForCroppedPages(
      [{ ...operation("outside", 0), rect: { x: 0, y: 0, width: 5, height: 5 } }, masked],
      [{ pageIndex: 0, rect: { x: 50, y: 40, width: 30, height: 30 } }],
    );

    expect(remapped.map((item) => item.id)).toEqual(["masked"]);
    expect((remapped[0] as TextOperation).sourceCoverRect).toEqual({ x: 5, y: 5, width: 15, height: 10 });
    expect(remapped[0].rect).toEqual({ x: -50, y: -40, width: 10, height: 10 });
  });

  it("translates ink and callout points along with their owning rects", () => {
    const operations: EditOperation[] = [
      {
        id: "ink",
        type: "ink",
        pageIndex: 0,
        rect: { x: 60, y: 50, width: 20, height: 20 },
        points: [{ x: 60, y: 50 }, { x: 80, y: 70 }],
        stroke: "#111827",
        strokeWidth: 2,
        createdAt: 1,
      },
      {
        id: "callout",
        type: "annotation",
        kind: "callout",
        pageIndex: 0,
        rect: { x: 70, y: 70, width: 40, height: 20 },
        anchor: { x: 52, y: 48 },
        elbow: { x: 64, y: 60 },
        color: "#111827",
        createdAt: 2,
      },
    ];
    const remapped = remapOperationsForCroppedPages(
      operations,
      [{ pageIndex: 0, rect: { x: 50, y: 40, width: 100, height: 100 } }],
    );

    expect(remapped[0]).toMatchObject({
      rect: { x: 10, y: 10, width: 20, height: 20 },
      points: [{ x: 10, y: 10 }, { x: 30, y: 30 }],
    });
    expect(remapped[1]).toMatchObject({
      rect: { x: 20, y: 30, width: 40, height: 20 },
      anchor: { x: 2, y: 8 },
      elbow: { x: 14, y: 20 },
    });
  });

  it("translates line endpoints into cropped page coordinates", () => {
    const line: EditOperation = {
      id: "line",
      type: "shape",
      kind: "line",
      pageIndex: 0,
      rect: { x: 60, y: 50, width: 40, height: 30 },
      start: { x: 100, y: 50 },
      end: { x: 60, y: 80 },
      stroke: "#111827",
      strokeWidth: 2,
      createdAt: 1,
    };

    const [remapped] = remapOperationsForCroppedPages(
      [line],
      [{ pageIndex: 0, rect: { x: 50, y: 40, width: 100, height: 100 } }],
    );

    expect(remapped).toMatchObject({
      rect: { x: 10, y: 10, width: 40, height: 30 },
      start: { x: 50, y: 10 },
      end: { x: 10, y: 40 },
    });
  });

  it("keeps a callout whose leader remains visible when its box is outside the crop", () => {
    const callout: EditOperation = {
      id: "callout-leader",
      type: "annotation",
      kind: "callout",
      pageIndex: 0,
      rect: { x: 160, y: 80, width: 80, height: 30 },
      anchor: { x: 70, y: 95 },
      elbow: { x: 130, y: 95 },
      color: "#111827",
      createdAt: 1,
    };

    const [remapped] = remapOperationsForCroppedPages(
      [callout],
      [{ pageIndex: 0, rect: { x: 50, y: 50, width: 60, height: 90 } }],
    );

    expect(remapped).toMatchObject({
      rect: { x: 110, y: 30, width: 80, height: 30 },
      anchor: { x: 20, y: 45 },
      elbow: { x: 80, y: 45 },
    });
  });

  it("keeps a callout when its leader crosses the crop without an endpoint inside", () => {
    const callout: EditOperation = {
      id: "callout-crossing",
      type: "annotation",
      kind: "callout",
      pageIndex: 0,
      rect: { x: 170, y: 80, width: 80, height: 30 },
      anchor: { x: 10, y: 95 },
      elbow: { x: 150, y: 95 },
      color: "#111827",
      createdAt: 1,
    };

    const remapped = remapOperationsForCroppedPages(
      [callout],
      [{ pageIndex: 0, rect: { x: 60, y: 70, width: 40, height: 50 } }],
    );

    expect(remapped).toHaveLength(1);
  });

  it("drops non-callout annotations and callout leaders that stay outside the crop", () => {
    const outside: EditOperation[] = [
      {
        id: "note-outside",
        type: "annotation",
        kind: "note",
        pageIndex: 0,
        rect: { x: 170, y: 10, width: 30, height: 20 },
        color: "#111827",
        createdAt: 1,
      },
      {
        id: "parallel-leader",
        type: "annotation",
        kind: "callout",
        pageIndex: 0,
        rect: { x: 170, y: 40, width: 80, height: 20 },
        anchor: { x: 10, y: 50 },
        elbow: { x: 150, y: 50 },
        color: "#111827",
        createdAt: 2,
      },
      {
        id: "diagonal-leader",
        type: "annotation",
        kind: "callout",
        pageIndex: 0,
        rect: { x: 170, y: 10, width: 20, height: 20 },
        anchor: { x: 10, y: 10 },
        elbow: { x: 20, y: 20 },
        color: "#111827",
        createdAt: 3,
      },
    ];

    expect(remapOperationsForCroppedPages(
      outside,
      [{ pageIndex: 0, rect: { x: 60, y: 70, width: 40, height: 50 } }],
    )).toEqual([]);
  });

  it("uses default and right-side callout leaders and preserves optional leader geometry", () => {
    const operations: EditOperation[] = [
      {
        id: "default-anchor",
        type: "annotation",
        kind: "callout",
        pageIndex: 0,
        rect: { x: 160, y: 80, width: 50, height: 20 },
        elbow: { x: 120, y: 90 },
        color: "#111827",
        createdAt: 1,
      },
      {
        id: "right-anchor",
        type: "annotation",
        kind: "callout",
        pageIndex: 0,
        rect: { x: 20, y: 80, width: 50, height: 20 },
        anchor: { x: 150, y: 90 },
        color: "#111827",
        createdAt: 2,
      },
    ];

    const remapped = remapOperationsForCroppedPages(
      operations,
      [{ pageIndex: 0, rect: { x: 100, y: 80, width: 30, height: 20 } }],
    );

    expect(remapped[0]).toMatchObject({
      id: "default-anchor",
      anchor: undefined,
      elbow: { x: 20, y: 10 },
    });
    expect(remapped[1]).toMatchObject({
      id: "right-anchor",
      anchor: { x: 50, y: 10 },
      elbow: undefined,
    });
  });

  it("remaps an arrow that relies on its rectangle-derived endpoints", () => {
    const arrow: EditOperation = {
      id: "arrow-defaults",
      type: "shape",
      kind: "arrow",
      pageIndex: 0,
      rect: { x: 60, y: 50, width: 40, height: 30 },
      stroke: "#111827",
      strokeWidth: 2,
      createdAt: 1,
    };

    const [remapped] = remapOperationsForCroppedPages(
      [arrow],
      [{ pageIndex: 0, rect: { x: 50, y: 40, width: 100, height: 100 } }],
    );

    expect(remapped).toMatchObject({
      rect: { x: 10, y: 10, width: 40, height: 30 },
      start: undefined,
      end: undefined,
    });
  });

});

describe("page operations: extracted content", () => {
  const text = (str: string, pageIndex: number): TextItem => ({ str, pageIndex, rect: { x: 10, y: 700, width: 40, height: 12 } });
  const link = (pageIndex: number) => ({ pageIndex, rect: { x: 0, y: 0, width: 5, height: 5 }, target: { kind: "page" as const, pageIndex: 0 } });

  it("shifts text and links after an inserted page and keeps untouched entries as the same objects", () => {
    const first = text("a", 0);
    const content = extractedContentAfterInsert({ items: [first, text("b", 1)], links: [link(1)] }, 1);
    expect(content.items.map((item) => [item.str, item.pageIndex])).toEqual([["a", 0], ["b", 2]]);
    expect(content.items[0]).toBe(first);
    expect(content.links.map((entry) => entry.pageIndex)).toEqual([2]);
  });

  it("drops the deleted page's text and links and shifts the rest down", () => {
    const content = extractedContentAfterDelete({ items: [text("a", 0), text("b", 1), text("c", 2)], links: [link(1), link(2)] }, 1);
    expect(content.items.map((item) => [item.str, item.pageIndex])).toEqual([["a", 0], ["c", 1]]);
    expect(content.links.map((entry) => entry.pageIndex)).toEqual([1]);
  });
});

describe("page operations: moving a page", () => {
  const targetOf = (operation: EditOperation) =>
    operation.type === "link" && operation.target.kind === "page" ? operation.target.pageIndex : undefined;

  it("sends the moved page to its target and shifts the pages it passed", () => {
    // Pages [A, B, C, D, E]; moving B (1) to 3 gives [A, C, D, B, E].
    expect([0, 1, 2, 3, 4].map((page) => movePageIndex(page, 1, 3))).toEqual([0, 3, 1, 2, 4]);
    // Moving D (3) to 1 gives [A, D, B, C, E].
    expect([0, 1, 2, 3, 4].map((page) => movePageIndex(page, 3, 1))).toEqual([0, 2, 3, 1, 4]);
    expect([0, 1, 2].map((page) => movePageIndex(page, 2, 2))).toEqual([0, 1, 2]);
  });

  it("moves overlays and internal link targets with their pages", () => {
    const moved = shiftOperationsForMovedPage(
      [operation("on-0", 0), operation("on-1", 1), operation("on-2", 2), pageLink("link", 2, 0), operation("on-3", 3)],
      0,
      2,
    );
    expect(moved.map((op) => [op.id, op.pageIndex, targetOf(op)])).toEqual([
      ["on-0", 2, undefined],
      ["on-1", 0, undefined],
      ["on-2", 1, undefined],
      ["link", 1, 2],
      ["on-3", 3, undefined],
    ]);
  });

  it("keeps the same overlays when a page stays where it is", () => {
    const operations = [operation("a", 0), pageLink("b", 1, 0)];
    expect(shiftOperationsForMovedPage(operations, 1, 1)).toBe(operations);
  });

  it("renumbers extracted text and links with the moved pages", () => {
    const text = (str: string, pageIndex: number): TextItem => ({ str, pageIndex, rect: { x: 0, y: 0, width: 1, height: 1 } });
    const content = {
      items: [text("a", 0), text("b", 1), text("c", 2)],
      links: [{ pageIndex: 2, rect: { x: 0, y: 0, width: 1, height: 1 }, target: { kind: "url" as const, href: "https://a.test" } }],
    };
    const moved = extractedContentAfterMove(content, 2, 0);
    expect(moved.items.map((item) => [item.str, item.pageIndex])).toEqual([["a", 1], ["b", 2], ["c", 0]]);
    expect(moved.links.map((link) => link.pageIndex)).toEqual([0]);
    expect(extractedContentAfterMove(content, 1, 1)).toBe(content);
  });

  it("reorders page sizes into a new array", () => {
    const sizes = ["A", "B", "C", "D"];
    expect(reorderPageSizes(sizes, 0, 2)).toEqual(["B", "C", "A", "D"]);
    expect(reorderPageSizes(sizes, 3, 1)).toEqual(["A", "D", "B", "C"]);
    const unchanged = reorderPageSizes(sizes, 2, 2);
    expect(unchanged).toEqual(sizes);
    expect(unchanged).not.toBe(sizes);
    expect(sizes).toEqual(["A", "B", "C", "D"]);
  });
});

describe("page operations: duplicating a page", () => {
  const targetOf = (operation: EditOperation) =>
    operation.type === "link" && operation.target.kind === "page" ? operation.target.pageIndex : undefined;

  it("copies the source page's overlays onto the duplicate and shifts later pages", () => {
    const shifted = shiftOperationsForDuplicatedPage(
      [operation("on-0", 0), operation("on-1", 1), pageLink("to-2", 1, 2), pageLink("to-0", 2, 0)],
      1,
    );
    const originals = shifted.slice(0, 4);
    const copies = shifted.slice(4);

    expect(originals.map((op) => [op.id, op.pageIndex, targetOf(op)])).toEqual([
      ["on-0", 0, undefined],
      ["on-1", 1, undefined],
      ["to-2", 1, 3],
      ["to-0", 3, 0],
    ]);
    expect(copies.map((op) => [op.type, op.pageIndex, targetOf(op)])).toEqual([
      ["text", 2, undefined],
      ["link", 2, 3],
    ]);
    // Copies are independent overlays, not aliases of the source page's.
    const ids = new Set(shifted.map((op) => op.id));
    expect(ids.size).toBe(shifted.length);
    expect((copies[0] as TextOperation).text).toBe("on-1");
    expect(copies[0].createdAt).toBeGreaterThan(1);
  });

  it("adds nothing when the source page has no overlays", () => {
    const shifted = shiftOperationsForDuplicatedPage([operation("a", 0), operation("b", 2)], 1);
    expect(shifted.map((op) => [op.id, op.pageIndex])).toEqual([["a", 0], ["b", 3]]);
  });

  it("gives the duplicate the source page's text and links and shifts later pages", () => {
    const text = (str: string, pageIndex: number): TextItem => ({ str, pageIndex, rect: { x: 0, y: 0, width: 1, height: 1 } });
    const link = (pageIndex: number) => ({ pageIndex, rect: { x: 0, y: 0, width: 1, height: 1 }, target: { kind: "page" as const, pageIndex: 0 } });
    const content = extractedContentAfterDuplicate({ items: [text("a", 0), text("b", 1), text("c", 2)], links: [link(1), link(2)] }, 1);
    expect(content.items.map((item) => [item.str, item.pageIndex])).toEqual([["a", 0], ["b", 1], ["c", 3], ["b", 2]]);
    expect(content.links.map((entry) => entry.pageIndex)).toEqual([1, 3, 2]);
  });

  it("inserts a copy of the source page's size right after it", () => {
    const sizes = ["A", "B", "C"];
    expect(duplicatePageSizes(sizes, 1)).toEqual(["A", "B", "B", "C"]);
    expect(duplicatePageSizes(sizes, 2)).toEqual(["A", "B", "C", "C"]);
    expect(duplicatePageSizes(sizes, 3)).toEqual(sizes);
    expect(duplicatePageSizes(sizes, -1)).toEqual(sizes);
    expect(sizes).toEqual(["A", "B", "C"]);
  });
});
