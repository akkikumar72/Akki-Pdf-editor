import { PDFArray, PDFDict, PDFDocument, PDFFont, PDFName, PDFNumber, PDFRef, degrees } from "pdf-lib";
import pdfWorkerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type {
  EditOperation,
  ImportedLinkAnnotation,
  LinkTarget,
  LoadedPdf,
  PdfRect,
  TextItem,
} from "../types/editor";
import { collapseSupersededPaintRuns } from "../utils/textRunGrouping";
import { sanitizeEmailToMailto, sanitizeTel, sanitizeUrl } from "../utils/url";
import { fallbackFontCovers, fontkit, loadFallbackFontBytes } from "./fallbackFont";
import { cleanPdfFontName, inferFontWeight, inferItalic, resolvePdfFont } from "./fontResolver";
import {
  type WriterContext,
  writeAnnotation,
  writeFormMark,
  writeImage,
  writeInk,
  writeLink,
  writeRedaction,
  writeShape,
  writeStamp,
  writeText,
  writeWhiteoutMask,
} from "./operationWriters";

type PdfFontMeta = { name?: string; bold?: boolean; italic?: boolean };

type PdfCommonObjs = {
  has?: (id: string) => boolean;
  get: (
    id: string,
  ) => { name?: unknown; bold?: unknown; italic?: unknown } | null | undefined;
};

/**
 * pdf.js text items reference fonts by a subset/internal id (e.g. `g_d0_f4`) that
 * carries no weight/style. The real PostScript name (e.g. `Roboto-Medium`) only
 * becomes available on `page.commonObjs` after `getOperatorList()` runs. This reads
 * that name plus the translated font's bold/italic flags so click-to-edit can match
 * the original family + weight instead of guessing from a meaningless id.
 */
function readPdfFontMeta(
  commonObjs: PdfCommonObjs | null,
  fontName: string | undefined,
  cache: Map<string, PdfFontMeta | undefined>,
): PdfFontMeta | undefined {
  if (!fontName || !commonObjs) return undefined;
  if (cache.has(fontName)) return cache.get(fontName);
  let meta: PdfFontMeta | undefined;
  try {
    const available = typeof commonObjs.has === "function" ? commonObjs.has(fontName) : true;
    if (available) {
      const obj = commonObjs.get(fontName);
      if (obj) {
        meta = {
          name: typeof obj.name === "string" ? obj.name : undefined,
          bold: Boolean(obj.bold),
          italic: Boolean(obj.italic),
        };
      }
    }
  } catch {
    meta = undefined;
  }
  cache.set(fontName, meta);
  return meta;
}

// pdf-lib yields to the event loop every `objectsPerTick` objects (50 by
// default) with setTimeout(0), which browsers clamp to 4ms: a 500-page save
// spent most of its time idle. The bytes are the same either way.
const SAVE_OPTIONS = { useObjectStreams: false, objectsPerTick: 10_000 };

const PDF_JS_OPTIONS = {
  cMapUrl: "/pdfjs/cmaps/",
  standardFontDataUrl: "/pdfjs/standard_fonts/",
  wasmUrl: "/pdfjs/wasm/",
};

export type SavePdfOptions = {
  /** PDF.js annotation ids (e.g. "13R") of imported /Link annotations to strip before writing operations. */
  suppressLinkAnnotationIds?: string[];
  /**
   * Called for every operation that could not be written (e.g. text the
   * resolved font cannot encode). The export continues without that operation
   * instead of losing the whole document.
   */
  onOperationError?: (operation: EditOperation, error: unknown) => void;
};

export type NormalizedCropRect = {
  /** Fraction of the visible page width measured from the left edge. */
  x: number;
  /** Fraction of the visible page height measured from the bottom edge. */
  y: number;
  width: number;
  height: number;
};

export type CropPageScope =
  | { kind: "current"; pageIndex: number }
  | { kind: "all" };

export type AppliedPageCrop = {
  pageIndex: number;
  /** Absolute crop bounds in the page's pre-crop PDF coordinate system. */
  rect: PdfRect;
};

