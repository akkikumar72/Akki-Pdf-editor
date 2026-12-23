import { describe, expect, it } from "vitest";
import {
  clampPageIndex,
  clampScale,
  MAX_SCALE,
  MIN_SCALE,
  parsePageNumberInput,
  SCALE_STEP,
  stepScale,
} from "../src/utils/viewport";

describe("viewport scale", () => {
  it("exposes the zoom range and step", () => {
    expect([MIN_SCALE, MAX_SCALE, SCALE_STEP]).toEqual([0.2, 2.4, 0.1]);
  });

  it("clamps to the zoom range", () => {
    expect(clampScale(0.05)).toBe(0.2);
    expect(clampScale(3)).toBe(2.4);
    expect(clampScale(1)).toBe(1);
  });

  it("rounds to two decimals", () => {
    expect(clampScale(1.2000000000000002)).toBe(1.2);
    expect(clampScale(0.739)).toBe(0.74);
  });

  it("steps without float drift and stops at the bounds", () => {
    expect(stepScale(1.1, SCALE_STEP)).toBe(1.2);
    expect(stepScale(0.3, -SCALE_STEP)).toBe(0.2);
    expect(stepScale(1.18, SCALE_STEP)).toBe(1.28);
    expect(stepScale(2.4, SCALE_STEP)).toBe(2.4);
    expect(stepScale(0.2, -SCALE_STEP)).toBe(0.2);
    let scale = 1;
    for (let i = 0; i < 5; i += 1) scale = stepScale(scale, SCALE_STEP);
    expect(scale).toBe(1.5);
  });
});

describe("clampPageIndex", () => {
  it("returns 0 for an empty document", () => {
    expect(clampPageIndex(3, 0)).toBe(0);
    expect(clampPageIndex(-1, -2)).toBe(0);
  });

  it("clamps into the page range", () => {
    expect(clampPageIndex(-1, 5)).toBe(0);
    expect(clampPageIndex(2, 5)).toBe(2);
    expect(clampPageIndex(9, 5)).toBe(4);
  });
});

describe("parsePageNumberInput", () => {
  it("turns a 1-based page number into a page index", () => {
    expect(parsePageNumberInput("1", 5)).toBe(0);
    expect(parsePageNumberInput(" 5 ", 5)).toBe(4);
    expect(parsePageNumberInput("03", 5)).toBe(2);
  });

  it.each(["", " ", "0", "6", "-1", "2.5", "1e1", "abc", "2a", "+2"])("rejects %j", (raw) => {
    expect(parsePageNumberInput(raw, 5)).toBeNull();
  });

  it("rejects every input when there are no pages", () => {
    expect(parsePageNumberInput("1", 0)).toBeNull();
  });
});
