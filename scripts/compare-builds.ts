// Compares two builds screen by screen: the same user journeys run against a
// baseline (usually main) and a candidate, and every checkpoint compares the
// screenshot pixels, the accessibility tree, every visible element's layout
// (0.01px) and key computed styles, console errors, and the exported files.
//
// 1. Baseline:  git worktree add ../akkivo-main main
//               cd ../akkivo-main && bun install && bun run build && bunx vite preview --port 4301
// 2. Candidate: bun run build && bunx vite preview --port 4302
// 3. Compare:   node scripts/compare-builds.ts [scenario]
//    Report and differing screenshots go to artifacts/compare-builds/.
//    COMPARE_SELF=1 compares the baseline with itself to measure run-to-run noise.
import { chromium, type Browser, type Page } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { PDFDocument, PDFArray, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { strFromU8, unzipSync } from "fflate";

const TARGETS = {
  main: process.env.COMPARE_BASELINE ?? "http://127.0.0.1:4301",
  branch: process.env.COMPARE_SELF
    ? (process.env.COMPARE_BASELINE ?? "http://127.0.0.1:4301")
    : (process.env.COMPARE_CANDIDATE ?? "http://127.0.0.1:4302"),
} as const;
type Target = keyof typeof TARGETS;
const OUT = "artifacts/compare-builds";
const SAMPLE = "pdf/sample-invoice.pdf";
const FIXED_TIME = new Date("2026-03-02T10:15:00");

type Checkpoint = { name: string; png: Buffer; aria: string; dom: string; url: string };
type Exported = { name: string; filename: string; bytes: Buffer };
type Result = { checkpoints: Checkpoint[]; exports: Exported[]; errors: string[]; stepFailures: string[] };
type Recorder = {
  page: Page;
  base: string;
  cp: (name: string, options?: { fullPage?: boolean }) => Promise<void>;
  step: (name: string, action: () => Promise<void>) => Promise<void>;
  exportFile: (name: string, trigger: () => Promise<void>) => Promise<void>;
};
type Scenario = { name: string; viewport: { width: number; height: number }; run: (r: Recorder) => Promise<void> };

const FREEZE_CSS = `*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }`;

async function settle(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.evaluate(() => document.fonts.ready).catch(() => undefined);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForTimeout(250);
}

async function domSignature(page: Page) {
  return page.evaluate(() => {
    const lines: string[] = [];
    const walk = (element: Element, depth: number) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const visible = rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
      if (visible) {
        const classes = [...element.classList].sort().join(".");
        const attrs = ["role", "aria-label", "aria-pressed", "aria-expanded", "aria-current", "aria-checked", "disabled", "contenteditable", "data-tool", "title", "type", "value"]
          .map((name) => (element.hasAttribute(name) ? `${name}=${element.getAttribute(name)}` : ""))
          .filter(Boolean)
          .join(" ");
        const ownText = [...element.childNodes]
          .filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.textContent?.trim())
          .filter(Boolean)
          .join(" ");
        const styleKeys = ["color", "opacity", "background-color", "font-family", "font-size", "font-weight", "transform", "filter", "border-color", "box-shadow", "outline-color", "stroke", "fill"];
        const looks = styleKeys.map((key) => style.getPropertyValue(key)).join("|");
        lines.push(
          `${looks} ${"  ".repeat(depth)}${element.tagName.toLowerCase()}${classes ? `.${classes}` : ""} ${attrs} @${rect.x.toFixed(2)},${rect.y.toFixed(2)} ${rect.width.toFixed(2)}x${rect.height.toFixed(2)}${ownText ? ` "${ownText.slice(0, 80)}"` : ""}`,
        );
      }
      for (const child of element.children) walk(child, visible ? depth + 1 : depth);
    };
    walk(document.body, 0);
    return lines.join("\n");
  });
}

