// The pairwise reading-order comparator used by Find and run grouping on main
// @ 93b1920. Kept to pin its counterexample: it is not transitive.
import type { TextItem } from "../../../src/types/editor";

export function referenceCompareReadingOrder(a: TextItem, b: TextItem) {
  if (a.pageIndex !== b.pageIndex) return a.pageIndex - b.pageIndex;
  const lineDelta = (b.rect.y + b.rect.height / 2) - (a.rect.y + a.rect.height / 2);
  return Math.abs(lineDelta) > 2 ? lineDelta : a.rect.x - b.rect.x;
}
