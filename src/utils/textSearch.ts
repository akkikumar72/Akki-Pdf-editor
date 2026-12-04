import type { PdfRect, TextOperation } from "../types/editor";

/**
 * Visibility policy for text-based exports. A source text run
 * is suppressed only when a cover hides at least half of that run's area.
 * Measuring against the text run, rather than the smaller rectangle, keeps a
 * narrow redaction from hiding an entire long extracted run.
 */
export function isTextRectSignificantlyCovered(itemRect: PdfRect, coverRect: PdfRect) {
  const itemArea = itemRect.width * itemRect.height;
  if (itemArea <= 0) return false;
  const overlapX = Math.max(
    0,
    Math.min(itemRect.x + itemRect.width, coverRect.x + coverRect.width) - Math.max(itemRect.x, coverRect.x),
  );
  const overlapY = Math.max(
    0,
    Math.min(itemRect.y + itemRect.height, coverRect.y + coverRect.height) - Math.max(itemRect.y, coverRect.y),
  );
  return (overlapX * overlapY) / itemArea >= 0.5;
}

/**
 * The rect a replacement `text` operation covers in the original PDF content
 * — matching the editor's on-canvas preview (the `.operation--source-cover`
 * div in `PdfCanvas.tsx`, which suppresses the original text layer under
 * `sourceCoverRect` whenever it's set, regardless of `whiteout`). `whiteout`
 * only controls whether the *exported PDF bytes* get an opaque mask painted
 * over that rect (see `writeText` in `operationWriters.ts`) — a narrower,
 * separate concern from "does the user currently see the original covered",
 * which is what the CSV/TXT/XLSX data exports need here. The two
 * conditions are intentionally different, not a bug to reconcile: an
 * exported PDF's paint operation and an editor-only text-layer suppression
 * don't have to agree for the export to still be correct.
 */
export function replacementCoverRect(operation: TextOperation): PdfRect | undefined {
  return operation.sourceCoverRect ?? (operation.whiteout ? operation.rect : undefined);
}
