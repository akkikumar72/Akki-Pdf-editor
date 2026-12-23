import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import type { EditHistoryEntry, EditState } from "../src/state/editModel";
import type { EditorController } from "../src/state/useEditorController";
import type { EditOperation, EditorTool, LoadedPdf, TextItem } from "../src/types/editor";

type AppShellStubProps = {
  header: ReactNode;
  rail: ReactNode;
  inspector?: ReactNode;
  status: ReactNode;
  children: ReactNode;
};

type ToolRibbonStubProps = {
  canUndo: boolean;
  canRedo: boolean;
  disabled: boolean;
  scale: number;
  documentName: string;
  onHome: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onRemove: () => void;
  onDeletePage: () => void;
  onInsertPage: () => void;
  onRotatePage: () => void;
  onRestoreHistory: (id: string) => void;
  onExport: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
};

type PageRailStubProps = {
  activePage: number;
  pageCount: number;
  onSelect: (index: number) => void;
  disabled?: boolean;
  onDuplicatePage?: (index: number) => void;
  onMovePage?: (fromIndex: number, toIndex: number) => void;
};

type InspectorStubProps = {
  operationCount: number;
  pageTextItems: TextItem[];
  onUpdate: (id: string, patch: Partial<EditOperation>) => void;
  onExport: () => void;
  onClose?: () => void;
  onReorderSelected?: (direction: "forward" | "backward" | "front" | "back") => void;
};

type StatusBarStubProps = {
  documentName: string;
  isBusy: boolean;
  onSelectPage?: (pageIndex: number) => void;
};

type PdfCanvasStubProps = {
  activeTool: EditorTool;
  disabled?: boolean;
  pageIndex: number;
  selectedIds: string[];
  onDraggingChange: (count: number) => void;
  onNotice: (message: string) => void;
  onOperationAdd: (operation: Partial<EditOperation>) => void;
  onOperationsAdd: (operations: Partial<EditOperation>[]) => void;
  onOperationRemove: (id: string) => void;
  onOperationsRemove: (ids: string[]) => void;
  onOperationsReplace: (replacements: Array<{ id: string; operations: Partial<EditOperation>[] }>) => void;
  onOperationSelect: (ids: string[], additive?: boolean) => void;
  onOperationsTranslate: (ids: string[], dx: number, dy: number) => void;
  onOperationUpdate: (id: string, patch: Partial<EditOperation>) => void;
  onPropertiesOpen: () => void;
  onScaleChange?: (updater: (scale: number) => number) => void;
};

const navigateSpy = vi.fn();
vi.mock("react-router-dom", async (orig) => ({
  ...(await orig<typeof import("react-router-dom")>()),
  useNavigate: () => navigateSpy,
}));

// ---- stub heavy children; each exposes its props through buttons/spans ----
vi.mock("../src/components/AppShell", () => ({
  AppShell: ({ header, rail, inspector, status, children }: AppShellStubProps) => (
    <div data-testid="app-shell">
      <div data-testid="header">{header}</div>
      <div data-testid="rail">{rail}</div>
      <div data-testid="status">{status}</div>
      <div data-testid="inspector">{inspector}</div>
      <div data-testid="children">{children}</div>
    </div>
  ),
}));

vi.mock("../src/components/ToolRibbon", () => ({
  ToolRibbon: (props: ToolRibbonStubProps) => (
    <div data-testid="tool-ribbon">
      <span data-testid="canUndo">{String(props.canUndo)}</span>
      <span data-testid="canRedo">{String(props.canRedo)}</span>
      <span data-testid="disabled">{String(props.disabled)}</span>
      <span data-testid="scale">{props.scale}</span>
      <span data-testid="toolbar-document-name">{props.documentName}</span>
      <button onClick={props.onHome}>home</button>
      <button onClick={props.onUndo}>undo</button>
      <button onClick={props.onRedo}>redo</button>
      <button onClick={props.onRemove}>remove</button>
      <button onClick={props.onDeletePage}>delete-page</button>
      <button onClick={props.onInsertPage}>insert-page</button>
      <button onClick={props.onRotatePage}>rotate-page</button>
      <button onClick={() => props.onRestoreHistory("h1")}>restore-history</button>
      <button onClick={props.onExport}>export</button>
      <button onClick={props.onZoomIn}>zoom-in</button>
      <button onClick={props.onZoomOut}>zoom-out</button>
    </div>
  ),
}));

vi.mock("../src/components/PageRail", () => ({
  PageRail: (props: PageRailStubProps) => (
    <div data-testid="page-rail">
      <span data-testid="active-page">{props.activePage}</span>
      <span data-testid="page-count">{props.pageCount}</span>
      <button onClick={() => props.onSelect(2)}>select-page</button>
      <button disabled={props.disabled} onClick={() => props.onDuplicatePage?.(1)}>duplicate-page</button>
      <button disabled={props.disabled} onClick={() => props.onMovePage?.(2, 0)}>move-page</button>
    </div>
  ),
}));

vi.mock("../src/components/Inspector", () => ({
  Inspector: (props: InspectorStubProps) => (
    <div data-testid="inspector-cmp">
      <span data-testid="op-count">{props.operationCount}</span>
      <span data-testid="page-text-count">{props.pageTextItems.length}</span>
      <button onClick={() => props.onUpdate("id-1", { text: "x" })}>inspector-update</button>
      <button onClick={props.onExport}>inspector-export</button>
      <button onClick={props.onClose}>close-properties</button>
      <button onClick={() => props.onReorderSelected?.("front")}>inspector-reorder</button>
    </div>
  ),
}));

vi.mock("../src/components/StatusBar", () => ({
  StatusBar: (props: StatusBarStubProps) => (
    <div data-testid="status-bar">
      <span data-testid="doc-name">{props.documentName}</span>
      <span data-testid="status-busy">{String(props.isBusy)}</span>
      <button onClick={() => props.onSelectPage?.(1)}>status-select-page</button>
    </div>
  ),
}));

