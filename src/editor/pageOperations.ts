import type {
  AnnotationOperation,
  EditOperation,
  ImportedLinkAnnotation,
  PdfPoint,
  PdfRect,
  TextItem,
} from "../types/editor";
import { createId } from "../utils/ids";

export type PageCropBounds = {
  pageIndex: number;
  rect: PdfRect;
};

function rectsIntersect(a: PdfRect, b: PdfRect) {
  const aRight = a.x + a.width;
  const aTop = a.y + a.height;
  const bRight = b.x + b.width;
  const bTop = b.y + b.height;
  return Math.max(a.x, b.x) < Math.min(aRight, bRight) && Math.max(a.y, b.y) < Math.min(aTop, bTop);
}

function translateRect(rect: PdfRect, dx: number, dy: number): PdfRect {
  return { ...rect, x: rect.x + dx, y: rect.y + dy };
}

function pointInRect(point: PdfPoint, rect: PdfRect) {
  return point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height;
}

function segmentIntersectsRect(start: PdfPoint, end: PdfPoint, rect: PdfRect) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  let near = 0;
  let far = 1;
  for (const [direction, distance] of [
    [-dx, start.x - rect.x],
    [dx, rect.x + rect.width - start.x],
    [-dy, start.y - rect.y],
    [dy, rect.y + rect.height - start.y],
  ]) {
    if (direction === 0) {
      if (distance < 0) return false;
      continue;
    }
    const ratio = distance / direction;
    if (direction < 0) near = Math.max(near, ratio);
    else far = Math.min(far, ratio);
    if (near > far) return false;
  }
  return true;
}

function calloutLeaderIntersectsRect(operation: AnnotationOperation, rect: PdfRect) {
  if (operation.kind !== "callout") return false;
  const anchor = operation.anchor ?? { x: operation.rect.x - 48, y: operation.rect.y + operation.rect.height / 2 };
  const edge = anchor.x <= operation.rect.x
    ? { x: operation.rect.x, y: operation.rect.y + operation.rect.height / 2 }
    : { x: operation.rect.x + operation.rect.width, y: operation.rect.y + operation.rect.height / 2 };
  const points = [anchor, operation.elbow, edge].filter((point): point is PdfPoint => Boolean(point));
  return points.some((point) => pointInRect(point, rect)) || points.slice(1).some((point, index) => segmentIntersectsRect(points[index], point, rect));
}

/**
 * Renumbers every page reference an operation holds: the page it sits on and,
 * for an internal link, the page it jumps to. `remap` returns the new index,
 * or null when that page no longer exists.
 */
function remapPageReferences(operations: EditOperation[], remap: (pageIndex: number) => number | null): EditOperation[] {
  return operations.flatMap((operation) => {
    const pageIndex = remap(operation.pageIndex);
    if (pageIndex === null) return [];
    if (operation.type === "link" && operation.target.kind === "page") {
      const targetIndex = remap(operation.target.pageIndex);
      // A link to a deleted page has nowhere left to go.
      if (targetIndex === null) return [];
      if (pageIndex === operation.pageIndex && targetIndex === operation.target.pageIndex) return [operation];
      return [{ ...operation, pageIndex, target: { kind: "page" as const, pageIndex: targetIndex } }];
    }
    return [pageIndex === operation.pageIndex ? operation : { ...operation, pageIndex }];
  });
}

const afterInsert = (insertedPageIndex: number) => (pageIndex: number) =>
  pageIndex >= insertedPageIndex ? pageIndex + 1 : pageIndex;

const afterDelete = (deletedPageIndex: number) => (pageIndex: number) => {
  if (pageIndex === deletedPageIndex) return null;
  return pageIndex > deletedPageIndex ? pageIndex - 1 : pageIndex;
};

export function shiftOperationsForInsertedPage(operations: EditOperation[], insertedPageIndex: number) {
  return remapPageReferences(operations, afterInsert(insertedPageIndex));
}

export function shiftOperationsForDeletedPage(operations: EditOperation[], deletedPageIndex: number) {
  return remapPageReferences(operations, afterDelete(deletedPageIndex));
}

/**
 * Where page `pageIndex` ends up after moving page `fromIndex` to `toIndex`:
 * the moved page lands on `toIndex` and the pages it passed shift one place
 * towards where it came from. A bijection on the document's page indexes.
 */
export function movePageIndex(pageIndex: number, fromIndex: number, toIndex: number): number {
  if (fromIndex === toIndex) return pageIndex;
  if (pageIndex === fromIndex) return toIndex;
  if (fromIndex < toIndex && pageIndex > fromIndex && pageIndex <= toIndex) return pageIndex - 1;
  if (fromIndex > toIndex && pageIndex >= toIndex && pageIndex < fromIndex) return pageIndex + 1;
  return pageIndex;
}

export function shiftOperationsForMovedPage(operations: EditOperation[], fromIndex: number, toIndex: number) {
  if (fromIndex === toIndex) return operations;
  return remapPageReferences(operations, (index) => movePageIndex(index, fromIndex, toIndex));
}

/**
 * Overlays after duplicating page `sourcePageIndex`: every page reference past
 * the source shifts up by one, and the source page's overlays are copied onto
 * the duplicate with fresh ids, so editing one copy leaves the other alone.
 */
