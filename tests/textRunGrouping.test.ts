import { describe, expect, it } from "vitest";
import {
  collapseSupersededPaintRuns,
  findNearbyTextRunForStyle,
  groupEditableTextRuns,
  sortInReadingOrder,
} from "../src/utils/textRunGrouping";
import type { TextItem } from "../src/types/editor";

function item(overrides: Partial<TextItem> = {}): TextItem {
  return {
    str: "word",
    pageIndex: 0,
    rect: { x: 10, y: 700, width: 40, height: 12 },
    fontSize: 12,
    ...overrides,
  };
}

describe("collapseSupersededPaintRuns", () => {
  it("joins a fragment painted to the left of an existing run", () => {
    const collapsed = collapseSupersededPaintRuns([
      item({ str: "Right", rect: { x: 30, y: 700, width: 20, height: 12 } }),
      item({ str: "Left", rect: { x: 5, y: 700, width: 20, height: 12 } }),
    ]);

    expect(collapsed.map((entry) => entry.str)).toEqual(["Right", "Left"]);
  });

  it("assigns a bridge fragment to the closest compatible run", () => {
    const collapsed = collapseSupersededPaintRuns([
      item({ str: "A", rect: { x: 0, y: 700, width: 10, height: 12 } }),
      item({ str: "B", rect: { x: 35, y: 700, width: 10, height: 12 } }),
      item({ str: "bridge", rect: { x: 20, y: 700, width: 10, height: 12 } }),
    ]);

    expect(collapsed.map((entry) => entry.str)).toEqual(["A", "B", "bridge"]);
  });

  it("keeps a bridge fragment with the first run when a later run is farther away", () => {
    const collapsed = collapseSupersededPaintRuns([
      item({ str: "A", rect: { x: 0, y: 700, width: 10, height: 12 } }),
      item({ str: "B", rect: { x: 35, y: 700, width: 10, height: 12 } }),
      item({ str: "bridge", rect: { x: 15, y: 700, width: 10, height: 12 } }),
    ]);

    expect(collapsed.map((entry) => entry.str)).toEqual(["A", "bridge", "B"]);
  });
});

