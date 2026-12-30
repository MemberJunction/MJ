/**
 * Pure L0 spatial grid obstacle index, segment-corridor queries, clear transit channel
 * discovery, and full unpruned segment collision verification for `@memberjunction/diagram-core`.
 *
 * Keeps orthogonal edge routing fast and bounded at 1,000+ table ERD scale while guaranteeing
 * zero unchecked crossings over cards or SQL schema headers (§5.5, §6.8).
 */
import { CanonicalDiagramKey } from './ids.js';
import type { DiagramPoint, DiagramRect } from './types.js';

/** Semantic classification of a solid routing obstacle. */
export type DiagramObstacleKind = 'card' | 'header' | 'obstacle';

/** Axis-aligned bounding box using edge coordinates. */
export interface DiagramIndexedBox {
    Left: number;
    Right: number;
    Top: number;
    Bottom: number;
}

/** Input rectangle indexed by `DiagramObstacleSpatialIndex`. */
export interface DiagramSpatialObstacleInput extends DiagramRect {
    ID: string;
    Kind?: DiagramObstacleKind;
}

/** Indexed obstacle record with canonical ID key and precomputed edge box. */
export interface DiagramIndexedObstacle {
    Index: number;
    ID: string;
    CanonicalKey: string;
    Kind: DiagramObstacleKind;
    Rect: DiagramRect;
    Box: DiagramIndexedBox;
}

/** Construction options for `DiagramObstacleSpatialIndex`. */
export interface DiagramObstacleSpatialIndexOptions {
    /** Uniform spatial hash cell span in canvas pixels (clamped to [64, 2048]). */
    CellSize?: number;
}

/** Corridor query outcome returned by `DiagramObstacleSpatialIndex.QuerySegmentCorridor`. */
export interface DiagramObstacleCorridorResult {
    Obstacles: DiagramIndexedObstacle[];
    PrunedAny: boolean;
    QueryBounds: DiagramIndexedBox;
}

/** Default spatial cell span (px) tuned to typical table-card + gutter pitch. */
export const DEFAULT_OBSTACLE_GRID_CELL_PX = 320; // Matches typical 220px ERD card + 48px gutter + padding.
/** Minimum allowed spatial cell span (px) preventing tiny-cell memory explosion. */
const MIN_OBSTACLE_GRID_CELL_PX = 64; // Lower safety bound on uniform spatial hash cell span.
/** Maximum allowed spatial cell span (px) preserving fine corridor selectivity. */
const MAX_OBSTACLE_GRID_CELL_PX = 2048; // Upper safety bound on uniform spatial hash cell span.
/** Obstacles spanning more than 64 grid cells go into the oversized bucket to bound insert cost. */
const MAX_CELLS_PER_OBSTACLE = 64; // Keeps wide SQL schema headers O(1) to insert and always checked.
/** Cell-span threshold above which range queries scan `items` directly in O(N) instead of iterating huge empty spans. */
const DIRECT_SCAN_CELL_THRESHOLD = 64; // Prevents unbounded grid walks on extreme-coordinate (e.g. 1e12..1e20) edges.
/** Grazing tolerance (px) matching `SegmentIntersectsRect` perimeter allowance. */
const SEGMENT_INTERSECT_EPS_PX = 0.5; // Allows corridors to graze inflated/real borders cleanly.
/** Maximum candidate clear transit channels returned per axis probe. */
const MAX_CLEAR_CHANNELS_PER_PROBE = 6; // Bounds Hanan pin count while covering local aisles & perimeters.
/** Outer perimeter offset (px) outside global obstacle bounds for guaranteed wrap-around highways. */
const GLOBAL_PERIMETER_OFFSET_PX = 24; // Matches OUTER_CORRIDOR_PADDING_PX in routing.ts.
/** Clearance step (px) scanned outward from a port when locating an unobstructed exit/entry gutter. */
const GUTTER_PROBE_OFFSET_PX = 14; // Clears adjacent card borders when stepping into a neighbor gutter.

