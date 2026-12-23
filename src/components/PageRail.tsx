import { ArrowDown, ArrowUp, Copy } from "lucide-react";
import { Document, Page } from "react-pdf";
import "./pdfjsWorker";
import { revisionKey } from "./pdfRevision";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

type PageRailProps = {
  activePage: number;
  pageCount: number;
  pdfBytes: Uint8Array;
  /** Visible page sizes, so thumbnails not yet rendered keep their place. */
  pageSizes?: Array<{ width: number; height: number }>;
  onSelect: (page: number) => void;
  /** Disables the page actions, e.g. while another document change is running. */
  disabled?: boolean;
  onDuplicatePage?: (index: number) => void;
  onMovePage?: (fromIndex: number, toIndex: number) => void;
};

const THUMBNAIL_WIDTH = 108;
const LETTER = { width: 612, height: 792 };

function PageRailComponent({
  activePage,
  pageCount,
  pdfBytes,
  pageSizes,
  onSelect,
  disabled = false,
  onDuplicatePage,
  onMovePage,
}: PageRailProps) {
  const pdfFile = useMemo(() => ({ data: pdfBytes.slice() }), [pdfBytes]);
  // Every thumbnail is a full PDF.js render, so only pages that have come near
  // the visible part of the rail render one; a long document no longer renders
  // hundreds of canvases on open and after every page edit. Without
  // IntersectionObserver every page renders, as before.
  const [shown, setShown] = useState<ReadonlySet<number> | null>(() =>
    typeof IntersectionObserver === "undefined" ? null : new Set(),
  );
  const observer = useRef<IntersectionObserver | null>(null);
  if (shown && !observer.current) {
    observer.current = new IntersectionObserver(
      (entries, self) => {
        const reached: number[] = [];
        for (const entry of entries) {
          // A shown page stays rendered, and a removed thumbnail needs no watching.
          if (entry.isIntersecting || !entry.target.isConnected) self.unobserve(entry.target);
          if (entry.isIntersecting) reached.push(Number((entry.target as HTMLElement).dataset.page));
        }
        setShown((current) => (reached.every((index) => current!.has(index)) ? current : new Set([...current!, ...reached])));
      },
      { rootMargin: "600px 0px" },
    );
  }
  useEffect(() => () => observer.current?.disconnect(), []);
  // Thumbnails mount only once PDF.js has loaded the document, so each one
  // registers itself as it appears.
  const watch = useCallback((thumbnail: HTMLButtonElement | null) => {
    if (thumbnail) observer.current?.observe(thumbnail);
  }, []);

  return (
    <div className="page-rail__inner">
      <div className="panel-heading">
        <span>Pages</span>
        <strong>{pageCount}</strong>
      </div>
      <Document key={revisionKey(pdfBytes)} file={pdfFile} loading={<p className="muted">Loading pages</p>}>
        {Array.from({ length: pageCount }, (_, index) => {
          const size = pageSizes?.[index] ?? LETTER;
          const thumbnail = (
            <button
              key={index}
              className="thumbnail-button"
              data-page={index}
              ref={watch}
              aria-current={activePage === index ? "page" : undefined}
              onClick={() => onSelect(index)}
            >
              {!shown || shown.has(index) ? (
                <Page
                  pageNumber={index + 1}
                  width={THUMBNAIL_WIDTH}
                  renderAnnotationLayer={false}
                  renderTextLayer={false}
                />
              ) : (
                <div
                  className="thumbnail-placeholder"
                  style={{ width: THUMBNAIL_WIDTH, height: Math.round((THUMBNAIL_WIDTH * size.height) / size.width) }}
                />
              )}
              <span>{index + 1}</span>
            </button>
          );
          if (!onDuplicatePage && !onMovePage) return thumbnail;
          return (
            <div key={index} className="thumbnail-item">
              {thumbnail}
              <div className="thumbnail-actions" role="toolbar" aria-label={`Page ${index + 1} actions`}>
                {onMovePage ? (
                  <>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Move page ${index + 1} up`}
                      title="Move up"
                      disabled={disabled || index === 0}
                      onClick={() => onMovePage(index, index - 1)}
                    >
                      <ArrowUp size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Move page ${index + 1} down`}
                      title="Move down"
                      disabled={disabled || index === pageCount - 1}
                      onClick={() => onMovePage(index, index + 1)}
                    >
                      <ArrowDown size={14} aria-hidden="true" />
                    </button>
                  </>
                ) : null}
                {onDuplicatePage ? (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Duplicate page ${index + 1}`}
                    title="Duplicate"
                    disabled={disabled}
                    onClick={() => onDuplicatePage(index)}
                  >
                    <Copy size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </Document>
    </div>
  );
}

// Memoized: every thumbnail is a full pdf.js canvas render, so unrelated
// editor-state changes (status text, busy flips) must not re-run this tree.
// Props are stable across those changes (bytes reference + useCallback'd onSelect).
export const PageRail = memo(PageRailComponent);
