// Frozen copy of the original linear-scan implementation (main @ 93b1920). The
// indexed production version must stay observationally equivalent to it.
import type { TextItem } from "../../../src/types/editor";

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
};

function horizontalGap(run: PaintRun, item: TextItem) {
  const itemRight = item.rect.x + item.rect.width;
  if (item.rect.x > run.right) return item.rect.x - run.right;
  if (itemRight < run.left) return run.left - itemRight;
  return 0;
}

export function referenceCollapseSupersededPaintRuns(items: TextItem[]) {
  const runs: PaintRun[] = [];

  for (const item of items) {
    const sameBand = (run: PaintRun) => {
      const first = run.items[0];
      return first.pageIndex === item.pageIndex && sameTextLine(first, item) && sameTextScale(first, item);
    };
    const originTolerance = Math.max(0.75, textFontSize(item) * 0.08);
    const restarted = runs.find(
      (run) => sameBand(run) && Math.abs(item.rect.x - run.left) <= originTolerance,
    );
    if (restarted) {
      restarted.items = [item];
      restarted.left = item.rect.x;
      restarted.right = item.rect.x + item.rect.width;
      continue;
    }

    let closest: { run: PaintRun; gap: number } | undefined;
    for (const run of runs) {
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
      runs.push({ items: [item], left: item.rect.x, right: item.rect.x + item.rect.width });
    }
  }

  return runs.flatMap((run) => run.items);
}