vi.mock("../src/components/PdfCanvas", () => ({
  PdfCanvas: (props: PdfCanvasStubProps) => (
    <div data-testid="pdf-canvas">
      <span data-testid="canvas-tool">{props.activeTool}</span>
      <span data-testid="canvas-disabled">{String(Boolean(props.disabled))}</span>
      <span data-testid="canvas-page">{props.pageIndex}</span>
      <button onClick={() => props.onNotice("hi")}>canvas-notice</button>
      <button onClick={() => props.onOperationAdd({ id: "o" })}>canvas-add</button>
      <button onClick={() => props.onOperationsAdd([{ id: "o1" }, { id: "o2" }])}>canvas-add-many</button>
      <button onClick={() => props.onOperationRemove("o")}>canvas-remove</button>
      <button onClick={() => props.onOperationsRemove(["o1", "o2"])}>canvas-remove-many</button>
      <button onClick={() => props.onOperationsReplace([{ id: "o1", operations: [] }])}>canvas-replace-many</button>
      <button onClick={() => props.onOperationSelect(["o"], true)}>canvas-select</button>
      <button onClick={() => props.onOperationsTranslate(["o1", "o2"], 4, 5)}>canvas-translate</button>
      <button onClick={() => props.onDraggingChange(2)}>canvas-dragging</button>
      <button onClick={() => props.onOperationUpdate("o", { text: "y" })}>canvas-update</button>
      <button onClick={props.onPropertiesOpen}>canvas-properties</button>
      <button onClick={() => props.onScaleChange?.((value) => value + 1)}>canvas-scale</button>
    </div>
  ),
}));


import { EditorContext } from "../src/state/editorContext";
import { EditorRoute } from "../src/routes/EditorRoute";

const DOC: LoadedPdf = { name: "doc.pdf", bytes: new Uint8Array([1]), pageCount: 3, fingerprint: "fp" };

function makeController(overrides: Partial<EditorController> = {}): EditorController {
  return {
    document: DOC,
    isBusy: false,
    restoreLatestSession: vi.fn(async () => true),
    activeTool: "select",
    scale: 1.18,
    pageIndex: 0,
    status: "Ready",
    textItems: [],
    pageTextItems: [],
    pageSizes: [{ width: 612, height: 792 }],
    selectedOperation: undefined,
    visibleOperations: [],
    pageStageRef: { current: null },
    editState: { past: [], future: [], operations: [], selectedIds: [] },
    dispatch: vi.fn(),
    runExport: vi.fn(),
    returnHome: vi.fn(async () => undefined),
    removeSelected: vi.fn(),
    deleteCurrentPage: vi.fn(),
    insertPageAfter: vi.fn(),
    rotateCurrentPage: vi.fn(),
    duplicatePage: vi.fn(),
    movePage: vi.fn(),
    restoreHistoryEntry: vi.fn(),
    setActiveTool: vi.fn(),
    setScale: vi.fn(),
    setPageIndex: vi.fn(),
    setStatus: vi.fn(),
    addOperation: vi.fn(),
    addOperations: vi.fn(),
    removeOperation: vi.fn(),
    removeOperations: vi.fn(),
    replaceOperations: vi.fn(),
    translateOperations: vi.fn(),
    duplicateSelected: vi.fn(),
    copySelected: vi.fn(() => true),
    pasteClipboard: vi.fn(() => true),
    selectAllOnPage: vi.fn(),
    reorderSelected: vi.fn(),
    updateOperation: vi.fn(),
    undo: vi.fn(async () => undefined),
    redo: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as EditorController;
}

function clickSidebarTool(tool: EditorTool) {
  fireEvent.click(document.querySelector(`.workspace-tool-grid [data-tool="${tool}"]`) as HTMLElement);
}

function renderRoute(controller: EditorController) {
  return render(
    <MemoryRouter>
      <EditorContext.Provider value={controller}>
        <EditorRoute />
      </EditorContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  navigateSpy.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("EditorRoute - no document", () => {
  it("does not navigate from the !restored branch when a session is restored", async () => {
    // restored === true so the `if (!restored) navigate` branch is skipped; the
    // single navigate call comes from the follow-up effect run (restoreChecked=true).
    const restoreLatestSession = vi.fn(async () => true);
    renderRoute(makeController({ document: null, restoreLatestSession }));
    expect(screen.getByText("Loading editor…")).toBeInTheDocument();
    await waitFor(() => expect(restoreLatestSession).toHaveBeenCalled());
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith("/", { replace: true }));
    expect(navigateSpy).toHaveBeenCalledTimes(1);
  });

  it("navigates home when no session is restored", async () => {
    const restoreLatestSession = vi.fn(async () => false);
    renderRoute(makeController({ document: null, restoreLatestSession }));
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith("/", { replace: true }));
  });

  it("shows the busy restoring message while busy", () => {
    renderRoute(makeController({ document: null, isBusy: true }));
    expect(screen.getByText("Restoring your document…")).toBeInTheDocument();
  });

  it("navigates home immediately when restore was already checked but doc still null", async () => {
    // restoreLatestSession resolves true (so setRestoreChecked(true)) but document
    // stays null, so the effect re-runs with restoreChecked=true -> navigate home.
    const restoreLatestSession = vi.fn(async () => true);
    renderRoute(makeController({ document: null, restoreLatestSession }));
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith("/", { replace: true }));
  });

  it("cancels the pending restore on unmount without setting state", async () => {
    let resolveRestore: (value: boolean) => void = () => {};
    const restoreLatestSession = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveRestore = resolve;
        }),
    );
    const { unmount } = renderRoute(makeController({ document: null, restoreLatestSession }));
    unmount();
    await act(async () => {
      resolveRestore(false);
      await Promise.resolve();
    });
    // cancelled === true so neither navigate nor setRestoreChecked runs
    expect(navigateSpy).not.toHaveBeenCalled();
  });
});

