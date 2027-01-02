/**
 * Pure L0 deterministic vector path, text layout, route marker, and page-clipping
 * geometry for `@memberjunction/diagram-core`.
 *
 * All emitted paths use world-space `M/L/C/Q/Z` commands so DOM, SVG, PDF, and
 * Canvas 2D PNG renderers replay identical geometry without CSS or SVG transforms.
 */
import type { DiagramCardinality, DiagramMarkerKind, DiagramPoint, DiagramRect, DiagramShapeKind } from './types.js';

export interface DiagramScenePath {
    PathD: string;
    Fill: string;
    FillOpacity?: number;
    Stroke: string;
    StrokeWidth: number;
    StrokeDasharray?: string;
    StrokeLinecap?: 'butt' | 'round' | 'square';
    StrokeLinejoin?: 'miter' | 'round' | 'bevel';
}

export interface DiagramSceneTextRun {
    Text: string;
    X: number;
    Y: number;
    Width: number;
    Height: number;
    FontFamily: string;
    FontSize: number;
    FontWeight: number;
    Align: 'left' | 'center' | 'right';
    Color: string;
}

export interface DiagramSceneMarker {
    Kind: Exclude<DiagramMarkerKind, 'none'>;
    End: 'start' | 'end';
    Tip: DiagramPoint;
    Base: DiagramPoint;
    Scale: number;
    TrimDistance: number;
    AngleRad: number;
    Paths: readonly DiagramScenePath[];
}

export interface DiagramTextLayoutOptions {
    Box: DiagramRect;
    FontFamily: string;
    FontSize: number;
    FontWeight: number;
    Align: 'left' | 'center' | 'right';
    Color: string;
    LineHeightRatio?: number;
    MaxLines?: number;
    VerticalAlign?: 'top' | 'middle' | 'bottom';
    IsMono?: boolean;
}

export interface DiagramTextLayoutResult {
    Runs: readonly DiagramSceneTextRun[];
    Bounds: DiagramRect;
    Truncated: boolean;
}

/** Minimum safe width (px) for mounting a card slot inside a shape. */
export const MIN_CARD_SLOT_WIDTH_PX = 24;
/** Minimum safe height (px) for mounting a card slot inside a shape. */
export const MIN_CARD_SLOT_HEIGHT_PX = 18;
/** Default edge stroke width (px) above which marker geometry scales proportionally. */
export const DEFAULT_EDGE_STROKE_WIDTH_PX = 2;
/** Base half-box margin (px) around marker tips at the default stroke width. */
export const MARKER_CLIP_RADIUS_PX = 18;
const MIN_CARD_HEADER_HEIGHT_PX = 16; // Minimum label header height (px) retained above a mounted card slot.
const CARD_SLOT_GAP_PX = 4; // Vertical separation (px) between shape label header and card slot.
const DOCUMENT_WAVE_CREST_RATIO = 0.79; // Analytical Bézier crest of document bottom wave (0.86 - 0.24/(2*sqrt(3)) ≈ 0.7907).
const BEZIER_CIRCLE_KAPPA = 0.5522847498; // Standard 4-segment cubic Bézier circle constant (4*(sqrt(2)-1)/3).
const DEFAULT_LINE_HEIGHT_RATIO = 1.3; // Multi-line vertical rhythm for wrapped diagram labels.
const BASELINE_ASCENT_RATIO = 0.78; // Ascent fraction from line top to SVG/PDF/Canvas baseline.
const MIN_TANGENT_DISTANCE_PX = 0.01; // Minimum segment span preventing degenerate marker angles.
const CURVE_TRIM_SAMPLES = 32; // Uniform chord-length samples for accurate De Casteljau Bézier endpoint trimming.
const CURVE_CLIP_SAMPLES = 32; // Uniform cubic Bézier sampling steps combined with exact extrema and boundary crossings.
const QUAD_CURVE_SAMPLES = 16; // Uniform quadratic Bézier sampling steps combined with exact extrema and crossings.
const CURVE_CROSSING_BISECT_STEPS = 20; // Bisection iterations yielding <1e-6 parameter precision at clip boundaries.
const GRAPHEME_SEGMENTER: Intl.Segmenter | null =
    typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter('en', { granularity: 'grapheme' })
        : null;
const COMBINING_MARK_RE = /^[\p{Mn}\p{Me}]$/u;
const r2 = (n: number): number => Math.round(n * 100) / 100;
const ceil2 = (n: number): number => Math.ceil(n * 100 - 1e-9) / 100;
const floor2 = (n: number): number => Math.floor(n * 100 + 1e-9) / 100;
const sp = (
    PathD: string,
    Fill: string,
    Stroke: string,
    StrokeWidth: number,
    extra?: Partial<DiagramScenePath>,
): DiagramScenePath => ({ PathD, Fill, Stroke, StrokeWidth, ...extra });

/** Builds a world-space cubic Bézier rounded rectangle path (`M/L/C/Z`). */
export function BuildRoundedRectPath(x: number, y: number, w: number, h: number, radius: number): string {
    const rx = Math.max(0, Math.min(radius, w / 2, h / 2));
    if (rx <= 0.01) {
        return `M ${r2(x)} ${r2(y)} L ${r2(x + w)} ${r2(y)} L ${r2(x + w)} ${r2(y + h)} L ${r2(x)} ${r2(y + h)} Z`;
    }
    const k = rx * BEZIER_CIRCLE_KAPPA;
    const x0 = r2(x), x1 = r2(x + rx), x2 = r2(x + w - rx), x3 = r2(x + w);
    const y0 = r2(y), y1 = r2(y + rx), y2 = r2(y + h - rx), y3 = r2(y + h);
    return [
        `M ${x1} ${y0} L ${x2} ${y0}`,
        `C ${r2(x2 + k)} ${y0} ${x3} ${r2(y1 - k)} ${x3} ${y1} L ${x3} ${y2}`,
        `C ${x3} ${r2(y2 + k)} ${r2(x2 + k)} ${y3} ${x2} ${y3} L ${x1} ${y3}`,
        `C ${r2(x1 - k)} ${y3} ${x0} ${r2(y2 + k)} ${x0} ${y2} L ${x0} ${y1}`,
        `C ${x0} ${r2(y1 - k)} ${r2(x1 - k)} ${y0} ${x1} ${y0} Z`,
    ].join(' ');
}

/** Builds a top-rounded header strip path (`M/L/C/Z`) with square bottom corners meeting the divider line. */
export function BuildTopRoundedRectPath(x: number, y: number, w: number, h: number, radius: number): string {
    const rx = Math.max(0, Math.min(radius, w / 2, h));
    if (rx <= 0.01) {
        return `M ${r2(x)} ${r2(y)} L ${r2(x + w)} ${r2(y)} L ${r2(x + w)} ${r2(y + h)} L ${r2(x)} ${r2(y + h)} Z`;
    }
    const k = rx * BEZIER_CIRCLE_KAPPA;
    const x0 = r2(x), x1 = r2(x + rx), x2 = r2(x + w - rx), x3 = r2(x + w);
    const y0 = r2(y), y1 = r2(y + rx), y3 = r2(y + h);
    return [
        `M ${x1} ${y0} L ${x2} ${y0}`,
        `C ${r2(x2 + k)} ${y0} ${x3} ${r2(y1 - k)} ${x3} ${y1}`,
        `L ${x3} ${y3} L ${x0} ${y3} L ${x0} ${y1}`,
        `C ${x0} ${r2(y1 - k)} ${r2(x1 - k)} ${y0} ${x1} ${y0} Z`,
    ].join(' ');
}

