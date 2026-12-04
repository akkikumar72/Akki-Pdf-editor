// Machine-checked proofs of the arithmetic invariants in docs/invariants.md.
// Each function is transcribed to SMT next to its claim, and Z3 searches for a
// counterexample: "unsat" proves the claim for every real (or integer) input.
// A "sat" answer is replayed against the real TypeScript function, so a
// counterexample is only reported when the shipped code shows it too.
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { clampRect, pdfPointToViewport, pdfRectToViewport, viewportPointToPdf, viewportRectToPdf } from "../../src/utils/coordinates";
import { clampToolbarLeft } from "../../src/utils/toolbarPlacement";
import { isTextRectSignificantlyCovered } from "../../src/utils/textSearch";
import { padReplacementCoverRect, textBaselineDrawY, textBaselineTopPaddingPx } from "../../src/utils/textMetrics";
import { ExportPipeline } from "../../src/engine/exportPipeline";
import type { TextItem } from "../../src/types/editor";
import { referenceGroupRows } from "../properties/reference/textVisibility";
import { check, shutdownZ3, z3, type Z3 } from "./z3";

afterAll(shutdownZ3);

type Real = ReturnType<Z3["Real"]["const"]>;
const helpers = (Z3: Z3) => ({
  real: (name: string) => Z3.Real.const(name),
  val: (value: number | string) => Z3.Real.val(value),
  min: (a: Real, b: Real) => Z3.If(a.le(b), a, b) as Real,
  max: (a: Real, b: Real) => Z3.If(a.ge(b), a, b) as Real,
});
const realValue = (model: { eval: (expr: never) => unknown }, expr: unknown) =>
  (model.eval(expr as never) as { asNumber: () => number }).asNumber();

