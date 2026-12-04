// Every fixed data-export and Find bug, restated as a property over all inputs.
// Each `describe` names the bug and the commit(s) that fixed it; see
// docs/property-tests.md for the full catalogue.
import fc from "fast-check";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { ExportPipeline } from "../../src/engine/exportPipeline";
import type { PdfRect, TextItem, TextOperation, WhiteoutOperation } from "../../src/types/editor";
import {
  findMatches,
  isTextRectSignificantlyCovered,
  replaceAllOccurrences,
  replacementCoverRect,
  searchableTextItems,
} from "../../src/utils/textSearch";
import { positive, rect, textOperation } from "./arbitraries";

const pipeline = new ExportPipeline();
const FORMULA_PATTERN = /^[\t\r\n]|^\s*[=+\-@]/;

/** RFC 4180 reader for the exporter's always-quoted cells. */
function parseCsv(csv: string): string[][] {
  const rows: string[][] = [[]];
  let index = 0;
  while (index < csv.length) {
    expect(csv[index]).toBe('"');
    index += 1;
    let cell = "";
    while (true) {
      if (csv[index] === '"' && csv[index + 1] === '"') {
        cell += '"';
        index += 2;
      } else if (csv[index] === '"') {
        index += 1;
        break;
      } else {
        cell += csv[index];
        index += 1;
      }
    }
    rows[rows.length - 1].push(cell);
    if (csv[index] === ",") index += 1;
    else if (csv[index] === "\n") {
      rows.push([]);
      index += 1;
    }
  }
  return rows;
}

function xlsxCells(bytes: Uint8Array): string[] {
  const sheet = strFromU8(unzipSync(bytes)["xl/worksheets/sheet1.xml"]);
  return [...sheet.matchAll(/<t xml:space="preserve">([\s\S]*?)<\/t>/g)].map(([, text]) =>
    text
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&"),
  );
}

const cellText = fc.oneof(
  fc.string({ maxLength: 12 }),
  fc
    .tuple(fc.constantFrom("", " ", "  ", "\t", "\n", "\r", "\u00a0"), fc.constantFrom("=", "+", "-", "@", "a"), fc.string({ maxLength: 8 }))
    .map(([space, lead, rest]) => `${space}${lead}${rest}`),
);

const lineItem = (str: string, x: number): TextItem => ({
  str,
  pageIndex: 0,
  rect: { x, y: 700, width: 40, height: 12 },
});

describe("csv-formula-basic f1e7d6b, csv-formula-lf 755d07e, csv-formula-ws e9a7d80", () => {
  it("CSV quotes exactly the cells a spreadsheet could evaluate, and keeps every other cell verbatim", () => {
    fc.assert(
      fc.property(fc.array(cellText, { minLength: 1, maxLength: 6 }), (cells) => {
        const items = cells.map((cell, index) => lineItem(cell, index * 60));
        const [row] = parseCsv(pipeline.toCsv(items, []));
        expect(row).toEqual(cells.map((cell) => (FORMULA_PATTERN.test(cell) ? `'${cell}` : cell)));
      }),
    );
  });

  it("XLSX applies the same neutralization to its inline strings", () => {
    fc.assert(
      fc.property(fc.array(cellText, { minLength: 1, maxLength: 4 }), (cells) => {
        const items = cells.map((cell, index) => lineItem(cell, index * 60));
        expect(xlsxCells(pipeline.toXlsxBytes(items, []))).toEqual(
          cells.map((cell) => (FORMULA_PATTERN.test(cell) ? `'${cell}` : cell)),
        );
      }),
      { numRuns: 60 },
    );
  });
});

describe("export-edit-aware 2dafdba", () => {
  it("a replacement that covers a source run exports its own text, never the stale original", () => {
    fc.assert(
      fc.property(rect, fc.nat(1000), fc.nat(1000), (sourceRect, a, b) => {
        const source: TextItem = { str: `SRC${a}`, pageIndex: 0, rect: sourceRect };
        const replacement: TextOperation = {
          id: "t",
          type: "text",
          pageIndex: 0,
          rect: sourceRect,
          text: `NEW${b}`,
          fontFamily: "Helvetica",
          fontSize: 12,
          color: "#000",
          align: "left",
          createdAt: 1,
          sourceCoverRect: sourceRect,
        };
        const text = pipeline.toText([source], [replacement]);
        expect(text).toContain(`NEW${b}`);
        expect(text).not.toContain(`SRC${a}`);
      }),
    );
  });
});

describe("export-zero-area 2dafdba", () => {
  it("a text run with no area is never counted as covered (no divide-by-zero)", () => {
    fc.assert(
      fc.property(rect, rect, fc.boolean(), (item, cover, zeroWidth) => {
        const degenerate = zeroWidth ? { ...item, width: 0 } : { ...item, height: 0 };
        expect(isTextRectSignificantlyCovered(degenerate, cover)).toBe(false);
      }),
    );
  });
});

