// Every fixed state, persistence and input-validation bug as a property.
import "fake-indexeddb/auto";
import fc from "fast-check";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeLegacyOperations } from "../../src/editor/linkTarget";
import { parsePolarCheckoutUrl } from "../../src/config/pricing";
import {
  DOCUMENT_SNAPSHOT_BYTE_LIMIT,
  DOCUMENT_SNAPSHOT_COUNT_LIMIT,
  EDIT_HISTORY_ENTRY_LIMIT,
  editReducer,
  initialEditState,
  type DocumentSnapshot,
  type EditAction,
  type EditState,
} from "../../src/state/editModel";
import type { EditOperation } from "../../src/types/editor";
import { dataUrlToBytes } from "../../src/utils/download";
import { MAX_IMAGE_BYTES, MAX_PDF_BYTES, validateImageFile, validatePdfFile } from "../../src/utils/fileValidation";
import { safeImageSrc } from "../../src/utils/safeImage";
import { clampInkPoint } from "../../src/utils/signatureInk";
import { clearSessions, closeStorageConnection, getSession, listSessions, saveSession } from "../../src/utils/storage";
import { sanitizeEmailToMailto, sanitizeTel, sanitizeUrl } from "../../src/utils/url";
import { operation, operations } from "./arbitraries";

/** A snapshot whose size is only declared: history accounting reads `byteLength`, never the bytes. */
const snapshot = (megabytes: number, pageIndex = 0): DocumentSnapshot => ({
  bytes: { byteLength: megabytes * 1024 * 1024 } as Uint8Array,
  pageIndex,
});

const action = (ops: EditOperation[]): fc.Arbitrary<EditAction> => {
  const id = ops.length ? fc.constantFrom(...ops.map((op) => op.id)) : fc.constant("missing");
  return fc.oneof(
    operation.map((added) => ({ type: "add" as const, operation: added })),
    fc.record({ type: fc.constant("translate" as const), ids: fc.array(id, { maxLength: 3 }), dx: fc.integer({ min: -9, max: 9 }), dy: fc.integer({ min: -9, max: 9 }) }),
    id.map((removed) => ({ type: "remove" as const, id: removed })),
    fc.integer({ min: 1, max: 120 }).map((size) => ({ type: "document-edit" as const, operations: [], label: "Crop", beforeDocument: snapshot(size) })),
    fc.constant({ type: "undo" as const, currentDocument: snapshot(4) }),
    fc.constant({ type: "redo" as const, currentDocument: snapshot(4) }),
  );
};

function snapshotUsage(state: EditState) {
  const snapshots = [...state.past, ...state.future].filter((entry) => entry.documentSnapshot);
  return {
    count: snapshots.length,
    bytes: snapshots.reduce((sum, entry) => sum + entry.documentSnapshot!.bytes.byteLength, 0),
  };
}

describe("undo-survives-page-ops 2fd4c03, c899419", () => {
  it("undoing a document edit restores the operations and selection from before it", () => {
    fc.assert(
      fc.property(operations(6), fc.array(fc.nat(6)), fc.integer({ min: 1, max: 10 }), (ops, selection, size) => {
        let state = editReducer(initialEditState, { type: "reset", operations: ops });
        state = editReducer(state, { type: "select", ids: selection.map((index) => ops[index]?.id).filter(Boolean) });
        const before = state;
        const after = editReducer(state, { type: "document-edit", operations: [], label: "Delete page", beforeDocument: snapshot(size, 2) });
        const undone = editReducer(after, { type: "undo", currentDocument: snapshot(size) });
        expect(undone.operations).toBe(before.operations);
        expect(undone.selectedIds).toEqual(before.selectedIds);
        expect(undone.future[0].documentSnapshot).toEqual(snapshot(size));
      }),
    );
  });

  it("history stays within 80 undo steps, 6 document snapshots and 256 MB, whatever the user does", () => {
    fc.assert(
      fc.property(fc.array(fc.nat(), { minLength: 1, maxLength: 120 }), fc.array(operation, { maxLength: 4 }), (choices, seedOps) => {
        let state = editReducer(initialEditState, { type: "reset", operations: seedOps });
        for (const choice of choices) {
          const next = fc.sample(action(state.operations), { numRuns: 1, seed: choice })[0];
          state = editReducer(state, next);
          expect(state.past.length).toBeLessThanOrEqual(EDIT_HISTORY_ENTRY_LIMIT);
          const usage = snapshotUsage(state);
          expect(usage.count).toBeLessThanOrEqual(DOCUMENT_SNAPSHOT_COUNT_LIMIT);
          expect(usage.bytes).toBeLessThanOrEqual(DOCUMENT_SNAPSHOT_BYTE_LIMIT);
        }
      }),
      { numRuns: 60 },
    );
  });
});

