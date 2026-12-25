/**
 * Pure L0 geometry and viewport math for `@memberjunction/whiteboard-core`.
 */

import type { WhiteboardBounds, WhiteboardPoint } from './whiteboard-state.js';

export interface WhiteboardViewport {
    PanX: number;
    PanY: number;
    Zoom: number;
}

export const WHITEBOARD_MIN_ZOOM = 0.25; // Lower zoom bound matching board canvas zoom floor
export const WHITEBOARD_MAX_ZOOM = 3; // Upper zoom bound matching board canvas zoom ceiling
export const WHITEBOARD_ZOOM_STEP = 1.2; // Multiplicative zoom step per zoom-in/zoom-out click

/** Clamp a zoom factor to `[WHITEBOARD_MIN_ZOOM, WHITEBOARD_MAX_ZOOM]`. */
export function ClampWhiteboardZoom(zoom: number): number {
    if (!Number.isFinite(zoom)) {
        return 1;
    }
    return Math.min(WHITEBOARD_MAX_ZOOM, Math.max(WHITEBOARD_MIN_ZOOM, zoom));
}

/** Convert screen/client coordinates inside the canvas box into board coordinates. */
export function ScreenToBoardPoint(
    screenX: number,
    screenY: number,
    viewport: WhiteboardViewport,
): WhiteboardPoint {
    const z = ClampWhiteboardZoom(viewport.Zoom);
    return {
        X: (screenX - viewport.PanX) / z,
        Y: (screenY - viewport.PanY) / z,
    };
}

/** Convert board coordinates into screen/client coordinates inside the canvas box. */
export function BoardToScreenPoint(
    boardX: number,
    boardY: number,
    viewport: WhiteboardViewport,
): WhiteboardPoint {
    const z = ClampWhiteboardZoom(viewport.Zoom);
    return {
        X: boardX * z + viewport.PanX,
        Y: boardY * z + viewport.PanY,
    };
}

/** Compute a viewport that centers and fits `bounds` inside a `viewportWidth × viewportHeight` box. */
export function ComputeFitToViewViewport(
    bounds: WhiteboardBounds | null,
    viewportWidth: number,
    viewportHeight: number,
    paddingPx = 48,
): WhiteboardViewport {
    if (!bounds || viewportWidth <= 0 || viewportHeight <= 0) {
        return { PanX: 0, PanY: 0, Zoom: 1 };
    }
    const contentW = Math.max(1, bounds.W);
    const contentH = Math.max(1, bounds.H);
    const availW = Math.max(1, viewportWidth - paddingPx * 2);
    const availH = Math.max(1, viewportHeight - paddingPx * 2);
    const zoom = ClampWhiteboardZoom(Math.min(1.25, availW / contentW, availH / contentH));
    const centerX = bounds.X + bounds.W / 2;
    const centerY = bounds.Y + bounds.H / 2;
    return {
        PanX: Math.round(viewportWidth / 2 - centerX * zoom),
        PanY: Math.round(viewportHeight / 2 - centerY * zoom),
        Zoom: zoom,
    };
}

/** Return the center point of a bounding box. */
export function BoundsCenter(bounds: WhiteboardBounds): WhiteboardPoint {
    return {
        X: bounds.X + bounds.W / 2,
        Y: bounds.Y + bounds.H / 2,
    };
}

/** Build an SVG path `d` string from an ordered list of ink points. */
export function BuildInkSvgPath(points: readonly WhiteboardPoint[]): string {
    if (points.length === 0) {
        return '';
    }
    if (points.length === 1) {
        const pt = points[0];
        return `M ${pt.X} ${pt.Y} L ${pt.X + 0.5} ${pt.Y + 0.5}`;
    }
    const parts: string[] = [`M ${points[0].X} ${points[0].Y}`];
    for (let i = 1; i < points.length; i += 1) {
        parts.push(`L ${points[i].X} ${points[i].Y}`);
    }
    return parts.join(' ');
}
