// Optimized hot paths must be observationally equivalent to the frozen
// originals they replaced. Each reference lives in ./reference/.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ExportPipeline } from "../../src/engine/exportPipeline";
import type { TextItem } from "../../src/types/editor";
import { collapseSupersededPaintRuns } from "../../src/utils/textRunGrouping";
import { referenceCollapseSupersededPaintRuns } from "./reference/collapseSupersededPaintRuns";
import { referenceEffectiveTextItems, referenceGroupRows } from "./reference/textVisibility";
import { operations, textItems } from "./arbitraries";

const pipeline = new ExportPipeline();
const textOf = (rows: TextItem[][]) => rows.map((row) => row.map((item) => item.str).join(" ")).join("\n");

describe("data export ≡ all-pairs visibility merge", () => {
  it("toText(items, ops) equals grouping the original effective items", () => {
    fc.assert(
      fc.property(textItems({ pages: 4, maxLength: 40 }), operations(16), (items, ops) => {
        expect(pipeline.toText(items, ops)).toBe(pipeline.toText(referenceEffectiveTextItems(items, ops), []));
      }),
      { numRuns: 300 },
    );
  });
});

describe("binary-search row grouping ≡ first-match linear scan", () => {
  it("groups finite text into the same rows", () => {
    fc.assert(
      fc.property(textItems({ pages: 3, maxLength: 60 }), (items) => {
        expect(pipeline.toText(items, [])).toBe(textOf(referenceGroupRows(items)));
      }),
      { numRuns: 400 },
    );
  });
});

describe("collapseSupersededPaintRuns ≡ linear-scan reference", () => {
  it("returns the same items in the same order for realistic pages", () => {
    fc.assert(
      fc.property(textItems({ pages: 3, maxLength: 80 }), (items) => {
        expect(collapseSupersededPaintRuns(items)).toEqual(referenceCollapseSupersededPaintRuns(items));
      }),
      { numRuns: 400 },
    );
  });

  it("stays equivalent for NaN, ±Infinity, -0 and negative geometry", () => {
    fc.assert(
      fc.property(textItems({ pages: 2, maxLength: 30, weird: true }), (items) => {
        expect(collapseSupersededPaintRuns(items)).toEqual(referenceCollapseSupersededPaintRuns(items));
      }),
      { numRuns: 400 },
    );
  });
});
