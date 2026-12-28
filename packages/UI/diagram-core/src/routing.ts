/**
 * World-class pure L0 edge routing engine for `@memberjunction/diagram-core`:
 * - A* obstacle-avoiding orthogonal (Visio/Lucidchart Manhattan) router with binary min-heap,
 *   rounded quadratic-Bézier elbows, fan-out bus routing, real-obstacle stub shortening,
 *   and explicit degraded-route reporting when clearance is geometrically impossible.
 * - Smooth cubic Bézier curved router and straight/waypoint router.
 * - Multi-candidate collision-free edge label placement aware of both node cards and
 *   occupied sibling label rectangles.
 * - Shared geometry resolution (`BuildDiagramObstacleRects`, `ResolveDiagramPortPoint`)
 *   and incremental `DiagramRouteCache` with AABB spatial invalidation.
 */
import { CanonicalDiagramKey, DiagramIdMap } from './ids.js';
import { RoutingMinHeap } from './routing-heap.js';
import type {
    DiagramBounds,
    DiagramDocument,
    DiagramEdge,
    DiagramEdgeRouting,
    DiagramLayoutDirection,
    DiagramNode,
    DiagramPoint,
    DiagramRect,
    DiagramSide,
    DiagramSize,
} from './types.js';

/** Bounding rectangle of an obstacle node passed to the edge router. */
export interface DiagramObstacleRect extends DiagramRect {
    ID: string;
}

/** Input parameters for routing a single diagram edge. */
export interface DiagramRouteRequest {
    Source: DiagramPoint;
    SourceSide: DiagramSide;
    Target: DiagramPoint;
    TargetSide: DiagramSide;
    Obstacles: readonly DiagramObstacleRect[];
    Routing?: DiagramEdgeRouting;
    Radius?: number;
    Offset?: number;
    Clearance?: number;
    /** Optional estimated pixel width of the edge label pill for unobstructed anchor selection. */
    LabelWidth?: number;
    /** Optional estimated pixel height of the edge label pill. */
    LabelHeight?: number;
    /** Optional already-placed label bounding boxes so sibling edge pills avoid stacking on top of each other. */
    OccupiedLabelRects?: readonly DiagramRect[];
    /** Optional user-defined intermediate waypoints. */
    Waypoints?: readonly DiagramPoint[];
    /** Optional shared trunk distance from the source port for fan-out bus routing. */
    FanOutBusOffset?: number;
}

/** Authoritative routed geometry returned for a single diagram edge. */
export interface DiagramRouteResult {
    PathD: string;
    Points: DiagramPoint[];
    SecondPoint: DiagramPoint;
    PenultimatePoint: DiagramPoint;
    Candidates: DiagramPoint[];
    LabelPosition: number;
    LabelPoint: DiagramPoint;
    LabelRect: DiagramRect;
    /** True when the chosen label pill still intersects an obstacle or occupied label. */
    LabelOverlapsObstacle: boolean;
    /** True when geometric clearance around real obstacles was impossible (e.g. overlapping cards). */
    Degraded: boolean;
    /** Axis-aligned bounding box covering all routed points (used for spatial cache invalidation). */
    Bounds: DiagramBounds;
}

/** Axis-aligned bounding box using edge coordinates. */
export interface DiagramInflatedBox {
    Left: number;
    Right: number;
    Top: number;
    Bottom: number;
}

/** Measured node size lookup interface accepted by shared obstacle & layout helpers. */
export interface DiagramNodeSizeLookup {
    Get(nodeID: string): DiagramSize | undefined;
}

/** Default corner rounding radius (px) for Visio/Lucidchart-style orthogonal connector elbows. */
export const DEFAULT_ORTHOGONAL_RADIUS = 10;
/** Default minimum straight stub length (px) leaving a port before the first 90-degree bend. */
export const DEFAULT_ORTHOGONAL_OFFSET = 22;
/** Default clearance margin (px) inflated around sibling cards so routed wires breathe cleanly. */
export const DEFAULT_ORTHOGONAL_CLEARANCE = 16;
/** Default card width (px) used when a node omits an explicit positive width. */
export const DEFAULT_ROUTE_NODE_WIDTH = 240;
/** Default card height (px) used when a node omits an explicit positive height. */
export const DEFAULT_ROUTE_NODE_HEIGHT = 100;
/** Minimum stub distance (px) enforced when a caller requests a custom positive offset. */
const MIN_REQUESTED_OFFSET_PX = 12;
/** Minimum sibling obstacle clearance (px) enforced around cards. */
const MIN_CLEARANCE_PX = 8;
/** Endpoint proximity tolerance (px) used to identify the source and target cards among obstacles. */
const ENDPOINT_TOLERANCE_PX = 8;
/** Minimum gap (px) kept between a shortened stub and a real adjacent sibling card border. */
const REAL_OBSTACLE_STUB_GAP_PX = 2;
/** Grid coordinate deduplication tolerance (px) for Hanan visibility grid lines. */
const COORD_EPSILON_PX = 0.75;
/** Turn cost penalty (px-equivalent) discouraging zig-zag staircases in A* orthogonal search. */
const BEND_PENALTY_COST = 56;
/** Per-axis Hanan visibility grid coordinate limit keeping interactive routing sub-millisecond. */
const MAX_GRID_COORDS = 64;
/** Bounded A* node expansion budget per connector before falling back to perimeter routing. */
const MAX_ASTAR_EXPANSIONS = 2400;
/** Outer perimeter channel offset (px) added beyond all obstacles so wrap-around corridors always exist. */
const OUTER_CORRIDOR_PADDING_PX = 24;
/** Default edge label pill height (px) used during label overlap scoring. */
const DEFAULT_LABEL_PILL_HEIGHT_PX = 28;
/** Default fallback half-width (px) for an unmeasured edge label pill. */
const DEFAULT_MIN_HALF_LABEL_WIDTH_PX = 24;
/** Spatial corridor margin (px) around endpoints used to prune irrelevant distant obstacles. */
const CORRIDOR_PRUNE_MARGIN_PX = 220;
/** Minimum Bézier control handle length (px) so short curved connectors remain smooth. */
const MIN_CURVE_HANDLE_PX = 36;
/** Maximum Bézier control handle length (px) capping curvature on very long edges. */
const MAX_CURVE_HANDLE_PX = 180;
/** Minimum horizontal/vertical stub length (px) inside fallback perimeter routes. */
const FALLBACK_PERIMETER_PAD_PX = 48;

type ConcreteSide = Exclude<DiagramSide, 'auto'>;
type StepDir = 0 | 1 | 2 | 3 | 4; // 0 = none, 1 = +X, 2 = -X, 3 = +Y, 4 = -Y

interface PreparedObstacle {
    Real: DiagramInflatedBox;
    Inflated: DiagramInflatedBox;
    IsEndpoint: boolean;
}

interface SearchQueueNode {
    Key: number;
    Xi: number;
    Yi: number;
    Dir: StepDir;
    F: number;
}

function round2(n: number): number {
    return Math.round(n * 100) / 100;
}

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

function sideToStepDir(side: ConcreteSide): StepDir {
    switch (side) {
        case 'right': return 1;
        case 'left': return 2;
        case 'bottom': return 3;
        case 'top': return 4;
    }
}