export function shiftOperationsForDuplicatedPage(operations: EditOperation[], sourcePageIndex: number): EditOperation[] {
  const duplicateIndex = sourcePageIndex + 1;
  const shifted = remapPageReferences(operations, afterInsert(duplicateIndex));
  const createdAt = Date.now();
  const copies = shifted
    .filter((operation) => operation.pageIndex === sourcePageIndex)
    .map((operation): EditOperation => ({
      ...operation,
      id: createId(operation.type),
      pageIndex: duplicateIndex,
      createdAt,
    }));
  return [...shifted, ...copies];
}

export function reorderPageSizes<T>(sizes: T[], fromIndex: number, toIndex: number): T[] {
  const reordered = sizes.slice();
  if (fromIndex === toIndex) return reordered;
  const [moved] = reordered.splice(fromIndex, 1);
  reordered.splice(toIndex, 0, moved);
  return reordered;
}

export function duplicatePageSizes<T>(sizes: T[], sourcePageIndex: number): T[] {
  if (sourcePageIndex < 0 || sourcePageIndex >= sizes.length) return sizes.slice();
  return [...sizes.slice(0, sourcePageIndex + 1), sizes[sourcePageIndex], ...sizes.slice(sourcePageIndex + 1)];
}

export type ExtractedContent = { items: TextItem[]; links: ImportedLinkAnnotation[] };

function remapExtractedPages(content: ExtractedContent, remap: (pageIndex: number) => number | null): ExtractedContent {
  const move = <T extends { pageIndex: number }>(entries: T[]) =>
    entries.flatMap((entry) => {
      const pageIndex = remap(entry.pageIndex);
      if (pageIndex === null) return [];
      return [pageIndex === entry.pageIndex ? entry : { ...entry, pageIndex }];
    });
  return { items: move(content.items), links: move(content.links) };
}

/**
 * Extraction of the document after inserting a blank page, derived from the
 * previous extraction instead of re-reading every page with PDF.js: a blank
 * page has no text, and the other pages only change their index.
 */
export function extractedContentAfterInsert(content: ExtractedContent, insertedPageIndex: number) {
  return remapExtractedPages(content, afterInsert(insertedPageIndex));
}

/** Extraction of the document after deleting a page: its text and links go, the rest shift down. */
export function extractedContentAfterDelete(content: ExtractedContent, deletedPageIndex: number) {
  return remapExtractedPages(content, afterDelete(deletedPageIndex));
}

/** Extraction after moving a page: the same text and links, renumbered with the pages. */
export function extractedContentAfterMove(content: ExtractedContent, fromIndex: number, toIndex: number) {
  if (fromIndex === toIndex) return content;
  return remapExtractedPages(content, (index) => movePageIndex(index, fromIndex, toIndex));
}

/**
 * Extraction after duplicating a page: the duplicate carries the source page's
 * text and links, and the pages after it shift up by one.
 */
export function extractedContentAfterDuplicate(content: ExtractedContent, sourcePageIndex: number): ExtractedContent {
  const shifted = remapExtractedPages(content, afterInsert(sourcePageIndex + 1));
  const copy = <T extends { pageIndex: number }>(entries: T[]) =>
    entries.filter((entry) => entry.pageIndex === sourcePageIndex).map((entry) => ({ ...entry, pageIndex: sourcePageIndex + 1 }));
  return {
    items: [...shifted.items, ...copy(shifted.items)],
    links: [...shifted.links, ...copy(shifted.links)],
  };
}

/**
 * Moves overlays into the new page-local coordinate system after a crop.
 * Partially visible objects keep their full geometry so cropping does not
 * resize or reflow them. Objects with no visible geometry are discarded.
 */
export function remapOperationsForCroppedPages(
  operations: EditOperation[],
  cropBounds: PageCropBounds[],
): EditOperation[] {
  const cropByPage = new Map(cropBounds.map((crop) => [crop.pageIndex, crop.rect]));

  return operations.flatMap((operation) => {
    const crop = cropByPage.get(operation.pageIndex);
    if (!crop) return [operation];

    const sourceCoverRect = operation.type === "text" ? operation.sourceCoverRect : undefined;
    const visibleCalloutLeader = operation.type === "annotation" && calloutLeaderIntersectsRect(operation, crop);
    if (!rectsIntersect(operation.rect, crop) && (!sourceCoverRect || !rectsIntersect(sourceCoverRect, crop)) && !visibleCalloutLeader) {
      return [];
    }

    const dx = -crop.x;
    const dy = -crop.y;
    const rect = translateRect(operation.rect, dx, dy);

    if (operation.type === "ink") {
      return [{
        ...operation,
        rect,
        points: operation.points.map((point) => ({ x: point.x + dx, y: point.y + dy })),
      }];
    }
    if (operation.type === "shape" && (operation.kind === "line" || operation.kind === "arrow")) {
      return [{
        ...operation,
        rect,
        start: operation.start ? { x: operation.start.x + dx, y: operation.start.y + dy } : undefined,
        end: operation.end ? { x: operation.end.x + dx, y: operation.end.y + dy } : undefined,
      }];
    }
    if (operation.type === "text" && sourceCoverRect) {
      return [{ ...operation, rect, sourceCoverRect: translateRect(sourceCoverRect, dx, dy) }];
    }
    if (operation.type === "annotation" && (operation.anchor || operation.elbow)) {
      return [{
        ...operation,
        rect,
        anchor: operation.anchor ? { x: operation.anchor.x + dx, y: operation.anchor.y + dy } : undefined,
        elbow: operation.elbow ? { x: operation.elbow.x + dx, y: operation.elbow.y + dy } : undefined,
      }];
    }
    return [{ ...operation, rect }];
  });
}