/**
 * Pure orthogonal segment-vs-box strict interior intersection test.
 * Grazing the exact outer perimeter (`Left`, `Right`, `Top`, `Bottom`) returns `false`.
 */
export function OrthogonalSegmentHitsBox(a: DiagramPoint, b: DiagramPoint, box: DiagramIndexedBox): boolean {
    if (Math.abs(a.Y - b.Y) < SEGMENT_INTERSECT_EPS_PX) {
        const y = a.Y;
        if (y <= box.Top + SEGMENT_INTERSECT_EPS_PX || y >= box.Bottom - SEGMENT_INTERSECT_EPS_PX) return false;
        return Math.max(a.X, b.X) > box.Left + SEGMENT_INTERSECT_EPS_PX && Math.min(a.X, b.X) < box.Right - SEGMENT_INTERSECT_EPS_PX;
    }
    if (Math.abs(a.X - b.X) < SEGMENT_INTERSECT_EPS_PX) {
        const x = a.X;
        if (x <= box.Left + SEGMENT_INTERSECT_EPS_PX || x >= box.Right - SEGMENT_INTERSECT_EPS_PX) return false;
        return Math.max(a.Y, b.Y) > box.Top + SEGMENT_INTERSECT_EPS_PX && Math.min(a.Y, b.Y) < box.Bottom - SEGMENT_INTERSECT_EPS_PX;
    }
    return false;
}

function toEdgeBox(rect: DiagramRect, pad: number = 0): DiagramIndexedBox {
    return {
        Left: rect.X - pad,
        Right: rect.X + rect.Width + pad,
        Top: rect.Y - pad,
        Bottom: rect.Y + rect.Height + pad,
    };
}

function boxesOverlap(a: DiagramIndexedBox, b: DiagramIndexedBox): boolean {
    return a.Right >= b.Left && a.Left <= b.Right && a.Bottom >= b.Top && a.Top <= b.Bottom;
}

function cellKey(cx: number, cy: number): string {
    return `${cx},${cy}`;
}

/**
 * Per-page uniform spatial grid indexing node cards and schema/group header exclusions.
 * Built once per routing pass (or maintained in `DiagramRouteCache`) for O(local) corridor
 * queries and O(cells-touched) exact unpruned collision verification.
 */
export class DiagramObstacleSpatialIndex {
    private readonly cellSize: number;
    private readonly items: DiagramIndexedObstacle[] = [];
    private readonly byKey = new Map<string, DiagramIndexedObstacle>();
    private readonly cells = new Map<string, number[]>();
    private readonly oversized: number[] = [];
    private readonly headerIndices: number[] = [];
    private globalBounds: DiagramIndexedBox | null = null;
    private queryStamp = 0;
    private seenStamp: Uint32Array;

    public constructor(
        obstacles: readonly DiagramSpatialObstacleInput[],
        options?: DiagramObstacleSpatialIndexOptions,
    ) {
        const rawCell = options?.CellSize ?? DEFAULT_OBSTACLE_GRID_CELL_PX;
        this.cellSize = Math.max(
            MIN_OBSTACLE_GRID_CELL_PX,
            Math.min(MAX_OBSTACLE_GRID_CELL_PX, Number.isFinite(rawCell) ? rawCell : DEFAULT_OBSTACLE_GRID_CELL_PX),
        );
        for (const rect of obstacles) {
            if (!Number.isFinite(rect.X) || !Number.isFinite(rect.Y) || rect.Width <= 0 || rect.Height <= 0) {
                continue;
            }
            this.insertObstacle(rect);
        }
        this.seenStamp = new Uint32Array(this.items.length);
    }

    public get Count(): number {
        return this.items.length;
    }

    public get HeaderCount(): number {
        return this.headerIndices.length;
    }

    public get GlobalBounds(): DiagramIndexedBox | null {
        return this.globalBounds;
    }

    public GetByID(id: string): DiagramIndexedObstacle | undefined {
        return this.byKey.get(CanonicalDiagramKey(id));
    }

    public GetAll(): readonly DiagramIndexedObstacle[] {
        return this.items;
    }

