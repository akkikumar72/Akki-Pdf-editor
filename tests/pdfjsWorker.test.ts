import { describe, expect, it, vi } from "vitest";

vi.mock("react-pdf", () => ({ pdfjs: { GlobalWorkerOptions: {} } }));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "worker.js" }));

describe("pdfjsWorker", () => {
  it("points react-pdf's PDF.js at the bundled worker when the editor chunk loads", async () => {
    const { pdfjs } = await import("react-pdf");
    await import("../src/components/pdfjsWorker");
    expect((pdfjs.GlobalWorkerOptions as { workerSrc?: string }).workerSrc).toBe("worker.js");
  });
});
