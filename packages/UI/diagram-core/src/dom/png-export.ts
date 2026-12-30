/**
 * L1 browser-only `@2x` PNG export for `@memberjunction/diagram-core/dom`.
 *
 * Enforces the 32-megapixel allocation ceiling before allocating canvas buffers,
 * awaits font readiness, renders a detached safe SVG scene (live cards masked as
 * `"Restricted card"`), scales by 2x, and releases canvas buffers immediately.
 */
import { ExportDiagramToSvg, type DiagramSvgExportOptions } from '../export.js';
import type { DiagramDocument } from '../types.js';

/** Maximum RGBA pixel count permitted for a single exported PNG page (~128 MB cap). */
export const MAX_PNG_EXPORT_PIXELS = 32_000_000; // caps RGBA backing store at ~128 MB to prevent OOM
/** Default HiDPI pixel ratio for browser PNG exports. */
export const DEFAULT_PNG_EXPORT_SCALE = 2; // crisp @2x retina output matching MJExplorer captures

/** Options for browser-only `ExportDiagramPng`. */
export interface DiagramPngExportOptions extends Omit<DiagramSvgExportOptions, 'UseSemanticTokens'> {
    Scale?: number;
    BackgroundColor?: string;
}

/** Result returned by `ExportDiagramPng`. */
export interface DiagramPngExportResult {
    Blob: Blob;
    WidthPx: number;
    HeightPx: number;
    Scale: number;
}

/**
 * Exports a `DiagramDocument` to a `@2x` PNG Blob using browser Canvas 2D.
 * Throws a descriptive `PNG_BROWSER_ONLY` error when called outside a browser DOM.
 */
export async function ExportDiagramDocumentPng(
    doc: DiagramDocument,
    options: DiagramPngExportOptions = {},
): Promise<DiagramPngExportResult> {
    if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL === 'undefined') {
        throw new Error('PNG_BROWSER_ONLY: Diagram PNG export requires a browser Canvas 2D context.');
    }

    const scale = options.Scale && options.Scale > 0 && Number.isFinite(options.Scale)
        ? Math.min(4, options.Scale)
        : DEFAULT_PNG_EXPORT_SCALE;

    if (document.fonts && typeof document.fonts.ready?.then === 'function') {
        try {
            await document.fonts.ready;
        } catch {
            // Proceed even if a custom webfont fails to settle
        }
    }

    const svgText = ExportDiagramToSvg(doc, {
        ...options,
        UseSemanticTokens: false,
        MaskLiveCards: options.MaskLiveCards ?? true,
    });

    const widthMatch = /\bwidth="(\d+(?:\.\d+)?)"/.exec(svgText);
    const heightMatch = /\bheight="(\d+(?:\.\d+)?)"/.exec(svgText);
    const cssWidth = Math.max(1, Math.ceil(Number(widthMatch?.[1] ?? 800)));
    const cssHeight = Math.max(1, Math.ceil(Number(heightMatch?.[1] ?? 500)));
    const backingWidth = Math.ceil(cssWidth * scale);
    const backingHeight = Math.ceil(cssHeight * scale);

    if (backingWidth * backingHeight > MAX_PNG_EXPORT_PIXELS) {
        throw new Error(
            `PNG export dimensions ${backingWidth}x${backingHeight} exceed maximum ${MAX_PNG_EXPORT_PIXELS.toLocaleString()} pixel ceiling.`,
        );
    }

    const svgBlob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const objectUrl = URL.createObjectURL(svgBlob);
    const canvas = document.createElement('canvas');
    canvas.width = backingWidth;
    canvas.height = backingHeight;

    try {
        const img = await loadSvgImage(objectUrl);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            throw new Error('Unable to acquire 2D canvas context for diagram PNG export.');
        }
        if (options.BackgroundColor) {
            ctx.fillStyle = options.BackgroundColor;
            ctx.fillRect(0, 0, backingWidth, backingHeight);
        }
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0, cssWidth, cssHeight);

        const blob = await canvasToPngBlob(canvas);
        return { Blob: blob, WidthPx: backingWidth, HeightPx: backingHeight, Scale: scale };
    } finally {
        URL.revokeObjectURL(objectUrl);
        canvas.width = 0;
        canvas.height = 0;
    }
}

function loadSvgImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Failed to decode SVG image for diagram PNG export.'));
        img.src = src;
    });
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error('Canvas failed to encode PNG blob.'));
        }, 'image/png');
    });
}