describe("EditorRoute - with document", () => {
  it("renders the full shell and forwards core props", () => {
    renderRoute(makeController());
    expect(screen.getByTestId("app-shell")).toBeInTheDocument();
    expect(screen.getByTestId("canvas-tool").textContent).toBe("select");
    expect(screen.getByTestId("doc-name").textContent).toBe("doc.pdf");
    expect(screen.getByTestId("toolbar-document-name").textContent).toBe("doc.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Pages" }));
    expect(screen.getByTestId("page-count").textContent).toBe("3");
    expect(screen.queryByTestId("inspector-cmp")).toBeNull();
  });

  it("computes canUndo/canRedo from history length", () => {
    renderRoute(
      makeController({
        editState: {
          past: [{ id: "p" }] as Pick<EditHistoryEntry, "id">[] as EditHistoryEntry[],
          future: [{ id: "f" }] as Pick<EditHistoryEntry, "id">[] as EditHistoryEntry[],
          operations: [],
          selectedIds: [],
        } satisfies EditState,
      }),
    );
    expect(screen.getByTestId("canUndo").textContent).toBe("true");
    expect(screen.getByTestId("canRedo").textContent).toBe("true");
  });

  it("keeps the properties-selection effect idle while an operation remains selected", () => {
    renderRoute(
      makeController({
        editState: {
          past: [],
          future: [],
          operations: [],
          selectedIds: ["selected"],
        },
      }),
    );

    expect(screen.getByTestId("app-shell")).toBeInTheDocument();
  });

  it("fires the ToolRibbon handlers", () => {
    const controller = makeController();
    renderRoute(controller);

    fireEvent.click(screen.getByText("home"));
    expect(navigateSpy).toHaveBeenCalledWith("/");
    expect(controller.returnHome).toHaveBeenCalled();

    fireEvent.click(screen.getByText("undo"));
    expect(controller.undo).toHaveBeenCalled();
    fireEvent.click(screen.getByText("redo"));
    expect(controller.redo).toHaveBeenCalled();

    fireEvent.click(screen.getByText("remove"));
    expect(controller.removeSelected).toHaveBeenCalled();
    fireEvent.click(screen.getByText("delete-page"));
    expect(controller.deleteCurrentPage).toHaveBeenCalled();
    fireEvent.click(screen.getByText("insert-page"));
    expect(controller.insertPageAfter).toHaveBeenCalled();
    fireEvent.click(screen.getByText("rotate-page"));
    expect(controller.rotateCurrentPage).toHaveBeenCalled();
    fireEvent.click(screen.getByText("restore-history"));
    expect(controller.restoreHistoryEntry).toHaveBeenCalledWith("h1");
    clickSidebarTool("text");
    expect(controller.setActiveTool).toHaveBeenCalledWith("text");
    fireEvent.click(screen.getByText("export"));
    expect(controller.runExport).toHaveBeenCalled();
  });

  it("inserts Cross immediately at the page center and returns to Select", () => {
    const controller = makeController({ scale: 1 });
    renderRoute(controller);

    clickSidebarTool("mark-cross");

    expect(controller.addOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "form-mark",
        mark: "cross",
        pageIndex: 0,
        rect: { x: 295, y: 385, width: 22, height: 22 },
      }),
    );
    expect(controller.setActiveTool).toHaveBeenCalledWith("select");
    expect(controller.setStatus).toHaveBeenCalledWith("Cross inserted at page center");
  });

  it("reports when Cross cannot resolve the current page size", () => {
    const controller = makeController({ pageSizes: [] });
    renderRoute(controller);

    clickSidebarTool("mark-cross");

    expect(controller.addOperation).not.toHaveBeenCalled();
    expect(controller.setActiveTool).not.toHaveBeenCalled();
    expect(controller.setStatus).toHaveBeenCalledWith("Could not determine the page center for Cross.");
  });

  it("arms Crop directly without a separate view-rotation reset", () => {
    const controller = makeController();
    renderRoute(controller);

    clickSidebarTool("crop");

    expect(controller.setActiveTool).toHaveBeenCalledWith("crop");
  });

  it("applies the zoom-in and zoom-out updater functions", () => {
    const controller = makeController();
    renderRoute(controller);

    fireEvent.click(screen.getByText("zoom-in"));
    const zoomInUpdater = (controller.setScale as unknown as Mock).mock.calls[0][0] as (n: number) => number;
    expect(zoomInUpdater(1)).toBeCloseTo(1.1);
    expect(zoomInUpdater(2.4)).toBe(2.4); // clamped to max

    fireEvent.click(screen.getByText("zoom-out"));
    const zoomOutUpdater = (controller.setScale as unknown as Mock).mock.calls[1][0] as (n: number) => number;
    expect(zoomOutUpdater(1)).toBeCloseTo(0.9);
    expect(zoomOutUpdater(0.2)).toBe(0.2); // clamped to min
  });

  it("wires the PageRail, Inspector, and PdfCanvas callbacks", () => {
    const controller = makeController();
    renderRoute(controller);

    fireEvent.click(screen.getByRole("button", { name: "Pages" }));
    fireEvent.click(screen.getByText("select-page"));
    expect(controller.setPageIndex).toHaveBeenCalledWith(2);
    fireEvent.click(screen.getByText("duplicate-page"));
    expect(controller.duplicatePage).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByText("move-page"));
    expect(controller.movePage).toHaveBeenCalledWith(2, 0);

    fireEvent.click(screen.getByText("canvas-properties"));
    fireEvent.click(screen.getByText("inspector-update"));
    expect(controller.updateOperation).toHaveBeenCalledWith("id-1", { text: "x" });
    fireEvent.click(screen.getByText("inspector-export"));
    expect(controller.runExport).toHaveBeenCalled();

    fireEvent.click(screen.getByText("canvas-notice"));
    expect(controller.setStatus).toHaveBeenCalledWith("hi");
    fireEvent.click(screen.getByText("canvas-add"));
    expect(controller.addOperation).toHaveBeenCalledWith({ id: "o" });
    fireEvent.click(screen.getByText("canvas-remove"));
    expect(controller.removeOperation).toHaveBeenCalledWith("o");
    fireEvent.click(screen.getByText("canvas-remove-many"));
    expect(controller.removeOperations).toHaveBeenCalledWith(["o1", "o2"]);
    fireEvent.click(screen.getByText("canvas-replace-many"));
    expect(controller.replaceOperations).toHaveBeenCalledWith([{ id: "o1", operations: [] }]);
    fireEvent.click(screen.getByText("canvas-select"));
    expect(controller.dispatch).toHaveBeenCalledWith({ type: "select", ids: ["o"], additive: true });
    fireEvent.click(screen.getByText("canvas-translate"));
    expect(controller.translateOperations).toHaveBeenCalledWith(["o1", "o2"], 4, 5);
    fireEvent.click(screen.getByText("canvas-update"));
    expect(controller.updateOperation).toHaveBeenCalledWith("o", { text: "y" });
    // onDraggingChange feeds the StatusBar's movingCount state without crashing.
    fireEvent.click(screen.getByText("canvas-dragging"));
    fireEvent.click(screen.getByText("status-select-page"));
    expect(controller.setPageIndex).toHaveBeenLastCalledWith(1);
    fireEvent.click(screen.getByText("canvas-scale"));
    const scaleUpdater = (controller.setScale as Mock).mock.lastCall?.[0] as (n: number) => number;
    expect(scaleUpdater(1)).toBe(2);
  });

  it("wires the batch add-operations callback through to the controller", () => {
    const controller = makeController();
    renderRoute(controller);
    fireEvent.click(screen.getByText("canvas-add-many"));
    expect(controller.addOperations).toHaveBeenCalledWith([{ id: "o1" }, { id: "o2" }]);
  });

  it("forwards the controller's pageTextItems to canvas and inspector", () => {
    const controller = makeController({
      pageIndex: 1,
      pageTextItems: [{ str: "b", pageIndex: 1, rect: { x: 0, y: 0, width: 1, height: 1 } }] satisfies TextItem[],
    });
    renderRoute(controller);
    fireEvent.click(screen.getByText("canvas-properties"));
    expect(screen.getByTestId("page-text-count").textContent).toBe("1");
    expect(screen.getByTestId("canvas-page").textContent).toBe("1");
  });

  it("closes the properties drawer from its close action and Escape", async () => {
    renderRoute(makeController());
    fireEvent.click(screen.getByText("canvas-properties"));
    expect(screen.getByTestId("inspector-cmp")).toBeInTheDocument();
    fireEvent.click(screen.getByText("close-properties"));
    expect(screen.queryByTestId("inspector-cmp")).toBeNull();

    fireEvent.click(screen.getByText("canvas-properties"));
    fireEvent.keyDown(window, { key: "Enter" });
    expect(screen.getByTestId("inspector-cmp")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("inspector-cmp")).toBeNull());
  });

  it("keeps Properties open when a later gesture listener handles Escape", async () => {
    renderRoute(makeController());
    fireEvent.click(screen.getByText("canvas-properties"));
    const preventGestureEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") event.preventDefault();
    };
    window.addEventListener("keydown", preventGestureEscape);
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });

    await act(async () => {
      window.dispatchEvent(event);
      await Promise.resolve();
    });
    window.removeEventListener("keydown", preventGestureEscape);

    expect(screen.getByTestId("inspector-cmp")).toBeInTheDocument();
  });

  it("disables canvas editing and hides edit panels while document bytes are changing", () => {
    renderRoute(makeController({ isBusy: true }));

    expect(screen.getByTestId("canvas-disabled")).toHaveTextContent("true");
    fireEvent.click(screen.getByText("canvas-properties"));
    expect(screen.queryByTestId("inspector-cmp")).toBeNull();
  });

  it("disables the page rail's page actions while document bytes are changing", () => {
    renderRoute(makeController({ isBusy: true }));

    fireEvent.click(screen.getByRole("button", { name: "Pages" }));
    expect(screen.getByText("duplicate-page")).toBeDisabled();
    expect(screen.getByText("move-page")).toBeDisabled();
  });
});

