/**
 * Pure Visio-style obstacle-avoiding orthogonal (Manhattan) edge router.
 *
 * Computes right-angle polylines with crisp rounded corners that route around
 * sibling node bounding boxes rather than ducking underneath cards, and selects
 * the clearest open segment for connection labels.
 */

export interface OrthogonalPoint {
  X: number;
  Y: number;
}

export interface FlowObstacleRect {
  ID: string;
  X: number;
  Y: number;
  Width: number;
  Height: number;
}

export type OrthogonalSide = 'left' | 'right' | 'top' | 'bottom' | 'auto';

export interface OrthogonalRouteRequest {
  Source: OrthogonalPoint;
  SourceSide: OrthogonalSide;
  Target: OrthogonalPoint;
  TargetSide: OrthogonalSide;
  Obstacles: readonly FlowObstacleRect[];
  Radius?: number;
  Offset?: number;
  Clearance?: number;
  /** Optional estimated pixel width of the edge label pill so anchor placement avoids card overlap. */
  LabelWidth?: number;
}

export interface OrthogonalRouteResult {
  PathD: string;
  Points: OrthogonalPoint[];
  SecondPoint: OrthogonalPoint;
  PenultimatePoint: OrthogonalPoint;
  Candidates: OrthogonalPoint[];
  LabelPosition: number;
  LabelPoint: OrthogonalPoint;
}

interface InflatedBox {
  Left: number;
  Right: number;
  Top: number;
  Bottom: number;
}

type StepDir = 0 | 1 | 2 | 3 | 4; // 0 = none, 1 = right (+X), 2 = left (-X), 3 = down (+Y), 4 = up (-Y)

function isOppositeDir(a: StepDir, b: StepDir): boolean {
  return (a === 1 && b === 2) || (a === 2 && b === 1) || (a === 3 && b === 4) || (a === 4 && b === 3);
}

function oppositeDir(dir: StepDir): StepDir {
  switch (dir) {
    case 1: return 2;
    case 2: return 1;
    case 3: return 4;
    case 4: return 3;
    default: return 0;
  }
}

function sideToStepDir(side: Exclude<OrthogonalSide, 'auto'>): StepDir {
  switch (side) {
    case 'right': return 1;
    case 'left': return 2;
    case 'bottom': return 3;
    case 'top': return 4;
  }
}

function pointStrictlyInsideBox(pt: OrthogonalPoint, box: InflatedBox): boolean {
  return pt.X > box.Left + 0.5 && pt.X < box.Right - 0.5 && pt.Y > box.Top + 0.5 && pt.Y < box.Bottom - 0.5;
}

function clampBoxAwayFromPoint(box: InflatedBox, pt: OrthogonalPoint): InflatedBox | null {
  if (!pointStrictlyInsideBox(pt, box)) return box;
  const distLeft = pt.X - box.Left;
  const distRight = box.Right - pt.X;
  const distTop = pt.Y - box.Top;
  const distBottom = box.Bottom - pt.Y;
  const minDist = Math.min(distLeft, distRight, distTop, distBottom);
  const clamped: InflatedBox = { ...box };
  if (minDist === distLeft) clamped.Left = pt.X + 0.5;
  else if (minDist === distRight) clamped.Right = pt.X - 0.5;
  else if (minDist === distTop) clamped.Top = pt.Y + 0.5;
  else clamped.Bottom = pt.Y - 0.5;
  if (clamped.Right - clamped.Left < 4 || clamped.Bottom - clamped.Top < 4) return null;
  return clamped;
}

/** Visual corner rounding radius (px) for classic Visio-style orthogonal connector elbows. */
const DEFAULT_RADIUS = 10;
/** Minimum straight stub (px) leaving a port before the first 90-degree bend so arrowheads stay aligned. */
const DEFAULT_OFFSET = 22;
/** Margin (px) inflated around sibling node cards so routed connectors keep clear visual breathing room. */
const DEFAULT_CLEARANCE = 16;
const ENDPOINT_TOLERANCE = 8;
const COORD_EPSILON = 0.75;
const BEND_PENALTY = 56;
/** Per-axis Hanan visibility grid coordinate cap (px slots) keeping interactive drag routing sub-millisecond. */
const MAX_GRID_COORDS = 64;
/** Bounded A* node expansion budget per connector to prevent UI stalls on dense graphs before falling back to perimeter routing. */
const MAX_ASTAR_EXPANSIONS = 2400;

