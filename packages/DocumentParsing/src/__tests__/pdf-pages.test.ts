import { describe, expect, it } from 'vitest';
import { PDFDocument, rgb } from 'pdf-lib';
import { BuildStructuredPdfText } from '../pdf-structure.js';
import {
    CountPdfPages,
    FormatPdfPageRangeLabel,
    IsPdfMagicBytes,
    OpenPdfDocument,
    ParsePdfPageRange,
    PdfPageWindowError,
    PlanPdfPageWindows,
    PlanVerifiedPdfPageWindows,
    SlicePdfPages,
} from '../pdf-pages.js';

async function createBlankPdf(pageCount: number): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    for (let i = 0; i < pageCount; i++) {
        doc.addPage([612, 792]);
    }
    return doc.save();
}

async function createSkewedPdf(pageCount: number, heavyPageIndices: readonly number[], vectorOps: number): Promise<Uint8Array> {
    const heavySet = new Set(heavyPageIndices);
    const doc = await PDFDocument.create();
    for (let i = 0; i < pageCount; i++) {
        const page = doc.addPage([612, 792]);
        if (heavySet.has(i)) {
            for (let k = 0; k < vectorOps; k++) {
                page.drawRectangle({
                    x: ((k * 7 + i * 37) % 500),
                    y: ((k * 13 + i * 53) % 700),
                    width: 11 + (k % 5),
                    height: 17 + (k % 7),
                    color: rgb(((k * 31 + i * 19) % 255) / 255, ((k * 67) % 255) / 255, ((k * 97) % 255) / 255),
                });
            }
        }
    }
    return doc.save({ useObjectStreams: false });
}

