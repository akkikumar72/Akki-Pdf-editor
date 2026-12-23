export const MIN_SCALE = 0.2;
export const MAX_SCALE = 2.4;
export const SCALE_STEP = 0.1;

export function clampScale(scale: number): number {
  return Math.round(Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale)) * 100) / 100;
}

export function stepScale(scale: number, delta: number): number {
  return clampScale(scale + delta);
}

export function clampPageIndex(pageIndex: number, pageCount: number): number {
  if (pageCount <= 0) return 0;
  return Math.min(pageCount - 1, Math.max(0, pageIndex));
}

export function parsePageNumberInput(raw: string, pageCount: number): number | null {
  const trimmed = raw.trim();
  if (pageCount <= 0 || !/^\d+$/.test(trimmed)) return null;
  const pageNumber = Number(trimmed);
  if (pageNumber < 1 || pageNumber > pageCount) return null;
  return pageNumber - 1;
}