/** Builds a world-space 4-segment cubic Bézier ellipse path (`M/C/Z`). */
export function BuildEllipsePath(cx: number, cy: number, rx: number, ry: number): string {
    const kx = rx * BEZIER_CIRCLE_KAPPA;
    const ky = ry * BEZIER_CIRCLE_KAPPA;
    return [
        `M ${r2(cx)} ${r2(cy - ry)}`,
        `C ${r2(cx + kx)} ${r2(cy - ry)} ${r2(cx + rx)} ${r2(cy - ky)} ${r2(cx + rx)} ${r2(cy)}`,
        `C ${r2(cx + rx)} ${r2(cy + ky)} ${r2(cx + kx)} ${r2(cy + ry)} ${r2(cx)} ${r2(cy + ry)}`,
        `C ${r2(cx - kx)} ${r2(cy + ry)} ${r2(cx - rx)} ${r2(cy + ky)} ${r2(cx - rx)} ${r2(cy)}`,
        `C ${r2(cx - rx)} ${r2(cy - ky)} ${r2(cx - kx)} ${r2(cy - ry)} ${r2(cx)} ${r2(cy - ry)} Z`,
    ].join(' ');
}

function buildSpecialShapePaths(
    kind: DiagramShapeKind,
    rect: DiagramRect,
    fill: string,
    border: string,
    accent: string,
    headerFill: string,
): DiagramScenePath[] | null {
    const { X: x, Y: y, Width: w, Height: h } = rect;
    const x2 = x + w, y2 = y + h, cx = x + w / 2, cy = y + h / 2;
    switch (kind) {
        case 'decision':
            return [sp(`M ${r2(cx)} ${r2(y)} L ${r2(x2)} ${r2(cy)} L ${r2(cx)} ${r2(y2)} L ${r2(x)} ${r2(cy)} Z`, fill, accent, 2)];
        case 'start-end':
            return [sp(BuildRoundedRectPath(x, y, w, h, Math.min(w, h) / 2), fill, accent, 2)];
        case 'database': {
            const ry = Math.min(14, h * 0.22, Math.max(6, Math.round(h * 0.14)));
            const rx = w / 2, kx = rx * BEZIER_CIRCLE_KAPPA, ky = ry * BEZIER_CIRCLE_KAPPA, by = y2 - ry;
            const body = [
                `M ${r2(x)} ${r2(y + ry)} L ${r2(x)} ${r2(by)}`,
                `C ${r2(x)} ${r2(by + ky)} ${r2(cx - kx)} ${r2(y2)} ${r2(cx)} ${r2(y2)}`,
                `C ${r2(cx + kx)} ${r2(y2)} ${r2(x2)} ${r2(by + ky)} ${r2(x2)} ${r2(by)}`,
                `L ${r2(x2)} ${r2(y + ry)}`,
            ].join(' ');
            return [sp(body, fill, accent, 1.8), sp(BuildEllipsePath(cx, y + ry, rx, ry), fill, accent, 1.8)];
        }
        case 'note': {
            const f = Math.min(16, w * 0.25, h * 0.25);
            const body = `M ${r2(x)} ${r2(y)} L ${r2(x2 - f)} ${r2(y)} L ${r2(x2)} ${r2(y + f)} L ${r2(x2)} ${r2(y2)} L ${r2(x)} ${r2(y2)} Z`;
            const crease = `M ${r2(x2 - f)} ${r2(y)} L ${r2(x2 - f)} ${r2(y + f)} L ${r2(x2)} ${r2(y + f)}`;
            return [sp(body, fill, border, 1.5), sp(crease, 'none', border, 1.5)];
        }
        case 'sticky': {
            const fx = x + w * 0.8, fy = y + h * 0.75;
            const body = `M ${r2(x)} ${r2(y)} L ${r2(x2)} ${r2(y)} L ${r2(x2)} ${r2(fy)} L ${r2(fx)} ${r2(y2)} L ${r2(x)} ${r2(y2)} Z`;
            const fold = `M ${r2(fx)} ${r2(y2)} L ${r2(fx)} ${r2(fy)} L ${r2(x2)} ${r2(fy)}`;
            return [sp(body, fill, accent, 1.6), sp(fold, 'none', accent, 1.4)];
        }
        case 'subprocess': {
            const ins = Math.min(14, w * 0.1);
            const rails = `M ${r2(x + ins)} ${r2(y)} L ${r2(x + ins)} ${r2(y2)} M ${r2(x2 - ins)} ${r2(y)} L ${r2(x2 - ins)} ${r2(y2)}`;
            return [sp(BuildRoundedRectPath(x, y, w, h, 4), fill, accent, 1.8), sp(rails, 'none', accent, 1.6)];
        }
        case 'data':
            return [sp(`M ${r2(x + w * 0.15)} ${r2(y)} L ${r2(x2)} ${r2(y)} L ${r2(x2 - w * 0.15)} ${r2(y2)} L ${r2(x)} ${r2(y2)} Z`, fill, accent, 1.8)];
        case 'document': {
            const wy = y + h * 0.86;
            const d = `M ${r2(x)} ${r2(y)} L ${r2(x2)} ${r2(y)} L ${r2(x2)} ${r2(wy)} C ${r2(x + w * 0.65)} ${r2(y + h * 0.62)} ${r2(x + w * 0.35)} ${r2(y + h * 1.1)} ${r2(x)} ${r2(wy)} Z`;
            return [sp(d, fill, accent, 1.8)];
        }
        case 'actor': {
            const hr = Math.min(w * 0.12, h * 0.11), hy = y + hr + 2, neck = hy + hr;
            const hip = y + h * 0.48, armY = y + h * 0.31, footY = y + h * 0.7;
            const limbs = [
                `M ${r2(cx)} ${r2(neck)} L ${r2(cx)} ${r2(hip)}`,
                `M ${r2(cx - w * 0.18)} ${r2(armY)} L ${r2(cx + w * 0.18)} ${r2(armY)}`,
                `M ${r2(cx)} ${r2(hip)} L ${r2(cx - w * 0.16)} ${r2(footY)}`,
                `M ${r2(cx)} ${r2(hip)} L ${r2(cx + w * 0.16)} ${r2(footY)}`,
            ].join(' ');
            return [
                sp(BuildEllipsePath(cx, hy, hr, hr), 'none', accent, 2),
                sp(limbs, 'none', accent, 2, { StrokeLinecap: 'round', StrokeLinejoin: 'round' }),
            ];
        }
        case 'manual-operation':
            return [sp(`M ${r2(x)} ${r2(y)} L ${r2(x2)} ${r2(y)} L ${r2(x + w * 0.85)} ${r2(y2)} L ${r2(x + w * 0.15)} ${r2(y2)} Z`, fill, accent, 1.8)];
        case 'callout': {
            const by = y + h * 0.8;
            const d = `M ${r2(x)} ${r2(y)} L ${r2(x2)} ${r2(y)} L ${r2(x2)} ${r2(by)} L ${r2(x + w * 0.4)} ${r2(by)} L ${r2(x + w * 0.2)} ${r2(y2)} L ${r2(x + w * 0.2)} ${r2(by)} L ${r2(x)} ${r2(by)} Z`;
            return [sp(d, fill, accent, 1.8)];
        }
        case 'page-reference':
            return [sp(`M ${r2(x)} ${r2(y)} L ${r2(x2)} ${r2(y)} L ${r2(x2)} ${r2(y + h * 0.7)} L ${r2(cx)} ${r2(y2)} L ${r2(x)} ${r2(y + h * 0.7)} Z`, fill, accent, 1.8)];
        case 'lifeline': {
            const hh = Math.min(44, h * 0.3);
            return [
                sp(BuildRoundedRectPath(x, y, w, hh, 6), fill, accent, 1.8),
                sp(`M ${r2(cx)} ${r2(y + hh)} L ${r2(cx)} ${r2(y2)}`, 'none', accent, 1.8, { StrokeDasharray: '6 5' }),
            ];
        }
        case 'table': {
            const hh = Math.min(34, h * 0.3), r1 = y + hh + (h - hh) * 0.5, kc = x + Math.min(44, w * 0.3);
            const grid = `M ${r2(x)} ${r2(y + hh)} L ${r2(x2)} ${r2(y + hh)} M ${r2(x)} ${r2(r1)} L ${r2(x2)} ${r2(r1)} M ${r2(kc)} ${r2(y + hh)} L ${r2(kc)} ${r2(y2)}`;
            return [
                sp(BuildRoundedRectPath(x, y, w, h, 6), fill, border, 1.6),
                sp(BuildTopRoundedRectPath(x, y, w, hh, 6), headerFill, 'none', 0),
                sp(grid, 'none', border, 1.2),
            ];
        }
        default:
            return null;
    }
}

