import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { importedLinkOperation } from "../editor/linkTarget";
import {
  carryOverFontKeys,
  extractedContentAfterDelete,
  extractedContentAfterInsert,
  remapOperationsForCroppedPages,
  shiftOperationsForDeletedPage,
  shiftOperationsForInsertedPage,
} from "../editor/pageOperations";
import { duplicateOperation } from "../editor/selectionModel";
import { editReducer, getSelectedOperation, getSelectedOperations, initialEditState } from "./editModel";
import type { DocumentSnapshot, EditState } from "./editModel";
import type { ExtractedContent } from "../editor/pageOperations";
import type {
  DocumentFonts,
  EditOperation, EditOperationPatch,
  EditorTool,
  ExportFormat,
  LoadedPdf,
  OperationReplacement,
  PdfRect,
  TextItem,
} from "../types/editor";
import { validatePdfFile } from "../utils/fileValidation";
import {
  clearSessions,
  deleteSession,
  getLatestSession,
  getSession,
  listSessions,
  saveSession,
} from "../utils/storage";
import type { SavedSession, SessionSummary } from "../utils/storage";

// pdf-lib, fontkit and PDF.js arrive with the first document instead of
// weighing down the landing page.
const loadPdfEngine = () => import("../engine/pdfEngine").then((module) => module.pdfEngine);
const loadExportPipeline = () => import("../engine/exportPipeline").then((module) => module.exportPipeline);

