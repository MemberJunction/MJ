/**
 * Pure L1 Browser Canvas 2D PNG exporter consuming `DiagramScene` (§3.3).
 *
 * Lives strictly under `@memberjunction/diagram-core/dom`. There is NO Node rasterizer;
 * invoking PNG export outside a browser canvas environment fails closed with
 * `DiagramPngBrowserOnlyError` (`PNG_BROWSER_ONLY`).
 */
import {
    BuildDiagramScene,
    type DiagramScene,
    type DiagramSceneAnnotation,
    type DiagramSceneBadge,
    type DiagramSceneCardSlot,
    type DiagramSceneEdge,
    type DiagramSceneGroup,
    type DiagramSceneNode,
} from '../scene.js';
import { BuildRoundedRectPath, type DiagramScenePath, type DiagramSceneTextRun } from '../scene-geometry.js';
import {
    AssertConcreteCssColor,
    ResolveDiagramExportTheme,
    ValidateDiagramFontStack,
    ValidateResolvedDiagramTheme,
    type DiagramResolvedTheme,
} from '../theme.js';
import type { DiagramDocument, DiagramEdgeLineStyle, DiagramThemeTokens } from '../types.js';

/** Default Retina 2x backing scale for crisp PNG output (§3.3). */
export const DEFAULT_PNG_EXPORT_SCALE = 2; // 2x CSS pixel ratio matching @2x browser evidence.
/** Maximum RGBA pixel budget per browser page (32 megapixels ≈ 128 MB RGBA, §3.1). */
export const MAX_PNG_EXPORT_PIXELS = 32_000_000; // Caps RGBA canvas allocation at ~128 MB per page.
/** Maximum allowed PNG scale factor guarding against runaway canvas allocations. */
const MAX_PNG_SCALE_FACTOR = 8; // Upper safety bound on scale before pixel-budget verification.

/** Minimal 2D drawing context subset required to replay a `DiagramScene`. */
export interface DiagramCanvas2DContextLike {
    save(): void;
    restore(): void;
    scale(x: number, y: number): void;
    translate(x: number, y: number): void;
    beginPath(): void;
    closePath(): void;
    moveTo(x: number, y: number): void;
    lineTo(x: number, y: number): void;
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
    rect(x: number, y: number, w: number, h: number): void;
    clip(): void;
    fill(): void;
    stroke(): void;
    fillRect(x: number, y: number, w: number, h: number): void;
    fillText(text: string, x: number, y: number): void;
    setLineDash(segments: number[]): void;
    fillStyle: string | CanvasGradient | CanvasPattern;
    strokeStyle: string | CanvasGradient | CanvasPattern;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    globalAlpha: number;
    font: string;
    textAlign: CanvasTextAlign;
    textBaseline: CanvasTextBaseline;
}

/** Minimal canvas surface contract supporting HTMLCanvasElement, OffscreenCanvas, and test doubles. */
export interface DiagramCanvasLike {
    width: number;
    height: number;
    getContext(contextId: '2d'): DiagramCanvas2DContextLike | null;
    toBlob?(callback: (blob: Blob | null) => void, type?: string): void;
    convertToBlob?(options?: { type?: string }): Promise<Blob>;
}

/** Typed error raised when PNG rasterization is invoked without a browser Canvas 2D surface. */
export class DiagramPngBrowserOnlyError extends Error {
    public readonly Code = 'PNG_BROWSER_ONLY';
    public constructor(message = 'PNG export is browser-only and requires a Canvas 2D surface in Studio.') {
        super(message);
        this.name = 'DiagramPngBrowserOnlyError';
    }
}