    /** Returns every indexed obstacle overlapping `box` in deterministic insertion order. */
    public QueryRect(box: DiagramIndexedBox): DiagramIndexedObstacle[] {
        if (this.items.length === 0) return [];
        const stamp = this.nextStamp();
        const found: DiagramIndexedObstacle[] = [];
        this.collectInto(box, stamp, found);
        return found;
    }

    /**
     * Queries all obstacles intersecting any consecutive segment corridor along `stops`
     * inflated by `margin`, always retaining required endpoint IDs and intersecting headers.
     */
    public QuerySegmentCorridor(
        stops: readonly DiagramPoint[],
        margin: number,
        requiredIDs?: readonly string[],
    ): DiagramObstacleCorridorResult {
        const safeMargin = Math.max(0, Number.isFinite(margin) ? margin : 0);
        const queryBounds = computeStopsBounds(stops, safeMargin);
        if (this.items.length === 0) {
            return { Obstacles: [], PrunedAny: false, QueryBounds: queryBounds };
        }

        const stamp = this.nextStamp();
        const found: DiagramIndexedObstacle[] = [];

        if (stops.length >= 2) {
            for (let i = 0; i < stops.length - 1; i++) {
                const a = stops[i]!;
                const b = stops[i + 1]!;
                const segBox: DiagramIndexedBox = {
                    Left: Math.min(a.X, b.X) - safeMargin,
                    Right: Math.max(a.X, b.X) + safeMargin,
                    Top: Math.min(a.Y, b.Y) - safeMargin,
                    Bottom: Math.max(a.Y, b.Y) + safeMargin,
                };
                this.collectInto(segBox, stamp, found);
            }
        } else {
            this.collectInto(queryBounds, stamp, found);
        }

        for (const reqId of requiredIDs ?? []) {
            const item = this.byKey.get(CanonicalDiagramKey(reqId));
            if (item && this.seenStamp[item.Index] !== stamp) {
                this.seenStamp[item.Index] = stamp;
                found.push(item);
            }
        }

        return {
            Obstacles: found,
            PrunedAny: found.length < this.items.length,
            QueryBounds: queryBounds,
        };
    }

    /**
     * Exact full-index collision count across ALL unpruned indexed obstacles (cards + headers).
     * Never misses an obstacle because every item resides in all overlapped cells or `oversized`.
     */
    public CountRealCollisions(points: readonly DiagramPoint[]): number {
        if (this.items.length === 0 || points.length < 2) return 0;
        let hits = 0;
        for (let i = 0; i < points.length - 1; i++) {
            const a = points[i]!;
            const b = points[i + 1]!;
            hits += this.countSegmentCollisions(a, b);
        }
        return hits;
    }

    /** Returns the distinct indexed obstacles intersected by any segment of `points`. */
    public FindCollidingObstacles(points: readonly DiagramPoint[]): DiagramIndexedObstacle[] {
        if (this.items.length === 0 || points.length < 2) return [];
        const stamp = this.nextStamp();
        const collided: DiagramIndexedObstacle[] = [];
        for (let i = 0; i < points.length - 1; i++) {
            const a = points[i]!;
            const b = points[i + 1]!;
            const segBox: DiagramIndexedBox = {
                Left: Math.min(a.X, b.X),
                Right: Math.max(a.X, b.X),
                Top: Math.min(a.Y, b.Y),
                Bottom: Math.max(a.Y, b.Y),
            };
            this.visitBoxIndices(segBox, (idx) => {
                if (this.seenStamp[idx] === stamp) return;
                const item = this.items[idx]!;
                if (OrthogonalSegmentHitsBox(a, b, item.Box)) {
                    this.seenStamp[idx] = stamp;
                    collided.push(item);
                }
            });
        }
        return collided;
    }