function resolveSide(
  side: OrthogonalSide,
  from: OrthogonalPoint,
  to: OrthogonalPoint,
  isSource: boolean
): Exclude<OrthogonalSide, 'auto'> {
  if (side !== 'auto') return side;
  const dx = to.X - from.X;
  const dy = to.Y - from.Y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return isSource ? (dx >= 0 ? 'right' : 'left') : (dx >= 0 ? 'left' : 'right');
  }
  return isSource ? (dy >= 0 ? 'bottom' : 'top') : (dy >= 0 ? 'top' : 'bottom');
}

function stepOut(point: OrthogonalPoint, side: Exclude<OrthogonalSide, 'auto'>, offset: number): OrthogonalPoint {
  switch (side) {
    case 'right': return { X: point.X + offset, Y: point.Y };
    case 'left': return { X: point.X - offset, Y: point.Y };
    case 'bottom': return { X: point.X, Y: point.Y + offset };
    case 'top': return { X: point.X, Y: point.Y - offset };
  }
}

function pointNearBox(p: OrthogonalPoint, r: FlowObstacleRect, tol: number): boolean {
  return (
    p.X >= r.X - tol &&
    p.X <= r.X + r.Width + tol &&
    p.Y >= r.Y - tol &&
    p.Y <= r.Y + r.Height + tol
  );
}

function inflateBox(r: FlowObstacleRect, pad: number): InflatedBox {
  return {
    Left: r.X - pad,
    Right: r.X + r.Width + pad,
    Top: r.Y - pad,
    Bottom: r.Y + r.Height + pad,
  };
}

/**
 * Returns true if the axis-aligned segment `(a, b)` enters the strict interior of `box`.
 * Grazing the outer perimeter (`Left`, `Right`, `Top`, `Bottom`) is allowed so corridors
 * hug inflated obstacle perimeters cleanly.
 */
export function SegmentIntersectsBox(a: OrthogonalPoint, b: OrthogonalPoint, box: InflatedBox): boolean {
  const eps = 0.5;
  if (Math.abs(a.Y - b.Y) < eps) {
    // Horizontal segment
    const y = a.Y;
    if (y <= box.Top + eps || y >= box.Bottom - eps) return false;
    const minX = Math.min(a.X, b.X);
    const maxX = Math.max(a.X, b.X);
    return maxX > box.Left + eps && minX < box.Right - eps;
  }
  if (Math.abs(a.X - b.X) < eps) {
    // Vertical segment
    const x = a.X;
    if (x <= box.Left + eps || x >= box.Right - eps) return false;
    const minY = Math.min(a.Y, b.Y);
    const maxY = Math.max(a.Y, b.Y);
    return maxY > box.Top + eps && minY < box.Bottom - eps;
  }
  return false;
}

function segmentBlocked(a: OrthogonalPoint, b: OrthogonalPoint, boxes: readonly InflatedBox[]): boolean {
  for (let i = 0; i < boxes.length; i++) {
    if (SegmentIntersectsBox(a, b, boxes[i])) return true;
  }
  return false;
}

function dedupeSorted(values: number[], limit: number, pinned: readonly number[] = []): number[] {
  const sorted = [...values, ...pinned].filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const unique: number[] = [];
  for (const v of sorted) {
    if (unique.length === 0 || Math.abs(v - unique[unique.length - 1]) > COORD_EPSILON) {
      unique.push(v);
    }
  }
  if (unique.length <= limit) return unique;
  // Always retain pinned endpoint coordinates (s1/t1) when subsampling excess grid coordinates
  const kept = new Set<number>();
  for (const pin of pinned) {
    if (!Number.isFinite(pin)) continue;
    kept.add(unique[findIndex(unique, pin)]);
  }
  const step = (unique.length - 1) / Math.max(1, limit - kept.size - 1);
  for (let i = 0; i < unique.length && kept.size < limit; i++) {
    kept.add(unique[Math.min(unique.length - 1, Math.round(i * step))]);
  }
  return [...kept].sort((a, b) => a - b);
}

