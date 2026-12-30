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
import {
    DEFAULT_OBSTACLE_GRID_CELL_PX,
    DiagramLabelSpatialGrid,
    DiagramObstacleSpatialIndex,
    OrthogonalSegmentHitsBox,
    type DiagramIndexedObstacle,
    type DiagramObstacleCorridorResult,
    type DiagramObstacleKind,
    type DiagramObstacleSpatialIndexOptions,
    type DiagramSpatialObstacleInput,
} from './route-obstacles.js';
import { RoutingMinHeap } from './routing-heap.js';
import type {
    DiagramBounds,
    DiagramCardinality,
    DiagramDocument,
    DiagramEdge,
    DiagramEdgeRouting,
    DiagramGroup,
    DiagramLayoutDirection,
    DiagramMarkerKind,
    DiagramNode,
    DiagramPoint,
    DiagramPort,
    DiagramRect,
    DiagramSide,
    DiagramSize,
} from './types.js';

export {
    DEFAULT_OBSTACLE_GRID_CELL_PX,
    DiagramLabelSpatialGrid,
    DiagramObstacleSpatialIndex,
    OrthogonalSegmentHitsBox,
    type DiagramIndexedObstacle,
    type DiagramObstacleCorridorResult,
    type DiagramObstacleKind,
    type DiagramObstacleSpatialIndexOptions,
    type DiagramSpatialObstacleInput,
};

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

/** Bounding rectangle of an obstacle node or header passed to the edge router. */
export interface DiagramObstacleRect extends DiagramRect {
    ID: string;
    /** Optional obstacle kind: `'header'` rects (e.g. SQL schema headers) are never treated as endpoints. */
    Kind?: DiagramObstacleKind;
}

/** Label positioning strategy relative to its connector path. */
export type DiagramLabelPlacement = 'on-line' | 'above-line';