/** Builds concrete world-space vector paths for all 19 `DiagramShapeKind` values. */
export function BuildDiagramShapePaths(
    kind: DiagramShapeKind,
    rect: DiagramRect,
    fill: string,
    border: string,
    accent: string,
    headerFill: string,
): DiagramScenePath[] {
    const special = buildSpecialShapePaths(kind, rect, fill, border, accent, headerFill);
    if (special) return special;
    const { X: x, Y: y, Width: w, Height: h } = rect;
    if (kind === 'card') {
        const hh = Math.min(h, Math.min(30, Math.max(20, h * 0.22)));
        return [
            sp(BuildRoundedRectPath(x, y, w, h, 10), fill, border, 1.6),
            sp(BuildTopRoundedRectPath(x, y, w, hh, 10), headerFill, 'none', 0),
            sp(`M ${r2(x)} ${r2(y + hh)} L ${r2(x + w)} ${r2(y + hh)}`, 'none', border, 1.2),
        ];
    }
    if (kind === 'group') return [sp(BuildRoundedRectPath(x, y, w, h, 12), fill, border, 1.5, { StrokeDasharray: '6 4' })];
    if (kind === 'swimlane') {
        const hh = Math.min(38, h * 0.28);
        return [
            sp(BuildRoundedRectPath(x, y, w, h, 12), fill, border, 1.5),
            sp(BuildTopRoundedRectPath(x, y, w, hh, 12), headerFill, 'none', 0),
            sp(`M ${r2(x)} ${r2(y + hh)} L ${r2(x + w)} ${r2(y + hh)}`, 'none', border, 1.2),
        ];
    }
    if (kind === 'custom') return [sp(BuildRoundedRectPath(x, y, w, h, 10), fill, border, 1.5)];
    return [
        sp(BuildRoundedRectPath(x, y, w, h, 10), fill, border, 1.5),
        sp(BuildRoundedRectPath(x, y, Math.min(5, w * 0.1), h, 2.5), accent, 'none', 0),
    ];
}

function clampBoxToRect(candidate: DiagramRect, container: DiagramRect): DiagramRect {
    const cMaxX = container.X + container.Width;
    const cMaxY = container.Y + container.Height;
    const x1 = ceil2(Math.max(container.X, Math.min(cMaxX, candidate.X)));
    const y1 = ceil2(Math.max(container.Y, Math.min(cMaxY, candidate.Y)));
    const x2 = floor2(Math.max(x1, Math.min(cMaxX, candidate.X + Math.max(0, candidate.Width))));
    const y2 = floor2(Math.max(y1, Math.min(cMaxY, candidate.Y + Math.max(0, candidate.Height))));
    return { X: x1, Y: y1, Width: r2(Math.max(0, x2 - x1)), Height: r2(Math.max(0, y2 - y1)) };
}

function diamondInscribedRectForYRange(rect: DiagramRect, y1: number, y2: number): DiagramRect {
    const cx = rect.X + rect.Width / 2;
    const cy = rect.Y + rect.Height / 2;
    const rx = rect.Width / 2;
    const ry = rect.Height / 2;
    if (rx <= 0 || ry <= 0 || y2 <= y1) return { X: r2(cx), Y: r2(y1), Width: 0, Height: 0 };
    const pad = Math.min(3, Math.max(1.5, Math.min(rect.Width, rect.Height) * 0.02));
    const maxDy = Math.max(Math.abs(y1 - cy), Math.abs(y2 - cy));
    const availHalfW = Math.max(0, rx * (1 - maxDy / ry) - pad);
    return clampBoxToRect({ X: cx - availHalfW, Y: y1, Width: availHalfW * 2, Height: y2 - y1 }, rect);
}

function pillInscribedRect(rect: DiagramRect): DiagramRect {
    const { X: x, Y: y, Width: w, Height: h } = rect;
    const r = Math.min(w, h) / 2;
    const pad = Math.min(3, Math.max(1.5, r * 0.12));
    if (w >= h) {
        const py = Math.max(1, Math.min(r - pad - 0.5, Math.max(3, Math.min(h * 0.14, r * 0.28))));
        const dy = Math.max(0, r - py);
        const px = r - Math.sqrt(Math.max(0, r * r - dy * dy)) + pad;
        return clampBoxToRect({ X: x + px, Y: y + py, Width: w - px * 2, Height: h - py * 2 }, rect);
    }
    const px = Math.max(1, Math.min(r - pad - 0.5, Math.max(3, Math.min(w * 0.14, r * 0.28))));
    const dx = Math.max(0, r - px);
    const py = r - Math.sqrt(Math.max(0, r * r - dx * dx)) + pad;
    return clampBoxToRect({ X: x + px, Y: y + py, Width: w - px * 2, Height: h - py * 2 }, rect);
}

function stickyLeftOfFoldRect(rect: DiagramRect): DiagramRect {
    const { X: x, Y: y, Width: w, Height: h } = rect;
    const px = Math.min(10, w * 0.1);
    const py = Math.min(8, h * 0.12);
    const foldPad = Math.min(4, Math.max(2, Math.min(w, h) * 0.03));
    const rightX = x + w * 0.8 - foldPad;
    return clampBoxToRect({ X: x + px, Y: y + py, Width: rightX - (x + px), Height: h - py * 2 }, rect);
}

/** Computes the silhouette-safe body rectangle below the header divider of a `table` node. */
export function ComputeTableBodyBox(rect: DiagramRect): DiagramRect {
    const hh = Math.min(34, rect.Height * 0.3);
    const pxS = Math.min(8, rect.Width * 0.08);
    const bodyContainer: DiagramRect = { X: rect.X, Y: rect.Y + hh, Width: rect.Width, Height: Math.max(0, rect.Height - hh) };
    return clampBoxToRect(
        { X: rect.X + pxS, Y: rect.Y + hh + 6, Width: rect.Width - pxS * 2, Height: rect.Height - hh - 12 },
        bodyContainer,
    );
}