function resolveSide(side: DiagramSide, from: DiagramPoint, to: DiagramPoint, isSource: boolean): ConcreteSide {
    if (side !== 'auto') return side;
    const dx = to.X - from.X;
    const dy = to.Y - from.Y;
    if (Math.abs(dx) >= Math.abs(dy)) {
        return isSource ? (dx >= 0 ? 'right' : 'left') : (dx >= 0 ? 'left' : 'right');
    }
    return isSource ? (dy >= 0 ? 'bottom' : 'top') : (dy >= 0 ? 'top' : 'bottom');
}

function stepOut(point: DiagramPoint, side: ConcreteSide, offset: number): DiagramPoint {
    switch (side) {
        case 'right': return { X: point.X + offset, Y: point.Y };
        case 'left': return { X: point.X - offset, Y: point.Y };
        case 'bottom': return { X: point.X, Y: point.Y + offset };
        case 'top': return { X: point.X, Y: point.Y - offset };
    }
}

function rectToBox(rect: DiagramRect, pad: number): DiagramInflatedBox {
    return {
        Left: rect.X - pad,
        Right: rect.X + rect.Width + pad,
        Top: rect.Y - pad,
        Bottom: rect.Y + rect.Height + pad,
    };
}

function pointNearRect(p: DiagramPoint, r: DiagramRect, tol: number): boolean {
    return p.X >= r.X - tol && p.X <= r.X + r.Width + tol && p.Y >= r.Y - tol && p.Y <= r.Y + r.Height + tol;
}

function pointStrictlyInsideBox(pt: DiagramPoint, box: DiagramInflatedBox): boolean {
    return pt.X > box.Left + 0.5 && pt.X < box.Right - 0.5 && pt.Y > box.Top + 0.5 && pt.Y < box.Bottom - 0.5;
}

/**
 * Clamps ONLY the inflated clearance margin away from `pt`, never shrinking past
 * the real card boundary so segments cannot cut through real sibling cards.
 */
function clampMarginAwayFromPoint(
    inflated: DiagramInflatedBox,
    real: DiagramInflatedBox,
    pt: DiagramPoint,
): DiagramInflatedBox {
    if (!pointStrictlyInsideBox(pt, inflated)) return inflated;
    const clamped: DiagramInflatedBox = { ...inflated };
    const distLeft = pt.X - inflated.Left;
    const distRight = inflated.Right - pt.X;
    const distTop = pt.Y - inflated.Top;
    const distBottom = inflated.Bottom - pt.Y;
    const minDist = Math.min(distLeft, distRight, distTop, distBottom);

    if (minDist === distLeft) clamped.Left = Math.min(real.Left, pt.X + 0.5);
    else if (minDist === distRight) clamped.Right = Math.max(real.Right, pt.X - 0.5);
    else if (minDist === distTop) clamped.Top = Math.min(real.Top, pt.Y + 0.5);
    else clamped.Bottom = Math.max(real.Bottom, pt.Y - 0.5);
    return clamped;
}

/**
 * Returns true if the axis-aligned segment `(a, b)` enters the strict interior of `box`.
 * Grazing the outer perimeter (`Left`, `Right`, `Top`, `Bottom`) is allowed so corridors
 * hug inflated obstacle perimeters cleanly.
 */
export function SegmentIntersectsRect(a: DiagramPoint, b: DiagramPoint, box: DiagramInflatedBox): boolean {
    const eps = 0.5;
    if (Math.abs(a.Y - b.Y) < eps) {
        const y = a.Y;
        if (y <= box.Top + eps || y >= box.Bottom - eps) return false;
        return Math.max(a.X, b.X) > box.Left + eps && Math.min(a.X, b.X) < box.Right - eps;
    }
    if (Math.abs(a.X - b.X) < eps) {
        const x = a.X;
        if (x <= box.Left + eps || x >= box.Right - eps) return false;
        return Math.max(a.Y, b.Y) > box.Top + eps && Math.min(a.Y, b.Y) < box.Bottom - eps;
    }
    return false;
}

function segmentBlocked(a: DiagramPoint, b: DiagramPoint, boxes: readonly DiagramInflatedBox[]): boolean {
    for (let i = 0; i < boxes.length; i++) {
        if (SegmentIntersectsRect(a, b, boxes[i]!)) return true;
    }
    return false;
}

function findNearestCoordIndex(coords: readonly number[], target: number): number {
    let best = 0;
    let bestDiff = Math.abs(coords[0]! - target);
    for (let i = 1; i < coords.length; i++) {
        const diff = Math.abs(coords[i]! - target);
        if (diff < bestDiff) {
            bestDiff = diff;
            best = i;
        }
    }
    return best;
}

function dedupeSortedCoords(values: readonly number[], limit: number, pinned: readonly number[]): number[] {
    const sorted = [...values, ...pinned].filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
    const unique: number[] = [];
    for (const v of sorted) {
        const prev = unique[unique.length - 1];
        if (prev === undefined || Math.abs(v - prev) > COORD_EPSILON_PX) {
            unique.push(v);
        }
    }
    if (unique.length <= limit) return unique;

    const kept = new Set<number>();
    for (const pin of pinned) {
        if (Number.isFinite(pin)) {
            kept.add(unique[findNearestCoordIndex(unique, pin)]!);
        }
    }
    const step = (unique.length - 1) / Math.max(1, limit - kept.size - 1);
    for (let i = 0; i < unique.length && kept.size < limit; i++) {
        kept.add(unique[Math.min(unique.length - 1, Math.round(i * step))]!);
    }
    return [...kept].sort((a, b) => a - b);
}

function simplifyPolyline(raw: readonly DiagramPoint[]): DiagramPoint[] {
    const deduped: DiagramPoint[] = [];
    for (const pt of raw) {
        const prev = deduped[deduped.length - 1];
        if (!prev || Math.abs(prev.X - pt.X) > 0.25 || Math.abs(prev.Y - pt.Y) > 0.25) {
            deduped.push({ X: round2(pt.X), Y: round2(pt.Y) });
        }
    }
    if (deduped.length <= 2) return deduped;

    const out: DiagramPoint[] = [deduped[0]!];
    for (let i = 1; i < deduped.length - 1; i++) {
        const prev = out[out.length - 1]!;
        const curr = deduped[i]!;
        const next = deduped[i + 1]!;
        const sameX = Math.abs(prev.X - curr.X) < 0.5 && Math.abs(curr.X - next.X) < 0.5;
        const sameY = Math.abs(prev.Y - curr.Y) < 0.5 && Math.abs(curr.Y - next.Y) < 0.5;
        if (!sameX && !sameY) {
            out.push(curr);
        }
    }
    out.push(deduped[deduped.length - 1]!);
    return out;
}

function computeFacingGap(
    source: DiagramPoint,
    srcSide: ConcreteSide,
    target: DiagramPoint,
    tgtSide: ConcreteSide,
): number | null {
    if (srcSide === 'right' && tgtSide === 'left' && target.X > source.X) return target.X - source.X;
    if (srcSide === 'left' && tgtSide === 'right' && source.X > target.X) return source.X - target.X;
    if (srcSide === 'bottom' && tgtSide === 'top' && target.Y > source.Y) return target.Y - source.Y;
    if (srcSide === 'top' && tgtSide === 'bottom' && source.Y > target.Y) return source.Y - target.Y;
    return null;
}

