/**
 * @fileoverview Pure, MJ-free PDF page rasterizer and image page preparation helpers.
 *
 * Uses `pdfjs-dist` together with the optional peer `@napi-rs/canvas` so scanned PDFs can be
 * rendered to per-page PNG bytes in pure Node without a headless browser. When `@napi-rs/canvas`
 * is absent, fails cleanly with {@link PdfRasterizerUnavailableError}.
 *
 * @module @memberjunction/document-parsing
 */

/** Standard PDF user-space resolution per ISO 32000 (72 points per inch). */
export const PDF_POINTS_PER_INCH = 72;

/** Default rasterization DPI: sharp enough for small OCR body text without inflating image payloads. */
export const DEFAULT_RENDER_DPI = 150;

/** Minimum accepted DPI for PDF page rasterization so degenerate scales are rejected early. */
const MIN_RENDER_DPI = 36;

/** Maximum accepted DPI for PDF page rasterization to prevent accidental multi-gigapixel canvases. */
const MAX_RENDER_DPI = 600;

/** Minimal surface required from a Node Canvas instance (matches `@napi-rs/canvas`). */
export interface PdfCanvasLike {
    width: number;
    height: number;
    getContext(contextId: '2d'): unknown;
    toBuffer(mimeType: 'image/png'): Buffer | Uint8Array;
}

/** Minimal surface required from a Node Canvas module (matches `@napi-rs/canvas`). */
export interface PdfCanvasModule {
    createCanvas(width: number, height: number): PdfCanvasLike;
    loadImage?(source: Buffer | Uint8Array): Promise<{ width: number; height: number }>;
}

/** One rasterized PDF page. */
export interface RenderedPdfPage {
    /** 1-based page number within the source PDF. */
    PageNumber: number;
    /** Rendered PNG bytes. */
    Png: Uint8Array;
    /** Rendered width in pixels. */
    Width: number;
    /** Rendered height in pixels. */
    Height: number;
}

/** Options controlling {@link RenderPdfPages}. */
export interface RenderPdfPagesOptions {
    /** Target resolution in DPI (`36`..`600`). Defaults to {@link DEFAULT_RENDER_DPI} (`150`). */
    Dpi?: number;
    /**
     * Maximum number of pages permitted for this render call. If the selected page count exceeds
     * `MaxPages`, throws {@link PdfPageLimitExceededError} before rendering any page.
     */
    MaxPages?: number;
    /** Optional explicit 1-based page numbers to render. Defaults to all pages (`1..numPages`). */
    Pages?: readonly number[];
    /** Optional abort signal checked before loading and between each page. */
    Signal?: AbortSignal;
    /** Optional progress callback invoked after each page finishes rendering. */
    OnPageRendered?: (pageNumber: number, renderedIndex: number, totalSelected: number) => void;
    /** Optional Canvas module implementation; defaults to dynamically importing `@napi-rs/canvas`. */
    CanvasModule?: PdfCanvasModule;
}

/** One page image prepared for a `BaseDocumentParser`. */
export interface PreparedImagePage {
    /** 1-based page or frame number. */
    PageNumber: number;
    /** Image bytes (PNG or JPEG). */
    Image: Uint8Array;
    /** MIME type of {@link Image}. */
    MimeType: 'image/png' | 'image/jpeg';
}

/** Thrown when a PDF's selected page count exceeds the configured `MaxPages` limit. */
export class PdfPageLimitExceededError extends Error {
    public readonly PageCount: number;
    public readonly MaxPages: number;

    constructor(pageCount: number, maxPages: number) {
        super(`PDF has ${pageCount} selected page(s), exceeding the configured limit of ${maxPages}`);
        this.name = 'PdfPageLimitExceededError';
        this.PageCount = pageCount;
        this.MaxPages = maxPages;
    }
}

/** Thrown when `@napi-rs/canvas` is not installed and PDF page rasterization is requested. */
export class PdfRasterizerUnavailableError extends Error {
    constructor(reason?: string) {
        super(
            `PDF page rasterization requires the optional peer dependency '@napi-rs/canvas'. ` +
            `Install it (e.g. 'pnpm add @napi-rs/canvas') to rasterize scanned PDFs.` +
            (reason ? ` (${reason})` : ''),
        );
        this.name = 'PdfRasterizerUnavailableError';
    }
}

