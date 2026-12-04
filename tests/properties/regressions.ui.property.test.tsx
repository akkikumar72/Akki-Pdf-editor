// Every fixed bug that lives in a React component, hook or DOM helper, as a
// property. The harnesses mirror the example tests for each area.
import { act, fireEvent, render, renderHook, waitFor, within } from "@testing-library/react";
import fc from "fast-check";
import { useEffect, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EditOperation,
  EditorTool,
  LinkOperation,
  LoadedPdf,
  ShapeOperation,
  TextOperation,
} from "../../src/types/editor";
import { record } from "./arbitraries";

vi.mock("react-pdf", () => {
  const Document = ({ children }: { children?: ReactNode }) => <div data-testid="rpdf-document">{children}</div>;
  const Page = ({ onRenderSuccess }: { onRenderSuccess?: () => void }) => {
    useEffect(() => {
      const timer = setTimeout(() => onRenderSuccess?.(), 0);
      return () => clearTimeout(timer);
    }, [onRenderSuccess]);
    return (
      <div data-testid="rpdf-page">
        <canvas className="react-pdf__Page__canvas" width={612} height={792} />
        <div className="react-pdf__Page__textContent" />
      </div>
    );
  };
  return { Document, Page, pdfjs: { GlobalWorkerOptions: {} } };
});
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "worker.js" }));
vi.mock("../../src/state/textPreviewContext", () => ({
  useTextPreview: () => null,
  useTextPreviewDispatch: () => () => undefined,
}));
// PdfCanvas and OperationOverlay get a light registry; the registry's own
// property loads the real module with vi.importActual.
vi.mock("../../src/engine/fontRegistry", () => ({
  registerEmbeddedFont: vi.fn(),
  cssFamilyForFontKey: (key: string) => `akkiembed-${key}`,
  ensureEmbeddedFontLoaded: vi.fn(async () => undefined),
}));
vi.mock("../../src/utils/caret", () => ({
  getLastPointerDownPoint: () => null,
  caretRangeFromClientPoint: () => null,
}));
vi.mock("../../src/utils/storage", () => ({
  listSignatures: vi.fn(async () => []),
  saveSignature: vi.fn(async () => undefined),
  deleteSignature: vi.fn(async () => undefined),
  saveSession: vi.fn(async () => undefined),
  listSessions: vi.fn(async () => []),
  getLatestSession: vi.fn(async () => undefined),
  getSession: vi.fn(async () => undefined),
  deleteSession: vi.fn(async () => undefined),
  clearSessions: vi.fn(async () => undefined),
}));
vi.mock("../../src/utils/signatureRaster", () => ({
  rasterizeTypedSignature: vi.fn(() => ({ dataUrl: "data:image/png;base64,AAAA", width: 200, height: 80 })),
}));
vi.mock("../../src/utils/imageSizing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/utils/imageSizing")>();
  return { ...actual, loadImageSize: vi.fn(async () => ({ width: 640, height: 480 })) };
});
// The draw pad's stroke model is only observable through what it paints.
vi.mock("../../src/utils/signatureInk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/utils/signatureInk")>();
  return { ...actual, renderInk: vi.fn(actual.renderInk) };
});
vi.mock("../../src/engine/pdfEngine", () => ({
  pdfEngine: {
    loadDocument: vi.fn(),
    createBlankDocument: vi.fn(),
    getPageSizes: vi.fn(),
    extractTextAndFonts: vi.fn(),
    insertBlankPage: vi.fn(),
    deletePage: vi.fn(),
    rotatePage: vi.fn(),
    cropPages: vi.fn(),
    savePdf: vi.fn(),
  },
}));
vi.mock("../../src/engine/exportPipeline", () => ({ exportPipeline: { export: vi.fn() } }));
vi.mock("../../src/utils/fileValidation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/utils/fileValidation")>();
  return { ...actual, validatePdfFile: vi.fn() };
});

import { ErrorBoundary } from "../../src/components/ErrorBoundary";
import { fontFamilyPatch } from "../../src/components/fontFamilyPatch";
import { Inspector } from "../../src/components/Inspector";
import { OperationOverlay } from "../../src/components/OperationOverlay";
import { PdfCanvas } from "../../src/components/PdfCanvas";
import { SignatureModal } from "../../src/components/SignatureModal";
import { NEW_TEXT_PLACEHOLDER } from "../../src/editor/operationFactory";
import { getToolHint } from "../../src/editor/toolHints";
import { TOOL_BY_ID } from "../../src/editor/toolRegistry";
import { pdfEngine } from "../../src/engine/pdfEngine";
import { useEditorController } from "../../src/state/useEditorController";
import { downloadBlob } from "../../src/utils/download";
import { validatePdfFile } from "../../src/utils/fileValidation";
import { safeImageSrc } from "../../src/utils/safeImage";
import { exportInkPng, renderInk, type InkStroke } from "../../src/utils/signatureInk";
import { listSignatures } from "../../src/utils/storage";
import { sanitizeUrl } from "../../src/utils/url";

const seededPrototypeMethods: Array<[object, string]> = [];

/** jsdom lacks some element methods; give them a no-op base so vi.spyOn can wrap (and later restore) them. */
function spyOnMissing<T extends object>(prototype: T, method: keyof T & string) {
  if (!(method in prototype)) {
    Object.defineProperty(prototype, method, { configurable: true, writable: true, value: () => undefined });
    seededPrototypeMethods.push([prototype, method]);
  }
  return vi.spyOn(prototype, method as never).mockImplementation((() => undefined) as never);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const [prototype, method] of seededPrototypeMethods.splice(0)) Reflect.deleteProperty(prototype, method);
});

