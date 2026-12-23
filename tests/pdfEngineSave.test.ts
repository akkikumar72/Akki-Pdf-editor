import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFString, decodePDFRawStream, degrees } from "pdf-lib";
import { pdfEngine, PdfEngine } from "../src/engine/pdfEngine";
import type { EditOperation, LinkOperation } from "../src/types/editor";

async function blankPdfBytes(pages = 1): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) pdf.addPage([612, 792]);
  return new Uint8Array(await pdf.save());
}

/**
 * Decodes a reloaded page's raw content stream operators to text so tests can
 * assert on *what* was drawn (e.g. the `cm` translate before a rectangle path)
 * instead of only that `savePdf` produced loadable bytes.
 */
function decodePageContentText(pdf: PDFDocument, page: ReturnType<PDFDocument["getPage"]>): string {
  const contents = page.node.Contents();
  const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
  return refs
    .map((ref) => new TextDecoder().decode(decodePDFRawStream(pdf.context.lookup(ref) as PDFRawStream).decode()))
    .join("\n");
}

const PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
// Hand-built minimal baseline JPEG (1x1) accepted by pdf-lib's embedJpg.
const JPEG_DATA_URL = "data:image/jpeg;base64,/9j/wAALCAABAAEBAREA/9k=";

const baseRect = { x: 40, y: 400, width: 200, height: 30 };

describe("PdfEngine.savePdf", () => {
  it("writes a text overlay and returns a loadable single-page PDF", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      {
        id: "text_1",
        type: "text",
        pageIndex: 0,
        rect: { x: 72, y: 700, width: 200, height: 24 },
        text: "Hello world",
        fontFamily: "Helvetica",
        fontSize: 14,
        color: "#101010",
        align: "left",
        createdAt: 1,
      },
    ];
    const out = await pdfEngine.savePdf(original, operations);
    const reloaded = await PDFDocument.load(out);
    expect(reloaded.getPageCount()).toBe(1);
  });

  it("does not throw when a shape has a transparent fill", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      {
        id: "shape_1",
        type: "shape",
        kind: "rectangle",
        pageIndex: 0,
        rect: { x: 50, y: 50, width: 140, height: 70 },
        stroke: "#111827",
        fill: "transparent",
        strokeWidth: 1.5,
        opacity: 1,
        createdAt: 1,
      },
    ];
    await expect(pdfEngine.savePdf(original, operations)).resolves.toBeInstanceOf(Uint8Array);
  });

  it("keeps safe link annotations and drops dangerous-scheme links", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      {
        id: "link_safe",
        type: "link",
        pageIndex: 0,
        rect: { x: 40, y: 600, width: 160, height: 28 },
        target: { kind: "url", href: "https://example.com" },
        opacity: 1,
        createdAt: 1,
      },
      {
        id: "link_danger",
        type: "link",
        pageIndex: 0,
        rect: { x: 40, y: 560, width: 160, height: 28 },
        target: { kind: "url", href: "javascript:alert(1)" },
        opacity: 1,
        createdAt: 2,
      },
    ];
    const out = await pdfEngine.savePdf(original, operations);
    const reloaded = await PDFDocument.load(out);
    const annots = reloaded.getPage(0).node.Annots();
    expect(annots?.size() ?? 0).toBe(1);
  });

  it("skips operations whose pageIndex is out of range", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      {
        id: "orphan",
        type: "whiteout",
        pageIndex: 5,
        rect: { x: 0, y: 0, width: 10, height: 10 },
        color: "#ffffff",
        createdAt: 1,
      },
    ];
    await expect(pdfEngine.savePdf(original, operations)).resolves.toBeInstanceOf(Uint8Array);
  });
});

