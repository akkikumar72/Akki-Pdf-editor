import { test, expect } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { writeFile } from "node:fs/promises";

// Page edits no longer re-read the document, so they finish within a frame or
// two. Back-to-back edits once raced react-pdf: a <Page> mounted or changed page
// in the same commit as new bytes, asked the destroyed PDF for its page, and
// the error boundary replaced the editor.
test("back-to-back page edits on a long document never crash the editor", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 60; index += 1) {
    const sheet = pdf.addPage([612, 792]);
    for (let line = 0; line < 20; line += 1) sheet.drawText(`Page ${index + 1} line ${line + 1}`, { x: 60, y: 720 - line * 20, size: 11, font });
  }
  const file = testInfo.outputPath("long.pdf");
  await writeFile(file, await pdf.save());

  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  await page.goto("/");
  await page.getByLabel("Choose PDF file").first().setInputFiles(file);
  await expect(page.locator(".status-bar__message")).toContainText("opened");
  await page.getByRole("navigation", { name: "Workspace tools" }).getByRole("button", { name: "Pages", exact: true }).click();
  const status = page.locator(".status-bar__message");
  for (let round = 0; round < 4; round += 1) {
    for (const [button, done] of [
      ["Rotate page", "Page rotated"],
      ["Add page", "Blank page inserted"],
      ["Delete page", "Page deleted"],
      ["Undo", "undone"],
    ] as const) {
      await page.getByRole("button", { name: button, exact: true }).first().click();
      await expect(status).toContainText(done);
    }
  }
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator(".page-stage canvas")).toBeVisible();
  expect(errors).toEqual([]);
});