describe("EditorRoute - browser find", () => {
  it("leaves Cmd+F and Ctrl+F to the browser's own find", () => {
    renderRoute(makeController());
    expect(fireEvent.keyDown(window, { key: "f", metaKey: true })).toBe(true);
    expect(fireEvent.keyDown(window, { key: "F", ctrlKey: true })).toBe(true);
  });
});

describe("EditorRoute - history shortcuts", () => {
  function makeHistoryController(overrides: Partial<EditorController> = {}) {
    return makeController({
      editState: {
        past: [{ id: "past" }] as Pick<EditHistoryEntry, "id">[] as EditHistoryEntry[],
        future: [{ id: "future" }] as Pick<EditHistoryEntry, "id">[] as EditHistoryEntry[],
        operations: [],
        selectedIds: [],
      },
      ...overrides,
    });
  }

  it.each([
    ["Cmd+Z", { key: "z", metaKey: true }, "undo"],
    ["Ctrl+Z", { key: "z", ctrlKey: true }, "undo"],
    ["Cmd+Shift+Z", { key: "z", metaKey: true, shiftKey: true }, "redo"],
    ["Ctrl+Shift+Z", { key: "z", ctrlKey: true, shiftKey: true }, "redo"],
    ["Ctrl+Y", { key: "y", ctrlKey: true }, "redo"],
  ] as const)("handles %s", (_label, init, action) => {
    const controller = makeHistoryController();
    renderRoute(controller);

    const notPrevented = fireEvent.keyDown(window, init);

    expect(notPrevented).toBe(false);
    expect(controller[action]).toHaveBeenCalledTimes(1);
  });

  it.each(["input", "textarea", "select"])("leaves %s history shortcuts to the field", (tagName) => {
    const controller = makeHistoryController();
    renderRoute(controller);
    const field = document.createElement(tagName);
    document.body.appendChild(field);

    const notPrevented = fireEvent.keyDown(field, { key: "z", ctrlKey: true });

    expect(notPrevented).toBe(true);
    expect(controller.undo).not.toHaveBeenCalled();
    expect(controller.redo).not.toHaveBeenCalled();
    field.remove();
  });

  it("leaves history shortcuts to contenteditable text", () => {
    const controller = makeHistoryController();
    renderRoute(controller);
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    document.body.appendChild(editable);

    const notPrevented = fireEvent.keyDown(editable, { key: "z", metaKey: true });

    expect(notPrevented).toBe(true);
    expect(controller.undo).not.toHaveBeenCalled();
    expect(controller.redo).not.toHaveBeenCalled();
    editable.remove();
  });

  it("ignores non-history key combinations", () => {
    const controller = makeHistoryController();
    renderRoute(controller);

    fireEvent.keyDown(window, { key: "z" });
    fireEvent.keyDown(window, { key: "y", metaKey: true });
    fireEvent.keyDown(window, { key: "x", ctrlKey: true });

    expect(controller.undo).not.toHaveBeenCalled();
    expect(controller.redo).not.toHaveBeenCalled();
  });

  it("leaves unavailable history shortcuts to the browser", () => {
    const controller = makeController();
    renderRoute(controller);

    const undoNotPrevented = fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    const redoNotPrevented = fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });

    expect(undoNotPrevented).toBe(true);
    expect(redoNotPrevented).toBe(true);
    expect(controller.undo).not.toHaveBeenCalled();
    expect(controller.redo).not.toHaveBeenCalled();
  });

  it("does not mutate history while the editor is busy", () => {
    const controller = makeHistoryController({ isBusy: true });
    renderRoute(controller);

    const notPrevented = fireEvent.keyDown(window, { key: "z", metaKey: true });

    expect(notPrevented).toBe(true);
    expect(controller.undo).not.toHaveBeenCalled();
    expect(controller.redo).not.toHaveBeenCalled();
  });

  it("respects a shortcut already handled by another surface", () => {
    const controller = makeHistoryController();
    renderRoute(controller);
    const event = new KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    event.preventDefault();

    window.dispatchEvent(event);

    expect(controller.undo).not.toHaveBeenCalled();
    expect(controller.redo).not.toHaveBeenCalled();
  });
});