describe("PROVED over the reals", () => {
  it("INV-01 viewport <-> PDF conversions are inverse for every positive zoom", async () => {
    const Z3 = await z3();
    const { real } = helpers(Z3);
    const [x, y, w, h, H, s] = ["x", "y", "w", "h", "H", "s"].map(real);
    // pdfPointToViewport then viewportPointToPdf
    const back = { x: x.mul(s).div(s), y: H.sub(H.sub(y).mul(s).div(s)) };
    // pdfRectToViewport then viewportRectToPdf
    const left = x.mul(s);
    const top = H.sub(y).sub(h).mul(s);
    const width = w.mul(s);
    const height = h.mul(s);
    const rect = { x: left.div(s), y: H.sub(top.add(height).div(s)), w: width.div(s), h: height.div(s) };
    const claim = Z3.And(back.x.eq(x), back.y.eq(y), rect.x.eq(x), rect.y.eq(y), rect.w.eq(w), rect.h.eq(h));
    expect((await check(Z3, [s.gt(0)], claim)).result).toBe("unsat");
  });

  it("INV-02 clampRect keeps every box on a page at least 1pt wide and tall, and is idempotent", async () => {
    const Z3 = await z3();
    const { real, val, min, max } = helpers(Z3);
    const [x, w, W] = ["x", "w", "W"].map(real);
    const width = max(val(1), min(w, W));
    const left = max(val(0), min(x, W.sub(width)));
    const width2 = max(val(1), min(width, W));
    const left2 = max(val(0), min(left, W.sub(width2)));
    const claim = Z3.And(left.ge(0), left.add(width).le(W), width.ge(1), width.le(W), width2.eq(width), left2.eq(left));
    // One axis covers both: y/height use the same formula with the page height.
    expect((await check(Z3, [W.ge(1)], claim)).result).toBe("unsat");
  });

  it("regression toolbar-overflow: clampToolbarLeft keeps the toolbar between the 8px margins, and leaves an in-range position alone", async () => {
    const Z3 = await z3();
    const { real, val, min, max } = helpers(Z3);
    const [left, w, S] = ["left", "w", "S"].map(real);
    const maxLeft = S.sub(w).sub(8);
    const placed = Z3.If(maxLeft.le(8), val(8), min(max(val(8), left), maxLeft)) as Real;
    const claim = Z3.Implies(
      maxLeft.gt(8),
      Z3.And(placed.ge(8), placed.add(w).le(S.sub(8)), Z3.Implies(Z3.And(left.ge(8), left.le(maxLeft)), placed.eq(left))),
    );
    expect((await check(Z3, [w.gt(0)], claim)).result).toBe("unsat");
  });

  it("INV-17 hiding a text run is monotone: a cover that grows never un-hides it", async () => {
    const Z3 = await z3();
    const { real, val, min, max } = helpers(Z3);
    const [ix, iy, iw, ih, cx, cy, cw, ch, bx, by, bw, bh] = ["ix", "iy", "iw", "ih", "cx", "cy", "cw", "ch", "bx", "by", "bw", "bh"].map(real);
    const overlap = (x: Real, y: Real, w: Real, h: Real) => {
      const ox = max(val(0), min(ix.add(iw), x.add(w)).sub(max(ix, x)));
      const oy = max(val(0), min(iy.add(ih), y.add(h)).sub(max(iy, y)));
      return ox.mul(oy);
    };
    // isTextRectSignificantlyCovered: overlap / area >= 1/2 with area > 0
    const covered = (x: Real, y: Real, w: Real, h: Real) => overlap(x, y, w, h).ge(iw.mul(ih).mul("1/2"));
    const contains = [bx.le(cx), by.le(cy), bx.add(bw).ge(cx.add(cw)), by.add(bh).ge(cy.add(ch))];
    const claim = Z3.Implies(covered(cx, cy, cw, ch), covered(bx, by, bw, bh));
    expect((await check(Z3, [iw.gt(0), ih.gt(0), cw.ge(0), ch.ge(0), ...contains], claim)).result).toBe("unsat");
  });

  it("regression baseline-padding: the overlay baseline sits exactly where the PDF writer draws it", async () => {
    const Z3 = await z3();
    const { real, val, max } = helpers(Z3);
    const [box, fs, s] = ["box", "fs", "s"].map(real);
    const padding = max(val(0), box.sub(fs.mul("11/50").mul(s)).sub(fs.mul("22/25").mul(s)));
    const overlayBaselineFromBottom = box.sub(padding).sub(fs.mul("22/25").mul(s));
    const exportBaselineFromBottom = fs.mul("11/50").mul(s); // (textBaselineDrawY - y) * s
    const claim = overlayBaselineFromBottom.eq(exportBaselineFromBottom);
    expect((await check(Z3, [fs.gt(0), s.gt(0), box.ge(fs.mul("11/10").mul(s))], claim)).result).toBe("unsat");
  });

  it("regressions ghost-text-cover and cover-clips-line-above: the cover reaches below the run and never above its ascent", async () => {
    const Z3 = await z3();
    const { real, val, max } = helpers(Z3);
    const [y, h, fs] = ["y", "h", "fs"].map(real);
    const pad = max(val(1), fs.mul("9/50"));
    const bottomPad = pad.mul("6/5");
    const coverY = y.sub(bottomPad);
    const coverH = max(fs.mul("1/2"), h.sub(fs.mul("4/25")).add(bottomPad));
    const claim = Z3.And(
      coverY.lt(y),
      coverH.ge(fs.mul("1/2")),
      Z3.Implies(h.ge(fs.mul("33/50")), coverY.add(coverH).le(y.add(h).sub(fs.mul("4/25")))),
    );
    expect((await check(Z3, [fs.gt(0)], claim)).result).toBe("unsat");
  });

  it("INV-14 core lemma: within the wedge and the reach, a dropped point is within sqrt(2) x tolerance of the kept segment", async () => {
    const Z3 = await z3();
    const { real } = helpers(Z3);
    // Coordinates along the kept segment A->P (length L): projection p, offset h.
    const [L, p, h, t, dq] = ["L", "p", "h", "t", "dq"].map(real);
    const assumptions = [
      L.gt(0),
      t.ge(0),
      dq.ge(0),
      dq.mul(dq).eq(p.mul(p).add(h.mul(h))), // |AQ|^2 = p^2 + h^2
      h.mul(h).le(t.mul(t)), // wedge: distance from the line A->P is at most t
      p.ge(0), // the wedge's half-angle is below 90 degrees
      dq.le(L.add(t)), // reach: P is never more than t short of the farthest dropped point
    ];
    const distanceSquared = Z3.If(p.le(L), h.mul(h), h.mul(h).add(p.sub(L).mul(p.sub(L))));
    expect((await check(Z3, assumptions, distanceSquared.le(t.mul(t).mul(2)))).result).toBe("unsat");
  });

  it("EQ-1 bucket superset: every run that can share an item's line lies in the buckets the index scans", async () => {
    const Z3 = await z3();
    const { real, val, min, max } = helpers(Z3);
    const [mA, mB, fa, fb] = ["mA", "mB", "fa", "fb"].map(real);
    const lineTolerance = max(val(2), max(val(1), min(fa, fb)).mul("21/50")); // sameTextLine
    const reach = max(val(2), max(val(1), fb).mul("21/50")); // PageRunIndex.candidates
    const bucket = (value: Real) => Z3.ToInt(value.div(8));
    const sameLine = mA.sub(mB).le(lineTolerance);
    const sameLineBelow = mB.sub(mA).le(lineTolerance);
    const claim = Z3.Implies(
      Z3.And(sameLine, sameLineBelow),
      Z3.And(bucket(mA).ge(bucket(mB.sub(reach)).sub(1)), bucket(mA).le(bucket(mB.add(reach)).add(1))),
    );
    expect((await check(Z3, [], claim)).result).toBe("unsat");
  });
});