describe("download-revoke 92bfdea", () => {
  it("every object URL is revoked exactly once, and only after the download tick", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.string({ maxLength: 24 }), fc.string({ maxLength: 16 })), { minLength: 1, maxLength: 4 }),
        (downloads) => {
          vi.useFakeTimers();
          const originalCreate = URL.createObjectURL;
          const originalRevoke = URL.revokeObjectURL;
          let minted = 0;
          const create = vi.fn(() => `blob:mock-${(minted += 1)}`);
          const revoke = vi.fn();
          URL.createObjectURL = create;
          URL.revokeObjectURL = revoke;
          const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
          try {
            const blobs = downloads.map(([content]) => new Blob([content], { type: "text/plain" }));
            blobs.forEach((blob, index) => downloadBlob(blob, downloads[index][1]));
            expect(create).toHaveBeenCalledTimes(blobs.length);
            create.mock.calls.forEach((call, index) => expect((call as unknown[])[0]).toBe(blobs[index]));
            expect(click).toHaveBeenCalledTimes(blobs.length);
            expect(revoke).not.toHaveBeenCalled();
            vi.runAllTimers();
            const urls = create.mock.results.map((result) => result.value);
            expect(revoke.mock.calls.map(([url]) => url).sort()).toEqual([...urls].sort());
          } finally {
            URL.createObjectURL = originalCreate;
            URL.revokeObjectURL = originalRevoke;
            click.mockRestore();
            vi.useRealTimers();
          }
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe("ink-png-guard d328c6d", () => {
  const inkStroke: fc.Arbitrary<InkStroke> = record({
    points: fc.array(
      record({
        x: fc.double({ min: 0, max: 440, noNaN: true }),
        y: fc.double({ min: 0, max: 160, noNaN: true }),
        pressure: fc.double({ min: 0, max: 1, noNaN: true }),
      }),
      { minLength: 1, maxLength: 6 },
    ),
    color: fc.constantFrom("#000000", "#2b4ea1"),
    simulatePressure: fc.boolean(),
  });
  const serialized = fc.oneof(
    fc.string({ maxLength: 40 }),
    fc
      .tuple(
        fc.constantFrom(
          "data:image/png;base64,",
          "DATA:IMAGE/PNG;BASE64,",
          "data:image/png,",
          "data:image/jpeg;base64,",
          "data:image/svg+xml;base64,",
          "data:,",
          " data:image/png;base64,",
          "data:image/pngx;base64,",
          "javascript:alert(1)//",
        ),
        fc.base64String({ maxLength: 24 }),
      )
      .map(([prefix, payload]) => prefix + payload),
  );

  it("an exported signature is null or a data URL every <img> overlay will render, whatever the canvas returns", () => {
    fc.assert(
      fc.property(fc.array(inkStroke, { minLength: 1, maxLength: 3 }), fc.option(serialized, { nil: undefined }), (strokes, value) => {
        const context = {
          fillStyle: "#000000",
          setTransform: vi.fn(),
          beginPath: vi.fn(),
          moveTo: vi.fn(),
          quadraticCurveTo: vi.fn(),
          closePath: vi.fn(),
          fill: vi.fn(),
        };
        const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => context as never);
        const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(() => {
          if (value === undefined) throw new Error("tainted");
          return value;
        });
        try {
          const exported = exportInkPng(strokes);
          if (exported) {
            expect(exported.dataUrl).toBe(value);
            expect(safeImageSrc(exported.dataUrl)).toBe(exported.dataUrl);
          }
        } finally {
          getContext.mockRestore();
          toDataURL.mockRestore();
        }
      }),
      { numRuns: 150 },
    );
  });
});

describe("font-ready-early 85af05c, font-promise-leak 4b92612", () => {
  type Step = { kind: "register" | "ensure" | "settle"; key: number };
  const step: fc.Arbitrary<Step> = record({
    kind: fc.constantFrom("register" as const, "ensure" as const, "ensure" as const, "settle" as const),
    key: fc.nat(2),
  });
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  let run = 0;

  it("one FontFace per key, one answer per key, nothing added to document.fonts before it loaded", async () => {
    const registry = await vi.importActual<typeof import("../../src/engine/fontRegistry")>("../../src/engine/fontRegistry");
    const bytes = new Uint8Array([1, 2, 3, 4]);
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { minLength: 3, maxLength: 3 }), fc.array(step, { minLength: 1, maxLength: 16 }), async (loads, steps) => {
        run += 1;
        const keys = [0, 1, 2].map((index) => `property-${run}-${index}`);
        const families = keys.map((key) => registry.cssFamilyForFontKey(key));
        const constructed: string[] = [];
        const pending = new Map<string, { settle: () => void }>();
        const settled = new Set<number>();
        const loadedFaces = new Set<unknown>();
        const added: unknown[] = [];
        const violations: string[] = [];
        class FakeFontFace {
          constructor(public family: string, public source: unknown) {
            constructed.push(family);
          }
          load() {
            return new Promise<FakeFontFace>((resolve, reject) => {
              const index = families.indexOf(this.family);
              pending.set(this.family, {
                settle: () => {
                  if (loads[index]) {
                    loadedFaces.add(this);
                    resolve(this);
                  } else {
                    reject(new Error("bad font"));
                  }
                },
              });
            });
          }
        }
        (globalThis as Record<string, unknown>).FontFace = FakeFontFace;
        Object.defineProperty(document, "fonts", {
          configurable: true,
          value: {
            add: (face: unknown) => {
              if (!loadedFaces.has(face)) violations.push("added before load resolved");
              added.push(face);
            },
          },
        });
        const settle = async (index: number) => {
          const load = pending.get(families[index]);
          if (!load || settled.has(index)) return;
          settled.add(index);
          load.settle();
          await flush();
        };
        try {
          const ensured: Array<Promise<{ index: number; value: string | undefined; settledFirst: boolean }>> = [];
          for (const { kind, key } of steps) {
            if (kind === "settle") {
              await settle(key);
            } else if (kind === "register") {
              const value = registry.registerEmbeddedFont(keys[key], bytes);
              expect(value).toBe(!loads[key] && settled.has(key) ? undefined : families[key]);
            } else {
              ensured.push(
                registry.ensureEmbeddedFontLoaded(keys[key], bytes).then((value) => ({ index: key, value, settledFirst: settled.has(key) })),
              );
            }
          }
          for (const index of [0, 1, 2]) await settle(index);
          for (const { index, value, settledFirst } of await Promise.all(ensured)) {
            expect(value).toBe(loads[index] ? families[index] : undefined);
            expect(settledFirst).toBe(true);
          }
          for (const family of families) expect(constructed.filter((name) => name === family).length).toBeLessThanOrEqual(1);
          expect(violations).toEqual([]);
          expect(new Set(added).size).toBe(added.length);
          expect(added.map((face) => (face as FakeFontFace).family).sort()).toEqual(
            families.filter((family, index) => loads[index] && constructed.includes(family)).sort(),
          );

          // Once settled, every key answers from the cache and nothing loads again.
          const before = constructed.length;
          for (const index of [0, 1, 2]) {
            if (!constructed.includes(families[index])) continue;
            expect(registry.registerEmbeddedFont(keys[index], bytes)).toBe(loads[index] ? families[index] : undefined);
            await expect(registry.ensureEmbeddedFontLoaded(keys[index], bytes)).resolves.toBe(loads[index] ? families[index] : undefined);
          }
          expect(constructed.length).toBe(before);
        } finally {
          delete (globalThis as Record<string, unknown>).FontFace;
          Reflect.deleteProperty(document, "fonts");
        }
      }),
      { numRuns: 80 },
    );
  });
});

describe("multiline-flattened 765b56d", () => {
  const line = fc.string({ unit: fc.constantFrom(..."abc XYZ 019 é€-_"), maxLength: 8 });
  const lines = fc.array(line, { minLength: 1, maxLength: 5 });
  const textOperation: TextOperation = {
    id: "text-1", type: "text", pageIndex: 0, rect: { x: 10, y: 20, width: 100, height: 40 }, createdAt: 1,
    text: "Hello", fontFamily: "Inter", fontSize: 16, color: "#112233", align: "left",
  };

  function renderEditing() {
    const onTextChange = vi.fn();
    const view = render(
      <OperationOverlay
        operation={textOperation}
        pageHeight={800}
        scale={2}
        selected
        editing
        onPointerDown={() => undefined}
        onTextChange={onTextChange}
        onTextCommit={() => undefined}
      />,
    );
    const element = view.container.querySelector(".operation--text") as HTMLDivElement;
    return { view, element, onTextChange };
  }

  it("contenteditable <br> line breaks reach the model as \\n", () => {
    fc.assert(
      fc.property(lines, (parts) => {
        const { view, element, onTextChange } = renderEditing();
        element.replaceChildren();
        parts.forEach((part, index) => {
          if (index > 0) element.append(document.createElement("br"));
          if (part) element.append(document.createTextNode(part));
        });
        fireEvent.input(element);
        expect(onTextChange).toHaveBeenLastCalledWith("text-1", parts.join("\n"));
        view.unmount();
      }),
      { numRuns: 40 },
    );
  });

  it("browser innerText line endings (LF, CRLF or CR) reach the model as \\n", () => {
    fc.assert(
      fc.property(lines, fc.constantFrom("\n", "\r\n", "\r"), (parts, separator) => {
        const { view, element, onTextChange } = renderEditing();
        Object.defineProperty(element, "innerText", { configurable: true, get: () => parts.join(separator) });
        fireEvent.input(element);
        expect(onTextChange).toHaveBeenLastCalledWith("text-1", parts.join("\n"));
        view.unmount();
      }),
      { numRuns: 40 },
    );
  });
});

