import type { PdfPoint } from "../types/editor";

const DEFAULT_MIN_DISTANCE = 2;
const DEFAULT_ONLINE_TOLERANCE = 0.75;
const DEFAULT_COMMIT_TOLERANCE = 1.5;
const CORNER_COSINE = Math.cos((35 * Math.PI) / 180);
const MAX_COMMITTED_POINTS = 4_096;
const MAX_LIVE_POINTS = MAX_COMMITTED_POINTS * 2;

type StrokeSamplingOptions = {
  minDistance?: number;
  onlineTolerance?: number;
  commitTolerance?: number;
};

function squaredDistance(a: PdfPoint, b: PdfPoint) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return dx * dx + dy * dy;
}

function isHardCorner(anchor: PdfPoint, candidate: PdfPoint, next: PdfPoint) {
  const firstX = candidate.x - anchor.x;
  const firstY = candidate.y - anchor.y;
  const secondX = next.x - candidate.x;
  const secondY = next.y - candidate.y;
  const firstLength = Math.hypot(firstX, firstY);
  const secondLength = Math.hypot(secondX, secondY);
  if (firstLength === 0 || secondLength === 0) return false;
  return (firstX * secondX + firstY * secondY) / (firstLength * secondLength) < CORNER_COSINE;
}

/** `angle` shifted by whole turns to lie within half a turn of `center`. */
function nearAngle(angle: number, center: number) {
  return angle - 2 * Math.PI * Math.round((angle - center) / (2 * Math.PI));
}

/**
 * Streaming simplifier. Besides keeping hard corners, it remembers which
 * directions from the anchor (the last kept point) keep every point dropped
 * since it within `tolerance` of the anchor-to-endpoint line, and how far the
 * stroke has reached. A new endpoint outside that wedge, or short of that
 * reach, keeps the previous endpoint as a vertex. Every dropped point thus
 * stays within sqrt(2) * tolerance of the result, where a test against only
 * the latest point let smooth arcs flatten into polygons.
 */
class PolylineSimplifier {
  readonly points: PdfPoint[] = [];
  private low = -Infinity;
  private high = Infinity;
  private reach = 0;

  constructor(private readonly tolerance: number) {}

  add(point: PdfPoint) {
    const { points, tolerance } = this;
    if (points.length < 2) {
      points.push(point);
      return;
    }

    const anchor = points[points.length - 2];
    const candidate = points[points.length - 1];
    let { low, high } = this;
    const candidateDistance = Math.hypot(candidate.x - anchor.x, candidate.y - anchor.y);
    if (candidateDistance > tolerance) {
      const center = Number.isFinite(low) ? (low + high) / 2 : 0;
      const angle = nearAngle(Math.atan2(candidate.y - anchor.y, candidate.x - anchor.x), center);
      const spread = Math.asin(tolerance / candidateDistance);
      low = Math.max(low, angle - spread);
      high = Math.min(high, angle + spread);
    }
    const reach = Math.max(this.reach, candidateDistance);
    const pointDistance = Math.hypot(point.x - anchor.x, point.y - anchor.y);
    const direction = Number.isFinite(low)
      ? nearAngle(Math.atan2(point.y - anchor.y, point.x - anchor.x), (low + high) / 2)
      : 0;
    const keepCandidate =
      isHardCorner(anchor, candidate, point) ||
      direction < low ||
      direction > high ||
      pointDistance + tolerance < reach;

    if (keepCandidate) {
      points.push(point);
      this.reset();
    } else {
      // The last element is the live endpoint. Replacing it keeps previews current
      // without cloning an ever-growing array on every pointermove.
      points[points.length - 1] = point;
      this.low = low;
      this.high = high;
      this.reach = reach;
    }
  }

  /** Forget the wedge, e.g. after the points were rewritten in place. */
  reset() {
    this.low = -Infinity;
    this.high = Infinity;
    this.reach = 0;
  }
}

function decimatePoints(points: readonly PdfPoint[], limit: number) {
  if (points.length <= limit) return points.map((point) => ({ ...point }));

  const lastIndex = points.length - 1;
  return Array.from({ length: limit }, (_, index) => {
    const sourceIndex = Math.floor((index * lastIndex) / (limit - 1));
    return { ...points[sourceIndex] };
  });
}

function compactLivePoints(simplifier: PolylineSimplifier) {
  const { points } = simplifier;
  if (points.length <= MAX_LIVE_POINTS) return;
  const compacted = decimatePoints(points, MAX_COMMITTED_POINTS);
  points.splice(0, points.length, ...compacted);
  simplifier.reset();
}

/**
 * Linear, deterministic simplification that always retains both endpoints and
 * meaningful corners. Up to 4,096 output points, every input point lies within
 * sqrt(2) * tolerance of the result; longer strokes are then evenly decimated.
 */
export function simplifyStroke(points: readonly PdfPoint[], tolerance = DEFAULT_COMMIT_TOLERANCE): PdfPoint[] {
  if (points.length <= 2) return points.map((point) => ({ ...point }));
  const simplifier = new PolylineSimplifier(tolerance);
  for (const point of points) simplifier.add({ ...point });
  return decimatePoints(simplifier.points, MAX_COMMITTED_POINTS);
}

/**
 * Mutable gesture-local sampler. Its public points array is safe for the live
 * preview but never enters persistent editor state, so straight updates stay O(1).
 */
export class StrokeSampler {
  readonly points: PdfPoint[];
  private lastInput: PdfPoint;
  private readonly minDistanceSquared: number;
  private readonly simplifier: PolylineSimplifier;
  private readonly commitTolerance: number;

  constructor(firstPoint: PdfPoint, options: StrokeSamplingOptions = {}) {
    this.simplifier = new PolylineSimplifier(options.onlineTolerance ?? DEFAULT_ONLINE_TOLERANCE);
    this.simplifier.add({ ...firstPoint });
    this.points = this.simplifier.points;
    this.lastInput = firstPoint;
    this.minDistanceSquared = (options.minDistance ?? DEFAULT_MIN_DISTANCE) ** 2;
    this.commitTolerance = options.commitTolerance ?? DEFAULT_COMMIT_TOLERANCE;
  }

  add(point: PdfPoint, force = false) {
    const distanceSquared = squaredDistance(this.lastInput, point);
    if (!force && distanceSquared < this.minDistanceSquared) return false;
    if (distanceSquared === 0) return false;
    this.lastInput = point;
    this.simplifier.add({ ...point });
    compactLivePoints(this.simplifier);
    return true;
  }

  finish(endpoint?: PdfPoint) {
    if (endpoint) this.add(endpoint, true);
    return simplifyStroke(this.points, this.commitTolerance);
  }
}