describe("PdfEngine.savePdf – per-operation error isolation", () => {
  // savePdf intentionally logs every skipped operation's real error for
  // diagnosability; these tests trigger that path on purpose, so keep the
  // suite's console output clean rather than printing expected errors.
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** CJK text outside both WinAnsi standard fonts and the bundled Latin/Greek/Cyrillic Noto Sans fallback. */
  function unencodableTextOp(overrides: Partial<Extract<EditOperation, { type: "text" }>> = {}): EditOperation {
    return {
      id: "bad_text",
      type: "text",
      pageIndex: 0,
      rect: { x: 40, y: 700, width: 200, height: 24 },
      text: "日本語テスト",
      fontFamily: "Helvetica",
      fontSize: 14,
      color: "#000000",
      align: "left",
      createdAt: 1,
      ...overrides,
    };
  }

  it("embeds the bundled Noto Sans fallback lazily for Cyrillic, Greek, and Latin-extended text across writers", async () => {
    const original = await blankPdfBytes();
    const skipped: string[] = [];
    const operations: EditOperation[] = [
      {
        id: "cyrillic_text",
        type: "text",
        pageIndex: 0,
        rect: { x: 40, y: 720, width: 220, height: 24 },
        text: "Hello\nПривет мир · Αθήνα · Łódź",
        fontFamily: "Helvetica",
        fontSize: 14,
        color: "#000000",
        align: "left",
        createdAt: 1,
      },
      {
        id: "cyrillic_stamp",
        type: "stamp",
        pageIndex: 0,
        rect: { x: 30, y: 650, width: 160, height: 52 },
        label: "Привет",
        subline: "Автор",
        color: "#166534",
        borderColor: "#166534",
        createdAt: 2,
      },
      {
        id: "cyrillic_note",
        type: "annotation",
        kind: "note",
        pageIndex: 0,
        rect: { x: 220, y: 650, width: 160, height: 40 },
        color: "#b45309",
        text: "заметка",
        createdAt: 3,
      },
      {
        id: "greek_callout",
        type: "annotation",
        kind: "callout",
        pageIndex: 0,
        rect: { x: 220, y: 580, width: 160, height: 40 },
        color: "#1d4ed8",
        text: "Αθήνα",
        createdAt: 4,
      },
      {
        id: "latin_ext_redaction",
        type: "redaction",
        mode: "area",
        pageIndex: 0,
        rect: { x: 40, y: 580, width: 140, height: 28 },
        fillColor: "#111111",
        overlayText: "POUFNE ŁÓDŹ",
        createdAt: 5,
      },
    ];
    const out = await pdfEngine.savePdf(original, operations, {
      onOperationError: (operation) => skipped.push(operation.id),
    });
    expect(skipped).toEqual([]);
    const reloaded = await PDFDocument.load(out);
    expect(reloaded.getPageCount()).toBe(1);
    // Subsetted Noto Sans font descriptor appears in the exported PDF bytes.
    const rawPdf = Buffer.from(out).toString("latin1");
    expect(rawPdf).toContain("NotoSans-Regular");
  });

  it("does not embed the Noto Sans fallback when all operations are WinAnsi-encodable", async () => {
    const original = await blankPdfBytes();
    const out = await pdfEngine.savePdf(original, [
      {
        id: "ascii_text",
        type: "text",
        pageIndex: 0,
        rect: { x: 40, y: 700, width: 200, height: 24 },
        text: "Standard WinAnsi €100",
        fontFamily: "Helvetica",
        fontSize: 14,
        color: "#000000",
        align: "left",
        createdAt: 1,
      },
    ]);
    const rawPdf = Buffer.from(out).toString("latin1");
    expect(rawPdf).not.toContain("NotoSans-Regular");
  });

  it("skips an unencodable text op, reports it, and still writes the remaining operations", async () => {
    const original = await blankPdfBytes();
    const skipped: string[] = [];
    const operations: EditOperation[] = [
      unencodableTextOp(),
      {
        id: "good_text",
        type: "text",
        pageIndex: 0,
        rect: { x: 40, y: 650, width: 200, height: 24 },
        text: "Survivor",
        fontFamily: "Helvetica",
        fontSize: 14,
        color: "#000000",
        align: "left",
        createdAt: 2,
      },
    ];
    const out = await pdfEngine.savePdf(original, operations, {
      onOperationError: (operation) => skipped.push(operation.id),
    });
    const reloaded = await PDFDocument.load(out);
    const content = decodePageContentText(reloaded, reloaded.getPage(0));
    expect(skipped).toEqual(["bad_text"]);
    expect(content).toContain(Buffer.from("Survivor", "latin1").toString("hex").toUpperCase());
  });

  it("still draws the whiteout mask for a text op whose text fails to encode (fail-closed redaction)", async () => {
    // A skipped replacement must never disclose the original glyphs it was
    // meant to cover — an orphaned blank box is the acceptable failure mode
    // for a redaction feature, not a leak of the underlying content.
    const original = await blankPdfBytes();
    const skipped: string[] = [];
    const out = await pdfEngine.savePdf(original, [
      unencodableTextOp({
        whiteout: true,
        whiteoutColor: "#fefefe",
        sourceCoverRect: { x: 10, y: 690, width: 220, height: 40 },
      }),
    ], { onOperationError: (operation) => skipped.push(operation.id) });
    const reloaded = await PDFDocument.load(out);
    const content = decodePageContentText(reloaded, reloaded.getPage(0));
    expect(skipped).toEqual(["bad_text"]);
    // The mask's cm translate must still appear even though the replacement
    // text itself could not be encoded and was skipped.
    expect(content).toContain("1 0 0 1 10 690 cm");
  });

  it("does not skip a text op whose text merely contains a tab", async () => {
    // Same drawText-cleans-tabs regression as stamps and notes,
    // applied to the writeText probe used for both encodability and the
    // center/right alignment width.
    const original = await blankPdfBytes();
    const skipped: string[] = [];
    await pdfEngine.savePdf(original, [
      {
        id: "tabbed_text",
        type: "text",
        pageIndex: 0,
        rect: { x: 40, y: 700, width: 200, height: 24 },
        text: "Col1\tCol2",
        fontFamily: "Helvetica",
        fontSize: 14,
        color: "#000000",
        align: "center",
        createdAt: 1,
      },
    ], { onOperationError: (operation) => skipped.push(operation.id) });
    expect(skipped).toEqual([]);
  });

  it("continues past a failing operation when no options or callback are provided", async () => {
    const original = await blankPdfBytes();
    await expect(pdfEngine.savePdf(original, [unencodableTextOp()])).resolves.toBeInstanceOf(Uint8Array);
    await expect(pdfEngine.savePdf(original, [unencodableTextOp()], {})).resolves.toBeInstanceOf(Uint8Array);
  });

  it("skips unencodable painted text atomically", async () => {
    const original = await blankPdfBytes();
    const skipped: string[] = [];
    const operations: EditOperation[] = [
      {
        id: "bad_stamp",
        type: "stamp",
        pageIndex: 0,
        rect: { x: 30, y: 700, width: 140, height: 46 },
        label: "承認",
        color: "#166534",
        borderColor: "#166534",
        createdAt: 1,
      },
      {
        id: "bad_stamp_subline",
        type: "stamp",
        pageIndex: 0,
        rect: { x: 30, y: 640, width: 140, height: 58 },
        label: "OK",
        subline: "担当者",
        color: "#166534",
        borderColor: "#166534",
        createdAt: 2,
      },
      {
        id: "bad_note",
        type: "annotation",
        kind: "note",
        pageIndex: 0,
        rect: { x: 220, y: 700, width: 160, height: 40 },
        color: "#b45309",
        text: "メモ 🚀",
        createdAt: 3,
      },
    ];
    const out = await pdfEngine.savePdf(original, operations, {
      onOperationError: (operation) => skipped.push(operation.id),
    });
    const reloaded = await PDFDocument.load(out);
    const content = decodePageContentText(reloaded, reloaded.getPage(0));
    expect(skipped).toEqual(["bad_stamp", "bad_stamp_subline", "bad_note"]);
    // Failed painted operations leave no background boxes in the page content stream.
    expect(content).not.toContain("1 0 0 1 30 700 cm");
    expect(content).not.toContain("1 0 0 1 30 640 cm");
    expect(content).not.toContain("1 0 0 1 220 700 cm");
  });

  it("does not skip stamps or notes whose text merely contains a tab (drawText cleans it; the probe must match)", async () => {
    // Regression: font.widthOfTextAtSize throws on a raw tab even though
    // page.drawText silently replaces tabs with spaces before encoding, so
    // probing the raw string was stricter than the real draw and skipped
    // text that has always exported fine. Tabs are reachable here — browsers
    // strip CR/LF on paste into a plain <input>/contenteditable span but
    // keep tabs.
    const original = await blankPdfBytes();
    const skipped: string[] = [];
    const operations: EditOperation[] = [
      {
        id: "tabbed_stamp",
        type: "stamp",
        pageIndex: 0,
        rect: { x: 30, y: 700, width: 140, height: 46 },
        label: "Reviewed\tOK",
        color: "#166534",
        borderColor: "#166534",
        createdAt: 1,
      },
      {
        id: "tabbed_note",
        type: "annotation",
        kind: "note",
        pageIndex: 0,
        rect: { x: 220, y: 700, width: 160, height: 40 },
        color: "#b45309",
        text: "Note\twith\ttabs",
        createdAt: 2,
      },
    ];
    const out = await pdfEngine.savePdf(original, operations, {
      onOperationError: (operation) => skipped.push(operation.id),
    });
    expect(skipped).toEqual([]);
    const reloaded = await PDFDocument.load(out);
    expect(reloaded.getPageCount()).toBe(1);
  });

  it("keeps the whiteout mask fully opaque when the replacement text is faded", async () => {
    const original = await blankPdfBytes();
    const out = await pdfEngine.savePdf(original, [
      {
        id: "faded",
        type: "text",
        pageIndex: 0,
        rect: { x: 40, y: 700, width: 200, height: 24 },
        text: "Faded",
        fontFamily: "Helvetica",
        fontSize: 14,
        color: "#000000",
        align: "left",
        whiteout: true,
        sourceCoverRect: { x: 10, y: 690, width: 220, height: 40 },
        opacity: 0.35,
        createdAt: 1,
      },
    ]);
    const reloaded = await PDFDocument.load(out);
    const page = reloaded.getPage(0);
    const extGState = page.node.Resources()?.lookupMaybe(PDFName.of("ExtGState"), PDFDict);
    expect(extGState).toBeDefined();
    const alphas = extGState!
      .entries()
      .map(([, value]) => reloaded.context.lookup(value, PDFDict).get(PDFName.of("ca")))
      .map((ca) => (ca ? Number(ca.toString()) : undefined));
    // The redaction mask keeps ca=1 while the text itself carries the faded ca=0.35.
    expect(alphas).toContain(1);
    expect(alphas).toContain(0.35);
  });
});

