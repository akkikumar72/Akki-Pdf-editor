// Engine and persistence bugs that need a stubbed PDF.js or IndexedDB.
import "fake-indexeddb/auto";
import fc from "fast-check";
import { PDFArray, PDFDocument, PDFName, PDFNumber, type PDFDict } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "worker-src" }));
const pdfjs = vi.hoisted(() => ({ getDocument: (() => undefined) as (...args: unknown[]) => unknown }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: (...args: unknown[]) => pdfjs.getDocument(...args),
}));

import { PdfEngine } from "../../src/engine/pdfEngine";
import { isEncryptedPdfError } from "../../src/utils/fileValidation";
import { closeStorageConnection, saveSession } from "../../src/utils/storage";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("pdfjs-destroy f1e7d6b (batch H)", () => {
  // What each page call does: work, or throw. Annotation and operator-list
  // failures are tolerated; a page or text failure fails the extraction.
  const pagePlan = fc.record({
    getPage: fc.boolean(),
    getAnnotations: fc.boolean(),
    getTextContent: fc.boolean(),
    getOperatorList: fc.boolean(),
  });

  it("every PDF.js document opened for extraction is destroyed exactly once, whatever fails", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(pagePlan, { minLength: 1, maxLength: 4 }), fc.boolean(), async (plans, destroyRejects) => {
        const destroy = vi.fn(() => (destroyRejects ? Promise.reject(new Error("destroy failed")) : Promise.resolve()));
        const fail = (ok: boolean, value: unknown) => (ok ? Promise.resolve(value) : Promise.reject(new Error("page failure")));
        const pdf = {
          numPages: plans.length,
          destroy,
          getPage: (pageNumber: number) => {
            const plan = plans[pageNumber - 1];
            return fail(plan.getPage, {
              getAnnotations: () => fail(plan.getAnnotations, []),
              getTextContent: () => fail(plan.getTextContent, { items: [{ str: "Hi", transform: [12, 0, 0, 12, 10, 700], width: 12, height: 12 }], styles: {} }),
              getOperatorList: () => fail(plan.getOperatorList, {}),
              commonObjs: { has: () => false, get: () => undefined },
            });
          },
        };
        pdfjs.getDocument = () => ({ promise: Promise.resolve(pdf) });
        const outcome = await new PdfEngine().extractText(new Uint8Array([1, 2, 3])).then(() => "ok", () => "failed");
        const shouldFail = plans.some((plan) => !plan.getPage || !plan.getTextContent);
        expect(outcome).toBe(shouldFail ? "failed" : "ok");
        expect(destroy).toHaveBeenCalledTimes(1);
      }),
      { numRuns: 80 },
    );
  });

  it("a document opened to read its metadata is destroyed exactly once", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 50 }), async (pages) => {
        const destroy = vi.fn(async () => undefined);
        pdfjs.getDocument = () => ({ promise: Promise.resolve({ numPages: pages, fingerprints: ["fp"], destroy }) });
        const file = { name: "doc.pdf", arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer } as unknown as File;
        const loaded = await new PdfEngine().loadDocument(file);
        expect(loaded.pageCount).toBe(pages);
        expect(destroy).toHaveBeenCalledTimes(1);
      }),
      { numRuns: 40 },
    );
  });
});

describe("encrypted-pdf-rejection", () => {
  it("recognizes every PasswordException, EncryptedPDFError, or encryption message and ignores unrelated errors", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 40 }),
        fc.constantFrom("PasswordException", "EncryptedPDFError"),
        (message, name) => {
          const err = new Error(message);
          err.name = name;
          expect(isEncryptedPdfError(err)).toBe(true);
        },
      ),
      { numRuns: 60 },
    );
    fc.assert(
      fc.property(
        fc.string({ maxLength: 40 }).filter((s) => !/\b(password|encrypted)\b/i.test(s)),
        (message) => {
          expect(isEncryptedPdfError(new Error(message))).toBe(false);
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("imported-link suppression 412a49b", () => {
  it("export strips exactly the source link annotations mirrored as operations, and keeps every other one", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 6 }).chain((count) => fc.tuple(fc.constant(count), fc.subarray([...Array(count).keys()]))), async ([count, suppressedIndexes]) => {
        const source = await PDFDocument.create();
        const page = source.addPage([612, 792]);
        const refs = Array.from({ length: count }, (_, index) =>
          source.context.register(source.context.obj({ Type: "Annot", Subtype: "Link", Rect: [index * 50, 10, index * 50 + 40, 30] })),
        );
        page.node.set(PDFName.of("Annots"), source.context.obj(refs));
        const bytes = new Uint8Array(await source.save());
        const suppressed = suppressedIndexes.map((index) => `${refs[index].objectNumber}R`);

        const out = await new PdfEngine().savePdf(bytes, [], { suppressLinkAnnotationIds: suppressed });
        const saved = await PDFDocument.load(out);
        const annots = saved.getPage(0).node.Annots()?.asArray() ?? [];
        const keptLeftEdges = annots.map((entry) => {
          const rect = (saved.context.lookup(entry) as PDFDict).get(PDFName.of("Rect")) as PDFArray;
          return (rect.get(0) as PDFNumber).asNumber() / 50;
        });
        expect(keptLeftEdges).toEqual([...Array(count).keys()].filter((index) => !suppressedIndexes.includes(index)));
      }),
      { numRuns: 30 },
    );
  });
});

describe("idb-self-heal 2925759", () => {
  afterEach(async () => {
    await closeStorageConnection();
  });

  it("after any mix of browser-forced closes and version changes, every save still lands, reopening only when needed", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.constantFrom("save", "close", "versionchange"), { minLength: 1, maxLength: 12 }), async (events) => {
        await closeStorageConnection();
        const connections: Array<{ onclose: (() => void) | null; onversionchange: (() => void) | null; close: () => void }> = [];
        const saved: string[] = [];
        const open = vi.spyOn(indexedDB, "open").mockImplementation(() => {
          const db = {
            objectStoreNames: { contains: () => true },
            transaction: () => {
              const tx: Record<string, unknown> = {
                objectStore: () => ({ put: (session: { id: string }) => saved.push(session.id) }),
              };
              queueMicrotask(() => (tx.oncomplete as () => void)());
              return tx;
            },
            close: vi.fn(),
            onclose: null,
            onversionchange: null,
          };
          connections.push(db);
          const request: Record<string, unknown> = { result: db };
          queueMicrotask(() => (request.onsuccess as () => void)());
          return request as unknown as IDBOpenDBRequest;
        });

        let live = false;
        let expectedOpens = 0;
        for (const [index, event] of events.entries()) {
          if (event === "save") {
            if (!live) expectedOpens += 1;
            live = true;
            await saveSession({
              id: `s${index}`, name: "doc.pdf", updatedAt: index, bytes: new Uint8Array([1]), pageIndex: 0, scale: 1,
              editState: { operations: [], past: [], future: [] }, operations: [],
            });
          } else if (live) {
            const connection = connections[connections.length - 1];
            if (event === "close") connection.onclose!();
            else connection.onversionchange!();
            live = false;
          }
        }
        expect(saved).toEqual(events.flatMap((event, index) => (event === "save" ? [`s${index}`] : [])));
        expect(open).toHaveBeenCalledTimes(expectedOpens);
        open.mockRestore();
      }),
      { numRuns: 60 },
    );
  });
});
