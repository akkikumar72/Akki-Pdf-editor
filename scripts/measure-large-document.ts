// Times opening a large PDF and editing its pages in real Chromium, against one
// or more running builds. Start them with `bunx vite preview --port <port>`, then:
//   node scripts/measure-large-document.ts [pages=200] [url=http://127.0.0.1:4302 ...]
import { chromium, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { PDFDocument, StandardFonts } from "pdf-lib";

const pages = Number(process.argv[2] ?? 200);
const targets = process.argv.slice(3).length ? process.argv.slice(3) : ["http://127.0.0.1:4302"];
const file = `artifacts/measure/large-${pages}.pdf`;

async function buildDocument() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (let index = 0; index < pages; index += 1) {
    const page = pdf.addPage([612, 792]);
    page.drawText(`Section ${index + 1}`, { x: 60, y: 740, size: 18, font: bold });
    for (let line = 0; line < 40; line += 1) {
      page.drawText(`Line ${line + 1} of page ${index + 1}: invoice total amount due ${line * 7}`, { x: 60, y: 710 - line * 16, size: 10, font });
    }
  }
  await mkdir("artifacts/measure", { recursive: true });
  await writeFile(file, await pdf.save());
}

/**
 * Milliseconds from the action until the editor is idle again with status
 * `done`: the busy spinner must have appeared and gone, checked in the page.
 */
async function timed(page: Page, action: () => Promise<unknown>, done: RegExp) {
  await page.evaluate(() => {
    const state = window as unknown as { __busySeen?: boolean };
    state.__busySeen = false;
    const observer = new MutationObserver(() => {
      if (document.querySelector(".status-bar__message .spin")) {
        state.__busySeen = true;
        observer.disconnect();
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  const before = await page.locator(".status-bar__message").textContent();
  const start = await page.evaluate(() => performance.now());
  await action();
  // A fast edit can finish before the spinner is ever painted, so a changed
  // status also counts as done.
  const end = await page.evaluate(
    ([source, previous]) =>
      new Promise<number>((resolve) => {
        const pattern = new RegExp(source);
        const state = window as unknown as { __busySeen?: boolean };
        const check = () => {
          const message = document.querySelector(".status-bar__message");
          const text = message?.textContent ?? "";
          if (message && !message.querySelector(".spin") && pattern.test(text) && (state.__busySeen || text !== previous)) {
            resolve(performance.now());
          } else requestAnimationFrame(check);
        };
        check();
      }),
    [done.source, before ?? ""] as const,
  );
  return Math.round(end - start);
}

/** Main-thread blocking time (long tasks over 50 ms) during `action` and the 4 s after it. */
async function blocking(page: Page, action: () => Promise<unknown>) {
  await page.evaluate(() => {
    const state = window as unknown as { __blocked: number };
    state.__blocked = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) state.__blocked += Math.max(0, entry.duration - 50);
    }).observe({ type: "longtask" });
  });
  await action();
  await page.waitForTimeout(4_000);
  return Math.round(await page.evaluate(() => (window as unknown as { __blocked: number }).__blocked));
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

await buildDocument();
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROME_EXECUTABLE_PATH });
const rows: string[] = [`${pages}-page document, ${pages * 41} text runs`, ""];
for (const base of targets) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on("crash", () => console.error(`${base}: the page crashed`));
  page.on("pageerror", (error) => console.error(`${base}: ${error.message}`));
  await page.goto(`${base}/`);
  // Let the landing page settle (and prefetch the editor) as a reader would.
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1_500);
  const button = (name: string) => page.getByRole("button", { name, exact: true }).first().click();
  let open = 0;
  const openBlocking = await blocking(page, async () => {
    // Checked every frame in the page: Playwright's own waits poll up to a
    // second apart, which rounded every open time up to its next poll.
    const opened = page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const check = () =>
            /opened/.test(document.querySelector(".status-bar__message")?.textContent ?? "")
              ? resolve(performance.now())
              : requestAnimationFrame(check);
          check();
        }),
    );
    const openStart = await page.evaluate(() => performance.now());
    await page.getByLabel("Choose PDF file").first().setInputFiles(file);
    open = Math.round((await opened) - openStart);
  });
  await page.locator(".page-stage canvas").waitFor({ state: "visible" });
  const railBlocking = await blocking(page, () =>
    page.getByRole("navigation", { name: "Workspace tools" }).getByRole("button", { name: "Pages", exact: true }).click(),
  );
  const runs: Record<string, number[]> = { rotate: [], insert: [], delete: [], undo: [] };
  for (let repeat = 0; repeat < 3; repeat += 1) {
    runs.rotate.push(await timed(page, () => button("Rotate page"), /Page rotated$/));
    runs.insert.push(await timed(page, () => button("Add page"), /Blank page inserted$/));
    runs.delete.push(await timed(page, () => button("Delete page"), /Page deleted$/));
    runs.undo.push(await timed(page, () => button("Undo"), /undone$/));
  }
  const rotateBlocking = await blocking(page, () => button("Rotate page"));
  const ops = Object.entries(runs).map(([name, values]) => `${name} ${median(values)} ms`).join(" · ");
  rows.push(`${base}  open ${open} ms · ${ops} (medians of 3)`);
  rows.push(`${" ".repeat(base.length)}  main thread blocked: open ${openBlocking} ms · page rail ${railBlocking} ms · rotate with rail ${rotateBlocking} ms`);
  await page.close();
}
await browser.close();
console.log(rows.join("\n"));