describe("PdfEngine.savePdf – text operations", () => {
  it("draws text with whiteout + sourceCoverRect, and aligns left/center/right", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      {
        id: "t_left",
        type: "text",
        pageIndex: 0,
        rect: { ...baseRect, y: 700 },
        text: "Left",
        fontFamily: "Helvetica",
        fontSize: 14,
        color: "#000000",
        align: "left",
        whiteout: true,
        whiteoutColor: "#fefefe",
        sourceCoverRect: { x: 10, y: 690, width: 220, height: 40 },
        createdAt: 1,
      },
      {
        id: "t_center",
        type: "text",
        pageIndex: 0,
        rect: { ...baseRect, y: 650 },
        text: "Center",
        fontFamily: "Helvetica",
        fontSize: 14,
        color: "#000000",
        align: "center",
        whiteout: true,
        createdAt: 2,
      },
      {
        id: "t_right",
        type: "text",
        pageIndex: 0,
        rect: { ...baseRect, y: 600 },
        text: "Right",
        fontFamily: "Helvetica",
        fontSize: 14,
        color: "#000000",
        align: "right",
        createdAt: 3,
      },
    ];
    const out = await pdfEngine.savePdf(original, operations);
    const reloaded = await PDFDocument.load(out);
    const content = decodePageContentText(reloaded, reloaded.getPage(0));
    // t_left's whiteout mask must be anchored to sourceCoverRect (10, 690), not
    // the editable rect (40, 700) -- the mask must stay put while dragged text moves.
    expect(content).toContain("1 0 0 1 10 690 cm");
    expect(content).not.toContain("1 0 0 1 40 700 cm");
    // t_center has no sourceCoverRect, so its mask falls back to its own rect.
    expect(content).toContain("1 0 0 1 40 650 cm");
    // Encoded as hex strings in the Tj operator.
    expect(content).toContain(Buffer.from("Left", "latin1").toString("hex").toUpperCase());
    expect(content).toContain(Buffer.from("Center", "latin1").toString("hex").toUpperCase());
    expect(content).toContain(Buffer.from("Right", "latin1").toString("hex").toUpperCase());
  });

});

describe("PdfEngine.savePdf – annotations", () => {
  it("writes a full-opacity dedicated redaction with optional overlay text", async () => {
    const original = await blankPdfBytes();
    const out = await pdfEngine.savePdf(original, [
      {
        id: "redaction_1",
        type: "redaction",
        mode: "area",
        pageIndex: 0,
        rect: { x: 40, y: 700, width: 200, height: 30 },
        fillColor: "#111827",
        borderColor: "#dc2626",
        borderWidth: 2,
        overlayText: "REDACTED",
        opacity: 0.2,
        createdAt: 1,
      },
    ]);
    const reloaded = await PDFDocument.load(out);
    const page = reloaded.getPage(0);
    const content = decodePageContentText(reloaded, page);
    expect(content).toContain("1 0 0 1 40 700 cm");
    expect(content).toContain(Buffer.from("REDACTED", "latin1").toString("hex").toUpperCase());
    const extGState = page.node.Resources()?.lookupMaybe(PDFName.of("ExtGState"), PDFDict);
    const alphas = extGState?.entries()
      .map(([, value]) => reloaded.context.lookup(value, PDFDict).get(PDFName.of("ca")))
      .map((ca) => (ca ? Number(ca.toString()) : undefined)) ?? [];
    expect(alphas).toContain(1);
    expect(alphas).not.toContain(0.2);
  });

  it("draws highlight, strikeout, underline, note-with-text and note-without-text", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      {
        id: "a_highlight",
        type: "annotation",
        kind: "highlight",
        pageIndex: 0,
        rect: { ...baseRect, y: 700 },
        color: "#ffe600",
        createdAt: 1,
      },
      {
        id: "a_strike",
        type: "annotation",
        kind: "strikeout",
        pageIndex: 0,
        rect: { ...baseRect, y: 660 },
        color: "#ff0000",
        strokeWidth: 2,
        createdAt: 2,
      },
      {
        id: "a_underline",
        type: "annotation",
        kind: "underline",
        pageIndex: 0,
        rect: { ...baseRect, y: 620 },
        color: "#0000ff",
        createdAt: 3,
      },
      {
        id: "a_note_text",
        type: "annotation",
        kind: "note",
        pageIndex: 0,
        rect: { ...baseRect, y: 560, height: 60 },
        color: "#333333",
        text: "A note with text",
        createdAt: 4,
      },
      {
        id: "a_note_empty",
        type: "annotation",
        kind: "note",
        pageIndex: 0,
        rect: { ...baseRect, y: 500, height: 60 },
        color: "#333333",
        createdAt: 5,
      },
    ];
    await expect(pdfEngine.savePdf(original, operations)).resolves.toBeInstanceOf(Uint8Array);
  });

  it("exports a callout box, leader, anchor, and text", async () => {
    const original = await blankPdfBytes();
    const out = await pdfEngine.savePdf(original, [
      {
        id: "callout_1",
        type: "annotation",
        kind: "callout",
        pageIndex: 0,
        rect: { x: 140, y: 620, width: 180, height: 70 },
        color: "#2563eb",
        fillColor: "#ffffff",
        textColor: "#111827",
        text: "Review this total",
        fontSize: 12,
        strokeWidth: 1.5,
        anchor: { x: 60, y: 650 },
        elbow: { x: 110, y: 650 },
        createdAt: 1,
      },
    ]);
    const reloaded = await PDFDocument.load(out);
    const content = decodePageContentText(reloaded, reloaded.getPage(0));
    expect(content).toContain(Buffer.from("Review this total", "latin1").toString("hex").toUpperCase());
    expect(content).toContain("60 650 m");
    expect(content).toContain("110 650 l");
  });
});