function shapeUsableRect(kind: DiagramShapeKind, rect: DiagramRect): DiagramRect {
    const { X: x, Y: y, Width: w, Height: h } = rect;
    const inset = (dx: number, dy: number, dw: number, dh: number): DiagramRect =>
        clampBoxToRect({ X: x + dx, Y: y + dy, Width: dw, Height: dh }, rect);
    switch (kind) {
        case 'decision': {
            const padY = Math.min(3, Math.max(1.5, h * 0.02));
            return diamondInscribedRectForYRange(rect, y + h * 0.25 + padY, y + h * 0.75 - padY);
        }
        case 'database': {
            const ry = Math.min(14, h * 0.22, Math.max(6, Math.round(h * 0.14)));
            const cap = ry * 2 + Math.min(4, h * 0.08);
            const bottomPad = ry + Math.min(2, h * 0.04);
            const px = Math.min(10, w * 0.1);
            return inset(px, cap, w - px * 2, h - cap - bottomPad);
        }
        case 'document': {
            const px = Math.min(10, w * 0.1);
            const py = Math.min(8, h * 0.12);
            const bottomY = y + Math.min(h * 0.76, h * DOCUMENT_WAVE_CREST_RATIO - Math.min(2.5, h * 0.05));
            return inset(px, py, w - px * 2, bottomY - (y + py));
        }
        case 'actor': return inset(Math.min(4, w * 0.08), h * 0.72, w - Math.min(8, w * 0.16), h * 0.28);
        case 'lifeline': {
            const hh = Math.min(44, h * 0.3);
            const px = Math.min(8, w * 0.1), py = Math.min(3, hh * 0.1);
            return inset(px, py, w - px * 2, hh - py * 2);
        }
        case 'table': {
            const hh = Math.min(34, h * 0.3);
            const px = Math.min(8, w * 0.1), py = Math.min(3, hh * 0.15);
            return inset(px, py, w - px * 2, hh - py * 2);
        }
        case 'callout': {
            const bodyH = h * 0.8;
            const px = Math.min(10, w * 0.1), py = Math.min(8, bodyH * 0.15);
            return inset(px, py, w - px * 2, bodyH - py * 2);
        }
        case 'page-reference': {
            const bodyH = h * 0.7;
            const px = Math.min(10, w * 0.1), py = Math.min(8, bodyH * 0.15);
            return inset(px, py, w - px * 2, bodyH - py * 2);
        }
        case 'data':
        case 'manual-operation': {
            const dx = Math.max(w * 0.15 + Math.min(3, Math.max(1.5, w * 0.02)), w * 0.16);
            const py = Math.min(8, h * 0.14);
            return inset(dx, py, w - dx * 2, h - py * 2);
        }
        case 'subprocess': {
            const ins = Math.min(14, w * 0.1) + Math.min(6, w * 0.06);
            const py = Math.min(8, h * 0.15);
            return inset(ins, py, w - ins * 2, h - py * 2);
        }
        case 'note': {
            const f = Math.min(16, w * 0.25, h * 0.25);
            const pxL = Math.min(10, w * 0.1);
            const pxR = f + Math.min(4, Math.max(2, w * 0.03));
            const py = Math.min(8, h * 0.12);
            return inset(pxL, py, w - pxL - pxR, h - py * 2);
        }
        case 'sticky': {
            const px = Math.min(10, w * 0.1);
            const py = Math.min(8, h * 0.12);
            const foldPad = Math.min(4, Math.max(2, Math.min(w, h) * 0.03));
            const bottomY = y + h * 0.75 - foldPad;
            return inset(px, py, w - px * 2, bottomY - (y + py));
        }
        case 'start-end':
            return pillInscribedRect(rect);
        default: {
            const pxL = Math.min(14, w * 0.12), pxR = Math.min(10, w * 0.1), py = Math.min(8, h * 0.15);
            return inset(pxL, py, w - pxL - pxR, h - py * 2);
        }
    }
}

function splitUsableBoxForCard(
    kind: DiagramShapeKind,
    rect: DiagramRect,
    inner: DiagramRect,
): { TextBox: DiagramRect; CardSlotBox?: DiagramRect } {
    const maxHeaderH = inner.Height - CARD_SLOT_GAP_PX - MIN_CARD_SLOT_HEIGHT_PX;
    if (inner.Width < MIN_CARD_SLOT_WIDTH_PX || maxHeaderH < MIN_CARD_HEADER_HEIGHT_PX) {
        return { TextBox: inner };
    }
    const headerH = Math.min(Math.max(20, inner.Height * 0.34), maxHeaderH);
    const textBox =
        kind === 'decision'
            ? diamondInscribedRectForYRange(rect, inner.Y, inner.Y + headerH)
            : clampBoxToRect({ X: inner.X, Y: inner.Y, Width: inner.Width, Height: headerH }, inner);
    const slotTop = textBox.Y + textBox.Height + CARD_SLOT_GAP_PX;
    const slotBot = inner.Y + inner.Height;
    const slot =
        kind === 'decision'
            ? diamondInscribedRectForYRange(rect, slotTop, slotBot)
            : clampBoxToRect({ X: inner.X, Y: slotTop, Width: inner.Width, Height: slotBot - slotTop }, inner);
    return slot.Width >= MIN_CARD_SLOT_WIDTH_PX && slot.Height >= MIN_CARD_SLOT_HEIGHT_PX
        ? { TextBox: textBox, CardSlotBox: slot }
        : { TextBox: inner };
}

/** Computes safe inner text and optional card-slot boxes strictly enclosed inside the drawn silhouette of `rect`. */
export function ComputeShapeContentBoxes(
    kind: DiagramShapeKind,
    rect: DiagramRect,
    hasCardSlot: boolean,
): { TextBox: DiagramRect; CardSlotBox?: DiagramRect } {
    const { X: x, Y: y, Width: w, Height: h } = rect;
    if ((kind === 'card' || kind === 'table') && hasCardSlot) {
        const hh = kind === 'card' ? Math.min(h, Math.min(30, Math.max(20, h * 0.22))) : Math.min(34, h * 0.3);
        const pxH = Math.min(10, w * 0.1), pyH = Math.min(4, hh * 0.18);
        const textBox = clampBoxToRect({ X: x + pxH, Y: y + pyH, Width: w - pxH * 2, Height: hh - pyH * 2 }, { X: x, Y: y, Width: w, Height: hh });
        const slot =
            kind === 'table'
                ? ComputeTableBodyBox(rect)
                : clampBoxToRect(
                      { X: x + Math.min(8, w * 0.08), Y: y + hh + 6, Width: w - Math.min(8, w * 0.08) * 2, Height: h - hh - 12 },
                      { X: x, Y: y + hh, Width: w, Height: Math.max(0, h - hh) },
                  );
        return slot.Width >= MIN_CARD_SLOT_WIDTH_PX && slot.Height >= MIN_CARD_SLOT_HEIGHT_PX
            ? { TextBox: textBox, CardSlotBox: slot }
            : { TextBox: textBox };
    }
    const inner = shapeUsableRect(kind, rect);
    if (!hasCardSlot) return { TextBox: inner };
    const primary = splitUsableBoxForCard(kind, rect, inner);
    if (primary.CardSlotBox || kind !== 'sticky') return primary;
    const alt = splitUsableBoxForCard(kind, rect, stickyLeftOfFoldRect(rect));
    return alt.CardSlotBox ? alt : { TextBox: inner };
}

function isAscii(text: string): boolean {
    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) >= 0x80) return false;
    }
    return true;
}

function isPrintableAscii(text: string): boolean {
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 0x20 || code > 0x7e) return false;
    }
    return true;
}

function segmentGraphemes(text: string): string[] {
    if (!text) return [];
    if (isPrintableAscii(text)) return text.split('');
    if (!GRAPHEME_SEGMENTER) return Array.from(text);
    const clusters: string[] = [];
    for (const seg of GRAPHEME_SEGMENTER.segment(text)) clusters.push(seg.segment);
    return clusters;
}

function isZeroAdvanceCodePoint(cp: number, ch: string): boolean {
    if (
        cp === 0x00ad ||
        (cp >= 0x200b && cp <= 0x200d) ||
        cp === 0xfeff ||
        (cp >= 0xfe00 && cp <= 0xfe0f) ||
        (cp >= 0x1f3fb && cp <= 0x1f3ff) ||
        (cp >= 0xe0020 && cp <= 0xe007f) ||
        (cp >= 0xe0100 && cp <= 0xe01ef)
    ) {
        return true;
    }
    return cp >= 0x0300 && COMBINING_MARK_RE.test(ch);
}

function baseCharAdvance(ch: string, cp: number, isMono: boolean): number {
    if (cp > 0x2e7f) return 1.0;
    if (isMono) return 0.6;
    const base = cp > 127 ? ch.normalize('NFD')[0] ?? ch : ch;
    if (base === ' ') return 0.28;
    if ('ilI1!|.,:;\'`'.includes(base)) return 0.3;
    if ('fjrt()[]{}'.includes(base)) return 0.38;
    if ('mwMW@%'.includes(base)) return 0.84;
    return base >= 'A' && base <= 'Z' ? 0.68 : 0.54;
}

