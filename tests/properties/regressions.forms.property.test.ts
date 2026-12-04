// Reused embedded fonts on export, as a property run against real pdf-lib
// documents and real font programs.
import fontkit from "@pdf-lib/fontkit";
import fc from "fast-check";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pdfEngine } from "../../src/engine/pdfEngine";
import type { DocumentFonts, TextOperation } from "../../src/types/editor";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("embedded-glyph-guard 0cb46cb", () => {
  type Fontkit = { hasGlyphForCodePoint(codePoint: number): boolean };
  const LIBERATION_SANS = new Uint8Array(readFileSync("node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf"));
  // An icon font without ASCII letter glyphs (the fixture tests/pdfEngineSave.test.ts uses).
  const iconDir = "node_modules/playwright-core/lib/vite/traceViewer";
  const iconFile = readdirSync(iconDir).find((name) => /^codicon.*\.ttf$/i.test(name));
  if (!iconFile) throw new Error("codicon font fixture not found");
  const GLYPH_LIMITED = new Uint8Array(readFileSync(join(iconDir, iconFile)));
  const fonts = [
    { bytes: LIBERATION_SANS, glyphs: fontkit.create(LIBERATION_SANS as Buffer) as unknown as Fontkit },
    { bytes: GLYPH_LIMITED, glyphs: fontkit.create(GLYPH_LIMITED as Buffer) as unknown as Fontkit },
  ];
  const winAnsi = "abcXYZ019 .,:;!?-_()$€£é";
  // Text mixing glyphs both fonts have, one has, and neither has (the last are also outside
  // WinAnsi, so the fallback cannot draw them), plus line breaks and tabs, which are never
  // drawn as glyphs. On main a line break or tab alone blocked reusing the font; fixed.
  const text = fc.string({ unit: fc.constantFrom(...winAnsi, "中", "🙂", "\n", "\t"), minLength: 1, maxLength: 12 });
  const drawn = (value: string) => value.replace(/\r\n|[\n\f\r]/g, "").replace(/\t/g, "    ");
  const isWinAnsi = (value: string) => [...drawn(value)].every((character) => winAnsi.includes(character));

  it("export reuses the document's font exactly when it has a glyph for every character, and otherwise still succeeds", async () => {
    const base = await PDFDocument.create();
    base.addPage([612, 792]);
    const original = new Uint8Array(await base.save());
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(0, 1), text, async (fontIndex, value) => {
        const font = fonts[fontIndex];
        const documentFonts: DocumentFonts = { doc: { key: "doc", bytes: font.bytes } };
        const operation: TextOperation = {
          id: "t", type: "text", pageIndex: 0, rect: { x: 40, y: 400, width: 200, height: 30 }, text: value,
          fontFamily: "Helvetica", embeddedFontKey: "doc", fontSize: 14, color: "#000000", align: "left", createdAt: 1,
        };
        const embedFont = vi.spyOn(PDFDocument.prototype, "embedFont");
        try {
          const skipped: string[] = [];
          const out = await pdfEngine.savePdf(original, [operation], documentFonts, {
            onOperationError: (failed) => skipped.push(failed.id),
          });
          const covered = [...drawn(value)].every((character) => font.glyphs.hasGlyphForCodePoint(character.codePointAt(0)!));
          const reused = embedFont.mock.calls.some(([source]) => source instanceof Uint8Array);
          expect(reused).toBe(covered);
          if (covered || isWinAnsi(value)) expect(skipped).toEqual([]);
          expect((await PDFDocument.load(out)).getPageCount()).toBe(1);
        } finally {
          embedFont.mockRestore();
        }
      }),
      { numRuns: 40 },
    );
  });
});