describe("PdfEngine.savePdf – shapes and ink", () => {
  it("draws ellipse, line, arrow and rectangle with fill variants", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      {
        id: "s_ellipse",
        type: "shape",
        kind: "ellipse",
        pageIndex: 0,
        rect: { ...baseRect, y: 700 },
        stroke: "#000000",
        fill: "#abc", // valid 3-digit
        strokeWidth: 2,
        createdAt: 1,
      },
      {
        id: "s_line",
        type: "shape",
        kind: "line",
        pageIndex: 0,
        rect: { ...baseRect, y: 660 },
        stroke: "#123456", // valid 6-digit
        strokeWidth: 2,
        createdAt: 2,
      },
      {
        id: "s_arrow",
        type: "shape",
        kind: "arrow",
        pageIndex: 0,
        rect: { ...baseRect, y: 620 },
        stroke: "#0a0a0a",
        strokeWidth: 2,
        createdAt: 3,
      },
      {
        id: "s_rect_invalid",
        type: "shape",
        kind: "rectangle",
        pageIndex: 0,
        rect: { ...baseRect, y: 560 },
        stroke: "#000000",
        fill: "not-a-hex", // invalid -> undefined fill
        strokeWidth: 1.5,
        createdAt: 4,
      },
      {
        id: "s_rect_undef_fill",
        type: "shape",
        kind: "rectangle",
        pageIndex: 0,
        rect: { ...baseRect, y: 520 },
        stroke: "#000000",
        strokeWidth: 1.5,
        createdAt: 5,
      },
    ];
    await expect(pdfEngine.savePdf(original, operations)).resolves.toBeInstanceOf(Uint8Array);
  });

  it("draws ink with multiple points and skips ink with one point", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      {
        id: "ink_multi",
        type: "ink",
        pageIndex: 0,
        rect: { ...baseRect, y: 400 },
        points: [
          { x: 50, y: 50 },
          { x: 60, y: 70 },
          { x: 80, y: 60 },
        ],
        stroke: "#ff00ff",
        strokeWidth: 2,
        createdAt: 1,
      },
      {
        id: "ink_single",
        type: "ink",
        pageIndex: 0,
        rect: { ...baseRect, y: 360 },
        points: [{ x: 50, y: 50 }],
        stroke: "#ff00ff",
        strokeWidth: 2,
        createdAt: 2,
      },
    ];
    await expect(pdfEngine.savePdf(original, operations)).resolves.toBeInstanceOf(Uint8Array);
  });
});

describe("PdfEngine.savePdf – images and stamps", () => {
  it("embeds png and jpeg images", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      {
        id: "img_png",
        type: "image",
        pageIndex: 0,
        rect: { ...baseRect, y: 700, width: 60, height: 60 },
        dataUrl: PNG_DATA_URL,
        mimeType: "image/png",
        createdAt: 1,
      },
      {
        id: "img_jpeg",
        type: "image",
        pageIndex: 0,
        rect: { ...baseRect, y: 620, width: 60, height: 60 },
        dataUrl: JPEG_DATA_URL,
        mimeType: "image/jpeg",
        createdAt: 2,
      },
      {
        id: "img_no_mime",
        type: "image",
        pageIndex: 0,
        rect: { ...baseRect, y: 460, width: 40, height: 40 },
        // No ";mime" segment -> dataUrlMimeType falls back to image/png.
        dataUrl: `data:,${PNG_DATA_URL.split(",")[1]}`,
        mimeType: "image/png",
        createdAt: 4,
      },
    ];
    const out = await pdfEngine.savePdf(original, operations);
    const reloaded = await PDFDocument.load(out);
    const xObjects = reloaded.getPage(0).node.Resources()?.lookup(PDFName.of("XObject"), PDFDict);
    // One embedded image XObject per drawImage call (2 image ops + 1
    // no-mime-segment image) -- not just "the bytes reload".
    expect(xObjects?.keys()).toHaveLength(3);
  });

  it("draws a stamp", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      {
        id: "stamp_1",
        type: "stamp",
        pageIndex: 0,
        rect: { ...baseRect, y: 440, width: 140, height: 40 },
        label: "approved",
        color: "#aa0000",
        borderColor: "#aa0000",
        createdAt: 2,
      },
    ];
    await expect(pdfEngine.savePdf(original, operations)).resolves.toBeInstanceOf(Uint8Array);
  });

  it("draws a two-line stamp when a subline is present", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      {
        id: "stamp_sub",
        type: "stamp",
        pageIndex: 0,
        rect: { ...baseRect, y: 400, width: 180, height: 58 },
        label: "Approved",
        subline: "By Akki at 1:15PM, Feb 3, 2025",
        color: "#2b5329",
        borderColor: "#2b5329",
        createdAt: 1,
      },
    ];
    const out = await pdfEngine.savePdf(original, operations);
    const reloaded = await PDFDocument.load(out);
    const content = decodePageContentText(reloaded, reloaded.getPage(0));
    expect(content).toContain(Buffer.from("APPROVED", "latin1").toString("hex").toUpperCase());
    expect(content).toContain(Buffer.from("By Akki at 1:15PM, Feb 3, 2025", "latin1").toString("hex").toUpperCase());
  });
});

describe("PdfEngine.savePdf – form marks", () => {
  it("draws check, cross and dot form marks", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      {
        id: "mark_check",
        type: "form-mark",
        mark: "check",
        pageIndex: 0,
        rect: { x: 40, y: 700, width: 20, height: 20 },
        color: "#111111",
        createdAt: 1,
      },
      {
        id: "mark_cross",
        type: "form-mark",
        mark: "cross",
        pageIndex: 0,
        rect: { x: 70, y: 700, width: 20, height: 20 },
        color: "#111111",
        createdAt: 2,
      },
      {
        id: "mark_dot",
        type: "form-mark",
        mark: "dot",
        pageIndex: 0,
        rect: { x: 100, y: 700, width: 20, height: 20 },
        color: "#111111",
        createdAt: 3,
      },
    ];
    await expect(pdfEngine.savePdf(original, operations)).resolves.toBeInstanceOf(Uint8Array);
  });

});