function graphemeAdvance(cluster: string, isMono: boolean): number {
    const codePoints = Array.from(cluster);
    if (codePoints.length === 0) return 0;
    const firstCp = codePoints[0]!.codePointAt(0) ?? 32;
    const hasHighPictograph =
        codePoints.length > 1 &&
        codePoints.some((c) => {
            const cp = c.codePointAt(0) ?? 0;
            return cp >= 0x2000 && !isZeroAdvanceCodePoint(cp, c);
        });
    if (
        (firstCp >= 0x1f1e6 && firstCp <= 0x1f1ff) ||
        (codePoints.length > 1 && cluster.includes('\u20e3')) ||
        (hasHighPictograph && (cluster.includes('\u200d') || cluster.includes('\ufe0f')))
    ) {
        return 1.0;
    }
    let total = 0;
    for (const ch of codePoints) {
        const cp = ch.codePointAt(0) ?? 32;
        if (isZeroAdvanceCodePoint(cp, ch)) continue;
        total += baseCharAdvance(ch, cp, isMono);
    }
    return total;
}

/** Deterministic L0 advance width estimate (px) independent of browser font metrics. */
export function MeasureDiagramTextWidth(text: string, fontSize: number, fontWeight = 400, isMono = false): number {
    if (!text) return 0;
    let total = 0;
    if (isPrintableAscii(text)) {
        for (let i = 0; i < text.length; i++) total += baseCharAdvance(text[i]!, text.charCodeAt(i), isMono);
    } else {
        const normalized = text.normalize('NFC');
        for (const cluster of segmentGraphemes(normalized)) total += graphemeAdvance(cluster, isMono);
    }
    return r2(total * fontSize * (fontWeight >= 600 ? 1.04 : 1.0));
}

function wrapParagraphWords(
    words: readonly string[],
    maxW: number,
    fontSize: number,
    weight: number,
    isMono: boolean,
): string[] {
    const out: string[] = [];
    let line = '';
    const pushBroken = (word: string): void => {
        let cur = '';
        for (const cluster of segmentGraphemes(word)) {
            if (cur && MeasureDiagramTextWidth(cur + cluster, fontSize, weight, isMono) > maxW) {
                out.push(cur);
                cur = cluster;
            } else {
                cur += cluster;
            }
        }
        line = cur;
    };
    for (const word of words) {
        const cand = line ? `${line} ${word}` : word;
        if (MeasureDiagramTextWidth(cand, fontSize, weight, isMono) <= maxW) {
            line = cand;
        } else if (!line) {
            pushBroken(word);
        } else {
            out.push(line);
            if (MeasureDiagramTextWidth(word, fontSize, weight, isMono) <= maxW) line = word;
            else pushBroken(word);
        }
    }
    if (line) out.push(line);
    return out;
}

/** Wraps and clips `text` deterministically inside `options.Box`, returning baseline-positioned runs. */
export function LayoutDiagramText(text: string, options: DiagramTextLayoutOptions): DiagramTextLayoutResult {
    const { Box: box, FontFamily, FontSize, FontWeight, Align, Color } = options;
    const normalizedText = isAscii(text) ? text : text.normalize('NFC');
    if (!normalizedText.trim() || box.Width <= 0 || box.Height <= 0) {
        return { Runs: [], Bounds: { X: box.X, Y: box.Y, Width: 0, Height: 0 }, Truncated: false };
    }
    const isMono = options.IsMono ?? false;
    const lineH = r2(FontSize * (options.LineHeightRatio ?? DEFAULT_LINE_HEIGHT_RATIO));
    const maxW = Math.max(FontSize, box.Width);
    const maxLines = Math.max(1, options.MaxLines ?? Math.floor(Math.max(lineH, box.Height) / lineH));
    const paragraphs = normalizedText.trim().replace(/\r\n?/g, '\n').split('\n');
    const rawLines: string[] = [];
    for (const para of paragraphs) {
        const words = para.trim().split(/\s+/).filter(Boolean);
        if (!words.length) {
            if (paragraphs.length > 1) rawLines.push('');
            continue;
        }
        rawLines.push(...wrapParagraphWords(words, maxW, FontSize, FontWeight, isMono));
    }
    const truncated = rawLines.length > maxLines;
    const lines = truncated ? rawLines.slice(0, maxLines) : rawLines;
    if (truncated) {
        const clusters = segmentGraphemes(lines[lines.length - 1]!);
        while (clusters.length > 0 && MeasureDiagramTextWidth(clusters.join('') + '…', FontSize, FontWeight, isMono) > maxW) {
            clusters.pop();
        }
        lines[lines.length - 1] = clusters.join('').trimEnd() + '…';
    }
    const totalH = r2(lines.length * lineH);
    const vAlign = options.VerticalAlign ?? 'middle';
    const startY =
        vAlign === 'top' ? box.Y : vAlign === 'bottom' ? box.Y + box.Height - totalH : box.Y + (box.Height - totalH) / 2;
    const anchorX = Align === 'left' ? box.X : Align === 'right' ? box.X + box.Width : box.X + box.Width / 2;
    let maxLineW = 0;
    const runs: DiagramSceneTextRun[] = lines.map((lineText, idx) => {
        const w = MeasureDiagramTextWidth(lineText, FontSize, FontWeight, isMono);
        maxLineW = Math.max(maxLineW, w);
        const rawY = startY + idx * lineH + FontSize * BASELINE_ASCENT_RATIO;
        const clampedY = Math.min(box.Y + box.Height, Math.max(box.Y, rawY));
        return {
            Text: lineText,
            X: r2(anchorX),
            Y: r2(clampedY),
            Width: w,
            Height: lineH,
            FontFamily, FontSize, FontWeight, Align, Color,
        };
    });
    const bx = Align === 'left' ? box.X : Align === 'right' ? box.X + box.Width - maxLineW : box.X + (box.Width - maxLineW) / 2;
    return { Runs: runs, Bounds: { X: r2(bx), Y: r2(startY), Width: r2(maxLineW), Height: totalH }, Truncated: truncated };
}

/** Resolves effective edge marker honoring cardinality precedence over omitted, `'none'`, or `'arrow'`. */
export function ResolveEffectiveMarkerKind(
    explicit: DiagramMarkerKind | undefined,
    defaultKind: DiagramMarkerKind,
    cardinality?: DiagramCardinality,
): DiagramMarkerKind {
    const base = explicit ?? defaultKind;
    return base === 'arrow' || base === 'none' ? (cardinality ?? base) : base;
}

/** Computes the proportional marker scale factor (`>= 1`) for an edge stroke width. */
export function ComputeDiagramMarkerScale(strokeWidth: number): number {
    if (!Number.isFinite(strokeWidth) || strokeWidth <= DEFAULT_EDGE_STROKE_WIDTH_PX) return 1;
    return strokeWidth / DEFAULT_EDGE_STROKE_WIDTH_PX;
}

/** Computes the scaled marker clip radius (px) for an edge stroke width. */
export function ComputeDiagramMarkerClipRadius(strokeWidth: number): number {
    return Math.ceil(MARKER_CLIP_RADIUS_PX * ComputeDiagramMarkerScale(strokeWidth));
}

function markerBaseTrimUnits(kind: Exclude<DiagramMarkerKind, 'none'>): number {
    switch (kind) {
        case 'arrow': return 10;
        case 'open-arrow': return 1;
        case 'diamond':
        case 'open-diamond': return 12;
        case 'triangle':
        case 'open-triangle': return 11;
        case 'circle': return 8;
        default: return 0;
    }
}