    /** Returns true iff the orthogonal segment `(a, b)` intersects zero indexed obstacles (with optional pad). */
    public IsSegmentClear(a: DiagramPoint, b: DiagramPoint, pad: number = 0): boolean {
        if (this.items.length === 0) return true;
        const safePad = Math.max(0, pad);
        const segBox: DiagramIndexedBox = {
            Left: Math.min(a.X, b.X) - safePad,
            Right: Math.max(a.X, b.X) + safePad,
            Top: Math.min(a.Y, b.Y) - safePad,
            Bottom: Math.max(a.Y, b.Y) + safePad,
        };
        let blocked = false;
        this.visitBoxIndices(segBox, (idx) => {
            if (blocked) return;
            const item = this.items[idx]!;
            const box = safePad > 0
                ? {
                      Left: item.Box.Left - safePad,
                      Right: item.Box.Right + safePad,
                      Top: item.Box.Top - safePad,
                      Bottom: item.Box.Bottom + safePad,
                  }
                : item.Box;
            if (OrthogonalSegmentHitsBox(a, b, box)) {
                blocked = true;
            }
        });
        return !blocked;
    }

    /**
     * Discovers unobstructed horizontal transit Y coordinates spanning `[xMin, xMax]`
     * near `refYs`, including inter-row gaps and global top/bottom perimeter highways.
     */
    public FindClearHorizontalChannels(
        xMin: number,
        xMax: number,
        refYs: readonly number[],
        clearance: number,
    ): number[] {
        const candidates = new Set<number>();
        const left = Math.min(xMin, xMax);
        const right = Math.max(xMin, xMax);
        const gb = this.globalBounds;

        for (const y of refYs) {
            if (Number.isFinite(y)) candidates.add(y);
        }
        if (gb) {
            candidates.add(gb.Top - Math.max(clearance, GLOBAL_PERIMETER_OFFSET_PX));
            candidates.add(gb.Bottom + Math.max(clearance, GLOBAL_PERIMETER_OFFSET_PX));
        }

        // Probe borders of obstacles near the reference Ys to discover local row aisles
        const probeMinY = Math.min(...refYs) - 180;
        const probeMaxY = Math.max(...refYs) + 180;
        const near = this.QueryRect({ Left: left - clearance, Right: right + clearance, Top: probeMinY, Bottom: probeMaxY });
        const pad = Math.max(2, Math.min(clearance, GUTTER_PROBE_OFFSET_PX));
        for (const obs of near) {
            candidates.add(obs.Box.Top - pad);
            candidates.add(obs.Box.Bottom + pad);
        }

        const clear: number[] = [];
        const sorted = [...candidates].filter(Number.isFinite).sort((a, b) => a - b);
        for (const y of sorted) {
            if (this.IsSegmentClear({ X: left, Y: y }, { X: right, Y: y })) {
                clear.push(y);
            }
        }
        return pickClosestChannels(clear, refYs, MAX_CLEAR_CHANNELS_PER_PROBE);
    }

    /**
     * Discovers unobstructed vertical transit X coordinates spanning `[yMin, yMax]`
     * near `refXs`, including inter-column gutters and global left/right perimeter highways.
     */
    public FindClearVerticalChannels(
        yMin: number,
        yMax: number,
        refXs: readonly number[],
        clearance: number,
    ): number[] {
        const candidates = new Set<number>();
        const top = Math.min(yMin, yMax);
        const bottom = Math.max(yMin, yMax);
        const gb = this.globalBounds;

        for (const x of refXs) {
            if (Number.isFinite(x)) candidates.add(x);
        }
        if (gb) {
            candidates.add(gb.Left - Math.max(clearance, GLOBAL_PERIMETER_OFFSET_PX));
            candidates.add(gb.Right + Math.max(clearance, GLOBAL_PERIMETER_OFFSET_PX));
        }

        const probeMinX = Math.min(...refXs) - 180;
        const probeMaxX = Math.max(...refXs) + 180;
        const near = this.QueryRect({ Left: probeMinX, Right: probeMaxX, Top: top - clearance, Bottom: bottom + clearance });
        const pad = Math.max(2, Math.min(clearance, GUTTER_PROBE_OFFSET_PX));
        for (const obs of near) {
            candidates.add(obs.Box.Left - pad);
            candidates.add(obs.Box.Right + pad);
        }

        const clear: number[] = [];
        const sorted = [...candidates].filter(Number.isFinite).sort((a, b) => a - b);
        for (const x of sorted) {
            if (this.IsSegmentClear({ X: x, Y: top }, { X: x, Y: bottom })) {
                clear.push(x);
            }
        }
        return pickClosestChannels(clear, refXs, MAX_CLEAR_CHANNELS_PER_PROBE);
    }