export type CropPagesResult = {
  bytes: Uint8Array;
  cropBounds: AppliedPageCrop[];
};

const MIN_CROP_SIZE_POINTS = 1;

function assertValidNormalizedCrop(rect: NormalizedCropRect) {
  const values = [rect.x, rect.y, rect.width, rect.height];
  if (!values.every(Number.isFinite)) {
    throw new Error("Crop rectangle coordinates must be finite numbers.");
  }
  if (rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0) {
    throw new Error("Crop rectangle must have a positive size and start inside the page.");
  }
  if (rect.x + rect.width > 1 || rect.y + rect.height > 1) {
    throw new Error("Crop rectangle must stay within the page.");
  }
}

function assertPageIndex(index: number, pageCount: number) {
  if (!Number.isInteger(index) || index < 0 || index >= pageCount) {
    throw new Error("Page index is out of range.");
  }
}

function translateCoordinateArray(array: PDFArray, dx: number, dy: number) {
  for (let index = 0; index + 1 < array.size(); index += 2) {
    const x = array.lookup(index);
    const y = array.lookup(index + 1);
    if (!(x instanceof PDFNumber) || !(y instanceof PDFNumber)) continue;
    array.set(index, PDFNumber.of(x.asNumber() + dx));
    array.set(index + 1, PDFNumber.of(y.asNumber() + dy));
  }
}

/** Keep imported links, widgets, ink, and other annotation geometry aligned with translated page content. */
function translatePageAnnotations(page: ReturnType<PDFDocument["getPage"]>, dx: number, dy: number) {
  // cropPages calls this after PDFPage.translateContent(), whose normalize()
  // step guarantees an Annots array even when the source page had none.
  const annotations = page.node.Annots()!;

  for (const annotationEntry of annotations.asArray()) {
    const annotation = page.doc.context.lookup(annotationEntry);
    if (!(annotation instanceof PDFDict)) continue;
    for (const key of ["Rect", "QuadPoints", "Vertices", "L", "CL"]) {
      const coordinates = annotation.lookupMaybe(PDFName.of(key), PDFArray);
      if (coordinates) translateCoordinateArray(coordinates, dx, dy);
    }
    const inkList = annotation.lookupMaybe(PDFName.of("InkList"), PDFArray);
    if (inkList) {
      for (let index = 0; index < inkList.size(); index += 1) {
        const stroke = inkList.lookup(index);
        if (stroke instanceof PDFArray) translateCoordinateArray(stroke, dx, dy);
      }
    }
  }
}

/**
 * PDF.js formats annotation ids as `${num}R` (generation 0) or `${num}R${gen}`.
 * Parse one into a `num:gen` key comparable against pdf-lib PDFRefs, or `null`
 * for ids that are not object references.
 */
function refKeyFromPdfJsId(id: string): string | null {
  const match = /^(\d+)R(\d*)$/.exec(id);
  return match ? `${match[1]}:${match[2] || "0"}` : null;
}

type PdfJsDestinationResolver = {
  getDestination: (name: string) => Promise<unknown>;
  getPageIndex: (ref: unknown) => Promise<number>;
};

/**
 * Classify a PDF.js /Link annotation into a sanitized LinkTarget: URI actions
 * become url/email/phone by scheme, GoTo destinations (inline array or named)
 * resolve to an internal page index. Returns `null` for unsafe URIs and
 * destination shapes we do not support (e.g. remote GoToR).
 */
async function resolveLinkAnnotationTarget(
  pdf: PdfJsDestinationResolver,
  annotation: Record<string, unknown>,
): Promise<LinkTarget | null> {
  const url = typeof annotation.url === "string" ? annotation.url : undefined;
  if (url) {
    if (/^mailto:/i.test(url)) {
      const href = sanitizeEmailToMailto(url);
      return href ? { kind: "email", href } : null;
    }
    if (/^tel:/i.test(url)) {
      const href = sanitizeTel(url);
      return href ? { kind: "phone", href } : null;
    }
    const href = sanitizeUrl(url);
    return href ? { kind: "url", href } : null;
  }
  try {
    const dest = typeof annotation.dest === "string" ? await pdf.getDestination(annotation.dest) : annotation.dest;
    if (!Array.isArray(dest) || dest[0] === undefined || dest[0] === null) return null;
    const pageIndex = await pdf.getPageIndex(dest[0]);
    return Number.isInteger(pageIndex) && pageIndex >= 0 ? { kind: "page", pageIndex } : null;
  } catch {
    return null;
  }
}

