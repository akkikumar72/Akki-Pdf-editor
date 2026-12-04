// Frozen copies of the original all-pairs implementations (main @ 93b1920 and
// e9a7d80^). The page-bucketed and binary-search production versions must stay
// observationally equivalent to them.
import type { EditOperation, PdfRect, TextItem } from "../../../src/types/editor";
import { isTextRectSignificantlyCovered, replacementCoverRect } from "../../../src/utils/textSearch";

/** Original Find filter: every item against every operation. */
export function referenceIsTextItemReplaced(item: TextItem, operations: EditOperation[]): boolean {
  return operations.some((operation) => {
    if (operation.pageIndex !== item.pageIndex) return false;
    if (operation.type === "redaction") return isTextRectSignificantlyCovered(item.rect, operation.rect);
    if (operation.type !== "text") return false;
    const coverRect = replacementCoverRect(operation);
    return coverRect ? isTextRectSignificantlyCovered(item.rect, coverRect) : false;
  });
}

/** Original data-export visibility merge: every item against every cover. */
export function referenceEffectiveTextItems(textItems: TextItem[], operations: EditOperation[]): TextItem[] {
  const sourceCoverRects: Array<{ pageIndex: number; rect: PdfRect }> = [];
  const orderedCoverRects: Array<{ pageIndex: number; rect: PdfRect; operationIndex: number }> = [];
  const additions: Array<{ item: TextItem; operationIndex: number }> = [];

  operations.forEach((operation, operationIndex) => {
    if (operation.type === "whiteout" || operation.type === "redaction") {
      const cover = { pageIndex: operation.pageIndex, rect: operation.rect };
      sourceCoverRects.push(cover);
      orderedCoverRects.push({ ...cover, operationIndex });
    } else if (operation.type === "text") {
      const coverRect = replacementCoverRect(operation);
      if (coverRect) {
        const cover = { pageIndex: operation.pageIndex, rect: coverRect };
        sourceCoverRects.push(cover);
        orderedCoverRects.push({ ...cover, operationIndex });
      }
      additions.push({
        item: { str: operation.text, pageIndex: operation.pageIndex, rect: operation.rect },
        operationIndex,
      });
    }
  });

  const remaining = textItems.filter(
    (item) =>
      !sourceCoverRects.some(
        (cover) => cover.pageIndex === item.pageIndex && isTextRectSignificantlyCovered(item.rect, cover.rect),
      ),
  );
  const visibleAdditions = additions
    .filter(
      ({ item, operationIndex }) =>
        !orderedCoverRects.some(
          (cover) =>
            cover.operationIndex > operationIndex &&
            cover.pageIndex === item.pageIndex &&
            isTextRectSignificantlyCovered(item.rect, cover.rect),
        ),
    )
    .map(({ item }) => item);

  return [...remaining, ...visibleAdditions];
}

/** Original O(n²) export row grouping: first row whose head is within tolerance. */
export function referenceGroupRows(textItems: TextItem[]) {
  const sorted = [...textItems].sort((a, b) => a.pageIndex - b.pageIndex || b.rect.y - a.rect.y || a.rect.x - b.rect.x);
  const rows: TextItem[][] = [];
  for (const item of sorted) {
    const row = rows.find((candidate) =>
      candidate[0]?.pageIndex === item.pageIndex &&
      Math.abs(candidate[0].rect.y - item.rect.y) <= Math.max(4, item.rect.height * 0.6),
    );
    if (row) row.push(item);
    else rows.push([item]);
  }
  return rows.map((row) => row.sort((a, b) => a.rect.x - b.rect.x));
}
