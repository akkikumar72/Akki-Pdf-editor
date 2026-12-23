import { ChevronLeft, ChevronRight, Loader2, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { flushSync } from "react-dom";
import { SOURCE_LINK_LABEL, SOURCE_VERSION_URL } from "../config/source";
import { parsePageNumberInput } from "../utils/viewport";
import { LegalNotice } from "./LegalNotice";

type StatusBarProps = {
  documentName?: string;
  isBusy: boolean;
  /** How many operations a live group drag is moving (0 when idle). */
  movingCount?: number;
  operationCount: number;
  pageIndex: number;
  pageCount: number;
  scale: number;
  /** How many operations are currently selected. */
  selectedCount?: number;
  status: string;
  /** Enables the page navigation controls. */
  onSelectPage?: (pageIndex: number) => void;
};

export function StatusBar({
  documentName,
  isBusy,
  movingCount = 0,
  operationCount,
  pageIndex,
  pageCount,
  scale,
  selectedCount = 0,
  status,
  onSelectPage,
}: StatusBarProps) {
  // Selection readouts take over the message slot while a multi-selection
  // exists (and while it is being dragged); the regular status returns after.
  const message =
    movingCount > 1
      ? `Moving ${movingCount} objects`
      : selectedCount > 1
        ? `Selected ${selectedCount} objects`
        : status;
  return (
    <div className="status-bar">
      <span className="status-bar__message">
        {isBusy ? <Loader2 aria-hidden="true" className="spin" /> : <ShieldCheck aria-hidden="true" />}
        {message}
      </span>
      <span>{documentName ?? "No document"}</span>
      {pageCount > 0 && onSelectPage ? (
        <PageNavigation isBusy={isBusy} pageCount={pageCount} pageIndex={pageIndex} onSelectPage={onSelectPage} />
      ) : (
        <span>{pageCount ? `Page ${pageIndex + 1}/${pageCount}` : "Page -"}</span>
      )}
      <span>{operationCount} edits</span>
      <span>{Math.round(scale * 100)}%</span>
      <a className="status-bar__source" href={SOURCE_VERSION_URL} rel="noreferrer" target="_blank">
        {SOURCE_LINK_LABEL}
      </a>
      <details className="status-bar__legal">
        <summary>Legal</summary>
        <LegalNotice />
      </details>
    </div>
  );
}

type PageNavigationProps = {
  isBusy: boolean;
  pageCount: number;
  pageIndex: number;
  onSelectPage: (pageIndex: number) => void;
};

function PageNavigation({ isBusy, pageCount, pageIndex, onSelectPage }: PageNavigationProps) {
  // null while the field is not being edited, so it always shows the live page.
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    const next = parsePageNumberInput(draft ?? "", pageCount);
    if (next !== null && next !== pageIndex) onSelectPage(next);
    setDraft(null);
  };

  return (
    <div className="status-bar__page-nav" role="group" aria-label="Page navigation">
      <button
        type="button"
        className="status-bar__page-btn"
        aria-label="Previous page"
        title="Previous page (PageUp)"
        disabled={isBusy || pageIndex <= 0}
        onClick={() => onSelectPage(pageIndex - 1)}
      >
        <ChevronLeft aria-hidden="true" />
      </button>
      <input
        type="text"
        inputMode="numeric"
        aria-label="Current page"
        className="status-bar__page-input"
        disabled={isBusy || pageCount <= 1}
        value={draft ?? String(pageIndex + 1)}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            // Flush the reset first so the blur below has no draft left to commit.
            flushSync(() => setDraft(null));
            event.currentTarget.blur();
          }
        }}
      />
      <span>/ {pageCount}</span>
      <button
        type="button"
        className="status-bar__page-btn"
        aria-label="Next page"
        title="Next page (PageDown)"
        disabled={isBusy || pageIndex >= pageCount - 1}
        onClick={() => onSelectPage(pageIndex + 1)}
      >
        <ChevronRight aria-hidden="true" />
      </button>
    </div>
  );
}