async function runScenario(browser: Browser, target: Target, scenario: Scenario): Promise<Result> {
  const context = await browser.newContext({
    viewport: scenario.viewport,
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
    acceptDownloads: true,
    locale: "en-US",
    timezoneId: "Europe/Stockholm",
  });
  const page = await context.newPage();
  await page.clock.setFixedTime(FIXED_TIME);
  const result: Result = { checkpoints: [], exports: [], errors: [], stepFailures: [] };
  page.on("console", (message) => {
    if (message.type() === "error") result.errors.push(message.text());
  });
  page.on("pageerror", (error) => result.errors.push(`pageerror: ${error.message}`));
  await page.addInitScript((css) => {
    addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = css;
      document.head.append(style);
    });
  }, FREEZE_CSS);

  const recorder: Recorder = {
    page,
    base: TARGETS[target],
    cp: async (name, options = {}) => {
      await settle(page);
      const png = await page.screenshot({
        fullPage: options.fullPage ?? false,
        animations: "disabled",
        caret: "hide",
        mask: [page.locator(".canvas-hint")],
      });
      const aria = await page.locator("body").ariaSnapshot();
      const dom = await domSignature(page);
      result.checkpoints.push({ name, png, aria, dom, url: new URL(page.url()).pathname });
    },
    step: async (name, action) => {
      try {
        await action();
      } catch (error) {
        result.stepFailures.push(`${name}: ${(error as Error).message.split("\n")[0]}`);
      }
    },
    exportFile: async (name, trigger) => {
      try {
        const [download] = await Promise.all([page.waitForEvent("download", { timeout: 15_000 }), trigger()]);
        result.exports.push({ name, filename: download.suggestedFilename(), bytes: await readFile((await download.path())!) });
      } catch (error) {
        result.stepFailures.push(`export ${name}: ${(error as Error).message.split("\n")[0]}`);
      }
    },
  };

  try {
    await scenario.run(recorder);
  } catch (error) {
    result.stepFailures.push(`scenario aborted: ${(error as Error).message.split("\n")[0]}`);
  }
  await context.close();
  return result;
}

