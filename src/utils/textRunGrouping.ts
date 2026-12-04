import type { TextItem, ViewportRect } from "../types/editor";
import { pdfRectToViewport } from "./coordinates";

function isGenericCssFontFamily(name?: string) {
  /* v8 ignore next -- callers guard on `item.cssFontFamily` before calling, so `name` is never undefined and the `?? ""` fallback is unreachable */
  return /^(serif|sans-serif|monospace|cursive|fantasy|system-ui)$/i.test((name ?? "").replace(/^["']|["']$/g, "").trim());
}

function isInternalPdfFontName(name?: string) {
  /* v8 ignore next -- callers guard on `item.fontName` before calling, so `name` is never undefined and the `?? ""` fallback is unreachable */
  return /^g_d\d+_f\d+$/i.test((name ?? "").trim());
}

function sameTextLine(a: TextItem, b: TextItem) {
  const aMidY = a.rect.y + a.rect.height / 2;
  const bMidY = b.rect.y + b.rect.height / 2;
  const fontSize = Math.max(1, Math.min(a.fontSize ?? a.rect.height, b.fontSize ?? b.rect.height));
  return Math.abs(aMidY - bMidY) <= Math.max(2, fontSize * 0.42);
}

function textFontSize(item: TextItem) {
  return item.fontSize ?? item.rect.height;
}

function sameTextScale(a: TextItem, b: TextItem) {
  const aSize = textFontSize(a);
  const bSize = textFontSize(b);
  return Math.abs(aSize - bSize) <= Math.max(1.5, Math.min(aSize, bSize) * 0.18);
}

type PaintRun = {
  items: TextItem[];
  left: number;
  right: number;
  /** Creation order: ties go to the earliest run, as in a front-to-back scan. */
  order: number;
  bucket: number;
};

function horizontalGap(run: PaintRun, item: TextItem) {
  const itemRight = item.rect.x + item.rect.width;
  if (item.rect.x > run.right) return item.rect.x - run.right;
  if (itemRight < run.left) return run.left - itemRight;
  return 0;
}

const BAND_BUCKET_SIZE = 8;

function bandBucket(item: TextItem) {
  return Math.floor((item.rect.y + item.rect.height / 2) / BAND_BUCKET_SIZE);
}

/**
 * Runs of one page bucketed by the vertical midpoint of their first item.
 * `sameTextLine(first, item)` needs |midY(first) - midY(item)| <=
 * max(2, max(1, min(sizes)) * 0.42), which never exceeds the item-only bound
 * used for the bucket range, so the buckets hold every run that can match.
 * Callers still apply the exact predicate; the index only skips far lines.
 */
class PageRunIndex {
  private readonly runs: PaintRun[] = [];
  private readonly buckets = new Map<number, PaintRun[]>();

  add(run: PaintRun) {
    this.runs.push(run);
    this.insert(run);
  }

  rebucket(run: PaintRun) {
    const bucket = bandBucket(run.items[0]);
    if (Object.is(bucket, run.bucket)) return;
    const members = this.buckets.get(run.bucket)!;
    members.splice(members.indexOf(run), 1);
    run.bucket = bucket;
    this.insert(run);
  }

  /** Every run of this page that may share the item's line, in creation order. */
  candidates(item: TextItem): PaintRun[] {
    const midY = item.rect.y + item.rect.height / 2;
    const reach = Math.max(2, Math.max(1, textFontSize(item)) * 0.42);
    // One spare bucket on each side absorbs rounding at bucket edges.
    const low = Math.floor((midY - reach) / BAND_BUCKET_SIZE) - 1;
    const high = Math.floor((midY + reach) / BAND_BUCKET_SIZE) + 1;
    // Non-finite or huge geometry (where `bucket += 1` stops advancing), or a
    // band wider than the page has runs: scan them all.
    if (!Number.isSafeInteger(low) || !Number.isSafeInteger(high) || high - low > this.runs.length) return this.runs;
    const found: PaintRun[] = [];
    for (let bucket = low; bucket <= high; bucket += 1) {
      const members = this.buckets.get(bucket);
      if (members) found.push(...members);
    }
    return found.sort((a, b) => a.order - b.order);
  }

  private insert(run: PaintRun) {
    const members = this.buckets.get(run.bucket);
    if (members) members.push(run);
    else this.buckets.set(run.bucket, [run]);
  }
}

/**
 * PDF replacement export leaves the covered source operators in the content
 * stream, then appends the newly painted text. PDF.js preserves that paint
 * order. A later item restarting at an existing run's left edge therefore
 * supersedes the whole earlier run, even when the replacement is much shorter.
 *
 * Runs are indexed per page and line band, so a document costs O(n) instead
 * of comparing every item with every run of every page.
 */
export function collapseSupersededPaintRuns(items: TextItem[]) {
  const runs: PaintRun[] = [];
  const pages = new Map<number, PageRunIndex>();

  for (const item of items) {
    let page = pages.get(item.pageIndex);
    if (!page) {
      page = new PageRunIndex();
      pages.set(item.pageIndex, page);
    }
    const sameBand = (run: PaintRun) => {
      const first = run.items[0];
      return first.pageIndex === item.pageIndex && sameTextLine(first, item) && sameTextScale(first, item);
    };
    const candidates = page.candidates(item);
    const originTolerance = Math.max(0.75, textFontSize(item) * 0.08);
    const restarted = candidates.find(
      (run) => sameBand(run) && Math.abs(item.rect.x - run.left) <= originTolerance,
    );
    if (restarted) {
      restarted.items = [item];
      restarted.left = item.rect.x;
      restarted.right = item.rect.x + item.rect.width;
      page.rebucket(restarted);
      continue;
    }

    let closest: { run: PaintRun; gap: number } | undefined;
    for (const run of candidates) {
      if (!sameBand(run)) continue;
      const gap = horizontalGap(run, item);
      const runSize = textFontSize(run.items[0]);
      if (gap > Math.max(10, Math.min(runSize, textFontSize(item)) * 1.35)) continue;
      if (!closest || gap < closest.gap) closest = { run, gap };
    }

    if (closest) {
      closest.run.items.push(item);
      closest.run.left = Math.min(closest.run.left, item.rect.x);
      closest.run.right = Math.max(closest.run.right, item.rect.x + item.rect.width);
    } else {
      const run = {
        items: [item],
        left: item.rect.x,
        right: item.rect.x + item.rect.width,
        order: runs.length,
        bucket: bandBucket(item),
      };
      runs.push(run);
      page.add(run);
    }
  }

  return runs.flatMap((run) => run.items);
}

function styleSpecificityScore(item: TextItem) {
  const weightScore = item.fontWeight ?? 400;
  const familyScore =
    item.cssFontFamily && !isGenericCssFontFamily(item.cssFontFamily)
      ? 90
      : item.fontName && !isInternalPdfFontName(item.fontName)
        ? 70
        : 0;
  const sizeScore = Math.round(item.fontSize ?? item.rect.height);
  return weightScore * 10 + familyScore + sizeScore;
}

function chooseRunStyleItem(items: TextItem[]) {
  return items.reduce((best, item) => (
    styleSpecificityScore(item) > styleSpecificityScore(best) ? item : best
  ), items[0]);
}

function mergeTextRun(items: TextItem[]): TextItem {
  const sorted = [...items].sort((a, b) => a.rect.x - b.rect.x);
  const styleItem = chooseRunStyleItem(sorted);
  const x = Math.min(...sorted.map((item) => item.rect.x));
  const y = Math.min(...sorted.map((item) => item.rect.y));
  const right = Math.max(...sorted.map((item) => item.rect.x + item.rect.width));
  const top = Math.max(...sorted.map((item) => item.rect.y + item.rect.height));
  const text = sorted.reduce((value, item, index) => {
    if (index === 0) return item.str;
    const previous = sorted[index - 1];
    const gap = item.rect.x - (previous.rect.x + previous.rect.width);
    const fontSize = previous.fontSize ?? previous.rect.height;
    const shouldSpace = /\w$/.test(previous.str) && /^\w/.test(item.str)
      ? gap > -Math.max(1, fontSize * 0.08)
      : gap > Math.max(1.5, fontSize * 0.15);
    const space = shouldSpace ? " " : "";
    return `${value}${space}${item.str}`;
  }, "");

  return {
    ...styleItem,
    str: text,
    rect: {
      x,
      y,
      width: right - x,
      height: top - y,
    },
  };
}

/** Total order on numbers, with NaN after everything else. */
function compareNumbers(a: number, b: number) {
  if (a < b) return -1;
  if (a > b) return 1;
  if (a === b) return 0;
  return Number.isNaN(a) ? (Number.isNaN(b) ? 0 : 1) : -1;
}

const READING_LINE_TOLERANCE = 2;

/**
 * Reading order: page, then lines top to bottom (PDF y is bottom-anchored),
 * then left to right. A sweep down each page starts a new line whenever an
 * item's middle lies more than 2pt below the first item of the current line.
 * Comparing items pairwise with that tolerance is not transitive (on a
 * drifting baseline A~B and B~C by x while C>A by y), which made the order
 * depend on input order. Ties keep input order.
 */
export function sortInReadingOrder<T extends TextItem>(items: readonly T[]): T[] {
  const entries = items.map((item, index) => ({ item, index, midY: item.rect.y + item.rect.height / 2, line: 0 }));
  entries.sort(
    (a, b) =>
      compareNumbers(a.item.pageIndex, b.item.pageIndex)
      || compareNumbers(-a.midY, -b.midY)
      || compareNumbers(a.item.rect.x, b.item.rect.x)
      || a.index - b.index,
  );
  let line = 0;
  let lineTop = Number.NaN;
  let page = Number.NaN;
  for (const entry of entries) {
    if (!Object.is(entry.item.pageIndex, page) || !(lineTop - entry.midY <= READING_LINE_TOLERANCE)) {
      line += 1;
      lineTop = entry.midY;
      page = entry.item.pageIndex;
    }
    entry.line = line;
  }
  return entries
    .sort((a, b) => a.line - b.line || compareNumbers(a.item.rect.x, b.item.rect.x) || a.index - b.index)
    .map((entry) => entry.item);
}

/**
 * Merges extracted items into editable line runs. Expects extraction output,
 * which `collapseSupersededPaintRuns` has already filtered once: that filter
 * is order-dependent and not idempotent, so a second pass here could hide
 * text that Find and the data exports still treat as visible.
 */
export function groupEditableTextRuns(items: TextItem[]) {
  const sorted = sortInReadingOrder(items);
  const runs: TextItem[] = [];
  let current: TextItem[] = [];

  for (const item of sorted) {
    const previous = current[current.length - 1];
    const fontSize = textFontSize(item);
    const previousFontSize = previous ? textFontSize(previous) : fontSize;
    const gap = previous ? item.rect.x - (previous.rect.x + previous.rect.width) : 0;
    const sameLine = previous ? sameTextLine(previous, item) : true;
    const sameScale = previous ? sameTextScale(previous, item) : true;
    const closeEnough = !previous || gap <= Math.max(10, Math.min(fontSize, previousFontSize) * 1.35);

    if (!previous || (sameLine && sameScale && closeEnough)) {
      current.push(item);
      continue;
    }

    runs.push(mergeTextRun(current));
    current = [item];
  }

  if (current.length) runs.push(mergeTextRun(current));
  return runs;
}

export function findNearbyTextRunForStyle(pointRect: ViewportRect, textRuns: TextItem[], pageHeight: number, scale: number) {
  const pointX = pointRect.left + pointRect.width / 2;
  const pointY = pointRect.top + pointRect.height / 2;
  let best: { item: TextItem; score: number } | undefined;

  for (const item of textRuns) {
    const rect = pdfRectToViewport(item.rect, pageHeight, scale);
    const lineCenterY = rect.top + rect.height / 2;
    const yDistance = Math.abs(pointY - lineCenterY);
    const lineTolerance = Math.max(12, rect.height * 1.5);
    if (yDistance > lineTolerance) continue;

    const xDistance = pointX < rect.left
      ? rect.left - pointX
      : pointX > rect.left + rect.width
        ? pointX - (rect.left + rect.width)
        : 0;
    if (xDistance > Math.max(180, rect.height * 18)) continue;

    const score = yDistance * 4 + xDistance;
    /* v8 ignore next -- the tie-break sub-branch (a later candidate not beating the current best) depends on scan order not reproduced by the unit fixtures; exercised by the e2e suite */
    if (!best || score < best.score) best = { item, score };
  }

  return best?.item;
}
