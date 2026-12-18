import { describe, expect, it } from 'vitest';
import {
    ParsePageRange,
    PdfCanvasLike,
    PdfCanvasModule,
    PdfPageLimitExceededError,
    PrepareImagePages,
    RenderPdfPages,
} from '../pdf-render.js';

/** Builds a minimal valid multi-page PDF with blank pages for deterministic pdfjs-dist tests. */
function buildBlankPdf(pageCount: number): Uint8Array {
    const objects: string[] = [];
    // 1: Catalog
    objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    // 2: Pages
    const kidRefs = Array.from({ length: pageCount }, (_, i) => `${i + 3} 0 R`).join(' ');
    objects.push(`2 0 obj\n<< /Type /Pages /Kids [${kidRefs}] /Count ${pageCount} >>\nendobj\n`);
    // 3..N+2: Page objects (US Letter: 612 x 792 pt)
    for (let i = 0; i < pageCount; i++) {
        objects.push(`${i + 3} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n`);
    }

    let body = '%PDF-1.4\n';
    const offsets: number[] = [0];
    for (const obj of objects) {
        offsets.push(Buffer.byteLength(body, 'utf8'));
        body += obj;
    }
    const xrefOffset = Buffer.byteLength(body, 'utf8');
    body += `xref\n0 ${objects.length + 1}\n`;
    body += '0000000000 65535 f \n';
    for (let i = 1; i < offsets.length; i++) {
        body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    return new Uint8Array(Buffer.from(body, 'utf8'));
}

/** No-op 2D canvas context stub that accepts pdfjs-dist drawing commands and returns PNG header bytes. */
function createStubCanvasModule(): { Module: PdfCanvasModule; CreatedSizes: Array<{ Width: number; Height: number }> } {
    const createdSizes: Array<{ Width: number; Height: number }> = [];
    const noopCtx = new Proxy<Record<string, unknown>>(
        {},
        {
            get(_target, prop) {
                if (prop === 'getTransform') {
                    return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
                }
                if (prop === 'measureText') {
                    return () => ({ width: 0 });
                }
                if (prop === 'getImageData') {
                    return (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) });
                }
                return () => undefined;
            },
            set() {
                return true;
            },
        },
    );

    const module: PdfCanvasModule = {
        createCanvas(width: number, height: number): PdfCanvasLike {
            createdSizes.push({ Width: width, Height: height });
            return {
                width,
                height,
                getContext: () => noopCtx,
                toBuffer: () => Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
            };
        },
    };
    return { Module: module, CreatedSizes: createdSizes };
}

describe('ParsePageRange', () => {
    it('should parse ranges, comma-separated numbers, and arrays in sorted deduplicated order', () => {
        expect(ParsePageRange('1-3, 5, 2-4')).toEqual([1, 2, 3, 4, 5]);
        expect(ParsePageRange([5, 1, 3, 1])).toEqual([1, 3, 5]);
        expect(ParsePageRange('1-10', 4)).toEqual([1, 2, 3, 4]);
        expect(ParsePageRange(undefined, 3)).toEqual([1, 2, 3]);
    });

    it('should reject malformed or descending page ranges', () => {
        expect(() => ParsePageRange('5-2')).toThrow(/descending/);
        expect(() => ParsePageRange('0')).toThrow(/positive|>= 1/);
        expect(() => ParsePageRange('abc')).toThrow(/Invalid page number/);
        expect(() => ParsePageRange('1-2-3')).toThrow(/Invalid page range/);
    });

    it('should throw PdfPageLimitExceededError immediately when maxCount is exceeded by a huge range', () => {
        expect(() => ParsePageRange('1-100000000', undefined, 25)).toThrow(PdfPageLimitExceededError);
        expect(() => ParsePageRange(undefined, 100, 25)).toThrow(PdfPageLimitExceededError);
        expect(ParsePageRange('1-10', 10, 10)).toHaveLength(10);
    });
});

describe('RenderPdfPages', () => {
    it('should render selected PDF pages at the requested DPI and invoke progress callback', async () => {
        const pdf = buildBlankPdf(3);
        const { Module, CreatedSizes } = createStubCanvasModule();
        const progress: Array<[number, number, number]> = [];

        const pages = await RenderPdfPages(pdf, {
            Dpi: 144, // 2x of 72 pt/in -> 1224 x 1584
            Pages: [1, 3],
            CanvasModule: Module,
            OnPageRendered: (pageNum, idx, total) => progress.push([pageNum, idx, total]),
        });

        expect(pages).toHaveLength(2);
        expect(pages[0].PageNumber).toBe(1);
        expect(pages[1].PageNumber).toBe(3);
        expect(pages[0].Width).toBe(1224);
        expect(pages[0].Height).toBe(1584);
        expect(Array.from(pages[0].Png.slice(0, 4))).toEqual([137, 80, 78, 71]);
        expect(CreatedSizes.length).toBeGreaterThanOrEqual(2);
        expect(progress).toEqual([
            [1, 1, 2],
            [3, 2, 2],
        ]);
    });

    it('should throw PdfPageLimitExceededError when selected pages exceed MaxPages', async () => {
        const pdf = buildBlankPdf(4);
        const { Module } = createStubCanvasModule();

        await expect(
            RenderPdfPages(pdf, { MaxPages: 2, CanvasModule: Module }),
        ).rejects.toBeInstanceOf(PdfPageLimitExceededError);
    });

    it('should abort cleanly when Signal is aborted before or mid-render', async () => {
        const pdf = buildBlankPdf(3);
        const { Module } = createStubCanvasModule();
        const controller = new AbortController();

        await expect(
            RenderPdfPages(pdf, {
                CanvasModule: Module,
                Signal: controller.signal,
                OnPageRendered: (pageNum) => {
                    if (pageNum === 1) {
                        controller.abort(new Error('stopped after page 1'));
                    }
                },
            }),
        ).rejects.toThrow(/stopped after page 1/);
    });
});

describe('PrepareImagePages', () => {
    it('should pass PNG and JPEG bytes through directly', async () => {
        const bytes = new Uint8Array([1, 2, 3, 4]);
        const png = await PrepareImagePages(bytes, 'png');
        expect(png).toHaveLength(1);
        expect(png[0].MimeType).toBe('image/png');
        expect(png[0].PageNumber).toBe(1);

        const jpg = await PrepareImagePages(bytes, '.JPEG');
        expect(jpg).toHaveLength(1);
        expect(jpg[0].MimeType).toBe('image/jpeg');
    });

    it('should reject unsupported image types', async () => {
        await expect(PrepareImagePages(new Uint8Array([1]), 'bmp')).rejects.toThrow(/Unsupported image file type/);
    });
});