/**
 * Parses a page selection such as `"1-5"`, `"1, 3, 5-8"`, or `[1, 3, 5]` into a sorted,
 * deduplicated list of 1-based page numbers. When `totalPages` is supplied, clamps bounds.
 * When `maxCount` is supplied, throws {@link PdfPageLimitExceededError} immediately before
 * allocating unbounded ranges such as `"1-100000000"`.
 */
export function ParsePageRange(
    spec: string | readonly number[] | undefined | null,
    totalPages?: number,
    maxCount?: number,
): number[] {
    if (maxCount != null && (!Number.isInteger(maxCount) || maxCount < 1)) {
        throw new Error(`maxCount must be a positive integer; received ${String(maxCount)}`);
    }

    if (spec == null) {
        if (totalPages != null && totalPages > 0) {
            if (maxCount != null && totalPages > maxCount) {
                throw new PdfPageLimitExceededError(totalPages, maxCount);
            }
            return Array.from({ length: totalPages }, (_, i) => i + 1);
        }
        return [];
    }

    const pages = new Set<number>();

    if (Array.isArray(spec)) {
        for (const raw of spec) {
            const num = typeof raw === 'number' ? raw : Number(raw);
            if (!Number.isInteger(num) || num < 1) {
                throw new Error(`Invalid page number '${String(raw)}'; page numbers must be positive integers`);
            }
            if (totalPages != null && num > totalPages) {
                continue;
            }
            pages.add(num);
            if (maxCount != null && pages.size > maxCount) {
                throw new PdfPageLimitExceededError(pages.size, maxCount);
            }
        }
    } else if (typeof spec === 'string') {
        const trimmed = spec.trim();
        if (trimmed.length === 0) {
            if (totalPages != null && totalPages > 0) {
                if (maxCount != null && totalPages > maxCount) {
                    throw new PdfPageLimitExceededError(totalPages, maxCount);
                }
                return Array.from({ length: totalPages }, (_, i) => i + 1);
            }
            return [];
        }
        const parts = trimmed.split(',');
        for (const rawPart of parts) {
            const part = rawPart.trim();
            if (part.length === 0) {
                throw new Error(`Invalid empty segment in page range '${spec}'`);
            }
            const dashIndex = part.indexOf('-');
            if (dashIndex === -1) {
                const single = parsePositiveInt(part, spec);
                if (totalPages == null || single <= totalPages) {
                    pages.add(single);
                    if (maxCount != null && pages.size > maxCount) {
                        throw new PdfPageLimitExceededError(pages.size, maxCount);
                    }
                }
            } else {
                const startStr = part.slice(0, dashIndex).trim();
                const endStr = part.slice(dashIndex + 1).trim();
                if (endStr.includes('-')) {
                    throw new Error(`Invalid page range segment '${part}' in '${spec}'`);
                }
                const start = parsePositiveInt(startStr, spec);
                const end = parsePositiveInt(endStr, spec);
                if (end < start) {
                    throw new Error(`Invalid descending page range '${part}' in '${spec}'`);
                }
                const effectiveEnd = totalPages != null ? Math.min(end, totalPages) : end;
                if (effectiveEnd < start) {
                    continue;
                }
                const rangeLen = effectiveEnd - start + 1;
                if (maxCount != null && rangeLen > maxCount) {
                    throw new PdfPageLimitExceededError(rangeLen, maxCount);
                }
                for (let p = start; p <= effectiveEnd; p++) {
                    pages.add(p);
                    if (maxCount != null && pages.size > maxCount) {
                        throw new PdfPageLimitExceededError(pages.size, maxCount);
                    }
                }
            }
        }
    } else {
        throw new Error(`Unsupported page range value: ${String(spec)}`);
    }

    return [...pages].sort((a, b) => a - b);
}

/**
 * Renders selected pages of a PDF into PNG byte arrays using `pdfjs-dist` and `@napi-rs/canvas`.
 * Throws {@link PdfRasterizerUnavailableError} when `@napi-rs/canvas` is not installed, and
 * {@link PdfPageLimitExceededError} when the selected page count exceeds `options.MaxPages`.
 */