/**
 * Shortens an exit stub if any real (un-inflated) sibling obstacle sits closer than
 * `requestedOffset` directly in front of the port along `side`, preventing `s1`/`t1`
 * from landing inside an adjacent card's real rectangle.
 */
function shortenStubForRealObstacles(
    port: DiagramPoint,
    side: ConcreteSide,
    initialOffset: number,
    obstacles: readonly DiagramObstacleRect[],
    source: DiagramPoint,
    target: DiagramPoint,
): number {
    let offset = initialOffset;
    for (const rect of obstacles) {
        if (rect.Width <= 0 || rect.Height <= 0) continue;
        if (pointNearRect(source, rect, ENDPOINT_TOLERANCE_PX) || pointNearRect(target, rect, ENDPOINT_TOLERANCE_PX)) {
            continue;
        }
        const gap = forwardGapToRect(port, side, rect);
        if (gap !== null && gap < offset + REAL_OBSTACLE_STUB_GAP_PX) {
            const safeGap = gap <= REAL_OBSTACLE_STUB_GAP_PX ? 0 : Math.min(gap - REAL_OBSTACLE_STUB_GAP_PX, gap * 0.5);
            offset = Math.max(0, Math.min(offset, round2(safeGap)));
        }
    }
    return offset;
}

function forwardGapToRect(port: DiagramPoint, side: ConcreteSide, rect: DiagramRect): number | null {
    const right = rect.X + rect.Width;
    const bottom = rect.Y + rect.Height;
    if (side === 'right' && port.Y >= rect.Y - 1 && port.Y <= bottom + 1 && rect.X >= port.X - 1) {
        return Math.max(0, rect.X - port.X);
    }
    if (side === 'left' && port.Y >= rect.Y - 1 && port.Y <= bottom + 1 && right <= port.X + 1) {
        return Math.max(0, port.X - right);
    }
    if (side === 'bottom' && port.X >= rect.X - 1 && port.X <= right + 1 && rect.Y >= port.Y - 1) {
        return Math.max(0, rect.Y - port.Y);
    }
    if (side === 'top' && port.X >= rect.X - 1 && port.X <= right + 1 && bottom <= port.Y + 1) {
        return Math.max(0, port.Y - bottom);
    }
    return null;
}

function prepareObstacles(
    obstacles: readonly DiagramObstacleRect[],
    source: DiagramPoint,
    target: DiagramPoint,
    s1: DiagramPoint,
    t1: DiagramPoint,
    clearance: number,
    minEndpointOffset: number,
): PreparedObstacle[] {
    const endpointClearance = Math.min(clearance, Math.max(0, minEndpointOffset - 1));
    const corridorMinX = Math.min(source.X, target.X, s1.X, t1.X) - CORRIDOR_PRUNE_MARGIN_PX;
    const corridorMaxX = Math.max(source.X, target.X, s1.X, t1.X) + CORRIDOR_PRUNE_MARGIN_PX;
    const corridorMinY = Math.min(source.Y, target.Y, s1.Y, t1.Y) - CORRIDOR_PRUNE_MARGIN_PX;
    const corridorMaxY = Math.max(source.Y, target.Y, s1.Y, t1.Y) + CORRIDOR_PRUNE_MARGIN_PX;

    const prepared: PreparedObstacle[] = [];
    for (const rect of obstacles) {
        if (rect.Width <= 0 || rect.Height <= 0) continue;
        const isEndpoint = pointNearRect(source, rect, ENDPOINT_TOLERANCE_PX) || pointNearRect(target, rect, ENDPOINT_TOLERANCE_PX);
        if (
            !isEndpoint &&
            (rect.X + rect.Width < corridorMinX ||
                rect.X > corridorMaxX ||
                rect.Y + rect.Height < corridorMinY ||
                rect.Y > corridorMaxY)
        ) {
            continue;
        }
        const real = rectToBox(rect, 0);
        let inflated = rectToBox(rect, isEndpoint ? endpointClearance : clearance);
        inflated = clampMarginAwayFromPoint(inflated, real, s1);
        inflated = clampMarginAwayFromPoint(inflated, real, t1);
        prepared.push({ Real: real, Inflated: inflated, IsEndpoint: isEndpoint });
    }
    return prepared;
}

function buildHananAxes(
    s1: DiagramPoint,
    t1: DiagramPoint,
    boxes: readonly DiagramInflatedBox[],
    fanOutBusOffset?: number,
    srcSide?: ConcreteSide,
): { Xs: number[]; Ys: number[] } {
    const rawXs: number[] = [s1.X, t1.X, (s1.X + t1.X) / 2];
    const rawYs: number[] = [s1.Y, t1.Y, (s1.Y + t1.Y) / 2];
    const pinnedXs: number[] = [s1.X, t1.X];
    const pinnedYs: number[] = [s1.Y, t1.Y];

    if (typeof fanOutBusOffset === 'number' && Number.isFinite(fanOutBusOffset) && srcSide) {
        if (srcSide === 'right' || srcSide === 'left') {
            rawXs.push(fanOutBusOffset);
            pinnedXs.push(fanOutBusOffset);
        } else {
            rawYs.push(fanOutBusOffset);
            pinnedYs.push(fanOutBusOffset);
        }
    }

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
    rawXs.push(minX - OUTER_CORRIDOR_PADDING_PX, maxX + OUTER_CORRIDOR_PADDING_PX);
    rawYs.push(minY - OUTER_CORRIDOR_PADDING_PX, maxY + OUTER_CORRIDOR_PADDING_PX);

    return {
        Xs: dedupeSortedCoords(rawXs, MAX_GRID_COORDS, pinnedXs),
        Ys: dedupeSortedCoords(rawYs, MAX_GRID_COORDS, pinnedYs),
    };
}