/** Options for browser `ExportDiagramPng`. */
export interface DiagramPngExportOptions {
    /** Backing pixel scale factor (default `2` for Retina output). */
    Scale?: number;
    /** Omit the opaque page background fill for transparent PNG output (default `false`). */
    TransparentBackground?: boolean;
    /** Optional explicit background fill override when exporting a `DiagramDocument`. */
    BackgroundColor?: string;
    /** Optional target page ID when exporting a `DiagramDocument` directly. */
    PageID?: string;
    /** Optional theme override when exporting a `DiagramDocument` directly. */
    Theme?: DiagramResolvedTheme | Partial<DiagramThemeTokens>;
    /** When true (default for document exports), masks live data cards as "Restricted card". */
    MaskLiveCards?: boolean;
    /** Optional lower pixel cap (cannot exceed `MAX_PNG_EXPORT_PIXELS`). */
    MaxPixels?: number;
    /** Optional injectable canvas factory (defaults to `document.createElement('canvas')`). */
    CreateCanvas?: (width: number, height: number) => DiagramCanvasLike;
    /** Optional font readiness hook (defaults to `document.fonts?.ready`). */
    FontsReady?: () => Promise<unknown>;
}

/** Result returned by `ExportDiagramPng`. */
export interface DiagramPngExportResult {
    Blob: Blob;
    Bytes: Uint8Array;
    Width: number;
    Height: number;
    WidthPx: number;
    HeightPx: number;
    Scale: number;
    MimeType: 'image/png';
}

function replayPath2D(ctx: DiagramCanvas2DContextLike, pathD: string): void {
    const tokens = pathD.match(/[MLCQZmlcqz]|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/g);
    ctx.beginPath();
    if (!tokens) return;
    let i = 0;
    let curX = 0;
    let curY = 0;
    let startX = 0;
    let startY = 0;
    let cmd = '';

    const nextNum = (): number => {
        const val = Number(tokens[i++]);
        if (!Number.isFinite(val)) throw new Error(`Invalid coordinate in PNG scene path "${pathD}"`);
        return val;
    };

    while (i < tokens.length) {
        const tok = tokens[i]!;
        if (/^[MLCQZmlcqz]$/.test(tok)) {
            cmd = tok;
            i++;
            if (cmd === 'Z' || cmd === 'z') {
                ctx.closePath();
                curX = startX;
                curY = startY;
                continue;
            }
        }
        if (cmd === 'M' || cmd === 'm') {
            const x = nextNum() + (cmd === 'm' ? curX : 0);
            const y = nextNum() + (cmd === 'm' ? curY : 0);
            ctx.moveTo(x, y);
            curX = x;
            curY = y;
            startX = x;
            startY = y;
            cmd = cmd === 'm' ? 'l' : 'L';
        } else if (cmd === 'L' || cmd === 'l') {
            const x = nextNum() + (cmd === 'l' ? curX : 0);
            const y = nextNum() + (cmd === 'l' ? curY : 0);
            ctx.lineTo(x, y);
            curX = x;
            curY = y;
        } else if (cmd === 'C' || cmd === 'c') {
            const rel = cmd === 'c';
            const x1 = nextNum() + (rel ? curX : 0);
            const y1 = nextNum() + (rel ? curY : 0);
            const x2 = nextNum() + (rel ? curX : 0);
            const y2 = nextNum() + (rel ? curY : 0);
            const x = nextNum() + (rel ? curX : 0);
            const y = nextNum() + (rel ? curY : 0);
            ctx.bezierCurveTo(x1, y1, x2, y2, x, y);
            curX = x;
            curY = y;
        } else if (cmd === 'Q' || cmd === 'q') {
            const rel = cmd === 'q';
            const cx = nextNum() + (rel ? curX : 0);
            const cy = nextNum() + (rel ? curY : 0);
            const x = nextNum() + (rel ? curX : 0);
            const y = nextNum() + (rel ? curY : 0);
            ctx.quadraticCurveTo(cx, cy, x, y);
            curX = x;
            curY = y;
        } else {
            throw new Error(`Unsupported path command "${cmd}" in PNG scene path`);
        }
    }
}