    private insertObstacle(rect: DiagramSpatialObstacleInput): void {
        const idx = this.items.length;
        const key = CanonicalDiagramKey(rect.ID);
        const box = toEdgeBox(rect, 0);
        const item: DiagramIndexedObstacle = {
            Index: idx,
            ID: rect.ID,
            CanonicalKey: key,
            Kind: rect.Kind ?? 'card',
            Rect: { X: rect.X, Y: rect.Y, Width: rect.Width, Height: rect.Height },
            Box: box,
        };
        this.items.push(item);
        if (key && !this.byKey.has(key)) {
            this.byKey.set(key, item);
        }
        if (item.Kind === 'header') {
            this.headerIndices.push(idx);
        }

        if (!this.globalBounds) {
            this.globalBounds = { ...box };
        } else {
            this.globalBounds.Left = Math.min(this.globalBounds.Left, box.Left);
            this.globalBounds.Right = Math.max(this.globalBounds.Right, box.Right);
            this.globalBounds.Top = Math.min(this.globalBounds.Top, box.Top);
            this.globalBounds.Bottom = Math.max(this.globalBounds.Bottom, box.Bottom);
        }

        const minCx = Math.floor(box.Left / this.cellSize);
        const maxCx = Math.floor(box.Right / this.cellSize);
        const minCy = Math.floor(box.Top / this.cellSize);
        const maxCy = Math.floor(box.Bottom / this.cellSize);
        const safeCoords =
            Number.isSafeInteger(minCx) &&
            Number.isSafeInteger(maxCx) &&
            Number.isSafeInteger(minCy) &&
            Number.isSafeInteger(maxCy);
        const spanX = maxCx - minCx + 1;
        const spanY = maxCy - minCy + 1;
        const spanCells = spanX * spanY;
        if (!safeCoords || !Number.isFinite(spanCells) || spanX <= 0 || spanY <= 0 || spanCells > MAX_CELLS_PER_OBSTACLE) {
            this.oversized.push(idx);
            return;
        }
        for (let cy = minCy; cy <= maxCy; cy++) {
            for (let cx = minCx; cx <= maxCx; cx++) {
                const k = cellKey(cx, cy);
                const bucket = this.cells.get(k);
                if (bucket) bucket.push(idx);
                else this.cells.set(k, [idx]);
            }
        }
    }

    private nextStamp(): number {
        this.queryStamp++;
        if (this.queryStamp >= 0xfffffff0) {
            this.seenStamp.fill(0);
            this.queryStamp = 1;
        }
        return this.queryStamp;
    }

    private collectInto(box: DiagramIndexedBox, stamp: number, out: DiagramIndexedObstacle[]): void {
        this.visitBoxIndices(box, (idx) => {
            if (this.seenStamp[idx] === stamp) return;
            const item = this.items[idx]!;
            if (boxesOverlap(item.Box, box)) {
                this.seenStamp[idx] = stamp;
                out.push(item);
            }
        });
    }

    private countSegmentCollisions(a: DiagramPoint, b: DiagramPoint): number {
        const stamp = this.nextStamp();
        const segBox: DiagramIndexedBox = {
            Left: Math.min(a.X, b.X),
            Right: Math.max(a.X, b.X),
            Top: Math.min(a.Y, b.Y),
            Bottom: Math.max(a.Y, b.Y),
        };
        let hits = 0;
        this.visitBoxIndices(segBox, (idx) => {
            if (this.seenStamp[idx] === stamp) return;
            this.seenStamp[idx] = stamp;
            if (OrthogonalSegmentHitsBox(a, b, this.items[idx]!.Box)) {
                hits++;
            }
        });
        return hits;
    }