export async function RenderPdfPages(
    bytes: Uint8Array | Buffer,
    options?: RenderPdfPagesOptions,
): Promise<RenderedPdfPage[]> {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
        throw new Error('RenderPdfPages requires non-empty PDF bytes');
    }
    throwIfAborted(options?.Signal);

    const dpi = options?.Dpi ?? DEFAULT_RENDER_DPI;
    if (!Number.isFinite(dpi) || dpi < MIN_RENDER_DPI || dpi > MAX_RENDER_DPI) {
        throw new Error(`Dpi must be between ${MIN_RENDER_DPI} and ${MAX_RENDER_DPI}; received ${String(dpi)}`);
    }
    if (options?.MaxPages != null && (!Number.isInteger(options.MaxPages) || options.MaxPages < 1)) {
        throw new Error(`MaxPages must be a positive integer; received ${String(options.MaxPages)}`);
    }

    const canvasMod = options?.CanvasModule ?? (await loadCanvasModule());
    const pdfjsLib = await loadPdfJs();

    const ownedData = toOwnedUint8Array(bytes);
    const loadingTask = pdfjsLib.getDocument({
        data: ownedData,
        useSystemFonts: true,
        disableFontFace: true,
        isEvalSupported: false,
    });

    let pdfDoc: PdfJsRenderDocument;
    try {
        pdfDoc = await loadingTask.promise;
    } catch (error: unknown) {
        await loadingTask.destroy?.();
        throw error;
    }
    try {
        throwIfAborted(options?.Signal);

        const targetPages = resolveTargetPages(pdfDoc.numPages, options?.Pages);
        if (options?.MaxPages != null && targetPages.length > options.MaxPages) {
            throw new PdfPageLimitExceededError(targetPages.length, options.MaxPages);
        }

        const scale = dpi / PDF_POINTS_PER_INCH;
        const canvasFactory = createNodeCanvasFactory(canvasMod);
        const results: RenderedPdfPage[] = [];

        for (let i = 0; i < targetPages.length; i++) {
            throwIfAborted(options?.Signal);
            const pageNumber = targetPages[i];
            const page = await pdfDoc.getPage(pageNumber);
            try {
                const viewport = page.getViewport({ scale });
                const width = Math.max(1, Math.ceil(viewport.width));
                const height = Math.max(1, Math.ceil(viewport.height));
                const canvas = canvasMod.createCanvas(width, height);
                const context = canvas.getContext('2d');

                await page.render({
                    canvasContext: context,
                    viewport,
                    canvasFactory,
                }).promise;

                const pngBuf = canvas.toBuffer('image/png');
                results.push({
                    PageNumber: pageNumber,
                    Png: new Uint8Array(pngBuf.buffer, pngBuf.byteOffset, pngBuf.byteLength),
                    Width: width,
                    Height: height,
                });
                options?.OnPageRendered?.(pageNumber, i + 1, targetPages.length);
            } finally {
                page.cleanup?.();
            }
        }

        return results;
    } finally {
        await pdfDoc.destroy?.();
    }
}

/**
 * Normalizes a standalone image file (`png`, `jpg`, `jpeg`, `tiff`/`tif`) into one or more
 * {@link PreparedImagePage} entries ready for `BaseDocumentParser.ParsePage`.
 *
 * PNG and JPEG pass through with zero extra dependencies. TIFF requires `@napi-rs/canvas`
 * (or a caller-supplied `canvasModule`) to transcode to PNG.
 */
export async function PrepareImagePages(
    bytes: Uint8Array | Buffer,
    fileType: string,
    canvasModule?: PdfCanvasModule,
): Promise<PreparedImagePage[]> {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
        throw new Error('PrepareImagePages requires non-empty image bytes');
    }
    const normalized = fileType.trim().toLowerCase().replace(/^\./, '');
    const owned = toOwnedUint8Array(bytes);

    if (normalized === 'png' || normalized === 'image/png') {
        return [{ PageNumber: 1, Image: owned, MimeType: 'image/png' }];
    }
    if (normalized === 'jpg' || normalized === 'jpeg' || normalized === 'image/jpeg') {
        return [{ PageNumber: 1, Image: owned, MimeType: 'image/jpeg' }];
    }
    if (normalized === 'tiff' || normalized === 'tif' || normalized === 'image/tiff') {
        const canvasMod = canvasModule ?? (await loadCanvasModule());
        if (typeof canvasMod.loadImage !== 'function') {
            throw new PdfRasterizerUnavailableError('Canvas module does not support loadImage for TIFF conversion');
        }
        const img = await canvasMod.loadImage(Buffer.from(owned.buffer, owned.byteOffset, owned.byteLength));
        const canvas = canvasMod.createCanvas(Math.max(1, img.width), Math.max(1, img.height));
        const ctx = canvas.getContext('2d') as { drawImage?: (image: unknown, x: number, y: number) => void };
        if (typeof ctx.drawImage !== 'function') {
            throw new Error('Canvas 2D context does not support drawImage for TIFF conversion');
        }
        ctx.drawImage(img, 0, 0);
        const pngBuf = canvas.toBuffer('image/png');
        return [{
            PageNumber: 1,
            Image: new Uint8Array(pngBuf.buffer, pngBuf.byteOffset, pngBuf.byteLength),
            MimeType: 'image/png',
        }];
    }

    throw new Error(`Unsupported image file type '${fileType}'; expected png, jpg, jpeg, or tiff`);
}