describe("EditorRoute - viewport shortcuts", () => {
  function lastScaleUpdater(controller: EditorController) {
    return (controller.setScale as Mock).mock.lastCall?.[0] as (n: number) => number;
  }

  it("turns pages with PageUp and PageDown", () => {
    const controller = makeController({ pageIndex: 1 });
    renderRoute(controller);

    expect(fireEvent.keyDown(window, { key: "PageUp" })).toBe(false);
    expect(controller.setPageIndex).toHaveBeenLastCalledWith(0);
    expect(fireEvent.keyDown(window, { key: "PageDown" })).toBe(false);
    expect(controller.setPageIndex).toHaveBeenLastCalledWith(2);
  });

  it("leaves PageUp on the first page and PageDown on the last page to the browser", () => {
    const first = makeController({ pageIndex: 0 });
    const view = renderRoute(first);
    expect(fireEvent.keyDown(window, { key: "PageUp" })).toBe(true);
    expect(first.setPageIndex).not.toHaveBeenCalled();
    view.unmount();

    const last = makeController({ pageIndex: 2 });
    renderRoute(last);
    expect(fireEvent.keyDown(window, { key: "PageDown" })).toBe(true);
    expect(last.setPageIndex).not.toHaveBeenCalled();
  });

  it.each([
    ["Ctrl", { ctrlKey: true }],
    ["Cmd", { metaKey: true }],
    ["Alt", { altKey: true }],
  ])("ignores %s+PageDown", (_label, modifiers) => {
    const controller = makeController({ pageIndex: 1 });
    renderRoute(controller);
    expect(fireEvent.keyDown(window, { key: "PageDown", ...modifiers })).toBe(true);
    expect(controller.setPageIndex).not.toHaveBeenCalled();
  });

  it.each([
    ["Cmd+=", { key: "=", metaKey: true }, 1.18, 1.28],
    ["Ctrl+=", { key: "=", ctrlKey: true }, 1.1, 1.2],
    ["Cmd++", { key: "+", metaKey: true, shiftKey: true }, 2.4, 2.4],
    ["Ctrl+-", { key: "-", ctrlKey: true }, 1.18, 1.08],
    ["Cmd+-", { key: "-", metaKey: true }, 0.2, 0.2],
  ] as const)("zooms with %s", (_label, init, from, to) => {
    const controller = makeController();
    renderRoute(controller);
    expect(fireEvent.keyDown(window, init)).toBe(false);
    expect(lastScaleUpdater(controller)(from)).toBe(to);
  });

  it("fits the page with Cmd/Ctrl+0", () => {
    const viewport = document.createElement("div");
    viewport.className = "document-scroll";
    Object.defineProperties(viewport, { clientWidth: { value: 612 }, clientHeight: { value: 1000 } });
    document.body.appendChild(viewport);
    try {
      const controller = makeController();
      renderRoute(controller);
      expect(fireEvent.keyDown(window, { key: "0", metaKey: true })).toBe(false);
      expect(controller.setScale).toHaveBeenLastCalledWith(1);
      expect(fireEvent.keyDown(window, { key: "0", ctrlKey: true })).toBe(false);
      expect(controller.setScale).toHaveBeenCalledTimes(2);
    } finally {
      viewport.remove();
    }
  });

  it("leaves Alt-modified and unmodified zoom keys alone", () => {
    const controller = makeController();
    renderRoute(controller);
    expect(fireEvent.keyDown(window, { key: "=", metaKey: true, altKey: true })).toBe(true);
    expect(fireEvent.keyDown(window, { key: "-" })).toBe(true);
    expect(fireEvent.keyDown(window, { key: "0" })).toBe(true);
    expect(fireEvent.keyDown(window, { key: "1", ctrlKey: true })).toBe(true);
    expect(controller.setScale).not.toHaveBeenCalled();
  });

  it("leaves page and zoom keys to editable fields", () => {
    const controller = makeController({ pageIndex: 1 });
    renderRoute(controller);
    const field = document.createElement("input");
    document.body.appendChild(field);
    try {
      expect(fireEvent.keyDown(field, { key: "PageDown" })).toBe(true);
      expect(fireEvent.keyDown(field, { key: "=", ctrlKey: true })).toBe(true);
      expect(controller.setPageIndex).not.toHaveBeenCalled();
      expect(controller.setScale).not.toHaveBeenCalled();
    } finally {
      field.remove();
    }
  });

  it("ignores page and zoom keys while busy", () => {
    const controller = makeController({ pageIndex: 1, isBusy: true });
    renderRoute(controller);
    expect(fireEvent.keyDown(window, { key: "PageDown" })).toBe(true);
    expect(fireEvent.keyDown(window, { key: "-", metaKey: true })).toBe(true);
    expect(controller.setPageIndex).not.toHaveBeenCalled();
    expect(controller.setScale).not.toHaveBeenCalled();
  });
});