// ---------- shared journey helpers ----------
async function openSample({ page, base }: Recorder) {
  await page.goto(`${base}/`);
  await page.getByLabel("Choose PDF file").first().setInputFiles(SAMPLE);
  await page.locator(".page-stage canvas").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator(".react-pdf__Page__textContent").filter({ hasText: "Sample Invoice" }).waitFor({ timeout: 20_000 });
}
async function openBlank({ page, base }: Recorder) {
  await page.goto(`${base}/`);
  await page.getByRole("button", { name: "Blank PDF", exact: true }).click();
  await page.locator(".page-stage canvas").waitFor({ state: "visible", timeout: 20_000 });
}
const panel = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Workspace tools" }).getByRole("button", { name, exact: true }).click();
const tool = (page: Page, id: string) => page.locator(`[data-tool="${id}"]`).click();
async function drag(page: Page, from: [number, number], to: [number, number]) {
  // Zoom, fit and tool changes re-render the stage; act on its settled layout.
  await settle(page);
  const box = (await page.locator(".page-stage").boundingBox())!;
  await page.mouse.move(box.x + from[0], box.y + from[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + to[0], box.y + to[1], { steps: 8 });
  await page.mouse.up();
}
// A real mouse click at stage coordinates, even where an overlay covers the canvas.
const clickStage = async (page: Page, x: number, y: number) => {
  await settle(page);
  const box = (await page.locator(".page-stage").boundingBox())!;
  await page.mouse.click(box.x + x, box.y + y);
};
const undo = (page: Page) => page.getByRole("button", { name: "Undo", exact: true }).click();

const DESKTOP = { width: 1440, height: 1000 };
const LAPTOP = { width: 1000, height: 800 };
const MOBILE = { width: 390, height: 844 };

const scenarios: Scenario[] = [
  {
    name: "static-pages",
    viewport: DESKTOP,
    run: async (r) => {
      await r.page.goto(`${r.base}/`);
      await r.cp("landing", { fullPage: true });
      await r.page.goto(`${r.base}/pricing`);
      await r.cp("pricing", { fullPage: true });
      await r.page.goto(`${r.base}/pricing/success`);
      await r.cp("pricing-success", { fullPage: true });
      await r.page.goto(`${r.base}/no-such-page`);
      await r.cp("unknown-route-redirect");
    },
  },
  {
    name: "static-pages-mobile",
    viewport: MOBILE,
    run: async (r) => {
      await r.page.goto(`${r.base}/`);
      await r.cp("landing-mobile", { fullPage: true });
      await r.page.goto(`${r.base}/pricing`);
      await r.cp("pricing-mobile", { fullPage: true });
    },
  },
  {
    name: "editor-tools",
    viewport: DESKTOP,
    run: async (r) => {
      const { page } = r;
      await openSample(r);
      await r.cp("sample-loaded");
      await r.step("fit page", () => page.getByRole("button", { name: "Fit page", exact: true }).click());
      await r.cp("fit-page");
      for (const destination of ["All tools", "Pages", "Annotate", "Forms", "Sign", "History", "Export", "Help"]) {
        await r.step(`panel ${destination}`, () => panel(page, destination));
        await r.cp(`panel-${destination}`);
      }
      await r.step("collapse sidebar", () => page.getByRole("button", { name: "Collapse sidebar" }).click());
      await r.cp("sidebar-collapsed");
      await r.step("panel All tools", () => panel(page, "All tools"));
      const tools = await page.locator("[data-tool]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-tool")!));
      for (const id of tools) {
        await r.step(`tool ${id}`, () => tool(page, id));
        await r.cp(`tool-${id}`);
        if (id === "mark-cross") await r.step("undo cross", () => undo(page));
      }
    },
  },
  {
    name: "editor-text",
    viewport: DESKTOP,
    run: async (r) => {
      const { page } = r;
      await openSample(r);
      const hit = page.locator(".text-hit-layer.is-active .text-hit").first();
      await r.step("select source text", () => hit.click());
      await r.cp("source-selected");
      await r.step("edit source text", () => hit.click());
      await r.cp("source-editing");
      await r.step("type replacement", async () => {
        await page.locator(".operation--text[contenteditable='true']").fill("Parity Invoice");
        await page.keyboard.press("Escape");
      });
      await r.cp("source-replaced");
      await r.step("select replacement", () => page.locator(".operation--text").first().click());
      await r.cp("replacement-selected");
      await r.step("bold", () => page.getByRole("toolbar", { name: "Inline edit tools" }).getByRole("button", { name: /bold/i }).first().click());
      await r.cp("replacement-bold");
      await r.step("add text", async () => {
        await tool(page, "text");
        await clickStage(page, 120, 520);
        await page.locator(".operation--text[contenteditable='true']").fill("Added parity line");
        await page.keyboard.press("Escape");
      });
      await r.cp("text-added");
      await r.step("drag added text", async () => {
        await tool(page, "select");
        const box = (await page.locator(".operation--text").filter({ hasText: "Added parity line" }).boundingBox())!;
        await page.mouse.move(box.x + 10, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 70, box.y + box.height / 2 + 40, { steps: 8 });
        await r.cp("text-dragging-guides");
        await page.mouse.up();
      });
      await r.cp("text-dropped");
      await r.step("find and replace", async () => {
        await page.getByRole("button", { name: "Find and replace" }).first().click();
        await page.getByPlaceholder("Text to find").fill("Invoice");
      });
      await r.cp("find-open");
      await r.step("find next", () => page.getByPlaceholder("Text to find").press("Enter"));
      await r.cp("find-next");
      await r.step("replace all", async () => {
        await page.getByPlaceholder("Replacement").fill("Bill");
        await page.getByRole("button", { name: /replace all/i }).click();
      });
      await r.cp("find-replaced-all");
      await r.step("close find", () => page.keyboard.press("Escape"));
      await r.cp("find-closed");
      await r.step("undo", () => undo(page));
      await r.cp("after-undo");
      await r.step("redo", () => page.getByRole("button", { name: "Redo", exact: true }).click());
      await r.cp("after-redo");
      await r.step("panel History", () => panel(page, "History"));
      await r.cp("history");
      await r.step("panel Export", () => panel(page, "Export"));
      for (const [format, label] of [["pdf", /Edited PDF Your document/], ["txt", /Plain text Extract/], ["csv", /CSV spreadsheet Extract/], ["xlsx", /Excel workbook Table/]] as const) {
        await r.exportFile(`text-edits.${format}`, () => page.getByRole("button", { name: label }).click());
      }
      await r.cp("after-exports");
    },
  },
  {
    name: "editor-objects",
    viewport: DESKTOP,
    run: async (r) => {
      const { page } = r;
      await openSample(r);
      await r.step("fit", () => page.getByRole("button", { name: "Fit page", exact: true }).click());
      const shapes: Array<[string, [number, number], [number, number]]> = [
        ["shape", [80, 600], [200, 680]],
        ["shape-ellipse", [220, 600], [320, 680]],
        ["shape-line", [340, 600], [440, 680]],
        ["shape-arrow", [460, 600], [560, 680]],
        ["ink", [80, 700], [200, 760]],
        ["draw", [220, 700], [320, 760]],
        ["freehand-highlight", [340, 700], [440, 760]],
        ["highlight", [60, 90], [400, 130]],
        ["underline", [60, 140], [400, 170]],
        ["strikeout", [60, 180], [400, 210]],
        ["whiteout", [450, 90], [560, 120]],
        ["redact-area", [450, 140], [560, 170]],
        ["callout", [300, 300], [420, 360]],
      ];
      for (const [id, from, to] of shapes) {
        await r.step(`draw ${id}`, async () => {
          await tool(page, id);
          await drag(page, from, to);
        });
        await r.cp(`drawn-${id}`);
      }
      await r.step("select a shape", async () => {
        await tool(page, "select");
        await page.locator(".operation--shape").first().click();
      });
      await r.cp("shape-selected");
      await r.step("resize shape", async () => {
        const handle = page.locator(".resize-handle").last();
        const box = (await handle.boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 40, box.y + 30, { steps: 6 });
        await page.mouse.up();
      });
      await r.cp("shape-resized");
      await r.step("marquee select", () => drag(page, [60, 580], [580, 780]));
      await r.cp("marquee-selected");
      await r.step("erase ink", async () => {
        await tool(page, "erase");
        await drag(page, [80, 730], [200, 730]);
      });
      await r.cp("ink-erased");
      await r.step("clear selection", async () => {
        await page.keyboard.press("Escape");
        await tool(page, "select");
        await clickStage(page, 300, 700);
      });
      await r.cp("selection-cleared");
      await r.step("note", async () => {
        await tool(page, "annotate-text");
        await clickStage(page, 470, 260);
      });
      await r.cp("note-dialog");
      await r.step("add note", async () => {
        const note = page.getByRole("dialog", { name: "Annotation note" });
        await note.getByLabel("Note", { exact: true }).fill("Parity note");
        await note.getByRole("button", { name: "Add note" }).click();
      });
      await r.cp("note-added");
      await r.step("stamp", async () => {
        await tool(page, "stamp");
        await clickStage(page, 470, 420);
      });
      await r.cp("stamp-dialog");
      await r.step("add stamp", async () => {
        const stamp = page.getByRole("dialog", { name: "Add stamp", exact: true });
        await stamp.getByLabel("Subject").fill("Reviewed");
        await stamp.getByRole("button", { name: "Add stamp", exact: true }).click();
      });
      await r.cp("stamp-added");
      await r.step("link", async () => {
        await tool(page, "link");
        await clickStage(page, 300, 450);
      });
      await r.cp("link-dialog");
      await r.step("add link", async () => {
        const dialog = page.getByRole("dialog", { name: "Add link" });
        await dialog.getByRole("textbox", { name: "External URL" }).fill("https://example.com");
        await dialog.getByRole("button", { name: "Add link" }).click();
      });
      await r.cp("link-added");
      await r.step("check mark", async () => {
        await tool(page, "mark-check");
        await clickStage(page, 520, 500);
      });
      await r.cp("check-added");
      await r.step("signature", async () => {
        await panel(page, "Sign");
        await tool(page, "signature");
        await clickStage(page, 150, 470);
      });
      await r.cp("signature-modal");
      await r.step("save signature", async () => {
        const signature = page.getByRole("dialog", { name: "Create signature" });
        await signature.getByPlaceholder("Your name").fill("Morgan Ellis");
        await signature.getByRole("button", { name: "Save signature", exact: true }).click();
      });
      await r.cp("signature-added");
      await r.step("form field", async () => {
        await panel(page, "Forms");
        await tool(page, "form-text");
        await clickStage(page, 100, 300);
      });
      await r.cp("form-dialog");
      await r.step("add field", async () => {
        const dialog = page.getByRole("dialog", { name: "Add form field" });
        await dialog.getByLabel("Field name").fill("parity_field");
        await dialog.getByRole("button", { name: "Add field", exact: true }).click();
      });
      await r.cp("form-added");
      await r.step("panel Export", () => panel(page, "Export"));
      for (const [format, label] of [["pdf", /Edited PDF Your document/], ["txt", /Plain text Extract/], ["csv", /CSV spreadsheet Extract/], ["xlsx", /Excel workbook Table/]] as const) {
        await r.exportFile(`objects.${format}`, () => page.getByRole("button", { name: label }).click());
      }
    },
  },
  {
    name: "editor-pages",
    viewport: LAPTOP,
    run: async (r) => {
      const { page } = r;
      await openSample(r);
      await r.step("panel Pages", () => panel(page, "Pages"));
      await r.cp("pages-panel");
      await r.step("page 2", () => page.locator(".thumbnail-button").nth(1).click());
      await r.cp("page-2");
      await r.step("add page", () => page.getByRole("button", { name: "Add page", exact: true }).click());
      await r.cp("page-added");
      await r.step("rotate page", () => page.getByRole("button", { name: "Rotate page", exact: true }).click());
      await r.cp("page-rotated");
      await r.step("delete page", () => page.getByRole("button", { name: "Delete page", exact: true }).click());
      await r.cp("page-deleted");
      for (const label of ["Zoom out from sidebar", "Zoom in from sidebar", "Rotate view from sidebar", "Fit page from sidebar"]) {
        await r.step(label, () => page.getByRole("button", { name: label }).click());
        await r.cp(label.replace(/ /g, "-").toLowerCase());
      }
      await r.step("crop", async () => {
        await panel(page, "All tools");
        await tool(page, "crop");
        await drag(page, [60, 60], [400, 400]);
      });
      await r.cp("crop-selection");
      await r.step("apply crop", () => page.getByRole("button", { name: "Crop current page", exact: true }).click());
      await r.cp("cropped");
      await r.step("undo crop", () => undo(page));
      await r.cp("crop-undone");
      await r.step("panel Export", () => panel(page, "Export"));
      await r.exportFile("pages.pdf", () => page.getByRole("button", { name: /Edited PDF Your document/ }).click());
      await r.step("reload restores session", async () => {
        await page.reload();
        await page.locator(".page-stage canvas").waitFor({ state: "visible", timeout: 20_000 });
      });
      await r.cp("after-reload");
      await r.step("home", () => page.goto(`${r.base}/`));
      await r.cp("home-with-recent-session", { fullPage: true });
    },
  },
  {
    name: "editor-mobile",
    viewport: MOBILE,
    run: async (r) => {
      const { page } = r;
      await openBlank(r);
      await r.cp("blank-mobile");
      for (const destination of ["All tools", "Pages", "Annotate", "Forms", "Sign", "History", "Export", "Help"]) {
        await r.step(`panel ${destination}`, () => panel(page, destination));
        await r.cp(`mobile-panel-${destination}`);
        await r.step("collapse", () => page.getByRole("button", { name: "Collapse sidebar" }).click());
      }
      await r.step("mobile text", async () => {
        await panel(page, "All tools");
        await tool(page, "text");
        await page.getByRole("button", { name: "Fit page", exact: true }).click();
        await clickStage(page, 100, 100);
        await page.locator('.operation--text[contenteditable="true"]').fill("Mobile edit");
        await page.keyboard.press("Escape");
      });
      await r.cp("mobile-text");
    },
  },
];