/** Computes world-space transformed paths for an edge endpoint marker oriented along its route tangent. */
export function BuildDiagramMarkerGeometry(
    kind: DiagramMarkerKind,
    end: 'start' | 'end',
    tip: DiagramPoint,
    adjacent: DiagramPoint,
    strokeColor: string,
    surfaceFill: string,
    strokeWidth: number,
): DiagramSceneMarker | undefined {
    if (kind === 'none') return undefined;
    const dx = tip.X - adjacent.X;
    const dy = tip.Y - adjacent.Y;
    const angle = Math.hypot(dx, dy) > MIN_TANGENT_DISTANCE_PX ? Math.atan2(dy, dx) : end === 'end' ? 0 : Math.PI;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const scale = ComputeDiagramMarkerScale(strokeWidth);
    const sw = Math.max(1.4, strokeWidth);
    const pt = (u: number, v: number): string => {
        const su = u * scale, sv = v * scale;
        return `${r2(tip.X + su * cos - sv * sin)} ${r2(tip.Y + su * sin + sv * cos)}`;
    };
    const circ = (u: number, rad: number): string =>
        BuildEllipsePath(tip.X + u * scale * cos, tip.Y + u * scale * sin, rad * scale, rad * scale);
    const paths: DiagramScenePath[] = [];
    const crow = () =>
        paths.push(sp(`M ${pt(-9, 0)} L ${pt(0, -5)} M ${pt(-9, 0)} L ${pt(0, 5)}`, 'none', strokeColor, sw, { StrokeLinecap: 'round' }));
    if (kind === 'arrow') {
        paths.push(sp(`M ${pt(-10, -4.5)} L ${pt(0, 0)} L ${pt(-10, 4.5)} Z`, strokeColor, 'none', 0));
    } else if (kind === 'open-arrow') {
        paths.push(sp(`M ${pt(-9, -4.5)} L ${pt(-1, 0)} L ${pt(-9, 4.5)}`, 'none', strokeColor, sw, { StrokeLinecap: 'round', StrokeLinejoin: 'round' }));
    } else if (kind === 'diamond' || kind === 'open-diamond') {
        paths.push(sp(`M ${pt(0, 0)} L ${pt(-6, -4)} L ${pt(-12, 0)} L ${pt(-6, 4)} Z`, kind === 'diamond' ? strokeColor : surfaceFill, strokeColor, sw, { StrokeLinejoin: 'round' }));
    } else if (kind === 'triangle' || kind === 'open-triangle') {
        paths.push(sp(`M ${pt(0, 0)} L ${pt(-11, -4.5)} L ${pt(-11, 4.5)} Z`, kind === 'triangle' ? strokeColor : surfaceFill, strokeColor, sw, { StrokeLinejoin: 'round' }));
    } else if (kind === 'circle') {
        paths.push(sp(circ(-4.5, 3.8), strokeColor, 'none', 0));
    } else if (kind === 'crow-foot') {
        crow();
    } else if (kind === 'one') {
        paths.push(sp(`M ${pt(-5, -5)} L ${pt(-5, 5)} M ${pt(-10, -5)} L ${pt(-10, 5)}`, 'none', strokeColor, sw, { StrokeLinecap: 'round' }));
    } else if (kind === 'zero-or-one') {
        paths.push(sp(`M ${pt(-5, -5)} L ${pt(-5, 5)}`, 'none', strokeColor, sw, { StrokeLinecap: 'round' }));
        paths.push(sp(circ(-11.5, 3.2), surfaceFill, strokeColor, sw));
    } else if (kind === 'one-or-many') {
        crow();
        paths.push(sp(`M ${pt(-10, -5)} L ${pt(-10, 5)}`, 'none', strokeColor, sw, { StrokeLinecap: 'round' }));
    } else if (kind === 'zero-or-many') {
        crow();
        paths.push(sp(circ(-13, 3.2), surfaceFill, strokeColor, sw));
    }
    const trimDistance = r2(markerBaseTrimUnits(kind) * scale);
    const base: DiagramPoint = { X: r2(tip.X - trimDistance * cos), Y: r2(tip.Y - trimDistance * sin) };
    return {
        Kind: kind, End: end, Tip: { X: r2(tip.X), Y: r2(tip.Y) }, Base: base,
        Scale: r2(scale), TrimDistance: trimDistance, AngleRad: r2(angle), Paths: paths,
    };
}

/** Computes a tight world-space bounding box over `M/L/C/Q` scene paths including stroke half-width. */
export function ComputeDiagramPathsBounds(paths: readonly DiagramScenePath[]): DiagramRect | null {
    let minX = Number.POSITIVE_INFINITY, minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY, maxY = Number.NEGATIVE_INFINITY;
    for (const p of paths) {
        const nums = p.PathD.match(/-?\d+(?:\.\d+)?/g);
        if (!nums || nums.length < 2) continue;
        const pad = p.Stroke !== 'none' && p.StrokeWidth > 0 ? p.StrokeWidth / 2 : 0;
        for (let i = 0; i + 1 < nums.length; i += 2) {
            const x = Number(nums[i]!);
            const y = Number(nums[i + 1]!);
            minX = Math.min(minX, x - pad);
            minY = Math.min(minY, y - pad);
            maxX = Math.max(maxX, x + pad);
            maxY = Math.max(maxY, y + pad);
        }
    }
    if (!Number.isFinite(minX)) return null;
    return { X: r2(minX), Y: r2(minY), Width: r2(Math.max(0, maxX - minX)), Height: r2(Math.max(0, maxY - minY)) };
}

type EdgePathSegment =
    | { Kind: 'L'; P0: DiagramPoint; P1: DiagramPoint }
    | { Kind: 'Q'; P0: DiagramPoint; C: DiagramPoint; P1: DiagramPoint }
    | { Kind: 'C'; P0: DiagramPoint; C1: DiagramPoint; C2: DiagramPoint; P1: DiagramPoint };

const lerpPt = (a: DiagramPoint, b: DiagramPoint, t: number): DiagramPoint => ({
    X: a.X + (b.X - a.X) * t,
    Y: a.Y + (b.Y - a.Y) * t,
});

function evalEdgeSegment(seg: EdgePathSegment, t: number): DiagramPoint {
    if (seg.Kind === 'L') return lerpPt(seg.P0, seg.P1, t);
    const mt = 1 - t;
    if (seg.Kind === 'Q') {
        return {
            X: mt * mt * seg.P0.X + 2 * mt * t * seg.C.X + t * t * seg.P1.X,
            Y: mt * mt * seg.P0.Y + 2 * mt * t * seg.C.Y + t * t * seg.P1.Y,
        };
    }
    return {
        X: mt ** 3 * seg.P0.X + 3 * mt ** 2 * t * seg.C1.X + 3 * mt * t ** 2 * seg.C2.X + t ** 3 * seg.P1.X,
        Y: mt ** 3 * seg.P0.Y + 3 * mt ** 2 * t * seg.C1.Y + 3 * mt * t ** 2 * seg.C2.Y + t ** 3 * seg.P1.Y,
    };
}

function parseEdgePathSegments(pathD: string): EdgePathSegment[] {
    const tokens = pathD.match(/[MLQC]|-?\d+(?:\.\d+)?/g);
    if (!tokens) return [];
    const segs: EdgePathSegment[] = [];
    let i = 0;
    let cur: DiagramPoint = { X: 0, Y: 0 };
    const nextPt = (): DiagramPoint => ({ X: Number(tokens[i++]!), Y: Number(tokens[i++]!) });
    while (i < tokens.length) {
        const cmd = tokens[i++]!;
        if (cmd === 'M') {
            cur = nextPt();
        } else if (cmd === 'L') {
            const p1 = nextPt();
            segs.push({ Kind: 'L', P0: cur, P1: p1 });
            cur = p1;
        } else if (cmd === 'Q') {
            const c = nextPt(), p1 = nextPt();
            segs.push({ Kind: 'Q', P0: cur, C: c, P1: p1 });
            cur = p1;
        } else if (cmd === 'C') {
            const c1 = nextPt(), c2 = nextPt(), p1 = nextPt();
            segs.push({ Kind: 'C', P0: cur, C1: c1, C2: c2, P1: p1 });
            cur = p1;
        }
    }
    return segs;
}

function measureSegmentCumLengths(seg: EdgePathSegment): number[] {
    if (seg.Kind === 'L') return [0, Math.hypot(seg.P1.X - seg.P0.X, seg.P1.Y - seg.P0.Y)];
    const lens = [0];
    let prev = seg.P0;
    let total = 0;
    for (let s = 1; s <= CURVE_TRIM_SAMPLES; s++) {
        const pt = evalEdgeSegment(seg, s / CURVE_TRIM_SAMPLES);
        total += Math.hypot(pt.X - prev.X, pt.Y - prev.Y);
        lens.push(total);
        prev = pt;
    }
    return lens;
}

