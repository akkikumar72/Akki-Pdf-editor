import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { WorkbenchSidebar } from "../components/WorkbenchSidebar";
import { AppShell } from "../components/AppShell";
import { Inspector } from "../components/Inspector";
import { PageRail } from "../components/PageRail";
import { PdfCanvas } from "../components/PdfCanvas";
import { StatusBar } from "../components/StatusBar";
import { ToolRibbon } from "../components/ToolRibbon";
import { createOperationsForTool } from "../editor/operationFactory";
import { clampNudgeDelta } from "../editor/selectionModel";
import { useEditor } from "../state/editorContext";
import type { EditorTool } from "../types/editor";
import { clampScale, SCALE_STEP, stepScale } from "../utils/viewport";

// PDF y grows upward, so ArrowUp is +y.
const NUDGE_DIRECTIONS: Partial<Record<string, { x: number; y: number }>> = {
  ArrowUp: { x: 0, y: 1 },
  ArrowDown: { x: 0, y: -1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
};

export function EditorRoute() {
  const editor = useEditor();
  const navigate = useNavigate();
  const [restoreChecked, setRestoreChecked] = useState(false);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [movingCount, setMovingCount] = useState(0);
  const {
    copySelected,
    document,
    duplicateSelected,
    editState,
    isBusy,
    pageIndex,
    pageSizes,
    pasteClipboard,
    redo,
    reorderSelected,
    restoreLatestSession,
    selectAllOnPage,
    setPageIndex,
    setScale,
    translateOperations,
    undo,
    visibleOperations,
  } = editor;

  const handleToolChange = (tool: EditorTool) => {
    if (tool === "mark-cross") {
      const size = editor.pageSizes[editor.pageIndex];
      if (!size) {
        editor.setStatus("Could not determine the page center for Cross.");
        return;
      }
      const [operation] = createOperationsForTool({
        activeTool: tool,
        viewportRect: {
          left: (size.width * editor.scale) / 2,
          top: (size.height * editor.scale) / 2,
          width: 1,
          height: 1,
        },
        pageHeight: size.height,
        pageWidth: size.width,
        pageIndex: editor.pageIndex,
        scale: editor.scale,
      });
      /* v8 ignore next -- mark-cross is a direct factory tool and always returns exactly one form-mark operation */
      if (operation) editor.addOperation(operation);
      editor.setActiveTool("select");
      editor.setStatus("Cross inserted at page center");
      return;
    }
    editor.setActiveTool(tool);
  };

  const fitPage = useCallback(() => {
    const size = pageSizes[pageIndex];
    const viewport = window.document.querySelector(".document-scroll");
    if (!size || !viewport) return;
    const style = window.getComputedStyle(viewport);
    const horizontalPadding =
      Number(style.paddingLeft.replace("px", "")) + Number(style.paddingRight.replace("px", ""));
    const verticalPadding = Number(style.paddingTop.replace("px", "")) + Number(style.paddingBottom.replace("px", ""));
    const fit = Math.min(
      (viewport.clientWidth - horizontalPadding) / size.width,
      (viewport.clientHeight - verticalPadding) / size.height,
    );
    // Floor before clampScale rounds, so the fitted page never overflows the viewport.
    setScale(clampScale(Math.floor(fit * 100) / 100));
  }, [pageIndex, pageSizes, setScale]);

  const closeProperties = useCallback(() => {
    setPropertiesOpen(false);
    window.requestAnimationFrame(() => editor.pageStageRef.current?.focus());
  }, [editor.pageStageRef]);

  useEffect(() => {
    if (editState.selectedIds.length === 0) setPropertiesOpen(false);
  }, [editState.selectedIds.length]);

  useEffect(() => {
    if (!propertiesOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Gesture handlers are registered later than this drawer listener. Wait
      // until propagation finishes so their preventDefault can claim Escape
      // before the drawer decides whether it should close.
      queueMicrotask(() => {
        if (!event.defaultPrevented) closeProperties();
      });
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [closeProperties, propertiesOpen]);

  const zoomIn = () => setScale((value) => stepScale(value, SCALE_STEP));
  const zoomOut = () => setScale((value) => stepScale(value, -SCALE_STEP));

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !document || isBusy) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])"))
      )
        return;

      const modifier = event.metaKey || event.ctrlKey;
      if (!modifier && !event.altKey && (event.key === "PageUp" || event.key === "PageDown")) {
        const next = event.key === "PageUp" ? pageIndex - 1 : pageIndex + 1;
        if (next < 0 || next >= document.pageCount) return;
        event.preventDefault();
        setPageIndex(next);
        return;
      }
      if (modifier && !event.altKey && (event.key === "=" || event.key === "+" || event.key === "-" || event.key === "0")) {
        event.preventDefault();
        if (event.key === "0") fitPage();
        else setScale((value) => stepScale(value, event.key === "-" ? -SCALE_STEP : SCALE_STEP));
        return;
      }

      const hasSelection = editState.selectedIds.length > 0;
      if (modifier && !event.altKey && (event.key === "]" || event.key === "}" || event.key === "[" || event.key === "{")) {
        if (!hasSelection) return;
        event.preventDefault();
        const forward = event.key === "]" || event.key === "}";
        reorderSelected(forward ? (event.shiftKey ? "front" : "forward") : event.shiftKey ? "back" : "backward");
        return;
      }

      const key = event.key.toLowerCase();
      if (modifier && !event.altKey && !event.shiftKey) {
        if (key === "a") {
          event.preventDefault();
          selectAllOnPage();
          return;
        }
        if (key === "d") {
          if (!hasSelection) return;
          event.preventDefault();
          duplicateSelected();
          return;
        }
        if (key === "c") {
          // Selected page text keeps the browser's own copy.
          if (!hasSelection || window.getSelection()?.toString()) return;
          event.preventDefault();
          copySelected();
          return;
        }
        if (key === "v") {
          if (pasteClipboard()) event.preventDefault();
          return;
        }
      }

      const nudge = NUDGE_DIRECTIONS[event.key];
      if (nudge && !modifier && !event.altKey) {
        // Focused controls (crop and callout handles, toolbar buttons) keep their own arrows.
        if (target instanceof HTMLElement && target.closest("button")) return;
        const size = pageSizes[pageIndex];
        const selected = new Set(editState.selectedIds);
        const moving = visibleOperations.filter((operation) => selected.has(operation.id));
        if (!size || moving.length === 0) return;
        const step = event.shiftKey ? 10 : 1;
        const { dx, dy } = clampNudgeDelta(moving, nudge.x * step, nudge.y * step, size.width, size.height);
        if (dx === 0 && dy === 0) return;
        event.preventDefault();
        translateOperations(moving.map((operation) => operation.id), dx, dy);
        return;
      }

      const isUndo = (event.metaKey || event.ctrlKey) && key === "z" && !event.shiftKey;
      const isRedo =
        ((event.metaKey || event.ctrlKey) && key === "z" && event.shiftKey) || (event.ctrlKey && key === "y");
      if (!isUndo && !isRedo) return;
      if ((isUndo && editState.past.length === 0) || (isRedo && editState.future.length === 0)) return;

      event.preventDefault();
      void (isUndo ? undo() : redo());
    };

    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [
    copySelected,
    document,
    duplicateSelected,
    editState.future.length,
    editState.past.length,
    editState.selectedIds,
    fitPage,
    isBusy,
    pageIndex,
    pageSizes,
    pasteClipboard,
    redo,
    reorderSelected,
    selectAllOnPage,
    setPageIndex,
    setScale,
    translateOperations,
    undo,
    visibleOperations,
  ]);

  useEffect(() => {
    if (document) return;
    if (restoreChecked) {
      navigate("/", { replace: true });
      return;
    }
    let cancelled = false;
    void (async () => {
      const restored = await restoreLatestSession();
      if (cancelled) return;
      setRestoreChecked(true);
      if (!restored) navigate("/", { replace: true });
    })();
    return () => {
      cancelled = true;
    };
  }, [document, restoreChecked, restoreLatestSession, navigate]);

  if (!document) {
    return (
      <div className="editor-loading" role="status" aria-live="polite">
        {isBusy ? "Restoring your document…" : "Loading editor…"}
      </div>
    );
  }

  return (
    <AppShell
      header={
        <ToolRibbon
          onFit={fitPage}
          canRedo={editState.future.length > 0}
          canUndo={editState.past.length > 0}
          disabled={isBusy}
          documentName={document.name}
          historyEntries={editState.past}
          onExport={editor.runExport}
          onHome={() => {
            navigate("/");
            void editor.returnHome();
          }}
          onRedo={() => void redo()}
          onRemove={editor.removeSelected}
          onDeletePage={editor.deleteCurrentPage}
          onInsertPage={editor.insertPageAfter}
          onRotatePage={editor.rotateCurrentPage}
          onRestoreHistory={editor.restoreHistoryEntry}
          onUndo={() => void undo()}
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
          scale={editor.scale}
          selectedIds={editState.selectedIds}
        />
      }
      rail={
        <WorkbenchSidebar
          activeTool={editor.activeTool}
          disabled={isBusy}
          pageCount={document.pageCount}
          scale={editor.scale}
          historyEntries={editState.past}
          canRedo={editState.future.length > 0}
          selectedCount={editState.selectedIds.length}
          onHome={() => {
            navigate("/");
            void editor.returnHome();
          }}
          onToolChange={handleToolChange}
          onInsertPage={editor.insertPageAfter}
          onDeletePage={editor.deleteCurrentPage}
          onRotatePage={editor.rotateCurrentPage}
          onFit={fitPage}
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
          onUndo={() => void undo()}
          onRedo={() => void redo()}
          onRestoreHistory={editor.restoreHistoryEntry}
          onExport={editor.runExport}
          onProperties={() => setPropertiesOpen(true)}
          onDuplicate={editor.duplicateSelected}
          onRemove={editor.removeSelected}
          pages={
            <PageRail
              activePage={editor.pageIndex}
              pageCount={document.pageCount}
              pdfBytes={document.bytes}
              pageSizes={editor.pageSizes}
              onSelect={editor.setPageIndex}
              disabled={isBusy}
              onDuplicatePage={editor.duplicatePage}
              onMovePage={editor.movePage}
            />
          }
        />
      }
      inspector={
        propertiesOpen && !isBusy ? (
          <Inspector
            operation={editor.selectedOperation}
            operationCount={editState.operations.length}
            pageCount={document.pageCount}
            pageTextItems={editor.pageTextItems}
            selectedCount={editState.selectedIds.length}
            onDuplicateSelected={editor.duplicateSelected}
            onClose={closeProperties}
            onExport={editor.runExport}
            onRemoveSelected={editor.removeSelected}
            onReorderSelected={reorderSelected}
            onUpdate={editor.updateOperation}
          />
        ) : undefined
      }
      status={
        <StatusBar
          documentName={document.name}
          isBusy={isBusy}
          movingCount={movingCount}
          operationCount={editState.operations.length}
          pageIndex={editor.pageIndex}
          pageCount={document.pageCount}
          scale={editor.scale}
          selectedCount={editState.selectedIds.length}
          status={editor.status}
          onSelectPage={editor.setPageIndex}
        />
      }
    >
      <PdfCanvas
        activeTool={editor.activeTool}
        disabled={isBusy}
        document={document}
        onDraggingChange={setMovingCount}
        onNotice={editor.setStatus}
        onOperationAdd={editor.addOperation}
        onOperationsAdd={editor.addOperations}
        onOperationRemove={editor.removeOperation}
        onOperationsRemove={editor.removeOperations}
        onOperationsReplace={editor.replaceOperations}
        onOperationSelect={(ids, additive) => editor.dispatch({ type: "select", ids, additive })}
        onOperationsTranslate={editor.translateOperations}
        onOperationUpdate={editor.updateOperation}
        onCropApply={editor.cropPages}
        propertiesOpen={propertiesOpen}
        onPropertiesOpen={() => setPropertiesOpen(true)}
        onScaleChange={editor.setScale}
        operations={editor.visibleOperations}
        pageIndex={editor.pageIndex}
        pageSize={editor.pageSizes[editor.pageIndex]}
        scale={editor.scale}
        selectedIds={editState.selectedIds}
        stageRef={editor.pageStageRef}
        textItems={editor.pageTextItems}
      />
    </AppShell>
  );
}