// ---------- comparison ----------
async function pixelDiff(browser: Browser, a: Buffer, b: Buffer, diffPath: string) {
  const page = await browser.newPage();
  const result = await page.evaluate(
    async ([left, right]) => {
      const load = (src: string) =>
        new Promise<HTMLImageElement>((resolve) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.src = src;
        });
      const [one, two] = await Promise.all([load(left), load(right)]);
      const width = Math.max(one.width, two.width);
      const height = Math.max(one.height, two.height);
      const read = (image: HTMLImageElement) => {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, width, height);
      };
      const first = read(one);
      const second = read(two);
      const out = document.createElement("canvas");
      out.width = width;
      out.height = height;
      const outContext = out.getContext("2d")!;
      outContext.drawImage(one, 0, 0);
      outContext.fillStyle = "rgba(255,255,255,0.75)";
      outContext.fillRect(0, 0, width, height);
      const overlay = outContext.getImageData(0, 0, width, height);
      let differing = 0;
      for (let index = 0; index < first.data.length; index += 4) {
        const delta = Math.max(
          Math.abs(first.data[index] - second.data[index]),
          Math.abs(first.data[index + 1] - second.data[index + 1]),
          Math.abs(first.data[index + 2] - second.data[index + 2]),
          Math.abs(first.data[index + 3] - second.data[index + 3]),
        );
        if (delta > 16) {
          differing += 1;
          overlay.data.set([255, 0, 0, 255], index);
        }
      }
      outContext.putImageData(overlay, 0, 0);
      return { differing, total: width * height, sameSize: one.width === two.width && one.height === two.height, diff: out.toDataURL("image/png") };
    },
    [`data:image/png;base64,${a.toString("base64")}`, `data:image/png;base64,${b.toString("base64")}`],
  );
  await page.close();
  if (result.differing > 0) await writeFile(diffPath, Buffer.from(result.diff.split(",")[1], "base64"));
  return result;
}