/** Inspector wired to a one-operation model, so controlled inputs round-trip like they do in the app. */
function InspectorHarness({ store }: { store: { current: EditOperation } }) {
  const [operation, setOperation] = useState(store.current);
  return (
    <Inspector
      operation={operation}
      operationCount={1}
      pageTextItems={[]}
      selectedCount={1}
      onDuplicateSelected={() => undefined}
      onExport={() => undefined}
      onRemoveSelected={() => undefined}
      onUpdate={(_id, patch) => {
        store.current = { ...store.current, ...patch } as EditOperation;
        setOperation(store.current);
      }}
    />
  );
}

describe("link-edit-blur 755d07e", () => {
  const hostileUrl = fc.oneof(
    fc.webUrl({ withQueryParameters: true, withFragments: true }),
    fc.constantFrom(
      "javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,x", "vbscript:x", "file:///x",
      "https://trusted.com@evil.com", "mailto:a@b.co?bcc=x@y.z", "mailto:a@b.co", "java\u0000script:x",
      "java\nscript:alert(1)", "example.com", "  https://a.com  ", "http://[::1]", "tel:123",
    ),
    fc.string({ maxLength: 16 }),
  );

  it("after blur the model holds sanitizeUrl(field) or nothing, and a second blur changes nothing", () => {
    fc.assert(
      fc.property(hostileUrl, (raw) => {
        const link: LinkOperation = {
          id: "l1", type: "link", pageIndex: 0, rect: { x: 10, y: 20, width: 100, height: 40 }, createdAt: 1,
          target: { kind: "url", href: "https://example.com" },
        };
        const store: { current: EditOperation } = { current: link };
        const view = render(<InspectorHarness store={store} />);
        const url = within(view.container).getByLabelText("URL") as HTMLInputElement;
        fireEvent.change(url, { target: { value: raw } });
        const typed = url.value;
        fireEvent.blur(url);
        const expected = sanitizeUrl(typed) ?? "";
        expect((store.current as LinkOperation).target).toEqual({ kind: "url", href: expected });
        expect(url.value).toBe(expected);
        fireEvent.focus(url);
        fireEvent.blur(url);
        expect((store.current as LinkOperation).target).toEqual({ kind: "url", href: expected });
        view.unmount();
      }),
      { numRuns: 80 },
    );
  });
});

describe("font-size-keystroke 2dafdba", () => {
  const textOperation = (fontSize: number): TextOperation => ({
    id: "op-1", type: "text", pageIndex: 0, rect: { x: 10, y: 20, width: 100, height: 40 }, createdAt: 1,
    text: "Hello", fontFamily: "Inter", fontSize, color: "#112233", align: "left", whiteout: false,
  });
  const startSize = fc.double({ min: 6, max: 96, noNaN: true });

  it("typing any size digit by digit shows exactly the digits typed; blur clamps to 6..96", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 999 }), startSize, (size, start) => {
        const store: { current: EditOperation } = { current: textOperation(start) };
        const view = render(<InspectorHarness store={store} />);
        const input = within(view.container).getByLabelText("Size") as HTMLInputElement;
        const typed = String(size);
        for (let end = 1; end <= typed.length; end += 1) {
          const prefix = typed.slice(0, end);
          fireEvent.change(input, { target: { value: prefix } });
          expect(input.value).toBe(prefix);
          // Re-typing the digit already shown fires no change, so compare what the field displays.
          expect(Math.round((store.current as TextOperation).fontSize)).toBe(Number(prefix));
        }
        fireEvent.blur(input);
        const clamped = Math.min(96, Math.max(6, size));
        expect((store.current as TextOperation).fontSize).toBe(clamped);
        expect(input.value).toBe(String(clamped));
        view.unmount();
      }),
      { numRuns: 40 },
    );
  });

  it("any entered number is sent rounded but unclamped while typing, and clamped on blur", () => {
    fc.assert(
      fc.property(fc.double({ min: -10_000, max: 10_000, noNaN: true }), startSize, (entered, start) => {
        const store: { current: EditOperation } = { current: textOperation(start) };
        const view = render(<InspectorHarness store={store} />);
        const input = within(view.container).getByLabelText("Size") as HTMLInputElement;
        fireEvent.change(input, { target: { value: String(entered) } });
        const rounded = Math.round(Number(String(entered)));
        expect((store.current as TextOperation).fontSize).toBe(rounded);
        fireEvent.blur(input);
        expect((store.current as TextOperation).fontSize).toBe(Math.min(96, Math.max(6, rounded)));
        view.unmount();
      }),
      { numRuns: 40 },
    );
  });
});

// ---- PdfCanvas gesture harness (mirrors tests/pdfCanvas.test.tsx) ----

const PAGE = { width: 612, height: 792 };
const DOC: LoadedPdf = { name: "doc.pdf", bytes: new Uint8Array([1, 2, 3, 4]), pageCount: 3, fingerprint: "fp-1" };
const ALL_TOOLS = Object.keys(TOOL_BY_ID) as EditorTool[];
/** Pressing an overlay with the eraser erases instead of dragging, by design. */
const DRAG_TOOLS = ALL_TOOLS.filter((tool) => tool !== "erase");
const CLICK_TOOLS = ALL_TOOLS.filter((tool) => ["point", "file", "prompt"].includes(TOOL_BY_ID[tool].placement));
type CanvasProps = React.ComponentProps<typeof PdfCanvas>;

function installStageStubs() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    () => ({ left: 0, top: 0, right: 612, bottom: 792, width: 612, height: 792, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        getImageData: (_x: number, _y: number, width: number, height: number) => ({
          data: new Uint8ClampedArray(Math.max(1, width) * Math.max(1, height) * 4).fill(245),
          width,
          height,
        }),
        drawImage: vi.fn(),
        fillRect: vi.fn(),
      }) as never,
  );
  spyOnMissing(HTMLElement.prototype, "setPointerCapture");
  spyOnMissing(HTMLElement.prototype, "releasePointerCapture");
  const globals = globalThis as { ResizeObserver?: unknown };
  if (!globals.ResizeObserver) {
    globals.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
}

function shapeOp(overrides: Partial<ShapeOperation> = {}): ShapeOperation {
  return {
    id: "shape-1", type: "shape", kind: "rectangle", pageIndex: 0, rect: { x: 100, y: 400, width: 140, height: 70 },
    createdAt: 1, stroke: "#000", fill: "transparent", strokeWidth: 1.5, ...overrides,
  };
}

function renderCanvas(overrides: Partial<CanvasProps> = {}) {
  const props: CanvasProps = {
    activeTool: "select",
    document: DOC,
    documentFonts: undefined,
    operations: [],
    pageIndex: 0,
    pageSize: PAGE,
    rotation: 0,
    scale: 1,
    selectedIds: [],
    stageRef: { current: null } as CanvasProps["stageRef"],
    textItems: [],
    onNotice: vi.fn(),
    onOperationAdd: vi.fn(),
    onOperationsAdd: vi.fn(),
    onOperationRemove: vi.fn(),
    onOperationsRemove: vi.fn(),
    onOperationsReplace: vi.fn(),
    onOperationSelect: vi.fn(),
    onOperationsTranslate: vi.fn(),
    onOperationUpdate: vi.fn(),
    onCropApply: vi.fn(),
    onPropertiesOpen: vi.fn(),
    ...overrides,
  };
  const view = render(<PdfCanvas {...props} />);
  const stage = view.container.querySelector(".page-stage") as HTMLDivElement;
  return { view, props, stage };
}

