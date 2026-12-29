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
import { CanonicalDiagramKey, DiagramIdMap, DiagramIdSet } from './ids.js';
import { RoutingMinHeap } from './routing-heap.js';
import type {
    DiagramBounds,
    DiagramDocument,
    DiagramEdge,
    DiagramEdgeRouting,
    DiagramLayoutDirection,
    DiagramNode,
    DiagramPoint,
    DiagramPort,
    DiagramRect,
    DiagramSide,
    DiagramSize,
} from './types.js';

/** Non-automatic cardinal attachment side on a node rectangle. */
export type DiagramConcreteSide = Exclude<DiagramSide, 'auto'>;

/** Optional defaults used when a port omits its concrete `Side` (matching host renderers). */
export interface DiagramOmittedSideDefaults {
    Input?: DiagramConcreteSide;
    Output?: DiagramConcreteSide;
}

/** Resolved port geometry shared across L0 routing, L1 handles/previews, and SVG export. */
export interface DiagramResolvedPortPlacement {
    Port: DiagramPort;
    Side: DiagramConcreteSide;
    Ratio: number;
    Point: DiagramPoint;
}

/** Validation outcome returned by `ValidateDiagramConnection`. */
export interface DiagramConnectionValidationResult {
    Valid: boolean;
    Reason?: string;
    SourcePort?: DiagramPort;
    TargetPort?: DiagramPort;
}

/** Bounding rectangle of an obstacle node passed to the edge router. */
export interface DiagramObstacleRect extends DiagramRect {
    ID: string;
}

/** Label positioning strategy relative to its connector path. */
export type DiagramLabelPlacement = 'on-line' | 'above-line';

/** Preferred longitudinal anchor along a connector path for its label pill. */
export type DiagramEdgeLabelAnchor = 'start' | 'center' | 'end';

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
    /** Optional label placement mode (`'above-line'` keeps sequence message lines & markers unobstructed). */
    LabelPlacement?: DiagramLabelPlacement;
    /** Optional preferred longitudinal anchor along the connector (`'start' | 'center' | 'end'`). */
    LabelAnchor?: DiagramEdgeLabelAnchor;
    /** Optional vertical clearance (px) between a horizontal connector line and an `'above-line'` label pill. */
    AboveLineGap?: number;
    /** Optional already-placed label bounding boxes so sibling edge pills avoid stacking on top of each other. */
    OccupiedLabelRects?: readonly DiagramRect[];
    /** Optional user-defined intermediate waypoints. */
    Waypoints?: readonly DiagramPoint[];
    /** Optional shared trunk distance from the source port for fan-out bus routing. */
    FanOutBusOffset?: number;
    /** Optional canonical obstacle ID of the source node card (avoids proximity mis-identification). */
    SourceObstacleID?: string;
    /** Optional canonical obstacle ID of the target node card (avoids proximity mis-identification). */
    TargetObstacleID?: string;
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
/** Strict border tolerance (px) identifying endpoint cards when explicit SourceObstacleID/TargetObstacleID are omitted. */
const ENDPOINT_TOLERANCE_PX = 2;
/** Stroke and arrowhead marker bleed margin (px) included in route bounding boxes for Fit/SVG export. */
const ROUTE_STROKE_MARKER_MARGIN_PX = 10;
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
/** Maximum participant header box height (px) on `lifeline` stencils matching scene-geometry.ts. */
const LIFELINE_HEADER_MAX_HEIGHT_PX = 44; // Matches scene-geometry.ts BuildDiagramShapePaths lifeline header cap.
/** Maximum participant header height ratio on `lifeline` stencils matching scene-geometry.ts. */
const LIFELINE_HEADER_HEIGHT_RATIO = 0.3; // Matches scene-geometry.ts BuildDiagramShapePaths lifeline header ratio.
/** Default vertical clearance (px) placing sequence/lifeline label pills strictly above the line and arrowheads. */
const DEFAULT_ABOVE_LINE_LABEL_GAP_PX = 7; // Clears StrokeWidth<=2.5 arrow/open-arrow half-height (6.88px) and precedes self-loop return leg.
/** Stroke-width threshold (px) above which above-line label clearance scales with marker height. */
const ABOVE_LINE_BASE_STROKE_WIDTH_PX = 2.5; // Main-path sequence stroke width covered by DEFAULT_ABOVE_LINE_LABEL_GAP_PX.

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

function simplifyPolyline(raw: readonly DiagramPoint[], pinnedPoints?: readonly DiagramPoint[]): DiagramPoint[] {
    const isPinned = (pt: DiagramPoint): boolean => {
        if (!pinnedPoints || pinnedPoints.length === 0) return false;
        return pinnedPoints.some((pin) => Math.abs(pin.X - pt.X) < 0.75 && Math.abs(pin.Y - pt.Y) < 0.75);
    };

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
        if (isPinned(curr)) {
            out.push(curr);
            continue;
        }
        const sameX = Math.abs(prev.X - curr.X) < 0.5 && Math.abs(curr.X - next.X) < 0.5;
        const sameY = Math.abs(prev.Y - curr.Y) < 0.5 && Math.abs(curr.Y - next.Y) < 0.5;
        if (!sameX && !sameY) {
            out.push(curr);
        }
    }
    out.push(deduped[deduped.length - 1]!);
    return out;
}

function pointOnOutgoingBorder(port: DiagramPoint, side: ConcreteSide, rect: DiagramRect, tol: number): boolean {
    const right = rect.X + rect.Width;
    const bottom = rect.Y + rect.Height;
    switch (side) {
        case 'right':
            return Math.abs(port.X - right) <= tol && port.Y >= rect.Y - tol && port.Y <= bottom + tol;
        case 'left':
            return Math.abs(port.X - rect.X) <= tol && port.Y >= rect.Y - tol && port.Y <= bottom + tol;
        case 'bottom':
            return Math.abs(port.Y - bottom) <= tol && port.X >= rect.X - tol && port.X <= right + tol;
        case 'top':
            return Math.abs(port.Y - rect.Y) <= tol && port.X >= rect.X - tol && port.X <= right + tol;
    }
}