function splitSegmentSuffixAtDistance(seg: EdgePathSegment, dist: number, cumLens: readonly number[]): EdgePathSegment {
    const total = cumLens[cumLens.length - 1]!;
    if (dist <= 0 || total <= 1e-9) return seg;
    let t = 1;
    if (seg.Kind === 'L') {
        t = Math.max(0, Math.min(1, dist / total));
        return { Kind: 'L', P0: lerpPt(seg.P0, seg.P1, t), P1: seg.P1 };
    }
    const steps = cumLens.length - 1;
    for (let s = 0; s < steps; s++) {
        if (cumLens[s + 1]! >= dist) {
            const span = cumLens[s + 1]! - cumLens[s]!;
            const frac = span > 1e-9 ? (dist - cumLens[s]!) / span : 0;
            t = (s + frac) / steps;
            break;
        }
    }
    if (seg.Kind === 'Q') {
        const a = lerpPt(seg.P0, seg.C, t), b = lerpPt(seg.C, seg.P1, t);
        return { Kind: 'Q', P0: lerpPt(a, b, t), C: b, P1: seg.P1 };
    }
    const a = lerpPt(seg.P0, seg.C1, t), b = lerpPt(seg.C1, seg.C2, t), c = lerpPt(seg.C2, seg.P1, t);
    const d = lerpPt(a, b, t), e = lerpPt(b, c, t);
    return { Kind: 'C', P0: lerpPt(d, e, t), C1: e, C2: c, P1: seg.P1 };
}

function reverseEdgeSegments(segs: readonly EdgePathSegment[]): EdgePathSegment[] {
    const out: EdgePathSegment[] = [];
    for (let i = segs.length - 1; i >= 0; i--) {
        const s = segs[i]!;
        if (s.Kind === 'L') out.push({ Kind: 'L', P0: s.P1, P1: s.P0 });
        else if (s.Kind === 'Q') out.push({ Kind: 'Q', P0: s.P1, C: s.C, P1: s.P0 });
        else out.push({ Kind: 'C', P0: s.P1, C1: s.C2, C2: s.C1, P1: s.P0 });
    }
    return out;
}

function trimEdgeSegmentsStart(segs: readonly EdgePathSegment[], trimDist: number): EdgePathSegment[] {
    let rem = trimDist;
    for (let i = 0; i < segs.length; i++) {
        const seg = segs[i]!;
        const lens = measureSegmentCumLengths(seg);
        const len = lens[lens.length - 1]!;
        if (rem >= len - 1e-6) {
            rem -= len;
            continue;
        }
        const trimmed = rem > 1e-6 ? splitSegmentSuffixAtDistance(seg, rem, lens) : seg;
        return [trimmed, ...segs.slice(i + 1)];
    }
    return [];
}

/** Computes open-interval `(0, 1)` parameter extrema of a 1D cubic Bézier curve. */
export function ComputeCubicExtrema1D(p0: number, c1: number, c2: number, p3: number): number[] {
    const a = -p0 + 3 * c1 - 3 * c2 + p3;
    const b = 2 * p0 - 4 * c1 + 2 * c2;
    const c = c1 - p0;
    const roots: number[] = [];
    if (Math.abs(a) < 1e-9) {
        if (Math.abs(b) > 1e-9) {
            const t = -c / b;
            if (t > 0 && t < 1) roots.push(t);
        }
        return roots;
    }
    const disc = b * b - 4 * a * c;
    if (disc < 0) return roots;
    const s = Math.sqrt(disc);
    for (const t of [(-b - s) / (2 * a), (-b + s) / (2 * a)]) {
        if (t > 0 && t < 1) roots.push(t);
    }
    return roots;
}

function quadraticExtrema1D(p0: number, c: number, p1: number): number[] {
    const denom = p0 - 2 * c + p1;
    if (Math.abs(denom) <= 1e-9) return [];
    const t = (p0 - c) / denom;
    return t > 0 && t < 1 ? [t] : [];
}

function quadraticCrossings1D(p0: number, c: number, p1: number, target: number): number[] {
    const a = p0 - 2 * c + p1;
    const b = 2 * (c - p0);
    const cc = p0 - target;
    if (Math.abs(a) < 1e-9) {
        if (Math.abs(b) <= 1e-9) return [];
        const t = -cc / b;
        return t > 0 && t < 1 ? [t] : [];
    }
    const disc = b * b - 4 * a * cc;
    if (disc < 0) return [];
    const s = Math.sqrt(disc);
    const roots: number[] = [];
    for (const t of [(-b - s) / (2 * a), (-b + s) / (2 * a)]) {
        if (t > 0 && t < 1) roots.push(t);
    }
    return roots;
}

function bisectCubicCrossing(evalCoord: (t: number) => number, target: number, tLo: number, tHi: number): number {
    let lo = tLo;
    let hi = tHi;
    const fLo = evalCoord(lo) - target;
    for (let i = 0; i < CURVE_CROSSING_BISECT_STEPS; i++) {
        const mid = (lo + hi) / 2;
        if ((evalCoord(mid) - target) * fLo <= 0) hi = mid;
        else lo = mid;
    }
    return (lo + hi) / 2;
}

function sampleQuadraticSegment(
    seg: Extract<EdgePathSegment, { Kind: 'Q' }>,
    clipRect?: DiagramRect,
): DiagramPoint[] {
    const ts: number[] = [];
    for (let i = 0; i <= QUAD_CURVE_SAMPLES; i++) ts.push(i / QUAD_CURVE_SAMPLES);
    ts.push(...quadraticExtrema1D(seg.P0.X, seg.C.X, seg.P1.X), ...quadraticExtrema1D(seg.P0.Y, seg.C.Y, seg.P1.Y));
    if (clipRect) {
        ts.push(
            ...quadraticCrossings1D(seg.P0.X, seg.C.X, seg.P1.X, clipRect.X),
            ...quadraticCrossings1D(seg.P0.X, seg.C.X, seg.P1.X, clipRect.X + clipRect.Width),
            ...quadraticCrossings1D(seg.P0.Y, seg.C.Y, seg.P1.Y, clipRect.Y),
            ...quadraticCrossings1D(seg.P0.Y, seg.C.Y, seg.P1.Y, clipRect.Y + clipRect.Height),
        );
    }
    ts.sort((a, b) => a - b);
    const pts: DiagramPoint[] = [];
    for (const t of ts) {
        const raw = evalEdgeSegment(seg, t);
        const pt = { X: r2(raw.X), Y: r2(raw.Y) };
        const prev = pts[pts.length - 1];
        if (!prev || prev.X !== pt.X || prev.Y !== pt.Y) pts.push(pt);
    }
    return pts;
}

function sampleCubicSegment(
    seg: Extract<EdgePathSegment, { Kind: 'C' }>,
    clipRect?: DiagramRect,
): DiagramPoint[] {
    const { P0: p0, C1: c1, C2: c2, P1: p3 } = seg;
    const evalX = (t: number): number => {
        const mt = 1 - t;
        return mt ** 3 * p0.X + 3 * mt ** 2 * t * c1.X + 3 * mt * t ** 2 * c2.X + t ** 3 * p3.X;
    };
    const evalY = (t: number): number => {
        const mt = 1 - t;
        return mt ** 3 * p0.Y + 3 * mt ** 2 * t * c1.Y + 3 * mt * t ** 2 * c2.Y + t ** 3 * p3.Y;
    };
    const baseTs: number[] = [];
    for (let i = 0; i <= CURVE_CLIP_SAMPLES; i++) baseTs.push(i / CURVE_CLIP_SAMPLES);
    baseTs.push(...ComputeCubicExtrema1D(p0.X, c1.X, c2.X, p3.X), ...ComputeCubicExtrema1D(p0.Y, c1.Y, c2.Y, p3.Y));
    baseTs.sort((a, b) => a - b);
    const allTs = [...baseTs];
    if (clipRect) {
        const boundaries: ReadonlyArray<readonly [(t: number) => number, number]> = [
            [evalX, clipRect.X], [evalX, clipRect.X + clipRect.Width],
            [evalY, clipRect.Y], [evalY, clipRect.Y + clipRect.Height],
        ];
        for (let i = 0; i < baseTs.length - 1; i++) {
            const t0 = baseTs[i]!, t1 = baseTs[i + 1]!;
            if (t1 - t0 < 1e-7) continue;
            for (const [fn, target] of boundaries) {
                const d0 = fn(t0) - target, d1 = fn(t1) - target;
                if ((d0 < 0 && d1 > 0) || (d0 > 0 && d1 < 0)) {
                    allTs.push(bisectCubicCrossing(fn, target, t0, t1));
                }
            }
        }
    }
    allTs.sort((a, b) => a - b);
    const pts: DiagramPoint[] = [];
    for (const t of allTs) {
        const pt = { X: r2(evalX(t)), Y: r2(evalY(t)) };
        const prev = pts[pts.length - 1];
        if (!prev || prev.X !== pt.X || prev.Y !== pt.Y) pts.push(pt);
    }
    return pts;
}

