import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PDFDocument, rgb } from 'pdf-lib';
import { BuildStructuredPdfText } from '../pdf-structure.js';
import {
    CountPdfPages,
    FormatPdfPageRangeLabel,
    IsPdfMagicBytes,
    MAX_PDF_OBJSTM_INFLATED_BYTES,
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

            // Fast-path must NOT fire when PageCount <= 6 but raw ByteLength exceeds MaxBytesPerWindow
            const heavyFour = await createSkewedPdf(4, [0, 1, 2, 3], 350);
            const heavyFourDoc = await OpenPdfDocument(heavyFour);
            const singleHeavyPage = await heavyFourDoc.SlicePages(1, 1);
            const tightFourCap = Math.floor(singleHeavyPage.byteLength * 1.4);
            expect(heavyFourDoc.ByteLength).toBeGreaterThan(tightFourCap);
            const splitFour = await PlanVerifiedPdfPageWindows(null, {
                Document: heavyFourDoc,
                MaxPagesPerWindow: 6,
                MaxBytesPerWindow: tightFourCap,
            });
            expect(splitFour.length).toBeGreaterThan(1);
            expect(splitFour[0].StartPage).toBe(1);
            expect(splitFour[splitFour.length - 1].EndPage).toBe(4);
            for (const win of splitFour) {
                expect(win.ByteLength).toBeLessThanOrEqual(tightFourCap);
            }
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

            // Aborted signal cancels window planning before slicing (including before the single-window fast path)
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

            const small = await createBlankPdf(2);
            await expect(
                PlanVerifiedPdfPageWindows(small, {
                    MaxPagesPerWindow: 6,
                    MaxBytesPerWindow: 10 * 1024 * 1024,
                    Signal: controller.signal,
                }),
            ).rejects.toMatchObject({ name: 'AbortError' });
        });

        it('should measure sliced size when MaxPagesPerWindow exceeds 6 so planned ByteLength matches SlicePages', async () => {
            const pdf8 = await createBlankPdf(8);
            const doc = await OpenPdfDocument(pdf8);
            const windows = await PlanVerifiedPdfPageWindows(null, {
                Document: doc,
                MaxPagesPerWindow: 20,
                MaxBytesPerWindow: 10 * 1024 * 1024,
            });
            expect(windows).toHaveLength(1);
            const sliced = await doc.SlicePages(1, 8);
            expect(windows[0].ByteLength).toBe(sliced.byteLength);
        });

        it('should reject empty (0-page), non-PDF, encrypted, and /ObjStm decompression-bomb PDFs cleanly', async () => {
            // Non-PDF magic header
            await expect(OpenPdfDocument(Buffer.from('not a pdf at all'))).rejects.toMatchObject({
                Code: 'INVALID_PDF',
            });

            // 0-page PDF (PDFDocument.create().save() auto-adds 1 page, so build a genuine /Count 0 PDF)
            const emptyBytes = Buffer.from(
                '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' +
                    '2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n' +
                    'trailer << /Root 1 0 R >>\n%%EOF\n',
                'latin1',
            );
            await expect(PlanVerifiedPdfPageWindows(emptyBytes)).rejects.toMatchObject({
                Code: 'EMPTY_PDF',
            });

            // Encrypted PDF (/Encrypt dictionary)
            const encryptedPdf = Buffer.from(
                '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' +
                    '2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n' +
                    '3 0 obj << /Filter /Standard /V 1 /R 2 /O (01234567890123456789012345678901) /U (01234567890123456789012345678901) /P -44 >> endobj\n' +
                    'trailer << /Root 1 0 R /Encrypt 3 0 R >>\n%%EOF\n',
                'latin1',
            );
            await expect(OpenPdfDocument(encryptedPdf)).rejects.toMatchObject({
                Code: 'ENCRYPTED_PDF',
            });

            // /ObjStm FlateDecode decompression bomb (compresses >MAX_PDF_OBJSTM_INFLATED_BYTES into ~100 KB)
            const bombPayload = Buffer.alloc(MAX_PDF_OBJSTM_INFLATED_BYTES + 2 * 1024 * 1024, 0x20);
            const compressed = deflateSync(bombPayload);
            const header = Buffer.from(
                `%PDF-1.5\n1 0 obj << /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
                'latin1',
            );
            const footer = Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1');
            const bombPdf = Buffer.concat([header, compressed, footer]);
            expect(bombPdf.byteLength).toBeLessThan(1024 * 1024);

            const startMs = Date.now();
            await expect(OpenPdfDocument(bombPdf)).rejects.toMatchObject({
                Code: 'INVALID_PDF',
            });
            expect(Date.now() - startMs).toBeLessThan(5000);

            // Hex-escaped /Obj#53tm and /XRef FlateDecode bombs are also rejected
            const hexEscapedBomb = Buffer.concat([
                Buffer.from(
                    `%PDF-1.5\n1 0 obj << /Type /Obj#53tm /N 1 /First 5 /Filter /Flate#44ecode /Length ${compressed.byteLength} >>\nstream\n`,
                    'latin1',
                ),
                compressed,
                footer,
            ]);
            await expect(OpenPdfDocument(hexEscapedBomb)).rejects.toMatchObject({ Code: 'INVALID_PDF' });

            const xrefBomb = Buffer.concat([
                Buffer.from(
                    `%PDF-1.5\n1 0 obj << /Type /XRef /Size 2 /W [1 1 1] /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
                    'latin1',
                ),
                compressed,
                footer,
            ]);
            await expect(OpenPdfDocument(xrefBomb)).rejects.toMatchObject({ Code: 'INVALID_PDF' });

            // Linear O(N) scan check: 2 MiB buffer with 10,000 '/ObjStm>>' tokens completes in milliseconds
            const repeatedTokens = Buffer.concat([
                Buffer.from('%PDF-1.5\n', 'latin1'),
                Buffer.alloc(2 * 1024 * 1024, 0x20),
                Buffer.from('/ObjStm>>'.repeat(10_000), 'latin1'),
            ]);
            const linearStart = Date.now();
            await expect(OpenPdfDocument(repeatedTokens)).rejects.toMatchObject({ Code: 'INVALID_PDF' });
            expect(Date.now() - linearStart).toBeLessThan(1000);
        });
    });
});
