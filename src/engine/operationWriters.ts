import { BlendMode, LineCapStyle, PDFDocument, PDFFont, PDFName, PDFPage, PDFString, rgb } from "pdf-lib";
import type {
  AnnotationOperation,
  FormMarkOperation,
  ImageOperation,
  InkOperation,
  LinkOperation,
  PdfRect,
  RedactionOperation,
  ShapeOperation,
  StampOperation,
  TextOperation,
} from "../types/editor";
import { dataUrlToBytes } from "../utils/download";
import { sanitizeLinkTarget } from "../utils/url";
import { textBaselineDrawY } from "../utils/textMetrics";

function hexToRgb(color: string) {
  const normalized = color.replace("#", "");
  const value =
    normalized.length === 3
      ? normalized
          .split("")
          .map((char) => char + char)
          .join("")
      : normalized.padEnd(6, "0").slice(0, 6);
  const number = Number.parseInt(value, 16);
  return rgb(((number >> 16) & 255) / 255, ((number >> 8) & 255) / 255, (number & 255) / 255);
}

/**
 * Resolve a fill color for pdf-lib, treating missing/"transparent"/non-hex
 * values as no fill instead of producing NaN color operands.
 */
function fillColorOrUndefined(color?: string) {
  if (!color || color === "transparent") return undefined;
  if (!/^#?[0-9a-f]{3}([0-9a-f]{3})?$/i.test(color.trim())) return undefined;
  return hexToRgb(color);
}

function dataUrlMimeType(dataUrl: string) {
  return dataUrl.match(/^data:(.*?);/)?.[1] ?? "image/png";
}

/**
 * Mirrors pdf-lib's internal `cleanText` transform (tabs and a handful of
 * unicode line separators become 4 spaces; backspace/vertical-tab are
 * stripped) that `PDFPage.drawText` applies before encoding. pdf-lib doesn't
 * export that helper, so this is a local copy — needed because probing a raw
 * string with `font.widthOfTextAtSize` for encodability is stricter than the
 * real draw: a tab reaches the WinAnsi encoder unmodified in the probe (and
 * throws), but `drawText` would have replaced it with spaces first and
 * rendered fine. Applying the same cleanup before both the probe and the
 * width measurement keeps them accurate for what will actually be drawn.
 */
function cleanForPdfEncoding(text: string): string {
  return text.replace(/\t|\u0085|\u2028|\u2029/g, "    ").replace(/[\b\v]/g, "");
}

function drawCheckMark(page: PDFPage, rect: PdfRect, color: string, opacity: number, thickness = 1.4) {
  page.drawLine({
    start: { x: rect.x + rect.width * 0.2, y: rect.y + rect.height * 0.5 },
    end: { x: rect.x + rect.width * 0.42, y: rect.y + rect.height * 0.25 },
    color: hexToRgb(color),
    thickness,
    opacity,
  });
  page.drawLine({
    start: { x: rect.x + rect.width * 0.42, y: rect.y + rect.height * 0.25 },
    end: { x: rect.x + rect.width * 0.82, y: rect.y + rect.height * 0.78 },
    color: hexToRgb(color),
    thickness,
    opacity,
  });
}

export type FontLookup = (
  fontFamily?: string,
  style?: { bold?: boolean; italic?: boolean; fontWeight?: number; fontStyle?: "normal" | "italic" },
) => Promise<PDFFont>;

/**
 * Per-`savePdf`-call state (embedded/reused font caches keyed off the live
 * `PDFDocument`) that every writer needing a font shares. Built once in
 * `PdfEngine.savePdf` and threaded through so writers stay pure functions of
 * (page, operation, opacity, context) rather than closing over engine state.
 */
export type WriterContext = {
  getFont: FontLookup;
  /**
   * Resolves a bundled Unicode fallback font when the primary StandardFont
   * cannot encode `text`. Returns `null` when the fallback font also lacks a
   * glyph for any character in `text` so callers fail cleanly instead of
   * embedding `.notdef` tofu boxes.
   */
  getFallbackFont?: (text: string) => Promise<PDFFont | null>;
};

async function resolveEncodableFont(
  ctx: WriterContext,
  cleanedText: string,
  fontFamily?: string,
  style?: { bold?: boolean; italic?: boolean; fontWeight?: number; fontStyle?: "normal" | "italic" },
): Promise<PDFFont> {
  const primary = await ctx.getFont(fontFamily, style);
  const lines = cleanedText.split(/\r\n|[\n\f\r]/);
  try {
    for (const line of lines) {
      primary.widthOfTextAtSize(line, 12);
    }
    return primary;
  } catch (primaryError) {
    if (!ctx.getFallbackFont) throw primaryError;
    const fallback = await ctx.getFallbackFont(cleanedText);
    if (!fallback) throw primaryError;
    return fallback;
  }
}

export function writeWhiteoutMask(page: PDFPage, rect: PdfRect, color: string, opacity: number) {
  page.drawRectangle({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    color: hexToRgb(color),
    opacity,
  });
}

/**
 * Paints a dedicated redaction overlay at full strength. The separate
 * operation type preserves intent and safety messaging, even though PDF page
 * content underneath remains part of the source content stream.
 */
export async function writeRedaction(
  page: PDFPage,
  operation: RedactionOperation,
  ctx: WriterContext,
) {
  const { rect } = operation;
  page.drawRectangle({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    color: hexToRgb(operation.fillColor),
    borderColor: hexToRgb(operation.borderColor ?? operation.fillColor),
    borderWidth: operation.borderWidth ?? 0,
    opacity: 1,
  });
  const overlayText = operation.overlayText?.trim();
  if (!overlayText) return;
  const cleanText = cleanForPdfEncoding(overlayText);
  if (!cleanText) return;
  const font = await resolveEncodableFont(ctx, cleanText, "Inter", { bold: true });
  const fontSize = Math.max(6, Math.min(12, rect.height * 0.42));
  const textWidth = font.widthOfTextAtSize(cleanText, fontSize);
  page.drawText(cleanText, {
    x: rect.x + Math.max(3, (rect.width - textWidth) / 2),
    y: rect.y + Math.max(2, (rect.height - fontSize) / 2),
    size: fontSize,
    font,
    color: hexToRgb("#ffffff"),
    maxWidth: Math.max(1, rect.width - 6),
    opacity: 1,
  });
}

/**
 * Draws a replacement text run. A `whiteout` text op additionally draws its
 * mask first, anchored to `sourceCoverRect` (the original PDF text's bounds)
 * rather than the (possibly moved) editable rect, so the underlying glyph
 * never reappears at its old position.
 */
export async function writeText(page: PDFPage, operation: TextOperation, opacity: number, ctx: WriterContext) {
  // Redaction must fail closed, not open: draw the mask FIRST, unconditionally,
  // before anything that can throw (font resolution, width measurement for
  // text the resolved font can't encode). If the replacement text draw below
  // fails, the caller reports this operation as skipped, but the mask has
  // already committed to the page — the original glyphs stay hidden behind a
  // blank box instead of being disclosed. A stray empty box is an acceptable
  // cosmetic cost for a feature whose whole job is hiding content; leaking the
  // original is not. Always drawn at full strength regardless of the
  // replacement's opacity, matching the editor preview (.operation--source-cover
  // never fades).
  if (operation.whiteout) {
    writeWhiteoutMask(page, operation.sourceCoverRect ?? operation.rect, operation.whiteoutColor ?? "#ffffff", 1);
  }

  // The canvas uses `white-space: pre` with `line-height: 1`: each explicit
  // line break starts a new line one font size lower, aligned on its own.
  const lines = operation.text.split(/\r\n|[\n\f\r]/);
  const drawnLines = lines.map(cleanForPdfEncoding);
  const font = await resolveEncodableFont(ctx, drawnLines.join("\n"), operation.fontFamily, {
    bold: operation.bold,
    italic: operation.italic,
    fontWeight: operation.fontWeight,
    fontStyle: operation.fontStyle,
  });

  const rect = operation.rect;
  // Every line is measured (the encodability probe) before any is drawn, so
  // an unencodable line skips the whole operation instead of half-drawing it.
  const widths = drawnLines.map((line) => font.widthOfTextAtSize(line, operation.fontSize));
  const baseline = textBaselineDrawY(rect, operation.fontSize);
  lines.forEach((line, index) => {
    const slack = Math.max(0, rect.width - widths[index]);
    page.drawText(line, {
      x: operation.align === "center" ? rect.x + slack / 2 : operation.align === "right" ? rect.x + slack : rect.x,
      y: baseline - index * operation.fontSize,
      size: operation.fontSize,
      font,
      color: hexToRgb(operation.color),
      opacity,
      // Omitting maxWidth keeps the exported layout identical to the canvas,
      // where a narrowed box lets the line overflow visibly.
      lineHeight: operation.fontSize,
    });
  });
}

export async function writeAnnotation(page: PDFPage, operation: AnnotationOperation, opacity: number, ctx: WriterContext) {
  const rect = operation.rect;

  if (operation.kind === "highlight") {
    page.drawRectangle({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      color: hexToRgb(operation.color),
      opacity: operation.opacity ?? 0.28,
      blendMode: BlendMode.Multiply,
    });
    return;
  }

  const strokeWidth = operation.strokeWidth ?? 2;
  if (operation.kind === "strikeout" || operation.kind === "underline") {
    const y = operation.kind === "strikeout" ? rect.y + rect.height * 0.55 : rect.y + Math.max(1, rect.height * 0.12);
    page.drawLine({
      start: { x: rect.x, y },
      end: { x: rect.x + rect.width, y },
      color: hexToRgb(operation.color),
      thickness: strokeWidth,
      opacity,
    });
    return;
  }

  if (operation.kind === "callout") {
    const fontSize = Math.max(7, Math.min(operation.fontSize ?? 12, rect.height * 0.32));
    const cleanText = operation.text ? cleanForPdfEncoding(operation.text) : undefined;
    const font = cleanText ? await resolveEncodableFont(ctx, cleanText, "Inter") : undefined;
    if (cleanText && font) font.widthOfTextAtSize(cleanText, fontSize);
    const anchor = operation.anchor ?? { x: rect.x - 48, y: rect.y + rect.height / 2 };
    const elbow = operation.elbow;
    const edge = anchor.x <= rect.x
      ? { x: rect.x, y: rect.y + rect.height / 2 }
      : { x: rect.x + rect.width, y: rect.y + rect.height / 2 };
    const points = [anchor, elbow, edge].filter((point): point is { x: number; y: number } => Boolean(point));
    for (let index = 1; index < points.length; index += 1) {
      page.drawLine({
        start: points[index - 1],
        end: points[index],
        color: hexToRgb(operation.color),
        thickness: operation.strokeWidth ?? 1.5,
        opacity,
      });
    }
    page.drawEllipse({
      x: anchor.x,
      y: anchor.y,
      xScale: 2.5,
      yScale: 2.5,
      color: hexToRgb(operation.color),
      opacity,
    });
    page.drawRectangle({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      borderColor: hexToRgb(operation.color),
      borderWidth: operation.strokeWidth ?? 1.5,
      color: fillColorOrUndefined(operation.fillColor) ?? hexToRgb("#ffffff"),
      opacity: Math.min(opacity, 0.96),
    });
    if (cleanText && font) {
      page.drawText(cleanText, {
        x: rect.x + 7,
        y: rect.y + Math.max(6, rect.height - fontSize - 8),
        size: fontSize,
        font,
        color: hexToRgb(operation.textColor ?? "#111827"),
        maxWidth: Math.max(12, rect.width - 14),
        lineHeight: fontSize * 1.25,
        opacity,
      });
    }
    return;
  }

  const noteSize = Math.min(13, Math.max(8, rect.height * 0.35));
  // Probe encodability before painting anything: if the note text can't be
  // encoded by the resolved font, the operation must fail atomically instead
  // of leaving an empty box baked into the exported page. Probed on the
  // pdf-lib-cleaned text so this doesn't reject inputs (e.g. a tab) the real
  // drawText call below would have handled fine.
  const font = operation.text
    ? await resolveEncodableFont(ctx, cleanForPdfEncoding(operation.text), "Inter")
    : undefined;
  if (operation.text && font) font.widthOfTextAtSize(cleanForPdfEncoding(operation.text), noteSize);
  page.drawRectangle({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    borderColor: hexToRgb(operation.color),
    borderWidth: strokeWidth,
    color: hexToRgb("#ffffff"),
    opacity: Math.min(opacity, 0.92),
  });
  if (operation.text && font) {
    page.drawText(operation.text, {
      x: rect.x + 6,
      y: rect.y + Math.max(6, rect.height - 17),
      size: noteSize,
      font,
      color: hexToRgb(operation.color),
      maxWidth: Math.max(12, rect.width - 12),
      lineHeight: 14,
      opacity,
    });
  }
}

export function writeShape(page: PDFPage, operation: ShapeOperation, opacity: number) {
  const rect = operation.rect;

  if (operation.kind === "ellipse") {
    page.drawEllipse({
      x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2,
      xScale: rect.width / 2,
      yScale: rect.height / 2,
      borderColor: hexToRgb(operation.stroke),
      borderWidth: operation.strokeWidth,
      color: fillColorOrUndefined(operation.fill),
      opacity,
    });
    return;
  }

  if (operation.kind === "line" || operation.kind === "arrow") {
    const start = operation.start ?? { x: rect.x, y: rect.y };
    const end = operation.end ?? { x: rect.x + rect.width, y: rect.y + rect.height };
    page.drawLine({
      start,
      end,
      color: hexToRgb(operation.stroke),
      thickness: operation.strokeWidth,
      opacity,
      lineCap: LineCapStyle.Round,
    });
    if (operation.kind === "arrow") {
      const angle = Math.atan2(end.y - start.y, end.x - start.x);
      const arrowLength = 10;
      const arrowAngle = Math.PI / 7;
      page.drawLine({
        start: end,
        end: {
          x: end.x - arrowLength * Math.cos(angle - arrowAngle),
          y: end.y - arrowLength * Math.sin(angle - arrowAngle),
        },
        color: hexToRgb(operation.stroke),
        thickness: operation.strokeWidth,
        opacity,
        lineCap: LineCapStyle.Round,
      });
      page.drawLine({
        start: end,
        end: {
          x: end.x - arrowLength * Math.cos(angle + arrowAngle),
          y: end.y - arrowLength * Math.sin(angle + arrowAngle),
        },
        color: hexToRgb(operation.stroke),
        thickness: operation.strokeWidth,
        opacity,
        lineCap: LineCapStyle.Round,
      });
    }
    return;
  }

  page.drawRectangle({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    borderColor: hexToRgb(operation.stroke),
    borderWidth: operation.strokeWidth,
    color: fillColorOrUndefined(operation.fill),
    opacity,
  });
}

export function writeInk(page: PDFPage, operation: InkOperation, opacity: number) {
  if (operation.points.length <= 1) return;
  for (let index = 1; index < operation.points.length; index += 1) {
    page.drawLine({
      start: operation.points[index - 1],
      end: operation.points[index],
      color: hexToRgb(operation.stroke),
      thickness: operation.strokeWidth,
      opacity,
      lineCap: LineCapStyle.Round,
      blendMode: operation.variant === "freehand-highlight" ? BlendMode.Multiply : undefined,
    });
  }
}

async function drawImageAt(pdf: PDFDocument, page: PDFPage, dataUrl: string, rect: PdfRect, opacity: number) {
  const bytes = dataUrlToBytes(dataUrl);
  const mime = dataUrlMimeType(dataUrl);
  const image = mime.includes("jpeg") || mime.includes("jpg") ? await pdf.embedJpg(bytes) : await pdf.embedPng(bytes);
  page.drawImage(image, {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    opacity,
  });
}

export async function writeImage(pdf: PDFDocument, page: PDFPage, operation: ImageOperation, opacity: number) {
  await drawImageAt(pdf, page, operation.dataUrl, operation.rect, opacity);
}

export async function writeStamp(page: PDFPage, operation: StampOperation, opacity: number, ctx: WriterContext) {
  const rect = operation.rect;
  const labelText = operation.label.toUpperCase();
  const labelFont = await resolveEncodableFont(ctx, cleanForPdfEncoding(labelText), "Inter", { bold: true });
  const probeSize = Math.min(18, Math.max(9, rect.height * (operation.subline ? 0.28 : 0.32)));
  // Probe encodability before painting anything (atomic skip — see
  // writeAnnotation; also probed on cleaned text for the same reason).
  labelFont.widthOfTextAtSize(cleanForPdfEncoding(labelText), probeSize);
  const sublineFont = operation.subline
    ? await resolveEncodableFont(ctx, cleanForPdfEncoding(operation.subline), "Inter")
    : undefined;
  if (operation.subline && sublineFont) {
    sublineFont.widthOfTextAtSize(cleanForPdfEncoding(operation.subline), probeSize);
  }
  page.drawRectangle({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    borderColor: hexToRgb(operation.borderColor),
    borderWidth: 2,
    color: hexToRgb("#ffffff"),
    opacity: Math.min(opacity, 0.88),
  });
  const labelSize = Math.min(18, Math.max(9, rect.height * (operation.subline ? 0.28 : 0.32)));
  if (operation.subline && sublineFont) {
    const sublineSize = Math.min(11, Math.max(7, rect.height * 0.16));
    page.drawText(labelText, {
      x: rect.x + 8,
      y: rect.y + rect.height * 0.52,
      size: labelSize,
      font: labelFont,
      color: hexToRgb(operation.color),
      maxWidth: Math.max(12, rect.width - 16),
      opacity,
    });
    page.drawText(operation.subline, {
      x: rect.x + 8,
      y: rect.y + Math.max(4, rect.height * 0.22),
      size: sublineSize,
      font: sublineFont,
      color: hexToRgb(operation.color),
      maxWidth: Math.max(12, rect.width - 16),
      opacity,
    });
    return;
  }
  page.drawText(labelText, {
    x: rect.x + 8,
    y: rect.y + Math.max(6, (rect.height - 14) / 2),
    size: labelSize,
    font: labelFont,
    color: hexToRgb(operation.color),
    maxWidth: Math.max(12, rect.width - 16),
    opacity,
  });
}

export function writeFormMark(page: PDFPage, operation: FormMarkOperation, opacity: number) {
  const rect = operation.rect;

  if (operation.mark === "check") {
    drawCheckMark(page, rect, operation.color, opacity, Math.max(1.2, Math.min(rect.width, rect.height) * 0.08));
    return;
  }

  if (operation.mark === "cross") {
    page.drawLine({
      start: { x: rect.x, y: rect.y },
      end: { x: rect.x + rect.width, y: rect.y + rect.height },
      color: hexToRgb(operation.color),
      thickness: 1.6,
      opacity,
    });
    page.drawLine({
      start: { x: rect.x + rect.width, y: rect.y },
      end: { x: rect.x, y: rect.y + rect.height },
      color: hexToRgb(operation.color),
      thickness: 1.6,
      opacity,
    });
    return;
  }

  page.drawEllipse({
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
    xScale: rect.width * 0.26,
    yScale: rect.height * 0.26,
    color: hexToRgb(operation.color),
    opacity,
  });
}

export function writeLink(pdf: PDFDocument, page: PDFPage, operation: LinkOperation) {
  const target = sanitizeLinkTarget(operation.target);
  if (!target) return;
  // sanitizeLinkTarget already rejects negative page indexes; the upper bound
  // can only be validated here, against the document being written.
  if (target.kind === "page" && target.pageIndex >= pdf.getPageCount()) return;

  const rect = operation.rect;
  const action =
    target.kind === "page"
      ? {
          Type: "Action",
          S: "GoTo",
          D: [pdf.getPage(target.pageIndex).ref, PDFName.of("XYZ"), null, null, null],
        }
      : {
          Type: "Action",
          S: "URI",
          URI: PDFString.of(target.href),
        };
  const annotation = pdf.context.obj({
    Type: "Annot",
    Subtype: "Link",
    Rect: [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height],
    Border: [0, 0, 0],
    A: action,
  });
  const annotations = page.node.Annots();
  if (annotations) {
    annotations.push(annotation);
  } else {
    page.node.set(PDFName.of("Annots"), pdf.context.obj([annotation]));
  }
  // Imported links re-emit the original (invisible) annotation; painting the
  // editor's blue frame onto them would deface the source document.
  if (operation.imported) return;
  page.drawRectangle({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    borderColor: hexToRgb("#2563eb"),
    borderWidth: 0.75,
    opacity: 0.45,
  });
}