function isEndpointObstacle(
    rect: DiagramObstacleRect,
    source: DiagramPoint,
    target: DiagramPoint,
    srcSide: ConcreteSide,
    tgtSide: ConcreteSide,
    sourceObstacleID?: string,
    targetObstacleID?: string,
): boolean {
    if (sourceObstacleID !== undefined || targetObstacleID !== undefined) {
        const key = CanonicalDiagramKey(rect.ID);
        if (sourceObstacleID !== undefined && key === CanonicalDiagramKey(sourceObstacleID)) return true;
        if (targetObstacleID !== undefined && key === CanonicalDiagramKey(targetObstacleID)) return true;
        return false;
    }
    // Directional border ownership: only match cards behind the port exit side, never an adjacent sibling directly ahead!
    return (
        pointOnOutgoingBorder(source, srcSide, rect, ENDPOINT_TOLERANCE_PX) ||
        pointOnOutgoingBorder(target, tgtSide, rect, ENDPOINT_TOLERANCE_PX)
    );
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
 * Shortens an exit stub if any real (un-inflated) obstacle — including the opposite
 * endpoint card — sits closer than `initialOffset` directly in front of the port
 * along `side`, preventing `s1`/`t1` from landing inside another card's real rectangle.
 */
function shortenStubForRealObstacles(
    port: DiagramPoint,
    side: ConcreteSide,
    initialOffset: number,
    obstacles: readonly DiagramObstacleRect[],
    ownObstacleID?: string,
): number {
    let offset = initialOffset;
    const ownKey = ownObstacleID ? CanonicalDiagramKey(ownObstacleID) : null;
    for (const rect of obstacles) {
        if (rect.Width <= 0 || rect.Height <= 0) continue;
        if (ownKey && rect.ID && CanonicalDiagramKey(rect.ID) === ownKey) continue;
        if (!ownKey && pointOnOutgoingBorder(port, side, rect, ENDPOINT_TOLERANCE_PX)) continue;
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
    srcSide: ConcreteSide,
    tgtSide: ConcreteSide,
    s1: DiagramPoint,
    t1: DiagramPoint,
    clearance: number,
    minEndpointOffset: number,
    sourceObstacleID?: string,
    targetObstacleID?: string,
    waypoints?: readonly DiagramPoint[],
    skipPruning: boolean = false,
): { Prepared: PreparedObstacle[]; PrunedAny: boolean } {
    const endpointClearance = Math.min(clearance, Math.max(0, minEndpointOffset - 1));
    let corridorMinX = Math.min(source.X, target.X, s1.X, t1.X);
    let corridorMaxX = Math.max(source.X, target.X, s1.X, t1.X);
    let corridorMinY = Math.min(source.Y, target.Y, s1.Y, t1.Y);
    let corridorMaxY = Math.max(source.Y, target.Y, s1.Y, t1.Y);
    for (const wp of waypoints ?? []) {
        corridorMinX = Math.min(corridorMinX, wp.X);
        corridorMaxX = Math.max(corridorMaxX, wp.X);
        corridorMinY = Math.min(corridorMinY, wp.Y);
        corridorMaxY = Math.max(corridorMaxY, wp.Y);
    }
    corridorMinX -= CORRIDOR_PRUNE_MARGIN_PX;
    corridorMaxX += CORRIDOR_PRUNE_MARGIN_PX;
    corridorMinY -= CORRIDOR_PRUNE_MARGIN_PX;
    corridorMaxY += CORRIDOR_PRUNE_MARGIN_PX;

    const prepared: PreparedObstacle[] = [];
    let prunedAny = false;
    for (const rect of obstacles) {
        if (rect.Width <= 0 || rect.Height <= 0) continue;
        const isEndpoint = isEndpointObstacle(rect, source, target, srcSide, tgtSide, sourceObstacleID, targetObstacleID);
        if (
            !skipPruning &&
            !isEndpoint &&
            (rect.X + rect.Width < corridorMinX ||
                rect.X > corridorMaxX ||
                rect.Y + rect.Height < corridorMinY ||
                rect.Y > corridorMaxY)
        ) {
            prunedAny = true;
            continue;
        }
        const real = rectToBox(rect, 0);
        let inflated = rectToBox(rect, isEndpoint ? endpointClearance : clearance);
        inflated = clampMarginAwayFromPoint(inflated, real, s1);
        inflated = clampMarginAwayFromPoint(inflated, real, t1);
        prepared.push({ Real: real, Inflated: inflated, IsEndpoint: isEndpoint });
    }
    return { Prepared: prepared, PrunedAny: prunedAny };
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
 * Emits a crisp SVG path string with quadratic Bézier rounded elbows at each 90-degree bend,
 * tightening any corner radius whose rounded curve would cut into a real obstacle box.
 */
export function BuildRoundedOrthogonalPath(
    points: readonly DiagramPoint[],
    radius: number,
    avoidBoxes?: readonly DiagramInflatedBox[],
): string {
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
        let r = Math.min(rMax, len1 * 0.45, len2 * 0.45);
        if (r >= 0.5 && len1 >= 0.5 && len2 >= 0.5 && avoidBoxes && avoidBoxes.length > 0) {
            r = clampCornerRadiusForObstacles(prev, curr, next, len1, len2, r, avoidBoxes);
        }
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

function clampCornerRadiusForObstacles(
    prev: DiagramPoint,
    curr: DiagramPoint,
    next: DiagramPoint,
    len1: number,
    len2: number,
    maxRadius: number,
    avoidBoxes: readonly DiagramInflatedBox[],
): number {
    const ux1 = (curr.X - prev.X) / len1;
    const uy1 = (curr.Y - prev.Y) / len1;
    const ux2 = (next.X - curr.X) / len2;
    const uy2 = (next.Y - curr.Y) / len2;

    const cornerHits = (rad: number): boolean => {
        const enterX = curr.X - ux1 * rad;
        const enterY = curr.Y - uy1 * rad;
        const exitX = curr.X + ux2 * rad;
        const exitY = curr.Y + uy2 * rad;
        const minX = Math.min(enterX, curr.X, exitX);
        const maxX = Math.max(enterX, curr.X, exitX);
        const minY = Math.min(enterY, curr.Y, exitY);
        const maxY = Math.max(enterY, curr.Y, exitY);
        for (const box of avoidBoxes) {
            if (maxX > box.Left + 0.05 && minX < box.Right - 0.05 && maxY > box.Top + 0.05 && minY < box.Bottom - 0.05) {
                return true;
            }
        }
        return false;
    };

    if (!cornerHits(maxRadius)) return maxRadius;
    let lo = 0;
    let hi = maxRadius;
    for (let iter = 0; iter < 10; iter++) {
        const mid = (lo + hi) * 0.5;
        if (cornerHits(mid)) hi = mid;
        else lo = mid;
    }
    return lo >= 0.5 ? round2(lo) : 0;
}

function rectsOverlap(a: DiagramRect, b: DiagramInflatedBox): boolean {
    return a.X + a.Width > b.Left && a.X < b.Right && a.Y + a.Height > b.Top && a.Y < b.Bottom;
}

function computePointsBounds(points: readonly DiagramPoint[], labelRect?: DiagramRect, pad: number = ROUTE_STROKE_MARKER_MARGIN_PX): DiagramBounds {
    let minX = labelRect ? labelRect.X : Number.POSITIVE_INFINITY;
    let minY = labelRect ? labelRect.Y : Number.POSITIVE_INFINITY;
    let maxX = labelRect ? labelRect.X + labelRect.Width : Number.NEGATIVE_INFINITY;
    let maxY = labelRect ? labelRect.Y + labelRect.Height : Number.NEGATIVE_INFINITY;
    for (const p of points) {
        minX = Math.min(minX, p.X - pad);
        minY = Math.min(minY, p.Y - pad);
        maxX = Math.max(maxX, p.X + pad);
        maxY = Math.max(maxY, p.Y + pad);
    }
    if (!Number.isFinite(minX)) {
        return { MinX: 0, MinY: 0, MaxX: 1, MaxY: 1, Width: 1, Height: 1 };
    }
    return {
        MinX: round2(minX),
        MinY: round2(minY),
        MaxX: round2(maxX),
        MaxY: round2(maxY),
        Width: Math.max(1, round2(maxX - minX)),
        Height: Math.max(1, round2(maxY - minY)),
    };
}

function computeCubicBezierExtrema1D(p0: number, p1: number, p2: number, p3: number): { Min: number; Max: number } {
    const evalB = (t: number): number => {
        const mt = 1 - t;
        return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3;
    };
    let min = Math.min(p0, p3);
    let max = Math.max(p0, p3);
    // Derivative: 3(a*t^2 + 2*b*t + c) = 0
    const a = -p0 + 3 * p1 - 3 * p2 + p3;
    const b = 2 * (p0 - 2 * p1 + p2);
    const c = p1 - p0;
    const candidates: number[] = [];
    if (Math.abs(a) < 1e-9) {
        if (Math.abs(b) > 1e-9) candidates.push(-c / b);
    } else {
        const disc = b * b - 4 * a * c;
        if (disc >= 0) {
            const sqrtD = Math.sqrt(disc);
            candidates.push((-b + sqrtD) / (2 * a), (-b - sqrtD) / (2 * a));
        }
    }
    for (const t of candidates) {
        if (t > 0 && t < 1) {
            const v = evalB(t);
            min = Math.min(min, v);
            max = Math.max(max, v);
        }
    }
    return { Min: min, Max: max };
}

function computeLifelineHeaderHeight(rect: Pick<DiagramRect, 'Height'>): number {
    return Math.min(LIFELINE_HEADER_MAX_HEIGHT_PX, rect.Height * LIFELINE_HEADER_HEIGHT_RATIO);
}

function isPointOnLifelineStem(
    kind: DiagramNode['Kind'] | undefined,
    rect: DiagramRect,
    point: DiagramPoint,
): boolean {
    return kind === 'lifeline' && point.Y > rect.Y + computeLifelineHeaderHeight(rect);
}

function resolveNodePortPoint(
    kind: DiagramNode['Kind'] | undefined,
    rect: DiagramRect,
    side: ConcreteSide,
    ratio: number,
): DiagramPoint {
    const pt = ResolveDiagramPortPoint(rect, side, ratio);
    if (kind === 'lifeline' && (side === 'left' || side === 'right') && pt.Y > rect.Y + computeLifelineHeaderHeight(rect)) {
        return { X: round2(rect.X + rect.Width / 2), Y: pt.Y };
    }
    return pt;
}

function computeAboveLineLabelGap(strokeWidth?: number): number {
    if (strokeWidth === undefined || !Number.isFinite(strokeWidth) || strokeWidth <= ABOVE_LINE_BASE_STROKE_WIDTH_PX) {
        return DEFAULT_ABOVE_LINE_LABEL_GAP_PX;
    }
    return Math.max(DEFAULT_ABOVE_LINE_LABEL_GAP_PX, Math.ceil(2.75 * strokeWidth) + 1);
}

function polylineIntersectsLabelRect(points: readonly DiagramPoint[], rect: DiagramRect): boolean {
    const box = rectToBox(rect, 0.5);
    for (let i = 0; i < points.length - 1; i++) {
        const a = points[i]!;
        const b = points[i + 1]!;
        if (Math.abs(a.Y - b.Y) < 0.5 || Math.abs(a.X - b.X) < 0.5) {
            if (SegmentIntersectsRect(a, b, box)) return true;
        } else {
            const segBox: DiagramRect = {
                X: Math.min(a.X, b.X),
                Y: Math.min(a.Y, b.Y),
                Width: Math.abs(b.X - a.X),
                Height: Math.abs(b.Y - a.Y),
            };
            if (rectsOverlap(segBox, box)) return true;
        }
    }
    return false;
}

function resolveLabelCollisionTier(
    hitsLabel: boolean,
    hitsObstacle: boolean,
    hitsOwnWire: boolean,
    segBlocked: boolean,
): number {
    if (!hitsLabel && !hitsObstacle && !hitsOwnWire && !segBlocked) return 0;
    if (!hitsLabel && !hitsObstacle && !hitsOwnWire) return 1;
    if (!hitsLabel && !hitsOwnWire) return 2;
    if (!hitsLabel) return 3;
    if (!hitsObstacle && !hitsOwnWire) return 4;
    return 5;
}

function computeLabelAnchorMultiplier(
    pathPos: number,
    segIndex: number,
    segCount: number,
    labelAnchor?: DiagramEdgeLabelAnchor,
): number {
    if (labelAnchor === 'start') {
        const proximity = Math.max(0, 1 - Math.abs(pathPos - 0.22) / 0.48);
        const segBonus = segIndex === 0 ? 1.2 : segIndex === 1 && segCount > 2 ? 0.7 : 0;
        return 1 + proximity * 4 + segBonus;
    }
    if (labelAnchor === 'end') {
        const proximity = Math.max(0, 1 - Math.abs(pathPos - 0.78) / 0.48);
        const segBonus = segIndex === segCount - 1 ? 1.2 : segIndex === segCount - 2 && segCount > 2 ? 0.7 : 0;
        return 1 + proximity * 4 + segBonus;
    }
    if (labelAnchor === 'center') {
        return 1 + Math.max(0, 1 - Math.abs(pathPos - 0.5) * 2) * 0.5;
    }
    return 1;
}

function nudgeLabelOutOfCollision(
    basePoint: DiagramPoint,
    segA: DiagramPoint,
    segB: DiagramPoint,
    halfW: number,
    halfH: number,
    obstacleBoxes: readonly DiagramInflatedBox[],
    occupiedBoxes: readonly DiagramInflatedBox[],
    labelPlacement: DiagramLabelPlacement,
    points: readonly DiagramPoint[],
): { Point: DiagramPoint; Rect: DiagramRect; Overlaps: boolean } | null {
    const makeRect = (pt: DiagramPoint): DiagramRect => ({
        X: round2(pt.X - halfW),
        Y: round2(pt.Y - halfH),
        Width: round2(halfW * 2),
        Height: round2(halfH * 2),
    });
    const isVertSeg = Math.abs(segA.X - segB.X) < 1 && Math.abs(segA.Y - segB.Y) >= 1;
    const stepY = Math.ceil(halfH * 2 + 8);
    const stepX = Math.ceil(halfW * 2 + 8);
    let bestNoObstacle: { Point: DiagramPoint; Rect: DiagramRect; Overlaps: boolean } | null = null;
    let bestAnyCleanLabel: { Point: DiagramPoint; Rect: DiagramRect; Overlaps: boolean } | null = null;

    for (let ring = 1; ring <= 6; ring++) {
        const offsets: DiagramPoint[] = isVertSeg
            ? [
                  { X: stepX * ring, Y: 0 },
                  { X: -stepX * ring, Y: 0 },
                  { X: 0, Y: -stepY * ring },
                  { X: 0, Y: stepY * ring },
              ]
            : [
                  { X: 0, Y: -stepY * ring },
                  { X: 0, Y: stepY * ring },
                  { X: stepX * ring, Y: 0 },
                  { X: -stepX * ring, Y: 0 },
              ];
        for (const off of offsets) {
            const pt: DiagramPoint = { X: round2(basePoint.X + off.X), Y: round2(basePoint.Y + off.Y) };
            const rect = makeRect(pt);
            if (occupiedBoxes.some((b) => rectsOverlap(rect, b))) continue;
            const hitsObs = obstacleBoxes.some((b) => rectsOverlap(rect, b));
            const hitsWire = labelPlacement === 'above-line' && polylineIntersectsLabelRect(points, rect);
            if (!hitsObs && !hitsWire) {
                return { Point: pt, Rect: rect, Overlaps: false };
            }
            if (!hitsObs && !bestNoObstacle) {
                bestNoObstacle = { Point: pt, Rect: rect, Overlaps: hitsWire };
            } else if (!bestAnyCleanLabel) {
                bestAnyCleanLabel = { Point: pt, Rect: rect, Overlaps: hitsObs || hitsWire };
            }
        }
    }
    return bestNoObstacle ?? bestAnyCleanLabel;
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
    labelPlacement: DiagramLabelPlacement = 'on-line',
    aboveLineGap: number = DEFAULT_ABOVE_LINE_LABEL_GAP_PX,
    labelAnchor?: DiagramEdgeLabelAnchor,
): { Position: number; Point: DiagramPoint; Rect: DiagramRect; Overlaps: boolean } {
    const halfW = Math.max(DEFAULT_MIN_HALF_LABEL_WIDTH_PX, labelWidth / 2);
    const halfH = Math.max(10, labelHeight / 2);
    const gap = Math.max(0, Number.isFinite(aboveLineGap) ? aboveLineGap : DEFAULT_ABOVE_LINE_LABEL_GAP_PX);
    const makeRect = (pt: DiagramPoint): DiagramRect => ({
        X: round2(pt.X - halfW),
        Y: round2(pt.Y - halfH),
        Width: round2(halfW * 2),
        Height: round2(halfH * 2),
    });

    if (points.length < 2) {
        const pt = points[0] ?? { X: 0, Y: 0 };
        const placed = labelPlacement === 'above-line' ? { X: pt.X, Y: round2(pt.Y - halfH - gap) } : pt;
        return { Position: 0.5, Point: placed, Rect: makeRect(placed), Overlaps: false };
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
        const placed = labelPlacement === 'above-line' ? { X: pt.X, Y: round2(pt.Y - halfH - gap) } : pt;
        return { Position: 0.5, Point: placed, Rect: makeRect(placed), Overlaps: false };
    }

    const occupiedBoxes = occupiedLabels.map((r) => rectToBox(r, 4));
    const segmentCheckBoxes = realObstacleBoxes ?? obstacleBoxes;
    const baseSampleFractions = [0.5, 0.35, 0.65, 0.24, 0.76, 0.16, 0.84, 0.1, 0.9];

    let bestTier = Number.POSITIVE_INFINITY;
    let bestScore = -1;
    let bestPos = 0.5;
    let bestPoint: DiagramPoint = {
        X: (points[0]!.X + points[points.length - 1]!.X) / 2,
        Y: (points[0]!.Y + points[points.length - 1]!.Y) / 2,
    };
    let bestOverlaps = false;
    let bestHitsLabel = false;
    let bestSegIdx = 0;

    let acc = 0;
    for (let i = 0; i < segLens.length; i++) {
        const len = segLens[i]!;
        const a = points[i]!;
        const b = points[i + 1]!;
        const isHoriz = Math.abs(a.Y - b.Y) < 1;
        const isVert = Math.abs(a.X - b.X) < 1;
        const isInterior = segLens.length <= 2 || (i > 0 && i < segLens.length - 1);
        const segBlocked = segmentBlocked(a, b, segmentCheckBoxes);
        const offsetAbove = labelPlacement === 'above-line' && isHoriz;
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
            const wirePt: DiagramPoint = { X: round2(a.X + (b.X - a.X) * frac), Y: round2(a.Y + (b.Y - a.Y) * frac) };
            const pt: DiagramPoint = offsetAbove
                ? { X: wirePt.X, Y: round2(wirePt.Y - halfH - gap) }
                : wirePt;
            const pillRect = makeRect(pt);
            const hitsObstacle = obstacleBoxes.some((box) => rectsOverlap(pillRect, box));
            const hitsLabel = occupiedBoxes.some((box) => rectsOverlap(pillRect, box));
            const hitsOwnWire = labelPlacement === 'above-line' && polylineIntersectsLabelRect(points, pillRect);
            const tier = resolveLabelCollisionTier(hitsLabel, hitsObstacle, hitsOwnWire, segBlocked);
            const pathPos = (acc + len * frac) / totalLen;

            let score = len;
            if (isHoriz) score *= 1.8;
            if (isInterior) score *= 1.1;
            if (labelWidth > 0 && isHoriz && len >= labelWidth + 16) score *= 1.5;
            if (!labelAnchor && Math.abs(frac - 0.5) < 0.01) score *= 1.08;
            score *= computeLabelAnchorMultiplier(pathPos, i, segLens.length, labelAnchor);

            if (tier < bestTier || (tier === bestTier && score > bestScore)) {
                bestTier = tier;
                bestScore = score;
                bestPos = Math.max(0.1, Math.min(0.9, pathPos));
                bestPoint = pt;
                bestOverlaps = hitsObstacle || hitsLabel || hitsOwnWire;
                bestHitsLabel = hitsLabel;
                bestSegIdx = i;
            }
        }
        acc += len;
    }

    if (bestHitsLabel && occupiedBoxes.length > 0) {
        const nudged = nudgeLabelOutOfCollision(
            bestPoint,
            points[bestSegIdx]!,
            points[bestSegIdx + 1]!,
            halfW,
            halfH,
            obstacleBoxes,
            occupiedBoxes,
            labelPlacement,
            points,
        );
        if (nudged) {
            return { Position: round2(bestPos), Point: nudged.Point, Rect: nudged.Rect, Overlaps: nudged.Overlaps };
        }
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
        request.SourceObstacleID,
    );
    const tgtOffset = shortenStubForRealObstacles(
        request.Target,
        tgtSide,
        baseOffset,
        request.Obstacles,
        request.TargetObstacleID,
    );

    const s1 = stepOut(request.Source, srcSide, srcOffset);
    const t1 = stepOut(request.Target, tgtSide, tgtOffset);
    const minEndpointOffset = Math.min(srcOffset, tgtOffset);

    const allRealBoxes: DiagramInflatedBox[] = [];
    for (const rect of request.Obstacles) {
        if (rect.Width > 0 && rect.Height > 0) allRealBoxes.push(rectToBox(rect, 0));
    }

    let prepResult = prepareObstacles(
        request.Obstacles,
        request.Source,
        request.Target,
        srcSide,
        tgtSide,
        s1,
        t1,
        clearance,
        minEndpointOffset,
        request.SourceObstacleID,
        request.TargetObstacleID,
        request.Waypoints,
        false,
    );
    let inflatedBoxes = prepResult.Prepared.map((p) => p.Inflated);
    let rawPoints = routeThroughWaypointsOrGrid(request, s1, t1, srcSide, tgtSide, prepResult.Prepared);
    let points = simplifyPolyline(rawPoints, request.Waypoints);

    // Validate against ALL unpruned real obstacles; retry with full obstacle set if a distant obstacle was hit.
    if (prepResult.PrunedAny && countRealObstacleCollisions(points, allRealBoxes) > 0) {
        prepResult = prepareObstacles(
            request.Obstacles,
            request.Source,
            request.Target,
            srcSide,
            tgtSide,
            s1,
            t1,
            clearance,
            minEndpointOffset,
            request.SourceObstacleID,
            request.TargetObstacleID,
            request.Waypoints,
            true,
        );
        inflatedBoxes = prepResult.Prepared.map((p) => p.Inflated);
        rawPoints = routeThroughWaypointsOrGrid(request, s1, t1, srcSide, tgtSide, prepResult.Prepared);
        points = simplifyPolyline(rawPoints, request.Waypoints);
    }

    const pathD = BuildRoundedOrthogonalPath(points, radius, allRealBoxes);
    const label = SelectDiagramLabelAnchor(
        points,
        inflatedBoxes,
        request.LabelWidth ?? 0,
        request.LabelHeight ?? DEFAULT_LABEL_PILL_HEIGHT_PX,
        request.OccupiedLabelRects ?? [],
        allRealBoxes,
        request.LabelPlacement,
        request.AboveLineGap,
        request.LabelAnchor,
    );

    const degraded = countRealObstacleCollisions(points, allRealBoxes) > 0;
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
    prepared: readonly PreparedObstacle[],
): DiagramPoint[] {
    const inflatedBoxes = prepared.map((p) => p.Inflated);
    if (request.Waypoints && request.Waypoints.length > 0) {
        const stops: DiagramPoint[] = [s1, ...request.Waypoints, t1];
        const pts: DiagramPoint[] = [request.Source, s1];
        for (let i = 0; i < stops.length - 1; i++) {
            const legFrom = stops[i]!;
            const legTo = stops[i + 1]!;
            const legSrcSide = i === 0 ? srcSide : resolveSide('auto', legFrom, legTo, true);
            const legTgtSide = i === stops.length - 2 ? tgtSide : resolveSide('auto', legFrom, legTo, false);
            const legBoxes = prepared.map((obs) => {
                // Shrink ONLY the inflated clearance halo away from explicit waypoints, never past real card walls
                let adj = obs.Inflated;
                if (pointStrictlyInsideBox(legFrom, adj)) adj = clampMarginAwayFromPoint(adj, obs.Real, legFrom);
                if (pointStrictlyInsideBox(legTo, adj)) adj = clampMarginAwayFromPoint(adj, obs.Real, legTo);
                return adj;
            });
            const legSearched = searchOrthogonalGrid(legFrom, legTo, legSrcSide, legTgtSide, legBoxes);
            if (legSearched && legSearched.length >= 2) {
                pts.push(...legSearched.slice(1));
                const last = legSearched[legSearched.length - 1]!;
                if (Math.abs(last.X - legTo.X) > 0.25 || Math.abs(last.Y - legTo.Y) > 0.25) {
                    pts.push(legTo);
                }
            } else {
                const elbowA: DiagramPoint = { X: legTo.X, Y: legFrom.Y };
                const elbowB: DiagramPoint = { X: legFrom.X, Y: legTo.Y };
                const pick = countInteriorHits([legFrom, elbowA, legTo], legBoxes) <=
                    countInteriorHits([legFrom, elbowB, legTo], legBoxes)
                    ? elbowA
                    : elbowB;
                pts.push(pick, legTo);
            }
        }
        pts.push(t1, request.Target);
        return pts;
    }

    const searched = searchOrthogonalGrid(s1, t1, srcSide, tgtSide, inflatedBoxes, request.FanOutBusOffset);
    return searched
        ? [request.Source, s1, ...searched, t1, request.Target]
        : fallbackOrthogonalRoute(request.Source, s1, t1, request.Target, srcSide, tgtSide, inflatedBoxes);
}

function selectCurvedLabelAnchor(
    evalCurve: (t: number) => DiagramPoint,
    obstacleBoxes: readonly DiagramInflatedBox[],
    labelWidth: number,
    labelHeight: number,
    occupiedLabels: readonly DiagramRect[],
    labelPlacement: DiagramLabelPlacement = 'on-line',
    aboveLineGap: number = DEFAULT_ABOVE_LINE_LABEL_GAP_PX,
    labelAnchor?: DiagramEdgeLabelAnchor,
): { Position: number; Point: DiagramPoint; Rect: DiagramRect; Overlaps: boolean } {
    const halfW = Math.max(DEFAULT_MIN_HALF_LABEL_WIDTH_PX, labelWidth / 2);
    const halfH = Math.max(10, labelHeight / 2);
    const gap = Math.max(0, Number.isFinite(aboveLineGap) ? aboveLineGap : DEFAULT_ABOVE_LINE_LABEL_GAP_PX);
    const makeRect = (pt: DiagramPoint): DiagramRect => ({
        X: round2(pt.X - halfW),
        Y: round2(pt.Y - halfH),
        Width: round2(halfW * 2),
        Height: round2(halfH * 2),
    });
    const placePoint = (raw: DiagramPoint): DiagramPoint =>
        labelPlacement === 'above-line' ? { X: raw.X, Y: round2(raw.Y - halfH - gap) } : raw;
    const occupiedBoxes = occupiedLabels.map((r) => rectToBox(r, 4));
    const sampleTs = [0.5, 0.35, 0.65, 0.25, 0.75, 0.18, 0.82, 0.12, 0.88];

    let bestTier = Number.POSITIVE_INFINITY;
    let bestT = 0.5;
    let bestPt = placePoint(evalCurve(0.5));
    let bestRect = makeRect(bestPt);
    let bestOverlaps = true;
    let bestHitsLabel = false;
    let bestScore = -1;

    for (const t of sampleTs) {
        const pt = placePoint(evalCurve(t));
        const rect = makeRect(pt);
        const hitsObstacle = obstacleBoxes.some((b) => rectsOverlap(rect, b));
        const hitsLabel = occupiedBoxes.some((b) => rectsOverlap(rect, b));
        const tier = resolveLabelCollisionTier(hitsLabel, hitsObstacle, false, false);
        const centerBias = 1 - Math.abs(t - 0.5);
        const score = (100 + centerBias * 10) * computeLabelAnchorMultiplier(t, 0, 1, labelAnchor);
        if (tier < bestTier || (tier === bestTier && score > bestScore)) {
            bestTier = tier;
            bestScore = score;
            bestT = t;
            bestPt = pt;
            bestRect = rect;
            bestOverlaps = hitsObstacle || hitsLabel;
            bestHitsLabel = hitsLabel;
        }
    }
    if (bestHitsLabel && occupiedBoxes.length > 0) {
        const pPrev = evalCurve(Math.max(0, bestT - 0.05));
        const pNext = evalCurve(Math.min(1, bestT + 0.05));
        const nudged = nudgeLabelOutOfCollision(
            bestPt,
            pPrev,
            pNext,
            halfW,
            halfH,
            obstacleBoxes,
            occupiedBoxes,
            labelPlacement,
            [pPrev, bestPt, pNext],
        );
        if (nudged) {
            return { Position: round2(bestT), Point: nudged.Point, Rect: nudged.Rect, Overlaps: nudged.Overlaps };
        }
    }
    return { Position: round2(bestT), Point: bestPt, Rect: bestRect, Overlaps: bestOverlaps };
}

/**
 * Computes a smooth tangent-aligned cubic Bézier connector between two ports,
 * with exact analytic curve extrema bounds so SVG export and Fit never clip arcs.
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

    const evalCurve = (t: number): DiagramPoint => {
        const mt = 1 - t;
        return {
            X: round2(mt * mt * mt * request.Source.X + 3 * mt * mt * t * c1.X + 3 * mt * t * t * c2.X + t * t * t * request.Target.X),
            Y: round2(mt * mt * mt * request.Source.Y + 3 * mt * mt * t * c1.Y + 3 * mt * t * t * c2.Y + t * t * t * request.Target.Y),
        };
    };

    const midPoint = evalCurve(0.5);
    const obstacleBoxes = request.Obstacles.map((o) => rectToBox(o, 0));
    const label = selectCurvedLabelAnchor(
        evalCurve,
        obstacleBoxes,
        request.LabelWidth ?? 0,
        request.LabelHeight ?? DEFAULT_LABEL_PILL_HEIGHT_PX,
        request.OccupiedLabelRects ?? [],
        request.LabelPlacement,
        request.AboveLineGap,
        request.LabelAnchor,
    );

    const xExt = computeCubicBezierExtrema1D(request.Source.X, c1.X, c2.X, request.Target.X);
    const yExt = computeCubicBezierExtrema1D(request.Source.Y, c1.Y, c2.Y, request.Target.Y);
    const minX = round2(Math.min(xExt.Min - ROUTE_STROKE_MARKER_MARGIN_PX, label.Rect.X));
    const minY = round2(Math.min(yExt.Min - ROUTE_STROKE_MARKER_MARGIN_PX, label.Rect.Y));
    const maxX = round2(Math.max(xExt.Max + ROUTE_STROKE_MARKER_MARGIN_PX, label.Rect.X + label.Rect.Width));
    const maxY = round2(Math.max(yExt.Max + ROUTE_STROKE_MARKER_MARGIN_PX, label.Rect.Y + label.Rect.Height));

    return {
        PathD: pathD,
        Points: [request.Source, midPoint, request.Target],
        SecondPoint: c1,
        PenultimatePoint: c2,
        Candidates: [midPoint],
        LabelPosition: label.Position,
        LabelPoint: label.Point,
        LabelRect: label.Rect,
        LabelOverlapsObstacle: label.Overlaps,
        Degraded: false,
        Bounds: {
            MinX: minX,
            MinY: minY,
            MaxX: maxX,
            MaxY: maxY,
            Width: Math.max(1, round2(maxX - minX)),
            Height: Math.max(1, round2(maxY - minY)),
        },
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
        undefined,
        request.LabelPlacement,
        request.AboveLineGap,
        request.LabelAnchor,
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
 * Resolves a concrete border point along `rect` for `side` and `offsetRatio` in `[0..1]`.
 * Never returns the rectangle interior; when `side === 'auto'`, resolves to `'right'` (or
 * toward `oppositeRect` when provided).
 */
export function ResolveDiagramPortPoint(
    rect: DiagramRect,
    side: DiagramSide,
    offsetRatio: number = 0.5,
    oppositeRect?: DiagramRect,
    isSource: boolean = true,
): DiagramPoint {
    const t = Math.max(0, Math.min(1, Number.isFinite(offsetRatio) ? offsetRatio : 0.5));
    const selfCenter: DiagramPoint = { X: rect.X + rect.Width / 2, Y: rect.Y + rect.Height / 2 };
    const oppCenter: DiagramPoint | null = oppositeRect
        ? { X: oppositeRect.X + oppositeRect.Width / 2, Y: oppositeRect.Y + oppositeRect.Height / 2 }
        : null;
    const concreteSide: ConcreteSide = side !== 'auto'
        ? side
        : oppCenter
          ? resolveSide(
                'auto',
                isSource ? selfCenter : oppCenter,
                isSource ? oppCenter : selfCenter,
                isSource,
            )
          : (isSource ? 'right' : 'left');
    switch (concreteSide) {
        case 'left': return { X: rect.X, Y: round2(rect.Y + rect.Height * t) };
        case 'right': return { X: rect.X + rect.Width, Y: round2(rect.Y + rect.Height * t) };
        case 'top': return { X: round2(rect.X + rect.Width * t), Y: rect.Y };
        case 'bottom': return { X: round2(rect.X + rect.Width * t), Y: rect.Y + rect.Height };
    }
}

function resolveDefaultConcreteSide(
    direction: 'input' | 'output' | 'both',
    defaultFlowDirection: DiagramLayoutDirection,
    omittedSideDefaults?: DiagramOmittedSideDefaults,
): ConcreteSide {
    if (direction === 'input') {
        return omittedSideDefaults?.Input ?? (defaultFlowDirection === 'horizontal' ? 'left' : 'top');
    }
    return omittedSideDefaults?.Output ?? (defaultFlowDirection === 'horizontal' ? 'right' : 'bottom');
}

/**
 * Returns a node's effective interactive port list: its declared `Ports` when non-empty,
 * or four bidirectional cardinal handles (`left`, `right`, `top`, `bottom`) shared
 * identically by DOM rendering, gesture previews, connection validation, and routing.
 */
export function GetEffectiveNodePorts(node: Pick<DiagramNode, 'ID' | 'Ports'>): DiagramPort[] {
    if (node.Ports && node.Ports.length > 0) {
        return node.Ports;
    }
    return [
        { ID: `${node.ID}-left`, Direction: 'both', Side: 'left', Multiple: true },
        { ID: `${node.ID}-right`, Direction: 'both', Side: 'right', Multiple: true },
        { ID: `${node.ID}-top`, Direction: 'both', Side: 'top', Multiple: true },
        { ID: `${node.ID}-bottom`, Direction: 'both', Side: 'bottom', Multiple: true },
    ];
}

/**
 * Authoritative L0 port placement calculator shared across DOM handle rendering,
 * live connect previews, orthogonal/curved routing, and SVG export.
 * Groups ports strictly by resolved concrete side so handles and wires always match.
 */
export function ComputeDiagramPortPlacements(
    node: Pick<DiagramNode, 'ID' | 'Position' | 'Size' | 'Ports'> & { Kind?: DiagramNode['Kind'] },
    rectOverride?: DiagramRect,
    defaultFlowDirection: DiagramLayoutDirection = 'horizontal',
    omittedSideDefaults?: DiagramOmittedSideDefaults,
): DiagramResolvedPortPlacement[] {
    const rect: DiagramRect = rectOverride ?? {
        X: node.Position.X,
        Y: node.Position.Y,
        Width: node.Size.Width,
        Height: node.Size.Height,
    };
    const ports = GetEffectiveNodePorts(node);
    if (ports.length === 0) return [];

    const resolvedSides = ports.map((port): ConcreteSide => {
        if (port.Side && port.Side !== 'auto') return port.Side;
        return resolveDefaultConcreteSide(port.Direction, defaultFlowDirection, omittedSideDefaults);
    });

    const bySide = new Map<ConcreteSide, number[]>();
    for (let i = 0; i < ports.length; i++) {
        const s = resolvedSides[i]!;
        const bucket = bySide.get(s) ?? [];
        bucket.push(i);
        bySide.set(s, bucket);
    }

    return ports.map((port, i) => {
        const side = resolvedSides[i]!;
        const siblings = bySide.get(side) ?? [i];
        const siblingIdx = siblings.indexOf(i);
        const rawRatio =
            port.OffsetRatio !== undefined && Number.isFinite(port.OffsetRatio)
                ? port.OffsetRatio
                : siblings.length > 1
                  ? (siblingIdx + 1) / (siblings.length + 1)
                  : 0.5;
        const ratio = Math.max(0, Math.min(1, rawRatio));
        return {
            Port: port,
            Side: side,
            Ratio: ratio,
            Point: resolveNodePortPoint(node.Kind, rect, side, ratio),
        };
    });
}

/**
 * Authoritative L0 connection validator enforcing node existence, non-self-loop,
 * effective port membership (including generated cardinal handles on `Ports: []` nodes),
 * enabled state, direction compatibility, and `Multiple === false` capacity.
 */
export function ValidateDiagramConnection(
    doc: Pick<DiagramDocument, 'Nodes' | 'Edges'>,
    sourceNodeID: string,
    sourcePortID: string | undefined,
    targetNodeID: string,
    targetPortID: string | undefined,
    options?: { AllowSelfLoop?: boolean },
): DiagramConnectionValidationResult {
    const srcKey = CanonicalDiagramKey(sourceNodeID);
    const tgtKey = CanonicalDiagramKey(targetNodeID);
    if (!options?.AllowSelfLoop && srcKey === tgtKey) {
        return { Valid: false, Reason: 'Cannot connect a node to itself.' };
    }
    const srcNode = doc.Nodes.find((n) => CanonicalDiagramKey(n.ID) === srcKey);
    const tgtNode = doc.Nodes.find((n) => CanonicalDiagramKey(n.ID) === tgtKey);
    if (!srcNode || !tgtNode) {
        return { Valid: false, Reason: 'Connection references a missing source or target node.' };
    }

    const isPortCapacityAvailable = (nodeKey: string, port: DiagramPort, asSource: boolean): boolean => {
        if (port.Multiple !== false) return true;
        const pKey = CanonicalDiagramKey(port.ID);
        return !doc.Edges.some((e) =>
            asSource
                ? CanonicalDiagramKey(e.SourceNodeID) === nodeKey && e.SourcePortID && CanonicalDiagramKey(e.SourcePortID) === pKey
                : CanonicalDiagramKey(e.TargetNodeID) === nodeKey && e.TargetPortID && CanonicalDiagramKey(e.TargetPortID) === pKey,
        );
    };

    const resolveEndpointPort = (
        node: DiagramNode,
        nodeKey: string,
        portID: string | undefined,
        neededDir: 'output' | 'input',
    ): DiagramPort | undefined | 'missing' | 'exhausted' => {
        const effectivePorts = GetEffectiveNodePorts(node);
        if (portID) {
            const pKey = CanonicalDiagramKey(portID);
            const found = effectivePorts.find((p) => CanonicalDiagramKey(p.ID) === pKey);
            return found ?? 'missing';
        }
        // When portID is omitted on a bare node (Ports: []), let endpoint geometry resolve automatically
        if (node.Ports.length === 0) return undefined;
        const compatible = node.Ports.filter((p) => !p.Disabled && (p.Direction === neededDir || p.Direction === 'both'));
        if (compatible.length === 0) return undefined;
        const available = compatible.find((p) => isPortCapacityAvailable(nodeKey, p, neededDir === 'output'));
        return available ?? 'exhausted';
    };

    const srcPort = resolveEndpointPort(srcNode, srcKey, sourcePortID, 'output');
    if (srcPort === 'missing') {
        return { Valid: false, Reason: `Source port "${sourcePortID}" does not belong to node "${srcNode.ID}".` };
    }
    if (srcPort === 'exhausted') {
        return { Valid: false, Reason: `All output ports on node "${srcNode.ID}" are at capacity.` };
    }
    const tgtPort = resolveEndpointPort(tgtNode, tgtKey, targetPortID, 'input');
    if (tgtPort === 'missing') {
        return { Valid: false, Reason: `Target port "${targetPortID}" does not belong to node "${tgtNode.ID}".` };
    }
    if (tgtPort === 'exhausted') {
        return { Valid: false, Reason: `All input ports on node "${tgtNode.ID}" are at capacity.` };
    }

    if (srcNode.Ports.length > 0 && !srcPort) {
        return { Valid: false, Reason: `Source node "${srcNode.ID}" has no enabled output port.` };
    }
    if (tgtNode.Ports.length > 0 && !tgtPort) {
        return { Valid: false, Reason: `Target node "${tgtNode.ID}" has no enabled input port.` };
    }
    if (srcPort?.Disabled) {
        return { Valid: false, Reason: `Source port "${srcPort.ID}" is disabled.` };
    }
    if (tgtPort?.Disabled) {
        return { Valid: false, Reason: `Target port "${tgtPort.ID}" is disabled.` };
    }
    if (srcPort && srcPort.Direction === 'input') {
        return { Valid: false, Reason: `Cannot start a connector from input-only port "${srcPort.ID}".` };
    }
    if (tgtPort && tgtPort.Direction === 'output') {
        return { Valid: false, Reason: `Cannot end a connector on output-only port "${tgtPort.ID}".` };
    }

    if (srcPort && !isPortCapacityAvailable(srcKey, srcPort, true)) {
        return { Valid: false, Reason: `Source port "${srcPort.ID}" allows only one outgoing connection.` };
    }
    if (tgtPort && !isPortCapacityAvailable(tgtKey, tgtPort, false)) {
        return { Valid: false, Reason: `Target port "${tgtPort.ID}" allows only one incoming connection.` };
    }

    return { Valid: true, SourcePort: srcPort, TargetPort: tgtPort };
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
    /** Optional incremental spatial route cache updated and pruned atomically during this pass. */
    Cache?: DiagramRouteCache;
    /** Optional omitted-side defaults for hosts whose ports default differently (e.g. Foblex top/bottom). */
    OmittedSideDefaults?: DiagramOmittedSideDefaults;
}

/**
 * Converts full node bounding rectangles into solid obstacle rectangles for routing
 * and label avoidance: `lifeline` nodes obstruct only their participant header box
 * so horizontal sequence messages connect freely to the vertical dashed lifeline stems.
 */
export function ResolveDiagramSolidObstacleRects(
    nodes: readonly (Pick<DiagramNode, 'ID' | 'Position' | 'Size'> & { Kind?: DiagramNode['Kind'] })[],
    rects: readonly DiagramObstacleRect[],
): DiagramObstacleRect[] {
    const kindByID = new DiagramIdMap<DiagramNode['Kind'] | undefined>();
    for (const node of nodes) kindByID.Set(node.ID, node.Kind);
    return rects.map((rect) =>
        kindByID.Get(rect.ID) === 'lifeline'
            ? { ...rect, Height: round2(computeLifelineHeaderHeight(rect)) }
            : rect,
    );
}

/**
 * Resolves the label placement strategy for an edge between two resolved endpoints.
 * Messages connecting two `lifeline` stems place labels above the line so the connector
 * shaft and end marker stay unobstructed even when labels exceed the column pitch.
 */
export function ResolveEdgeLabelPlacement(
    srcKind: DiagramNode['Kind'] | undefined,
    srcRect: DiagramRect,
    srcPoint: DiagramPoint,
    tgtKind: DiagramNode['Kind'] | undefined,
    tgtRect: DiagramRect,
    tgtPoint: DiagramPoint,
    label: string | undefined,
    strokeWidth?: number,
): { LabelPlacement: DiagramLabelPlacement; AboveLineGap?: number } {
    if (
        Boolean(label?.trim()) &&
        isPointOnLifelineStem(srcKind, srcRect, srcPoint) &&
        isPointOnLifelineStem(tgtKind, tgtRect, tgtPoint)
    ) {
        return { LabelPlacement: 'above-line', AboveLineGap: computeAboveLineLabelGap(strokeWidth) };
    }
    return { LabelPlacement: 'on-line' };
}

/**
 * Resolves the concrete attachment side and port offset ratio for one endpoint of an edge,
 * anchoring lifeline stem ports to the dashed lifeline centre X and all other nodes to their border.
 */
export function ResolveEdgeEndpointGeometry(
    node: Pick<DiagramNode, 'ID' | 'Position' | 'Size' | 'Ports'> & { Kind?: DiagramNode['Kind'] },
    rect: DiagramRect,
    portID: string | undefined,
    explicitSide: DiagramSide | undefined,
    direction: 'output' | 'input',
    defaultFlowDirection: DiagramLayoutDirection,
    options?: {
        OppositeRect?: DiagramRect;
        OmittedSideDefaults?: DiagramOmittedSideDefaults;
    },
): { Point: DiagramPoint; Side: DiagramConcreteSide } {
    const placements = ComputeDiagramPortPlacements(node, rect, defaultFlowDirection, options?.OmittedSideDefaults);
    const matched = portID
        ? placements.find((p) => CanonicalDiagramKey(p.Port.ID) === CanonicalDiagramKey(portID))
        : undefined;

    if (matched) {
        // Rendered handle placement is always authoritative for matched ports (both concrete and 'auto')
        return {
            Point: matched.Point,
            Side: matched.Side,
        };
    }

    let concreteSide: ConcreteSide;
    if (explicitSide && explicitSide !== 'auto') {
        concreteSide = explicitSide;
    } else if (explicitSide === 'auto' && options?.OppositeRect) {
        const selfCenter: DiagramPoint = { X: rect.X + rect.Width / 2, Y: rect.Y + rect.Height / 2 };
        const oppCenter: DiagramPoint = {
            X: options.OppositeRect.X + options.OppositeRect.Width / 2,
            Y: options.OppositeRect.Y + options.OppositeRect.Height / 2,
        };
        // resolveSide expects (sourceCenter, targetCenter, isSource)
        concreteSide = direction === 'output'
            ? resolveSide('auto', selfCenter, oppCenter, true)
            : resolveSide('auto', oppCenter, selfCenter, false);
    } else {
        concreteSide = resolveDefaultConcreteSide(direction, defaultFlowDirection, options?.OmittedSideDefaults);
    }

    return {
        Point: resolveNodePortPoint(node.Kind, rect, concreteSide, 0.5),
        Side: concreteSide,
    };
}

/**
 * Routes all edges in a `DiagramDocument` in a single authoritative pass, sharing
 * obstacle geometry, optional spatial caching, and accumulating occupied label pill rects
 * so sibling labels do not stack on top of one another.
 */
export function ComputeDiagramRoutes(
    doc: Pick<DiagramDocument, 'Nodes' | 'Edges' | 'Direction' | 'DefaultRouting'>,
    options?: ComputeDiagramRoutesOptions,
): DiagramIdMap<DiagramRouteResult> {
    const routes = new DiagramIdMap<DiagramRouteResult>();
    const cache = options?.Cache;
    const nodeRects = BuildDiagramObstacleRects(doc.Nodes, options?.MeasuredSizes, options?.FallbackNodeSize);
    const obstacles = ResolveDiagramSolidObstacleRects(doc.Nodes, nodeRects);
    if (cache) {
        cache.SetObstacles(obstacles);
        cache.PruneEdges(new DiagramIdSet(doc.Edges.map((e) => e.ID)));
    }
    if (doc.Edges.length === 0 || doc.Nodes.length === 0) return routes;

    const nodeByID = new DiagramIdMap<DiagramNode>();
    const rectByID = new DiagramIdMap<DiagramObstacleRect>();
    for (const node of doc.Nodes) nodeByID.Set(node.ID, node);
    for (const rect of nodeRects) rectByID.Set(rect.ID, rect);

    const flowDir = options?.DefaultDirection ?? doc.Direction ?? 'horizontal';
    const defaultRouting = options?.DefaultRouting ?? doc.DefaultRouting ?? 'orthogonal';
    const occupiedLabels: DiagramRect[] = [];

    const inDegreeByNode = new Map<string, number>();
    const outDegreeByNode = new Map<string, number>();
    for (const e of doc.Edges) {
        const sk = CanonicalDiagramKey(e.SourceNodeID);
        const tk = CanonicalDiagramKey(e.TargetNodeID);
        outDegreeByNode.set(sk, (outDegreeByNode.get(sk) ?? 0) + 1);
        inDegreeByNode.set(tk, (inDegreeByNode.get(tk) ?? 0) + 1);
    }

    for (const edge of doc.Edges) {
        const srcNode = nodeByID.Get(edge.SourceNodeID);
        const tgtNode = nodeByID.Get(edge.TargetNodeID);
        const srcRect = rectByID.Get(edge.SourceNodeID);
        const tgtRect = rectByID.Get(edge.TargetNodeID);
        if (!srcNode || !tgtNode || !srcRect || !tgtRect) continue;

        const src = ResolveEdgeEndpointGeometry(srcNode, srcRect, edge.SourcePortID, edge.SourceSide, 'output', flowDir, {
            OppositeRect: tgtRect,
            OmittedSideDefaults: options?.OmittedSideDefaults,
        });
        const tgt = ResolveEdgeEndpointGeometry(tgtNode, tgtRect, edge.TargetPortID, edge.TargetSide, 'input', flowDir, {
            OppositeRect: srcRect,
            OmittedSideDefaults: options?.OmittedSideDefaults,
        });
        const labelSize = edge.Label && options?.EstimateLabelSize
            ? options.EstimateLabelSize(edge.Label)
            : { Width: 0, Height: DEFAULT_LABEL_PILL_HEIGHT_PX };
        const labelStyle = ResolveEdgeLabelPlacement(
            srcNode.Kind,
            srcRect,
            src.Point,
            tgtNode.Kind,
            tgtRect,
            tgt.Point,
            edge.Label,
            edge.StrokeWidth,
        );
        const srcOutDeg = outDegreeByNode.get(CanonicalDiagramKey(edge.SourceNodeID)) ?? 0;
        const tgtInDeg = inDegreeByNode.get(CanonicalDiagramKey(edge.TargetNodeID)) ?? 0;
        // Converging fan-in edges naturally place pills on their source-unique segment unless overridden (§5.3, F-4).
        const effectiveLabelAnchor: DiagramEdgeLabelAnchor | undefined =
            edge.LabelAnchor ?? (edge.Label && tgtInDeg > 1 && srcOutDeg <= 1 ? 'start' : undefined);

        const req: Omit<DiagramRouteRequest, 'Obstacles'> = {
            Source: src.Point,
            SourceSide: src.Side,
            Target: tgt.Point,
            TargetSide: tgt.Side,
            Routing: edge.Routing ?? defaultRouting,
            Radius: options?.Radius,
            Offset: options?.Offset,
            Clearance: options?.Clearance,
            LabelWidth: labelSize.Width,
            LabelHeight: labelSize.Height || DEFAULT_LABEL_PILL_HEIGHT_PX,
            LabelPlacement: labelStyle.LabelPlacement,
            LabelAnchor: effectiveLabelAnchor,
            AboveLineGap: labelStyle.AboveLineGap,
            OccupiedLabelRects: occupiedLabels,
            Waypoints: edge.Waypoints,
            SourceObstacleID: srcNode.ID,
            TargetObstacleID: tgtNode.ID,
        };

        const routed = cache
            ? cache.GetOrCompute(edge.ID, srcNode.ID, tgtNode.ID, req)
            : ComputeDiagramEdgeRoute({ ...req, Obstacles: obstacles });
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
    WireFingerprint: string;
    EffectiveClearance: number;
    WireResult: DiagramRouteResult;
    WireBounds: DiagramBounds;
    Routing: DiagramEdgeRouting;
    SourcePoint: DiagramPoint;
    TargetPoint: DiagramPoint;
}

/**
 * Incremental spatial route cache keeping interactive dragging fast on dense graphs.
 * Caches wire geometry independently of sibling label occupancy, stores immutable
 * obstacle coordinate snapshots, uses per-entry clearance margins, and supports
 * pruning deleted edges on every pass.
 */
export class DiagramRouteCache {
    private readonly entries = new DiagramIdMap<CachedRouteEntry>();
    private obstacles: DiagramObstacleRect[] = [];
    private obstacleByID = new DiagramIdMap<DiagramObstacleRect>();
    private realObstacleBoxes: DiagramInflatedBox[] = [];

    public SetObstacles(rects: readonly DiagramObstacleRect[]): void {
        const changedRects: DiagramRect[] = [];
        const movedNodeKeys = new Set<string>();
        const nextCloned: DiagramObstacleRect[] = [];
        const nextByID = new DiagramIdMap<DiagramObstacleRect>();

        for (const rect of rects) {
            const snap: DiagramObstacleRect = {
                ID: rect.ID,
                X: rect.X,
                Y: rect.Y,
                Width: rect.Width,
                Height: rect.Height,
            };
            nextCloned.push(snap);
            nextByID.Set(snap.ID, snap);
            const prev = this.obstacleByID.Get(snap.ID);
            if (!prev || prev.X !== snap.X || prev.Y !== snap.Y || prev.Width !== snap.Width || prev.Height !== snap.Height) {
                movedNodeKeys.add(CanonicalDiagramKey(snap.ID));
                if (prev) changedRects.push(prev);
                changedRects.push(snap);
            }
        }
        for (const prev of this.obstacles) {
            if (!nextByID.Has(prev.ID)) {
                movedNodeKeys.add(CanonicalDiagramKey(prev.ID));
                changedRects.push(prev);
            }
        }

        this.obstacles = nextCloned;
        this.obstacleByID = nextByID;
        this.realObstacleBoxes = nextCloned
            .filter((r) => r.Width > 0 && r.Height > 0)
            .map((r) => rectToBox(r, 0));
        if (movedNodeKeys.size > 0) {
            this.invalidateAffected(movedNodeKeys, changedRects);
        }
    }

    public GetObstacles(): readonly DiagramObstacleRect[] {
        return this.obstacles;
    }

    /** Removes cached entries whose edge IDs are no longer in `activeEdgeIDs`. */
    public PruneEdges(activeEdgeIDs: DiagramIdSet): void {
        const stale: string[] = [];
        for (const entry of this.entries.Values()) {
            if (!activeEdgeIDs.Has(entry.EdgeID)) {
                stale.push(entry.EdgeID);
            }
        }
        for (const id of stale) {
            this.entries.Delete(id);
        }
    }

    public GetOrCompute(
        edgeID: string,
        sourceNodeID: string,
        targetNodeID: string,
        request: Omit<DiagramRouteRequest, 'Obstacles'>,
    ): DiagramRouteResult {
        const wireFingerprint = buildWireFingerprint(request);
        const routing: DiagramEdgeRouting = request.Routing ?? 'orthogonal';
        const effectiveClearance = Math.max(MIN_CLEARANCE_PX, request.Clearance ?? DEFAULT_ORTHOGONAL_CLEARANCE);
        let entry = this.entries.Get(edgeID);

        if (!entry || entry.WireFingerprint !== wireFingerprint) {
            const fullRequest: DiagramRouteRequest = {
                ...request,
                Obstacles: this.obstacles,
                SourceObstacleID: request.SourceObstacleID ?? sourceNodeID,
                TargetObstacleID: request.TargetObstacleID ?? targetNodeID,
                OccupiedLabelRects: undefined,
            };
            const computed = ComputeDiagramEdgeRoute({
                ...fullRequest,
                LabelWidth: 0,
                LabelHeight: 0,
            });
            let wireOnlyBounds: DiagramBounds;
            if (routing === 'curved') {
                const xExt = computeCubicBezierExtrema1D(request.Source.X, computed.SecondPoint.X, computed.PenultimatePoint.X, request.Target.X);
                const yExt = computeCubicBezierExtrema1D(request.Source.Y, computed.SecondPoint.Y, computed.PenultimatePoint.Y, request.Target.Y);
                const minX = round2(xExt.Min - ROUTE_STROKE_MARKER_MARGIN_PX);
                const minY = round2(yExt.Min - ROUTE_STROKE_MARKER_MARGIN_PX);
                const maxX = round2(xExt.Max + ROUTE_STROKE_MARKER_MARGIN_PX);
                const maxY = round2(yExt.Max + ROUTE_STROKE_MARKER_MARGIN_PX);
                wireOnlyBounds = { MinX: minX, MinY: minY, MaxX: maxX, MaxY: maxY, Width: Math.max(1, round2(maxX - minX)), Height: Math.max(1, round2(maxY - minY)) };
            } else {
                wireOnlyBounds = computePointsBounds(computed.Points);
            }
            entry = {
                EdgeID: edgeID,
                SourceNodeKey: CanonicalDiagramKey(sourceNodeID),
                TargetNodeKey: CanonicalDiagramKey(targetNodeID),
                WireFingerprint: wireFingerprint,
                EffectiveClearance: effectiveClearance,
                WireResult: computed,
                WireBounds: wireOnlyBounds,
                Routing: routing,
                SourcePoint: { ...request.Source },
                TargetPoint: { ...request.Target },
            };
            this.entries.Set(edgeID, entry);
        }

        // Always compute fresh label placement against current label dimensions and occupied sibling labels
        const inflatedForLabel = this.obstacles
            .filter((r) => r.Width > 0 && r.Height > 0)
            .map((r) => rectToBox(r, effectiveClearance));
        const label = entry.Routing === 'curved'
            ? selectCurvedLabelAnchor(
                (t: number): DiagramPoint => {
                    const mt = 1 - t;
                    const p0 = entry!.SourcePoint;
                    const c1 = entry!.WireResult.SecondPoint;
                    const c2 = entry!.WireResult.PenultimatePoint;
                    const p3 = entry!.TargetPoint;
                    return {
                        X: round2(mt * mt * mt * p0.X + 3 * mt * mt * t * c1.X + 3 * mt * t * t * c2.X + t * t * t * p3.X),
                        Y: round2(mt * mt * mt * p0.Y + 3 * mt * mt * t * c1.Y + 3 * mt * t * t * c2.Y + t * t * t * p3.Y),
                    };
                },
                this.realObstacleBoxes,
                request.LabelWidth ?? 0,
                request.LabelHeight ?? DEFAULT_LABEL_PILL_HEIGHT_PX,
                request.OccupiedLabelRects ?? [],
                request.LabelPlacement,
                request.AboveLineGap,
                request.LabelAnchor,
            )
            : SelectDiagramLabelAnchor(
                entry.WireResult.Points,
                entry.Routing === 'orthogonal' ? inflatedForLabel : this.realObstacleBoxes,
                request.LabelWidth ?? 0,
                request.LabelHeight ?? DEFAULT_LABEL_PILL_HEIGHT_PX,
                request.OccupiedLabelRects ?? [],
                this.realObstacleBoxes,
                request.LabelPlacement,
                request.AboveLineGap,
                request.LabelAnchor,
            );

        const minX = round2(Math.min(entry.WireBounds.MinX, label.Rect.X));
        const minY = round2(Math.min(entry.WireBounds.MinY, label.Rect.Y));
        const maxX = round2(Math.max(entry.WireBounds.MaxX, label.Rect.X + label.Rect.Width));
        const maxY = round2(Math.max(entry.WireBounds.MaxY, label.Rect.Y + label.Rect.Height));

        return {
            ...entry.WireResult,
            LabelPosition: label.Position,
            LabelPoint: label.Point,
            LabelRect: label.Rect,
            LabelOverlapsObstacle: label.Overlaps,
            Bounds: {
                MinX: minX,
                MinY: minY,
                MaxX: maxX,
                MaxY: maxY,
                Width: Math.max(1, round2(maxX - minX)),
                Height: Math.max(1, round2(maxY - minY)),
            },
        };
    }

    public InvalidateAll(): void {
        this.entries.Clear();
    }

    public get Size(): number {
        return this.entries.Size;
    }

    private invalidateAffected(movedNodeKeys: ReadonlySet<string>, changedRects: readonly DiagramRect[]): void {
        const toDelete: string[] = [];
        for (const entry of this.entries.Values()) {
            if (movedNodeKeys.has(entry.SourceNodeKey) || movedNodeKeys.has(entry.TargetNodeKey)) {
                toDelete.push(entry.EdgeID);
                continue;
            }
            const routeRect: DiagramRect = {
                X: entry.WireBounds.MinX,
                Y: entry.WireBounds.MinY,
                Width: entry.WireBounds.Width,
                Height: entry.WireBounds.Height,
            };
            const margin = Math.max(entry.EffectiveClearance, DEFAULT_ORTHOGONAL_CLEARANCE) + 8;
            if (changedRects.some((r) => rectsOverlap(routeRect, rectToBox(r, margin)))) {
                toDelete.push(entry.EdgeID);
            }
        }
        for (const id of toDelete) {
            this.entries.Delete(id);
        }
    }
}

function buildWireFingerprint(request: Omit<DiagramRouteRequest, 'Obstacles'>): string {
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
        request.FanOutBusOffset ?? '',
        request.SourceObstacleID ? CanonicalDiagramKey(request.SourceObstacleID) : '',
        request.TargetObstacleID ? CanonicalDiagramKey(request.TargetObstacleID) : '',
        wp,
    ].join('|');
}
