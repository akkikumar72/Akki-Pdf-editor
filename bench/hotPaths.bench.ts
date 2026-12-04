/**
 * Hot-path micro-benchmarks on synthetic documents sized like a large real PDF.
 * Run with `bun run bench`.
 */
import { bench, describe } from "vitest";
import type { EditOperation, TextItem, TextOperation, WhiteoutOperation } from "../src/types/editor";
import { collapseSupersededPaintRuns, groupEditableTextRuns } from "../src/utils/textRunGrouping";
import { referenceCollapseSupersededPaintRuns } from "../tests/properties/reference/collapseSupersededPaintRuns";
import { findMatches, searchableTextItems } from "../src/utils/textSearch";
import { referenceEffectiveTextItems, referenceIsTextItemReplaced } from "../tests/properties/reference/textVisibility";
import { collectAlignmentLines } from "../src/utils/alignmentGuides";
import { ExportPipeline } from "../src/engine/exportPipeline";
import { editReducer, initialEditState, type EditState } from "../src/state/editModel";
import { simplifyStroke } from "../src/editor/strokeSampling";

const PAGES = 200;
const LINES_PER_PAGE = 50;
const ITEMS_PER_LINE = 6;

let seed = 42;
function random() {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
}

function syntheticDocument(): TextItem[] {
  const items: TextItem[] = [];
  const words = ["Invoice", "total", "amount", "due", "2026", "Akkivo", "page", "line", "item", "price"];
  for (let pageIndex = 0; pageIndex < PAGES; pageIndex += 1) {
    for (let line = 0; line < LINES_PER_PAGE; line += 1) {
      const fontSize = 10 + (line % 3);
      const y = 760 - line * 14.5 + random() * 0.6;
      let x = 40;
      for (let index = 0; index < ITEMS_PER_LINE; index += 1) {
        const str = words[Math.floor(random() * words.length)];
        const width = str.length * fontSize * 0.5;
        items.push({ str, pageIndex, rect: { x, y, width, height: fontSize }, fontSize, fontName: "Helvetica" });
        x += width + 3 + random() * 2;
      }
    }
  }
  return items;
}

function syntheticOperations(count: number): EditOperation[] {
  const operations: EditOperation[] = [];
  for (let index = 0; index < count; index += 1) {
    const pageIndex = index % PAGES;
    const rect = { x: 40 + (index % 5) * 80, y: 100 + (index % 40) * 15, width: 80, height: 12 };
    if (index % 2 === 0) {
      const whiteout: WhiteoutOperation = { id: `w${index}`, type: "whiteout", pageIndex, rect, color: "#fff", createdAt: index };
      operations.push(whiteout);
    } else {
      const text: TextOperation = {
        id: `t${index}`,
        type: "text",
        pageIndex,
        rect,
        text: `Replacement ${index}`,
        fontFamily: "Helvetica",
        fontSize: 11,
        color: "#000",
        align: "left",
        createdAt: index,
        sourceCoverRect: rect,
        whiteout: true,
      };
      operations.push(text);
    }
  }
  return operations;
}

const documentItems = syntheticDocument();
const pageItems = documentItems.filter((item) => item.pageIndex === 0);
const denseOperations = syntheticOperations(400);
const pipeline = new ExportPipeline();

const options = { time: 1_500, iterations: 3 };
const movingIds = denseOperations.slice(0, 100).map((operation) => operation.id);
const manyOperations = syntheticOperations(2_000);
const loadedState: EditState = editReducer(initialEditState, { type: "reset", operations: manyOperations });
const groupIds = manyOperations.slice(0, 500).map((operation) => operation.id);
const strokePoints = Array.from({ length: 8_000 }, (_, index) => ({
  x: 300 + 250 * Math.cos(index / 400),
  y: 400 + 250 * Math.sin(index / 400),
}));

describe("document load", () => {
  bench("collapseSupersededPaintRuns(whole document)", () => {
    collapseSupersededPaintRuns(documentItems);
  }, options);
  bench("reference: original linear scan", () => {
    referenceCollapseSupersededPaintRuns(documentItems);
  }, { time: 0, iterations: 3 });
});

describe("canvas", () => {
  bench("groupEditableTextRuns(one page)", () => {
    groupEditableTextRuns(pageItems);
  }, options);
  bench("collectAlignmentLines(400 ops, 100 moving)", () => {
    collectAlignmentLines({
      movingIds,
      operations: denseOperations,
      textItems: pageItems,
      pageIndex: 0,
      pageWidth: 612,
      pageHeight: 792,
      scale: 1.5,
    });
  }, options);
});

describe("find & replace", () => {
  bench("findMatches(whole document)", () => {
    findMatches(documentItems, "total");
  }, options);
  bench("searchableTextItems(whole document, 400 ops)", () => {
    searchableTextItems(documentItems, denseOperations);
  }, options);
  bench("reference: all-pairs isTextItemReplaced filter", () => {
    documentItems.filter((item) => !referenceIsTextItemReplaced(item, denseOperations));
  }, options);
});

describe("data export", () => {
  bench("toCsv(whole document, 400 ops)", () => {
    pipeline.toCsv(documentItems, denseOperations);
  }, options);
  bench("toText(whole document, 400 ops)", () => {
    pipeline.toText(documentItems, denseOperations);
  }, options);
  bench("reference: toText with all-pairs visibility merge", () => {
    pipeline.toText(referenceEffectiveTextItems(documentItems, denseOperations), []);
  }, options);
});

describe("edit state", () => {
  bench("translate 500 of 2000 ops", () => {
    editReducer(loadedState, { type: "translate", ids: groupIds, dx: 1, dy: 1 });
  }, options);
  bench("remove-many 500 of 2000 ops", () => {
    editReducer(loadedState, { type: "remove-many", ids: groupIds });
  }, options);
});

describe("ink", () => {
  bench("simplifyStroke(8000-point arc)", () => {
    simplifyStroke(strokePoints);
  }, options);
});
