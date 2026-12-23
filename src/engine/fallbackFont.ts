import fontkit from "@pdf-lib/fontkit";
import notoSansUrl from "../assets/fonts/NotoSans-Regular.ttf?url";

type FontkitFont = {
  hasGlyphForCodePoint: (codePoint: number) => boolean;
};

export type FallbackFontLoader = (url: string) => Promise<Uint8Array>;

let customLoader: FallbackFontLoader | null = null;
let cachedBytesPromise: Promise<Uint8Array> | null = null;
let cachedFontkitFont: FontkitFont | null = null;

async function fetchFallbackFontBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to load Unicode fallback font (${response.status})`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Overrides how fallback font bytes are loaded. Production browser builds fetch
 * the emitted Vite asset lazily on first non-WinAnsi export; Node test runners
 * register a filesystem loader in `tests/setup.ts` because Vite's `?url`
 * resolves to a root-relative path without an HTTP server.
 */
export function setFallbackFontLoader(loader: FallbackFontLoader | null) {
  customLoader = loader;
  cachedBytesPromise = null;
  cachedFontkitFont = null;
}

export function loadFallbackFontBytes(): Promise<Uint8Array> {
  cachedBytesPromise ??= (customLoader ?? fetchFallbackFontBytes)(notoSansUrl).catch((error) => {
    cachedBytesPromise = null;
    throw error;
  });
  return cachedBytesPromise;
}

/**
 * Returns true when the bundled Noto Sans fallback font has a real glyph
 * (not `.notdef`) for every printable code point in `text`. Line breaks are
 * ignored because writers split or normalize them before calling `drawText`.
 */
export async function fallbackFontCovers(text: string): Promise<boolean> {
  const bytes = await loadFallbackFontBytes();
  cachedFontkitFont ??= fontkit.create(bytes) as unknown as FontkitFont;
  for (const char of text) {
    if (char === "\n" || char === "\r" || char === "\f") continue;
    const codePoint = char.codePointAt(0);
    /* v8 ignore next -- iterating non-empty UTF-16 code points always yields a code point */
    if (codePoint === undefined) continue;
    if (!cachedFontkitFont.hasGlyphForCodePoint(codePoint)) return false;
  }
  return true;
}

export { fontkit };