function drawScenePath(ctx: DiagramCanvas2DContextLike, path: DiagramScenePath, diagPath: string): void {
    const hasFill = path.Fill !== 'none';
    const hasStroke = path.Stroke !== 'none' && path.StrokeWidth > 0;
    if (!hasFill && !hasStroke) return;

    ctx.save();
    replayPath2D(ctx, path.PathD);
    if (hasFill) {
        const concreteFill = AssertConcreteCssColor(path.Fill, `${diagPath}.Fill`);
        ctx.save();
        if (path.FillOpacity !== undefined && path.FillOpacity < 1) {
            ctx.globalAlpha = Math.max(0, Math.min(1, path.FillOpacity));
        }
        ctx.fillStyle = concreteFill;
        ctx.fill();
        ctx.restore();
    }
    if (hasStroke) {
        const concreteStroke = AssertConcreteCssColor(path.Stroke, `${diagPath}.Stroke`);
        ctx.strokeStyle = concreteStroke;
        ctx.lineWidth = path.StrokeWidth;
        if (path.StrokeLinecap) ctx.lineCap = path.StrokeLinecap;
        if (path.StrokeLinejoin) ctx.lineJoin = path.StrokeLinejoin;
        if (path.StrokeDasharray) {
            const dash = path.StrokeDasharray.trim().split(/[\s,]+/).map(Number).filter(Number.isFinite);
            ctx.setLineDash(dash);
        } else {
            ctx.setLineDash([]);
        }
        ctx.stroke();
    }
    ctx.restore();
}

function drawSceneTextRun(ctx: DiagramCanvas2DContextLike, run: DiagramSceneTextRun, diagPath: string): void {
    if (!run.Text) return;
    const concreteColor = AssertConcreteCssColor(run.Color, `${diagPath}.Color`);
    const resolvedFont = ValidateDiagramFontStack(run.FontFamily, {}, `${diagPath}.FontFamily`);
    ctx.save();
    ctx.fillStyle = concreteColor;
    ctx.font = `${run.FontWeight} ${run.FontSize}px ${resolvedFont.Stack}`;
    ctx.textAlign = run.Align;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(run.Text, run.X, run.Y);
    ctx.restore();
}

function drawCardSlot(ctx: DiagramCanvas2DContextLike, slot: DiagramSceneCardSlot): void {
    const { X, Y, Width, Height } = slot.Bounds;
    drawScenePath(
        ctx,
        {
            PathD: BuildRoundedRectPath(X, Y, Width, Height, slot.BorderRadius),
            Fill: slot.Fill,
            Stroke: slot.Border,
            StrokeWidth: 1,
        },
        `CardSlot.${slot.OwnerID}`,
    );
    slot.PlaceholderRuns.forEach((run, i) => drawSceneTextRun(ctx, run, `CardSlot.${slot.OwnerID}.Text[${i}]`));
}

function drawBadge(ctx: DiagramCanvas2DContextLike, badge: DiagramSceneBadge, ownerID: string, index: number): void {
    const { X, Y, Width, Height } = badge.Bounds;
    drawScenePath(
        ctx,
        {
            PathD: BuildRoundedRectPath(X, Y, Width, Height, badge.BorderRadius),
            Fill: badge.Fill,
            Stroke: badge.Border,
            StrokeWidth: 1,
        },
        `Node.${ownerID}.Badge[${index}]`,
    );
    drawSceneTextRun(ctx, badge.TextRun, `Node.${ownerID}.Badge[${index}].Text`);
}

function drawGroup(ctx: DiagramCanvas2DContextLike, group: DiagramSceneGroup): void {
    group.Paths.forEach((p, i) => drawScenePath(ctx, p, `Group.${group.ID}.Path[${i}]`));
    group.TextRuns.forEach((t, i) => drawSceneTextRun(ctx, t, `Group.${group.ID}.Text[${i}]`));
}

function resolveDash(style: DiagramEdgeLineStyle): string | undefined {
    if (style === 'dashed') return '7 4';
    if (style === 'dotted') return '2.5 3.5';
    return undefined;
}