function searchOrthogonalGrid(
    s1: DiagramPoint,
    t1: DiagramPoint,
    srcSide: ConcreteSide,
    tgtSide: ConcreteSide,
    boxes: readonly DiagramInflatedBox[],
    fanOutBusOffset?: number,
): DiagramPoint[] | null {
    const { Xs: xs, Ys: ys } = buildHananAxes(s1, t1, boxes, fanOutBusOffset, srcSide);
    const nx = xs.length;
    const ny = ys.length;
    const startXi = findNearestCoordIndex(xs, s1.X);
    const startYi = findNearestCoordIndex(ys, s1.Y);
    const goalXi = findNearestCoordIndex(xs, t1.X);
    const goalYi = findNearestCoordIndex(ys, t1.Y);

    if (startXi === goalXi && startYi === goalYi) {
        return [s1, t1];
    }

    const startDir = sideToStepDir(srcSide);
    const forbiddenGoalDir = sideToStepDir(tgtSide);
    const preferredGoalDir = oppositeDir(forbiddenGoalDir);
    const isHorizFlow = srcSide === 'right' || srcSide === 'left';
    const stateKey = (xi: number, yi: number, dir: StepDir): number => (yi * nx + xi) * 5 + dir;
    const heuristic = (xi: number, yi: number): number =>
        Math.abs(xs[xi]! - xs[goalXi]!) + Math.abs(ys[yi]! - ys[goalYi]!);

    const gScore = new Map<number, number>();
    const cameFrom = new Map<number, number>();
    const closed = new Set<number>();
    const open = new RoutingMinHeap<SearchQueueNode>((a, b) => a.F - b.F);

    const startKey = stateKey(startXi, startYi, startDir);
    gScore.set(startKey, 0);
    open.Push({ Key: startKey, Xi: startXi, Yi: startYi, Dir: startDir, F: heuristic(startXi, startYi) });

    const dirs: ReadonlyArray<readonly [number, number, StepDir]> = [
        [1, 0, 1],
        [-1, 0, 2],
        [0, 1, 3],
        [0, -1, 4],
    ];

    let expansions = 0;
    let goalKey: number | null = null;

    while (open.Size > 0 && expansions < MAX_ASTAR_EXPANSIONS) {
        const current = open.Pop()!;
        if (closed.has(current.Key)) continue;
        closed.add(current.Key);
        expansions++;

        if (current.Xi === goalXi && current.Yi === goalYi) {
            goalKey = current.Key;
            break;
        }

        const curG = gScore.get(current.Key) ?? Number.POSITIVE_INFINITY;
        const curPt: DiagramPoint = { X: xs[current.Xi]!, Y: ys[current.Yi]! };

        for (const [dx, dy, nextDir] of dirs) {
            if (isOppositeDir(current.Dir, nextDir)) continue;
            const nXi = current.Xi + dx;
            const nYi = current.Yi + dy;
            if (nXi < 0 || nXi >= nx || nYi < 0 || nYi >= ny) continue;
            if (nXi === goalXi && nYi === goalYi && nextDir === forbiddenGoalDir) continue;

            const nKey = stateKey(nXi, nYi, nextDir);
            if (closed.has(nKey)) continue;

            const nextPt: DiagramPoint = { X: xs[nXi]!, Y: ys[nYi]! };
            if (segmentBlocked(curPt, nextPt, boxes)) continue;

            const dist = Math.abs(nextPt.X - curPt.X) + Math.abs(nextPt.Y - curPt.Y);
            const bend = current.Dir !== 0 && current.Dir !== nextDir ? BEND_PENALTY_COST : 0;
            const finalBend = nXi === goalXi && nYi === goalYi && nextDir !== preferredGoalDir ? BEND_PENALTY_COST : 0;
            const branchTie = computeBranchTieBreak(isHorizFlow, nextDir, curPt, s1, t1, dist);
            const tentativeG = curG + dist + bend + finalBend + branchTie;

            if (tentativeG < (gScore.get(nKey) ?? Number.POSITIVE_INFINITY)) {
                gScore.set(nKey, tentativeG);
                cameFrom.set(nKey, current.Key);
                open.Push({ Key: nKey, Xi: nXi, Yi: nYi, Dir: nextDir, F: tentativeG + heuristic(nXi, nYi) });
            }
        }
    }

    return goalKey === null ? null : reconstructGridPath(goalKey, cameFrom, xs, ys, nx);
}

function computeBranchTieBreak(
    isHorizFlow: boolean,
    nextDir: StepDir,
    curPt: DiagramPoint,
    s1: DiagramPoint,
    t1: DiagramPoint,
    dist: number,
): number {
    if (isHorizFlow && (nextDir === 1 || nextDir === 2) && Math.abs(curPt.Y - s1.Y) < 1 && Math.abs(s1.Y - t1.Y) > 1) {
        return dist * 0.01;
    }
    if (!isHorizFlow && (nextDir === 3 || nextDir === 4) && Math.abs(curPt.X - s1.X) < 1 && Math.abs(s1.X - t1.X) > 1) {
        return dist * 0.01;
    }
    return 0;
}

function reconstructGridPath(
    goalKey: number,
    cameFrom: ReadonlyMap<number, number>,
    xs: readonly number[],
    ys: readonly number[],
    nx: number,
): DiagramPoint[] {
    const path: DiagramPoint[] = [];
    let trace: number | undefined = goalKey;
    while (trace !== undefined) {
        const cell = Math.floor(trace / 5);
        path.push({ X: xs[cell % nx]!, Y: ys[Math.floor(cell / nx)]! });
        trace = cameFrom.get(trace);
    }
    path.reverse();
    return path;
}

function fallbackOrthogonalRoute(
    src: DiagramPoint,
    s1: DiagramPoint,
    t1: DiagramPoint,
    tgt: DiagramPoint,
    srcSide: ConcreteSide,
    tgtSide: ConcreteSide,
    boxes: readonly DiagramInflatedBox[],
): DiagramPoint[] {
    const isSrcHoriz = srcSide === 'left' || srcSide === 'right';
    const isTgtHoriz = tgtSide === 'left' || tgtSide === 'right';

    let minTop = Math.min(s1.Y, t1.Y) - FALLBACK_PERIMETER_PAD_PX;
    let maxBottom = Math.max(s1.Y, t1.Y) + FALLBACK_PERIMETER_PAD_PX;
    let minLeft = Math.min(s1.X, t1.X) - FALLBACK_PERIMETER_PAD_PX;
    let maxRight = Math.max(s1.X, t1.X) + FALLBACK_PERIMETER_PAD_PX;
    for (const b of boxes) {
        minTop = Math.min(minTop, b.Top);
        maxBottom = Math.max(maxBottom, b.Bottom);
        minLeft = Math.min(minLeft, b.Left);
        maxRight = Math.max(maxRight, b.Right);
    }

    const candidates: DiagramPoint[][] = [];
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

    return pickBestFallbackCandidate(candidates, boxes);
}

function pickBestFallbackCandidate(
    candidates: readonly DiagramPoint[][],
    boxes: readonly DiagramInflatedBox[],
): DiagramPoint[] {
    let best = candidates[0]!;
    let bestHits = countInteriorHits(best, boxes);
    let bestLen = polylineLength(best);
    for (let i = 1; i < candidates.length; i++) {
        const cand = candidates[i]!;
        const hits = countInteriorHits(cand, boxes);
        const len = polylineLength(cand);
        if (hits < bestHits || (hits === bestHits && len < bestLen)) {
            best = cand;
            bestHits = hits;
            bestLen = len;
        }
    }
    return best;
}

function countInteriorHits(pts: readonly DiagramPoint[], boxes: readonly DiagramInflatedBox[]): number {
    let hits = 0;
    for (let i = 1; i < pts.length - 2; i++) {
        for (let j = 0; j < boxes.length; j++) {
            if (SegmentIntersectsRect(pts[i]!, pts[i + 1]!, boxes[j]!)) hits++;
        }
    }
    return hits;
}

function countRealObstacleCollisions(pts: readonly DiagramPoint[], realBoxes: readonly DiagramInflatedBox[]): number {
    let hits = 0;
    for (let i = 0; i < pts.length - 1; i++) {
        for (let j = 0; j < realBoxes.length; j++) {
            if (SegmentIntersectsRect(pts[i]!, pts[i + 1]!, realBoxes[j]!)) hits++;
        }
    }
    return hits;
}

function polylineLength(pts: readonly DiagramPoint[]): number {
    let len = 0;
    for (let i = 0; i < pts.length - 1; i++) {
        len += Math.hypot(pts[i + 1]!.X - pts[i]!.X, pts[i + 1]!.Y - pts[i]!.Y);
    }
    return len;
}

/**
 * Emits a crisp SVG path string with quadratic Bézier rounded elbows at each 90-degree bend.
 */