const START = { x: 120, y: 340 };
const pointerPath = fc.array(fc.tuple(fc.integer({ min: -100, max: 800 }), fc.integer({ min: -100, max: 900 })), { maxLength: 5 });
/** A final pointer offset that clears the 4px drag slop and keeps the default shape 22px+ from every page edge (no snapping, no clamping). */
const freeDelta = fc
  .tuple(fc.integer({ min: -70, max: 340 }), fc.integer({ min: -290, max: 370 }))
  .filter(([dx, dy]) => Math.hypot(dx, dy) >= 5);

/** Presses the overlay at START, then moves through `path`; returns where the pointer ended. */
function dragOverlay(stage: HTMLElement, overlay: Element, path: Array<[number, number]>) {
  fireEvent.pointerDown(overlay, { clientX: START.x, clientY: START.y, pointerId: 1 });
  for (const [x, y] of path) fireEvent.pointerMove(stage, { clientX: x, clientY: y, pointerId: 1 });
  const [x, y] = path[path.length - 1] ?? [START.x, START.y];
  return { x, y };
}

describe("pointercancel-commit 2fd4c03, escape-commit 765b56d", () => {
  beforeEach(installStageStubs);

  it("a drag the browser cancels, or the user escapes, commits nothing, whatever the path and tool", () => {
    fc.assert(
      fc.property(fc.constantFrom(...DRAG_TOOLS), pointerPath.filter((path) => path.length > 0), fc.constantFrom("pointercancel", "escape"), (tool, path, abort) => {
        const op = shapeOp();
        const { view, props, stage } = renderCanvas({ activeTool: tool, operations: [op], selectedIds: [op.id] });
        const end = dragOverlay(stage, view.container.querySelector(".operation--shape-rectangle")!, path);
        if (abort === "pointercancel") {
          fireEvent.pointerCancel(stage, { pointerId: 1 });
          fireEvent.lostPointerCapture(stage, { pointerId: 1 });
        } else {
          fireEvent.keyDown(window, { key: "Escape" });
          fireEvent.pointerUp(stage, { clientX: end.x, clientY: end.y, pointerId: 1 });
          fireEvent.click(stage, { clientX: end.x, clientY: end.y });
        }
        expect(props.onOperationsTranslate).not.toHaveBeenCalled();
        expect(props.onOperationUpdate).not.toHaveBeenCalled();
        expect(props.onOperationAdd).not.toHaveBeenCalled();
        view.unmount();
      }),
      { numRuns: 30 },
    );
  });

  it("after a cancelled drag the next real click still places (counterexample on main: it was swallowed; fixed)", () => {
    fc.assert(
      fc.property(fc.constantFrom(...CLICK_TOOLS), pointerPath.filter((path) => path.length > 0), (tool, path) => {
        vi.mocked(listSignatures).mockClear();
        const inputClick = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined);
        inputClick.mockClear();
        const op = shapeOp();
        const { view, props, stage } = renderCanvas({ activeTool: tool, operations: [op], selectedIds: [op.id] });
        const effects = () =>
          vi.mocked(props.onOperationAdd).mock.calls.length +
          vi.mocked(props.onOperationsAdd).mock.calls.length +
          vi.mocked(listSignatures).mock.calls.length +
          inputClick.mock.calls.length +
          view.container.querySelectorAll('[role="dialog"]').length;
        dragOverlay(stage, view.container.querySelector(".operation--shape-rectangle")!, path);
        fireEvent.pointerCancel(stage, { pointerId: 1 });
        fireEvent.lostPointerCapture(stage, { pointerId: 1 });
        expect(effects()).toBe(0);
        fireEvent.click(stage, { clientX: 300, clientY: 300 });
        expect(effects()).toBeGreaterThan(0);
        view.unmount();
        inputClick.mockRestore();
      }),
      { numRuns: 20 },
    );
  });
});

describe("drag-single-commit 61608af, drag-any-tool b5f77b3", () => {
  beforeEach(installStageStubs);

  it("with every tool but the eraser, a drag commits exactly one translate: the final pointer delta", () => {
    fc.assert(
      fc.property(fc.constantFrom(...DRAG_TOOLS), fc.boolean(), pointerPath, freeDelta, (tool, preselected, path, [dx, dy]) => {
        const op = shapeOp();
        const { view, props, stage } = renderCanvas({ activeTool: tool, operations: [op], selectedIds: preselected ? [op.id] : [] });
        const end = dragOverlay(stage, view.container.querySelector(".operation--shape-rectangle")!, [...path, [START.x + dx, START.y + dy]]);
        expect(props.onOperationsTranslate).not.toHaveBeenCalled();
        fireEvent.pointerUp(stage, { clientX: end.x, clientY: end.y, pointerId: 1 });
        const translate = vi.mocked(props.onOperationsTranslate);
        expect(translate).toHaveBeenCalledTimes(1);
        const [ids, committedDx, committedDy] = translate.mock.calls[0];
        expect(ids).toEqual([op.id]);
        expect(committedDx).toBeCloseTo(dx, 9);
        expect(committedDy).toBeCloseTo(-dy, 9);
        expect(props.onOperationUpdate).not.toHaveBeenCalled();
        view.unmount();
      }),
      { numRuns: 30 },
    );
  });
});

describe("stray-op-after-drag b5f77b3, 974ee31", () => {
  beforeEach(installStageStubs);

  it("the click a browser fires after any real drag never creates anything, with any tool", () => {
    fc.assert(
      fc.property(fc.constantFrom(...ALL_TOOLS), pointerPath, freeDelta, (tool, path, [dx, dy]) => {
        vi.mocked(listSignatures).mockClear();
        const inputClick = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined);
        inputClick.mockClear();
        const op = shapeOp();
        const { view, props, stage } = renderCanvas({ activeTool: tool, operations: [op], selectedIds: [op.id] });
        const effects = () =>
          vi.mocked(props.onOperationAdd).mock.calls.length +
          vi.mocked(props.onOperationsAdd).mock.calls.length +
          vi.mocked(listSignatures).mock.calls.length +
          inputClick.mock.calls.length +
          view.container.querySelectorAll('[role="dialog"]').length;
        const end = dragOverlay(stage, view.container.querySelector(".operation--shape-rectangle")!, [...path, [START.x + dx, START.y + dy]]);
        fireEvent.pointerUp(stage, { clientX: end.x, clientY: end.y, pointerId: 1 });
        fireEvent.click(stage, { clientX: end.x, clientY: end.y });
        expect(effects()).toBe(0);
        // Not vacuous: for click-to-place tools the next genuine click does place.
        if (CLICK_TOOLS.includes(tool)) {
          fireEvent.click(stage, { clientX: 300, clientY: 300 });
          expect(effects()).toBeGreaterThan(0);
        }
        view.unmount();
        inputClick.mockRestore();
      }),
      { numRuns: 30 },
    );
  });
});

