import type { EditOperation, PdfPoint } from "../types/editor";
import { createId } from "../utils/ids";

const DUPLICATE_OFFSET = 12;

/** Shift a list of absolute points by a uniform delta. */
export function translatePoints(points: PdfPoint[], dx: number, dy: number): PdfPoint[] {
  return points.map((point) => ({ x: point.x + dx, y: point.y + dy }));
}

/**
 * Move an operation by a uniform delta. Ink strokes render and export from their
 * absolute `points`, not `rect`, so both must shift by the same amount to keep the
 * bounding box and the stroke in lockstep. This is the single source of truth for
 * operation translation, shared by drag and duplicate.
 */
export function translateOperation(operation: EditOperation, dx: number, dy: number): EditOperation {
  const moved = {
    ...operation,
    rect: { ...operation.rect, x: operation.rect.x + dx, y: operation.rect.y + dy },
  } as EditOperation;

  if (moved.type === "ink") {
    moved.points = translatePoints(moved.points, dx, dy);
  }

  if (moved.type === "shape" && (moved.kind === "line" || moved.kind === "arrow")) {
    if (moved.start) moved.start = { x: moved.start.x + dx, y: moved.start.y + dy };
    if (moved.end) moved.end = { x: moved.end.x + dx, y: moved.end.y + dy };
  }

  if (moved.type === "annotation" && moved.kind === "callout") {
    if (moved.anchor) moved.anchor = { x: moved.anchor.x + dx, y: moved.anchor.y + dy };
    if (moved.elbow) moved.elbow = { x: moved.elbow.x + dx, y: moved.elbow.y + dy };
  }

  return moved;
}

/**
 * Copy an operation for pasting onto `targetPageIndex`. On its own page the copy
 * steps down and right by `pasteCount` offsets so repeated pastes fan out
 * instead of stacking; on another page it keeps its exact position.
 */
export function cloneOperationForPaste(
  operation: EditOperation,
  targetPageIndex: number,
  pasteCount = 1,
): EditOperation {
  // A single clamped delta applied uniformly keeps ink rect and points aligned.
  // Clamping rect.y and each point.y independently (as a per-axis Math.max would)
  // skews a stroke duplicated within DUPLICATE_OFFSET of the top edge.
  const offset = targetPageIndex === operation.pageIndex ? DUPLICATE_OFFSET * pasteCount : 0;
  const dy = Math.max(0, operation.rect.y - offset) - operation.rect.y;

  const copy = {
    ...translateOperation(operation, offset, dy),
    id: createId(operation.type),
    pageIndex: targetPageIndex,
    createdAt: Date.now(),
  } as EditOperation;

  if (copy.type === "text") {
    // A copied replacement must not re-mask the original text's location.
    // sourceCoverRect anchors a whiteout box to the original PDF glyph bounds;
    // copying it would paint a stray mask over the source while the moved copy
    // has no mask of its own. Drop it so the copy behaves like free text.
    delete copy.sourceCoverRect;
    copy.whiteout = false;
  }

  return copy;
}

export function duplicateOperation(operation: EditOperation): EditOperation {
  return cloneOperationForPaste(operation, operation.pageIndex);
}

export type LayerDirection = "forward" | "backward" | "front" | "back";

export const LAYER_LABELS: Record<LayerDirection, string> = {
  forward: "Bring forward",
  backward: "Send backward",
  front: "Bring to front",
  back: "Send to back",
};

/**
 * Reorder the operations with `ids`. Array order is both the overlay stacking
 * order and the export paint order, so later operations sit on top. Forward and
 * backward step past one unselected operation on the same page; front and back
 * move the whole selection to the end or start. Returns `operations` itself
 * when nothing moves.
 */
export function reorderOperations(
  operations: EditOperation[],
  ids: string[],
  direction: LayerDirection,
): EditOperation[] {
  if (ids.length === 0) return operations;
  const selected = new Set(ids);
  const isSelected = (operation: EditOperation) => selected.has(operation.id);
  let next: EditOperation[];

  if (direction === "front" || direction === "back") {
    const moving = operations.filter(isSelected);
    const staying = operations.filter((operation) => !isSelected(operation));
    next = direction === "front" ? [...staying, ...moving] : [...moving, ...staying];
  } else {
    next = [...operations];
    const step = direction === "forward" ? 1 : -1;
    // Walk against the direction of travel so a run of selected operations
    // moves as a block: the leading one clears the way before the next moves.
    const first = step === 1 ? next.length - 1 : 0;
    for (let index = first; index >= 0 && index < next.length; index -= step) {
      const operation = next[index];
      if (!isSelected(operation)) continue;
      let target = index + step;
      while (
        target >= 0 &&
        target < next.length &&
        (next[target].pageIndex !== operation.pageIndex || isSelected(next[target]))
      ) {
        target += step;
      }
      if (target < 0 || target >= next.length) continue;
      next.splice(index, 1);
      next.splice(target, 0, operation);
    }
  }

  return next.every((operation, index) => operation === operations[index]) ? operations : next;
}

/** Clamp one axis of a nudge: never past the page edge, never reversed. */
function clampAxis(delta: number, roomBelow: number, roomAbove: number) {
  // `+ 0` turns a -0 result into 0.
  return (delta < 0 ? Math.max(delta, -Math.max(0, roomBelow)) : Math.min(delta, Math.max(0, roomAbove))) + 0;
}

/**
 * Shrink a group nudge so every operation's rect stays on the page. A group
 * already over an edge (or larger than the page) cannot move further over it.
 */
export function clampNudgeDelta(
  operations: EditOperation[],
  dx: number,
  dy: number,
  pageWidth: number,
  pageHeight: number,
): { dx: number; dy: number } {
  if (operations.length === 0) return { dx: 0, dy: 0 };
  const left = Math.min(...operations.map((operation) => operation.rect.x));
  const right = Math.max(...operations.map((operation) => operation.rect.x + operation.rect.width));
  const bottom = Math.min(...operations.map((operation) => operation.rect.y));
  const top = Math.max(...operations.map((operation) => operation.rect.y + operation.rect.height));
  return {
    dx: clampAxis(dx, left, pageWidth - right),
    dy: clampAxis(dy, bottom, pageHeight - top),
  };
}
