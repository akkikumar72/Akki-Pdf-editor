import fc from "fast-check";
import type {
  EditOperation,
  InkOperation,
  LinkOperation,
  PdfPoint,
  PdfRect,
  ShapeOperation,
  TextItem,
  TextOperation,
  WhiteoutOperation,
  RedactionOperation,
  AnnotationOperation,
} from "../../src/types/editor";

/** `fc.record` whose objects have Object.prototype, like every editor value (pdf-lib rejects null-prototype args). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- forwards fast-check's own overloads
export const record: typeof fc.record = ((model: any, options?: any) => fc.record(model, { ...options, noNullPrototype: true })) as typeof fc.record;

/** Finite PDF-space coordinate on or near a Letter page. */
export const coordinate = fc.double({ min: -50, max: 900, noNaN: true, noDefaultInfinity: true });
export const positive = fc.double({ min: 0.5, max: 400, noNaN: true, noDefaultInfinity: true });
export const scaleArb = fc.double({ min: 0.1, max: 8, noNaN: true, noDefaultInfinity: true });

/** Any double, including NaN, ±Infinity and -0: for "never throws / same as reference" checks. */
export const anyDouble = fc.double();

export const point: fc.Arbitrary<PdfPoint> = record({ x: coordinate, y: coordinate });

export const rect: fc.Arbitrary<PdfRect> = record({ x: coordinate, y: coordinate, width: positive, height: positive });

/**
 * Text items drawn from a few shared baselines and x origins so lines, restarts
 * and overlaps are common instead of vanishingly rare.
 */
export function textItems(options: { pages?: number; maxLength?: number; weird?: boolean } = {}) {
  const { pages = 3, maxLength = 40, weird = false } = options;
  const baseline = fc.oneof(
    fc.constantFrom(700, 701.5, 702.1, 686, 671.9, 672),
    fc.double({ min: 0, max: 800, noNaN: true, noDefaultInfinity: true }),
  );
  const x = fc.oneof(
    fc.constantFrom(10, 10.5, 30, 54, 54.4, 120),
    fc.double({ min: 0, max: 600, noNaN: true, noDefaultInfinity: true }),
  );
  const size = fc.oneof(fc.constantFrom(8, 10, 11, 12, 14, 24), fc.double({ min: 1, max: 72, noNaN: true }));
  const finiteItem: fc.Arbitrary<TextItem> = record(
    {
      str: fc.string({ minLength: 1, maxLength: 8 }),
      pageIndex: fc.integer({ min: 0, max: pages - 1 }),
      rect: record({ x, y: baseline, width: fc.double({ min: 0, max: 120, noNaN: true }), height: size }),
      fontSize: size,
    },
    { requiredKeys: ["str", "pageIndex", "rect"] },
  );
  const weirdItem: fc.Arbitrary<TextItem> = record({
    str: fc.string({ minLength: 1, maxLength: 4 }),
    pageIndex: fc.oneof(fc.integer({ min: 0, max: pages - 1 }), fc.constant(Number.NaN)),
    rect: record({ x: anyDouble, y: anyDouble, width: anyDouble, height: anyDouble }),
    fontSize: anyDouble,
  });
  const item = weird ? fc.oneof({ weight: 4, arbitrary: finiteItem }, { weight: 1, arbitrary: weirdItem }) : finiteItem;
  return fc.array(item, { maxLength });
}

const baseFields = {
  id: fc.uuid().map((value) => `op_${value}`),
  pageIndex: fc.integer({ min: 0, max: 3 }),
  rect,
  createdAt: fc.nat(),
};

export const whiteoutOperation: fc.Arbitrary<WhiteoutOperation> = record({
  ...baseFields,
  type: fc.constant("whiteout" as const),
  color: fc.constant("#ffffff"),
});

export const redactionOperation: fc.Arbitrary<RedactionOperation> = record({
  ...baseFields,
  type: fc.constant("redaction" as const),
  mode: fc.constantFrom("text" as const, "area" as const),
  fillColor: fc.constant("#000000"),
});

export const textOperation: fc.Arbitrary<TextOperation> = record(
  {
    ...baseFields,
    type: fc.constant("text" as const),
    text: fc.string({ maxLength: 12 }),
    fontFamily: fc.constantFrom("Helvetica", "Times-Roman", "Courier"),
    fontSize: fc.double({ min: 4, max: 48, noNaN: true }),
    color: fc.constant("#111111"),
    align: fc.constantFrom("left" as const, "center" as const, "right" as const),
    whiteout: fc.boolean(),
    sourceCoverRect: rect,
  },
  { requiredKeys: ["id", "pageIndex", "rect", "createdAt", "type", "text", "fontFamily", "fontSize", "color", "align"] },
);

export const inkOperation: fc.Arbitrary<InkOperation> = record({
  ...baseFields,
  type: fc.constant("ink" as const),
  points: fc.array(point, { minLength: 1, maxLength: 12 }),
  stroke: fc.constant("#000000"),
  strokeWidth: fc.double({ min: 0.5, max: 12, noNaN: true }),
});

export const lineShapeOperation: fc.Arbitrary<ShapeOperation> = record({
  ...baseFields,
  type: fc.constant("shape" as const),
  kind: fc.constantFrom("line" as const, "arrow" as const),
  stroke: fc.constant("#000000"),
  strokeWidth: fc.double({ min: 0.5, max: 12, noNaN: true }),
  start: point,
  end: point,
});

export const calloutOperation: fc.Arbitrary<AnnotationOperation> = record({
  ...baseFields,
  type: fc.constant("annotation" as const),
  kind: fc.constant("callout" as const),
  color: fc.constant("#000000"),
  anchor: point,
  elbow: point,
});

export const pageLinkOperation: fc.Arbitrary<LinkOperation> = record({
  ...baseFields,
  type: fc.constant("link" as const),
  target: record({ kind: fc.constant("page" as const), pageIndex: fc.integer({ min: 0, max: 3 }) }),
});

export const operation: fc.Arbitrary<EditOperation> = fc.oneof(
  whiteoutOperation,
  redactionOperation,
  textOperation,
  inkOperation,
  lineShapeOperation,
  calloutOperation,
  pageLinkOperation,
);

/** Operations with unique ids. */
export const operations = (maxLength = 12) =>
  fc.uniqueArray(operation, { maxLength, selector: (value) => value.id });