describe("PdfEngine.savePdf – links Annots branches", () => {
  it("creates the Annots array when absent and pushes when present", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      // First safe link: page has no Annots -> set() branch.
      {
        id: "link_first",
        type: "link",
        pageIndex: 0,
        rect: { x: 40, y: 700, width: 120, height: 24 },
        target: { kind: "url", href: "https://example.com" },
        createdAt: 1,
      },
      // Second safe link: Annots now exists -> push() branch.
      {
        id: "link_second",
        type: "link",
        pageIndex: 0,
        rect: { x: 40, y: 660, width: 120, height: 24 },
        target: { kind: "email", href: "mailto:akki@example.com" },
        createdAt: 2,
      },
      // Dangerous scheme -> dropped (continue).
      {
        id: "link_bad",
        type: "link",
        pageIndex: 0,
        rect: { x: 40, y: 620, width: 120, height: 24 },
        target: { kind: "url", href: "javascript:alert(1)" },
        createdAt: 3,
      },
    ];
    const out = await pdfEngine.savePdf(original, operations);
    const reloaded = await PDFDocument.load(out);
    expect(reloaded.getPage(0).node.Annots()?.size() ?? 0).toBe(2);
  });
});

describe("PdfEngine.savePdf – link target kinds", () => {
  it("writes a GoTo action with an explicit XYZ destination for internal-page links", async () => {
    const original = await blankPdfBytes(3);
    const operations: EditOperation[] = [
      {
        id: "link_page",
        type: "link",
        pageIndex: 0,
        rect: { x: 40, y: 700, width: 120, height: 24 },
        target: { kind: "page", pageIndex: 2 },
        createdAt: 1,
      },
    ];
    const out = await pdfEngine.savePdf(original, operations);
    const reloaded = await PDFDocument.load(out);
    const annots = reloaded.getPage(0).node.Annots();
    expect(annots?.size()).toBe(1);
    const annotation = annots!.lookup(0, PDFDict);
    const action = annotation.lookup(PDFName.of("A"), PDFDict);
    expect(action.get(PDFName.of("S"))).toEqual(PDFName.of("GoTo"));
    const dest = action.lookup(PDFName.of("D"), PDFArray);
    expect(dest.size()).toBe(5);
    expect(reloaded.context.lookup(dest.get(0))).toBe(reloaded.getPage(2).node);
    expect(dest.get(1)).toEqual(PDFName.of("XYZ"));
  });

  it("skips an internal-page link whose target page is out of range", async () => {
    const original = await blankPdfBytes(2);
    const operations: EditOperation[] = [
      {
        id: "link_gone",
        type: "link",
        pageIndex: 0,
        rect: { x: 40, y: 700, width: 120, height: 24 },
        target: { kind: "page", pageIndex: 7 },
        createdAt: 1,
      },
    ];
    const out = await pdfEngine.savePdf(original, operations);
    const reloaded = await PDFDocument.load(out);
    expect(reloaded.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
  });

  it("writes a tel: URI action for phone links", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      {
        id: "link_phone",
        type: "link",
        pageIndex: 0,
        rect: { x: 40, y: 700, width: 120, height: 24 },
        target: { kind: "phone", href: "+1 (555) 000-1234" },
        createdAt: 1,
      },
    ];
    const out = await pdfEngine.savePdf(original, operations);
    const reloaded = await PDFDocument.load(out);
    const annotation = reloaded.getPage(0).node.Annots()!.lookup(0, PDFDict);
    const action = annotation.lookup(PDFName.of("A"), PDFDict);
    expect(action.get(PDFName.of("S"))).toEqual(PDFName.of("URI"));
    expect(String(action.get(PDFName.of("URI")))).toContain("tel:+15550001234");
  });

  it("writes imported links without painting the editor's visible frame", async () => {
    const original = await blankPdfBytes();
    const importedOp: LinkOperation = {
      id: "link_imported",
      type: "link",
      pageIndex: 0,
      rect: { x: 40, y: 700, width: 120, height: 24 },
      target: { kind: "url", href: "https://example.com" },
      imported: true,
      annotationRef: "99R",
      createdAt: 1,
    };
    // The editor's visible frame strokes a 0.75pt border; its absence means no ink was added.
    const importedOut = await PDFDocument.load(await pdfEngine.savePdf(original, [importedOp]));
    expect(importedOut.getPage(0).node.Annots()?.size()).toBe(1);
    expect(decodePageContentText(importedOut, importedOut.getPage(0))).not.toContain("0.75 w");

    const fresh: LinkOperation = { ...importedOp, imported: undefined, annotationRef: undefined };
    const freshOut = await PDFDocument.load(await pdfEngine.savePdf(original, [fresh]));
    expect(decodePageContentText(freshOut, freshOut.getPage(0))).toContain("0.75 w");
  });
});

describe("PdfEngine.savePdf – imported link annotation suppression", () => {
  async function pdfWithLinkAnnotations(): Promise<{ bytes: Uint8Array; ids: string[] }> {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([612, 792]);
    const makeAnnotation = (url: string) =>
      pdf.context.obj({
        Type: "Annot",
        Subtype: "Link",
        Rect: [10, 10, 100, 30],
        Border: [0, 0, 0],
        A: { Type: "Action", S: "URI", URI: PDFString.of(url) },
      });
    const refA = pdf.context.register(makeAnnotation("https://a.example"));
    const refB = pdf.context.register(makeAnnotation("https://b.example"));
    page.node.set(PDFName.of("Annots"), pdf.context.obj([refA, refB]));
    const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
    return { bytes, ids: [refA, refB].map((ref) => `${ref.objectNumber}R${ref.generationNumber === 0 ? "" : ref.generationNumber}`) };
  }

  it("strips suppressed imported link annotations and keeps unmatched ones", async () => {
    const { bytes, ids } = await pdfWithLinkAnnotations();
    const out = await pdfEngine.savePdf(bytes, [], { suppressLinkAnnotationIds: [ids[0]] });
    const reloaded = await PDFDocument.load(out);
    const annots = reloaded.getPage(0).node.Annots();
    expect(annots?.size()).toBe(1);
    const survivor = annots!.lookup(0, PDFDict);
    const action = survivor.lookup(PDFName.of("A"), PDFDict);
    expect(String(action.get(PDFName.of("URI")))).toContain("b.example");
  });

  it("suppresses originals while their re-emitted operations are written back", async () => {
    const { bytes, ids } = await pdfWithLinkAnnotations();
    const operations: EditOperation[] = [
      {
        id: "link_reemitted",
        type: "link",
        pageIndex: 0,
        rect: { x: 10, y: 10, width: 90, height: 20 },
        target: { kind: "url", href: "https://a-edited.example" },
        imported: true,
        annotationRef: ids[0],
        createdAt: 1,
      },
    ];
    const out = await pdfEngine.savePdf(bytes, operations, { suppressLinkAnnotationIds: ids });
    const reloaded = await PDFDocument.load(out);
    const annots = reloaded.getPage(0).node.Annots();
    // Both originals stripped, one edited copy re-emitted.
    expect(annots?.size()).toBe(1);
    const survivor = annots!.lookup(0, PDFDict);
    const action = survivor.lookup(PDFName.of("A"), PDFDict);
    expect(String(action.get(PDFName.of("URI")))).toContain("a-edited.example");
  });

  it("leaves pages untouched when no suppressed id matches and skips pages without Annots", async () => {
    const { bytes } = await pdfWithLinkAnnotations();
    const twoPage = await PDFDocument.load(bytes);
    twoPage.addPage([612, 792]);
    const twoPageBytes = new Uint8Array(await twoPage.save({ useObjectStreams: false }));
    // "garbage" is not an object-reference id (dropped), "5R2" exercises the
    // explicit-generation form, "12345R" parses but matches nothing.
    const out = await pdfEngine.savePdf(twoPageBytes, [], {
      suppressLinkAnnotationIds: ["garbage", "5R2", "12345R"],
    });
    const reloaded = await PDFDocument.load(out);
    expect(reloaded.getPage(0).node.Annots()?.size()).toBe(2);
    expect(reloaded.getPage(1).node.Annots()).toBeUndefined();
  });
});