export function useEditorController() {
  const [document, setDocument] = useState<LoadedPdf | null>(null);
  const [textItems, setTextItems] = useState<TextItem[]>([]);
  const [documentFonts, setDocumentFonts] = useState<DocumentFonts>({});
  const [pageSizes, setPageSizes] = useState<Array<{ width: number; height: number }>>([]);
  const [importedLinkAnnotationIds, setImportedLinkAnnotationIds] = useState<string[]>([]);
  const [pageIndex, setPageIndex] = useState(0);
  const [scale, setScale] = useState(1.18);
  const [activeTool, setActiveTool] = useState<EditorTool>("select");
  const [rotation, setRotation] = useState(0);
  const [status, setStatus] = useState("Drop a PDF to start. Files stay in this browser.");
  const [isBusy, setIsBusy] = useState(false);
  const [recentSessions, setRecentSessions] = useState<SessionSummary[]>([]);
  const [editState, dispatch] = useReducer(editReducer, initialEditState);
  const pageStageRef = useRef<HTMLDivElement>(null);
  const documentMutationPendingRef = useRef(false);
  // Text extraction per document revision (its bytes object). Page edits derive
  // the next revision's content instead of re-reading every page with PDF.js,
  // and undo/redo restore a revision's content without extracting again.
  const extractionCache = useRef(new WeakMap<Uint8Array, ExtractedContent>());

  const runDocumentMutation = useCallback(async (mutation: () => Promise<void>) => {
    if (documentMutationPendingRef.current) return false;
    documentMutationPendingRef.current = true;
    setIsBusy(true);
    try {
      await mutation();
      return true;
    } finally {
      documentMutationPendingRef.current = false;
      setIsBusy(false);
    }
  }, []);

  const selectedOperation = useMemo(() => getSelectedOperation(editState), [editState]);

  const visibleOperations = useMemo(
    () => editState.operations.filter((operation) => operation.pageIndex === pageIndex),
    [editState.operations, pageIndex],
  );
  // Stable identity across renders that don't touch textItems/pageIndex, so
  // consumers (PdfCanvas's groupEditableTextRuns memo, Inspector) don't re-derive
  // on every unrelated re-render (e.g. a drag/resize commit on another page).
  const pageTextItems = useMemo(() => textItems.filter((item) => item.pageIndex === pageIndex), [textItems, pageIndex]);

  const hydratePdfState = useCallback(
    async (
      loaded: LoadedPdf,
      precomputedSizes?: Array<{ width: number; height: number }>,
      knownContent?: ExtractedContent,
    ) => {
      const engine = await loadPdfEngine();
      const [content, sizes] = await Promise.all([
        knownContent ?? extractionCache.current.get(loaded.bytes) ?? engine.extractTextAndFonts(loaded.bytes),
        precomputedSizes ?? engine.getPageSizes(loaded.bytes),
      ]);
      extractionCache.current.set(loaded.bytes, content);
      setDocument(loaded);
      setTextItems(content.items);
      setDocumentFonts(content.fonts);
      setPageSizes(sizes);
      // The full imported-annotation id list (not just surviving ops) so a deleted
      // imported link still suppresses its original annotation at export.
      setImportedLinkAnnotationIds(
        content.links.map((link) => link.annotationRef).filter((ref): ref is string => typeof ref === "string"),
      );
      setPageIndex((value) => Math.min(value, Math.max(0, loaded.pageCount - 1)));
      return { content, sizes };
    },
    [],
  );

  const loadPdfState = useCallback(
    async (
      loaded: LoadedPdf,
      savedEditState?: Partial<Pick<EditState, "operations" | "past" | "future">>,
      // Callers that already parsed the document for its page sizes (session
      // restore, page insert/delete/rotate) pass them through so the same bytes
      // aren't parsed twice per load.
      precomputedSizes?: Array<{ width: number; height: number }>,
    ) => {
      const { content } = await hydratePdfState(loaded, precomputedSizes);
      // Fresh opens seed the baseline with the document's own links (editable,
      // not undoable below the baseline). Restored sessions / page mutations
      // already carry them inside their saved operations.
      dispatch({
        type: "reset",
        operations: savedEditState ? savedEditState.operations : content.links.map(importedLinkOperation),
        past: savedEditState?.past,
        future: savedEditState?.future,
      });
    },
    [hydratePdfState],
  );

  const refreshRecentSessions = useCallback(async () => {
    try {
      setRecentSessions(await listSessions());
    } catch {
      setRecentSessions([]);
    }
  }, []);

  const loadSavedSession = useCallback(
    async (session: SavedSession, statusMessage?: string) => {
      const sizes = await (await loadPdfEngine()).getPageSizes(session.bytes);
      const pageCount = sizes.length;
      const loaded: LoadedPdf = {
        name: session.name,
        bytes: session.bytes,
        pageCount,
        fingerprint: session.id,
      };
      const savedEditState = session.editState ?? {
        operations: session.operations ?? [],
        past: [],
        future: [],
      };
      await loadPdfState(loaded, savedEditState, sizes);
      setPageIndex(Math.min(session.pageIndex ?? 0, Math.max(0, pageCount - 1)));
      setScale(session.scale ?? 1.18);
      setRotation(session.rotation ?? 0);
      setStatus(statusMessage ?? `${session.name} restored from this browser`);
    },
    [loadPdfState],
  );

  const openFile = useCallback(
    async (file: File, password?: string): Promise<boolean> => {
      if (!password) {
        const validation = await validatePdfFile(file);
        if (!validation.ok) {
          setStatus(validation.reason);
          return false;
        }
      }
      setIsBusy(true);
      setStatus(`Opening ${file.name}...`);
      try {
        const loaded = await (await loadPdfEngine()).loadDocument(file, password);
        await loadPdfState(loaded);
        setPageIndex(0);
        setStatus(`${loaded.name} opened · ${loaded.pageCount} pages · local session`);
        return true;
      } catch (error) {
        if (error instanceof Error && /password/i.test(error.message)) {
          const passwordValue = window.prompt("This PDF is password protected. Enter password:");
          if (passwordValue) {
            return openFile(file, passwordValue);
          }
        }
        setStatus(error instanceof Error ? error.message : "Could not open PDF.");
        return false;
      } finally {
        setIsBusy(false);
      }
    },
    [loadPdfState],
  );

  const openBlank = useCallback(async (): Promise<boolean> => {
    setIsBusy(true);
    setStatus("Creating blank PDF...");
    try {
      const loaded = await (await loadPdfEngine()).createBlankDocument();
      await loadPdfState(loaded);
      setPageIndex(0);
      setStatus("Blank PDF created · local session");
      return true;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not create blank PDF.");
      return false;
    } finally {
      setIsBusy(false);
    }
  }, [loadPdfState]);

  const saveCurrentSession = useCallback(
    async () => {
      if (!document) return;
      const sessionId = document.fingerprint ?? document.name;
      await saveSession({
        id: sessionId,
        name: document.name,
        updatedAt: Date.now(),
        bytes: document.bytes,
        pageIndex,
        scale,
        rotation,
        operations: editState.operations,
        editState: {
          operations: editState.operations,
          past: editState.past,
          future: editState.future,
        },
      });
      await refreshRecentSessions();
    },
    [
      document,
      editState.future,
      editState.operations,
      editState.past,
      pageIndex,
      refreshRecentSessions,
      rotation,
      scale,
    ],
  );

  useEffect(() => {
    if (!document) return;
    const timeout = window.setTimeout(() => {
      saveCurrentSession().catch(() => undefined);
    }, 600);
    return () => window.clearTimeout(timeout);
  }, [
    document,
    editState.future,
    editState.operations,
    editState.past,
    pageIndex,
    rotation,
    saveCurrentSession,
    scale,
  ]);

  const restoreLatestSession = useCallback(async (): Promise<boolean> => {
    setIsBusy(true);
    try {
      const latest = await getLatestSession();
      await refreshRecentSessions();
      if (!latest) {
        setStatus("Drop a PDF to start. Files stay in this browser.");
        return false;
      }
      await loadSavedSession(latest, `${latest.name} restored from this browser`);
      return true;
    } catch {
      setStatus("Drop a PDF to start. Files stay in this browser.");
      return false;
    } finally {
      setIsBusy(false);
    }
  }, [loadSavedSession, refreshRecentSessions]);

  const resumeSession = useCallback(
    async (id: string): Promise<boolean> => {
      setIsBusy(true);
      try {
        const session = await getSession(id);
        if (!session) {
          setStatus("Saved session was not found.");
          return false;
        }
        await loadSavedSession(session);
        return true;
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "Could not restore saved session.");
        return false;
      } finally {
        setIsBusy(false);
      }
    },
    [loadSavedSession],
  );

  const removeSavedSession = useCallback(
    async (id: string) => {
      try {
        await deleteSession(id);
        await refreshRecentSessions();
        setStatus("Local session removed from this browser.");
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "Could not remove local session.");
      }
    },
    [refreshRecentSessions],
  );

  const clearSavedSessions = useCallback(async () => {
    try {
      await clearSessions();
      await refreshRecentSessions();
      setStatus("All local sessions removed from this browser.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not clear local sessions.");
    }
  }, [refreshRecentSessions]);

  const returnHome = useCallback(async () => {
    await saveCurrentSession().catch(() => undefined);
    setDocument(null);
    setTextItems([]);
    setDocumentFonts({});
    setPageSizes([]);
    setImportedLinkAnnotationIds([]);
    setPageIndex(0);
    setRotation(0);
    setActiveTool("select");
    dispatch({ type: "reset" });
    await refreshRecentSessions();
    setStatus("Choose another PDF or resume a local session.");
  }, [refreshRecentSessions, saveCurrentSession]);

  const addOperation = useCallback((operation: EditOperation) => {
    dispatch({ type: "add", operation });
    setStatus(`${operation.type.replace("-", " ")} added`);
  }, []);

  const addOperations = useCallback((operations: EditOperation[]) => {
    if (operations.length === 0) return;
    dispatch({ type: "add-many", operations });
    setStatus(
      operations.length === 1 ? `${operations[0].type.replace("-", " ")} added` : `${operations.length} edits added`,
    );
  }, []);

  const updateOperation = useCallback((id: string, patch: EditOperationPatch) => {
    dispatch({ type: "update", id, patch });
  }, []);

  const removeSelected = useCallback(() => {
    if (editState.selectedIds.length === 0) return;
    dispatch({ type: "remove-many", ids: editState.selectedIds });
    setStatus(
      editState.selectedIds.length === 1 ? "Selection removed" : `${editState.selectedIds.length} objects removed`,
    );
  }, [editState.selectedIds]);

  const removeOperation = useCallback((id: string) => {
    dispatch({ type: "remove", id });
    setStatus("Selection removed");
  }, []);

  const removeOperations = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    dispatch({ type: "remove-many", ids });
    setStatus(ids.length === 1 ? "Selection removed" : `${ids.length} objects removed`);
  }, []);

  const replaceOperations = useCallback((replacements: OperationReplacement[]) => {
    if (replacements.length === 0) return;
    dispatch({ type: "replace-many", replacements });
    setStatus(replacements.length === 1 ? "Stroke erased" : `${replacements.length} strokes erased`);
  }, []);

  const translateOperations = useCallback((ids: string[], dx: number, dy: number) => {
    dispatch({ type: "translate", ids, dx, dy });
  }, []);

  const duplicateSelected = useCallback(() => {
    const selected = getSelectedOperations(editState);
    if (selected.length === 0) return;
    const duplicates = selected.map(duplicateOperation);
    dispatch({ type: "add-many", operations: duplicates });
    // `add-many` selects only the last added op; a group duplicate must keep
    // the whole new group selected so it can be dragged/styled as a unit.
    if (duplicates.length > 1) {
      dispatch({ type: "select", ids: duplicates.map((operation) => operation.id) });
    }
    setStatus(selected.length === 1 ? "Duplicate added" : `${selected.length} duplicates added`);
  }, [editState]);

  const updateDocumentBytes = useCallback(
    async (
      bytes: Uint8Array,
      nextPageIndex = pageIndex,
      statusMessage = "Document updated",
      // Applied to the live operations for the next PDF revision. Each byte
      // mutation is recorded as its own document boundary,
      // so earlier snapshots deliberately stay in the coordinate system of the
      // exact PDF revision they belong to. Defaults to identity for rotation.
      shiftOperations: (operations: EditOperation[]) => EditOperation[] = (operations) => operations,
      // Derives the next revision's text (and, when known, page sizes) from the
      // current one. Without it (a crop moves page content) the new bytes are
      // extracted again.
      derive?: {
        content: (content: ExtractedContent) => ExtractedContent;
        sizes?: (sizes: Array<{ width: number; height: number }>) => Array<{ width: number; height: number }>;
      },
    ) => {
      /* v8 ignore next -- all callers (insert/delete/rotate page) already early-return when document is null, so this guard never observes a null document */
      if (!document) return;
      const engine = await loadPdfEngine();
      const sizes = derive?.sizes ? derive.sizes(pageSizes) : await engine.getPageSizes(bytes);
      const current = extractionCache.current.get(document.bytes);
      const content = derive && current
        ? derive.content(current)
        : carryOverFontKeys(documentFonts, await engine.extractTextAndFonts(bytes));
      const next: LoadedPdf = {
        ...document,
        bytes,
        pageCount: sizes.length,
        // Keep the session identity stable across in-place page mutations —
        // re-minting per mutation made every autosave write a brand-new
        // IndexedDB row, orphaning the previous one. Mint only when the
        // document never had a fingerprint.
        fingerprint: document.fingerprint ?? `${document.name}-${Date.now()}`,
      };
      const operations = shiftOperations(editState.operations)
        .filter((operation) => operation.pageIndex < next.pageCount);
      const nextEditState = editReducer(editState, {
        type: "document-edit",
        operations,
        label: statusMessage,
        beforeDocument: { bytes: document.bytes, pageIndex },
      });
      await hydratePdfState(next, sizes, content);
      dispatch({
        type: "reset",
        operations: nextEditState.operations,
        past: nextEditState.past,
        future: nextEditState.future,
      });
      setPageIndex(Math.min(nextPageIndex, Math.max(0, next.pageCount - 1)));
      setStatus(statusMessage);
    },
    [document, documentFonts, editState, hydratePdfState, pageIndex, pageSizes],
  );

  const insertPageAfter = useCallback(async () => {
    if (!document) return;
    await runDocumentMutation(async () => {
      try {
        const bytes = await (await loadPdfEngine()).insertBlankPage(document.bytes, pageIndex);
        await updateDocumentBytes(
          bytes,
          pageIndex + 1,
          "Blank page inserted",
          (operations) => shiftOperationsForInsertedPage(operations, pageIndex + 1),
          // The blank page copies the current page's MediaBox, which page sizes
          // (CropBoxes) do not record, so sizes are read from the new bytes.
          { content: (content) => extractedContentAfterInsert(content, pageIndex + 1) },
        );
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "Could not insert page.");
      }
    });
  }, [document, pageIndex, runDocumentMutation, updateDocumentBytes]);

  const deleteCurrentPage = useCallback(async () => {
    if (!document) return;
    await runDocumentMutation(async () => {
      try {
        const bytes = await (await loadPdfEngine()).deletePage(document.bytes, pageIndex);
        await updateDocumentBytes(
          bytes,
          Math.max(0, pageIndex - 1),
          "Page deleted",
          (operations) => shiftOperationsForDeletedPage(operations, pageIndex),
          {
            content: (content) => extractedContentAfterDelete(content, pageIndex),
            sizes: (sizes) => sizes.filter((_, index) => index !== pageIndex),
          },
        );
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "Could not delete page.");
      }
    });
  }, [document, pageIndex, runDocumentMutation, updateDocumentBytes]);

  const rotateCurrentPage = useCallback(async () => {
    if (!document) return;
    await runDocumentMutation(async () => {
      try {
        const bytes = await (await loadPdfEngine()).rotatePage(document.bytes, pageIndex);
        // /Rotate only changes how the page is shown: PDF.js reports the same
        // text geometry and the CropBox stays, so both carry over unchanged.
        await updateDocumentBytes(bytes, pageIndex, "Page rotated", undefined, {
          content: (content) => content,
          sizes: (sizes) => sizes,
        });
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "Could not rotate page.");
      }
    });
  }, [document, pageIndex, runDocumentMutation, updateDocumentBytes]);

  const restoreDocumentSnapshot = useCallback(
    async (snapshot: DocumentSnapshot, nextEditState: EditState, statusMessage: string) => {
      /* v8 ignore next -- snapshot restoration is only reached from history entries created while a document is loaded, and returnHome clears that history */
      if (!document) return;
      const sizes = await (await loadPdfEngine()).getPageSizes(snapshot.bytes);
      const next: LoadedPdf = {
        ...document,
        bytes: snapshot.bytes,
        pageCount: sizes.length,
        /* v8 ignore next -- every document mutation mints a missing fingerprint before it can create a restorable snapshot */
        fingerprint: document.fingerprint ?? `${document.name}-${Date.now()}`,
      };
      // `hydratePdfState` parses first and only mutates React state after both
      // parsing jobs succeed, so a corrupt history snapshot cannot leave the
      // document and reducer on different revisions.
      await hydratePdfState(next, sizes);
      dispatch({
        type: "reset",
        operations: nextEditState.operations,
        past: nextEditState.past,
        future: nextEditState.future,
      });
      setPageIndex(Math.min(snapshot.pageIndex, Math.max(0, next.pageCount - 1)));
      setStatus(statusMessage);
    },
    [document, hydratePdfState],
  );

  const undo = useCallback(async () => {
    if (documentMutationPendingRef.current) return;
    const previous = editState.past.at(-1);
    if (!previous || !document) return;
    const snapshot = previous.documentSnapshot;
    if (!snapshot) {
      dispatch({ type: "undo" });
      return;
    }
    const currentDocument = { bytes: document.bytes, pageIndex };
    const nextEditState = editReducer(editState, { type: "undo", currentDocument });
    await runDocumentMutation(async () => {
      try {
        await restoreDocumentSnapshot(snapshot, nextEditState, `${previous.label} undone`);
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "Could not undo the document change.");
      }
    });
  }, [document, editState, pageIndex, restoreDocumentSnapshot, runDocumentMutation]);

  const redo = useCallback(async () => {
    if (documentMutationPendingRef.current) return;
    const next = editState.future[0];
    if (!next || !document) return;
    const snapshot = next.documentSnapshot;
    if (!snapshot) {
      dispatch({ type: "redo" });
      return;
    }
    const currentDocument = { bytes: document.bytes, pageIndex };
    const nextEditState = editReducer(editState, { type: "redo", currentDocument });
    await runDocumentMutation(async () => {
      try {
        await restoreDocumentSnapshot(snapshot, nextEditState, `${next.label} redone`);
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "Could not redo the document change.");
      }
    });
  }, [document, editState, pageIndex, restoreDocumentSnapshot, runDocumentMutation]);

  const cropPages = useCallback(async (rect: PdfRect, scope: "current" | "all") => {
    if (!document) return;
    // pageSizes comes from PdfEngine.getPageSizes, which reports the visible
    // CropBox. The selection rect is also stage-relative to that visible box,
    // so these fractions can be applied directly to the engine's CropBox.
    const visibleSize = pageSizes[pageIndex];
    if (!visibleSize) {
      setStatus("Could not determine the page size for cropping.");
      return;
    }
    await runDocumentMutation(async () => {
      setStatus(scope === "all" ? "Cropping all pages..." : "Cropping current page...");
      try {
        const result = await (await loadPdfEngine()).cropPages(
          document.bytes,
          {
            x: rect.x / visibleSize.width,
            y: rect.y / visibleSize.height,
            width: rect.width / visibleSize.width,
            height: rect.height / visibleSize.height,
          },
          scope === "all" ? { kind: "all" } : { kind: "current", pageIndex },
        );
        await updateDocumentBytes(
          result.bytes,
          pageIndex,
          scope === "all" ? "All pages cropped" : `Page ${pageIndex + 1} cropped`,
          (operations) => remapOperationsForCroppedPages(operations, result.cropBounds),
        );
        setActiveTool("select");
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "Could not crop the document.");
      }
    });
  }, [document, pageIndex, pageSizes, runDocumentMutation, updateDocumentBytes]);

  const restoreHistoryEntry = useCallback(async (id: string) => {
    if (documentMutationPendingRef.current) return;
    const index = editState.past.findIndex((entry) => entry.id === id);
    const entry = editState.past[index];
    if (!entry) return;
    // A normal overlay checkpoint before a crop has no bytes of its own. The
    // first document boundary at or after it stores the exact revision those
    // operations belong to. If none exists, the current bytes are already right.
    const targetDocument = editState.past
      .slice(index)
      .find((candidate) => candidate.documentSnapshot)
      ?.documentSnapshot;
    const currentDocument = targetDocument && document ? { bytes: document.bytes, pageIndex } : undefined;
    const nextEditState = editReducer(editState, { type: "restore-history", id, currentDocument });
    if (!targetDocument) {
      dispatch({ type: "restore-history", id });
      setStatus("Restored selected edit checkpoint");
      return;
    }
    /* v8 ignore next -- a document snapshot can only exist in history while its loaded document is still active */
    if (!document) return;
    await runDocumentMutation(async () => {
      try {
        await restoreDocumentSnapshot(targetDocument, nextEditState, "Restored selected edit checkpoint");
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "Could not restore that document checkpoint.");
      }
    });
  }, [document, editState, pageIndex, restoreDocumentSnapshot, runDocumentMutation]);

  const runExport = useCallback(
    async (format: ExportFormat) => {
      if (!document) return;
      setIsBusy(true);
      setStatus(`Exporting ${format.toUpperCase()}...`);
      try {
        const result = await (await loadExportPipeline()).export(format, {
          filename: document.name,
          bytes: document.bytes,
          operations: editState.operations,
          textItems,
          fonts: documentFonts,
          suppressLinkAnnotationIds: importedLinkAnnotationIds,
        });
        const skipped = result.skippedOperations.length;
        // The write failure isn't always a font-encoding issue (image decode
        // errors, pdf-lib internal issues, etc. can hit the same per-operation
        // catch) — keep the status honest about what's known (something failed)
        // without over-claiming why. The real cause is logged to the console.
        setStatus(
          skipped > 0
            ? `${format.toUpperCase()} exported · ${skipped} ${skipped === 1 ? "edit" : "edits"} skipped (could not be written — see console for details)`
            : `${format.toUpperCase()} exported`,
        );
      } catch (error) {
        setStatus(error instanceof Error ? error.message : `Could not export ${format}.`);
      } finally {
        setIsBusy(false);
      }
    },
    [document, documentFonts, editState.operations, importedLinkAnnotationIds, textItems],
  );

  return {
    document,
    textItems,
    pageTextItems,
    documentFonts,
    pageSizes,
    pageIndex,
    scale,
    activeTool,
    rotation,
    status,
    isBusy,
    recentSessions,
    editState,
    selectedOperation,
    visibleOperations,
    pageStageRef,
    dispatch,
    setPageIndex,
    setScale,
    setActiveTool,
    setRotation,
    setStatus,
    refreshRecentSessions,
    openFile,
    openBlank,
    restoreLatestSession,
    resumeSession,
    removeSavedSession,
    clearSavedSessions,
    returnHome,
    addOperation,
    addOperations,
    updateOperation,
    removeSelected,
    removeOperation,
    removeOperations,
    replaceOperations,
    translateOperations,
    duplicateSelected,
    undo,
    redo,
    insertPageAfter,
    deleteCurrentPage,
    rotateCurrentPage,
    cropPages,
    restoreHistoryEntry,
    runExport,
  };
}

export type EditorController = ReturnType<typeof useEditorController>;