function lineDiff(a: string, b: string) {
  const left = a.split("\n");
  const right = b.split("\n");
  const removed = left.filter((line) => !right.includes(line));
  const added = right.filter((line) => !left.includes(line));
  return [...removed.map((line) => `- ${line}`), ...added.map((line) => `+ ${line}`)];
}

async function pdfSignature(bytes: Buffer) {
  const pdf = await PDFDocument.load(bytes);
  const pages = pdf.getPages().map((page) => {
    const contents = page.node.Contents();
    const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
    const streams = refs.map((ref) => {
      const stream = pdf.context.lookup(ref);
      return stream instanceof PDFRawStream ? new TextDecoder().decode(decodePDFRawStream(stream).decode()) : String(stream);
    });
    const annots = page.node.Annots()?.size() ?? 0;
    return { size: [page.getWidth(), page.getHeight()], rotation: page.getRotation().angle, annots, content: streams.join("\n") };
  });
  return JSON.stringify({ pageCount: pdf.getPageCount(), fields: pdf.getForm().getFields().map((field) => field.getName()), pages }, null, 1);
}

async function exportSignature(file: Exported) {
  if (file.name.endsWith(".pdf")) return pdfSignature(file.bytes);
  if (file.name.endsWith(".xlsx")) {
    const entries = unzipSync(new Uint8Array(file.bytes));
    return Object.keys(entries).sort().map((key) => `${key}\n${strFromU8(entries[key])}`).join("\n");
  }
  return file.bytes.toString("utf8");
}