describe("groupEditableTextRuns", () => {
  it("merges adjacent same-line fragments into one run with a joined string and union rect", () => {
    const runs = groupEditableTextRuns([
      item({ str: "Invoice", rect: { x: 10, y: 700, width: 50, height: 12 } }),
      item({ str: "total", rect: { x: 64, y: 700, width: 34, height: 12 } }),
    ]);
    expect(runs).toHaveLength(1);
    expect(runs[0].str).toBe("Invoice total");
    expect(runs[0].rect).toEqual({ x: 10, y: 700, width: 88, height: 12 });
  });

  it("keeps only the later text layer when an exported replacement repaints a run", () => {
    const runs = groupEditableTextRuns(collapseSupersededPaintRuns([
      item({ str: "Invoice", rect: { x: 10, y: 700, width: 50, height: 12 } }),
      item({ str: "total", rect: { x: 64, y: 700, width: 34, height: 12 } }),
      // PDF export appends the replacement after the covered source operators.
      item({ str: "Invoice subtotal", rect: { x: 10, y: 700, width: 96, height: 12 } }),
    ]));

    expect(runs).toHaveLength(1);
    expect(runs[0].str).toBe("Invoice subtotal");
  });

  it("keeps only the newest layer across repeated exports even when the new text is shorter", () => {
    const runs = groupEditableTextRuns(collapseSupersededPaintRuns([
      item({ str: "Invoice", rect: { x: 10, y: 700, width: 50, height: 12 } }),
      item({ str: "total", rect: { x: 64, y: 700, width: 34, height: 12 } }),
      item({ str: "Invoice subtotal", rect: { x: 10, y: 700, width: 96, height: 12 } }),
      item({ str: "Paid", rect: { x: 10, y: 700, width: 24, height: 12 } }),
    ]));

    expect(runs).toHaveLength(1);
    expect(runs[0].str).toBe("Paid");
  });

  it("joins word fragments split mid-word without inserting a space", () => {
    // Negative/zero gap between "Tech" and "nical" (same word split by the PDF).
    const runs = groupEditableTextRuns([
      item({ str: "Tech", rect: { x: 10, y: 700, width: 30, height: 12 } }),
      item({ str: "nical", rect: { x: 39, y: 700, width: 30, height: 12 } }),
    ]);
    expect(runs).toHaveLength(1);
    expect(runs[0].str).toBe("Technical");
  });

  it("splits runs across different lines", () => {
    const runs = groupEditableTextRuns([
      item({ str: "line one", rect: { x: 10, y: 700, width: 60, height: 12 } }),
      item({ str: "line two", rect: { x: 10, y: 660, width: 60, height: 12 } }),
    ]);
    expect(runs).toHaveLength(2);
    expect(runs.map((run) => run.str)).toEqual(["line one", "line two"]);
  });

  it("splits runs when the font scale differs sharply (heading vs body)", () => {
    const runs = groupEditableTextRuns([
      item({ str: "Heading", fontSize: 24, rect: { x: 10, y: 700, width: 90, height: 24 } }),
      item({ str: "body", fontSize: 10, rect: { x: 104, y: 706, width: 30, height: 10 } }),
    ]);
    expect(runs).toHaveLength(2);
  });

  it("splits runs across a wide horizontal gap (table columns)", () => {
    const runs = groupEditableTextRuns([
      item({ str: "Name", rect: { x: 10, y: 700, width: 40, height: 12 } }),
      item({ str: "Amount", rect: { x: 300, y: 700, width: 50, height: 12 } }),
    ]);
    expect(runs).toHaveLength(2);
  });

  it("styles the merged run from the most specific fragment (weight beats family and size)", () => {
    const runs = groupEditableTextRuns([
      item({ str: "Total:", fontWeight: 700, fontName: "Inter-Bold", cssFontFamily: "Inter", rect: { x: 10, y: 700, width: 40, height: 12 } }),
      item({ str: "$42", fontWeight: 400, cssFontFamily: "sans-serif", rect: { x: 54, y: 700, width: 26, height: 12 } }),
    ]);
    expect(runs).toHaveLength(1);
    expect(runs[0].fontWeight).toBe(700);
    expect(runs[0].cssFontFamily).toBe("Inter");
  });

  it("prefers a named (non-internal) font over a generic family at equal weight", () => {
    const runs = groupEditableTextRuns([
      item({ str: "a", cssFontFamily: "sans-serif", fontName: "g_d0_f4", rect: { x: 10, y: 700, width: 10, height: 12 } }),
      item({ str: "b", cssFontFamily: "sans-serif", fontName: "UberMove-Regular", rect: { x: 22, y: 700, width: 10, height: 12 } }),
    ]);
    expect(runs).toHaveLength(1);
    expect(runs[0].fontName).toBe("UberMove-Regular");
  });

  it("returns no runs for no items", () => {
    expect(groupEditableTextRuns([])).toEqual([]);
  });
});

describe("findNearbyTextRunForStyle", () => {
  // pageHeight 792, scale 1: viewport top = 792 - y - height.
  const runs = [
    item({ str: "near", rect: { x: 100, y: 700, width: 60, height: 12 } }), // viewport top 80
    item({ str: "far", rect: { x: 100, y: 300, width: 60, height: 12 } }), // viewport top 480
  ];

  it("picks the run on the same line as the point", () => {
    const found = findNearbyTextRunForStyle({ left: 130, top: 82, width: 1, height: 12 }, runs, 792, 1);
    expect(found?.str).toBe("near");
  });

  it("returns undefined when every run is vertically out of tolerance", () => {
    const found = findNearbyTextRunForStyle({ left: 130, top: 250, width: 1, height: 12 }, runs, 792, 1);
    expect(found).toBeUndefined();
  });

  it("skips runs that are too far horizontally even on the same line", () => {
    const found = findNearbyTextRunForStyle({ left: 500, top: 82, width: 1, height: 12 }, runs, 792, 1);
    expect(found).toBeUndefined();
  });
});

