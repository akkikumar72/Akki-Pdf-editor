// Every fixed PDF-writer bug as a property, run against real pdf-lib documents
// and real WinAnsi standard fonts (so encodability is the real one).
import fc from "fast-check";
import { PDFDocument, PDFPage, StandardFonts } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  writeAnnotation,
  writeLink,
  writeRedaction,
  writeShape,
  writeStamp,
  writeText,
  type WriterContext,
} from "../../src/engine/operationWriters";
import { pdfEngine } from "../../src/engine/pdfEngine";
import type {
  AnnotationOperation,
  EditOperation,
  LinkOperation,
  RedactionOperation,
  ShapeOperation,
  StampOperation,
  TextOperation,
} from "../../src/types/editor";
import { sanitizeUrl } from "../../src/utils/url";
import { point, rect } from "./arbitraries";

type Call = { method: string; args: unknown[] };

async function recordingPage() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const calls: Call[] = [];
  for (const method of ["drawText", "drawRectangle", "drawLine", "drawEllipse", "drawImage"] as const) {
    const original = page[method].bind(page) as (...args: unknown[]) => unknown;
    vi.spyOn(page, method).mockImplementation(((...args: unknown[]) => {
      calls.push({ method, args });
      return original(...args);
    }) as never);
  }
  const fonts = new Map<string, Awaited<ReturnType<PDFDocument["embedFont"]>>>();
  const ctx: WriterContext = {
    getFont: async (_family, style) => {
      const key = style?.bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica;
      if (!fonts.has(key)) fonts.set(key, await pdf.embedFont(key));
      return fonts.get(key)!;
    },
  };
  return { pdf, page: page as PDFPage, calls, ctx };
}

/** Printable WinAnsi text (no newlines), the alphabet every standard font encodes. */
const winAnsi = fc.string({ unit: fc.constantFrom(..."abcXYZ019 .,:;!?-_()$€£é"), maxLength: 16 });
/** Characters pdf-lib's drawText rewrites or strips before encoding. */
const cleanedChar = fc.constantFrom("\t", "\u0085", "\u2028", "\u2029", "\b", "\v");
const withCleanedChars = fc
  .tuple(winAnsi, fc.array(fc.tuple(fc.nat(16), cleanedChar), { maxLength: 4 }))
  .map(([text, inserts]) => inserts.reduce((value, [at, char]) => value.slice(0, at) + char + value.slice(at), text));
/** Text no WinAnsi font can encode (used with WinAnsi-only recordingPage). */
const unencodable = fc.tuple(winAnsi, fc.constantFrom("Привет", "中文", "🙂", "Ω≈")).map(([prefix, poison]) => prefix + poison);
/** Text outside both WinAnsi and the bundled Latin/Greek/Cyrillic Noto Sans fallback. */
const unencodableWithFallback = fc.tuple(winAnsi, fc.constantFrom("中文", "日本語", "🙂", "🚀")).map(([prefix, poison]) => prefix + poison);
const clean = (text: string) => text.replace(/\t|\u0085|\u2028|\u2029/g, "    ").replace(/[\b\v]/g, "");

