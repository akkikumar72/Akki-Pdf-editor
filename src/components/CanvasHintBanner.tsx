import type { EditorTool } from "../types/editor";
import { getToolHint } from "../editor/toolHints";

type CanvasHintBannerProps = {
  tool: EditorTool;
  drawing: boolean;
  /** Replaces the tool's own copy for a cancellable mode, such as keyboard placement. */
  message?: string;
};

/**
 * Tool-guidance banner pinned to the bottom of the canvas.
 * it tells the user how to perform the current tool's action and switches copy
 * once they start a drag-to-draw. Driven purely by active-tool + drag state.
 */
export function CanvasHintBanner({ tool, drawing, message }: CanvasHintBannerProps) {
  const hint = getToolHint(tool);
  if (!hint) return null;

  const text = message ?? (drawing && hint.drawing ? hint.drawing : hint.armed);
  const cancellable = drawing || message !== undefined;

  return (
    <div className="canvas-hint" role="status" aria-live="polite" data-drawing={drawing ? "true" : undefined}>
      <span className="canvas-hint__message">{text}</span>
      {cancellable ? <span className="canvas-hint__esc">Press ESC to cancel</span> : null}
    </div>
  );
}
