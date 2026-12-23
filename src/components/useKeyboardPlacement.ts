import { useEffect, useState } from "react";
import type { EditorTool, PdfPoint } from "../types/editor";

/** Arrow-key step, in PDF points, for moving the pending keyboard placement point. */
export const KEYBOARD_PLACEMENT_STEP = 10;
/** Shift+Arrow step, in PDF points. */
export const KEYBOARD_PLACEMENT_SHIFT_STEP = 25;

const PLACEMENT_MARGIN = 16;

// PDF y grows upward, so ArrowUp is +y.
const PLACEMENT_DIRECTIONS: Partial<Record<string, { x: number; y: number }>> = {
  ArrowUp: { x: 0, y: 1 },
  ArrowDown: { x: 0, y: -1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
};

/**
 * Keeps a placement point inside the page, a small margin in from each edge.
 * The margin shrinks to half the page size so a tiny page never inverts the bounds.
 */
export function clampPlacementPoint(point: PdfPoint, pageWidth: number, pageHeight: number): PdfPoint {
  const marginX = Math.min(PLACEMENT_MARGIN, pageWidth / 2);
  const marginY = Math.min(PLACEMENT_MARGIN, pageHeight / 2);
  return {
    x: Math.min(pageWidth - marginX, Math.max(marginX, point.x)),
    y: Math.min(pageHeight - marginY, Math.max(marginY, point.y)),
  };
}

type KeyboardPlacementOptions = {
  activeTool: EditorTool;
  disabled: boolean;
  hasSelection: boolean;
  pageIndex: number;
  pageWidth: number;
  pageHeight: number;
  onPlace: (point: PdfPoint) => void;
};

/**
 * Keyboard path for placing a new Text box on the focused page stage:
 * Enter places at the page center (or the pending point), arrow keys move the
 * pending point first, Escape cancels it. Keys aimed at anything inside the
 * stage (overlays, handles, hit targets) and every key outside the armed Text
 * tool with nothing selected are left alone, so scrolling and selection
 * nudging keep working.
 */
export function useKeyboardPlacement({
  activeTool,
  disabled,
  hasSelection,
  pageIndex,
  pageWidth,
  pageHeight,
  onPlace,
}: KeyboardPlacementOptions) {
  const [pendingPoint, setPendingPoint] = useState<PdfPoint | null>(null);

  useEffect(() => {
    setPendingPoint(null);
  }, [activeTool, disabled, hasSelection, pageIndex]);

  const clearPendingPoint = () => setPendingPoint(null);

  const handleStageKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled || activeTool !== "text" || hasSelection || event.target !== event.currentTarget) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if (event.key === "Escape") {
      if (pendingPoint === null) return;
      event.preventDefault();
      setPendingPoint(null);
      return;
    }

    const center = { x: pageWidth / 2, y: pageHeight / 2 };
    if (event.key === "Enter") {
      event.preventDefault();
      const target = pendingPoint ?? clampPlacementPoint(center, pageWidth, pageHeight);
      setPendingPoint(null);
      onPlace(target);
      return;
    }

    const direction = PLACEMENT_DIRECTIONS[event.key];
    if (!direction) return;
    event.preventDefault();
    const step = event.shiftKey ? KEYBOARD_PLACEMENT_SHIFT_STEP : KEYBOARD_PLACEMENT_STEP;
    const from = pendingPoint ?? center;
    setPendingPoint(
      clampPlacementPoint({ x: from.x + direction.x * step, y: from.y + direction.y * step }, pageWidth, pageHeight),
    );
  };

  return { pendingPoint, handleStageKeyDown, clearPendingPoint };
}