describe("manual-whiteout-leak e9a7d80", () => {
  it("a whiteout text op without a source rect hides the originals under its own rect from exports and Find", () => {
    fc.assert(
      fc.property(textOperation, fc.nat(1000), (generated, n) => {
        const operation: TextOperation = { ...generated, pageIndex: 0, whiteout: true, sourceCoverRect: undefined, text: "" };
        expect(replacementCoverRect(operation)).toEqual(operation.rect);
        const hidden: TextItem = { str: `HIDDEN${n}`, pageIndex: 0, rect: operation.rect };
        expect(pipeline.toText([hidden], [operation])).not.toContain(`HIDDEN${n}`);
        expect(searchableTextItems([hidden], [operation])).toEqual([]);
      }),
    );
  });
});

describe("later-cover-hides-added c899419", () => {
  it("added text is hidden by a later whiteout over it and kept when the whiteout came first", () => {
    fc.assert(
      fc.property(rect, fc.nat(1000), fc.boolean(), (area, n, coverIsLater) => {
        const added: TextOperation = {
          id: "t",
          type: "text",
          pageIndex: 0,
          rect: area,
          text: `ADDED${n}`,
          fontFamily: "Helvetica",
          fontSize: 12,
          color: "#000",
          align: "left",
          createdAt: 1,
        };
        const cover: WhiteoutOperation = { id: "w", type: "whiteout", pageIndex: 0, rect: area, color: "#fff", createdAt: 2 };
        const text = pipeline.toText([], coverIsLater ? [added, cover] : [cover, added]);
        expect(text.includes(`ADDED${n}`)).toBe(!coverIsLater);
      }),
    );
  });
});

describe("find-narrow-cover c899419", () => {
  const inside = (outer: PdfRect) =>
    fc
      .tuple(fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }))
      .map(([fx, fy, fw, fh]) => ({
        x: outer.x + outer.width * fx * (1 - fw),
        y: outer.y + outer.height * fy * (1 - fh),
        width: outer.width * fw,
        height: outer.height * fh,
      }));

  it("a cover smaller than half of the run never hides it", () => {
    fc.assert(
      fc.property(rect.chain((item) => fc.tuple(fc.constant(item), inside(item))), ([item, cover]) => {
        fc.pre(cover.width * cover.height < 0.49 * item.width * item.height);
        expect(isTextRectSignificantlyCovered(item, cover)).toBe(false);
      }),
    );
  });

  it("growing a cover never un-hides a run", () => {
    fc.assert(
      fc.property(rect, rect, positive, positive, (item, cover, grow, shift) => {
        const bigger = { x: cover.x - shift, y: cover.y - shift, width: cover.width + shift + grow, height: cover.height + shift + grow };
        if (isTextRectSignificantlyCovered(item, cover)) expect(isTextRectSignificantlyCovered(item, bigger)).toBe(true);
      }),
    );
  });
});

describe("find-case-fold e9a7d80 (Turkish İ)", () => {
  const tricky = fc.string({
    unit: fc.constantFrom("İ", "i", "I", "ı", "ß", "ẞ", "Σ", "σ", "ς", "ﬃ", "a", "A", " ", "é", "É", "😀"),
    maxLength: 12,
  });
  const fold = (value: string) => [...value].map((char) => (char.toLowerCase().length === char.length ? char.toLowerCase() : char)).join("");

  it("every match is an in-bounds slice of the original string that folds to the query", () => {
    fc.assert(
      fc.property(tricky, tricky.filter((query) => query.length > 0), fc.boolean(), (str, query, matchCase) => {
        const item: TextItem = { str, pageIndex: 0, rect: { x: 0, y: 0, width: 100, height: 10 } };
        for (const match of findMatches([item], query, { matchCase })) {
          expect(0 <= match.startIndex && match.startIndex < match.endIndex && match.endIndex <= str.length).toBe(true);
          expect(match.endIndex - match.startIndex).toBe(query.length);
          const slice = str.slice(match.startIndex, match.endIndex);
          expect(matchCase ? slice : fold(slice)).toBe(matchCase ? query : fold(query));
        }
      }),
    );
  });

  it("Replace All changes the length by exactly (|replacement| - |query|) per match", () => {
    fc.assert(
      fc.property(tricky, tricky.filter((query) => query.length > 0), fc.string({ maxLength: 4 }), fc.boolean(), (str, query, replacement, matchCase) => {
        const item: TextItem = { str, pageIndex: 0, rect: { x: 0, y: 0, width: 100, height: 10 } };
        const count = findMatches([item], query, { matchCase }).length;
        expect(replaceAllOccurrences(str, query, replacement, { matchCase }).length).toBe(
          str.length + count * (replacement.length - query.length),
        );
      }),
    );
  });
});
