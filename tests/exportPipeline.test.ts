import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExportPipeline, exportPipeline } from "../src/engine/exportPipeline";
import { PdfEngine } from "../src/engine/pdfEngine";
import * as download from "../src/utils/download";

it("exports a default singleton instance", () => {
  expect(exportPipeline).toBeInstanceOf(ExportPipeline);
});

describe("PDF export", () => {
  const fakeEngine = {
    savePdf: vi.fn(async () => new Uint8Array([1, 2, 3])),
  } as unknown as PdfEngine;
  let downloadSpy: ReturnType<typeof vi.spyOn>;

  function makePipeline() {
    return new ExportPipeline(fakeEngine);
  }

  const context = {
    filename: "My Report.pdf",
    bytes: new Uint8Array([0]),
    operations: [],
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    downloadSpy = vi.spyOn(download, "downloadBlob").mockImplementation(() => undefined);
  });

  it("routes to savePdf and downloads a pdf", async () => {
    const result = await makePipeline().export(context);
    expect(fakeEngine.savePdf).toHaveBeenCalledWith(
      context.bytes,
      context.operations,
      undefined,
      expect.objectContaining({ suppressLinkAnnotationIds: undefined, onOperationError: expect.any(Function) }),
    );
    expect(downloadSpy).toHaveBeenCalledWith(expect.any(Blob), "My-Report-edited.pdf");
    expect(result.skippedOperations).toEqual([]);
  });

  it("forwards imported-link suppression ids to savePdf", async () => {
    await makePipeline().export({ ...context, suppressLinkAnnotationIds: ["7R"] });
    expect(fakeEngine.savePdf).toHaveBeenCalledWith(
      context.bytes,
      context.operations,
      undefined,
      expect.objectContaining({ suppressLinkAnnotationIds: ["7R"] }),
    );
  });

  it("surfaces operations the PDF writer reported as failed", async () => {
    const failing = {
      id: "bad_text",
      type: "text",
      pageIndex: 0,
      rect: { x: 0, y: 0, width: 10, height: 10 },
      text: "日本語",
      fontFamily: "Helvetica",
      fontSize: 12,
      color: "#000000",
      align: "left",
      createdAt: 1,
    } as const;
    const reportingEngine = {
      savePdf: vi.fn(async (_bytes, operations, _fonts, options) => {
        options?.onOperationError?.(operations[0], new Error("WinAnsi cannot encode"));
        return new Uint8Array([1]);
      }),
    } as unknown as PdfEngine;
    const result = await new ExportPipeline(reportingEngine).export({ ...context, operations: [failing] });
    expect(result.skippedOperations).toEqual([failing]);
  });
});
