import "@testing-library/jest-dom/vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setFallbackFontLoader } from "../src/engine/fallbackFont";

const fallbackFontPath = resolve(process.cwd(), "src/assets/fonts/NotoSans-Regular.ttf");
setFallbackFontLoader(async () => new Uint8Array(await readFile(fallbackFontPath)));