    private visitBoxIndices(box: DiagramIndexedBox, visitor: (index: number) => void): void {
        if (this.items.length === 0 || !this.globalBounds) return;
        const left = Math.max(box.Left, this.globalBounds.Left);
        const right = Math.min(box.Right, this.globalBounds.Right);
        const top = Math.max(box.Top, this.globalBounds.Top);
        const bottom = Math.min(box.Bottom, this.globalBounds.Bottom);
        if (left > right || top > bottom) return;

        const minCx = Math.floor(left / this.cellSize);
        const maxCx = Math.floor(right / this.cellSize);
        const minCy = Math.floor(top / this.cellSize);
        const maxCy = Math.floor(bottom / this.cellSize);
        const safeCoords =
            Number.isSafeInteger(minCx) &&
            Number.isSafeInteger(maxCx) &&
            Number.isSafeInteger(minCy) &&
            Number.isSafeInteger(maxCy);
        const spanX = maxCx - minCx + 1;
        const spanY = maxCy - minCy + 1;
        const cellSpan = spanX * spanY;
        const directScanLimit = Math.max(DIRECT_SCAN_CELL_THRESHOLD, this.items.length);
        if (!safeCoords || !Number.isFinite(cellSpan) || spanX <= 0 || spanY <= 0 || cellSpan > directScanLimit) {
            for (let i = 0; i < this.items.length; i++) {
                visitor(i);
            }
            return;
        }

        for (let i = 0; i < this.oversized.length; i++) {
            visitor(this.oversized[i]!);
        }
        for (let cy = minCy; cy <= maxCy; cy++) {
            for (let cx = minCx; cx <= maxCx; cx++) {
                const bucket = this.cells.get(cellKey(cx, cy));
                if (!bucket) continue;
                for (let i = 0; i < bucket.length; i++) {
                    visitor(bucket[i]!);
                }
            }
        }
    }
}

function computeStopsBounds(stops: readonly DiagramPoint[], margin: number): DiagramIndexedBox {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const pt of stops) {
        if (!Number.isFinite(pt.X) || !Number.isFinite(pt.Y)) continue;
        minX = Math.min(minX, pt.X);
        maxX = Math.max(maxX, pt.X);
        minY = Math.min(minY, pt.Y);
        maxY = Math.max(maxY, pt.Y);
    }
    if (!Number.isFinite(minX)) {
        return { Left: -margin, Right: margin, Top: -margin, Bottom: margin };
    }
    return {
        Left: minX - margin,
        Right: maxX + margin,
        Top: minY - margin,
        Bottom: maxY + margin,
    };
}

/**
 * Lightweight uniform spatial hash grid for querying occupied edge label rectangles
 * in O(local) time during batch routing, avoiding O(E^2) label scans at 1,000+ table scale.
 */
export class DiagramLabelSpatialGrid {
    private readonly cellSize: number;
    private readonly items: DiagramRect[] = [];
    private readonly boxes: DiagramIndexedBox[] = [];
    private readonly cells = new Map<string, number[]>();
    private readonly oversized: number[] = [];
    private queryStamp = 0;
    private seenStamp: number[] = [];

    public constructor(cellSize: number = DEFAULT_OBSTACLE_GRID_CELL_PX) {
        this.cellSize = Math.max(
            MIN_OBSTACLE_GRID_CELL_PX,
            Math.min(MAX_OBSTACLE_GRID_CELL_PX, Number.isFinite(cellSize) ? cellSize : DEFAULT_OBSTACLE_GRID_CELL_PX),
        );
    }

    public get Count(): number {
        return this.items.length;
    }