function drawEdge(ctx: DiagramCanvas2DContextLike, edge: DiagramSceneEdge): void {
    drawScenePath(
        ctx,
        {
            PathD: edge.LinePathD || edge.PathD,
            Fill: 'none',
            Stroke: edge.Color,
            StrokeWidth: edge.StrokeWidth,
            StrokeDasharray: resolveDash(edge.LineStyle),
            StrokeLinecap: 'round',
            StrokeLinejoin: 'round',
        },
        `Edge.${edge.ID}.Stroke`,
    );
    edge.StartMarker?.Paths.forEach((p, i) => drawScenePath(ctx, p, `Edge.${edge.ID}.StartMarker[${i}]`));
    edge.EndMarker?.Paths.forEach((p, i) => drawScenePath(ctx, p, `Edge.${edge.ID}.EndMarker[${i}]`));
    if (edge.LabelBounds && edge.LabelRuns.length > 0) {
        const lb = edge.LabelBounds;
        drawScenePath(
            ctx,
            {
                PathD: BuildRoundedRectPath(lb.X, lb.Y, lb.Width, lb.Height, Math.min(14, lb.Height / 2)),
                Fill: edge.LabelFill ?? '#ffffff',
                Stroke: edge.LabelBorder ?? edge.Color,
                StrokeWidth: 1.2,
            },
            `Edge.${edge.ID}.LabelBox`,
        );
        edge.LabelRuns.forEach((r, i) => drawSceneTextRun(ctx, r, `Edge.${edge.ID}.Label[${i}]`));
    }
}

function drawNode(ctx: DiagramCanvas2DContextLike, node: DiagramSceneNode): void {
    node.Paths.forEach((p, i) => drawScenePath(ctx, p, `Node.${node.ID}.Path[${i}]`));
    node.TextRuns.forEach((t, i) => drawSceneTextRun(ctx, t, `Node.${node.ID}.Text[${i}]`));
    node.SubtitleRuns.forEach((t, i) => drawSceneTextRun(ctx, t, `Node.${node.ID}.Subtitle[${i}]`));
    node.Badges.forEach((b, i) => drawBadge(ctx, b, node.ID, i));
    if (node.CardSlot) drawCardSlot(ctx, node.CardSlot);
}

function drawAnnotation(ctx: DiagramCanvas2DContextLike, ann: DiagramSceneAnnotation): void {
    ann.Paths.forEach((p, i) => drawScenePath(ctx, p, `Annotation.${ann.ID}.Path[${i}]`));
    ann.TextRuns.forEach((t, i) => drawSceneTextRun(ctx, t, `Annotation.${ann.ID}.Text[${i}]`));
    if (ann.CardSlot) drawCardSlot(ctx, ann.CardSlot);
}

async function exportCanvasToPngBlob(canvas: DiagramCanvasLike): Promise<Blob> {
    if (typeof canvas.convertToBlob === 'function') {
        return canvas.convertToBlob({ type: 'image/png' });
    }
    if (typeof canvas.toBlob === 'function') {
        return new Promise<Blob>((resolve, reject) => {
            canvas.toBlob!((blob) => {
                if (blob) resolve(blob);
                else reject(new Error('Browser canvas failed to encode PNG blob.'));
            }, 'image/png');
        });
    }
    throw new DiagramPngBrowserOnlyError('Canvas surface does not implement toBlob or convertToBlob.');
}

async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
    if (typeof blob.arrayBuffer === 'function') {
        return new Uint8Array(await blob.arrayBuffer());
    }
    if (typeof FileReader !== 'undefined') {
        return new Promise<Uint8Array>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                if (reader.result instanceof ArrayBuffer) {
                    resolve(new Uint8Array(reader.result));
                } else {
                    reject(new Error('FileReader did not produce an ArrayBuffer for PNG blob.'));
                }
            };
            reader.onerror = () => reject(reader.error ?? new Error('Failed to read PNG blob bytes.'));
            reader.readAsArrayBuffer(blob);
        });
    }
    return new Uint8Array(await new Response(blob).arrayBuffer());
}

function isDiagramSceneInput(input: DiagramScene | DiagramDocument): input is DiagramScene {
    return 'PaintOrder' in input && 'ViewBox' in input && 'Theme' in input && Boolean(input.Theme && 'CssTokens' in input.Theme);
}

/**
 * Renders an immutable `DiagramScene` (or a `DiagramDocument` projected through `BuildDiagramScene`)
 * into a browser Canvas 2D PNG Blob and byte buffer. Awaits fonts, enforces the 32 MP pixel ceiling
 * before allocating, replays exact scene geometry and text runs at 2× scale by default, and releases
 * backing buffers on exit.
 */