describe("placeholder-discard 974ee31", () => {
  beforeEach(installStageStubs);

  const textBox = (text: string, replacement: boolean): TextOperation => ({
    id: "text-1", type: "text", pageIndex: 0, rect: { x: 50, y: 600, width: 160, height: 18 }, createdAt: 1,
    text, fontFamily: "Helvetica", fontSize: 14, color: "#111111", align: "left",
    ...(replacement ? { whiteout: true, sourceCoverRect: { x: 50, y: 600, width: 120, height: 30 } } : {}),
  });
  const textValue = fc.oneof(
    fc.constantFrom("", " ", "\n", NEW_TEXT_PLACEHOLDER, ` ${NEW_TEXT_PLACEHOLDER} `),
    fc.string({ maxLength: 8 }),
  );

  it("ending an edit removes a new box left empty or at its placeholder, and never a replacement", async () => {
    await fc.assert(
      fc.asyncProperty(textValue, fc.boolean(), async (text, replacement) => {
        const op = textBox(text, replacement);
        const { view, props, stage } = renderCanvas({ activeTool: "text", operations: [op], selectedIds: [op.id] });
        fireEvent.pointerDown(view.container.querySelector(".operation--text")!, { clientX: 60, clientY: 610, pointerId: 1 });
        fireEvent.pointerUp(stage);
        view.rerender(<PdfCanvas {...props} operations={[op]} selectedIds={[]} />);
        const untouched = text.trim() === "" || text.trim() === NEW_TEXT_PLACEHOLDER;
        if (!replacement && untouched) {
          await waitFor(() => expect(props.onOperationRemove).toHaveBeenCalledWith(op.id));
        } else {
          await waitFor(() => expect(view.container.querySelector(".operation--text.is-editing")).toBeNull());
          expect(props.onOperationRemove).not.toHaveBeenCalled();
        }
        view.unmount();
      }),
      { numRuns: 25 },
    );
  });
});

describe("stale-embedded-font 24772c9 (0e43fcc)", () => {
  beforeEach(installStageStubs);

  it("after a catalog font is picked, the overlay never keeps the document's embedded face", () => {
    fc.assert(
      fc.property(fc.constantFrom("Helvetica", "Times-Roman", "Courier", "Inter", "Georgia"), fc.stringMatching(/^[A-Za-z0-9_]{1,8}$/), (family, key) => {
        const embedded: TextOperation = {
          id: "text-2", type: "text", pageIndex: 0, rect: { x: 50, y: 600, width: 160, height: 18 }, createdAt: 1,
          text: "Total", fontFamily: "Inter", fontSize: 14, color: "#111111", align: "left",
          embeddedFontKey: key, cssFontFamily: `"Embedded ${key}"`, detectedFontName: `${key}-Bold`,
        };
        const patch = fontFamilyPatch(family);
        const picked = { ...embedded, ...patch } as TextOperation;
        expect(picked.fontFamily).toBe(family);
        expect([picked.embeddedFontKey, picked.cssFontFamily, picked.detectedFontName]).toEqual([undefined, undefined, undefined]);
        const documentFonts = { [key]: { key, bytes: new Uint8Array([1, 2, 3]) } };
        const { view, props } = renderCanvas({ operations: [embedded], documentFonts });
        const renderedFamily = () => (view.container.querySelector(".operation--text") as HTMLElement).style.fontFamily;
        // Not vacuous: before the pick the overlay does use the embedded face.
        expect(renderedFamily()).toMatch(/akkiembed-/);
        // Same render as the pick, before any effect has cleared the cached face.
        view.rerender(<PdfCanvas {...props} operations={[picked]} documentFonts={documentFonts} />);
        expect(renderedFamily()).not.toMatch(/akkiembed-/);
        view.unmount();
      }),
      { numRuns: 25 },
    );
  });
});

describe("group-drag-clamp 765b56d", () => {
  beforeEach(installStageStubs);

  const memberRect = record({
    x: fc.integer({ min: 0, max: 562 }),
    y: fc.integer({ min: 0, max: 742 }),
    width: fc.integer({ min: 10, max: 50 }),
    height: fc.integer({ min: 10, max: 50 }),
  });

  it("a group drag moves every member by one shared delta and leaves every member on the page", () => {
    fc.assert(
      fc.property(
        fc.array(memberRect, { minLength: 2, maxLength: 4 }),
        fc.tuple(fc.integer({ min: -900, max: 900 }), fc.integer({ min: -900, max: 900 })).filter(([dx, dy]) => Math.hypot(dx, dy) >= 5),
        (rects, [dx, dy]) => {
          const operations = rects.map((rect, index) => shapeOp({ id: `member-${index}`, rect }));
          const { view, props, stage } = renderCanvas({ operations, selectedIds: operations.map((operation) => operation.id) });
          const overlays = view.container.querySelectorAll(".operation--shape-rectangle");
          fireEvent.pointerDown(overlays[0], { clientX: 300, clientY: 300, pointerId: 1 });
          fireEvent.pointerMove(stage, { clientX: 300 + dx, clientY: 300 + dy, pointerId: 1 });
          fireEvent.pointerUp(stage, { clientX: 300 + dx, clientY: 300 + dy, pointerId: 1 });
          const translate = vi.mocked(props.onOperationsTranslate);
          expect(translate).toHaveBeenCalledTimes(1);
          const [ids, committedDx, committedDy] = translate.mock.calls[0];
          expect(ids).toEqual(operations.map((operation) => operation.id));
          for (const { rect } of operations) {
            expect(rect.x + committedDx).toBeGreaterThanOrEqual(-1e-9);
            expect(rect.x + committedDx + rect.width).toBeLessThanOrEqual(PAGE.width + 1e-9);
            expect(rect.y + committedDy).toBeGreaterThanOrEqual(-1e-9);
            expect(rect.y + committedDy + rect.height).toBeLessThanOrEqual(PAGE.height + 1e-9);
          }
          view.unmount();
        },
      ),
      { numRuns: 30 },
    );
  });
});

describe("busy-disable 765b56d", () => {
  beforeEach(installStageStubs);

  it("a disabled canvas ignores every delete and nudge key, whatever is selected and whichever tool is armed", () => {
    const callout: EditOperation = {
      id: "callout-1", type: "annotation", kind: "callout", pageIndex: 0, rect: { x: 180, y: 480, width: 200, height: 90 },
      anchor: { x: 100, y: 500 }, elbow: { x: 160, y: 525 }, text: "Callout", color: "#4f46e5", fillColor: "#fff",
      textColor: "#111827", fontSize: 12, strokeWidth: 1.5, opacity: 1, createdAt: 1,
    };
    const shape = shapeOp();
    const key = fc.constantFrom("Delete", "Backspace", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown");
    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_TOOLS),
        fc.subarray([callout.id, shape.id], { minLength: 1 }),
        fc.array(fc.tuple(key, fc.boolean()), { minLength: 1, maxLength: 6 }),
        (tool, selectedIds, presses) => {
          const { view, props } = renderCanvas({ activeTool: tool, disabled: true, operations: [callout, shape], selectedIds });
          const handles = view.container.querySelectorAll('button[aria-label^="Move callout"]');
          for (const [pressed, shiftKey] of presses) {
            fireEvent.keyDown(window, { key: pressed, shiftKey });
            handles.forEach((handle) => fireEvent.keyDown(handle, { key: pressed, shiftKey }));
          }
          expect(props.onOperationsRemove).not.toHaveBeenCalled();
          expect(props.onOperationRemove).not.toHaveBeenCalled();
          expect(props.onOperationUpdate).not.toHaveBeenCalled();
          expect(props.onOperationsTranslate).not.toHaveBeenCalled();
          view.unmount();
        },
      ),
      { numRuns: 25 },
    );
  });
});