describe("sortInReadingOrder", () => {
  it("orders by page, then line top to bottom, then x, keeping a drifting baseline on one line", () => {
    const sorted = sortInReadingOrder([
      item({ str: "p1", pageIndex: 1, rect: { x: 0, y: 700, width: 5, height: 10 } }),
      item({ str: "c", rect: { x: 100, y: 701.9, width: 5, height: 10 } }),
      item({ str: "low", rect: { x: 0, y: 600, width: 5, height: 10 } }),
      item({ str: "a", rect: { x: 0, y: 700, width: 5, height: 10 } }),
      item({ str: "b", rect: { x: 50, y: 701, width: 5, height: 10 } }),
    ]);
    expect(sorted.map((entry) => entry.str)).toEqual(["a", "b", "c", "low", "p1"]);
  });

  it("gives NaN coordinates and pages a fixed place after every number", () => {
    const sorted = sortInReadingOrder([
      item({ str: "nan-page", pageIndex: Number.NaN }),
      item({ str: "nan-y", rect: { x: 0, y: Number.NaN, width: 5, height: 10 } }),
      item({ str: "nan-x-2", rect: { x: Number.NaN, y: 700, width: 5, height: 10 } }),
      item({ str: "nan-x-1", rect: { x: Number.NaN, y: 700, width: 5, height: 10 } }),
      item({ str: "first", rect: { x: 0, y: 700, width: 5, height: 10 } }),
      item({ str: "nan-page-2", pageIndex: Number.NaN }),
    ]);
    expect(sorted.map((entry) => entry.str)).toEqual(["first", "nan-x-2", "nan-x-1", "nan-y", "nan-page", "nan-page-2"]);
  });
});

describe("collapseSupersededPaintRuns index", () => {
  it("finds runs across huge or non-finite coordinates by scanning the page", () => {
    const collapsed = collapseSupersededPaintRuns([
      item({ str: "huge", rect: { x: 10, y: 1e300, width: 40, height: 12 } }),
      item({ str: "huge-repaint", rect: { x: 10, y: 1e300, width: 40, height: 12 } }),
      item({ str: "inf", rect: { x: 10, y: Number.POSITIVE_INFINITY, width: 40, height: 12 } }),
    ]);
    expect(collapsed.map((entry) => entry.str)).toEqual(["huge-repaint", "inf"]);
  });

  it("moves a restarted run to its new line band", () => {
    const collapsed = collapseSupersededPaintRuns([
      // Middle at y=704 sits on a bucket edge; the 1pt-lower repaint lands in the bucket below.
      item({ str: "old", rect: { x: 10, y: 698, width: 40, height: 12 } }),
      item({ str: "new", rect: { x: 10, y: 697, width: 40, height: 12 } }),
      item({ str: "next", rect: { x: 52, y: 697, width: 20, height: 12 } }),
    ]);
    expect(collapsed.map((entry) => entry.str)).toEqual(["new", "next"]);
  });
  it("looks only at nearby line bands on a page with many lines", () => {
    const lines = Array.from({ length: 12 }, (_, index) => item({ str: `line ${index}`, rect: { x: 10, y: 700 - index * 20, width: 40, height: 12 } }));
    const collapsed = collapseSupersededPaintRuns([
      ...lines,
      // Too far right to join line 5: a second run in the same band.
      item({ str: "far", rect: { x: 300, y: 600, width: 40, height: 12 } }),
      // Overlaps line 5's run without restarting it, so it joins at gap 0.
      item({ str: "overlap", rect: { x: 30, y: 600, width: 40, height: 12 } }),
      item({ str: "repaint", rect: { x: 10, y: 480, width: 40, height: 12 } }),
    ]);
    expect(collapsed.map((entry) => entry.str)).toEqual([
      ...lines.slice(0, 6).map((entry) => entry.str),
      "overlap",
      ...lines.slice(6, 11).map((entry) => entry.str),
      "repaint",
      "far",
    ]);
  });
});