/** Input parameters for routing a single diagram edge. */
export interface DiagramRouteRequest {
    Source: DiagramPoint;
    SourceSide: DiagramSide;
    Target: DiagramPoint;
    TargetSide: DiagramSide;
    Obstacles: readonly DiagramObstacleRect[];
    /** Optional prebuilt per-page spatial grid index reused across batch edges for O(local) corridor queries. */
    ObstacleIndex?: DiagramObstacleSpatialIndex;
    /** Optional non-endpoint header exclusion rects (e.g. SQL schema headers) that routes must never cross. */
    HeaderObstacles?: readonly DiagramObstacleRect[];
    /** Optional explicit row Y coordinates pinned into the Hanan visibility grid (e.g. ERD field rows). */
    PinnedRowYs?: readonly number[];
    /** Optional explicit column/gutter X coordinates pinned into the Hanan visibility grid. */
    PinnedXs?: readonly number[];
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
    /** Optional vertical clearance (px) between a horizontal connector line and an `'above-line'` label pill. */
    AboveLineGap?: number;
    /** Optional already-placed label bounding boxes so sibling edge pills avoid stacking on top of each other. */
    OccupiedLabelRects?: readonly DiagramRect[];
    /** Optional spatial grid of already-placed label rectangles for O(local) sibling label queries at scale. */
    OccupiedLabelGrid?: DiagramLabelSpatialGrid;
    /** Optional user-defined intermediate waypoints. */
    Waypoints?: readonly DiagramPoint[];
    /** Optional shared trunk distance from the source port for fan-out bus routing. */
    FanOutBusOffset?: number;
    /** Optional canonical obstacle ID of the source node card (avoids proximity mis-identification). */
    SourceObstacleID?: string;
    /** Optional canonical obstacle ID of the target node card (avoids proximity mis-identification). */
    TargetObstacleID?: string;
    /** Optional terminal start marker preserved for stub clearance and renderer consumption. */
    StartMarker?: DiagramMarkerKind;
    /** Optional terminal end marker preserved for stub clearance and renderer consumption. */
    EndMarker?: DiagramMarkerKind;
    /** Optional source endpoint ER cardinality preserved on the routed result. */
    SourceCardinality?: DiagramCardinality;
    /** Optional target endpoint ER cardinality preserved on the routed result. */
    TargetCardinality?: DiagramCardinality;
    /** Zero-based index among parallel edges sharing the same node pair (used for lane separation). */
    ParallelIndex?: number;
    /** Total count of parallel edges sharing the same node pair. */
    ParallelCount?: number;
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
    /** True when A* fell back to a perimeter or channel highway candidate (separate from Degraded). */
    UsedFallback?: boolean;
    /** True when the initial tight spatial corridor was widened once after obstruction. */
    CorridorWidened?: boolean;
    /** Resolved start marker preserved from request metadata. */
    StartMarker?: DiagramMarkerKind;
    /** Resolved end marker preserved from request metadata. */
    EndMarker?: DiagramMarkerKind;
    /** Resolved source ER cardinality preserved from request metadata. */
    SourceCardinality?: DiagramCardinality;
    /** Resolved target ER cardinality preserved from request metadata. */
    TargetCardinality?: DiagramCardinality;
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
/** Maximum candidate label anchor fractions tested per polyline segment to bound dense-graph label placement to O(1). */
const MAX_LABEL_CANDIDATE_FRACTIONS = 24; // Bounds per-segment candidate evaluation on dense 1,000-table ERDs.
/** Padding (px) between adjacent edge label pills when scoring sibling label clearance. */
const LABEL_SIBLING_PADDING_PX = 4; // Keeps neighboring FK edge labels visibly separated.
/** Spatial corridor margin (px) around endpoints used to prune irrelevant distant obstacles. */
const CORRIDOR_PRUNE_MARGIN_PX = 220;
/** Obstacle count above which adaptive corridor tightening activates on medium-density pages. */
const DENSE_CORRIDOR_THRESHOLD_MEDIUM = 60; // Preserves exact 220px corridor on small/medium diagrams.
/** Obstacle count above which aggressive corridor tightening activates on dense ERD pages (e.g. 1,000 tables). */
const DENSE_CORRIDOR_THRESHOLD_HIGH = 250; // Keeps Hanan axes focused on local gutters at 1,000-table scale.
/** Initial tightened corridor margin (px) for medium-density pages (61..250 obstacles). */
const DENSE_CORRIDOR_MARGIN_MEDIUM_PX = 140; // Captures adjacent card gutters without distant column noise.
/** Initial tightened corridor margin (px) for high-density pages (>250 obstacles). */
const DENSE_CORRIDOR_MARGIN_TIGHT_PX = 84; // Tight local gutter band before single widening retry.
/** Corridor widening multiplier applied once when the tight corridor is blocked. */
const CORRIDOR_WIDEN_MULTIPLIER = 2.5; // Single widening pass before full-index highway fallback (§5.5).
/** Minimum terminal stub length (px) reserved for crow's-foot / ER cardinality markers when space allows. */
const MIN_CARDINALITY_STUB_PX = 18; // Clears 14-16px crow's-foot / one-or-many marker glyphs before first elbow.
/** Default terminal stub length (px) reserved for non-cardinality markers when placing edge labels. */
const DEFAULT_TERMINAL_MARKER_STUB_PX = 14; // Keeps edge labels clear of standard arrowhead/diamond glyphs.
/** Half-thickness (px) of crow's-foot cardinality marker exclusion boxes during edge label placement. */
const CARDINALITY_MARKER_HALF_THICKNESS_PX = 8; // Covers half of 10-14px crow's-foot marker height plus visual margin.
/** Half-thickness (px) of standard terminal marker exclusion boxes during edge label placement. */
const DEFAULT_MARKER_HALF_THICKNESS_PX = 7; // Covers half of standard arrowhead marker height plus visual margin.
/** Lane separation increment (px) for parallel edges sharing the same node pair. */
const PARALLEL_LANE_STEP_PX = 6; // Visually separates parallel FK lines within shared inter-column gutters.
/** Default group/schema header band height (px) when building obstructing header rects. */
const DEFAULT_GROUP_HEADER_OBSTACLE_HEIGHT_PX = 36; // Matches SQL schema band header height in ERD & scene.ts.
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
    if (rect.Kind === 'header') return false;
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

function isCardinalityMarker(marker: DiagramMarkerKind | undefined, cardinality: DiagramCardinality | undefined): boolean {
    if (cardinality) return true;
    return (
        marker === 'crow-foot' ||
        marker === 'zero-or-one' ||
        marker === 'one' ||
        marker === 'zero-or-many' ||
        marker === 'one-or-many'
    );
}

function buildTerminalMarkerBox(
    tip: DiagramPoint,
    neighbor: DiagramPoint,
    length: number,
    halfThickness: number,
): DiagramInflatedBox | null {
    const dx = neighbor.X - tip.X;
    const dy = neighbor.Y - tip.Y;
    const segLen = Math.hypot(dx, dy);
    if (segLen < 1) return null;
    const span = Math.min(length, segLen);
    const ux = dx / segLen;
    const uy = dy / segLen;
    const endX = tip.X + ux * span;
    const endY = tip.Y + uy * span;
    const padX = Math.abs(uy) > 0.5 ? halfThickness : 0;
    const padY = Math.abs(ux) > 0.5 ? halfThickness : 0;
    return {
        Left: round2(Math.min(tip.X, endX) - padX),
        Right: round2(Math.max(tip.X, endX) + padX),
        Top: round2(Math.min(tip.Y, endY) - padY),
        Bottom: round2(Math.max(tip.Y, endY) + padY),
    };
}

function buildTerminalMarkerBoxes(
    points: readonly DiagramPoint[],
    request: Pick<DiagramRouteRequest, 'StartMarker' | 'EndMarker' | 'SourceCardinality' | 'TargetCardinality'>,
): DiagramInflatedBox[] {
    if (points.length < 2) return [];
    const boxes: DiagramInflatedBox[] = [];
    const hasSrcCard = isCardinalityMarker(request.StartMarker, request.SourceCardinality);
    const hasSrcMarker = hasSrcCard || (request.StartMarker !== undefined && request.StartMarker !== 'none');
    if (hasSrcMarker) {
        const box = buildTerminalMarkerBox(
            points[0]!,
            points[1]!,
            hasSrcCard ? MIN_CARDINALITY_STUB_PX : DEFAULT_TERMINAL_MARKER_STUB_PX,
            hasSrcCard ? CARDINALITY_MARKER_HALF_THICKNESS_PX : DEFAULT_MARKER_HALF_THICKNESS_PX,
        );
        if (box) boxes.push(box);
    }
    const hasTgtCard = isCardinalityMarker(request.EndMarker, request.TargetCardinality);
    const hasTgtMarker = hasTgtCard || (request.EndMarker !== undefined && request.EndMarker !== 'none');
    if (hasTgtMarker) {
        const box = buildTerminalMarkerBox(
            points[points.length - 1]!,
            points[points.length - 2]!,
            hasTgtCard ? MIN_CARDINALITY_STUB_PX : DEFAULT_TERMINAL_MARKER_STUB_PX,
            hasTgtCard ? CARDINALITY_MARKER_HALF_THICKNESS_PX : DEFAULT_MARKER_HALF_THICKNESS_PX,
        );
        if (box) boxes.push(box);
    }
    return boxes;
}

function buildEffectiveObstacleIndex(request: DiagramRouteRequest): DiagramObstacleSpatialIndex {
    const hasHeaders = Boolean(request.HeaderObstacles && request.HeaderObstacles.length > 0);
    if (request.ObstacleIndex && !hasHeaders) {
        return request.ObstacleIndex;
    }
    const combined: DiagramSpatialObstacleInput[] = [];
    if (request.ObstacleIndex) {
        for (const item of request.ObstacleIndex.GetAll()) {
            combined.push({ ID: item.ID, Kind: item.Kind, ...item.Rect });
        }
    } else {
        for (const obs of request.Obstacles) {
            combined.push(obs);
        }
    }
    if (request.HeaderObstacles) {
        for (const hdr of request.HeaderObstacles) {
            combined.push({ ...hdr, Kind: 'header' });
        }
    }
    return new DiagramObstacleSpatialIndex(combined);
}

function computeAdaptiveCorridorMargin(obstacleCount: number): number {
    if (obstacleCount > DENSE_CORRIDOR_THRESHOLD_HIGH) return DENSE_CORRIDOR_MARGIN_TIGHT_PX;
    if (obstacleCount > DENSE_CORRIDOR_THRESHOLD_MEDIUM) return DENSE_CORRIDOR_MARGIN_MEDIUM_PX;
    return CORRIDOR_PRUNE_MARGIN_PX;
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
    index: DiagramObstacleSpatialIndex,
    ownObstacleID?: string,
): number {
    let offset = initialOffset;
    const ownKey = ownObstacleID ? CanonicalDiagramKey(ownObstacleID) : null;
    const probeEnd = stepOut(port, side, initialOffset + REAL_OBSTACLE_STUB_GAP_PX + 2);
    const probeBox: DiagramInflatedBox = {
        Left: Math.min(port.X, probeEnd.X) - 2,
        Right: Math.max(port.X, probeEnd.X) + 2,
        Top: Math.min(port.Y, probeEnd.Y) - 2,
        Bottom: Math.max(port.Y, probeEnd.Y) + 2,
    };
    const nearby = index.QueryRect(probeBox);
    for (const item of nearby) {
        const rect = item.Rect;
        if (item.Kind !== 'header') {
            if (ownKey && item.CanonicalKey === ownKey) continue;
            if (!ownKey && pointOnOutgoingBorder(port, side, rect, ENDPOINT_TOLERANCE_PX)) continue;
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

function prepareIndexedObstacles(
    items: readonly DiagramIndexedObstacle[],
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
): PreparedObstacle[] {
    const endpointClearance = Math.min(clearance, Math.max(0, minEndpointOffset - 1));
    const prepared: PreparedObstacle[] = [];
    for (const item of items) {
        const obsRect: DiagramObstacleRect = { ID: item.ID, Kind: item.Kind, ...item.Rect };
        const isEndpoint = isEndpointObstacle(obsRect, source, target, srcSide, tgtSide, sourceObstacleID, targetObstacleID);
        const real = item.Box;
        let inflated = rectToBox(item.Rect, isEndpoint ? endpointClearance : clearance);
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
    extraPinnedXs?: readonly number[],
    extraPinnedYs?: readonly number[],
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
    for (const px of extraPinnedXs ?? []) {
        if (Number.isFinite(px)) {
            rawXs.push(px);
            pinnedXs.push(px);
        }
    }
    for (const py of extraPinnedYs ?? []) {
        if (Number.isFinite(py)) {
            rawYs.push(py);
            pinnedYs.push(py);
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
    extraPinnedXs?: readonly number[],
    extraPinnedYs?: readonly number[],
): DiagramPoint[] | null {
    const { Xs: xs, Ys: ys } = buildHananAxes(s1, t1, boxes, fanOutBusOffset, srcSide, extraPinnedXs, extraPinnedYs);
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

    const polyBounds = computePointsBounds(points, undefined, Math.max(halfW, halfH) + LABEL_SIBLING_PADDING_PX + 8);
    const polyBox: DiagramInflatedBox = {
        Left: polyBounds.MinX,
        Right: polyBounds.MaxX,
        Top: polyBounds.MinY,
        Bottom: polyBounds.MaxY,
    };
    const occupiedBoxes: DiagramInflatedBox[] = [];
    for (let i = 0; i < occupiedLabels.length; i++) {
        const r = occupiedLabels[i]!;
        if (rectsOverlap(r, polyBox)) {
            occupiedBoxes.push(rectToBox(r, LABEL_SIBLING_PADDING_PX));
        }
    }
    const realBoxes = realObstacleBoxes ?? obstacleBoxes;
    const hasDistinctHalo = realObstacleBoxes !== undefined;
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
        const segBlocked = segmentBlocked(a, b, realBoxes);
        const offsetAbove = labelPlacement === 'above-line' && isHoriz;
        const sampleFractions = collectLabelSampleFractions(
            a,
            b,
            len,
            isHoriz,
            isVert,
            halfW,
            halfH,
            occupiedBoxes,
            realBoxes,
            baseSampleFractions,
        );

        for (const frac of sampleFractions) {
            const wirePt: DiagramPoint = { X: round2(a.X + (b.X - a.X) * frac), Y: round2(a.Y + (b.Y - a.Y) * frac) };
            const pt: DiagramPoint = offsetAbove
                ? { X: wirePt.X, Y: round2(wirePt.Y - halfH - gap) }
                : wirePt;
            const pillRect = makeRect(pt);
            const hitsReal = realBoxes.some((box) => rectsOverlap(pillRect, box));
            const hitsHalo = hasDistinctHalo ? obstacleBoxes.some((box) => rectsOverlap(pillRect, box)) : hitsReal;
            const hitsLabel = occupiedBoxes.some((box) => rectsOverlap(pillRect, box));
            const hitsOwnWire = labelPlacement === 'above-line' && polylineIntersectsLabelRect(points, pillRect);

            let score = len;
            if (isHoriz) score *= 1.8;
            if (isInterior) score *= 1.1;
            if (labelWidth > 0 && isHoriz && len >= labelWidth + 16) score *= 1.5;
            if (Math.abs(frac - 0.5) < 0.01) score *= 1.08;
            if (hitsLabel) score *= 0.08;
            if (hitsReal) score *= 0.04;
            else if (hitsHalo) score *= 0.72;
            if (hitsOwnWire) score *= 0.05;
            if (segBlocked) score *= 0.08;

            if (score > bestScore) {
                bestScore = score;
                bestPos = Math.max(0.14, Math.min(0.86, (acc + len * frac) / totalLen));
                bestPoint = pt;
                bestOverlaps = hitsReal || hitsLabel || hitsOwnWire;
            }
        }
        acc += len;
    }

    return { Position: round2(bestPos), Point: bestPoint, Rect: makeRect(bestPoint), Overlaps: bestOverlaps };
}

function collectLabelSampleFractions(
    a: DiagramPoint,
    b: DiagramPoint,
    len: number,
    isHoriz: boolean,
    isVert: boolean,
    halfW: number,
    halfH: number,
    occupiedBoxes: readonly DiagramInflatedBox[],
    realBoxes: readonly DiagramInflatedBox[],
    baseFractions: readonly number[],
): number[] {
    const fractions = [...baseFractions];
    if (len >= 180) {
        fractions.push(0.1, 0.3, 0.7, 0.9);
    }
    if (occupiedBoxes.length === 0 && realBoxes.length === 0) return fractions;

    const segLeft = Math.min(a.X, b.X) - halfW - 6;
    const segRight = Math.max(a.X, b.X) + halfW + 6;
    const segTop = Math.min(a.Y, b.Y) - halfH - 6;
    const segBottom = Math.max(a.Y, b.Y) + halfH + 6;

    const addEscapeFractions = (boxes: readonly DiagramInflatedBox[]): void => {
        if (isHoriz && Math.abs(b.X - a.X) > 1) {
            const dx = b.X - a.X;
            for (const box of boxes) {
                if (fractions.length >= MAX_LABEL_CANDIDATE_FRACTIONS) return;
                if (box.Right < segLeft || box.Left > segRight || box.Bottom < segTop || box.Top > segBottom) continue;
                for (const targetX of [box.Left - halfW - 4, box.Right + halfW + 4]) {
                    if (fractions.length >= MAX_LABEL_CANDIDATE_FRACTIONS) return;
                    const f = (targetX - a.X) / dx;
                    if (f >= 0.08 && f <= 0.92) fractions.push(f);
                }
            }
        } else if (isVert && Math.abs(b.Y - a.Y) > 1) {
            const dy = b.Y - a.Y;
            for (const box of boxes) {
                if (fractions.length >= MAX_LABEL_CANDIDATE_FRACTIONS) return;
                if (box.Right < segLeft || box.Left > segRight || box.Bottom < segTop || box.Top > segBottom) continue;
                for (const targetY of [box.Top - halfH - 4, box.Bottom + halfH + 4]) {
                    if (fractions.length >= MAX_LABEL_CANDIDATE_FRACTIONS) return;
                    const f = (targetY - a.Y) / dy;
                    if (f >= 0.08 && f <= 0.92) fractions.push(f);
                }
            }
        }
    };

    addEscapeFractions(occupiedBoxes);
    addEscapeFractions(realBoxes);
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

function collectSelfLoopPins(
    request: DiagramRouteRequest,
    index: DiagramObstacleSpatialIndex,
    clearance: number,
): { Xs: number[]; Ys: number[] } {
    if (
        !request.SourceObstacleID ||
        !request.TargetObstacleID ||
        CanonicalDiagramKey(request.SourceObstacleID) !== CanonicalDiagramKey(request.TargetObstacleID)
    ) {
        return { Xs: [], Ys: [] };
    }
    const card = index.GetByID(request.SourceObstacleID);
    if (!card) return { Xs: [], Ys: [] };
    const pad = Math.max(MIN_CLEARANCE_PX, clearance);
    return {
        Xs: [card.Box.Left - pad, card.Box.Right + pad],
        Ys: [card.Box.Top - pad, card.Box.Bottom + pad],
    };
}

function findObstacleFreeHighway(
    index: DiagramObstacleSpatialIndex,
    src: DiagramPoint,
    s1: DiagramPoint,
    t1: DiagramPoint,
    tgt: DiagramPoint,
    srcSide: ConcreteSide,
    tgtSide: ConcreteSide,
    clearance: number,
    parallelShift: number,
): DiagramPoint[] | null {
    const gb = index.GlobalBounds;
    const minX = Math.min(s1.X, t1.X);
    const maxX = Math.max(s1.X, t1.X);
    const minY = Math.min(s1.Y, t1.Y);
    const maxY = Math.max(s1.Y, t1.Y);

    const hChannels = index.FindClearHorizontalChannels(minX, maxX, [s1.Y, t1.Y, (s1.Y + t1.Y) / 2], clearance);
    const vChannels = index.FindClearVerticalChannels(minY, maxY, [s1.X, t1.X, (s1.X + t1.X) / 2], clearance);
    if (gb) {
        hChannels.push(gb.Top - OUTER_CORRIDOR_PADDING_PX - parallelShift, gb.Bottom + OUTER_CORRIDOR_PADDING_PX + parallelShift);
        vChannels.push(gb.Left - OUTER_CORRIDOR_PADDING_PX - parallelShift, gb.Right + OUTER_CORRIDOR_PADDING_PX + parallelShift);
    }

    const candidates: DiagramPoint[][] = [];
    // 1. Direct horizontal transit via s1.X -> transitY -> t1.X
    for (const ty of hChannels) {
        candidates.push([src, s1, { X: s1.X, Y: ty }, { X: t1.X, Y: ty }, t1, tgt]);
    }
    // 2. Direct vertical transit via s1.Y -> transitX -> t1.Y
    for (const tx of vChannels) {
        candidates.push([src, s1, { X: tx, Y: s1.Y }, { X: tx, Y: t1.Y }, t1, tgt]);
    }
    // 3. Outer wrap via clear vertical gutters around global horizontal perimeter (escapes blocked columns & headers)
    if (gb) {
        const srcExitXs = index.FindClearVerticalChannels(gb.Top - OUTER_CORRIDOR_PADDING_PX, gb.Bottom + OUTER_CORRIDOR_PADDING_PX, [s1.X], clearance);
        const tgtExitXs = index.FindClearVerticalChannels(gb.Top - OUTER_CORRIDOR_PADDING_PX, gb.Bottom + OUTER_CORRIDOR_PADDING_PX, [t1.X], clearance);
        const topY = gb.Top - OUTER_CORRIDOR_PADDING_PX - parallelShift;
        const botY = gb.Bottom + OUTER_CORRIDOR_PADDING_PX + parallelShift;
        const exitXs = srcExitXs.slice(0, 2);
        const entryXs = tgtExitXs.slice(0, 2);
        for (const ex of exitXs) {
            for (const nx of entryXs) {
                for (const py of [topY, botY]) {
                    candidates.push([src, s1, { X: ex, Y: s1.Y }, { X: ex, Y: py }, { X: nx, Y: py }, { X: nx, Y: t1.Y }, t1, tgt]);
                }
            }
        }
    }

    let best: DiagramPoint[] | null = null;
    let bestLen = Number.POSITIVE_INFINITY;
    const isSrcVert = srcSide === 'top' || srcSide === 'bottom';
    const isTgtVert = tgtSide === 'top' || tgtSide === 'bottom';
    void isSrcVert;
    void isTgtVert;

    for (const raw of candidates) {
        const simplified = simplifyPolyline(raw);
        if (index.CountRealCollisions(simplified) === 0) {
            const len = polylineLength(simplified);
            if (len < bestLen) {
                bestLen = len;
                best = simplified;
            }
        }
    }
    return best;
}

/**
 * Computes an obstacle-avoiding orthogonal route with corridor-indexed A*,
 * card/header exclusions, row coordinate pinning, terminal marker stub clearance,
 * rounded elbows, and exact full-index collision verification (§5.5, §6.8).
 */
export function ComputeOrthogonalRoute(request: DiagramRouteRequest): DiagramRouteResult {
    const radius = request.Radius ?? DEFAULT_ORTHOGONAL_RADIUS;
    const requestedOffset = Math.max(MIN_REQUESTED_OFFSET_PX, request.Offset ?? DEFAULT_ORTHOGONAL_OFFSET);
    const clearance = Math.max(MIN_CLEARANCE_PX, request.Clearance ?? DEFAULT_ORTHOGONAL_CLEARANCE);

    const srcSide = resolveSide(request.SourceSide, request.Source, request.Target, true);
    const tgtSide = resolveSide(request.TargetSide, request.Source, request.Target, false);

    const index = buildEffectiveObstacleIndex(request);
    const hasSrcCard = isCardinalityMarker(request.StartMarker, request.SourceCardinality);
    const hasTgtCard = isCardinalityMarker(request.EndMarker, request.TargetCardinality);
    const parallelCount = Math.max(1, request.ParallelCount ?? 1);
    const parallelIdx = Math.max(0, request.ParallelIndex ?? 0);
    const parallelShift = parallelCount > 1 ? parallelIdx * PARALLEL_LANE_STEP_PX : 0;

    let baseSrcOffset = Math.max(requestedOffset, hasSrcCard ? MIN_CARDINALITY_STUB_PX : 0) + parallelShift;
    let baseTgtOffset = Math.max(requestedOffset, hasTgtCard ? MIN_CARDINALITY_STUB_PX : 0) + parallelShift;
    const facingGap = computeFacingGap(request.Source, srcSide, request.Target, tgtSide);
    if (facingGap !== null && facingGap < (baseSrcOffset + baseTgtOffset)) {
        const clamped = Math.max(0, Math.min(facingGap * 0.45, Math.floor(facingGap / 2) - 1));
        baseSrcOffset = Math.min(baseSrcOffset, clamped);
        baseTgtOffset = Math.min(baseTgtOffset, clamped);
    }

    const srcOffset = shortenStubForRealObstacles(request.Source, srcSide, baseSrcOffset, index, request.SourceObstacleID);
    const tgtOffset = shortenStubForRealObstacles(request.Target, tgtSide, baseTgtOffset, index, request.TargetObstacleID);

    const s1 = stepOut(request.Source, srcSide, srcOffset);
    const t1 = stepOut(request.Target, tgtSide, tgtOffset);
    const minEndpointOffset = Math.min(srcOffset, tgtOffset);

    const requiredIDs: string[] = [];
    if (request.SourceObstacleID) requiredIDs.push(request.SourceObstacleID);
    if (request.TargetObstacleID) requiredIDs.push(request.TargetObstacleID);
    const stops: DiagramPoint[] = [request.Source, s1, ...(request.Waypoints ?? []), t1, request.Target];

    const selfPins = collectSelfLoopPins(request, index, clearance);
    const clearYs = index.FindClearHorizontalChannels(Math.min(s1.X, t1.X), Math.max(s1.X, t1.X), [s1.Y, t1.Y], clearance);
    const clearXs = index.FindClearVerticalChannels(Math.min(s1.Y, t1.Y), Math.max(s1.Y, t1.Y), [s1.X, t1.X], clearance);
    const pinnedXs = [...(request.PinnedXs ?? []), ...selfPins.Xs, ...clearXs];
    const pinnedYs = [...(request.PinnedRowYs ?? []), ...selfPins.Ys, ...clearYs];

    // Stage 1: Indexed adaptive corridor query + A*
    const tightMargin = computeAdaptiveCorridorMargin(index.Count);
    let corridor = index.QuerySegmentCorridor(stops, tightMargin, requiredIDs);
    let prepared = prepareIndexedObstacles(
        corridor.Obstacles,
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
    );
    let routedAttempt = routeThroughWaypointsOrGrid(request, s1, t1, srcSide, tgtSide, prepared, pinnedXs, pinnedYs);
    let points = simplifyPolyline(routedAttempt.Points, request.Waypoints);
    let usedFallback = routedAttempt.UsedFallback;
    let corridorWidened = false;

    // Stage 2: Exact full-index real-obstacle verification; widen corridor ONCE if blocked or colliding
    let collisions = index.CountRealCollisions(points);
    if (collisions > 0 || usedFallback) {
        const wideMargin = Math.max(CORRIDOR_PRUNE_MARGIN_PX, Math.round(tightMargin * CORRIDOR_WIDEN_MULTIPLIER));
        const colliders = collisions > 0 ? index.FindCollidingObstacles(points) : [];
        const widenStops = [...stops];
        for (const c of colliders) {
            widenStops.push({ X: c.Box.Left, Y: c.Box.Top }, { X: c.Box.Right, Y: c.Box.Bottom });
        }
        corridor = index.QuerySegmentCorridor(widenStops, wideMargin, requiredIDs);
        corridorWidened = true;
        const mergedMap = new Map<number, DiagramIndexedObstacle>();
        for (const o of corridor.Obstacles) mergedMap.set(o.Index, o);
        for (const c of colliders) mergedMap.set(c.Index, c);
        const widePrepared = prepareIndexedObstacles(
            [...mergedMap.values()],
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
        );
        const wideAttempt = routeThroughWaypointsOrGrid(request, s1, t1, srcSide, tgtSide, widePrepared, pinnedXs, pinnedYs);
        const widePoints = simplifyPolyline(wideAttempt.Points, request.Waypoints);
        const wideCollisions = index.CountRealCollisions(widePoints);
        if (wideCollisions < collisions || (wideCollisions === collisions && !wideAttempt.UsedFallback && usedFallback)) {
            prepared = widePrepared;
            points = widePoints;
            collisions = wideCollisions;
            usedFallback = wideAttempt.UsedFallback;
        }
    }

    // Stage 3: Tight-clearance retry & obstacle-free highway fallback (zero unchecked lines!)
    if (collisions > 0 && (!request.Waypoints || request.Waypoints.length === 0)) {
        const highway = findObstacleFreeHighway(
            index,
            request.Source,
            s1,
            t1,
            request.Target,
            srcSide,
            tgtSide,
            clearance,
            parallelShift,
        );
        if (highway) {
            points = highway;
            collisions = 0;
            usedFallback = true;
        } else {
            const tightPrepared = prepareIndexedObstacles(
                corridor.Obstacles,
                request.Source,
                request.Target,
                srcSide,
                tgtSide,
                s1,
                t1,
                REAL_OBSTACLE_STUB_GAP_PX,
                Math.min(minEndpointOffset, REAL_OBSTACLE_STUB_GAP_PX),
                request.SourceObstacleID,
                request.TargetObstacleID,
            );
            const tightAttempt = routeThroughWaypointsOrGrid(request, s1, t1, srcSide, tgtSide, tightPrepared, pinnedXs, pinnedYs);
            const tightPoints = simplifyPolyline(tightAttempt.Points, request.Waypoints);
            const tightCollisions = index.CountRealCollisions(tightPoints);
            if (tightCollisions < collisions) {
                prepared = tightPrepared;
                points = tightPoints;
                collisions = tightCollisions;
                usedFallback = tightAttempt.UsedFallback;
            }
        }
    }

    // Query only obstacles touching the final route's bounding box for corner rounding & label avoidance
    const wireBounds = computePointsBounds(points, undefined, clearance + radius + ROUTE_STROKE_MARKER_MARGIN_PX);
    const labelQueryPadX = clearance + Math.max(DEFAULT_MIN_HALF_LABEL_WIDTH_PX, (request.LabelWidth ?? 0) / 2);
    const labelQueryPadY = clearance + Math.max(DEFAULT_LABEL_PILL_HEIGHT_PX, (request.LabelHeight ?? DEFAULT_LABEL_PILL_HEIGHT_PX) / 2);
    const localNearRoute = index.QueryRect({
        Left: wireBounds.MinX - labelQueryPadX,
        Right: wireBounds.MaxX + labelQueryPadX,
        Top: wireBounds.MinY - labelQueryPadY,
        Bottom: wireBounds.MaxY + labelQueryPadY,
    });
    const localRealBoxes = localNearRoute.map((o) => o.Box);
    const localInflatedBoxes = localNearRoute.map((o) => rectToBox(o.Rect, clearance));
    const localOccupiedLabels = resolveLocalOccupiedLabels(
        wireBounds,
        request.LabelWidth ?? 0,
        request.LabelHeight ?? DEFAULT_LABEL_PILL_HEIGHT_PX,
        request.OccupiedLabelGrid,
        request.OccupiedLabelRects,
    );

    const pathD = BuildRoundedOrthogonalPath(points, radius, localRealBoxes);
    const terminalMarkerBoxes = buildTerminalMarkerBoxes(points, request);
    const labelRealBoxes = terminalMarkerBoxes.length > 0 ? [...localRealBoxes, ...terminalMarkerBoxes] : localRealBoxes;
    const labelInflatedBoxes = terminalMarkerBoxes.length > 0 ? [...localInflatedBoxes, ...terminalMarkerBoxes] : localInflatedBoxes;
    const label = SelectDiagramLabelAnchor(
        points,
        labelInflatedBoxes,
        request.LabelWidth ?? 0,
        request.LabelHeight ?? DEFAULT_LABEL_PILL_HEIGHT_PX,
        localOccupiedLabels,
        labelRealBoxes,
        request.LabelPlacement,
        request.AboveLineGap,
    );

    const degraded = collisions > 0;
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
        UsedFallback: usedFallback,
        CorridorWidened: corridorWidened,
        ...(request.StartMarker !== undefined ? { StartMarker: request.StartMarker } : {}),
        ...(request.EndMarker !== undefined ? { EndMarker: request.EndMarker } : {}),
        ...(request.SourceCardinality !== undefined ? { SourceCardinality: request.SourceCardinality } : {}),
        ...(request.TargetCardinality !== undefined ? { TargetCardinality: request.TargetCardinality } : {}),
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
    extraPinnedXs?: readonly number[],
    extraPinnedYs?: readonly number[],
): { Points: DiagramPoint[]; UsedFallback: boolean } {
    const inflatedBoxes = prepared.map((p) => p.Inflated);
    if (request.Waypoints && request.Waypoints.length > 0) {
        const stops: DiagramPoint[] = [s1, ...request.Waypoints, t1];
        const pts: DiagramPoint[] = [request.Source, s1];
        let anyFallback = false;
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
            const legSearched = searchOrthogonalGrid(legFrom, legTo, legSrcSide, legTgtSide, legBoxes, undefined, extraPinnedXs, extraPinnedYs);
            if (legSearched && legSearched.length >= 2) {
                pts.push(...legSearched.slice(1));
                const last = legSearched[legSearched.length - 1]!;
                if (Math.abs(last.X - legTo.X) > 0.25 || Math.abs(last.Y - legTo.Y) > 0.25) {
                    pts.push(legTo);
                }
            } else {
                anyFallback = true;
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
        return { Points: pts, UsedFallback: anyFallback };
    }

    const searched = searchOrthogonalGrid(
        s1,
        t1,
        srcSide,
        tgtSide,
        inflatedBoxes,
        request.FanOutBusOffset,
        extraPinnedXs,
        extraPinnedYs,
    );
    if (searched) {
        return { Points: [request.Source, s1, ...searched, t1, request.Target], UsedFallback: false };
    }
    return {
        Points: fallbackOrthogonalRoute(request.Source, s1, t1, request.Target, srcSide, tgtSide, inflatedBoxes),
        UsedFallback: true,
    };
}

function selectCurvedLabelAnchor(
    evalCurve: (t: number) => DiagramPoint,
    obstacleBoxes: readonly DiagramInflatedBox[],
    labelWidth: number,
    labelHeight: number,
    occupiedLabels: readonly DiagramRect[],
    labelPlacement: DiagramLabelPlacement = 'on-line',
    aboveLineGap: number = DEFAULT_ABOVE_LINE_LABEL_GAP_PX,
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
    const sampleTs = [0.5, 0.35, 0.65, 0.25, 0.75, 0.18, 0.82];

    let bestT = 0.5;
    let bestPt = placePoint(evalCurve(0.5));
    let bestRect = makeRect(bestPt);
    let bestOverlaps = true;
    let bestScore = -1;

    for (const t of sampleTs) {
        const pt = placePoint(evalCurve(t));
        const rect = makeRect(pt);
        const hitsObstacle = obstacleBoxes.some((b) => rectsOverlap(rect, b));
        const hitsLabel = occupiedBoxes.some((b) => rectsOverlap(rect, b));
        const centerBias = 1 - Math.abs(t - 0.5);
        let score = 100 + centerBias * 10;
        if (hitsLabel) score *= 0.15;
        if (hitsObstacle) score *= 0.2;
        if (score > bestScore) {
            bestScore = score;
            bestT = t;
            bestPt = pt;
            bestRect = rect;
            bestOverlaps = hitsObstacle || hitsLabel;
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
    const xExt = computeCubicBezierExtrema1D(request.Source.X, c1.X, c2.X, request.Target.X);
    const yExt = computeCubicBezierExtrema1D(request.Source.Y, c1.Y, c2.Y, request.Target.Y);
    const wireMinX = round2(xExt.Min - ROUTE_STROKE_MARKER_MARGIN_PX);
    const wireMinY = round2(yExt.Min - ROUTE_STROKE_MARKER_MARGIN_PX);
    const wireMaxX = round2(xExt.Max + ROUTE_STROKE_MARKER_MARGIN_PX);
    const wireMaxY = round2(yExt.Max + ROUTE_STROKE_MARKER_MARGIN_PX);
    const wireBounds: DiagramBounds = {
        MinX: wireMinX,
        MinY: wireMinY,
        MaxX: wireMaxX,
        MaxY: wireMaxY,
        Width: Math.max(1, round2(wireMaxX - wireMinX)),
        Height: Math.max(1, round2(wireMaxY - wireMinY)),
    };
    const labelWidth = request.LabelWidth ?? 0;
    const labelHeight = request.LabelHeight ?? DEFAULT_LABEL_PILL_HEIGHT_PX;
    const localOccupiedLabels = resolveLocalOccupiedLabels(
        wireBounds,
        labelWidth,
        labelHeight,
        request.OccupiedLabelGrid,
        request.OccupiedLabelRects,
    );
    const obstacleBoxes = request.Obstacles.map((o) => rectToBox(o, 0));
    const terminalMarkerBoxes = buildTerminalMarkerBoxes([request.Source, c1, c2, request.Target], request);
    const labelObstacles = terminalMarkerBoxes.length > 0 ? [...obstacleBoxes, ...terminalMarkerBoxes] : obstacleBoxes;
    const label = selectCurvedLabelAnchor(
        evalCurve,
        labelObstacles,
        labelWidth,
        labelHeight,
        localOccupiedLabels,
        request.LabelPlacement,
        request.AboveLineGap,
    );

    const minX = round2(Math.min(wireMinX, label.Rect.X));
    const minY = round2(Math.min(wireMinY, label.Rect.Y));
    const maxX = round2(Math.max(wireMaxX, label.Rect.X + label.Rect.Width));
    const maxY = round2(Math.max(wireMaxY, label.Rect.Y + label.Rect.Height));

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
        ...(request.StartMarker !== undefined ? { StartMarker: request.StartMarker } : {}),
        ...(request.EndMarker !== undefined ? { EndMarker: request.EndMarker } : {}),
        ...(request.SourceCardinality !== undefined ? { SourceCardinality: request.SourceCardinality } : {}),
        ...(request.TargetCardinality !== undefined ? { TargetCardinality: request.TargetCardinality } : {}),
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
    const wireBounds = computePointsBounds(points);
    const labelWidth = request.LabelWidth ?? 0;
    const labelHeight = request.LabelHeight ?? DEFAULT_LABEL_PILL_HEIGHT_PX;
    const localOccupiedLabels = resolveLocalOccupiedLabels(
        wireBounds,
        labelWidth,
        labelHeight,
        request.OccupiedLabelGrid,
        request.OccupiedLabelRects,
    );
    const obstacleBoxes = request.Obstacles.map((o) => rectToBox(o, 0));
    const terminalMarkerBoxes = buildTerminalMarkerBoxes(points, request);
    const labelObstacles = terminalMarkerBoxes.length > 0 ? [...obstacleBoxes, ...terminalMarkerBoxes] : obstacleBoxes;
    const label = SelectDiagramLabelAnchor(
        points,
        labelObstacles,
        labelWidth,
        labelHeight,
        localOccupiedLabels,
        labelObstacles,
        request.LabelPlacement,
        request.AboveLineGap,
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
        ...(request.StartMarker !== undefined ? { StartMarker: request.StartMarker } : {}),
        ...(request.EndMarker !== undefined ? { EndMarker: request.EndMarker } : {}),
        ...(request.SourceCardinality !== undefined ? { SourceCardinality: request.SourceCardinality } : {}),
        ...(request.TargetCardinality !== undefined ? { TargetCardinality: request.TargetCardinality } : {}),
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
    /** Optional explicit header exclusion rectangles (e.g. SQL schema band headers) that routes must avoid. */
    HeaderObstacles?: readonly DiagramObstacleRect[];
    /**
     * When true (default), converts `doc.Groups` header strips into obstructing `'header'` rects
     * so routed edges and exporters never cut across SQL schema or swimlane headers (§5.5, F-6).
     * Pass `false` to opt out.
     */
    IncludeGroupHeaderObstacles?: boolean;
    /** Optional subset of edge IDs to route incrementally while reusing cached results for all other edges. */
    OnlyEdgeIDs?: DiagramIdSet;
}

/**
 * Builds obstructing header exclusion rects (`Kind: 'header'`) for each group/schema band.
 */
export function BuildGroupHeaderObstacleRects(
    groups: readonly Pick<DiagramGroup, 'ID' | 'Position' | 'Size' | 'HeaderHeight'>[],
): DiagramObstacleRect[] {
    const rects: DiagramObstacleRect[] = [];
    for (const group of groups) {
        if (group.Size.Width <= 0 || group.Size.Height <= 0) continue;
        const headerH = Math.min(group.Size.Height, group.HeaderHeight ?? DEFAULT_GROUP_HEADER_OBSTACLE_HEIGHT_PX);
        if (headerH <= 0) continue;
        rects.push({
            ID: `header:${group.ID}`,
            Kind: 'header',
            X: group.Position.X,
            Y: group.Position.Y,
            Width: group.Size.Width,
            Height: headerH,
        });
    }
    return rects;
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

function filterNonOverlappingHeaderObstacles(
    headers: readonly DiagramObstacleRect[],
    cards: readonly DiagramObstacleRect[],
): DiagramObstacleRect[] {
    if (headers.length === 0 || cards.length === 0) return [...headers];
    const cardBoxes = cards.map((c) => rectToBox(c, -0.5));
    return headers.filter((hdr) => !cardBoxes.some((cb) => rectsOverlap(hdr, cb)));
}

function resolveLocalOccupiedLabels(
    bounds: DiagramBounds,
    labelWidth: number,
    labelHeight: number,
    grid?: DiagramLabelSpatialGrid,
    fallbackList?: readonly DiagramRect[],
): readonly DiagramRect[] {
    if (grid) {
        const padX = Math.max(DEFAULT_MIN_HALF_LABEL_WIDTH_PX, labelWidth / 2) + LABEL_SIBLING_PADDING_PX + 8;
        const padY = Math.max(10, labelHeight / 2) + LABEL_SIBLING_PADDING_PX + 8;
        return grid.QueryRect({
            Left: bounds.MinX - padX,
            Right: bounds.MaxX + padX,
            Top: bounds.MinY - padY,
            Bottom: bounds.MaxY + padY,
        });
    }
    return fallbackList ?? [];
}

function resolveEdgeEndpointFromPrecomputed(
    node: Pick<DiagramNode, 'ID' | 'Position' | 'Size' | 'Ports'> & { Kind?: DiagramNode['Kind'] },
    rect: DiagramRect,
    placements: readonly DiagramResolvedPortPlacement[],
    portID: string | undefined,
    explicitSide: DiagramSide | undefined,
    direction: 'output' | 'input',
    defaultFlowDirection: DiagramLayoutDirection,
    options?: {
        OppositeRect?: DiagramRect;
        OmittedSideDefaults?: DiagramOmittedSideDefaults;
    },
): { Point: DiagramPoint; Side: DiagramConcreteSide } {
    if (portID) {
        const targetKey = CanonicalDiagramKey(portID);
        for (let i = 0; i < placements.length; i++) {
            const p = placements[i]!;
            if (CanonicalDiagramKey(p.Port.ID) === targetKey) {
                return { Point: p.Point, Side: p.Side };
            }
        }
    }
    return ResolveEdgeEndpointGeometry(node, rect, portID, explicitSide, direction, defaultFlowDirection, options);
}

/**
 * Routes all edges in a `DiagramDocument` in a single authoritative pass, sharing
 * obstacle geometry, optional spatial caching, and accumulating occupied label pill rects
 * in a spatial hash grid so sibling labels avoid stacking in O(1) local time (§5.5, §6.8).
 */
export function ComputeDiagramRoutes(
    doc: Pick<DiagramDocument, 'Nodes' | 'Edges' | 'Direction' | 'DefaultRouting'> & {
        Groups?: readonly DiagramGroup[];
        SemanticModel?: DiagramDocument['SemanticModel'];
    },
    options?: ComputeDiagramRoutesOptions,
): DiagramIdMap<DiagramRouteResult> {
    const routes = new DiagramIdMap<DiagramRouteResult>();
    const cache = options?.Cache;
    const nodeRects = BuildDiagramObstacleRects(doc.Nodes, options?.MeasuredSizes, options?.FallbackNodeSize);
    const cardObstacles = ResolveDiagramSolidObstacleRects(doc.Nodes, nodeRects);
    const explicitIncludeHeaders = options?.IncludeGroupHeaderObstacles;
    const isErDoc = doc.SemanticModel?.Kind === 'er';
    const eligibleGroups =
        explicitIncludeHeaders === true
            ? (doc.Groups ?? [])
            : explicitIncludeHeaders === false
              ? []
              : (doc.Groups ?? []).filter(
                    (g) => isErDoc || (typeof g.HeaderHeight === 'number' && Number.isFinite(g.HeaderHeight) && g.HeaderHeight > 0),
                );
    const rawGroupHeaders = eligibleGroups.length > 0 ? BuildGroupHeaderObstacleRects(eligibleGroups) : [];
    const groupHeaders =
        explicitIncludeHeaders === true
            ? rawGroupHeaders
            : filterNonOverlappingHeaderObstacles(rawGroupHeaders, cardObstacles);
    const headerObstacles: DiagramObstacleRect[] = [
        ...groupHeaders,
        ...(options?.HeaderObstacles ?? []).map((h) => ({ ...h, Kind: 'header' as const })),
    ];
    const allObstacles = headerObstacles.length > 0 ? [...cardObstacles, ...headerObstacles] : cardObstacles;
    if (cache) {
        cache.SetObstacles(allObstacles);
        cache.PruneEdges(new DiagramIdSet(doc.Edges.map((e) => e.ID)));
    }
    if (doc.Edges.length === 0 || doc.Nodes.length === 0) return routes;

    const spatialIndex = cache && typeof cache.GetObstacleIndex === 'function' ? cache.GetObstacleIndex() : new DiagramObstacleSpatialIndex(allObstacles);
    const flowDir = options?.DefaultDirection ?? doc.Direction ?? 'horizontal';
    const defaultRouting = options?.DefaultRouting ?? doc.DefaultRouting ?? 'orthogonal';
    const nodeByID = new DiagramIdMap<DiagramNode>();
    const rectByID = new DiagramIdMap<DiagramObstacleRect>();
    const placementsByNode = new DiagramIdMap<DiagramResolvedPortPlacement[]>();
    for (let i = 0; i < doc.Nodes.length; i++) {
        const node = doc.Nodes[i]!;
        const rect = nodeRects[i]!;
        nodeByID.Set(node.ID, node);
        rectByID.Set(node.ID, rect);
        placementsByNode.Set(node.ID, ComputeDiagramPortPlacements(node, rect, flowDir, options?.OmittedSideDefaults));
    }

    // Pre-index parallel edge counts per unordered node pair for deterministic lane disambiguation
    const pairCounts = new Map<string, number>();
    const pairSeen = new Map<string, number>();
    const edgePairKey = (e: DiagramEdge): string => {
        const a = CanonicalDiagramKey(e.SourceNodeID);
        const b = CanonicalDiagramKey(e.TargetNodeID);
        return a <= b ? `${a}|${b}` : `${b}|${a}`;
    };
    for (const edge of doc.Edges) {
        const k = edgePairKey(edge);
        pairCounts.set(k, (pairCounts.get(k) ?? 0) + 1);
    }

    const occupiedLabelGrid = new DiagramLabelSpatialGrid();
    const onlyEdgeIDs = options?.OnlyEdgeIDs;
    if (onlyEdgeIDs && cache) {
        for (const edge of doc.Edges) {
            if (onlyEdgeIDs.Has(edge.ID)) continue;
            const warm = cache.GetCachedRoute(edge.ID);
            if (warm) {
                routes.Set(edge.ID, warm);
                if (edge.Label) occupiedLabelGrid.Insert(warm.LabelRect);
            }
        }
    }

    for (const edge of doc.Edges) {
        const pairKey = edgePairKey(edge);
        const pCount = pairCounts.get(pairKey) ?? 1;
        const pIdx = pairSeen.get(pairKey) ?? 0;
        pairSeen.set(pairKey, pIdx + 1);

        if (onlyEdgeIDs && !onlyEdgeIDs.Has(edge.ID)) {
            continue;
        }

        const srcNode = nodeByID.Get(edge.SourceNodeID);
        const tgtNode = nodeByID.Get(edge.TargetNodeID);
        const srcRect = rectByID.Get(edge.SourceNodeID);
        const tgtRect = rectByID.Get(edge.TargetNodeID);
        if (!srcNode || !tgtNode || !srcRect || !tgtRect) continue;

        const src = resolveEdgeEndpointFromPrecomputed(
            srcNode,
            srcRect,
            placementsByNode.Get(srcNode.ID) ?? [],
            edge.SourcePortID,
            edge.SourceSide,
            'output',
            flowDir,
            { OppositeRect: tgtRect, OmittedSideDefaults: options?.OmittedSideDefaults },
        );
        const tgt = resolveEdgeEndpointFromPrecomputed(
            tgtNode,
            tgtRect,
            placementsByNode.Get(tgtNode.ID) ?? [],
            edge.TargetPortID,
            edge.TargetSide,
            'input',
            flowDir,
            { OppositeRect: srcRect, OmittedSideDefaults: options?.OmittedSideDefaults },
        );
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

        const req: Omit<DiagramRouteRequest, 'Obstacles'> = {
            Source: src.Point,
            SourceSide: src.Side,
            Target: tgt.Point,
            TargetSide: tgt.Side,
            ObstacleIndex: spatialIndex,
            Routing: edge.Routing ?? defaultRouting,
            Radius: options?.Radius,
            Offset: options?.Offset,
            Clearance: options?.Clearance,
            LabelWidth: labelSize.Width,
            LabelHeight: labelSize.Height || DEFAULT_LABEL_PILL_HEIGHT_PX,
            LabelPlacement: labelStyle.LabelPlacement,
            AboveLineGap: labelStyle.AboveLineGap,
            OccupiedLabelGrid: occupiedLabelGrid,
            Waypoints: edge.Waypoints,
            SourceObstacleID: srcNode.ID,
            TargetObstacleID: tgtNode.ID,
            StartMarker: edge.StartMarker,
            EndMarker: edge.EndMarker,
            SourceCardinality: edge.SourceCardinality,
            TargetCardinality: edge.TargetCardinality,
            ...(pCount > 1 ? { ParallelIndex: pIdx, ParallelCount: pCount } : {}),
        };

        const routed = cache
            ? cache.GetOrCompute(edge.ID, srcNode.ID, tgtNode.ID, req)
            : ComputeDiagramEdgeRoute({ ...req, Obstacles: allObstacles });
        routes.Set(edge.ID, routed);
        if (edge.Label) {
            occupiedLabelGrid.Insert(routed.LabelRect);
        }
    }
    return routes;
}

interface CachedLabelSnapshot {
    Fingerprint: string;
    Position: number;
    Point: DiagramPoint;
    Rect: DiagramRect;
    Overlaps: boolean;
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
    CachedLabel?: CachedLabelSnapshot;
    LastResult?: DiagramRouteResult;
}

/**
 * Incremental spatial route cache keeping interactive dragging fast on dense graphs.
 * Maintains a shared `DiagramObstacleSpatialIndex`, caches wire geometry and clean
 * label placements independently of global sibling counts, stores immutable card &
 * header obstacle snapshots, uses per-entry clearance margins, and supports pruning
 * deleted edges on every pass.
 */
export class DiagramRouteCache {
    private readonly entries = new DiagramIdMap<CachedRouteEntry>();
    private obstacles: DiagramObstacleRect[] = [];
    private obstacleByID = new DiagramIdMap<DiagramObstacleRect>();
    private spatialIndex = new DiagramObstacleSpatialIndex([]);

    /**
     * Synchronizes card and header obstacles, invalidating only incident edges and
     * routes whose bounding boxes intersect old or new changed obstacle rects.
     * Returns the canonical set of invalidated edge IDs for targeted incremental rerouting.
     */
    public SetObstacles(rects: readonly DiagramObstacleRect[]): DiagramIdSet {
        const changedRects: DiagramRect[] = [];
        const movedNodeKeys = new Set<string>();
        const nextCloned: DiagramObstacleRect[] = [];
        const nextByID = new DiagramIdMap<DiagramObstacleRect>();

        for (const rect of rects) {
            const snap: DiagramObstacleRect = {
                ID: rect.ID,
                ...(rect.Kind !== undefined ? { Kind: rect.Kind } : {}),
                X: rect.X,
                Y: rect.Y,
                Width: rect.Width,
                Height: rect.Height,
            };
            nextCloned.push(snap);
            nextByID.Set(snap.ID, snap);
            const prev = this.obstacleByID.Get(snap.ID);
            if (
                !prev ||
                prev.X !== snap.X ||
                prev.Y !== snap.Y ||
                prev.Width !== snap.Width ||
                prev.Height !== snap.Height ||
                (prev.Kind ?? 'card') !== (snap.Kind ?? 'card')
            ) {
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

        if (movedNodeKeys.size === 0 && nextCloned.length === this.obstacles.length) {
            return new DiagramIdSet();
        }

        this.obstacles = nextCloned;
        this.obstacleByID = nextByID;
        this.spatialIndex = new DiagramObstacleSpatialIndex(nextCloned);
        return this.invalidateAffected(movedNodeKeys, changedRects);
    }

    public GetObstacles(): readonly DiagramObstacleRect[] {
        return this.obstacles;
    }

    public GetObstacleIndex(): DiagramObstacleSpatialIndex {
        return this.spatialIndex;
    }

    public HasCachedEdge(edgeID: string): boolean {
        return this.entries.Has(edgeID);
    }

    public GetCachedRoute(edgeID: string): DiagramRouteResult | undefined {
        const entry = this.entries.Get(edgeID);
        return entry?.LastResult ?? entry?.WireResult;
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
                ObstacleIndex: request.ObstacleIndex ?? this.spatialIndex,
                SourceObstacleID: request.SourceObstacleID ?? sourceNodeID,
                TargetObstacleID: request.TargetObstacleID ?? targetNodeID,
                OccupiedLabelRects: undefined,
                OccupiedLabelGrid: undefined,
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

        const labelWidth = request.LabelWidth ?? 0;
        const labelHeight = request.LabelHeight ?? DEFAULT_LABEL_PILL_HEIGHT_PX;
        const labelFingerprint = `${round2(labelWidth)}|${round2(labelHeight)}|${request.LabelPlacement ?? 'on-line'}|${request.AboveLineGap ?? ''}`;
        const localOccupied = resolveLocalOccupiedLabels(
            entry.WireBounds,
            labelWidth,
            labelHeight,
            request.OccupiedLabelGrid,
            request.OccupiedLabelRects,
        );

        let label: { Position: number; Point: DiagramPoint; Rect: DiagramRect; Overlaps: boolean };
        const cachedLbl = entry.CachedLabel;
        const canReuseCachedLabel =
            cachedLbl !== undefined &&
            cachedLbl.Fingerprint === labelFingerprint &&
            !cachedLbl.Overlaps &&
            !localOccupied.some((occ) => rectsOverlap(cachedLbl.Rect, rectToBox(occ, LABEL_SIBLING_PADDING_PX)));

        if (canReuseCachedLabel) {
            label = cachedLbl;
        } else {
            // Query only obstacles touching the route's bounding box for fast local label placement
            const labelPad = effectiveClearance + Math.max(DEFAULT_MIN_HALF_LABEL_WIDTH_PX, labelWidth / 2);
            const localObstacles = this.spatialIndex.QueryRect({
                Left: entry.WireBounds.MinX - labelPad,
                Right: entry.WireBounds.MaxX + labelPad,
                Top: entry.WireBounds.MinY - labelPad,
                Bottom: entry.WireBounds.MaxY + labelPad,
            });
            const localRealBoxes = localObstacles.map((o) => o.Box);
            const localInflatedBoxes = localObstacles.map((o) => rectToBox(o.Rect, effectiveClearance));
            const markerPoints = entry.Routing === 'curved'
                ? [entry.SourcePoint, entry.WireResult.SecondPoint, entry.WireResult.PenultimatePoint, entry.TargetPoint]
                : entry.WireResult.Points;
            const terminalMarkerBoxes = buildTerminalMarkerBoxes(markerPoints, request);
            const labelRealBoxes = terminalMarkerBoxes.length > 0 ? [...localRealBoxes, ...terminalMarkerBoxes] : localRealBoxes;
            const labelInflatedBoxes = terminalMarkerBoxes.length > 0 ? [...localInflatedBoxes, ...terminalMarkerBoxes] : localInflatedBoxes;
            label = entry.Routing === 'curved'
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
                    labelRealBoxes,
                    labelWidth,
                    labelHeight,
                    localOccupied,
                    request.LabelPlacement,
                    request.AboveLineGap,
                )
                : SelectDiagramLabelAnchor(
                    entry.WireResult.Points,
                    entry.Routing === 'orthogonal' ? labelInflatedBoxes : labelRealBoxes,
                    labelWidth,
                    labelHeight,
                    localOccupied,
                    labelRealBoxes,
                    request.LabelPlacement,
                    request.AboveLineGap,
                );
            entry.CachedLabel = {
                Fingerprint: labelFingerprint,
                Position: label.Position,
                Point: label.Point,
                Rect: label.Rect,
                Overlaps: label.Overlaps,
            };
        }

        const minX = round2(Math.min(entry.WireBounds.MinX, label.Rect.X));
        const minY = round2(Math.min(entry.WireBounds.MinY, label.Rect.Y));
        const maxX = round2(Math.max(entry.WireBounds.MaxX, label.Rect.X + label.Rect.Width));
        const maxY = round2(Math.max(entry.WireBounds.MaxY, label.Rect.Y + label.Rect.Height));

        const result: DiagramRouteResult = {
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
        entry.LastResult = result;
        return result;
    }

    public InvalidateAll(): void {
        this.entries.Clear();
    }

    public get Size(): number {
        return this.entries.Size;
    }

    private invalidateAffected(movedNodeKeys: ReadonlySet<string>, changedRects: readonly DiagramRect[]): DiagramIdSet {
        const invalidated = new DiagramIdSet();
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
            const hitsWire = changedRects.some((r) => {
                const box = rectToBox(r, margin);
                if (!rectsOverlap(routeRect, box)) return false;
                if (entry.Routing === 'curved') return true;
                return polylineIntersectsInflatedBox(entry.WireResult.Points, box);
            });
            if (hitsWire) {
                toDelete.push(entry.EdgeID);
                continue;
            }
            if (entry.CachedLabel) {
                const lblRect = entry.CachedLabel.Rect;
                if (changedRects.some((r) => rectsOverlap(lblRect, rectToBox(r, margin)))) {
                    entry.CachedLabel = undefined;
                    invalidated.Add(entry.EdgeID);
                }
            }
        }
        for (const id of toDelete) {
            this.entries.Delete(id);
            invalidated.Add(id);
        }
        return invalidated;
    }
}

function polylineIntersectsInflatedBox(points: readonly DiagramPoint[], box: DiagramInflatedBox): boolean {
    for (let i = 0; i < points.length - 1; i++) {
        const a = points[i]!;
        const b = points[i + 1]!;
        if (Math.abs(a.X - b.X) < 0.5 || Math.abs(a.Y - b.Y) < 0.5) {
            if (SegmentIntersectsRect(a, b, box)) return true;
        } else {
            const segRect: DiagramRect = {
                X: Math.min(a.X, b.X),
                Y: Math.min(a.Y, b.Y),
                Width: Math.abs(b.X - a.X),
                Height: Math.abs(b.Y - a.Y),
            };
            if (rectsOverlap(segRect, box)) return true;
        }
    }
    return false;
}

function buildWireFingerprint(request: Omit<DiagramRouteRequest, 'Obstacles'>): string {
    const wp = request.Waypoints?.map((p) => `${round2(p.X)},${round2(p.Y)}`).join(';') ?? '';
    const pRows = request.PinnedRowYs?.map((y) => round2(y)).join(',') ?? '';
    const pXs = request.PinnedXs?.map((x) => round2(x)).join(',') ?? '';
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
        request.StartMarker ?? '',
        request.EndMarker ?? '',
        request.SourceCardinality ?? '',
        request.TargetCardinality ?? '',
        request.ParallelIndex ?? '',
        request.ParallelCount ?? '',
        pRows,
        pXs,
        wp,
    ].join('|');
}