describe("hint-banner fc15df6", () => {
  beforeEach(installStageStubs);

  const hintedTools = ALL_TOOLS.filter((tool) => tool !== "select" && getToolHint(tool));
  const drawingTools = hintedTools.filter((tool) => ["region", "ink", "erase", "crop"].includes(TOOL_BY_ID[tool].placement));

  const elapsedMs = fc.oneof(fc.integer({ min: 0, max: 3999 }), fc.integer({ min: 4000, max: 20_000 }), fc.constantFrom(0, 3999, 4000));

  it("an armed tool's hint shows until 4 s have passed, then is gone", () => {
    fc.assert(
      fc.property(fc.constantFrom(...hintedTools), elapsedMs, (tool, elapsed) => {
        vi.useFakeTimers();
        const { view } = renderCanvas({ activeTool: tool });
        act(() => {
          vi.advanceTimersByTime(elapsed);
        });
        expect(view.container.querySelector(".canvas-hint") !== null).toBe(elapsed < 4000);
        view.unmount();
        vi.useRealTimers();
      }),
      { numRuns: 30 },
    );
  });

  it("while a drag-to-draw is in progress the hint stays, however long it takes", () => {
    fc.assert(
      fc.property(fc.constantFrom(...drawingTools), fc.integer({ min: 0, max: 20_000 }), fc.integer({ min: 0, max: 20_000 }), (tool, before, during) => {
        vi.useFakeTimers();
        const { view, stage } = renderCanvas({ activeTool: tool });
        act(() => {
          vi.advanceTimersByTime(before);
        });
        fireEvent.pointerDown(stage, { clientX: 40, clientY: 50, pointerId: 1 });
        fireEvent.pointerMove(stage, { clientX: 180, clientY: 160, pointerId: 1 });
        act(() => {
          vi.advanceTimersByTime(during);
        });
        expect(view.container.querySelector(".canvas-hint")).not.toBeNull();
        view.unmount();
        vi.useRealTimers();
      }),
      { numRuns: 30 },
    );
  });
});

// ---- useEditorController harness (mirrors tests/useEditorController.test.tsx) ----

const engine = vi.mocked(pdfEngine, true);
const sizes = [{ width: 612, height: 792 }];
type Controller = ReturnType<typeof useEditorController>;

function primeEngine(fingerprint?: string) {
  engine.getPageSizes.mockResolvedValue(sizes);
  engine.extractTextAndFonts.mockResolvedValue({ items: [], fonts: {}, links: [] });
  engine.loadDocument.mockResolvedValue({ name: "doc.pdf", bytes: new Uint8Array([1, 2, 3]), pageCount: 1, fingerprint });
  engine.insertBlankPage.mockResolvedValue(new Uint8Array([9]));
  engine.deletePage.mockResolvedValue(new Uint8Array([9]));
  engine.rotatePage.mockResolvedValue(new Uint8Array([9]));
  engine.cropPages.mockResolvedValue({ bytes: new Uint8Array([9]), cropBounds: [] });
  vi.mocked(validatePdfFile).mockResolvedValue({ ok: true });
}

async function openController(fingerprint?: string) {
  primeEngine(fingerprint);
  const hook = renderHook(() => useEditorController());
  await act(async () => {
    await hook.result.current.openFile(new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], "doc.pdf", { type: "application/pdf" }));
  });
  return hook;
}

const CROP = { x: 61.2, y: 79.2, width: 306, height: 396 };
const documentMutation = {
  insert: (controller: Controller) => controller.insertPageAfter(),
  delete: (controller: Controller) => controller.deleteCurrentPage(),
  rotate: (controller: Controller) => controller.rotateCurrentPage(),
  crop: (controller: Controller) => controller.cropPages(CROP, "current"),
  undo: (controller: Controller) => controller.undo(),
  redo: (controller: Controller) => controller.redo(),
};
type MutationName = keyof typeof documentMutation;

describe("group-dup-selection 2fd4c03", () => {
  const operation = (index: number): EditOperation => shapeOp({ id: `seed-${index}`, rect: { x: 20 + index * 30, y: 300, width: 20, height: 20 } });

  it("after duplicating any selection, exactly the new clones are selected", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 6 }).chain((count) => fc.tuple(fc.constant(count), fc.subarray([...Array(count).keys()], { minLength: 1 }))), async ([count, picked]) => {
        primeEngine("fp-1");
        const { result, unmount } = renderHook(() => useEditorController());
        const seeds = [...Array(count).keys()].map(operation);
        await act(async () => {
          result.current.dispatch({ type: "reset", operations: seeds });
          result.current.dispatch({ type: "select", ids: picked.map((index) => seeds[index].id) });
        });
        await act(async () => {
          result.current.duplicateSelected();
        });
        const seedIds = new Set(seeds.map((seed) => seed.id));
        const cloneIds = result.current.editState.operations.map((op) => op.id).filter((id) => !seedIds.has(id));
        expect(cloneIds).toHaveLength(picked.length);
        expect([...result.current.editState.selectedIds].sort()).toEqual([...cloneIds].sort());
        unmount();
      }),
      { numRuns: 30 },
    );
  });
});

describe("fingerprint-stable 2fd4c03", () => {
  it("the session id survives any sequence of page edits, crops, undos and redos", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(fc.constant("fp-1"), { nil: undefined }),
        fc.array(fc.constantFrom<MutationName>("insert", "delete", "rotate", "crop", "undo", "redo"), { minLength: 1, maxLength: 6 }),
        async (fingerprint, steps) => {
          const { result, unmount } = await openController(fingerprint);
          let expected: string | undefined = fingerprint;
          for (const name of steps) {
            await act(async () => {
              await documentMutation[name](result.current);
            });
            expected ??= result.current.document?.fingerprint;
            expect(result.current.document?.fingerprint).toBe(expected);
          }
          unmount();
        },
      ),
      { numRuns: 30 },
    );
  });
});

describe("concurrent-doc-mutation 765b56d", () => {
  it("of any burst of concurrent document mutations, only the first reaches the engine", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.constantFrom<MutationName>("insert", "delete", "rotate", "crop", "undo"), { minLength: 1, maxLength: 6 }), async (burst) => {
        const { result, unmount } = await openController("fp-1");
        // A finished page edit gives undo a document snapshot to restore.
        await act(async () => {
          await result.current.rotateCurrentPage();
        });
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const held = <T,>(value: T) => async () => {
          await gate;
          return value;
        };
        engine.insertBlankPage.mockReset().mockImplementation(held(new Uint8Array([11])));
        engine.deletePage.mockReset().mockImplementation(held(new Uint8Array([12])));
        engine.rotatePage.mockReset().mockImplementation(held(new Uint8Array([13])));
        engine.cropPages.mockReset().mockImplementation(held({ bytes: new Uint8Array([14]), cropBounds: [] }));
        engine.getPageSizes.mockReset().mockImplementation(held(sizes));
        const mutatorCalls = () =>
          engine.insertBlankPage.mock.calls.length +
          engine.deletePage.mock.calls.length +
          engine.rotatePage.mock.calls.length +
          engine.cropPages.mock.calls.length;
        const engineCalls = () => mutatorCalls() + engine.getPageSizes.mock.calls.length;

        let requests: Array<Promise<unknown>> = [];
        act(() => {
          requests = burst.map((name) => documentMutation[name](result.current));
        });
        // The engine is a lazy import; give every request time to reach it.
        for (let tick = 0; tick < 5; tick += 1) {
          await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
          });
        }
        expect(engineCalls()).toBe(1);
        expect(result.current.isBusy).toBe(true);

        await act(async () => {
          release();
          await Promise.all(requests);
        });
        expect(mutatorCalls()).toBe(burst[0] === "undo" ? 0 : 1);
        expect(result.current.isBusy).toBe(false);

        // The lock is released: the next mutation runs.
        await act(async () => {
          await result.current.rotateCurrentPage();
        });
        expect(engine.rotatePage).toHaveBeenCalledTimes(burst[0] === "rotate" ? 2 : 1);
        unmount();
      }),
      { numRuns: 30 },
    );
  });
});