describe("PdfEngine.savePdf – hexToRgb color forms", () => {
  it("handles 3-char, 6-char and short (padded) hex via whiteout colors", async () => {
    const original = await blankPdfBytes();
    const operations: EditOperation[] = [
      {
        id: "w_3",
        type: "whiteout",
        pageIndex: 0,
        rect: { x: 10, y: 700, width: 40, height: 20 },
        color: "#abc",
        createdAt: 1,
      },
      {
        id: "w_6",
        type: "whiteout",
        pageIndex: 0,
        rect: { x: 10, y: 660, width: 40, height: 20 },
        color: "#aabbcc",
        createdAt: 2,
      },
      {
        id: "w_pad",
        type: "whiteout",
        pageIndex: 0,
        // 4-char normalized -> padEnd branch in hexToRgb
        rect: { x: 10, y: 620, width: 40, height: 20 },
        color: "#ab",
        createdAt: 3,
      },
    ];
    await expect(pdfEngine.savePdf(original, operations)).resolves.toBeInstanceOf(Uint8Array);
  });
});

describe("PdfEngine.savePdf – export validity (writer registry regression)", () => {
  it("writes text, highlight, shape, stamp and link operations to a loadable, page-count-preserved PDF", async () => {
    const original = await blankPdfBytes(2);
    const operations: EditOperation[] = [
      {
        id: "text_1",
        type: "text",
        pageIndex: 0,
        rect: { x: 72, y: 700, width: 200, height: 24 },
        text: "Hello world",
        fontFamily: "Helvetica",
        fontSize: 14,
        color: "#101010",
        align: "left",
        createdAt: 1,
      },
      {
        id: "highlight_1",
        type: "annotation",
        kind: "highlight",
        pageIndex: 0,
        rect: { x: 72, y: 640, width: 160, height: 20 },
        color: "#facc15",
        createdAt: 2,
      },
      {
        id: "shape_1",
        type: "shape",
        kind: "rectangle",
        pageIndex: 0,
        rect: { x: 72, y: 580, width: 100, height: 60 },
        stroke: "#1d4ed8",
        strokeWidth: 2,
        createdAt: 3,
      },
      {
        id: "stamp_1",
        type: "stamp",
        pageIndex: 1,
        rect: { x: 72, y: 500, width: 120, height: 30 },
        label: "approved",
        color: "#166534",
        borderColor: "#166534",
        createdAt: 4,
      },
      {
        id: "link_1",
        type: "link",
        pageIndex: 1,
        rect: { x: 72, y: 400, width: 120, height: 24 },
        target: { kind: "url", href: "https://example.com" },
        createdAt: 6,
      },
    ];
    const out = await pdfEngine.savePdf(original, operations);
    const reloaded = await PDFDocument.load(out);
    expect(reloaded.getPageCount()).toBe(2);
    expect(reloaded.getPage(1).node.Annots()?.size()).toBe(1);
  });
});

