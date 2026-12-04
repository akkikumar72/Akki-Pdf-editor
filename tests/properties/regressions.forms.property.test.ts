// Interactive form fields and reused embedded fonts on export, as properties
// run against real pdf-lib documents and real font programs.
import fontkit from "@pdf-lib/fontkit";
import fc from "fast-check";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, PDFRadioGroup } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sanitizeFormFieldName } from "../../src/editor/formField";
import { writeInteractiveFormField } from "../../src/engine/formFieldWriter";
import { pdfEngine } from "../../src/engine/pdfEngine";
import type { DocumentFonts, FormFieldOperation, TextOperation } from "../../src/types/editor";
import { record } from "./arbitraries";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("radio-group-merge 765b56d", () => {
  // Names chosen to collide: after sanitization ("a b" / "a.b" / " a_b " → "a_b"),
  // with numbered suffixes the allocator itself mints ("a_2", "a_2_2"), and with
  // the empty-name fallbacks ("" / "..." → "radio" / "radio_group").
  const names = ["a b", "a_b", "a.b", "a  b", " a_b ", "a", "a_2", "a_2_2", "b", "radio", "radio_group", "...", "", "Ünï cödé", "x.y.z"];
  type FieldSpec = { kind: "radio" | "text"; group?: string; name: string };
  const fieldSpec: fc.Arbitrary<FieldSpec> = fc.oneof(
    { weight: 3, arbitrary: record({ kind: fc.constant("radio" as const), group: fc.option(fc.constantFrom(...names), { nil: undefined }), name: fc.constantFrom(...names) }) },
    { weight: 1, arbitrary: record({ kind: fc.constant("text" as const), name: fc.constantFrom(...names) }) },
  );
  /** The group a radio asks for: its sanitized group name, else its sanitized field name. */
  const requestedGroup = (spec: FieldSpec) =>
    spec.group ? sanitizeFormFieldName(spec.group, "radio_group") : sanitizeFormFieldName(spec.name, "radio");

  it("radios asking for the same group share one radio field; different groups never share one, whatever else is on the form", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fieldSpec, { minLength: 1, maxLength: 10 }), async (specs) => {
        const pdf = await PDFDocument.create();
        const page = pdf.addPage([612, 792]);
        const radios: Array<{ group: string; fieldName: string; exportValue: string }> = [];
        for (const [index, spec] of specs.entries()) {
          const operation: FormFieldOperation = {
            id: `field-${index}`,
            type: "form-field",
            kind: spec.kind,
            name: spec.name,
            groupName: spec.group,
            exportValue: spec.kind === "radio" ? `Choice${index}` : undefined,
            pageIndex: 0,
            rect: { x: 20 + (index % 5) * 110, y: 700 - Math.floor(index / 5) * 40, width: 24, height: 24 },
            createdAt: index,
          };
          const result = await writeInteractiveFormField(pdf, page, operation);
          if (spec.kind === "radio") radios.push({ group: requestedGroup(spec), fieldName: result.fieldName, exportValue: `Choice${index}` });
        }

        for (const left of radios) {
          for (const right of radios) expect(left.fieldName === right.fieldName).toBe(left.group === right.group);
        }
        const fieldNames = pdf.getForm().getFields().map((field) => field.getName());
        expect(new Set(fieldNames).size).toBe(fieldNames.length);

        // The merge survives a save: each group reloads with exactly its own choices, in order.
        const reloaded = await PDFDocument.load(await pdf.save());
        for (const fieldName of new Set(radios.map((radio) => radio.fieldName))) {
          const field = reloaded.getForm().getField(fieldName);
          expect(field).toBeInstanceOf(PDFRadioGroup);
          expect((field as PDFRadioGroup).getOptions()).toEqual(
            radios.filter((radio) => radio.fieldName === fieldName).map((radio) => radio.exportValue),
          );
        }
      }),
      { numRuns: 40 },
    );
  });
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
