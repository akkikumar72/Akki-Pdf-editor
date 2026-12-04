import { pdfjs } from "react-pdf";
import pdfWorkerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";

// Evaluated with the editor chunk, before any react-pdf <Document> renders.
pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerSrc;