function findIndex(coords: readonly number[], target: number): number {
  let best = 0;
  let bestDiff = Math.abs(coords[0] - target);
  for (let i = 1; i < coords.length; i++) {
    const diff = Math.abs(coords[i] - target);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = i;
    }
  }
  return best;
}

function simplifyPolyline(raw: readonly OrthogonalPoint[]): OrthogonalPoint[] {
  const deduped: OrthogonalPoint[] = [];
  for (const pt of raw) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.abs(prev.X - pt.X) > 0.25 || Math.abs(prev.Y - pt.Y) > 0.25) {
      deduped.push({ X: Math.round(pt.X * 100) / 100, Y: Math.round(pt.Y * 100) / 100 });
    }
  }
  if (deduped.length <= 2) return deduped;

  const out: OrthogonalPoint[] = [deduped[0]];
  for (let i = 1; i < deduped.length - 1; i++) {
    const prev = out[out.length - 1];
    const curr = deduped[i];
    const next = deduped[i + 1];
    const sameX = Math.abs(prev.X - curr.X) < 0.5 && Math.abs(curr.X - next.X) < 0.5;
    const sameY = Math.abs(prev.Y - curr.Y) < 0.5 && Math.abs(curr.Y - next.Y) < 0.5;
    if (!sameX && !sameY) {
      out.push(curr);
    }
  }
  out.push(deduped[deduped.length - 1]);
  return out;
}

function countCandidateCollisions(pts: readonly OrthogonalPoint[], boxes: readonly InflatedBox[]): number {
  let hits = 0;
  // Skip first and last stub segments (src->s1, t1->tgt) which legitimately connect to ports
  for (let i = 1; i < pts.length - 2; i++) {
    for (let j = 0; j < boxes.length; j++) {
      if (SegmentIntersectsBox(pts[i], pts[i + 1], boxes[j])) hits++;
    }
  }
  return hits;
}

function candidatePathLength(pts: readonly OrthogonalPoint[]): number {
  let len = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    len += Math.abs(pts[i + 1].X - pts[i].X) + Math.abs(pts[i + 1].Y - pts[i].Y);
  }
  return len;
}

function fallbackRoute(
  src: OrthogonalPoint,
  s1: OrthogonalPoint,
  t1: OrthogonalPoint,
  tgt: OrthogonalPoint,
  srcSide: Exclude<OrthogonalSide, 'auto'>,
  tgtSide: Exclude<OrthogonalSide, 'auto'>,
  boxes: readonly InflatedBox[]
): OrthogonalPoint[] {
  const isSrcHoriz = srcSide === 'left' || srcSide === 'right';
  const isTgtHoriz = tgtSide === 'left' || tgtSide === 'right';

  let minTop = Math.min(s1.Y, t1.Y) - 48;
  let maxBottom = Math.max(s1.Y, t1.Y) + 48;
  let minLeft = Math.min(s1.X, t1.X) - 48;
  let maxRight = Math.max(s1.X, t1.X) + 48;
  for (const b of boxes) {
    minTop = Math.min(minTop, b.Top);
    maxBottom = Math.max(maxBottom, b.Bottom);
    minLeft = Math.min(minLeft, b.Left);
    maxRight = Math.max(maxRight, b.Right);
  }

  const candidates: OrthogonalPoint[][] = [];
  if (isSrcHoriz && isTgtHoriz) {
    const forward = (srcSide === 'right' && t1.X >= s1.X) || (srcSide === 'left' && t1.X <= s1.X);
    if (forward) {
      const midX = (s1.X + t1.X) / 2;
      candidates.push([src, s1, { X: midX, Y: s1.Y }, { X: midX, Y: t1.Y }, t1, tgt]);
    }
    candidates.push([src, s1, { X: s1.X, Y: minTop }, { X: t1.X, Y: minTop }, t1, tgt]);
    candidates.push([src, s1, { X: s1.X, Y: maxBottom }, { X: t1.X, Y: maxBottom }, t1, tgt]);
  } else if (!isSrcHoriz && !isTgtHoriz) {
    const forward = (srcSide === 'bottom' && t1.Y >= s1.Y) || (srcSide === 'top' && t1.Y <= s1.Y);
    if (forward) {
      const midY = (s1.Y + t1.Y) / 2;
      candidates.push([src, s1, { X: s1.X, Y: midY }, { X: t1.X, Y: midY }, t1, tgt]);
    }
    candidates.push([src, s1, { X: minLeft, Y: s1.Y }, { X: minLeft, Y: t1.Y }, t1, tgt]);
    candidates.push([src, s1, { X: maxRight, Y: s1.Y }, { X: maxRight, Y: t1.Y }, t1, tgt]);
  } else {
    const corner = isSrcHoriz ? { X: t1.X, Y: s1.Y } : { X: s1.X, Y: t1.Y };
    candidates.push([src, s1, corner, t1, tgt]);
    candidates.push([src, s1, { X: s1.X, Y: minTop }, { X: t1.X, Y: minTop }, t1, tgt]);
    candidates.push([src, s1, { X: s1.X, Y: maxBottom }, { X: t1.X, Y: maxBottom }, t1, tgt]);
  }

  let best = candidates[0];
  let bestHits = countCandidateCollisions(best, boxes);
  let bestLen = candidatePathLength(best);
  for (let i = 1; i < candidates.length; i++) {
    const hits = countCandidateCollisions(candidates[i], boxes);
    const len = candidatePathLength(candidates[i]);
    if (hits < bestHits || (hits === bestHits && len < bestLen)) {
      best = candidates[i];
      bestHits = hits;
      bestLen = len;
    }
  }
  return best;
}