export function BuildRoundedOrthogonalPath(points: readonly DiagramPoint[], radius: number): string {
    if (points.length === 0) return '';
    if (points.length === 1) return `M ${points[0]!.X} ${points[0]!.Y}`;
    if (points.length === 2) {
        const p0 = points[0]!;
        const p1 = points[1]!;
        const endX = Math.abs(p1.Y - p0.Y) < 0.01 ? p1.X : p1.X + 0.01;
        const endY = Math.abs(p1.X - p0.X) < 0.01 ? p1.Y : p1.Y + 0.01;
        return `M ${p0.X} ${p0.Y} L ${endX} ${endY}`;
    }

    let d = `M ${points[0]!.X} ${points[0]!.Y}`;
    const rMax = Math.max(0, radius);

    for (let i = 1; i < points.length - 1; i++) {
        const prev = points[i - 1]!;
        const curr = points[i]!;
        const next = points[i + 1]!;
        const len1 = Math.hypot(curr.X - prev.X, curr.Y - prev.Y);
        const len2 = Math.hypot(next.X - curr.X, next.Y - curr.Y);
        const r = Math.min(rMax, len1 * 0.45, len2 * 0.45);
        if (r < 0.5 || len1 < 0.5 || len2 < 0.5) {
            d += ` L ${curr.X} ${curr.Y}`;
            continue;
        }
        const enterX = curr.X - ((curr.X - prev.X) / len1) * r;
        const enterY = curr.Y - ((curr.Y - prev.Y) / len1) * r;
        const exitX = curr.X + ((next.X - curr.X) / len2) * r;
        const exitY = curr.Y + ((next.Y - curr.Y) / len2) * r;
        d += ` L ${round2(enterX)} ${round2(enterY)} Q ${round2(curr.X)} ${round2(curr.Y)} ${round2(exitX)} ${round2(exitY)}`;
    }

    const last = points[points.length - 1]!;
    return `${d} L ${round2(last.X)} ${round2(last.Y)}`;
}

function rectsOverlap(a: DiagramRect, b: DiagramInflatedBox): boolean {
    return a.X + a.Width > b.Left && a.X < b.Right && a.Y + a.Height > b.Top && a.Y < b.Bottom;
}

function computePointsBounds(points: readonly DiagramPoint[], labelRect: DiagramRect): DiagramBounds {
    let minX = labelRect.X;
    let minY = labelRect.Y;
    let maxX = labelRect.X + labelRect.Width;
    let maxY = labelRect.Y + labelRect.Height;
    for (const p of points) {
        minX = Math.min(minX, p.X);
        minY = Math.min(minY, p.Y);
        maxX = Math.max(maxX, p.X);
        maxY = Math.max(maxY, p.Y);
    }
    return {
        MinX: minX,
        MinY: minY,
        MaxX: maxX,
        MaxY: maxY,
        Width: Math.max(1, maxX - minX),
        Height: Math.max(1, maxY - minY),
    };
}

/**
 * Selects the clearest unobstructed segment anchor for an edge label pill,
 * checking both node obstacle boxes and previously placed sibling label rects.
 */
export function SelectDiagramLabelAnchor(
    points: readonly DiagramPoint[],
    obstacleBoxes: readonly DiagramInflatedBox[],
    labelWidth: number = 0,
    labelHeight: number = DEFAULT_LABEL_PILL_HEIGHT_PX,
    occupiedLabels: readonly DiagramRect[] = [],
    realObstacleBoxes?: readonly DiagramInflatedBox[],
): { Position: number; Point: DiagramPoint; Rect: DiagramRect; Overlaps: boolean } {
    const halfW = Math.max(DEFAULT_MIN_HALF_LABEL_WIDTH_PX, labelWidth / 2);
    const halfH = Math.max(10, labelHeight / 2);
    const makeRect = (pt: DiagramPoint): DiagramRect => ({
        X: round2(pt.X - halfW),
        Y: round2(pt.Y - halfH),
        Width: round2(halfW * 2),
        Height: round2(halfH * 2),
    });

    if (points.length < 2) {
        const pt = points[0] ?? { X: 0, Y: 0 };
        return { Position: 0.5, Point: pt, Rect: makeRect(pt), Overlaps: false };
    }

    const segLens: number[] = [];
    let totalLen = 0;
    for (let i = 0; i < points.length - 1; i++) {
        const len = Math.hypot(points[i + 1]!.X - points[i]!.X, points[i + 1]!.Y - points[i]!.Y);
        segLens.push(len);
        totalLen += len;
    }
    if (totalLen < 1) {
        const pt = points[0]!;
        return { Position: 0.5, Point: pt, Rect: makeRect(pt), Overlaps: false };
    }

    const occupiedBoxes = occupiedLabels.map((r) => rectToBox(r, 4));
    const segmentCheckBoxes = realObstacleBoxes ?? obstacleBoxes;
    const baseSampleFractions = [0.5, 0.35, 0.65, 0.22, 0.78, 0.14, 0.86];

    let bestScore = -1;
    let bestPos = 0.5;
    let bestPoint: DiagramPoint = {
        X: (points[0]!.X + points[points.length - 1]!.X) / 2,
        Y: (points[0]!.Y + points[points.length - 1]!.Y) / 2,
    };
    let bestOverlaps = false;

    let acc = 0;
    for (let i = 0; i < segLens.length; i++) {
        const len = segLens[i]!;
        const a = points[i]!;
        const b = points[i + 1]!;
        const isHoriz = Math.abs(a.Y - b.Y) < 1;
        const isVert = Math.abs(a.X - b.X) < 1;
        const isInterior = segLens.length <= 2 || (i > 0 && i < segLens.length - 1);
        const segBlocked = segmentBlocked(a, b, segmentCheckBoxes);
        const sampleFractions = collectLabelSampleFractions(
            a,
            b,
            isHoriz,
            isVert,
            halfW,
            halfH,
            occupiedBoxes,
            baseSampleFractions,
        );

        for (const frac of sampleFractions) {
            const pt: DiagramPoint = { X: round2(a.X + (b.X - a.X) * frac), Y: round2(a.Y + (b.Y - a.Y) * frac) };
            const pillRect = makeRect(pt);
            const hitsObstacle = obstacleBoxes.some((box) => rectsOverlap(pillRect, box));
            const hitsLabel = occupiedBoxes.some((box) => rectsOverlap(pillRect, box));

            let score = len;
            if (isHoriz) score *= 1.8;
            if (isInterior) score *= 1.1;
            if (labelWidth > 0 && isHoriz && len >= labelWidth + 16) score *= 1.5;
            if (Math.abs(frac - 0.5) < 0.01) score *= 1.08;
            if (hitsLabel) score *= 0.15;
            if (hitsObstacle) score *= 0.2;
            if (segBlocked) score *= 0.08;

            if (score > bestScore) {
                bestScore = score;
                bestPos = Math.max(0.14, Math.min(0.86, (acc + len * frac) / totalLen));
                bestPoint = pt;
                bestOverlaps = hitsObstacle || hitsLabel;
            }
        }
        acc += len;
    }

    return { Position: round2(bestPos), Point: bestPoint, Rect: makeRect(bestPoint), Overlaps: bestOverlaps };
}