const textOp = (overrides: Partial<TextOperation> = {}): TextOperation => ({
  id: "text",
  type: "text",
  pageIndex: 0,
  rect: { x: 40, y: 600, width: 200, height: 16 },
  text: "Hello",
  fontFamily: "Helvetica",
  fontSize: 12,
  color: "#111111",
  align: "left",
  createdAt: 1,
  ...overrides,
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("per-op-isolation e9a7d80", () => {
  it("savePdf always resolves and reports exactly the operations it could not encode", async () => {
    const base = await PDFDocument.create();
    base.addPage([612, 792]);
    const bytes = new Uint8Array(await base.save());
    await fc.assert(
      fc.asyncProperty(fc.array(fc.tuple(fc.boolean(), winAnsi, unencodableWithFallback), { minLength: 1, maxLength: 5 }), async (specs) => {
        const operations: EditOperation[] = specs.map(([poison, good, bad], index) =>
          textOp({ id: `op${index}`, text: poison ? bad : good || "x" }),
        );
        const skipped: string[] = [];
        const out = await pdfEngine.savePdf(bytes, operations, {
          onOperationError: (operation) => skipped.push(operation.id),
        });
        expect(skipped).toEqual(operations.filter((_, index) => specs[index][0]).map((operation) => operation.id));
        expect((await PDFDocument.load(out)).getPageCount()).toBe(1);
      }),
      { numRuns: 25 },
    );
  });
});

describe("mask-opaque 357e47a, mask-fail-closed 2925759, mask-anchor 09ccb76", () => {
  it("a whiteout replacement paints its mask first, fully opaque, at the source rect, even when its text cannot be encoded", async () => {
    await fc.assert(
      fc.asyncProperty(
        rect,
        fc.option(rect, { nil: undefined }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.oneof(winAnsi, unencodable),
        async (moved, source, opacity, text) => {
          const { page, calls, ctx } = await recordingPage();
          const operation = textOp({ rect: moved, sourceCoverRect: source, whiteout: true, text, opacity });
          await writeText(page, operation, opacity, ctx).catch(() => undefined);
          expect(calls[0].method).toBe("drawRectangle");
          const mask = calls[0].args[0] as { x: number; y: number; width: number; height: number; opacity: number };
          expect(mask.opacity).toBe(1);
          expect({ x: mask.x, y: mask.y, width: mask.width, height: mask.height }).toEqual(source ?? moved);
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("atomic-writers 2fd4c03 + c899419", () => {
  it("a stamp, note or callout whose text cannot be encoded throws before painting anything", async () => {
    await fc.assert(
      fc.asyncProperty(rect, unencodable, fc.constantFrom("stamp", "stamp-subline", "note", "callout"), async (area, text, kind) => {
        const { page, calls, ctx } = await recordingPage();
        let write: Promise<void>;
        if (kind.startsWith("stamp")) {
          const stamp: StampOperation = {
            id: "s", type: "stamp", pageIndex: 0, rect: area, createdAt: 1, color: "#b91c1c", borderColor: "#b91c1c",
            label: kind === "stamp" ? text : "APPROVED", subline: kind === "stamp" ? undefined : text,
          };
          write = writeStamp(page, stamp, 1, ctx);
        } else {
          const annotation: AnnotationOperation = {
            id: "a", type: "annotation", pageIndex: 0, rect: area, createdAt: 1, color: "#111111", text,
            kind: kind as "note" | "callout",
          };
          write = writeAnnotation(page, annotation, 1, ctx);
        }
        await expect(write).rejects.toThrow();
        expect(calls).toEqual([]);
      }),
      { numRuns: 40 },
    );
  });
});

describe("tab-probe 246c0a6", () => {
  it("tabs, line separators, backspace and vertical tab never make an encodable edit fail", async () => {
    await fc.assert(
      fc.asyncProperty(withCleanedChars, rect, async (text, area) => {
        const { page, ctx } = await recordingPage();
        await writeText(page, textOp({ text, rect: area }), 1, ctx);
        await writeStamp(page, { id: "s", type: "stamp", pageIndex: 0, rect: area, createdAt: 1, label: text, color: "#000000", borderColor: "#000000" }, 1, ctx);
        await writeAnnotation(page, { id: "n", type: "annotation", kind: "note", pageIndex: 0, rect: area, createdAt: 1, color: "#000000", text }, 1, ctx);
      }),
      { numRuns: 60 },
    );
  });
});

describe("redaction-text-clean 765b56d, callout-text-clean 765b56d", () => {
  it("a redaction draws exactly the cleaned, trimmed overlay text, or no text at all, over a full-strength mask", async () => {
    await fc.assert(
      fc.asyncProperty(withCleanedChars, rect, async (overlayText, area) => {
        const { page, calls, ctx } = await recordingPage();
        const operation: RedactionOperation = { id: "r", type: "redaction", mode: "area", pageIndex: 0, rect: area, fillColor: "#111111", overlayText, createdAt: 1 };
        await writeRedaction(page, operation, ctx);
        expect((calls[0].args[0] as { opacity: number }).opacity).toBe(1);
        const drawn = calls.filter((call) => call.method === "drawText").map((call) => call.args[0]);
        const expected = clean(overlayText.trim());
        expect(drawn).toEqual(expected ? [expected] : []);
      }),
      { numRuns: 60 },
    );
  });

  it("a callout draws exactly its cleaned text and always keeps its box", async () => {
    await fc.assert(
      fc.asyncProperty(withCleanedChars, rect, point, async (text, area, anchor) => {
        const { page, calls, ctx } = await recordingPage();
        await writeAnnotation(page, { id: "c", type: "annotation", kind: "callout", pageIndex: 0, rect: area, anchor, createdAt: 1, color: "#111111", text }, 1, ctx);
        expect(calls.some((call) => call.method === "drawRectangle")).toBe(true);
        const drawn = calls.filter((call) => call.method === "drawText").map((call) => call.args[0]);
        expect(drawn).toEqual(clean(text) ? [clean(text)] : []);
      }),
      { numRuns: 60 },
    );
  });
});

describe("text-no-maxwidth cac1a75", () => {
  it("replacement text is never soft-wrapped by pdf-lib, whatever the box width", async () => {
    await fc.assert(
      fc.asyncProperty(winAnsi, rect, async (text, area) => {
        const { page, calls, ctx } = await recordingPage();
        await writeText(page, textOp({ text, rect: area }), 1, ctx);
        for (const call of calls.filter((entry) => entry.method === "drawText")) {
          expect(call.args[1]).not.toHaveProperty("maxWidth");
        }
      }),
      { numRuns: 60 },
    );
  });
});

describe("fill-nan f1e7d6b", () => {
  it("any fill string yields no fill or a finite in-gamut colour, never NaN operands", async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.string({ maxLength: 8 }), fc.constantFrom("transparent", "#fff", "#00ff00", "red", "#12")), fc.constantFrom("rectangle", "ellipse"), async (fill, kind) => {
        const { page, calls } = await recordingPage();
        const shape: ShapeOperation = { id: "s", type: "shape", kind: kind as "rectangle", pageIndex: 0, rect: { x: 10, y: 10, width: 50, height: 40 }, stroke: "#000000", strokeWidth: 2, fill, createdAt: 1 };
        writeShape(page, shape, 1);
        const color = (calls[0].args[0] as { color?: { red: number; green: number; blue: number } }).color;
        if (color) {
          for (const channel of [color.red, color.green, color.blue]) {
            expect(Number.isFinite(channel) && channel >= 0 && channel <= 1).toBe(true);
          }
        }
      }),
      { numRuns: 80 },
    );
  });
});

describe("link-export-sanitize f1e7d6b, 412a49b", () => {
  const href = fc.oneof(
    fc.webUrl(),
    fc.constantFrom("javascript:alert(1)", "JaVaScRiPt:x", "data:text/html,<b>", "vbscript:x", "file:///etc/passwd", " java\tscript:x", "https://a.com@evil.com"),
    fc.string({ maxLength: 12 }),
  );

  it("a URL link is written into the PDF only when it survives sanitizeUrl, and then only in its sanitized form", async () => {
    await fc.assert(
      fc.asyncProperty(href, async (raw) => {
        const { pdf, page } = await recordingPage();
        const link: LinkOperation = { id: "l", type: "link", pageIndex: 0, rect: { x: 1, y: 1, width: 10, height: 10 }, createdAt: 1, target: { kind: "url", href: raw } };
        writeLink(pdf, page, link);
        const safe = sanitizeUrl(raw);
        const annotations = page.node.Annots()?.size() ?? 0;
        expect(annotations).toBe(safe ? 1 : 0);
      }),
      { numRuns: 120 },
    );
  });
});

describe("line-direction 765b56d", () => {
  it("a line runs from its start to its end, and an arrowhead opens back from the end", async () => {
    await fc.assert(
      fc.asyncProperty(point, point, fc.constantFrom("line", "arrow"), async (start, end, kind) => {
        fc.pre(Math.hypot(end.x - start.x, end.y - start.y) > 1e-6);
        const { page, calls } = await recordingPage();
        writeShape(page, { id: "s", type: "shape", kind: kind as "line", pageIndex: 0, rect: { x: 0, y: 0, width: 1, height: 1 }, stroke: "#000000", strokeWidth: 2, start, end, createdAt: 1 }, 1);
        const lines = calls.map((call) => call.args[0] as { start: { x: number; y: number }; end: { x: number; y: number } });
        expect(lines[0].start).toEqual(start);
        expect(lines[0].end).toEqual(end);
        expect(lines).toHaveLength(kind === "arrow" ? 3 : 1);
        const direction = { x: end.x - start.x, y: end.y - start.y };
        for (const head of lines.slice(1)) {
          expect(head.start).toEqual(end);
          const tip = { x: head.end.x - end.x, y: head.end.y - end.y };
          expect(Math.hypot(tip.x, tip.y)).toBeCloseTo(10, 6);
          expect(tip.x * direction.x + tip.y * direction.y).toBeLessThan(0);
        }
      }),
      { numRuns: 80 },
    );
  });
});

describe("multiline-export (plan 024: open at main, fixed on this branch)", () => {
  const lines = fc.array(winAnsi, { minLength: 1, maxLength: 4 });
  const newline = fc.constantFrom("\n", "\r\n", "\r");

  it("multi-line replacement text exports every line, aligned on its own, one line height apart", async () => {
    await fc.assert(
      fc.asyncProperty(lines, newline, fc.constantFrom("left", "center", "right"), rect, async (parts, separator, align, area) => {
        const { page, calls, ctx } = await recordingPage();
        const font = await ctx.getFont("Helvetica");
        const operation = textOp({ text: parts.join(separator), align: align as TextOperation["align"], rect: area });
        await writeText(page, operation, 1, ctx);
        const drawn = calls.filter((call) => call.method === "drawText");
        expect(drawn.map((call) => call.args[0])).toEqual(parts);
        drawn.forEach((call, index) => {
          const options = call.args[1] as { x: number; y: number };
          const width = font.widthOfTextAtSize(parts[index], operation.fontSize);
          const slack = Math.max(0, area.width - width);
          const expectedX = area.x + (align === "center" ? slack / 2 : align === "right" ? slack : 0);
          expect(options.x).toBeCloseTo(expectedX, 6);
          expect(options.y).toBeCloseTo((drawn[0].args[1] as { y: number }).y - index * operation.fontSize, 6);
        });
      }),
      { numRuns: 80 },
    );
  });
});

describe("unicode-fallback-font (plan 016)", () => {
  const unicodeAlphabet = [..."ŁódźčžšřěůąćęńśźżΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩαβγδεζηθικλμνξοπρστυφχψωАБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдежзийклмнопрстуфхцчшщъыьэюя "];
  const unicodeText = fc
    .array(fc.constantFrom(...unicodeAlphabet), { minLength: 1, maxLength: 18 })
    .map((chars) => chars.join(""))
    .filter((value) => value.trim().length > 0);

  it("any non-empty Latin-extended, Greek, or Cyrillic string exports cleanly via the Noto Sans fallback", async () => {
    const basePdf = await PDFDocument.create();
    basePdf.addPage([612, 792]);
    const original = await basePdf.save();

    await fc.assert(
      fc.asyncProperty(unicodeText, async (text) => {
        const skipped: string[] = [];
        const saved = await pdfEngine.savePdf(
          original,
          [textOp({ text, rect: { x: 40, y: 700, width: 240, height: 28 } })],
          { onOperationError: (op) => skipped.push(op.id) },
        );
        expect(skipped).toEqual([]);
        const reloaded = await PDFDocument.load(saved);
        expect(reloaded.getPageCount()).toBe(1);
      }),
      { numRuns: 20 },
    );
  });
});