function resolveTargetPages(numPages: number, requested: readonly number[] | undefined): number[] {
    if (!requested || requested.length === 0) {
        return Array.from({ length: numPages }, (_, i) => i + 1);
    }
    const unique = new Set<number>();
    for (const p of requested) {
        if (Number.isInteger(p) && p >= 1 && p <= numPages) {
            unique.add(p);
        }
    }
    return [...unique].sort((a, b) => a - b);
}

function parsePositiveInt(token: string, fullSpec: string): number {
    if (!/^\d+$/.test(token)) {
        throw new Error(`Invalid page number '${token}' in page range '${fullSpec}'`);
    }
    const n = Number(token);
    if (!Number.isSafeInteger(n) || n < 1) {
        throw new Error(`Page number must be >= 1 in page range '${fullSpec}'`);
    }
    return n;
}

function toOwnedUint8Array(bytes: Uint8Array | Buffer): Uint8Array {
    const owned = new Uint8Array(bytes.byteLength);
    owned.set(bytes);
    return owned;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted) {
        const reason = signal.reason instanceof Error ? signal.reason : new Error('PDF rasterization aborted');
        throw reason;
    }
}

async function loadCanvasModule(): Promise<PdfCanvasModule> {
    try {
        // Optional peer dependency declared in package.json peerDependenciesMeta so Node hosts
        // without native canvas binaries can still use text-layer PDF/Word/spreadsheet parsing.
        const modName = '@napi-rs/canvas';
        const loaded = (await import(modName)) as unknown as PdfCanvasModule;
        if (typeof loaded?.createCanvas !== 'function') {
            throw new PdfRasterizerUnavailableError('Loaded @napi-rs/canvas module has no createCanvas export');
        }
        return loaded;
    } catch (error: unknown) {
        if (error instanceof PdfRasterizerUnavailableError) {
            throw error;
        }
        const detail = error instanceof Error ? error.message : String(error);
        throw new PdfRasterizerUnavailableError(detail);
    }
}

async function loadPdfJs(): Promise<PdfJsLibrary> {
    // Dynamic import of pdfjs-dist legacy Node build to avoid top-level DOM/worker initialization
    // when callers only invoke text-layer ParsePdf / ParseWord / ParseSpreadsheet.
    const mod = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfJsLibrary;
    return mod;
}

function createNodeCanvasFactory(canvasMod: PdfCanvasModule) {
    return {
        create(width: number, height: number) {
            const canvas = canvasMod.createCanvas(Math.max(1, Math.ceil(width)), Math.max(1, Math.ceil(height)));
            return { canvas, context: canvas.getContext('2d') };
        },
        reset(canvasAndContext: { canvas: PdfCanvasLike }, width: number, height: number) {
            canvasAndContext.canvas.width = Math.max(1, Math.ceil(width));
            canvasAndContext.canvas.height = Math.max(1, Math.ceil(height));
        },
        destroy(canvasAndContext: { canvas: PdfCanvasLike | null; context: unknown }) {
            if (canvasAndContext.canvas) {
                canvasAndContext.canvas.width = 0;
                canvasAndContext.canvas.height = 0;
            }
            canvasAndContext.canvas = null;
            canvasAndContext.context = null;
        },
    };
}

interface PdfJsLibrary {
    getDocument(params: {
        data: Uint8Array;
        useSystemFonts?: boolean;
        disableFontFace?: boolean;
        isEvalSupported?: boolean;
    }): {
        promise: Promise<PdfJsRenderDocument>;
        destroy?(): Promise<void> | void;
    };
}

interface PdfJsRenderDocument {
    numPages: number;
    getPage(pageNumber: number): Promise<PdfJsRenderPage>;
    destroy?(): Promise<void> | void;
}

interface PdfJsRenderPage {
    getViewport(params: { scale: number }): { width: number; height: number };
    render(params: { canvasContext: unknown; viewport: { width: number; height: number }; canvasFactory?: unknown }): {
        promise: Promise<void>;
    };
    cleanup?(): void;
}
