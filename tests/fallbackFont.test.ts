import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fallbackFontCovers, loadFallbackFontBytes, setFallbackFontLoader } from "../src/engine/fallbackFont";

const fallbackFontPath = resolve(process.cwd(), "src/assets/fonts/NotoSans-Regular.ttf");

function restoreNodeLoader() {
  setFallbackFontLoader(async () => new Uint8Array(await readFile(fallbackFontPath)));
}

describe("fallbackFont", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    restoreNodeLoader();
  });

  it("loads fallback bytes through fetch when no custom loader is installed", async () => {
    const sampleBytes = new Uint8Array([0, 1, 0, 0]);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => sampleBytes.buffer,
    } as Response);
    setFallbackFontLoader(null);

    const first = await loadFallbackFontBytes();
    const second = await loadFallbackFontBytes();
    expect(first).toEqual(sampleBytes);
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws and clears cache when the font asset fetch fails so later exports can retry", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: false, status: 503 } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      } as Response);
    setFallbackFontLoader(null);

    await expect(loadFallbackFontBytes()).rejects.toThrow("Failed to load Unicode fallback font (503)");
    const retried = await loadFallbackFontBytes();
    expect(retried).toEqual(new Uint8Array([1, 2, 3]));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports true for Latin-extended, Cyrillic, and Greek (including newlines) and false for CJK/emoji", async () => {
    expect(await fallbackFontCovers("Łódź čž €\nПривет мир\r\nΑθήνα Ωμέγα\fOK")).toBe(true);
    expect(await fallbackFontCovers("日本語")).toBe(false);
    expect(await fallbackFontCovers("Hello 🚀")).toBe(false);
  });
});