describe('pdf-pages helpers', () => {
    describe('IsPdfMagicBytes', () => {
        it('should detect %PDF- at offset 0 and with leading junk within 1024 bytes', () => {
            expect(IsPdfMagicBytes(new TextEncoder().encode('%PDF-1.7\n'))).toBe(true);
            const padded = new Uint8Array(64);
            padded.set(new TextEncoder().encode('%PDF-1.4'), 20);
            expect(IsPdfMagicBytes(padded)).toBe(true);
        });

        it('should reject non-PDF and short buffers', () => {
            expect(IsPdfMagicBytes(new TextEncoder().encode('<html>hello</html>'))).toBe(false);
            expect(IsPdfMagicBytes(new Uint8Array([0x25, 0x50, 0x44]))).toBe(false);
        });
    });

    describe('FormatPdfPageRangeLabel & ParsePdfPageRange', () => {
        it('should round-trip single and multi-page labels', () => {
            expect(FormatPdfPageRangeLabel(1, 1)).toBe('Page 1');
            expect(FormatPdfPageRangeLabel(1, 6)).toBe('Pages 1\u20136');
            expect(FormatPdfPageRangeLabel(Number.NaN, Number.POSITIVE_INFINITY)).toBe('Page 1');
            expect(ParsePdfPageRange('Page 3')).toEqual({ StartPage: 3, EndPage: 3 });
            expect(ParsePdfPageRange('Pages 1\u20136')).toEqual({ StartPage: 1, EndPage: 6 });
            expect(ParsePdfPageRange('Pages 7-12 — Appendix')).toEqual({ StartPage: 7, EndPage: 12 });
            expect(ParsePdfPageRange('Untitled chunk', 4)).toEqual({ StartPage: 4, EndPage: 4 });
            expect(ParsePdfPageRange('Pages 9-3')).toBeNull();
            expect(ParsePdfPageRange(null, null)).toBeNull();
        });
    });

    describe('OpenPdfDocument & CountPdfPages', () => {
        it('should count pages of valid PDFs and reject invalid bytes with PdfPageWindowError', async () => {
            const pdf = await createBlankPdf(5);
            expect(await CountPdfPages(pdf)).toBe(5);

            await expect(OpenPdfDocument(new TextEncoder().encode('not a pdf'))).rejects.toMatchObject({
                name: 'PdfPageWindowError',
                Code: 'INVALID_PDF',
            });
            await expect(OpenPdfDocument(new TextEncoder().encode('%PDF-1.7\ncorrupt-body'))).rejects.toBeInstanceOf(
                PdfPageWindowError,
            );
        });
    });

    describe('PlanPdfPageWindows', () => {
        it('should split total pages into capped inclusive windows', () => {
            expect(PlanPdfPageWindows(0)).toEqual([]);
            expect(PlanPdfPageWindows(1)).toEqual([{ StartPage: 1, EndPage: 1, PageCount: 1, Label: 'Page 1' }]);
            expect(PlanPdfPageWindows(13, { MaxPagesPerWindow: 6 })).toEqual([
                { StartPage: 1, EndPage: 6, PageCount: 6, Label: 'Pages 1\u20136' },
                { StartPage: 7, EndPage: 12, PageCount: 6, Label: 'Pages 7\u201312' },
                { StartPage: 13, EndPage: 13, PageCount: 1, Label: 'Page 13' },
            ]);
            expect(PlanPdfPageWindows(200, { MaxPagesPerWindow: 6, MaxTotalPages: 12 })).toHaveLength(2);
        });
    });

    describe('SlicePdfPages', () => {
        it('should fast-path single-window full-document slices and accurately slice sub-ranges', async () => {
            const singleWindowPdf = await createBlankPdf(4);
            const whole = await SlicePdfPages(singleWindowPdf, 1, 4);
            expect(whole.byteLength).toBe(singleWindowPdf.byteLength);

            const pdf = await createBlankPdf(8);
            const doc = await OpenPdfDocument(pdf);
            const slice = await SlicePdfPages(pdf, 3, 6, { Document: doc });
            expect(await CountPdfPages(slice)).toBe(4);

            await expect(SlicePdfPages(pdf, 5, 10, { Document: doc })).rejects.toMatchObject({
                Code: 'INVALID_PAGE_RANGE',
            });
            await expect(SlicePdfPages(pdf, 1, 4, { Document: doc, MaxBytes: 10 })).rejects.toMatchObject({
                Code: 'OVERSIZED_SLICE',
            });
        });
    });

    describe('PlanVerifiedPdfPageWindows', () => {
        it('should fast-path single-window PDFs and verify multi-window PDFs', async () => {
            const small = await createBlankPdf(4);
            const singleWin = await PlanVerifiedPdfPageWindows(small, { MaxPagesPerWindow: 6 });
            expect(singleWin).toEqual([
                { StartPage: 1, EndPage: 4, PageCount: 4, Label: 'Pages 1\u20134', ByteLength: small.byteLength },
            ]);

            const multi = await createBlankPdf(13);
            const multiWin = await PlanVerifiedPdfPageWindows(multi, { MaxPagesPerWindow: 6 });
            expect(multiWin.map((w) => [w.StartPage, w.EndPage])).toEqual([
                [1, 6],
                [7, 12],
                [13, 13],
            ]);

            // Fast-path must still enforce MaxTotalPages when PageCount <= MaxPagesPerWindow
            const sixPages = await createBlankPdf(6);
            const capped = await PlanVerifiedPdfPageWindows(sixPages, { MaxPagesPerWindow: 6, MaxTotalPages: 3 });
            expect(capped.map((w) => [w.StartPage, w.EndPage])).toEqual([[1, 3]]);
        });

        it('should leave zero-text PDFs with bookmark outlines empty in BuildStructuredPdfText', () => {
            const structured = BuildStructuredPdfText({
                PageTexts: ['', '   ', '\n'],
                Outline: [
                    { Title: 'Chapter 1', PageNumber: 1, Depth: 1 },
                    { Title: 'Chapter 2', PageNumber: 2, Depth: 1 },
                ],
            });
            expect(structured.Text).toBe('');
            expect(structured.HeadingCount).toBe(0);
        });

        it('should adaptively shrink windows around heavy pages and throw OVERSIZED_PAGE if one page exceeds the cap', async () => {
            const skewed = await createSkewedPdf(8, [1, 3, 5], 450); // pages 2, 4, and 6 are heavy
            const doc = await OpenPdfDocument(skewed);
            const heavySinglePage = await doc.SlicePages(4, 4);
            const sixPageSlice = await doc.SlicePages(1, 6);
            expect(sixPageSlice.byteLength).toBeGreaterThan(heavySinglePage.byteLength * 1.8);

            // Pick a cap that fits any single heavy page (plus light neighbors) but rejects combining 2+ heavy pages
            const tightCap = Math.floor(heavySinglePage.byteLength * 1.4);
            const windows = await PlanVerifiedPdfPageWindows(skewed, {
                Document: doc,
                MaxPagesPerWindow: 6,
                MaxBytesPerWindow: tightCap,
            });
            expect(windows[0].EndPage).toBeLessThan(6);
            expect(windows.length).toBeGreaterThanOrEqual(3);
            expect(windows[0].StartPage).toBe(1);
            expect(windows[windows.length - 1].EndPage).toBe(8);
            for (const w of windows) {
                expect(w.ByteLength).toBeLessThanOrEqual(tightCap);
            }

            // Cap smaller than the single heavy page must fail with OVERSIZED_PAGE and report slice ByteLength
            await expect(
                PlanVerifiedPdfPageWindows(null, {
                    Document: doc,
                    MaxPagesPerWindow: 6,
                    MaxBytesPerWindow: Math.max(100, heavySinglePage.byteLength - 500),
                }),
            ).rejects.toMatchObject({
                Code: 'OVERSIZED_PAGE',
                ByteLength: expect.any(Number),
            });

            // Inverted range syntax must not fall through to single-page parsing
            expect(ParsePdfPageRange('Page 9\u20133')).toBeNull();
            expect(ParsePdfPageRange('Page 9-3')).toBeNull();

            // Aborted signal cancels window planning before slicing
            const controller = new AbortController();
            controller.abort();
            await expect(
                PlanVerifiedPdfPageWindows(skewed, {
                    Document: doc,
                    MaxPagesPerWindow: 6,
                    MaxBytesPerWindow: tightCap,
                    Signal: controller.signal,
                }),
            ).rejects.toMatchObject({ name: 'AbortError' });
        });
    });
});