function searchOrthogonalGrid(
  s1: OrthogonalPoint,
  t1: OrthogonalPoint,
  srcSide: Exclude<OrthogonalSide, 'auto'>,
  tgtSide: Exclude<OrthogonalSide, 'auto'>,
  boxes: readonly InflatedBox[]
): OrthogonalPoint[] | null {
  const rawXs: number[] = [s1.X, t1.X, (s1.X + t1.X) / 2];
  const rawYs: number[] = [s1.Y, t1.Y, (s1.Y + t1.Y) / 2];

  // Add outer corridor coordinates around every obstacle
  let minX = Math.min(s1.X, t1.X);
  let maxX = Math.max(s1.X, t1.X);
  let minY = Math.min(s1.Y, t1.Y);
  let maxY = Math.max(s1.Y, t1.Y);

  for (const box of boxes) {
    rawXs.push(box.Left, box.Right);
    rawYs.push(box.Top, box.Bottom);
    minX = Math.min(minX, box.Left);
    maxX = Math.max(maxX, box.Right);
    minY = Math.min(minY, box.Top);
    maxY = Math.max(maxY, box.Bottom);
  }
  // Ensure outer perimeter channels always exist even if s1/t1 are tight against obstacles
  rawXs.push(minX - 24, maxX + 24);
  rawYs.push(minY - 24, maxY + 24);

  const xs = dedupeSorted(rawXs, MAX_GRID_COORDS, [s1.X, t1.X]);
  const ys = dedupeSorted(rawYs, MAX_GRID_COORDS, [s1.Y, t1.Y]);
  const nx = xs.length;
  const ny = ys.length;

  const startXi = findIndex(xs, s1.X);
  const startYi = findIndex(ys, s1.Y);
  const goalXi = findIndex(xs, t1.X);
  const goalYi = findIndex(ys, t1.Y);

  if (startXi === goalXi && startYi === goalYi) {
    return [s1, t1];
  }

  const startDir: StepDir = sideToStepDir(srcSide);
  const forbiddenGoalArrivalDir: StepDir = sideToStepDir(tgtSide);
  const preferredGoalArrivalDir: StepDir = oppositeDir(forbiddenGoalArrivalDir);
  const isHorizontalFlow = srcSide === 'right' || srcSide === 'left';
  const stateKey = (xi: number, yi: number, dir: StepDir): number => ((yi * nx + xi) * 5) + dir;
  const heuristic = (xi: number, yi: number): number =>
    Math.abs(xs[xi] - xs[goalXi]) + Math.abs(ys[yi] - ys[goalYi]);

  const gScore = new Map<number, number>();
  const cameFrom = new Map<number, number>();
  const closed = new Set<number>();

  const startKey = stateKey(startXi, startYi, startDir);
  gScore.set(startKey, 0);

  // Small binary-heap-free open list is plenty fast for <= 64x64 grid; keep sorted insertion / min scan
  interface QueueNode { Key: number; Xi: number; Yi: number; Dir: StepDir; F: number; }
  const open: QueueNode[] = [{ Key: startKey, Xi: startXi, Yi: startYi, Dir: startDir, F: heuristic(startXi, startYi) }];

  const neighbors: ReadonlyArray<readonly [number, number, StepDir]> = [
    [1, 0, 1],
    [-1, 0, 2],
    [0, 1, 3],
    [0, -1, 4],
  ];

  let expansions = 0;
  let goalKey: number | null = null;

  while (open.length > 0 && expansions < MAX_ASTAR_EXPANSIONS) {
    let bestIdx = 0;
    for (let i = 1; i < open.length; i++) {
      if (open[i].F < open[bestIdx].F) bestIdx = i;
    }
    const current = open[bestIdx];
    open[bestIdx] = open[open.length - 1];
    open.pop();

    if (closed.has(current.Key)) continue;
    closed.add(current.Key);
    expansions++;

    if (current.Xi === goalXi && current.Yi === goalYi) {
      goalKey = current.Key;
      break;
    }

    const curG = gScore.get(current.Key) ?? Infinity;
    const curPt: OrthogonalPoint = { X: xs[current.Xi], Y: ys[current.Yi] };

    for (const [dx, dy, nextDir] of neighbors) {
      // Strictly forbid 180-degree reversals so paths never fold back into their own port stub
      if (isOppositeDir(current.Dir, nextDir)) continue;

      const nXi = current.Xi + dx;
      const nYi = current.Yi + dy;
      if (nXi < 0 || nXi >= nx || nYi < 0 || nYi >= ny) continue;

      // Avoid arriving at t1 traveling directly away from the target port (which would cause a 180° fold on t1->tgt)
      if (nXi === goalXi && nYi === goalYi && nextDir === forbiddenGoalArrivalDir) continue;

      const nKey = stateKey(nXi, nYi, nextDir);
      if (closed.has(nKey)) continue;

      const nextPt: OrthogonalPoint = { X: xs[nXi], Y: ys[nYi] };
      if (segmentBlocked(curPt, nextPt, boxes)) continue;

      const dist = Math.abs(nextPt.X - curPt.X) + Math.abs(nextPt.Y - curPt.Y);
      const bend = current.Dir !== 0 && current.Dir !== nextDir ? BEND_PENALTY : 0;
      // Account for the final 90° bend at t1 when arriving perpendicular to the target port stub
      const finalBend =
        nXi === goalXi && nYi === goalYi && nextDir !== preferredGoalArrivalDir ? BEND_PENALTY : 0;
      // Gentle tie-break (< BEND_PENALTY) so fan-out branches split cleanly near the source port
      // and give each branch its own dedicated horizontal/vertical straightaway into its target.
      const branchTieBreak =
        isHorizontalFlow && (nextDir === 1 || nextDir === 2) && Math.abs(curPt.Y - s1.Y) < 1 && Math.abs(s1.Y - t1.Y) > 1
          ? dist * 0.01
          : !isHorizontalFlow && (nextDir === 3 || nextDir === 4) && Math.abs(curPt.X - s1.X) < 1 && Math.abs(s1.X - t1.X) > 1
            ? dist * 0.01
            : 0;
      const tentativeG = curG + dist + bend + finalBend + branchTieBreak;

      if (tentativeG < (gScore.get(nKey) ?? Infinity)) {
        gScore.set(nKey, tentativeG);
        cameFrom.set(nKey, current.Key);
        open.push({
          Key: nKey,
          Xi: nXi,
          Yi: nYi,
          Dir: nextDir,
          F: tentativeG + heuristic(nXi, nYi),
        });
      }
    }
  }

  if (goalKey === null) return null;

  const path: OrthogonalPoint[] = [];
  let trace: number | undefined = goalKey;
  while (trace !== undefined) {
    const cell = Math.floor(trace / 5);
    const yi = Math.floor(cell / nx);
    const xi = cell % nx;
    path.push({ X: xs[xi], Y: ys[yi] });
    trace = cameFrom.get(trace);
  }
  path.reverse();
  return path;
}

