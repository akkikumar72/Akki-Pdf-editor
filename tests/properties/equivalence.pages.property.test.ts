// Page insert/delete/rotate derive the next revision's text from the previous
// extraction instead of re-reading the document. This checks that derivation
// against a real PDF.js re-extraction of the edited bytes.
import fc from "fast-check";
import fontkit from "@pdf-lib/fontkit";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: new URL("../../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs", import.meta.url).href,
}));
// With `on`, every page loads its operator list as the original extraction did.
const forceOperatorLists = vi.hoisted(() => ({ on: false }));
vi.mock("pdfjs-dist", async () => {
  const legacy = await import("pdfjs-dist/legacy/build/pdf.mjs");
  type Page = { getTextContent: (...args: unknown[]) => Promise<unknown>; getOperatorList: () => Promise<unknown> };
  type Pdf = { getPage: (pageNumber: number) => Promise<Page> };
  return {
    ...legacy,
    getDocument: (...args: Parameters<typeof legacy.getDocument>) => {
      const task = legacy.getDocument(...args);
      if (!forceOperatorLists.on) return task;
      const promise = task.promise.then((pdf) => {
        const proxy = pdf as unknown as Pdf;
        const getPage = proxy.getPage.bind(proxy);
        proxy.getPage = async (pageNumber) => {
          const page = await getPage(pageNumber);
          const getTextContent = page.getTextContent.bind(page);
          page.getTextContent = async (...rest) => {
            const content = await getTextContent(...rest);
            await page.getOperatorList();
            return content;
          };
          return page;
        };
        return pdf;
      });
      return { promise };
    },
  };
});

import { PdfEngine } from "../../src/engine/pdfEngine";
import {
  carryOverFontKeys,
  extractedContentAfterDelete,
  extractedContentAfterInsert,
  type ExtractedContent,
} from "../../src/editor/pageOperations";

const engine = new PdfEngine();
const LIBERATION_SANS = new Uint8Array(readFileSync("node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf"));
const words = ["Invoice", "total", "Amount", "due", "2026", "Akkivo"];

const pageSpec = fc.record({
  lines: fc.array(
    fc.record({ word: fc.constantFrom(...words), x: fc.integer({ min: 20, max: 400 }), y: fc.integer({ min: 40, max: 740 }), size: fc.integer({ min: 8, max: 24 }), font: fc.nat(3) }),
    { maxLength: 6 },
  ),
  links: fc.array(fc.integer({ min: 0, max: 500 }), { maxLength: 2 }),
});
const edit = fc.oneof(
  fc.record({ kind: fc.constant("rotate" as const), at: fc.nat(8) }),
  fc.record({ kind: fc.constant("insert" as const), at: fc.nat(8) }),
  fc.record({ kind: fc.constant("delete" as const), at: fc.nat(8) }),
);

async function buildPdf(pages: Array<{ lines: Array<{ word: string; x: number; y: number; size: number; font: number }>; links: number[] }>) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const fonts = [
    await pdf.embedFont(StandardFonts.Helvetica),
    await pdf.embedFont(StandardFonts.TimesRoman),
    await pdf.embedFont(StandardFonts.Courier),
    await pdf.embedFont(LIBERATION_SANS, { subset: false }),
  ];
  for (const { lines, links } of pages) {
    const page = pdf.addPage([612, 792]);
    for (const line of lines) page.drawText(line.word, { x: line.x, y: line.y, size: line.size, font: fonts[line.font] });
    if (links.length) {
      const annots = links.map((x) =>
        pdf.context.register(pdf.context.obj({
          Type: "Annot", Subtype: "Link", Rect: [x, 100, x + 60, 120], Border: [0, 0, 0],
          A: { Type: "Action", S: "URI", URI: PDFString.of(`https://example.com/${x}`) },
        })),
      );
      page.node.set(PDFName.of("Annots"), pdf.context.obj(annots));
    }
  }
  return new Uint8Array(await pdf.save());
}

/** Everything extraction reports except PDF.js's per-load font names. */
function comparable(content: ExtractedContent) {
  const loadName = /^g_d\d+_f\d+$/;
  return {
    items: content.items.map(({ fontKey: _key, fontName, ...rest }) => ({ ...rest, fontName: fontName && loadName.test(fontName) ? "(per-load)" : fontName })),
    fontPrograms: Object.values(content.fonts).map((info) => info.bytes?.byteLength ?? 0).sort((a, b) => a - b),
    links: content.links,
  };
}

describe("EQ-5 page edits ≡ re-extracting the edited document with PDF.js", () => {
  it("derived text, fonts and links equal a fresh extraction after every rotate, insert and delete", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(pageSpec, { minLength: 1, maxLength: 4 }), fc.array(edit, { minLength: 1, maxLength: 4 }), async (pages, edits) => {
        let bytes = await buildPdf(pages);
        let derived = await engine.extractTextAndFonts(bytes);
        let pageCount = pages.length;
        for (const step of edits) {
          const at = step.at % pageCount;
          if (step.kind === "rotate") {
            bytes = await engine.rotatePage(bytes, at);
          } else if (step.kind === "insert") {
            bytes = await engine.insertBlankPage(bytes, at);
            derived = extractedContentAfterInsert(derived, at + 1);
            pageCount += 1;
          } else {
            if (pageCount === 1) continue;
            bytes = await engine.deletePage(bytes, at);
            derived = extractedContentAfterDelete(derived, at);
            pageCount -= 1;
          }
          const fresh = await engine.extractTextAndFonts(bytes);
          expect(comparable(derived)).toEqual(comparable(fresh));
          // A full re-read can always be mapped back onto the keys already in use.
          const carried = carryOverFontKeys(derived.fonts, fresh);
          const keysInUse = new Set(Object.keys(derived.fonts));
          for (const info of Object.values(carried.fonts)) if (info.bytes) expect(keysInUse.has(info.key)).toBe(true);
        }
      }),
      { numRuns: 15 },
    );
  }, 120_000);
});

describe("EQ-6 skipping operator lists for already-loaded fonts ≡ loading every page's", () => {
  it("extracts exactly the same text, font names, font programs and links", async () => {
    // PDF.js names fonts per loaded document (g_d12_f1); compare without that prefix.
    const perLoad = (content: ExtractedContent) =>
      JSON.parse(JSON.stringify(content, (key, value) => (value instanceof Uint8Array ? `bytes:${value.byteLength}` : value)).replace(/g_d\d+_/g, "g_"));
    await fc.assert(
      fc.asyncProperty(fc.array(pageSpec, { minLength: 1, maxLength: 5 }), async (pages) => {
        const bytes = await buildPdf(pages);
        const skipping = await engine.extractTextAndFonts(bytes);
        forceOperatorLists.on = true;
        try {
          const loadingAll = await engine.extractTextAndFonts(bytes);
          expect(perLoad(skipping)).toEqual(perLoad(loadingAll));
        } finally {
          forceOperatorLists.on = false;
        }
      }),
      { numRuns: 20 },
    );
  }, 120_000);
});