function collectLabelSampleFractions(
    a: DiagramPoint,
    b: DiagramPoint,
    isHoriz: boolean,
    isVert: boolean,
    halfW: number,
    halfH: number,
    occupiedBoxes: readonly DiagramInflatedBox[],
    baseFractions: readonly number[],
): number[] {
    if (occupiedBoxes.length === 0) return [...baseFractions];
    const fractions = [...baseFractions];
    if (isHoriz && Math.abs(b.X - a.X) > 1) {
        const dx = b.X - a.X;
        for (const box of occupiedBoxes) {
            for (const targetX of [box.Left - halfW - 4, box.Right + halfW + 4]) {
                const f = (targetX - a.X) / dx;
                if (f >= 0.08 && f <= 0.92) fractions.push(f);
            }
        }
    } else if (isVert && Math.abs(b.Y - a.Y) > 1) {
        const dy = b.Y - a.Y;
        for (const box of occupiedBoxes) {
            for (const targetY of [box.Top - halfH - 4, box.Bottom + halfH + 4]) {
                const f = (targetY - a.Y) / dy;
                if (f >= 0.08 && f <= 0.92) fractions.push(f);
            }
        }
    }
    return fractions;
}

function buildCandidates(points: readonly DiagramPoint[]): DiagramPoint[] {
    const candidates: DiagramPoint[] = [];
    for (let i = 0; i < points.length - 1; i++) {
        candidates.push({
            X: round2((points[i]!.X + points[i + 1]!.X) / 2),
            Y: round2((points[i]!.Y + points[i + 1]!.Y) / 2),
        });
    }
    return candidates;
}

/**
 * Computes a Visio/Lucidchart-style obstacle-avoiding orthogonal route with
 * rounded corners, tight-port stub shortening, and collision-free label placement.
 */
export function ComputeOrthogonalRoute(request: DiagramRouteRequest): DiagramRouteResult {
    const radius = request.Radius ?? DEFAULT_ORTHOGONAL_RADIUS;
    const requestedOffset = Math.max(MIN_REQUESTED_OFFSET_PX, request.Offset ?? DEFAULT_ORTHOGONAL_OFFSET);
    const clearance = Math.max(MIN_CLEARANCE_PX, request.Clearance ?? DEFAULT_ORTHOGONAL_CLEARANCE);

    const srcSide = resolveSide(request.SourceSide, request.Source, request.Target, true);
    const tgtSide = resolveSide(request.TargetSide, request.Source, request.Target, false);

    let baseOffset = requestedOffset;
    const facingGap = computeFacingGap(request.Source, srcSide, request.Target, tgtSide);
    if (facingGap !== null && facingGap < requestedOffset * 2) {
        baseOffset = Math.max(0, Math.min(facingGap * 0.45, Math.floor(facingGap / 2) - 1));
    }

    const srcOffset = shortenStubForRealObstacles(
        request.Source,
        srcSide,
        baseOffset,
        request.Obstacles,
        request.Source,
        request.Target,
    );
    const tgtOffset = shortenStubForRealObstacles(
        request.Target,
        tgtSide,
        baseOffset,
        request.Obstacles,
        request.Source,
        request.Target,
    );

    const s1 = stepOut(request.Source, srcSide, srcOffset);
    const t1 = stepOut(request.Target, tgtSide, tgtOffset);
    const prepared = prepareObstacles(
        request.Obstacles,
        request.Source,
        request.Target,
        s1,
        t1,
        clearance,
        Math.min(srcOffset, tgtOffset),
    );
    const inflatedBoxes = prepared.map((p) => p.Inflated);
    const realBoxes = prepared.map((p) => p.Real);

    const rawPoints = routeThroughWaypointsOrGrid(request, s1, t1, srcSide, tgtSide, inflatedBoxes);
    const points = simplifyPolyline(rawPoints);
    const pathD = BuildRoundedOrthogonalPath(points, radius);
    const label = SelectDiagramLabelAnchor(
        points,
        inflatedBoxes,
        request.LabelWidth ?? 0,
        request.LabelHeight ?? DEFAULT_LABEL_PILL_HEIGHT_PX,
        request.OccupiedLabelRects ?? [],
        realBoxes,
    );

    const degraded = countRealObstacleCollisions(points, realBoxes) > 0;
    return {
        PathD: pathD,
        Points: points,
        SecondPoint: points[1] ?? request.Target,
        PenultimatePoint: points[points.length - 2] ?? request.Source,
        Candidates: buildCandidates(points),
        LabelPosition: label.Position,
        LabelPoint: label.Point,
        LabelRect: label.Rect,
        LabelOverlapsObstacle: label.Overlaps,
        Degraded: degraded,
        Bounds: computePointsBounds(points, label.Rect),
    };
}

function routeThroughWaypointsOrGrid(
    request: DiagramRouteRequest,
    s1: DiagramPoint,
    t1: DiagramPoint,
    srcSide: ConcreteSide,
    tgtSide: ConcreteSide,
    inflatedBoxes: readonly DiagramInflatedBox[],
): DiagramPoint[] {
    if (request.Waypoints && request.Waypoints.length > 0) {
        const pts: DiagramPoint[] = [request.Source, s1];
        let prev = s1;
        for (const wp of request.Waypoints) {
            pts.push({ X: wp.X, Y: prev.Y }, wp);
            prev = wp;
        }
        pts.push({ X: t1.X, Y: prev.Y }, t1, request.Target);
        return pts;
    }

    const searched = searchOrthogonalGrid(s1, t1, srcSide, tgtSide, inflatedBoxes, request.FanOutBusOffset);
    return searched
        ? [request.Source, s1, ...searched, t1, request.Target]
        : fallbackOrthogonalRoute(request.Source, s1, t1, request.Target, srcSide, tgtSide, inflatedBoxes);
}

/**
 * Computes a smooth tangent-aligned cubic Bézier connector between two ports.
 */
export function ComputeCurvedRoute(request: DiagramRouteRequest): DiagramRouteResult {
    const srcSide = resolveSide(request.SourceSide, request.Source, request.Target, true);
    const tgtSide = resolveSide(request.TargetSide, request.Source, request.Target, false);
    const dist = Math.hypot(request.Target.X - request.Source.X, request.Target.Y - request.Source.Y);
    const handleLen = Math.max(MIN_CURVE_HANDLE_PX, Math.min(MAX_CURVE_HANDLE_PX, dist * 0.42));

    const c1 = stepOut(request.Source, srcSide, handleLen);
    const c2 = stepOut(request.Target, tgtSide, handleLen);
    const pathD =
        `M ${round2(request.Source.X)} ${round2(request.Source.Y)} ` +
        `C ${round2(c1.X)} ${round2(c1.Y)}, ${round2(c2.X)} ${round2(c2.Y)}, ${round2(request.Target.X)} ${round2(request.Target.Y)}`;

    const midPoint: DiagramPoint = {
        X: round2(0.125 * request.Source.X + 0.375 * c1.X + 0.375 * c2.X + 0.125 * request.Target.X),
        Y: round2(0.125 * request.Source.Y + 0.375 * c1.Y + 0.375 * c2.Y + 0.125 * request.Target.Y),
    };
    const halfW = Math.max(DEFAULT_MIN_HALF_LABEL_WIDTH_PX, (request.LabelWidth ?? 0) / 2);
    const halfH = Math.max(10, (request.LabelHeight ?? DEFAULT_LABEL_PILL_HEIGHT_PX) / 2);
    const labelRect: DiagramRect = {
        X: round2(midPoint.X - halfW),
        Y: round2(midPoint.Y - halfH),
        Width: round2(halfW * 2),
        Height: round2(halfH * 2),
    };
    const points = [request.Source, midPoint, request.Target];
    return {
        PathD: pathD,
        Points: points,
        SecondPoint: c1,
        PenultimatePoint: c2,
        Candidates: [midPoint],
        LabelPosition: 0.5,
        LabelPoint: midPoint,
        LabelRect: labelRect,
        LabelOverlapsObstacle: false,
        Degraded: false,
        Bounds: computePointsBounds([request.Source, c1, c2, request.Target], labelRect),
    };
}

