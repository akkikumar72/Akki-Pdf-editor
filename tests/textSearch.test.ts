import { describe, expect, it } from "vitest";
import { isTextRectSignificantlyCovered, replacementCoverRect } from "../src/utils/textSearch";
import type { TextOperation } from "../src/types/editor";

const operation: TextOperation = {
  id: "text_1",
  type: "text",
  pageIndex: 0,
  rect: { x: 100, y: 700, width: 110, height: 14 },
  text: "Replaced",
  fontFamily: "Inter",
  fontSize: 12,
  color: "#111827",
  align: "left",
  createdAt: 1,
};

describe("text cover helpers", () => {
  it("measures cover significance against the source text area", () => {
    const source = { x: 0, y: 0, width: 100, height: 10 };
    expect(isTextRectSignificantlyCovered(source, { x: 0, y: 0, width: 49, height: 10 })).toBe(false);
    expect(isTextRectSignificantlyCovered(source, { x: 0, y: 0, width: 50, height: 10 })).toBe(true);
    expect(isTextRectSignificantlyCovered({ ...source, width: 0 }, source)).toBe(false);
  });

  it("covers the source rect, else the whiteout rect, else nothing", () => {
    const source = { x: 1, y: 2, width: 3, height: 4 };
    expect(replacementCoverRect({ ...operation, sourceCoverRect: source })).toEqual(source);
    expect(replacementCoverRect({ ...operation, whiteout: true })).toEqual(operation.rect);
    expect(replacementCoverRect(operation)).toBeUndefined();
  });
});
