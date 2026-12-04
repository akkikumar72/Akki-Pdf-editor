import {
  Download,
  FileDown,
  FilePlus2,
  FileText,
  FileX2,
  History,
  Minus,
  Plus,
  Redo2,
  RotateCw,
  Save,
  Search,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import type { EditHistoryEntry } from "../state/editModel";
import type { ExportFormat } from "../types/editor";
import { AkkivoLogo } from "./AkkivoLogo";
import { Button } from "./ui/button";

type ToolRibbonProps = {
  onFit: () => void;
  canRedo: boolean;
  canUndo: boolean;
  disabled: boolean;
  documentName: string;
  historyEntries: EditHistoryEntry[];
  scale: number;
  selectedIds: string[];
  onExport: (format: ExportFormat) => void;
  onDeletePage: () => void;
  onFindReplace: () => void;
  onHome: () => void;
  onInsertPage: () => void;
  onRedo: () => void;
  onRemove: () => void;
  onRestoreHistory: (id: string) => void;
  onRotate: () => void;
  onRotatePage: () => void;
  onUndo: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
};

export function ToolRibbon(props: ToolRibbonProps) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const newestHistory = props.historyEntries[props.historyEntries.length - 1];
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | undefined>();
  const activeHistoryId = selectedHistoryId ?? newestHistory?.id;
  const orderedHistory = [...props.historyEntries].reverse();
  // Whichever button most recently opened the history dialog, so Escape can
  // return focus to it instead of stranding a keyboard user at <body>.
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  // Escape closes the history dialog, matching the convention every other
  // dialog in the app already follows (LinkPropertiesDialog, SignatureModal,
  // FindReplaceDialog).
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !historyOpen) return;
    event.stopPropagation();
    setHistoryOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div className="tool-ribbon tool-ribbon--compact" onKeyDown={handleKeyDown}>
      <div className="tool-ribbon__document-bar">
        <AkkivoLogo
          className="tool-ribbon__brand"
          aria-label="Akkivo home"
          disabled={props.disabled}
          title="Back to home"
          onClick={props.onHome}
        />
        <span className="studio-header-label">PDF studio</span>
        <div className="tool-ribbon__filename" title={props.documentName}>
          <FileText aria-hidden="true" />
          <span>{props.documentName}</span>
        </div>
        <span className="studio-local-label">
          <span className="studio-local-dot" />
          Local workspace
        </span>
        <div className="tool-ribbon__document-actions" role="toolbar" aria-label="Document actions">
          <button
            className="icon-button"
            aria-label="Find and replace"
            disabled={props.disabled}
            title="Find & replace"
            onClick={props.onFindReplace}
          >
            <Search aria-hidden="true" />
          </button>
          <Button size="sm" variant="primary" disabled={props.disabled} onClick={() => props.onExport("pdf")}>
            <Save aria-hidden="true" />
            Download PDF
          </Button>
          <div className="export-menu">
            <Download aria-hidden="true" />
            <select
              aria-label="Export format"
              disabled={props.disabled}
              defaultValue=""
              onChange={(event) => {
                const value = event.currentTarget.value as ExportFormat | "";
                if (value) props.onExport(value);
                event.currentTarget.value = "";
              }}
            >
              <option value="" disabled>
                Export
              </option>
              <option value="pdf">Edited PDF</option>
              <option value="txt">Text</option>
              <option value="csv">CSV</option>
              <option value="xlsx">Excel</option>
            </select>
          </div>
        </div>
      </div>

      <div className="tool-ribbon__editing-bar">
        <div className="tool-group tool-group--compact tool-group--history" role="group" aria-label="Edit history">
          <button
            className="icon-button"
            aria-label="Undo"
            disabled={!props.canUndo || props.disabled}
            title="Undo"
            onClick={props.onUndo}
          >
            <Undo2 aria-hidden="true" />
          </button>
          <button
            className="icon-button"
            aria-label="Undo history"
            disabled={!props.canUndo || props.disabled}
            title="Undo history"
            onClick={(event) => {
              triggerRef.current = event.currentTarget;
              setSelectedHistoryId(newestHistory?.id);
              setHistoryOpen(true);
            }}
          >
            <History aria-hidden="true" />
          </button>
          <button
            className="icon-button"
            aria-label="Redo"
            disabled={!props.canRedo || props.disabled}
            title="Redo"
            onClick={props.onRedo}
          >
            <Redo2 aria-hidden="true" />
          </button>
        </div>

        <div
          className="tool-group tool-group--compact tool-group--utility"
          role="group"
          aria-label="Page and view controls"
        >
          <button
            className="icon-button"
            aria-label="Remove selected"
            disabled={props.selectedIds.length === 0 || props.disabled}
            title="Remove selected"
            onClick={props.onRemove}
          >
            <Trash2 aria-hidden="true" />
          </button>
          <button
            className="icon-button"
            aria-label="Insert blank page"
            disabled={props.disabled}
            title="Insert blank page after current page"
            onClick={props.onInsertPage}
          >
            <FilePlus2 aria-hidden="true" />
          </button>
          <button
            className="icon-button"
            aria-label="Delete current page"
            disabled={props.disabled}
            title="Delete current page"
            onClick={props.onDeletePage}
          >
            <FileX2 aria-hidden="true" />
          </button>
          <button
            className="icon-button"
            aria-label="Zoom out"
            disabled={props.disabled}
            title="Zoom out"
            onClick={props.onZoomOut}
          >
            <Minus aria-hidden="true" />
          </button>
          <button className="studio-fit-button" disabled={props.disabled} onClick={props.onFit}>
            Fit page
          </button>
          <span className="zoom-readout">{Math.round(props.scale * 100)}%</span>
          <button
            className="icon-button"
            aria-label="Zoom in"
            disabled={props.disabled}
            title="Zoom in"
            onClick={props.onZoomIn}
          >
            <Plus aria-hidden="true" />
          </button>
          <button
            className="icon-button"
            aria-label="Rotate view"
            disabled={props.disabled}
            title="Rotate view"
            onClick={props.onRotate}
          >
            <RotateCw aria-hidden="true" />
          </button>
          <button
            className="icon-button"
            aria-label="Rotate page permanently"
            disabled={props.disabled}
            title="Rotate page permanently"
            onClick={props.onRotatePage}
          >
            <FileDown aria-hidden="true" />
          </button>
        </div>
      </div>

      {historyOpen ? (
        <div className="history-dialog__backdrop" role="presentation" onClick={() => setHistoryOpen(false)}>
          <section
            className="history-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="history-dialog-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="history-dialog__head">
              <div>
                <h2 id="history-dialog-title">Undo changes</h2>
                <p>Restore the document to a saved edit checkpoint.</p>
              </div>
              <button className="icon-button" title="Close history" onClick={() => setHistoryOpen(false)}>
                <X aria-hidden="true" />
              </button>
            </div>
            <div className="history-dialog__list">
              {orderedHistory.length ? (
                orderedHistory.map((entry) => (
                  <label className="history-dialog__row" key={entry.id}>
                    <input
                      type="radio"
                      name="history-entry"
                      checked={activeHistoryId === entry.id}
                      onChange={() => setSelectedHistoryId(entry.id)}
                    />
                    <span className="history-dialog__meta">
                      <strong>{entry.label}</strong>
                      <small>{entry.operations.length} edits before this change</small>
                    </span>
                    <time dateTime={new Date(entry.timestamp).toISOString()}>
                      {new Date(entry.timestamp).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                      })}
                    </time>
                  </label>
                ))
              ) : (
                <p className="history-dialog__empty">No edit history yet.</p>
              )}
            </div>
            <div className="history-dialog__actions">
              <Button variant="quiet" size="sm" onClick={() => setHistoryOpen(false)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={!activeHistoryId}
                onClick={() => {
                  /* v8 ignore next -- the button is disabled whenever activeHistoryId is falsy, so this guard never executes */
                  if (!activeHistoryId) return;
                  props.onRestoreHistory(activeHistoryId);
                  setHistoryOpen(false);
                }}
              >
                Revert selected
              </Button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}