describe("PROVED over the integers", () => {
  it("INV-08 deleting the page just inserted is the identity, and both keep page order", async () => {
    const Z3 = await z3();
    const [i, j, k] = ["i", "j", "k"].map((name) => Z3.Int.const(name));
    const insert = (page: typeof i) => Z3.If(page.ge(k), page.add(1), page);
    const deleteAt = (page: typeof i) => Z3.If(page.gt(k), page.sub(1), page);
    const claim = Z3.And(
      deleteAt(insert(i)).eq(i),
      insert(i).neq(k), // nothing lands on the new blank page
      Z3.Implies(i.lt(j), insert(i).lt(insert(j))),
      Z3.Implies(Z3.And(i.lt(j), i.neq(k), j.neq(k)), deleteAt(i).lt(deleteAt(j))),
    );
    expect((await check(Z3, [i.ge(0), j.ge(0), k.ge(0)], claim)).result).toBe("unsat");
  });
});

describe("COUNTEREXAMPLES found by Z3 and confirmed on the shipped code", () => {
  it("INV-02 clampRect overflows a page narrower than 1pt (kept: no real page is that small)", async () => {
    const Z3 = await z3();
    const { real, val, min, max } = helpers(Z3);
    const [x, w, W] = ["x", "w", "W"].map(real);
    const width = max(val(1), min(w, W));
    const left = max(val(0), min(x, W.sub(width)));
    const { result, model } = await check(Z3, [W.gt(0)], left.add(width).le(W));
    expect(result).toBe("sat");
    const page = realValue(model!, W);
    const clamped = clampRect({ x: realValue(model!, x), y: 0, width: realValue(model!, w), height: 1 }, page, 10);
    expect(clamped.x + clamped.width).toBeGreaterThan(page);
  });

  it("INV-02 in float64: clampRect can overshoot the page by one ulp (kept: 5e-13pt)", () => {
    // Z3's float64 search (about 90 s, so not rerun here) returned this model
    // for `left + width <= page` under round-to-nearest-even.
    const page = 4095.9999999999995;
    const clamped = clampRect({ x: 3.6632200508180514e302, y: 0, width: 3.9999999999997726, height: 1 }, page, 10);
    expect(clamped.x + clamped.width).toBeGreaterThan(page);
    expect(clamped.x + clamped.width - page).toBeLessThan(1e-12);
  });

  it("EQ-4 in float64: the binary-search row grouping and the original scan disagree at rounding boundaries (fixed)", async () => {
    const Z3 = await z3();
    const sort = Z3.Float.sort64();
    const rm = Z3.FloatRM.RNE();
    const [head, y] = ["head", "y"].map((name) => Z3.Float.const(name, sort));
    const finite = (value: typeof head) => Z3.And(Z3.Not(value.isNaN()), Z3.Not(value.isInf()));
    // One witness is enough: a 5pt item, whose tolerance is Math.max(4, 5 * 0.6) = 4.
    const itemHeight = 5;
    const tolerance = Z3.Float.val(Math.max(4, itemHeight * 0.6), sort);
    const assumptions = [
      finite(head), finite(y),
      head.ge(y), // rows are scanned top-down, so every row head is at or above the item
    ];
    // Original: |head - y| <= tolerance. Binary search on main: head <= y + tolerance.
    const original = head.sub(rm, y).le(tolerance);
    const binarySearch = head.le(y.add(rm, tolerance));
    const { result, model } = await check(Z3, assumptions, original.eq(binarySearch));
    expect(result).toBe("sat");
    const value = (expr: typeof head) => (model!.eval(expr) as unknown as { value: () => number }).value();
    const [h, itemY] = [value(head), value(y)];
    const tol = Math.max(4, itemHeight * 0.6);
    expect(h - itemY <= tol).not.toBe(h <= itemY + tol);
    // Replay on rows: the head row, then the item Z3 chose.
    const items: TextItem[] = [
      { str: "head", pageIndex: 0, rect: { x: 0, y: h, width: 10, height: 1 } },
      { str: "item", pageIndex: 0, rect: { x: 20, y: itemY, width: 10, height: itemHeight } },
    ];
    const text = (rows: TextItem[][]) => rows.map((row) => row.map((entry) => entry.str).join(" ")).join("\n");
    expect(new ExportPipeline().toText(items, [])).toBe(text(referenceGroupRows(items)));
  });
});