describe("EditorRoute - object shortcuts", () => {
  const SELECTED: EditOperation = {
    id: "sel",
    type: "whiteout",
    pageIndex: 0,
    rect: { x: 100, y: 200, width: 50, height: 40 },
    color: "#ffffff",
    createdAt: 1,
  };

  function withSelection(overrides: Partial<EditorController> = {}, operations: EditOperation[] = [SELECTED]) {
    return makeController({
      editState: { past: [], future: [], operations, selectedIds: operations.map((operation) => operation.id) },
      visibleOperations: operations.filter((operation) => operation.pageIndex === 0),
      ...overrides,
    });
  }

  afterEach(() => {
    window.getSelection()?.removeAllRanges();
  });

  it.each([
    ["Cmd", { metaKey: true }],
    ["Ctrl", { ctrlKey: true }],
  ])("%s+A selects every object on the page", (_label, modifier) => {
    const controller = makeController();
    renderRoute(controller);
    expect(fireEvent.keyDown(window, { key: "a", ...modifier })).toBe(false);
    expect(controller.selectAllOnPage).toHaveBeenCalledTimes(1);
  });

  it("leaves Shift- or Alt-modified letter shortcuts to the browser", () => {
    const controller = withSelection();
    renderRoute(controller);
    expect(fireEvent.keyDown(window, { key: "A", metaKey: true, shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(window, { key: "d", ctrlKey: true, altKey: true })).toBe(true);
    expect(fireEvent.keyDown(window, { key: "a" })).toBe(true);
    expect(controller.selectAllOnPage).not.toHaveBeenCalled();
    expect(controller.duplicateSelected).not.toHaveBeenCalled();
  });

  it("Cmd/Ctrl+D duplicates the selection instead of bookmarking the page", () => {
    const controller = withSelection();
    renderRoute(controller);
    expect(fireEvent.keyDown(window, { key: "d", metaKey: true })).toBe(false);
    expect(fireEvent.keyDown(window, { key: "D", ctrlKey: true })).toBe(false);
    expect(controller.duplicateSelected).toHaveBeenCalledTimes(2);
  });

  it("leaves Cmd/Ctrl+D to the browser when nothing is selected", () => {
    const controller = makeController();
    renderRoute(controller);
    expect(fireEvent.keyDown(window, { key: "d", metaKey: true })).toBe(true);
    expect(controller.duplicateSelected).not.toHaveBeenCalled();
  });

  it("Cmd/Ctrl+C copies the selected objects", () => {
    const controller = withSelection();
    renderRoute(controller);
    expect(fireEvent.keyDown(window, { key: "c", metaKey: true })).toBe(false);
    expect(fireEvent.keyDown(window, { key: "c", ctrlKey: true })).toBe(false);
    expect(controller.copySelected).toHaveBeenCalledTimes(2);
  });

  it("copies objects when the browser reports no selection object at all", () => {
    const controller = withSelection();
    renderRoute(controller);
    const spy = vi.spyOn(window, "getSelection").mockReturnValue(null);
    try {
      expect(fireEvent.keyDown(window, { key: "c", metaKey: true })).toBe(false);
      expect(controller.copySelected).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("leaves Cmd/Ctrl+C to the browser when page text is highlighted", () => {
    const controller = withSelection();
    renderRoute(controller);
    const text = document.createElement("p");
    text.textContent = "Invoice total";
    document.body.appendChild(text);
    try {
      window.getSelection()?.selectAllChildren(text);
      expect(fireEvent.keyDown(window, { key: "c", metaKey: true })).toBe(true);
      expect(controller.copySelected).not.toHaveBeenCalled();
    } finally {
      text.remove();
    }
  });

  it("leaves Cmd/Ctrl+C to the browser when nothing is selected", () => {
    const controller = makeController();
    renderRoute(controller);
    expect(fireEvent.keyDown(window, { key: "c", metaKey: true })).toBe(true);
    expect(controller.copySelected).not.toHaveBeenCalled();
  });

  it("Cmd/Ctrl+V pastes copied objects", () => {
    const controller = makeController();
    renderRoute(controller);
    expect(fireEvent.keyDown(window, { key: "v", metaKey: true })).toBe(false);
    expect(fireEvent.keyDown(window, { key: "v", ctrlKey: true })).toBe(false);
    expect(controller.pasteClipboard).toHaveBeenCalledTimes(2);
  });

  it("leaves Cmd/Ctrl+V to the browser when nothing was copied", () => {
    const controller = makeController({ pasteClipboard: vi.fn(() => false) });
    renderRoute(controller);
    expect(fireEvent.keyDown(window, { key: "v", metaKey: true })).toBe(true);
    expect(controller.pasteClipboard).toHaveBeenCalledTimes(1);
  });

  it("leaves copy and paste to text fields", () => {
    const controller = withSelection();
    renderRoute(controller);
    const field = document.createElement("input");
    document.body.appendChild(field);
    try {
      expect(fireEvent.keyDown(field, { key: "c", metaKey: true })).toBe(true);
      expect(fireEvent.keyDown(field, { key: "v", metaKey: true })).toBe(true);
      expect(fireEvent.keyDown(field, { key: "a", metaKey: true })).toBe(true);
      expect(controller.copySelected).not.toHaveBeenCalled();
      expect(controller.pasteClipboard).not.toHaveBeenCalled();
      expect(controller.selectAllOnPage).not.toHaveBeenCalled();
    } finally {
      field.remove();
    }
  });

  it.each([
    ["Cmd+]", { key: "]", metaKey: true }, "forward"],
    ["Ctrl+[", { key: "[", ctrlKey: true }, "backward"],
    ["Cmd+Shift+] (reported as })", { key: "}", metaKey: true, shiftKey: true }, "front"],
    ["Ctrl+Shift+[ (reported as {)", { key: "{", ctrlKey: true, shiftKey: true }, "back"],
    ["Cmd+Shift+] (reported as ])", { key: "]", metaKey: true, shiftKey: true }, "front"],
    ["Ctrl+Shift+[ (reported as [)", { key: "[", ctrlKey: true, shiftKey: true }, "back"],
  ] as const)("%s changes layer order %s", (_label, init, direction) => {
    const controller = withSelection();
    renderRoute(controller);
    expect(fireEvent.keyDown(window, init)).toBe(false);
    expect(controller.reorderSelected).toHaveBeenCalledExactlyOnceWith(direction);
  });

  it("leaves layer shortcuts alone without a selection, without a modifier, or with Alt", () => {
    const empty = makeController();
    const view = renderRoute(empty);
    expect(fireEvent.keyDown(window, { key: "]", metaKey: true })).toBe(true);
    expect(empty.reorderSelected).not.toHaveBeenCalled();
    view.unmount();

    const selected = withSelection();
    renderRoute(selected);
    expect(fireEvent.keyDown(window, { key: "]" })).toBe(true);
    expect(fireEvent.keyDown(window, { key: "[", ctrlKey: true, altKey: true })).toBe(true);
    expect(selected.reorderSelected).not.toHaveBeenCalled();
  });

  it("passes the layer-order handler to the properties panel", () => {
    const controller = withSelection();
    renderRoute(controller);
    fireEvent.click(screen.getByRole("button", { name: "Open selected properties" }));
    fireEvent.click(screen.getByRole("button", { name: "inspector-reorder" }));
    expect(controller.reorderSelected).toHaveBeenCalledExactlyOnceWith("front");
  });

  it.each([
    ["ArrowUp", {}, 0, 1],
    ["ArrowDown", {}, 0, -1],
    ["ArrowLeft", {}, -1, 0],
    ["ArrowRight", {}, 1, 0],
    ["ArrowUp", { shiftKey: true }, 0, 10],
    ["ArrowLeft", { shiftKey: true }, -10, 0],
  ] as const)("%s nudges the selection by (%s) in PDF space, where up is +y", (key, extra, dx, dy) => {
    const controller = withSelection();
    renderRoute(controller);
    expect(fireEvent.keyDown(window, { key, ...extra })).toBe(false);
    expect(controller.translateOperations).toHaveBeenCalledExactlyOnceWith(["sel"], dx, dy);
  });

  it("moves only the selected objects on the current page", () => {
    const unselected: EditOperation = { ...SELECTED, id: "free" };
    const offPage: EditOperation = { ...SELECTED, id: "elsewhere", pageIndex: 1 };
    const controller = makeController({
      editState: { past: [], future: [], operations: [SELECTED, unselected, offPage], selectedIds: ["sel", "elsewhere"] },
      visibleOperations: [SELECTED, unselected],
    });
    renderRoute(controller);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(controller.translateOperations).toHaveBeenCalledExactlyOnceWith(["sel"], 1, 0);
  });

  it("shortens a nudge at the page edge and leaves the key alone once flush", () => {
    const nearTop: EditOperation = { ...SELECTED, rect: { x: 0, y: 746, width: 50, height: 40 } };
    const controller = withSelection({}, [nearTop]);
    renderRoute(controller);
    // 792 - 786 = 6pt of room above.
    expect(fireEvent.keyDown(window, { key: "ArrowUp", shiftKey: true })).toBe(false);
    expect(controller.translateOperations).toHaveBeenCalledExactlyOnceWith(["sel"], 0, 6);
    // Already against the left edge: nothing to move, so the browser keeps the key.
    expect(fireEvent.keyDown(window, { key: "ArrowLeft" })).toBe(true);
    expect(controller.translateOperations).toHaveBeenCalledTimes(1);
  });

  it("leaves arrows to focused buttons and editable fields", () => {
    const controller = withSelection();
    renderRoute(controller);
    const handle = document.createElement("button");
    const icon = document.createElement("span");
    handle.appendChild(icon);
    const field = document.createElement("textarea");
    document.body.append(handle, field);
    try {
      expect(fireEvent.keyDown(handle, { key: "ArrowUp" })).toBe(true);
      expect(fireEvent.keyDown(icon, { key: "ArrowUp" })).toBe(true);
      expect(fireEvent.keyDown(field, { key: "ArrowLeft" })).toBe(true);
      expect(controller.translateOperations).not.toHaveBeenCalled();
    } finally {
      handle.remove();
      field.remove();
    }
  });

  it("nudges when focus sits on a non-button element such as the page stage", () => {
    const controller = withSelection();
    renderRoute(controller);
    const stage = document.createElement("div");
    stage.tabIndex = -1;
    document.body.appendChild(stage);
    try {
      expect(fireEvent.keyDown(stage, { key: "ArrowDown" })).toBe(false);
      expect(controller.translateOperations).toHaveBeenCalledExactlyOnceWith(["sel"], 0, -1);
    } finally {
      stage.remove();
    }
  });

  it("leaves arrows to the browser with nothing to move on this page", () => {
    const noSelection = makeController({ visibleOperations: [SELECTED] });
    const view = renderRoute(noSelection);
    expect(fireEvent.keyDown(window, { key: "ArrowUp" })).toBe(true);
    expect(noSelection.translateOperations).not.toHaveBeenCalled();
    view.unmount();

    const otherPage = withSelection({ visibleOperations: [] });
    const view2 = renderRoute(otherPage);
    expect(fireEvent.keyDown(window, { key: "ArrowUp" })).toBe(true);
    expect(otherPage.translateOperations).not.toHaveBeenCalled();
    view2.unmount();

    const noSize = withSelection({ pageSizes: [] });
    renderRoute(noSize);
    expect(fireEvent.keyDown(window, { key: "ArrowUp" })).toBe(true);
    expect(noSize.translateOperations).not.toHaveBeenCalled();
  });

  it("leaves modified arrows to the browser", () => {
    const controller = withSelection();
    renderRoute(controller);
    expect(fireEvent.keyDown(window, { key: "ArrowUp", metaKey: true })).toBe(true);
    expect(fireEvent.keyDown(window, { key: "ArrowLeft", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(window, { key: "ArrowRight", altKey: true })).toBe(true);
    expect(controller.translateOperations).not.toHaveBeenCalled();
  });

  it("ignores object shortcuts while busy", () => {
    const controller = withSelection({ isBusy: true });
    renderRoute(controller);
    expect(fireEvent.keyDown(window, { key: "v", metaKey: true })).toBe(true);
    expect(fireEvent.keyDown(window, { key: "ArrowUp" })).toBe(true);
    expect(controller.pasteClipboard).not.toHaveBeenCalled();
    expect(controller.translateOperations).not.toHaveBeenCalled();
  });
});

it("connects sidebar commands to document history, selection, and navigation", () => {
  const controller = makeController({
    editState: {
      past: [{ id: "before", label: "Add note", timestamp: 1700000000000, operations: [] }],
      future: [{ id: "after", label: "Add text", timestamp: 1700000000001, operations: [] }],
      operations: [],
      selectedIds: ["selected"],
    },
  });
  renderRoute(controller);
  fireEvent.click(screen.getByRole("button", { name: "Open selected properties" }));
  expect(screen.getByTestId("inspector-cmp")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Zoom in from sidebar" }));
  fireEvent.click(screen.getByRole("button", { name: "Zoom out from sidebar" }));
  const zoomIn = (controller.setScale as Mock).mock.calls[0][0];
  const zoomOut = (controller.setScale as Mock).mock.calls[1][0];
  expect(zoomIn(2.4)).toBe(2.4);
  expect(zoomOut(0.2)).toBe(0.2);
  fireEvent.click(screen.getByRole("button", { name: "History" }));
  fireEvent.click(screen.getByRole("button", { name: "Undo change" }));
  fireEvent.click(screen.getByRole("button", { name: "Redo change" }));
  expect(controller.undo).toHaveBeenCalledOnce();
  expect(controller.redo).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Documents" }));
  expect(navigateSpy).toHaveBeenCalledWith("/");
  expect(controller.returnHome).toHaveBeenCalledOnce();
});

it("fits the document to the available canvas", () => {
  const viewport = document.createElement("div");
  viewport.className = "document-scroll";
  viewport.style.padding = "32px";
  Object.defineProperties(viewport, { clientWidth: { value: 800 }, clientHeight: { value: 650 } });
  document.body.appendChild(viewport);
  try {
    const controller = makeController();
    renderRoute(controller);
    fireEvent.click(screen.getByRole("button", { name: "Fit page from sidebar" }));
    // 586 / 792 = 0.7398..., floored so the page never overflows the viewport.
    expect(controller.setScale).toHaveBeenCalledWith(0.73);
  } finally {
    viewport.remove();
  }
});

it("waits for both page dimensions and a viewport before fitting", () => {
  const controller = makeController();
  const view = renderRoute(controller);
  fireEvent.click(screen.getByRole("button", { name: "Fit page from sidebar" }));
  expect(controller.setScale).not.toHaveBeenCalled();
  view.unmount();
  const noPages = makeController({ pageSizes: [] });
  renderRoute(noPages);
  fireEvent.click(screen.getByRole("button", { name: "Fit page from sidebar" }));
  expect(noPages.setScale).not.toHaveBeenCalled();
});