function sampleEdgeSegments(segs: readonly EdgePathSegment[], clipRect?: DiagramRect): DiagramPoint[] {
    if (segs.length === 0) return [];
    const pts: DiagramPoint[] = [];
    const pushPt = (raw: DiagramPoint): void => {
        const pt = { X: r2(raw.X), Y: r2(raw.Y) };
        const prev = pts[pts.length - 1];
        if (!prev || prev.X !== pt.X || prev.Y !== pt.Y) pts.push(pt);
    };
    for (const seg of segs) {
        if (seg.Kind === 'L') {
            pushPt(seg.P0);
            pushPt(seg.P1);
        } else if (seg.Kind === 'Q') {
            for (const pt of sampleQuadraticSegment(seg, clipRect)) pushPt(pt);
        } else {
            for (const pt of sampleCubicSegment(seg, clipRect)) pushPt(pt);
        }
    }
    return pts;
}

/** Samples any world-space `M/L/Q/C` edge path into a polyline whose vertices lie directly on the emitted curve. */
export function SampleEdgePathPoints(pathD: string, clipRect?: DiagramRect): DiagramPoint[] {
    return sampleEdgeSegments(parseEdgePathSegments(pathD), clipRect);
}

function formatEdgeSegmentsPathD(segs: readonly EdgePathSegment[]): string {
    if (segs.length === 0) return '';
    const first = segs[0]!;
    const cmds: string[] = [`M ${r2(first.P0.X)} ${r2(first.P0.Y)}`];
    for (const seg of segs) {
        const ex = r2(seg.P1.X);
        const ey = r2(seg.P1.Y);
        if (seg.Kind === 'L') {
            cmds.push(`L ${ex} ${ey}`);
        } else if (seg.Kind === 'Q') {
            cmds.push(`Q ${r2(seg.C.X)} ${r2(seg.C.Y)} ${ex} ${ey}`);
        } else {
            cmds.push(`C ${r2(seg.C1.X)} ${r2(seg.C1.Y)}, ${r2(seg.C2.X)} ${r2(seg.C2.Y)}, ${ex} ${ey}`);
        }
    }
    return cmds.join(' ');
}

/**
 * Trims world-space `M/L/Q/C` edge stroke geometry at start and/or end by arc length
 * so thick lines meet filled and hollow marker bases cleanly without blunting tips.
 * Always derives `Points` from the emitted `PathD` (sampling `Q` and `C` curves) regardless of trim.
 */
export function TrimDiagramEdgePath(
    pathD: string,
    fallbackPoints: readonly DiagramPoint[],
    trimStart: number,
    trimEnd: number,
): { PathD: string; Points: DiagramPoint[] } {
    let segs = parseEdgePathSegments(pathD);
    if (segs.length === 0) {
        return trimStart <= 0 && trimEnd <= 0
            ? { PathD: pathD, Points: fallbackPoints.map((p) => ({ X: p.X, Y: p.Y })) }
            : { PathD: '', Points: [] };
    }
    if (trimStart <= 0 && trimEnd <= 0) {
        return { PathD: pathD, Points: sampleEdgeSegments(segs) };
    }
    if (trimStart > 0) segs = trimEdgeSegmentsStart(segs, trimStart);
    if (trimEnd > 0 && segs.length > 0) segs = reverseEdgeSegments(trimEdgeSegmentsStart(reverseEdgeSegments(segs), trimEnd));
    const formattedPathD = formatEdgeSegmentsPathD(segs);
    return { PathD: formattedPathD, Points: SampleEdgePathPoints(formattedPathD) };
}

/** Returns the intersection of `rect` with `clip`, or `null` when disjoint. */
export function ClipRectToBounds(rect: DiagramRect, clip: DiagramRect): DiagramRect | null {
    const x1 = Math.max(rect.X, clip.X);
    const y1 = Math.max(rect.Y, clip.Y);
    const x2 = Math.min(rect.X + rect.Width, clip.X + clip.Width);
    const y2 = Math.min(rect.Y + rect.Height, clip.Y + clip.Height);
    return x2 > x1 && y2 > y1 ? { X: r2(x1), Y: r2(y1), Width: r2(x2 - x1), Height: r2(y2 - y1) } : null;
}

/** Returns `true` when `rect` lies completely inside `clip`. */
export function IsRectInsideBounds(rect: DiagramRect, clip: DiagramRect): boolean {
    return (
        rect.X >= clip.X &&
        rect.Y >= clip.Y &&
        rect.X + rect.Width <= clip.X + clip.Width &&
        rect.Y + rect.Height <= clip.Y + clip.Height
    );
}

function clipLineSegment(
    a: DiagramPoint,
    b: DiagramPoint,
    xMin: number,
    yMin: number,
    xMax: number,
    yMax: number,
): [DiagramPoint, DiagramPoint] | null {
    const dx = b.X - a.X;
    const dy = b.Y - a.Y;
    let t0 = 0;
    let t1 = 1;
    const checks: ReadonlyArray<readonly [number, number]> = [
        [-dx, a.X - xMin], [dx, xMax - a.X], [-dy, a.Y - yMin], [dy, yMax - a.Y],
    ];
    for (const [pVal, qVal] of checks) {
        if (Math.abs(pVal) < 1e-9) {
            if (qVal < 0) return null;
        } else {
            const t = qVal / pVal;
            if (pVal < 0) {
                if (t > t1) return null;
                if (t > t0) t0 = t;
            } else {
                if (t < t0) return null;
                if (t < t1) t1 = t;
            }
        }
    }
    return [{ X: r2(a.X + t0 * dx), Y: r2(a.Y + t0 * dy) }, { X: r2(a.X + t1 * dx), Y: r2(a.Y + t1 * dy) }];
}

/** Clips a polyline against `clip` using Liang-Barsky segment clipping. */
export function ClipPolylineToRect(points: readonly DiagramPoint[], clip: DiagramRect): DiagramPoint[][] {
    const out: DiagramPoint[][] = [];
    const xMin = clip.X, yMin = clip.Y, xMax = clip.X + clip.Width, yMax = clip.Y + clip.Height;
    let cur: DiagramPoint[] = [];
    for (let i = 0; i < points.length - 1; i++) {
        const clipped = clipLineSegment(points[i]!, points[i + 1]!, xMin, yMin, xMax, yMax);
        if (!clipped) {
            if (cur.length >= 2) out.push(cur);
            cur = [];
            continue;
        }
        const [p0, p1] = clipped;
        const last = cur[cur.length - 1];
        if (!last || Math.hypot(last.X - p0.X, last.Y - p0.Y) > MIN_TANGENT_DISTANCE_PX) {
            if (cur.length >= 2) out.push(cur);
            cur = [p0, p1];
        } else {
            cur.push(p1);
        }
    }
    if (cur.length >= 2) out.push(cur);
    return out;
}
