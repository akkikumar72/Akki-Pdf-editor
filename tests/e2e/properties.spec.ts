// Fixed bugs that only real layout can show, as properties run in Chromium.
import { test, expect, type Page } from "@playwright/test";
import fc from "fast-check";
import { PDFDocument } from "pdf-lib";

async function blankPdfBytes() {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  return [...new Uint8Array(await pdf.save())];
}

/** Writes a saved session straight into IndexedDB, as autosave would. */
async function seedSession(page: Page, bytes: number[], operations: unknown[], scale: number) {
  await page.evaluate(
    async ({ bytes, operations, scale }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("akki-pdf-editor", 2);
        request.onupgradeneeded = () => {
          for (const store of ["sessions", "signatures"]) {
            if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store, { keyPath: "id" });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("sessions", "readwrite");
        tx.objectStore("sessions").clear();
        tx.objectStore("sessions").put({
          id: "seeded", name: "seeded.pdf", updatedAt: Date.now(), bytes: new Uint8Array(bytes), pageIndex: 0, scale, rotation: 0,
          editState: { operations, past: [], future: [] }, operations, fingerprint: "seeded",
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { bytes, operations, scale },
  );
}

test("glyph-clip-css 3f72b01: no box between a text overlay and the page clips its text, at any size or zoom", async ({ page }) => {
  test.setTimeout(120_000);
  const bytes = await blankPdfBytes();
  await page.goto("/");
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 6, max: 72 }),
      fc.constantFrom(0.6, 1, 1.18, 1.6, 2.2),
      fc.constantFrom("Hgjpqy,", "ÅÉÎ gq", "Total: $5,200.00", "Ag"),
      async (fontSize, scale, text) => {
        await seedSession(page, bytes, [{
          id: "t", type: "text", pageIndex: 0, createdAt: 1, text, fontFamily: "Helvetica", fontSize, color: "#111111", align: "left",
          rect: { x: 60, y: 400, width: 300, height: Math.max(fontSize * 1.15, 16) },
        }], scale);
        await page.goto("/pdf-editor");
        const overlay = page.locator(".operation--text").first();
        await overlay.waitFor({ state: "visible" });
        const clipped = await overlay.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const box = range.getBoundingClientRect();
          const stage = element.closest(".page-stage");
          const offenders: string[] = [];
          for (let node: Element | null = element; node && node !== stage?.parentElement; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (style.overflowX === "visible" && style.overflowY === "visible") continue;
            const bounds = node.getBoundingClientRect();
            if (box.top < bounds.top - 0.5 || box.bottom > bounds.bottom + 0.5 || box.left < bounds.left - 0.5 || box.right > bounds.right + 0.5) {
              offenders.push(`${node.className} ${style.overflowX}/${style.overflowY}`);
            }
          }
          return offenders;
        });
        expect(clipped).toEqual([]);
      },
    ),
    { numRuns: 12 },
  );
});

test("tools-row-z-index e3372dd: nothing covers any tool button, at any screen width", async ({ page }) => {
  test.setTimeout(120_000);
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 320, max: 1600 }), fc.integer({ min: 0, max: 1000 }), async (width, seed) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      await page.getByRole("button", { name: "Blank PDF", exact: true }).click();
      await page.locator(".page-stage canvas").waitFor({ state: "visible" });
      await page.getByRole("navigation", { name: "Workspace tools" }).getByRole("button", { name: "All tools", exact: true }).click();
      const tools = page.locator("[data-tool]");
      const count = await tools.count();
      expect(count).toBeGreaterThan(0);
      // Every tool, starting from a random one so different runs cover different orders.
      for (let offset = 0; offset < count; offset += 1) {
        const button = tools.nth((seed + offset) % count);
        await button.scrollIntoViewIfNeeded();
        const covered = await button.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return hit && !element.contains(hit) ? `${hit.tagName}.${hit.className}` : null;
        });
        expect(covered, `tool ${await button.getAttribute("data-tool")} at ${width}px`).toBeNull();
      }
    }),
    { numRuns: 6 },
  );
});
