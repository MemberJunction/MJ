/**
 * Pure L0 viewport math, screen/canvas coordinate transforms, bounding box
 * calculation, and marquee box-selection geometry for `@memberjunction/diagram-core`.
 */
import { DiagramIdSet } from './ids.js';
import type {
    DiagramBounds,
    DiagramDocument,
    DiagramPoint,
    DiagramRect,
    DiagramSelection,
    DiagramViewport,
} from './types.js';

/** Default maximum automatic fit scale so small diagrams stay crisp and never blow up past 95%. */
export const DEFAULT_MAX_FIT_SCALE = 0.95;
/** Default minimum viewport zoom scale matching MJ flow and diagram canvas limits. */
export const DEFAULT_MIN_FIT_SCALE = 0.15;
/** Default maximum interactive zoom scale (300%). */
export const DEFAULT_MAX_ZOOM_SCALE = 3.0;
/** Default canvas viewport margin (px) applied around content during fit-to-view. */
export const DEFAULT_FIT_PADDING_PX = 72;
/** Minimum usable viewport dimension (px) after subtracting padding during fit-to-view. */
const MIN_AVAILABLE_VIEWPORT_PX = 80;
/** Fallback width (px) when an input rectangle omits a positive width. */
export const DEFAULT_VIEWPORT_NODE_WIDTH = 240;
/** Fallback height (px) when an input rectangle omits a positive height. */
export const DEFAULT_VIEWPORT_NODE_HEIGHT = 100;

/** Optional tuning parameters for `ComputeFitViewport`. */
export interface DiagramFitViewportOptions {
    Padding?: number;
    MaxScale?: number;
    MinScale?: number;
    DefaultWidth?: number;
    DefaultHeight?: number;
}

/** Optional extra extents included when computing full document bounds. */
export interface DiagramDocumentBoundsOptions {
    ExtraPoints?: readonly DiagramPoint[];
    ExtraRects?: readonly DiagramRect[];
    ExtraBounds?: readonly DiagramBounds[];
}

/**
 * Computes the combined axis-aligned bounding box of nodes, groups, and any
 * optional routed edge points or label pill rectangles.
 */