describe("retired-table-region e9a7d80", () => {
  it("restored sessions never contain a retired operation type and keep everything else in order", () => {
    fc.assert(
      fc.property(fc.array(fc.oneof(operation, operation.map((op) => ({ ...op, type: "table-region" }) as unknown as EditOperation))), (stored) => {
        const restored = normalizeLegacyOperations(stored);
        expect(restored.some((op) => (op.type as string) === "table-region")).toBe(false);
        expect(restored.map((op) => op.id)).toEqual(stored.filter((op) => (op.type as string) !== "table-region").map((op) => op.id));
      }),
    );
  });
});

describe("session-count-parity 2925759", () => {
  afterEach(async () => {
    await clearSessions();
    await closeStorageConnection();
  });

  it("the recent-sessions list reports exactly the number of edits a restore brings back", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.oneof(operation, operation.map((op) => ({ ...op, type: "table-region" }) as unknown as EditOperation)), { maxLength: 6 }), async (stored) => {
        await clearSessions();
        await saveSession({
          id: "s",
          name: "doc.pdf",
          updatedAt: 1,
          bytes: new Uint8Array([37, 80, 68, 70]),
          pageIndex: 0,
          scale: 1,
          rotation: 0,
          editState: { operations: stored, past: [], future: [] },
          operations: stored,
        });
        const [summary] = await listSessions();
        const restored = await getSession("s");
        expect(summary.operationCount).toBe(restored!.editState!.operations.length);
      }),
      { numRuns: 25 },
    );
  });
});

describe("patch-id-type d40aa6d (runtime hole: open at main, fixed on this branch)", () => {
  it("an update can never re-key or re-type an operation, even from an untyped patch", () => {
    fc.assert(
      fc.property(operations(5).filter((ops) => ops.length > 0), fc.string(), fc.constantFrom("text", "ink", "whiteout"), (ops, newId, newType) => {
        const state = editReducer(initialEditState, { type: "reset", operations: ops });
        const target = ops[0];
        const patch = { id: newId, type: newType } as unknown as Extract<EditAction, { type: "update" }>["patch"];
        const next = editReducer(state, { type: "update", id: target.id, patch });
        expect(next.operations[0].id).toBe(target.id);
        expect(next.operations[0].type).toBe(target.type);
      }),
    );
  });
});

const hostileUrl = fc.oneof(
  fc.webUrl({ withQueryParameters: true, withFragments: true }),
  fc.constantFrom(
    "javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,x", "vbscript:x", "file:///x", "blob:https://a.com/x",
    "https://trusted.com@evil.com", "https://user:pass@a.com", "mailto:a@b.co?bcc=x@y.z", "mailto:a@b.co", "java\u0000script:x",
    "example.com", "  https://a.com  ", "http://[::1]", "mailto:", "tel:123",
  ),
  fc.string({ maxLength: 16 }),
);