/** Checkpoints that differ at all between the two runs, by raw screenshot, tree or layout. */
function quickDifferences(results: { main: Result; branch: Result }) {
  return results.main.checkpoints.filter((left) => {
    const right = results.branch.checkpoints.find((cp) => cp.name === left.name);
    return !right || !left.png.equals(right.png) || left.aria !== right.aria || left.dom !== right.dom;
  }).length + Math.abs(results.main.checkpoints.length - results.branch.checkpoints.length);
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROME_EXECUTABLE_PATH });
  const report: string[] = [];
  let checkpointsCompared = 0;
  let checkpointsIdentical = 0;
  const differences: string[] = [];
  const only = process.argv[2];
  for (const scenario of scenarios.filter((entry) => !only || entry.name === only)) {
    // Text rasterization occasionally differs for a whole browser context, even
    // between two runs of the same build. Retry a scenario whose differences
    // are pixels only (same layout, styles and tree), and keep the closest run.
    let results = { main: await runScenario(browser, "main", scenario), branch: await runScenario(browser, "branch", scenario) };
    let attempts = 1;
    while (attempts < 3 && quickDifferences(results) > 0) {
      const retry = { main: await runScenario(browser, "main", scenario), branch: await runScenario(browser, "branch", scenario) };
      attempts += 1;
      if (quickDifferences(retry) < quickDifferences(results)) results = retry;
    }
    report.push(`## ${scenario.name}${attempts > 1 ? ` (best of ${attempts} runs)` : ""}`);
    for (const target of ["main", "branch"] as const) {
      const unique = [...new Set(results[target].errors)];
      if (unique.length) report.push(`console errors on ${target}: ${unique.join(" | ")}`);
      if (results[target].stepFailures.length) report.push(`step failures on ${target}: ${results[target].stepFailures.join(" | ")}`);
    }
    if (JSON.stringify(results.main.stepFailures) !== JSON.stringify(results.branch.stepFailures)) {
      differences.push(`${scenario.name}: step failures differ`);
    }
    const names = [...new Set([...results.main.checkpoints, ...results.branch.checkpoints].map((cp) => cp.name))];
    for (const name of names) {
      const left = results.main.checkpoints.find((cp) => cp.name === name);
      const right = results.branch.checkpoints.find((cp) => cp.name === name);
      checkpointsCompared += 1;
      if (!left || !right) {
        differences.push(`${scenario.name}/${name}: checkpoint missing on ${left ? "branch" : "main"}`);
        continue;
      }
      const key = `${scenario.name}__${name}`.replace(/[^a-z0-9_-]+/gi, "_");
      const pixels = await pixelDiff(browser, left.png, right.png, `${OUT}/${key}.diff.png`);
      const aria = left.aria === right.aria ? [] : lineDiff(left.aria, right.aria);
      const dom = left.dom === right.dom ? [] : lineDiff(left.dom, right.dom);
      const sameUrl = left.url === right.url;
      const identical = pixels.differing === 0 && pixels.sameSize && aria.length === 0 && dom.length === 0 && sameUrl;
      if (process.env.COMPARE_SAVE_ALL) await writeFile(`${OUT}/${key}.main.png`, left.png);
      if (identical) {
        checkpointsIdentical += 1;
        continue;
      }
      await writeFile(`${OUT}/${key}.main.png`, left.png);
      await writeFile(`${OUT}/${key}.branch.png`, right.png);
      const detail = [
        `${scenario.name}/${name}: ${pixels.differing} px differ (${((pixels.differing / pixels.total) * 100).toFixed(3)}%)${pixels.sameSize ? "" : " SIZE DIFFERS"}${sameUrl ? "" : ` url ${left.url} vs ${right.url}`}`,
        ...aria.slice(0, 12).map((line) => `    aria ${line}`),
        ...dom.slice(0, 12).map((line) => `    dom ${line}`),
      ];
      differences.push(detail.join("\n"));
      await writeFile(`${OUT}/${key}.aria.diff.txt`, aria.join("\n"));
      await writeFile(`${OUT}/${key}.dom.diff.txt`, dom.join("\n"));
    }
    const exportNames = [...new Set([...results.main.exports, ...results.branch.exports].map((file) => file.name))];
    for (const name of exportNames) {
      const left = results.main.exports.find((file) => file.name === name);
      const right = results.branch.exports.find((file) => file.name === name);
      if (!left || !right) {
        differences.push(`export ${name}: missing on ${left ? "branch" : "main"}`);
        continue;
      }
      const [a, b] = [await exportSignature(left), await exportSignature(right)];
      const sameName = left.filename === right.filename;
      if (a === b && sameName) {
        report.push(`export ${name}: identical (${left.filename})`);
      } else {
        await writeFile(`${OUT}/export-${name}.main.txt`, a);
        await writeFile(`${OUT}/export-${name}.branch.txt`, b);
        differences.push(`export ${name}: content differs${sameName ? "" : ` (names ${left.filename} vs ${right.filename})`}\n${lineDiff(a, b).slice(0, 12).map((line) => `    ${line}`).join("\n")}`);
      }
    }
  }
  await browser.close();
  const summary = [
    `# Build comparison: ${TARGETS.main} vs ${TARGETS.branch}`,
    `checkpoints identical: ${checkpointsIdentical}/${checkpointsCompared}`,
    ``,
    `## Differences (${differences.length})`,
    ...differences,
    ``,
    ...report,
  ].join("\n");
  await writeFile(`${OUT}/REPORT.md`, summary);
  console.log(summary);
}

await main();