// The transcriptions above must describe the shipped functions: compare each
// one with its TypeScript counterpart on random inputs.
describe("transcriptions match the shipped functions", () => {
  const finite = (min: number, max: number) => fc.double({ min, max, noNaN: true, noDefaultInfinity: true });
  it("coordinates, clamps, cover significance, text metrics", () => {
    fc.assert(
      fc.property(finite(-500, 900), finite(-500, 900), finite(0.5, 300), finite(0.5, 300), finite(1, 2000), finite(0.1, 8), (x, y, w, h, H, s) => {
        const point = viewportPointToPdf(pdfPointToViewport({ x, y }, H, s), H, s);
        expect(point.x).toBeCloseTo(x, 6);
        const rect = viewportRectToPdf(pdfRectToViewport({ x, y, width: w, height: h }, H, s), H, s);
        expect(rect.width).toBeCloseTo(w, 6);
        const clamped = clampRect({ x, y, width: w, height: h }, H, H);
        const width = Math.max(1, Math.min(w, H));
        expect(clamped).toEqual({ x: Math.max(0, Math.min(x, H - width)), y: clamped.y, width, height: clamped.height });
        const placed = clampToolbarLeft(x, w, H, { left: 0, top: 0, width: 1, height: 1 });
        expect(placed).toBe(H - w - 8 <= 8 ? 8 : Math.min(Math.max(8, x), H - w - 8));
        const fs = Math.min(w, 96);
        const cover = padReplacementCoverRect({ x, y, width: w, height: h }, fs);
        const pad = Math.max(1, fs * 0.18) * 1.2;
        expect(cover.y).toBeCloseTo(y - pad, 9);
        expect(cover.height).toBeCloseTo(Math.max(fs * 0.5, h - fs * 0.16 + pad), 9);
        expect(textBaselineDrawY({ x, y, width: w, height: h }, fs) - y).toBeCloseTo(fs * 0.22, 9);
        const box = h * s;
        expect(textBaselineTopPaddingPx(box, fs, s)).toBeCloseTo(Math.max(0, box - fs * 0.22 * s - fs * 0.88 * s), 9);
        const item = { x, y, width: w, height: h };
        const coverRect = { x: x + w / 3, y, width: w, height: h };
        const ox = Math.max(0, Math.min(item.x + item.width, coverRect.x + coverRect.width) - Math.max(item.x, coverRect.x));
        const oy = Math.max(0, Math.min(item.y + item.height, coverRect.y + coverRect.height) - Math.max(item.y, coverRect.y));
        expect(isTextRectSignificantlyCovered(item, coverRect)).toBe((ox * oy) / (w * h) >= 0.5);
      }),
    );
  });
});