describe("sig-pointer-isolation 35d1af5, 0d6258b", () => {
  type PadEvent = { type: "down" | "move" | "up" | "cancel"; pointerId: number; x: number; y: number; buttons: number };
  // Pointer 1 samples sit in the top band and pointer 2 samples in the bottom band, so a stroke's origin is readable from its points.
  const padEvent: fc.Arbitrary<PadEvent> = fc.constantFrom(1, 2).chain((pointerId) =>
    record({
      type: fc.constantFrom("down" as const, "move" as const, "move" as const, "move" as const, "up" as const, "cancel" as const),
      pointerId: fc.constant(pointerId),
      x: fc.integer({ min: 0, max: 440 }),
      y: pointerId === 1 ? fc.integer({ min: 0, max: 70 }) : fc.integer({ min: 90, max: 160 }),
      buttons: fc.constantFrom(1, 1, 1, 0),
    }),
  );

  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () =>
        ({
          fillStyle: "#000000", setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(),
          quadraticCurveTo: vi.fn(), closePath: vi.fn(), fill: vi.fn(),
        }) as never,
    );
    spyOnMissing(HTMLElement.prototype, "setPointerCapture");
    vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockImplementation(
      () => ({ left: 0, top: 0, x: 0, y: 0, width: 440, height: 160, right: 440, bottom: 160, toJSON: () => ({}) }) as DOMRect,
    );
  });

  it("one pointer inks at a time: no stroke mixes pointers, and a cancelled stroke is dropped", () => {
    fc.assert(
      fc.property(fc.array(padEvent, { minLength: 1, maxLength: 25 }), (events) => {
        vi.mocked(renderInk).mockClear();
        const view = render(<SignatureModal onCancel={() => undefined} onSave={() => undefined} />);
        fireEvent.click(within(view.container).getByRole("tab", { name: "Draw" }));
        const canvas = view.container.querySelector(".signature-modal__canvas") as HTMLCanvasElement;
        let active: number | null = null;
        const model: Array<Array<{ x: number; y: number }>> = [];
        for (const event of events) {
          const init = { clientX: event.x, clientY: event.y, pointerId: event.pointerId, buttons: event.buttons };
          if (event.type === "down") {
            fireEvent.pointerDown(canvas, { ...init, buttons: 1 });
            if (active === null) {
              active = event.pointerId;
              model.push([{ x: event.x, y: event.y }]);
            }
          } else if (event.type === "move") {
            fireEvent.pointerMove(canvas, init);
            if (active === event.pointerId) {
              if (event.buttons === 0) active = null;
              else model[model.length - 1].push({ x: event.x, y: event.y });
            }
          } else if (event.type === "up") {
            fireEvent.pointerUp(canvas, init);
            if (active === event.pointerId) active = null;
          } else {
            fireEvent.pointerCancel(canvas, init);
            if (active === event.pointerId) {
              active = null;
              model.pop();
            }
          }
        }
        const calls = vi.mocked(renderInk).mock.calls;
        const snap = (value: number) => Math.round(value * 1e6) / 1e6;
        const painted = (calls[calls.length - 1][1] as InkStroke[]).map((stroke) => stroke.points.map(({ x, y }) => ({ x: snap(x), y: snap(y) })));
        for (const stroke of painted) expect(new Set(stroke.map(({ y }) => (y <= 70 ? 1 : 2))).size).toBe(1);
        expect(painted).toEqual(model);
        view.unmount();
      }),
      { numRuns: 60 },
    );
  });
});

describe("error-boundary 2fd4c03", () => {
  // Falsy thrown values blanked the page on main (the boundary tested the value itself); fixed.
  const thrown = fc.oneof(
    fc.string().map((message) => new Error(message)),
    fc.string(),
    fc.integer(),
    fc.boolean(),
    fc.constantFrom(null, undefined, Number.NaN),
    fc.object(),
  );

  it("any render error shows the recovery fallback instead of a blank page", () => {
    const swallowUncaught = (event: ErrorEvent) => event.preventDefault();
    window.addEventListener("error", swallowUncaught);
    try {
      fc.assert(
        fc.property(thrown, (error) => {
          const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
          consoleError.mockClear();
          const Bomb = (): never => {
            throw error;
          };
          const view = render(
            <ErrorBoundary>
              <Bomb />
            </ErrorBoundary>,
          );
          const screen = within(view.container);
          expect(screen.getByRole("alert")).toBeInTheDocument();
          expect(screen.getByText("Something went wrong.")).toBeInTheDocument();
          expect(screen.getByText(/autosaved locally/i)).toBeInTheDocument();
          expect(screen.getByRole("button", { name: "Reload editor" })).toBeInTheDocument();
          expect(screen.getByRole("button", { name: "Back to home" })).toBeInTheDocument();
          expect(consoleError).toHaveBeenCalledWith("Unhandled render error", error, expect.anything());
          view.unmount();
          consoleError.mockRestore();
        }),
        { numRuns: 40 },
      );
    } finally {
      window.removeEventListener("error", swallowUncaught);
    }
  });
});

describe("native-img-drag 5657f47", () => {
  beforeEach(installStageStubs);
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  it("no image or signature overlay can start a native browser drag that steals the move gesture", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom("image", "signature"), { minLength: 1, maxLength: 4 }), fc.boolean(), (kinds, selected) => {
        const operations: EditOperation[] = kinds.map((kind, index) => {
          const base = { id: `${kind}-${index}`, pageIndex: 0, rect: { x: 40 + index * 120, y: 400, width: 100, height: 60 }, createdAt: 1 };
          return kind === "image"
            ? { ...base, type: "image", dataUrl: PNG, mimeType: "image/png" }
            : { ...base, type: "signature", mode: "image", value: PNG, color: "#000", fontFamily: "Caveat" };
        });
        const { view } = renderCanvas({ operations, selectedIds: selected ? [operations[0].id] : [] });
        const images = [...view.container.querySelectorAll(".page-stage img")];
        expect(images.length).toBeGreaterThanOrEqual(kinds.length);
        for (const image of images) expect(image.getAttribute("draggable")).toBe("false");
        view.unmount();
      }),
      { numRuns: 25 },
    );
  });
});

describe("busy-disable (pointer) 765b56d", () => {
  beforeEach(installStageStubs);

  it("a disabled canvas is inert, whatever the tool, so the browser routes no pointer input to it", () => {
    fc.assert(
      fc.property(fc.constantFrom(...ALL_TOOLS), fc.boolean(), (tool, disabled) => {
        const { view } = renderCanvas({ activeTool: tool, disabled });
        const inertRoots = view.container.querySelectorAll("[inert]");
        expect(inertRoots.length > 0).toBe(disabled);
        if (disabled) expect([...inertRoots].some((node) => node.contains(view.container.querySelector(".page-stage")))).toBe(true);
        view.unmount();
      }),
      { numRuns: 40 },
    );
  });
});