export class PdfEngine {
  private async getPdfJs() {
    const pdfjs = await import("pdfjs-dist");
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerSrc;
    return pdfjs;
  }

  async loadDocument(file: File): Promise<LoadedPdf> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const pdfjs = await this.getPdfJs();
    const task = pdfjs.getDocument({
      data: bytes.slice(),
      ...PDF_JS_OPTIONS,
    });
    const pdf = await task.promise;
    try {
      return {
        name: file.name,
        bytes,
        pageCount: pdf.numPages,
        fingerprint: Array.isArray(pdf.fingerprints) ? (pdf.fingerprints[0] ?? undefined) : undefined,
      };
    } finally {
      void pdf.destroy().catch(() => undefined);
    }
  }

  async createBlankDocument(name = "blank-document.pdf", size: [number, number] = [612, 792]): Promise<LoadedPdf> {
    const pdf = await PDFDocument.create();
    pdf.addPage(size);
    const bytes = new Uint8Array(await pdf.save(SAVE_OPTIONS));
    return {
      name,
      bytes,
      pageCount: 1,
      fingerprint: `${name}-${Date.now()}`,
    };
  }

  async insertBlankPage(originalBytes: Uint8Array, index: number) {
    const pdf = await PDFDocument.load(originalBytes);
    const pages = pdf.getPages();
    /* v8 ignore next -- pdf-lib never round-trips a 0-page document, so the page lookup always resolves and the size fallback is unreachable */
    const currentSize = pages[Math.max(0, Math.min(index, pages.length - 1))]?.getSize() ?? { width: 612, height: 792 };
    pdf.insertPage(Math.max(0, Math.min(index + 1, pages.length)), [currentSize.width, currentSize.height]);
    return new Uint8Array(await pdf.save(SAVE_OPTIONS));
  }

  async deletePage(originalBytes: Uint8Array, index: number) {
    const pdf = await PDFDocument.load(originalBytes);
    if (pdf.getPageCount() <= 1) throw new Error("Cannot delete the only page.");
    pdf.removePage(index);
    return new Uint8Array(await pdf.save(SAVE_OPTIONS));
  }

  /** Inserts a copy of page `index` (content, boxes, rotation, annotations) right after it. */
  async duplicatePage(originalBytes: Uint8Array, index: number) {
    const pdf = await PDFDocument.load(originalBytes);
    assertPageIndex(index, pdf.getPageCount());
    const [copy] = await pdf.copyPages(pdf, [index]);
    // The editor mirrors the source page's /Link annotations as overlays and
    // copies those onto the duplicate, where export writes them. The copied
    // annotations get new object numbers that export cannot suppress, so they
    // would otherwise survive as a second, uneditable copy of every link.
    const annotations = copy.node.Annots();
    if (annotations) {
      const kept = annotations.asArray().filter((entry) => {
        const annotation = pdf.context.lookup(entry);
        return !(annotation instanceof PDFDict && annotation.get(PDFName.of("Subtype")) === PDFName.of("Link"));
      });
      copy.node.set(PDFName.of("Annots"), pdf.context.obj(kept));
    }
    pdf.insertPage(index + 1, copy);
    return new Uint8Array(await pdf.save(SAVE_OPTIONS));
  }

  /** Moves page `fromIndex` so it ends up at `toIndex`; the pages between shift by one. */
  async movePage(originalBytes: Uint8Array, fromIndex: number, toIndex: number) {
    const pdf = await PDFDocument.load(originalBytes);
    const pageCount = pdf.getPageCount();
    assertPageIndex(fromIndex, pageCount);
    assertPageIndex(toIndex, pageCount);
    if (fromIndex === toIndex) return originalBytes.slice();
    // Removing a page only detaches its leaf from the page tree; the same
    // PDFPage (content streams, boxes, resources) is reattached at its target.
    const page = pdf.getPage(fromIndex);
    pdf.removePage(fromIndex);
    pdf.insertPage(toIndex, page);
    return new Uint8Array(await pdf.save(SAVE_OPTIONS));
  }

  async rotatePage(originalBytes: Uint8Array, index: number, amount = 90) {
    const pdf = await PDFDocument.load(originalBytes);
    const page = pdf.getPage(index);
    const current = page.getRotation().angle;
    page.setRotation(degrees((current + amount) % 360));
    return new Uint8Array(await pdf.save(SAVE_OPTIONS));
  }

  /**
   * Permanently crops one page or every page using fractions of each page's
   * current visible box. Content remains vector data and is translated so the
   * resulting page starts at PDF coordinate (0, 0).
   */
  async cropPages(
    originalBytes: Uint8Array,
    normalizedRect: NormalizedCropRect,
    scope: CropPageScope,
  ): Promise<CropPagesResult> {
    assertValidNormalizedCrop(normalizedRect);
    const pdf = await PDFDocument.load(originalBytes);
    const pages = pdf.getPages();
    const pageIndexes = scope.kind === "all"
      ? pages.map((_, pageIndex) => pageIndex)
      : [scope.pageIndex];

    if (scope.kind === "current" && (!Number.isInteger(scope.pageIndex) || !pages[scope.pageIndex])) {
      throw new Error("Crop page index is out of range.");
    }

    // Resolve and validate every page before changing the document so an
    // all-pages request cannot partially apply when one result is too small.
    const cropBounds = pageIndexes.map((pageIndex): AppliedPageCrop => {
      const pageBox = pages[pageIndex].getCropBox();
      const rect = {
        x: pageBox.x + normalizedRect.x * pageBox.width,
        y: pageBox.y + normalizedRect.y * pageBox.height,
        width: normalizedRect.width * pageBox.width,
        height: normalizedRect.height * pageBox.height,
      };
      if (rect.width < MIN_CROP_SIZE_POINTS || rect.height < MIN_CROP_SIZE_POINTS) {
        throw new Error(`Crop rectangle must be at least ${MIN_CROP_SIZE_POINTS} PDF point in each dimension.`);
      }
      return { pageIndex, rect };
    });

    for (const { pageIndex, rect } of cropBounds) {
      const page = pages[pageIndex];
      page.translateContent(-rect.x, -rect.y);
      translatePageAnnotations(page, -rect.x, -rect.y);
      page.setMediaBox(0, 0, rect.width, rect.height);
      page.setCropBox(0, 0, rect.width, rect.height);
      page.setBleedBox(0, 0, rect.width, rect.height);
      page.setTrimBox(0, 0, rect.width, rect.height);
      page.setArtBox(0, 0, rect.width, rect.height);
      page.resetPosition();
    }

    return {
      bytes: new Uint8Array(await pdf.save(SAVE_OPTIONS)),
      cropBounds,
    };
  }

  async extractText(bytes: Uint8Array, pageIndex?: number): Promise<{ items: TextItem[]; links: ImportedLinkAnnotation[] }> {
    const pdfjs = await this.getPdfJs();
    const pdf = await pdfjs.getDocument({ data: bytes.slice(), ...PDF_JS_OPTIONS }).promise;
    const items: TextItem[] = [];
    const links: ImportedLinkAnnotation[] = [];

    try {
      const pageIndexes =
        pageIndex === undefined ? Array.from({ length: pdf.numPages }, (_, index) => index) : [pageIndex];

      for (const currentPageIndex of pageIndexes) {
        const page = await pdf.getPage(currentPageIndex + 1);
        // Surface existing /Link annotations as editable overlays. Failures here
        // (malformed annotation dictionaries) must not break text extraction.
        try {
          const annotations = (await page.getAnnotations()) as Array<Record<string, unknown>>;
          for (const annotation of annotations) {
            if (annotation.subtype !== "Link") continue;
            const rectArray = Array.isArray(annotation.rect) ? (annotation.rect as number[]) : undefined;
            if (!rectArray || rectArray.length < 4) continue;
            const target = await resolveLinkAnnotationTarget(pdf as unknown as PdfJsDestinationResolver, annotation);
            if (!target) continue;
            links.push({
              pageIndex: currentPageIndex,
              // PDF.js annotation rects are [x1, y1, x2, y2] in PDF user space
              // (bottom-left origin, unrotated), matching our PdfRect space.
              rect: {
                x: Math.min(rectArray[0], rectArray[2]),
                y: Math.min(rectArray[1], rectArray[3]),
                width: Math.abs(rectArray[2] - rectArray[0]),
                height: Math.abs(rectArray[3] - rectArray[1]),
              },
              target,
              annotationRef: typeof annotation.id === "string" ? annotation.id : undefined,
            });
          }
        } catch {
          // Annotations unavailable for this page: links simply are not imported.
        }
        const textContent = await page.getTextContent();
        const styles = textContent.styles as Record<string, Record<string, unknown>>;
        const shared = page.commonObjs as unknown as PdfCommonObjs;
        // Font objects are document-wide. Once earlier pages' operator lists
        // loaded every font this page's text uses, loading this page's
        // operators again changes nothing extraction reads, and on a long
        // document it was about a third of the time.
        const pageFonts = new Set(
          (textContent.items as Array<Record<string, unknown>>)
            .map((item) => item.fontName)
            .filter((name): name is string => typeof name === "string"),
        );
        let commonObjs: PdfCommonObjs | null = null;
        if ([...pageFonts].every((name) => typeof shared.has === "function" && shared.has(name))) {
          commonObjs = shared;
        } else {
          try {
            await page.getOperatorList();
            commonObjs = shared;
          } catch {
            commonObjs = null;
          }
        }
        const fontMetaCache = new Map<string, PdfFontMeta | undefined>();
        for (const item of textContent.items as Array<Record<string, unknown>>) {
          if (!("str" in item) || !String(item.str).trim()) continue;
          const str = String(item.str);
          const transform = Array.isArray(item.transform) ? (item.transform as number[]) : [1, 0, 0, 12, 0, 0];
          const x = transform[4] ?? 0;
          const y = transform[5] ?? 0;
          const fontSize = Math.hypot(transform[2], transform[3]) || Math.abs(transform[0]) || 12;
          const subsetFontName = typeof item.fontName === "string" ? item.fontName : undefined;
          const style = subsetFontName ? styles[subsetFontName] : undefined;
          const cssFontFamily = typeof style?.fontFamily === "string" ? style.fontFamily : undefined;
          const fontMeta = readPdfFontMeta(commonObjs, subsetFontName, fontMetaCache);
          const realFontName = fontMeta?.name ? cleanPdfFontName(fontMeta.name) : undefined;
          const fontName = realFontName || subsetFontName;
          const styleDescriptor = [fontName, cssFontFamily].filter(Boolean).join(" ");
          const nameWeight = inferFontWeight(styleDescriptor) ?? 400;
          const fontWeight = nameWeight === 400 && fontMeta?.bold ? 700 : nameWeight;
          const italic = inferItalic(styleDescriptor) || Boolean(fontMeta?.italic);
          items.push({
            str,
            pageIndex: currentPageIndex,
            rect: {
              x,
              y,
              width: typeof item.width === "number" ? item.width : str.length * fontSize * 0.5,
              height: typeof item.height === "number" ? item.height : fontSize,
            },
            fontName,
            cssFontFamily,
            fontSize,
            fontWeight,
            italic,
          });
        }
      }
    } finally {
      void pdf.destroy().catch(() => undefined);
    }

    return { items: collapseSupersededPaintRuns(items), links };
  }

  async getPageSizes(bytes: Uint8Array) {
    const pdf = await PDFDocument.load(bytes);
    // PDF.js renders the CropBox when one exists. Keep every stage-space
    // coordinate, including crop-selection fractions, in that same visible
    // coordinate system instead of exposing the potentially larger MediaBox.
    return pdf.getPages().map((page) => {
      const { width, height } = page.getCropBox();
      return { width, height };
    });
  }

  async savePdf(
    originalBytes: Uint8Array,
    operations: EditOperation[],
    options?: SavePdfOptions,
  ) {
    const pdf = await PDFDocument.load(originalBytes);
    const pages = pdf.getPages();

    // Imported link annotations are re-emitted from their (possibly edited)
    // operations by writeLink; removing the originals here keeps the exported
    // page from carrying two live copies of the same link — and lets a deleted
    // imported link actually disappear.
    const suppressed = new Set(
      (options?.suppressLinkAnnotationIds ?? [])
        .map(refKeyFromPdfJsId)
        .filter((key): key is string => key !== null),
    );
    if (suppressed.size > 0) {
      for (const page of pages) {
        const annotations = page.node.Annots();
        if (!annotations) continue;
        const kept = annotations
          .asArray()
          .filter((entry) => !(entry instanceof PDFRef && suppressed.has(`${entry.objectNumber}:${entry.generationNumber}`)));
        if (kept.length !== annotations.size()) {
          page.node.set(PDFName.of("Annots"), pdf.context.obj(kept));
        }
      }
    }
    const embeddedFonts = new Map<string, PDFFont>();

    const getFont = async (
      fontFamily?: string,
      style?: { bold?: boolean; italic?: boolean; fontWeight?: number; fontStyle?: "normal" | "italic" },
    ) => {
      const key = resolvePdfFont(fontFamily, style);
      if (!embeddedFonts.has(key)) {
        embeddedFonts.set(key, await pdf.embedFont(key));
      }
      return embeddedFonts.get(key)!;
    };

    let fontkitRegistered = false;
    let fallbackFontPromise: Promise<PDFFont> | null = null;
    const getFallbackFont = async (text: string): Promise<PDFFont | null> => {
      if (!(await fallbackFontCovers(text))) return null;
      if (!fontkitRegistered) {
        pdf.registerFontkit(fontkit);
        fontkitRegistered = true;
      }
      fallbackFontPromise ??= loadFallbackFontBytes().then((bytes) => pdf.embedFont(bytes, { subset: true }));
      return fallbackFontPromise;
    };
    const ctx: WriterContext = { getFont, getFallbackFont };

    for (const operation of operations) {
      const page = pages[operation.pageIndex];
      if (!page) continue;
      const opacity = operation.opacity ?? 1;

      // One failing operation (e.g. characters the resolved font cannot
      // encode) must not abort the whole export; it is reported and skipped.
      try {
        switch (operation.type) {
          case "whiteout":
            writeWhiteoutMask(page, operation.rect, operation.color, opacity);
            break;
          case "redaction":
            await writeRedaction(page, operation, ctx);
            break;
          case "text":
            await writeText(page, operation, opacity, ctx);
            break;
          case "annotation":
            await writeAnnotation(page, operation, opacity, ctx);
            break;
          case "shape":
            writeShape(page, operation, opacity);
            break;
          case "ink":
            writeInk(page, operation, opacity);
            break;
          case "image":
            await writeImage(pdf, page, operation, opacity);
            break;
          case "stamp":
            await writeStamp(page, operation, opacity, ctx);
            break;
          case "form-mark":
            writeFormMark(page, operation, opacity);
            break;
          case "link":
            writeLink(pdf, page, operation);
            break;
          /* v8 ignore next 4 -- exhaustiveness guard: the EditOperation union has no member left unhandled above, so this branch is unreachable at runtime and only guards against a future variant being missed at compile time */
          default: {
            const exhaustive: never = operation;
            void exhaustive;
          }
        }
      } catch (error) {
        // The failure isn't always an encoding problem (image decode errors,
        // pdf-lib internal issues, etc. can throw here too) — log the real
        // cause for diagnosability rather than letting the caller guess it.
        console.error(`savePdf: skipping operation ${operation.id} (${operation.type})`, error);
        options?.onOperationError?.(operation, error);
      }
    }

    return pdf.save(SAVE_OPTIONS);
  }
}

export const pdfEngine = new PdfEngine();