export async function ExportDiagramPng(
    sceneOrDoc: DiagramScene | DiagramDocument,
    options?: DiagramPngExportOptions,
): Promise<DiagramPngExportResult> {
    const scene: DiagramScene = isDiagramSceneInput(sceneOrDoc)
        ? sceneOrDoc
        : (() => {
              const rawTheme = options?.Theme;
              const resolvedTheme =
                  rawTheme && 'CssTokens' in rawTheme
                      ? rawTheme
                      : ResolveDiagramExportTheme({
                            ThemeBinding: sceneOrDoc.Theme,
                            TokenOverrides: rawTheme as Partial<DiagramThemeTokens> | undefined,
                        });
              return BuildDiagramScene(sceneOrDoc, options?.PageID, resolvedTheme, {
                  MaskLiveCards: options?.MaskLiveCards ?? true,
              });
          })();
    ValidateResolvedDiagramTheme(scene.Theme);
    const background = AssertConcreteCssColor(options?.BackgroundColor ?? scene.Background, 'Scene.Background');

    const scale = options?.Scale ?? DEFAULT_PNG_EXPORT_SCALE;
    if (!Number.isFinite(scale) || scale <= 0 || scale > MAX_PNG_SCALE_FACTOR) {
        throw new Error(`Invalid PNG export scale (${String(scale)}). Must be in (0, ${MAX_PNG_SCALE_FACTOR}].`);
    }
    const maxPixels = Math.min(MAX_PNG_EXPORT_PIXELS, options?.MaxPixels ?? MAX_PNG_EXPORT_PIXELS);
    if (!Number.isFinite(maxPixels) || maxPixels <= 0) {
        throw new Error('MaxPixels must be a positive finite number.');
    }

    const vb = scene.ViewBox;
    const width = Math.max(1, Math.ceil(vb.Width * scale));
    const height = Math.max(1, Math.ceil(vb.Height * scale));
    if (width * height > maxPixels) {
        throw new Error(
            `PNG export dimensions ${width}x${height} (${width * height} px) exceed the ${maxPixels}-pixel rendering limit.`,
        );
    }

    if (!options?.CreateCanvas && typeof document === 'undefined') {
        throw new DiagramPngBrowserOnlyError();
    }

    if (options?.FontsReady) {
        await options.FontsReady();
    } else if (typeof document !== 'undefined' && 'fonts' in document && document.fonts?.ready) {
        await document.fonts.ready;
    }

    const canvas: DiagramCanvasLike = options?.CreateCanvas
        ? options.CreateCanvas(width, height)
        : (() => {
              const el = document.createElement('canvas');
              el.width = width;
              el.height = height;
              return el;
          })();

    try {
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            throw new DiagramPngBrowserOnlyError('Unable to acquire a browser 2D rendering context.');
        }

        ctx.save();
        ctx.scale(scale, scale);
        ctx.translate(-vb.X, -vb.Y);

        if (!options?.TransparentBackground) {
            ctx.fillStyle = background;
            ctx.fillRect(vb.X, vb.Y, vb.Width, vb.Height);
        }

        if (scene.ClipToPage) {
            const cr = scene.ClipRect;
            ctx.beginPath();
            ctx.rect(cr.X, cr.Y, cr.Width, cr.Height);
            ctx.clip();
        }

        for (const item of scene.PaintOrder) {
            if (item.Kind === 'group') {
                const g = scene.Groups[item.Index];
                if (g) drawGroup(ctx, g);
            } else if (item.Kind === 'edge') {
                const e = scene.Edges[item.Index];
                if (e) drawEdge(ctx, e);
            } else if (item.Kind === 'node') {
                const n = scene.Nodes[item.Index];
                if (n) drawNode(ctx, n);
            } else if (item.Kind === 'annotation') {
                const a = scene.Annotations[item.Index];
                if (a) drawAnnotation(ctx, a);
            }
        }
        ctx.restore();

        const blob = await exportCanvasToPngBlob(canvas);
        const bytes = await blobToUint8Array(blob);
        return {
            Blob: blob,
            Bytes: bytes,
            Width: width,
            Height: height,
            WidthPx: width,
            HeightPx: height,
            Scale: scale,
            MimeType: 'image/png',
        };
    } finally {
        // Release backing GPU/RGBA memory immediately after serialization (§3.3).
        canvas.width = 0;
        canvas.height = 0;
    }
}
