import type { DocumentFonts, EditOperation } from "../types/editor";
import { downloadBlob, safeBaseName } from "../utils/download";
import { PdfEngine, pdfEngine as defaultPdfEngine } from "./pdfEngine";

export type ExportContext = {
  filename: string;
  bytes: Uint8Array;
  operations: EditOperation[];
  fonts?: DocumentFonts;
  /** Original /Link annotation ids mirrored as imported link operations — stripped from the PDF export to avoid duplicates. */
  suppressLinkAnnotationIds?: string[];
};

export type ExportResult = {
  /** Operations the PDF writer could not render (e.g. unencodable characters); the export completed without them. */
  skippedOperations: EditOperation[];
};

export class ExportPipeline {
  constructor(private readonly engine: PdfEngine = defaultPdfEngine) {}

  /** Writes the edits into the PDF and downloads it. */
  async export(context: ExportContext): Promise<ExportResult> {
    const skippedOperations: EditOperation[] = [];
    const bytes = await this.engine.savePdf(context.bytes, context.operations, context.fonts, {
      suppressLinkAnnotationIds: context.suppressLinkAnnotationIds,
      onOperationError: (operation) => skippedOperations.push(operation),
    });
    downloadBlob(new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), `${safeBaseName(context.filename)}-edited.pdf`);
    return { skippedOperations };
  }
}

export const exportPipeline = new ExportPipeline();