/**
 * Emits a crisp SVG path string with quadratic Bézier rounded elbows at each 90° bend.
 */
export function BuildRoundedOrthogonalSvgPath(points: readonly OrthogonalPoint[], radius: number): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].X} ${points[0].Y}`;
  if (points.length === 2) {
    // Tiny epsilon on final coord prevents zero-area SVG stroke bounding boxes on perfectly axis-aligned lines
    const dx = Math.abs(points[1].X - points[0].X);
    const dy = Math.abs(points[1].Y - points[0].Y);
    const endX = dy < 0.01 ? points[1].X : points[1].X + 0.01;
    const endY = dx < 0.01 ? points[1].Y : points[1].Y + 0.01;
    return `M ${points[0].X} ${points[0].Y} L ${endX} ${endY}`;
  }

  let d = `M ${points[0].X} ${points[0].Y}`;
  const rMax = Math.max(0, radius);

  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];

    const v1x = curr.X - prev.X;
    const v1y = curr.Y - prev.Y;
    const len1 = Math.hypot(v1x, v1y);

    const v2x = next.X - curr.X;
    const v2y = next.Y - curr.Y;
    const len2 = Math.hypot(v2x, v2y);

    const r = Math.min(rMax, len1 * 0.45, len2 * 0.45);
    if (r < 0.5 || len1 < 0.5 || len2 < 0.5) {
      d += ` L ${curr.X} ${curr.Y}`;
      continue;
    }

    const enterX = curr.X - (v1x / len1) * r;
    const enterY = curr.Y - (v1y / len1) * r;
    const exitX = curr.X + (v2x / len2) * r;
    const exitY = curr.Y + (v2y / len2) * r;

    d += ` L ${round2(enterX)} ${round2(enterY)} Q ${round2(curr.X)} ${round2(curr.Y)} ${round2(exitX)} ${round2(exitY)}`;
  }

  const last = points[points.length - 1];
  d += ` L ${round2(last.X)} ${round2(last.Y)}`;
  return d;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function selectLabelAnchor(
  points: readonly OrthogonalPoint[],
  boxes: readonly InflatedBox[],
  labelWidth: number = 0
): { Position: number; Point: OrthogonalPoint } {
  if (points.length < 2) {
    return { Position: 0.5, Point: points[0] ?? { X: 0, Y: 0 } };
  }

  let totalLen = 0;
  const segLens: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const len = Math.hypot(points[i + 1].X - points[i].X, points[i + 1].Y - points[i].Y);
    segLens.push(len);
    totalLen += len;
  }
  if (totalLen < 1) {
    return { Position: 0.5, Point: points[0] };
  }

  const halfLabelW = Math.max(24, labelWidth / 2);
  const halfLabelH = 14;
  let bestScore = -1;
  let bestPos = 0.5;
  let bestPoint: OrthogonalPoint = {
    X: (points[0].X + points[points.length - 1].X) / 2,
    Y: (points[0].Y + points[points.length - 1].Y) / 2,
  };

  let acc = 0;
  for (let i = 0; i < segLens.length; i++) {
    const len = segLens[i];
    const a = points[i];
    const b = points[i + 1];
    const mid: OrthogonalPoint = { X: (a.X + b.X) / 2, Y: (a.Y + b.Y) / 2 };
    const isHoriz = Math.abs(a.Y - b.Y) < 1;
    const isInterior = segLens.length <= 2 || (i > 0 && i < segLens.length - 1);
    const blocked = segmentBlocked(a, b, boxes);
    const pillOverlapsBox = boxes.some(
      (box) =>
        mid.X + halfLabelW > box.Left &&
        mid.X - halfLabelW < box.Right &&
        mid.Y + halfLabelH > box.Top &&
        mid.Y - halfLabelH < box.Bottom
    );

    // Prefer unobstructed horizontal straightaways wide enough to fit the label pill cleanly
    let score = len;
    if (isHoriz) score *= 1.8;
    if (isInterior) score *= 1.1;
    if (labelWidth > 0 && isHoriz && len >= labelWidth + 16) score *= 1.5;
    if (pillOverlapsBox) score *= 0.2;
    if (blocked) score *= 0.08;

    if (score > bestScore) {
      bestScore = score;
      bestPos = Math.max(0.14, Math.min(0.86, (acc + len / 2) / totalLen));
      bestPoint = mid;
    }
    acc += len;
  }

  return { Position: round2(bestPos), Point: bestPoint };
}

/**
 * Main entry point: computes a Visio-style obstacle-avoiding orthogonal route
 * with rounded corners and clear label placement.
 */
export function ComputeObstacleAvoidingOrthogonalRoute(request: OrthogonalRouteRequest): OrthogonalRouteResult {
  const radius = request.Radius ?? DEFAULT_RADIUS;
  const requestedOffset = Math.max(12, request.Offset ?? DEFAULT_OFFSET);
  const clearance = Math.max(8, request.Clearance ?? DEFAULT_CLEARANCE);

  const srcSide = resolveSide(request.SourceSide, request.Source, request.Target, true);
  const tgtSide = resolveSide(request.TargetSide, request.Source, request.Target, false);

  // When two facing ports are closer than 2 * offset, shorten both stubs to strictly less than
  // half the gap so s1 never overshoots t1 and creates a hairpin loop over closely spaced cards.
  let offset = requestedOffset;
  let facingGap: number | null = null;
  if (srcSide === 'right' && tgtSide === 'left' && request.Target.X > request.Source.X) {
    facingGap = request.Target.X - request.Source.X;
  } else if (srcSide === 'left' && tgtSide === 'right' && request.Source.X > request.Target.X) {
    facingGap = request.Source.X - request.Target.X;
  } else if (srcSide === 'bottom' && tgtSide === 'top' && request.Target.Y > request.Source.Y) {
    facingGap = request.Target.Y - request.Source.Y;
  } else if (srcSide === 'top' && tgtSide === 'bottom' && request.Source.Y > request.Target.Y) {
    facingGap = request.Source.Y - request.Target.Y;
  }
  if (facingGap !== null && facingGap < requestedOffset * 2) {
    offset = Math.max(0, Math.min(facingGap * 0.45, Math.floor(facingGap / 2) - 1));
  }

  const s1 = stepOut(request.Source, srcSide, offset);
  const t1 = stepOut(request.Target, tgtSide, offset);

  // Separate sibling obstacles (full clearance) from source/target node bodies.
  // Endpoint cards inflate outward strictly less than `offset` so port stubs exit outside the box
  // while back-edges route cleanly around the real outer card borders instead of sliding inside them.
  const endpointClearance = Math.min(clearance, Math.max(0, offset - 1));
  const boxes: InflatedBox[] = [];
  for (const rect of request.Obstacles) {
    if (rect.Width <= 0 || rect.Height <= 0) continue;
    const isEndpointRect =
      pointNearBox(request.Source, rect, ENDPOINT_TOLERANCE) ||
      pointNearBox(request.Target, rect, ENDPOINT_TOLERANCE);
    const inflated = inflateBox(rect, isEndpointRect ? endpointClearance : clearance);
    // If a tightly packed obstacle box still contains s1 or t1, clamp its facing edge so A* can escape cleanly
    let adjusted: InflatedBox | null = clampBoxAwayFromPoint(inflated, s1);
    if (adjusted) adjusted = clampBoxAwayFromPoint(adjusted, t1);
    if (adjusted) boxes.push(adjusted);
  }

  const searched = searchOrthogonalGrid(s1, t1, srcSide, tgtSide, boxes);
  const rawPoints = searched
    ? [request.Source, s1, ...searched, t1, request.Target]
    : fallbackRoute(request.Source, s1, t1, request.Target, srcSide, tgtSide, boxes);

  const points = simplifyPolyline(rawPoints);
  const pathD = BuildRoundedOrthogonalSvgPath(points, radius);
  const label = selectLabelAnchor(points, boxes, request.LabelWidth ?? 0);

  const candidates: OrthogonalPoint[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    candidates.push({
      X: (points[i].X + points[i + 1].X) / 2,
      Y: (points[i].Y + points[i + 1].Y) / 2,
    });
  }

  return {
    PathD: pathD,
    Points: points,
    SecondPoint: points[1] ?? request.Target,
    PenultimatePoint: points[points.length - 2] ?? request.Source,
    Candidates: candidates,
    LabelPosition: label.Position,
    LabelPoint: label.Point,
  };
}
