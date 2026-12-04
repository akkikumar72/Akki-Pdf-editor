// Optimized hot paths must be observationally equivalent to the frozen
// originals they replaced. Each reference lives in ./reference/.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { collapseSupersededPaintRuns } from "../../src/utils/textRunGrouping";
import { referenceCollapseSupersededPaintRuns } from "./reference/collapseSupersededPaintRuns";
import { textItems } from "./arbitraries";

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