describe("sanitize-url f1e7d6b, url-credentials 2fd4c03, mailto-delegation 2fd4c03, mailto-query 246c0a6", () => {
  it("a sanitized URL is http(s) without credentials, or a bare mailto, and sanitizing is idempotent", () => {
    fc.assert(
      fc.property(hostileUrl, (raw) => {
        const safe = sanitizeUrl(raw);
        if (safe === null) return;
        const url = new URL(safe);
        expect(["http:", "https:", "mailto:"]).toContain(url.protocol);
        if (url.protocol === "mailto:") {
          expect(safe).toBe(sanitizeEmailToMailto(raw.trim()));
          expect(safe).not.toContain("?");
        } else {
          expect(url.username).toBe("");
          expect(url.password).toBe("");
        }
        expect(sanitizeUrl(safe)).toBe(safe);
      }),
      { numRuns: 400 },
    );
  });

  it("a control character anywhere rejects the link", () => {
    fc.assert(
      fc.property(fc.webUrl(), fc.nat(40), fc.integer({ min: 0, max: 0x1f }), (url, at, code) => {
        const position = Math.min(at, url.length - 1);
        fc.pre(position > 0);
        expect(sanitizeUrl(url.slice(0, position) + String.fromCharCode(code) + url.slice(position))).toBeNull();
      }),
    );
  });
});

describe("phone targets 412a49b", () => {
  it("a sanitized phone link is tel: plus 3 to 15 digits, and sanitizing is idempotent", () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ maxLength: 20 }), fc.stringMatching(/^\+?[\d .()-]{0,24}$/)), (raw) => {
        const safe = sanitizeTel(raw);
        if (safe === null) return;
        expect(safe).toMatch(/^tel:\+?\d{3,15}$/);
        expect(sanitizeTel(safe)).toBe(safe);
      }),
    );
  });
});

describe("atob-guard f1e7d6b", () => {
  it("data URLs round-trip any bytes, and anything malformed fails with a readable error", () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 64 }), (bytes) => {
        const base64 = btoa(String.fromCharCode(...bytes));
        expect(dataUrlToBytes(`data:application/octet-stream;base64,${base64}`)).toEqual(bytes);
      }),
    );
    fc.assert(
      fc.property(fc.string({ maxLength: 20 }).filter((value) => !/^data:[^,]*,./i.test(value)), (malformed) => {
        expect(() => dataUrlToBytes(malformed)).toThrow(/^Malformed data URL/);
      }),
    );
  });
});

describe("img-src-guard f1e7d6b, e264f5a", () => {
  it("only PNG/JPEG base64 data URLs ever reach an <img>, unchanged", () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.webUrl(), fc.constantFrom("data:image/svg+xml;base64,PHN2Zz4=", "data:image/png;base64,iVBOR", "DATA:IMAGE/JPEG;BASE64,/9j/", " data:image/png;base64,x")), (src) => {
        const safe = safeImageSrc(src);
        if (safe !== undefined) {
          expect(safe).toBe(src);
          expect(safe).toMatch(/^data:image\/(png|jpeg|jpg);base64,/i);
        }
      }),
    );
  });
});

describe("ink-point-clamp d328c6d", () => {
  it("a signature sample is clamped inside the pad, keeps its pressure, and clamping is idempotent", () => {
    fc.assert(
      fc.property(fc.double({ noNaN: true }), fc.double({ noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 1, max: 2000, noNaN: true }), fc.double({ min: 1, max: 2000, noNaN: true }), (x, y, pressure, width, height) => {
        const clamped = clampInkPoint({ x, y, pressure }, width, height);
        expect(clamped.x >= 0 && clamped.x <= width && clamped.y >= 0 && clamped.y <= height).toBe(true);
        expect(clamped.pressure).toBe(pressure);
        expect(clampInkPoint(clamped, width, height)).toEqual(clamped);
      }),
    );
  });
});