/**
 * Computes a direct straight-line (or waypoint polyline) connector between two ports.
 */
export function ComputeStraightRoute(request: DiagramRouteRequest): DiagramRouteResult {
    const raw: DiagramPoint[] = [request.Source, ...(request.Waypoints ?? []), request.Target];
    const points = raw.map((p) => ({ X: round2(p.X), Y: round2(p.Y) }));
    const pathD = points.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.X} ${p.Y}`).join(' ');
    const obstacleBoxes = request.Obstacles.map((o) => rectToBox(o, 0));
    const label = SelectDiagramLabelAnchor(
        points,
        obstacleBoxes,
        request.LabelWidth ?? 0,
        request.LabelHeight ?? DEFAULT_LABEL_PILL_HEIGHT_PX,
        request.OccupiedLabelRects ?? [],
    );

    return {
        PathD: pathD,
        Points: points,
        SecondPoint: points[1] ?? request.Target,
        PenultimatePoint: points[points.length - 2] ?? request.Source,
        Candidates: buildCandidates(points),
        LabelPosition: label.Position,
        LabelPoint: label.Point,
        LabelRect: label.Rect,
        LabelOverlapsObstacle: label.Overlaps,
        Degraded: false,
        Bounds: computePointsBounds(points, label.Rect),
    };
}

/**
 * Unified edge-routing dispatcher supporting `'orthogonal'`, `'curved'`, and `'straight'`.
 */
export function ComputeDiagramEdgeRoute(request: DiagramRouteRequest): DiagramRouteResult {
    const mode: DiagramEdgeRouting = request.Routing ?? 'orthogonal';
    if (mode === 'curved') return ComputeCurvedRoute(request);
    if (mode === 'straight') return ComputeStraightRoute(request);
    return ComputeOrthogonalRoute(request);
}

/**
 * Resolves a port's exact canvas coordinates along a node's rectangle, respecting
 * multi-port `offsetRatio` in `[0..1]` (default `0.5` center).
 */
export function ResolveDiagramPortPoint(
    rect: DiagramRect,
    side: DiagramSide,
    offsetRatio: number = 0.5,
): DiagramPoint {
    const t = Math.max(0.05, Math.min(0.95, Number.isFinite(offsetRatio) ? offsetRatio : 0.5));
    switch (side) {
        case 'left': return { X: rect.X, Y: round2(rect.Y + rect.Height * t) };
        case 'right': return { X: rect.X + rect.Width, Y: round2(rect.Y + rect.Height * t) };
        case 'top': return { X: round2(rect.X + rect.Width * t), Y: rect.Y };
        case 'bottom': return { X: round2(rect.X + rect.Width * t), Y: rect.Y + rect.Height };
        default: return { X: round2(rect.X + rect.Width / 2), Y: round2(rect.Y + rect.Height / 2) };
    }
}

/**
 * Builds authoritative obstacle rectangles for a list of diagram nodes using
 * measured DOM dimensions when available, falling back to node size and defaults.
 */
export function BuildDiagramObstacleRects(
    nodes: readonly Pick<DiagramNode, 'ID' | 'Position' | 'Size'>[],
    measuredSizes?: DiagramNodeSizeLookup,
    fallbackSize: DiagramSize = { Width: DEFAULT_ROUTE_NODE_WIDTH, Height: DEFAULT_ROUTE_NODE_HEIGHT },
): DiagramObstacleRect[] {
    return nodes.map((node) => {
        const measured = measuredSizes?.Get(node.ID);
        return {
            ID: node.ID,
            X: node.Position.X,
            Y: node.Position.Y,
            Width: measured?.Width ?? (node.Size.Width > 0 ? node.Size.Width : fallbackSize.Width),
            Height: measured?.Height ?? (node.Size.Height > 0 ? node.Size.Height : fallbackSize.Height),
        };
    });
}

/** Options controlling batch document route computation. */
export interface ComputeDiagramRoutesOptions {
    MeasuredSizes?: DiagramNodeSizeLookup;
    DefaultDirection?: DiagramLayoutDirection;
    DefaultRouting?: DiagramEdgeRouting;
    FallbackNodeSize?: DiagramSize;
    EstimateLabelSize?: (label: string | undefined) => DiagramSize;
    Radius?: number;
    Offset?: number;
    Clearance?: number;
}

/**
 * Resolves the concrete attachment side and port offset ratio for one endpoint of an edge.
 */
export function ResolveEdgeEndpointGeometry(
    node: DiagramNode,
    rect: DiagramRect,
    portID: string | undefined,
    explicitSide: DiagramSide | undefined,
    direction: 'output' | 'input',
    defaultFlowDirection: DiagramLayoutDirection,
): { Point: DiagramPoint; Side: DiagramSide } {
    const ports = node.Ports ?? [];
    const matchedPort = portID ? ports.find((p) => CanonicalDiagramKey(p.ID) === CanonicalDiagramKey(portID)) : undefined;
    const sameSidePorts = matchedPort
        ? ports.filter((p) => p.Direction === matchedPort.Direction && p.Side === matchedPort.Side)
        : [];
    const fallbackSide: DiagramSide =
        defaultFlowDirection === 'horizontal'
            ? (direction === 'output' ? 'right' : 'left')
            : (direction === 'output' ? 'bottom' : 'top');
    const side: DiagramSide = matchedPort?.Side ?? explicitSide ?? fallbackSide;

    let offsetRatio = matchedPort?.OffsetRatio;
    if (offsetRatio === undefined && matchedPort && sameSidePorts.length > 1) {
        const idx = sameSidePorts.findIndex((p) => CanonicalDiagramKey(p.ID) === CanonicalDiagramKey(matchedPort.ID));
        offsetRatio = idx >= 0 ? (idx + 1) / (sameSidePorts.length + 1) : 0.5;
    }

    return {
        Point: ResolveDiagramPortPoint(rect, side, offsetRatio ?? 0.5),
        Side: side,
    };
}

/**
 * Routes all edges in a `DiagramDocument` in a single authoritative pass, sharing
 * obstacle geometry and accumulating occupied label pill rects so sibling labels
 * do not stack on top of one another.
 */
export function ComputeDiagramRoutes(
    doc: Pick<DiagramDocument, 'Nodes' | 'Edges' | 'Direction' | 'DefaultRouting'>,
    options?: ComputeDiagramRoutesOptions,
): DiagramIdMap<DiagramRouteResult> {
    const routes = new DiagramIdMap<DiagramRouteResult>();
    if (doc.Edges.length === 0 || doc.Nodes.length === 0) return routes;

    const obstacles = BuildDiagramObstacleRects(doc.Nodes, options?.MeasuredSizes, options?.FallbackNodeSize);
    const nodeByID = new DiagramIdMap<DiagramNode>();
    const rectByID = new DiagramIdMap<DiagramObstacleRect>();
    for (const node of doc.Nodes) nodeByID.Set(node.ID, node);
    for (const rect of obstacles) rectByID.Set(rect.ID, rect);

    const flowDir = options?.DefaultDirection ?? doc.Direction ?? 'horizontal';
    const defaultRouting = options?.DefaultRouting ?? doc.DefaultRouting ?? 'orthogonal';
    const occupiedLabels: DiagramRect[] = [];

    for (const edge of doc.Edges) {
        const srcNode = nodeByID.Get(edge.SourceNodeID);
        const tgtNode = nodeByID.Get(edge.TargetNodeID);
        const srcRect = rectByID.Get(edge.SourceNodeID);
        const tgtRect = rectByID.Get(edge.TargetNodeID);
        if (!srcNode || !tgtNode || !srcRect || !tgtRect) continue;

        const src = ResolveEdgeEndpointGeometry(srcNode, srcRect, edge.SourcePortID, edge.SourceSide, 'output', flowDir);
        const tgt = ResolveEdgeEndpointGeometry(tgtNode, tgtRect, edge.TargetPortID, edge.TargetSide, 'input', flowDir);
        const labelSize = edge.Label && options?.EstimateLabelSize ? options.EstimateLabelSize(edge.Label) : { Width: 0, Height: DEFAULT_LABEL_PILL_HEIGHT_PX };

        const routed = ComputeDiagramEdgeRoute({
            Source: src.Point,
            SourceSide: src.Side,
            Target: tgt.Point,
            TargetSide: tgt.Side,
            Obstacles: obstacles,
            Routing: edge.Routing ?? defaultRouting,
            Radius: options?.Radius,
            Offset: options?.Offset,
            Clearance: options?.Clearance,
            LabelWidth: labelSize.Width,
            LabelHeight: labelSize.Height || DEFAULT_LABEL_PILL_HEIGHT_PX,
            OccupiedLabelRects: occupiedLabels,
            Waypoints: edge.Waypoints,
        });
        routes.Set(edge.ID, routed);
        if (edge.Label) {
            occupiedLabels.push(routed.LabelRect);
        }
    }
    return routes;
}

interface CachedRouteEntry {
    EdgeID: string;
    SourceNodeKey: string;
    TargetNodeKey: string;
    Fingerprint: string;
    Result: DiagramRouteResult;
}

/**
 * Incremental spatial route cache keeping interactive dragging fast on dense graphs.
 * Only reroutes edges whose endpoints changed OR whose cached bounding box intersects
 * a moved obstacle's previous or updated rectangle.
 */
export class DiagramRouteCache {
    private readonly entries = new DiagramIdMap<CachedRouteEntry>();
    private obstacles: DiagramObstacleRect[] = [];
    private obstacleByID = new DiagramIdMap<DiagramObstacleRect>();

    public SetObstacles(rects: readonly DiagramObstacleRect[]): void {
        const changedBoxes: DiagramInflatedBox[] = [];
        const movedNodeKeys = new Set<string>();
        const nextByID = new DiagramIdMap<DiagramObstacleRect>();

        for (const rect of rects) {
            nextByID.Set(rect.ID, rect);
            const prev = this.obstacleByID.Get(rect.ID);
            if (!prev || prev.X !== rect.X || prev.Y !== rect.Y || prev.Width !== rect.Width || prev.Height !== rect.Height) {
                movedNodeKeys.add(CanonicalDiagramKey(rect.ID));
                if (prev) changedBoxes.push(rectToBox(prev, DEFAULT_ORTHOGONAL_CLEARANCE + 8));
                changedBoxes.push(rectToBox(rect, DEFAULT_ORTHOGONAL_CLEARANCE + 8));
            }
        }
        for (const prev of this.obstacles) {
            if (!nextByID.Has(prev.ID)) {
                movedNodeKeys.add(CanonicalDiagramKey(prev.ID));
                changedBoxes.push(rectToBox(prev, DEFAULT_ORTHOGONAL_CLEARANCE + 8));
            }
        }

        this.obstacles = [...rects];
        this.obstacleByID = nextByID;
        if (movedNodeKeys.size > 0) {
            this.invalidateAffected(movedNodeKeys, changedBoxes);
        }
    }

    public GetObstacles(): readonly DiagramObstacleRect[] {
        return this.obstacles;
    }

    public GetOrCompute(
        edgeID: string,
        sourceNodeID: string,
        targetNodeID: string,
        request: Omit<DiagramRouteRequest, 'Obstacles'>,
    ): DiagramRouteResult {
        const fingerprint = buildRouteFingerprint(request);
        const cached = this.entries.Get(edgeID);
        if (cached && cached.Fingerprint === fingerprint) {
            return cached.Result;
        }
        const result = ComputeDiagramEdgeRoute({ ...request, Obstacles: this.obstacles });
        this.entries.Set(edgeID, {
            EdgeID: edgeID,
            SourceNodeKey: CanonicalDiagramKey(sourceNodeID),
            TargetNodeKey: CanonicalDiagramKey(targetNodeID),
            Fingerprint: fingerprint,
            Result: result,
        });
        return result;
    }

    public InvalidateAll(): void {
        this.entries.Clear();
    }

    public get Size(): number {
        return this.entries.Size;
    }

    private invalidateAffected(movedNodeKeys: ReadonlySet<string>, changedBoxes: readonly DiagramInflatedBox[]): void {
        const toDelete: string[] = [];
        for (const entry of this.entries.Values()) {
            if (movedNodeKeys.has(entry.SourceNodeKey) || movedNodeKeys.has(entry.TargetNodeKey)) {
                toDelete.push(entry.EdgeID);
                continue;
            }
            const routeRect: DiagramRect = {
                X: entry.Result.Bounds.MinX,
                Y: entry.Result.Bounds.MinY,
                Width: entry.Result.Bounds.Width,
                Height: entry.Result.Bounds.Height,
            };
            if (changedBoxes.some((box) => rectsOverlap(routeRect, box))) {
                toDelete.push(entry.EdgeID);
            }
        }
        for (const id of toDelete) {
            this.entries.Delete(id);
        }
    }
}

function buildRouteFingerprint(request: Omit<DiagramRouteRequest, 'Obstacles'>): string {
    const wp = request.Waypoints?.map((p) => `${round2(p.X)},${round2(p.Y)}`).join(';') ?? '';
    return [
        round2(request.Source.X),
        round2(request.Source.Y),
        request.SourceSide,
        round2(request.Target.X),
        round2(request.Target.Y),
        request.TargetSide,
        request.Routing ?? 'orthogonal',
        request.Radius ?? DEFAULT_ORTHOGONAL_RADIUS,
        request.Offset ?? DEFAULT_ORTHOGONAL_OFFSET,
        request.Clearance ?? DEFAULT_ORTHOGONAL_CLEARANCE,
        round2(request.LabelWidth ?? 0),
        request.FanOutBusOffset ?? '',
        wp,
    ].join('|');
}