describe("text-layer-observer 4b92612, 2fd4c03, 246c0a6", () => {
  beforeEach(installStageStubs);

  it("style changes outside the PDF text layer never re-run the span scan", async () => {
    const mutationTarget = fc.constantFrom(".react-pdf__Page__canvas", ".page-stage", ".operation");
    await fc.assert(
      fc.asyncProperty(fc.array(fc.tuple(mutationTarget, fc.integer({ min: 1, max: 99 })), { minLength: 1, maxLength: 6 }), async (mutations) => {
        const cover = { x: 0, y: 600, width: 100, height: 100 };
        const op: TextOperation = {
          id: "replacement", type: "text", pageIndex: 0, rect: cover, sourceCoverRect: cover, createdAt: 1, text: "New",
          fontFamily: "Helvetica", fontSize: 12, color: "#000", align: "left",
        };
        const { view } = renderCanvas({ operations: [op] });
        const layer = view.container.querySelector(".react-pdf__Page__textContent")!;
        const span = document.createElement("span");
        let bounds = { left: 10, top: 100, right: 60, bottom: 150, width: 50, height: 50, x: 10, y: 100, toJSON() {} };
        span.getBoundingClientRect = () => bounds as DOMRect;
        await act(async () => {
          layer.append(span);
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
        await waitFor(() => expect(span.getAttribute("data-akki-suppressed")).toBe("true"));
        // Out from under the cover: only a real text-layer change may re-scan it.
        bounds = { left: 10, top: 700, right: 60, bottom: 740, width: 50, height: 40, x: 10, y: 700, toJSON() {} };
        for (const [selector, value] of mutations) {
          await act(async () => {
            (view.container.querySelector(selector) as HTMLElement | null)?.style.setProperty("opacity", `0.${value}`);
            await new Promise((resolve) => setTimeout(resolve, 0));
          });
        }
        expect(span.getAttribute("data-akki-suppressed")).toBe("true");
        view.unmount();
      }),
      { numRuns: 15 },
    );
  });
});

describe("png-export-chrome 92bfdea, 71b731a (PNG export since removed; the invariant stays)", () => {
  it("what is selected or being edited never reaches an export", async () => {
    const formats = ["pdf", "txt", "csv", "xlsx"] as const;
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...formats), fc.integer({ min: 1, max: 4 }).chain((count) => fc.tuple(fc.constant(count), fc.subarray([...Array(count).keys()]))), async (format, [count, picked]) => {
        const { exportPipeline } = await import("../../src/engine/exportPipeline");
        const exportCall = vi.mocked(exportPipeline.export);
        exportCall.mockReset();
        exportCall.mockResolvedValue({ skippedOperations: [] });
        const hook = await openController();
        const operations = Array.from({ length: count }, (_, index) => shapeOp({ id: `shape-${index}` }));
        act(() => hook.result.current.addOperations(operations));
        await act(async () => {
          await hook.result.current.runExport(format);
        });
        act(() => hook.result.current.dispatch({ type: "select", ids: picked.map((index) => `shape-${index}`) }));
        await act(async () => {
          await hook.result.current.runExport(format);
        });
        const [first, second] = exportCall.mock.calls;
        expect(second).toEqual(first);
        expect(JSON.stringify(first)).not.toMatch(/selected|editing|guide|handle/i);
        hook.unmount();
      }),
      { numRuns: 15 },
    );
  });
});

describe("pricing-copy 7b20a7f", () => {
  it("the supporter tier always states its $29 suggestion and $10 minimum, and links out only to a valid checkout", async () => {
    const { PricingRoute } = await import("../../src/routes/PricingRoute");
    const { parsePolarCheckoutUrl } = await import("../../src/config/pricing");
    const { MemoryRouter } = await import("react-router-dom");
    fc.assert(
      fc.property(fc.oneof(fc.constant(""), fc.webUrl(), fc.constantFrom("https://buy.polar.sh/polar_cl_abc123", "http://buy.polar.sh/polar_cl_abc", "https://buy.polar.sh/checkout/polar_c_x")), (configured) => {
        vi.stubEnv("VITE_POLAR_SUPPORTER_CHECKOUT_URL", configured);
        const view = render(<MemoryRouter><PricingRoute /></MemoryRouter>);
        const page = within(view.container);
        expect(page.getByText("$29")).toBeInTheDocument();
        expect(page.getByText(/\$10 minimum/)).toBeInTheDocument();
        const checkout = parsePolarCheckoutUrl(configured);
        const links = [...view.container.querySelectorAll<HTMLAnchorElement>("a")].map((link) => link.href).filter((href) => href.includes("polar.sh"));
        expect(links).toEqual(checkout ? [checkout] : []);
        view.unmount();
        vi.unstubAllEnvs();
      }),
      { numRuns: 30 },
    );
  });
});

describe("ribbon-escape 2fd4c03", () => {
  it("wherever focus is inside the open history, Escape closes it and returns focus to the history button", async () => {
    const { ToolRibbon } = await import("../../src/components/ToolRibbon");
    const entries = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ id: `h${index}`, label: `Edit ${index}`, timestamp: index, operations: [] }));
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), fc.nat(8), (count, tabs) => {
        const noop = vi.fn();
        const view = render(
          <ToolRibbon
            canRedo canUndo disabled={false} documentName="doc.pdf" historyEntries={entries(count)} scale={1} selectedIds={[]}
            onExport={noop} onFit={noop} onDeletePage={noop} onFindReplace={noop} onHome={noop} onInsertPage={noop} onRedo={noop}
            onRemove={noop} onRestoreHistory={noop} onRotate={noop} onRotatePage={noop} onUndo={noop} onZoomIn={noop} onZoomOut={noop}
          />,
        );
        const page = within(view.container);
        const trigger = page.getByTitle("Undo history");
        fireEvent.click(trigger);
        const dialog = page.getByRole("dialog");
        const focusable = [...dialog.querySelectorAll<HTMLElement>("button, [tabindex]")];
        const target = focusable[tabs % focusable.length] ?? dialog;
        target.focus();
        fireEvent.keyDown(target, { key: "Escape" });
        expect(page.queryByRole("dialog")).toBeNull();
        expect(document.activeElement).toBe(trigger);
        view.unmount();
      }),
      { numRuns: 30 },
    );
  });
});

describe("escape-precedence 765b56d", () => {
  it("Escape closes the narrow-screen sidebar only when nothing else claimed it", async () => {
    const { WorkbenchSidebar } = await import("../../src/components/WorkbenchSidebar");
    fc.assert(
      fc.property(fc.integer({ min: 320, max: 1600 }), fc.boolean(), fc.constantFrom("All tools", "Pages", "Annotate", "Forms", "Sign", "History", "Export", "Help"), (width, claimed, panel) => {
        vi.stubGlobal("innerWidth", width);
        const noop = vi.fn();
        const view = render(
          <WorkbenchSidebar
            activeTool="select" disabled={false} pageCount={2} scale={1} historyEntries={[]} canRedo={false} selectedCount={0}
            pages={<div>Pages</div>} onToolChange={noop} onHome={noop} onFind={noop} onInsertPage={noop} onDeletePage={noop}
            onRotatePage={noop} onRotateView={noop} onFit={noop} onZoomIn={noop} onZoomOut={noop} onUndo={noop} onRedo={noop}
            onRestoreHistory={noop} onExport={noop} onProperties={noop} onDuplicate={noop} onRemove={noop}
          />,
        );
        const page = within(view.container);
        fireEvent.click(within(page.getByRole("navigation")).getByRole("button", { name: panel }));
        const panelOpen = () => view.container.querySelector(".workspace-panel") !== null;
        expect(panelOpen()).toBe(true);
        const escape = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
        if (claimed) escape.preventDefault();
        act(() => {
          window.dispatchEvent(escape);
        });
        expect(panelOpen()).toBe(!(width < 1000 && !claimed));
        view.unmount();
        vi.unstubAllGlobals();
      }),
      { numRuns: 40 },
    );
  });
});