    public Insert(rect: DiagramRect): void {
        if (!Number.isFinite(rect.X) || !Number.isFinite(rect.Y) || rect.Width <= 0 || rect.Height <= 0) {
            return;
        }
        const idx = this.items.length;
        const box = toEdgeBox(rect, 0);
        this.items.push(rect);
        this.boxes.push(box);
        this.seenStamp.push(0);

        const minCx = Math.floor(box.Left / this.cellSize);
        const maxCx = Math.floor(box.Right / this.cellSize);
        const minCy = Math.floor(box.Top / this.cellSize);
        const maxCy = Math.floor(box.Bottom / this.cellSize);
        const safeCoords =
            Number.isSafeInteger(minCx) &&
            Number.isSafeInteger(maxCx) &&
            Number.isSafeInteger(minCy) &&
            Number.isSafeInteger(maxCy);
        const spanX = maxCx - minCx + 1;
        const spanY = maxCy - minCy + 1;
        const spanCells = spanX * spanY;
        if (!safeCoords || !Number.isFinite(spanCells) || spanX <= 0 || spanY <= 0 || spanCells > MAX_CELLS_PER_OBSTACLE) {
            this.oversized.push(idx);
            return;
        }
        for (let cy = minCy; cy <= maxCy; cy++) {
            for (let cx = minCx; cx <= maxCx; cx++) {
                const k = cellKey(cx, cy);
                const bucket = this.cells.get(k);
                if (bucket) bucket.push(idx);
                else this.cells.set(k, [idx]);
            }
        }
    }

    public QueryRect(box: DiagramIndexedBox): DiagramRect[] {
        if (this.items.length === 0) return [];
        this.queryStamp++;
        if (this.queryStamp >= 0xfffffff0) {
            this.seenStamp.fill(0);
            this.queryStamp = 1;
        }
        const stamp = this.queryStamp;
        const found: DiagramRect[] = [];

        const minCx = Math.floor(box.Left / this.cellSize);
        const maxCx = Math.floor(box.Right / this.cellSize);
        const minCy = Math.floor(box.Top / this.cellSize);
        const maxCy = Math.floor(box.Bottom / this.cellSize);
        const safeCoords =
            Number.isSafeInteger(minCx) &&
            Number.isSafeInteger(maxCx) &&
            Number.isSafeInteger(minCy) &&
            Number.isSafeInteger(maxCy);
        const spanX = maxCx - minCx + 1;
        const spanY = maxCy - minCy + 1;
        const spanCells = spanX * spanY;
        const directScanLimit = Math.max(DIRECT_SCAN_CELL_THRESHOLD, this.items.length);

        const tryVisit = (idx: number): void => {
            if (this.seenStamp[idx] === stamp) return;
            this.seenStamp[idx] = stamp;
            if (boxesOverlap(this.boxes[idx]!, box)) {
                found.push(this.items[idx]!);
            }
        };

        if (!safeCoords || !Number.isFinite(spanCells) || spanX <= 0 || spanY <= 0 || spanCells > directScanLimit) {
            for (let i = 0; i < this.items.length; i++) tryVisit(i);
            return found;
        }

        for (let i = 0; i < this.oversized.length; i++) {
            tryVisit(this.oversized[i]!);
        }
        for (let cy = minCy; cy <= maxCy; cy++) {
            for (let cx = minCx; cx <= maxCx; cx++) {
                const bucket = this.cells.get(cellKey(cx, cy));
                if (!bucket) continue;
                for (let i = 0; i < bucket.length; i++) {
                    tryVisit(bucket[i]!);
                }
            }
        }
        return found;
    }
}

function pickClosestChannels(sortedClear: readonly number[], refs: readonly number[], maxCount: number): number[] {
    if (sortedClear.length <= maxCount) return [...sortedClear];
    const picked = new Set<number>();
    // Always preserve outermost top/bottom or left/right perimeter channels if clear
    picked.add(sortedClear[0]!);
    picked.add(sortedClear[sortedClear.length - 1]!);

    const scored = sortedClear.map((coord) => {
        let minDist = Number.POSITIVE_INFINITY;
        for (const ref of refs) {
            minDist = Math.min(minDist, Math.abs(coord - ref));
        }
        return { coord, minDist };
    });
    scored.sort((a, b) => a.minDist - b.minDist);
    for (const entry of scored) {
        if (picked.size >= maxCount) break;
        picked.add(entry.coord);
    }
    return [...picked].sort((a, b) => a - b);
}