describe("file-magic-bytes f1e7d6b", () => {
  const fakeFile = (header: Uint8Array, size: number) => ({ size, slice: () => new Blob([new Uint8Array(header)]) }) as unknown as File;
  const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const JPEG = [0xff, 0xd8, 0xff];
  const header = fc.oneof(fc.uint8Array({ maxLength: 10 }), ...[PDF, PNG, JPEG].map((magic) => fc.uint8Array({ maxLength: 4 }).map((tail) => new Uint8Array([...magic, ...tail]))));
  const startsWith = (bytes: Uint8Array, magic: number[]) => magic.every((byte, index) => bytes[index] === byte);

  it("a file is accepted exactly when it is non-empty, within the size limit and starts with the right magic bytes", async () => {
    await fc.assert(
      fc.asyncProperty(header, fc.oneof(fc.constantFrom(0, 1, MAX_IMAGE_BYTES, MAX_IMAGE_BYTES + 1, MAX_PDF_BYTES, MAX_PDF_BYTES + 1), fc.nat(MAX_PDF_BYTES * 2)), async (bytes, size) => {
        const pdf = await validatePdfFile(fakeFile(bytes, size));
        expect(pdf.ok).toBe(size > 0 && size <= MAX_PDF_BYTES && startsWith(bytes, PDF));
        const image = await validateImageFile(fakeFile(bytes, size));
        expect(image.ok).toBe(size > 0 && size <= MAX_IMAGE_BYTES && (startsWith(bytes, PNG) || startsWith(bytes, JPEG)));
      }),
    );
  });
});

describe("checkout link guard 8716862", () => {
  it("only persistent Polar checkout links over plain https are ever used as the CTA", () => {
    fc.assert(
      fc.property(fc.oneof(fc.webUrl(), fc.string(), fc.constantFrom("https://buy.polar.sh/polar_cl_abc", "https://buy.polar.sh/polar_cl_abc#x", "https://buy.polar.sh:444/polar_cl_abc", "http://buy.polar.sh/polar_cl_abc", "https://api.polar.sh/v1/checkout-links/polar_cl_a/redirect", "https://buy.polar.sh/checkout/polar_c_abc", "https://u:p@buy.polar.sh/polar_cl_abc")), (value) => {
        const parsed = parsePolarCheckoutUrl(value);
        if (parsed === null) return;
        const url = new URL(parsed);
        expect(url.protocol).toBe("https:");
        expect(url.port + url.username + url.password + url.hash).toBe("");
        expect(["buy.polar.sh", "api.polar.sh", "sandbox-api.polar.sh"]).toContain(url.hostname);
        expect(url.pathname).toMatch(/polar_cl_/);
      }),
    );
  });
});

describe("spa-rewrite 04eb4e6, 246c0a6; hsts 755d07e", () => {
  const config = JSON.parse(readFileSync("vercel.json", "utf8")) as {
    rewrites: Array<{ source: string; destination: string }>;
    headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
  };
  const compile = (source: string) => new RegExp(`^${source}$`);
  const segment = fc.stringMatching(/^[a-z0-9-]{1,8}$/);
  const path = fc.oneof(
    fc.array(segment, { maxLength: 3 }).map((parts) => `/${parts.join("/")}`),
    fc.tuple(fc.constantFrom("/assets/", "/pdfjs/", "/pdfjs/cmaps/"), segment).map(([prefix, name]) => `${prefix}${name}.js`),
    fc.constantFrom("/LICENSE.txt", "/THIRD_PARTY_NOTICES.txt", "/pdf-editor", "/pricing/success", "/LICENSE.txt.bak"),
  );

  it("deep links fall back to the app, but static assets and licence files never do", () => {
    const [spa] = config.rewrites;
    expect(spa.destination).toBe("/index.html");
    fc.assert(
      fc.property(path, (requested) => {
        const isStatic = /^\/(assets|pdfjs)\//.test(requested) || requested === "/LICENSE.txt" || requested === "/THIRD_PARTY_NOTICES.txt";
        expect(compile(spa.source).test(requested)).toBe(!isStatic);
      }),
    );
  });

  it("every path gets a two-year HSTS header with preload", () => {
    fc.assert(
      fc.property(path, (requested) => {
        const hsts = config.headers
          .filter((rule) => compile(rule.source).test(requested))
          .flatMap((rule) => rule.headers)
          .find((header) => header.key === "Strict-Transport-Security");
        expect(hsts?.value).toMatch(/max-age=63072000; includeSubDomains; preload/);
      }),
    );
  });
});