export function ComputeDocumentBounds(
    doc: Pick<DiagramDocument, 'Nodes' | 'Groups'>,
    options?: DiagramDocumentBoundsOptions,
): DiagramBounds | null {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    const expandRect = (x: number, y: number, w: number, h: number): void => {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        const safeW = Number.isFinite(w) && w > 0 ? w : 0;
        const safeH = Number.isFinite(h) && h > 0 ? h : 0;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + safeW);
        maxY = Math.max(maxY, y + safeH);
    };

    for (const group of doc.Groups) {
        expandRect(group.Position.X, group.Position.Y, group.Size.Width, group.Size.Height);
    }
    for (const node of doc.Nodes) {
        expandRect(node.Position.X, node.Position.Y, node.Size.Width, node.Size.Height);
    }
    for (const rect of options?.ExtraRects ?? []) {
        expandRect(rect.X, rect.Y, rect.Width, rect.Height);
    }
    for (const b of options?.ExtraBounds ?? []) {
        if (Number.isFinite(b.MinX) && Number.isFinite(b.MinY) && Number.isFinite(b.MaxX) && Number.isFinite(b.MaxY)) {
            minX = Math.min(minX, b.MinX);
            minY = Math.min(minY, b.MinY);
            maxX = Math.max(maxX, b.MaxX);
            maxY = Math.max(maxY, b.MaxY);
        }
    }
    for (const pt of options?.ExtraPoints ?? []) {
        if (Number.isFinite(pt.X) && Number.isFinite(pt.Y)) {
            minX = Math.min(minX, pt.X);
            minY = Math.min(minY, pt.Y);
            maxX = Math.max(maxX, pt.X);
            maxY = Math.max(maxY, pt.Y);
        }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
        return null;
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
 * Computes a centered pan `{ X, Y }` and clamped zoom `Scale` fitting all `rects`
 * inside `(viewportWidth, viewportHeight)` with breathing room.
 */
export function ComputeFitViewport(
    rects: readonly Partial<DiagramRect>[],
    viewportWidth: number,
    viewportHeight: number,
    options?: DiagramFitViewportOptions,
): DiagramViewport | null {
    if (rects.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) {
        return null;
    }

    const padding = options?.Padding ?? DEFAULT_FIT_PADDING_PX;
    const maxScale = options?.MaxScale ?? DEFAULT_MAX_FIT_SCALE;
    const minScale = options?.MinScale ?? DEFAULT_MIN_FIT_SCALE;
    const defaultW = options?.DefaultWidth ?? DEFAULT_VIEWPORT_NODE_WIDTH;
    const defaultH = options?.DefaultHeight ?? DEFAULT_VIEWPORT_NODE_HEIGHT;

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (const rect of rects) {
        const rx = typeof rect.X === 'number' && Number.isFinite(rect.X) ? rect.X : 0;
        const ry = typeof rect.Y === 'number' && Number.isFinite(rect.Y) ? rect.Y : 0;
        const rw = typeof rect.Width === 'number' && rect.Width > 0 ? rect.Width : defaultW;
        const rh = typeof rect.Height === 'number' && rect.Height > 0 ? rect.Height : defaultH;
        minX = Math.min(minX, rx);
        minY = Math.min(minY, ry);
        maxX = Math.max(maxX, rx + rw);
        maxY = Math.max(maxY, ry + rh);
    }

    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const availW = Math.max(MIN_AVAILABLE_VIEWPORT_PX, viewportWidth - padding * 2);
    const availH = Math.max(MIN_AVAILABLE_VIEWPORT_PX, viewportHeight - padding * 2);

    const rawScale = Math.min(availW / contentW, availH / contentH);
    const scale = Math.round(Math.max(minScale, Math.min(maxScale, rawScale)) * 1000) / 1000;

    return {
        X: Math.round((viewportWidth - contentW * scale) / 2 - minX * scale),
        Y: Math.round((viewportHeight - contentH * scale) / 2 - minY * scale),
        Scale: scale,
    };
}

/**
 * Converts a viewport-local screen pixel coordinate into canvas world units.
 */
export function ScreenToCanvasPoint(screenPoint: DiagramPoint, viewport: DiagramViewport): DiagramPoint {
    const scale = viewport.Scale > 0 ? viewport.Scale : 1;
    return {
        X: (screenPoint.X - viewport.X) / scale,
        Y: (screenPoint.Y - viewport.Y) / scale,
    };
}

/**
 * Converts a canvas world coordinate into viewport-local screen pixels.
 */
export function CanvasToScreenPoint(canvasPoint: DiagramPoint, viewport: DiagramViewport): DiagramPoint {
    return {
        X: canvasPoint.X * viewport.Scale + viewport.X,
        Y: canvasPoint.Y * viewport.Scale + viewport.Y,
    };
}

/**
 * Zooms a viewport toward a screen-space anchor point (such as the mouse cursor)
 * so the canvas point underneath the cursor stays stationary.
 */
export function ZoomViewportAtPoint(
    viewport: DiagramViewport,
    nextScale: number,
    anchorScreenPoint: DiagramPoint,
    minScale: number = DEFAULT_MIN_FIT_SCALE,
    maxScale: number = DEFAULT_MAX_ZOOM_SCALE,
): DiagramViewport {
    const clampedScale = Math.round(Math.max(minScale, Math.min(maxScale, nextScale)) * 1000) / 1000;
    const worldBefore = ScreenToCanvasPoint(anchorScreenPoint, viewport);
    return {
        X: Math.round(anchorScreenPoint.X - worldBefore.X * clampedScale),
        Y: Math.round(anchorScreenPoint.Y - worldBefore.Y * clampedScale),
        Scale: clampedScale,
    };
}

/**
 * Computes a viewport-centered canvas placement point for click-to-add shapes/nodes,
 * cascading diagonally across consecutive adds so new elements never stack identically.
 */
export function ComputeCanvasClickPlacement(
    viewport: DiagramViewport,
    stageWidth: number,
    stageHeight: number,
    itemWidth: number,
    itemHeight: number,
    cascadeIndex: number = 0,
    cascadeStepPx: number = 28,
    cascadeWrap: number = 6,
): DiagramPoint {
    const center = ScreenToCanvasPoint({ X: stageWidth / 2, Y: stageHeight / 2 }, viewport);
    const wrap = Math.max(1, cascadeWrap);
    const step = (Math.abs(cascadeIndex) % wrap) * cascadeStepPx;
    return {
        X: Math.round(center.X - itemWidth / 2 + step),
        Y: Math.round(center.Y - itemHeight / 2 + step),
    };
}

/** Normalizes any drag rectangle (including negative width/height drags) into positive extents. */
export function NormalizeRect(rect: DiagramRect): DiagramRect {
    const x = rect.Width >= 0 ? rect.X : rect.X + rect.Width;
    const y = rect.Height >= 0 ? rect.Y : rect.Y + rect.Height;
    return {
        X: x,
        Y: y,
        Width: Math.abs(rect.Width),
        Height: Math.abs(rect.Height),
    };
}

function rectsMatch(target: DiagramRect, marquee: DiagramRect, mode: 'intersect' | 'contain'): boolean {
    const tRight = target.X + target.Width;
    const tBottom = target.Y + target.Height;
    const mRight = marquee.X + marquee.Width;
    const mBottom = marquee.Y + marquee.Height;
    if (mode === 'contain') {
        return target.X >= marquee.X && tRight <= mRight && target.Y >= marquee.Y && tBottom <= mBottom;
    }
    return target.X <= mRight && tRight >= marquee.X && target.Y <= mBottom && tBottom >= marquee.Y;
}

/**
 * Computes which nodes, groups, and edges fall inside (or intersect) a marquee
 * selection rectangle in canvas coordinates.
 */
export function ComputeMarqueeSelection(
    doc: Pick<DiagramDocument, 'Nodes' | 'Groups' | 'Edges'>,
    marqueeRect: DiagramRect,
    mode: 'intersect' | 'contain' = 'intersect',
): DiagramSelection {
    const norm = NormalizeRect(marqueeRect);
    const nodeIDs: string[] = [];
    const groupIDs: string[] = [];
    const selectedNodeSet = new DiagramIdSet();

    for (const node of doc.Nodes) {
        const rect: DiagramRect = {
            X: node.Position.X,
            Y: node.Position.Y,
            Width: node.Size.Width,
            Height: node.Size.Height,
        };
        if (rectsMatch(rect, norm, mode)) {
            nodeIDs.push(node.ID);
            selectedNodeSet.Add(node.ID);
        }
    }

    for (const group of doc.Groups) {
        const rect: DiagramRect = {
            X: group.Position.X,
            Y: group.Position.Y,
            Width: group.Size.Width,
            Height: group.Size.Height,
        };
        if (rectsMatch(rect, norm, mode)) {
            groupIDs.push(group.ID);
        }
    }

    const edgeIDs = doc.Edges
        .filter((edge) => selectedNodeSet.Has(edge.SourceNodeID) && selectedNodeSet.Has(edge.TargetNodeID))
        .map((edge) => edge.ID);

    return {
        NodeIDs: nodeIDs,
        EdgeIDs: edgeIDs,
        GroupIDs: groupIDs,
    };
}