describe("PdfEngine page operations (pdf-lib only)", () => {
  const engine = new PdfEngine();

  async function pdfWithPageSizes(sizes: Array<[number, number]>) {
    const pdf = await PDFDocument.create();
    for (const size of sizes) pdf.addPage(size);
    return new Uint8Array(await pdf.save({ useObjectStreams: false }));
  }

  it("creates a blank document with defaults and custom args", async () => {
    const def = await engine.createBlankDocument();
    expect(def.pageCount).toBe(1);
    expect(def.name).toBe("blank-document.pdf");
    const custom = await engine.createBlankDocument("custom.pdf", [200, 300]);
    expect(custom.name).toBe("custom.pdf");
    const sizes = await engine.getPageSizes(custom.bytes);
    expect(Math.round(sizes[0].width)).toBe(200);
  });

  it("inserts a blank page clamped at start, middle and end", async () => {
    const original = await blankPdfBytes(2);
    for (const index of [-5, 0, 1, 50]) {
      const out = await engine.insertBlankPage(original, index);
      const reloaded = await PDFDocument.load(out);
      expect(reloaded.getPageCount()).toBe(3);
    }
  });

  it("deletes a page and throws on the only page", async () => {
    const two = await blankPdfBytes(2);
    const out = await engine.deletePage(two, 0);
    expect((await PDFDocument.load(out)).getPageCount()).toBe(1);

    const one = await blankPdfBytes(1);
    await expect(engine.deletePage(one, 0)).rejects.toThrow(/only page/);
  });

  /** Pages of distinct sizes, each drawing a rectangle whose width identifies it. */
  async function labelledPages(sizes: Array<[number, number]>) {
    const pdf = await PDFDocument.create();
    sizes.forEach((size, label) => {
      pdf.addPage(size).drawRectangle({ x: 10, y: 10, width: 100 + label, height: 5 });
    });
    return new Uint8Array(await pdf.save({ useObjectStreams: false }));
  }

  async function describePages(bytes: Uint8Array) {
    const pdf = await PDFDocument.load(bytes);
    return pdf.getPages().map((page) => {
      const label = /^(\d+) 0 l$/m.exec(decodePageContentText(pdf, page))?.[1];
      return { width: page.getWidth(), height: page.getHeight(), label: Number(label) - 100 };
    });
  }

  const SIZES: Array<[number, number]> = [[200, 300], [400, 500], [600, 700], [250, 350]];

  it("moves a page forwards or backwards, carrying its size and content with it", async () => {
    const original = await labelledPages(SIZES);
    for (const [from, to, order] of [
      [0, 2, [1, 2, 0, 3]],
      [3, 0, [3, 0, 1, 2]],
      [1, 3, [0, 2, 3, 1]],
      [2, 1, [0, 2, 1, 3]],
    ] as const) {
      const pages = await describePages(await engine.movePage(original, from, to));
      expect(pages).toEqual(order.map((label) => ({ width: SIZES[label][0], height: SIZES[label][1], label })));
    }
  });

  it("returns an unchanged copy of the bytes when a page moves onto itself", async () => {
    const original = await labelledPages(SIZES);
    const out = await engine.movePage(original, 2, 2);
    expect(out).toEqual(original);
    expect(out).not.toBe(original);
  });

  it("rejects a move from or to a page that does not exist", async () => {
    const original = await labelledPages(SIZES);
    for (const [from, to] of [[-1, 0], [0, 4], [4, 0], [0, -1], [1.5, 0], [0, Number.NaN]]) {
      await expect(engine.movePage(original, from, to)).rejects.toThrow(Error);
    }
  });

  it("inserts a copy of a page, with its size, content and rotation, right after it", async () => {
    const source = await PDFDocument.create();
    SIZES.slice(0, 3).forEach((size, label) => {
      source.addPage(size).drawRectangle({ x: 10, y: 10, width: 100 + label, height: 5 });
    });
    source.getPage(1).setRotation(degrees(90));
    const original = new Uint8Array(await source.save({ useObjectStreams: false }));

    const out = await engine.duplicatePage(original, 1);
    expect(await describePages(out)).toEqual([0, 1, 1, 2].map((label) => ({ width: SIZES[label][0], height: SIZES[label][1], label })));
    const reloaded = await PDFDocument.load(out);
    expect(reloaded.getPages().map((page) => page.getRotation().angle)).toEqual([0, 90, 90, 0]);

    const last = await describePages(await engine.duplicatePage(original, 2));
    expect(last.map((page) => page.label)).toEqual([0, 1, 2, 2]);

    // Real-world PDFs often omit /Annots entirely on pages with no annotations.
    source.getPage(0).node.delete(PDFName.of("Annots"));
    const withoutAnnots = new Uint8Array(await source.save({ useObjectStreams: false }));
    const dupWithoutAnnots = await describePages(await engine.duplicatePage(withoutAnnots, 0));
    expect(dupWithoutAnnots.map((page) => page.label)).toEqual([0, 0, 1, 2]);
  });

  it("leaves the source page's links off the duplicate but keeps its other annotations", async () => {
    const source = await PDFDocument.create();
    const page = source.addPage([200, 200]);
    const link = source.context.register(source.context.obj({ Type: "Annot", Subtype: "Link", Rect: [0, 0, 10, 10] }));
    const note = source.context.register(source.context.obj({ Type: "Annot", Subtype: "Text", Rect: [20, 20, 30, 30] }));
    const nonDict = source.context.obj(42);
    page.node.set(PDFName.of("Annots"), source.context.obj([link, note, nonDict]));
    source.addPage([200, 200]);
    const original = new Uint8Array(await source.save({ useObjectStreams: false }));

    const reloaded = await PDFDocument.load(await engine.duplicatePage(original, 0));
    const subtypes = (index: number) =>
      (reloaded.getPage(index).node.Annots()?.asArray() ?? []).map((entry) => {
        const looked = reloaded.context.lookup(entry);
        return looked instanceof PDFDict ? String(looked.get(PDFName.of("Subtype"))) : "non-dict";
      });
    expect(reloaded.getPageCount()).toBe(3);
    expect(subtypes(0)).toEqual(["/Link", "/Text", "non-dict"]);
    expect(subtypes(1)).toEqual(["/Text", "non-dict"]);
    expect(subtypes(2)).toEqual([]);
  });

  it("rejects duplicating a page that does not exist", async () => {
    const original = await blankPdfBytes(2);
    for (const index of [-1, 2, 0.5]) {
      await expect(engine.duplicatePage(original, index)).rejects.toThrow(Error);
    }
  });

  it("accumulates rotation modulo 360", async () => {
    const original = await blankPdfBytes(1);
    let bytes = await engine.rotatePage(original, 0, 270);
    bytes = await engine.rotatePage(bytes, 0, 180); // 450 % 360 = 90
    const reloaded = await PDFDocument.load(bytes);
    expect(reloaded.getPage(0).getRotation().angle).toBe(90);

    const def = await engine.rotatePage(original, 0); // default 90
    expect((await PDFDocument.load(def)).getPage(0).getRotation().angle).toBe(90);
  });

  it("returns the sizes of every page", async () => {
    const original = await blankPdfBytes(2);
    const sizes = await engine.getPageSizes(original);
    expect(sizes).toHaveLength(2);
    expect(sizes[0]).toEqual({ width: 612, height: 792 });
  });

  it("returns visible CropBox dimensions instead of the larger MediaBox", async () => {
    const source = await PDFDocument.create();
    const page = source.addPage([300, 200]);
    page.setCropBox(20, 10, 200, 100);

    const sizes = await engine.getPageSizes(
      new Uint8Array(await source.save({ useObjectStreams: false })),
    );

    expect(sizes).toEqual([{ width: 200, height: 100 }]);
  });

  it("crops only the current page, preserves vector content, and normalizes every page box", async () => {
    const source = await PDFDocument.create();
    const croppedPage = source.addPage([200, 100]);
    croppedPage.drawRectangle({ x: 50, y: 20, width: 40, height: 30 });
    const link = source.context.obj({
      Type: "Annot",
      Subtype: "Link",
      Rect: [60, 30, 90, 50],
      Border: [0, 0, 0],
      A: { S: "URI", URI: PDFString.of("https://example.com") },
    });
    croppedPage.node.set(PDFName.of("Annots"), source.context.obj([source.context.register(link)]));
    source.addPage([400, 300]);

    const result = await engine.cropPages(
      new Uint8Array(await source.save({ useObjectStreams: false })),
      { x: 0.25, y: 0.2, width: 0.5, height: 0.6 },
      { kind: "current", pageIndex: 0 },
    );
    const reloaded = await PDFDocument.load(result.bytes);
    const page = reloaded.getPage(0);

    expect(result.cropBounds).toEqual([{
      pageIndex: 0,
      rect: { x: 50, y: 20, width: 100, height: 60 },
    }]);
    expect(page.getSize()).toEqual({ width: 100, height: 60 });
    expect(page.getMediaBox()).toEqual({ x: 0, y: 0, width: 100, height: 60 });
    expect(page.getCropBox()).toEqual({ x: 0, y: 0, width: 100, height: 60 });
    expect(page.getBleedBox()).toEqual({ x: 0, y: 0, width: 100, height: 60 });
    expect(page.getTrimBox()).toEqual({ x: 0, y: 0, width: 100, height: 60 });
    expect(page.getArtBox()).toEqual({ x: 0, y: 0, width: 100, height: 60 });
    expect(reloaded.getPage(1).getSize()).toEqual({ width: 400, height: 300 });
    const content = decodePageContentText(reloaded, page);
    expect(content).toContain("1 0 0 1 -50 -20 cm");
    expect(content).toContain("1 0 0 1 50 20 cm");
    expect(content).toContain("40 30 l");
    const annotationRef = page.node.Annots()!.get(0);
    const annotation = reloaded.context.lookup(annotationRef, PDFDict);
    expect(annotation.lookup(PDFName.of("Rect"), PDFArray).asRectangle()).toEqual({
      x: 10,
      y: 10,
      width: 30,
      height: 20,
    });
  });

  it("crops pages without annotations", async () => {
    const original = await blankPdfBytes();

    const result = await engine.cropPages(
      original,
      { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
      { kind: "current", pageIndex: 0 },
    );

    expect((await PDFDocument.load(result.bytes)).getPage(0).getSize()).toEqual({
      width: 489.6,
      height: 633.6,
    });
  });

  it("translates ink annotation geometry while ignoring malformed annotation coordinates", async () => {
    const source = await PDFDocument.create();
    const page = source.addPage([200, 100]);
    const ink = source.context.obj({
      Type: "Annot",
      Subtype: "Ink",
      Rect: [60, 30, 90, 50],
      QuadPoints: [60, 30, PDFName.of("Malformed"), 50],
      InkList: [[60, 30, 70, 40], PDFName.of("Malformed")],
    });
    page.node.set(
      PDFName.of("Annots"),
      source.context.obj([PDFName.of("Malformed"), source.context.register(ink)]),
    );

    const result = await engine.cropPages(
      new Uint8Array(await source.save({ useObjectStreams: false })),
      { x: 0.25, y: 0.2, width: 0.5, height: 0.6 },
      { kind: "current", pageIndex: 0 },
    );
    const loaded = await PDFDocument.load(result.bytes);
    const annotations = loaded.getPage(0).node.Annots()!;
    const annotation = loaded.context.lookup(annotations.get(1), PDFDict);
    const quadPoints = annotation.lookup(PDFName.of("QuadPoints"), PDFArray);
    const inkList = annotation.lookup(PDFName.of("InkList"), PDFArray);
    const stroke = inkList.lookup(0, PDFArray);

    expect(annotation.lookup(PDFName.of("Rect"), PDFArray).asRectangle()).toEqual({
      x: 10,
      y: 10,
      width: 30,
      height: 20,
    });
    expect([
      stroke.lookup(0, PDFNumber).asNumber(),
      stroke.lookup(1, PDFNumber).asNumber(),
      stroke.lookup(2, PDFNumber).asNumber(),
      stroke.lookup(3, PDFNumber).asNumber(),
    ]).toEqual([10, 10, 20, 20]);
    expect(quadPoints.lookup(0, PDFNumber).asNumber()).toBe(10);
    expect(quadPoints.lookup(1, PDFNumber).asNumber()).toBe(10);
    expect(quadPoints.get(2)).toEqual(PDFName.of("Malformed"));
    expect(quadPoints.lookup(3, PDFNumber).asNumber()).toBe(50);
  });

  it("applies the same normalized crop to every page size and returns absolute remap bounds", async () => {
    const original = await pdfWithPageSizes([[200, 100], [400, 300]]);
    const result = await engine.cropPages(
      original,
      { x: 0.1, y: 0.2, width: 0.5, height: 0.6 },
      { kind: "all" },
    );
    const reloaded = await PDFDocument.load(result.bytes);

    expect(result.cropBounds).toEqual([
      { pageIndex: 0, rect: { x: 20, y: 20, width: 100, height: 60 } },
      { pageIndex: 1, rect: { x: 40, y: 60, width: 200, height: 180 } },
    ]);
    expect(reloaded.getPages().map((page) => page.getSize())).toEqual([
      { width: 100, height: 60 },
      { width: 200, height: 180 },
    ]);
  });

  it("uses an existing visible crop box as the normalized input coordinate space", async () => {
    const source = await PDFDocument.create();
    const page = source.addPage([300, 200]);
    page.setCropBox(20, 10, 200, 100);
    const result = await engine.cropPages(
      new Uint8Array(await source.save({ useObjectStreams: false })),
      { x: 0.25, y: 0.1, width: 0.5, height: 0.8 },
      { kind: "current", pageIndex: 0 },
    );

    expect(result.cropBounds).toEqual([{
      pageIndex: 0,
      rect: { x: 70, y: 20, width: 100, height: 80 },
    }]);
    expect((await PDFDocument.load(result.bytes)).getPage(0).getSize()).toEqual({ width: 100, height: 80 });
  });

  it("rejects invalid, out-of-page, too-small, and missing-page crops", async () => {
    const original = await pdfWithPageSizes([[200, 100]]);

    await expect(engine.cropPages(
      original,
      { x: Number.NaN, y: 0, width: 0.5, height: 0.5 },
      { kind: "all" },
    )).rejects.toThrow(/finite/);
    await expect(engine.cropPages(
      original,
      { x: 0.75, y: 0, width: 0.5, height: 0.5 },
      { kind: "all" },
    )).rejects.toThrow(/within/);
    await expect(engine.cropPages(
      original,
      { x: 0, y: 0, width: 0, height: 0.5 },
      { kind: "all" },
    )).rejects.toThrow(/positive size/);
    await expect(engine.cropPages(
      original,
      { x: 0, y: 0, width: 0.001, height: 0.5 },
      { kind: "all" },
    )).rejects.toThrow(/at least 1 PDF point/);
    await expect(engine.cropPages(
      original,
      { x: 0, y: 0, width: 0.5, height: 0.5 },
      { kind: "current", pageIndex: 2 },
    )).rejects.toThrow(/out of range/);
  });
});
