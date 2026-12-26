import { deflateRawSync, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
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

/** Builds a minimal valid RGB PNG (width x height) for embedding real FlateDecode images in pdf-lib. */
function buildSolidPng(width: number, height: number): Uint8Array {
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        crcTable[n] = c >>> 0;
    }
    const crc32 = (buf: Uint8Array): number => {
        let c = 0xffffffff;
        for (let i = 0; i < buf.byteLength; i++) {
            c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
        }
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, data: Uint8Array): Buffer => {
        const typeBuf = Buffer.from(type, 'ascii');
        const lenBuf = Buffer.alloc(4);
        lenBuf.writeUInt32BE(data.byteLength, 0);
        const body = Buffer.concat([typeBuf, data]);
        const crcBuf = Buffer.alloc(4);
        crcBuf.writeUInt32BE(crc32(body), 0);
        return Buffer.concat([lenBuf, body, crcBuf]);
    };

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // RGB color type
    const rawScanlines = Buffer.alloc((1 + width * 3) * height);
    for (let y = 0; y < height; y++) {
        const rowStart = y * (1 + width * 3);
        rawScanlines[rowStart] = 0; // filter type None
        for (let x = 0; x < width; x++) {
            const px = rowStart + 1 + x * 3;
            rawScanlines[px] = (x + y) & 0xff;
            rawScanlines[px + 1] = (x * 3) & 0xff;
            rawScanlines[px + 2] = (y * 5) & 0xff;
        }
    }
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    return Buffer.concat([
        signature,
        chunk('IHDR', ihdr),
        chunk('IDAT', deflateSync(rawScanlines)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

/**
 * Builds a valid RFC 1950 zlib stream whose first deflate block is an uncompressed stored block
 * containing literal `\nendstream\n` bytes, followed by a compressed block expanding to `totalBytes`.
 */
function buildStoredEndstreamZlibBomb(totalBytes: number): Buffer {
    const marker = Buffer.from('\nendstream\n', 'latin1');
    const padLen = Math.max(1, totalBytes - marker.byteLength);
    const padPayload = Buffer.alloc(padLen, 0x20);
    const storedHeader = Buffer.alloc(5);
    storedHeader[0] = 0x00; // BFINAL=0, BTYPE=00 (stored)
    storedHeader.writeUInt16LE(marker.byteLength, 1);
    storedHeader.writeUInt16LE(~marker.byteLength & 0xffff, 3);
    const rawCompressed = deflateRawSync(padPayload);
    const checksum = Buffer.alloc(4);
    // Compute Adler-32 over marker + padPayload without allocating a second 66 MiB buffer.
    let s1 = 1;
    let s2 = 0;
    const mod = 65521;
    for (let i = 0; i < marker.byteLength; i++) {
        s1 = (s1 + marker[i]) % mod;
        s2 = (s2 + s1) % mod;
    }
    for (let i = 0; i < padPayload.byteLength; i++) {
        s1 = (s1 + padPayload[i]) % mod;
        s2 = (s2 + s1) % mod;
    }
    checksum.writeUInt32BE(((s2 << 16) | s1) >>> 0, 0);
    return Buffer.concat([Buffer.from([0x78, 0x01]), storedHeader, marker, rawCompressed, checksum]);
}

/**
 * Wraps one or more extra indirect PDF objects inside a valid 1-page PDF (Catalog + Pages + Page)
 * so `pdf-lib` opens the document cleanly whenever `assertSafeObjectStreams` allows it.
 */
function buildValidOnePagePdfWithObjects(extraObjects: Buffer | string): Buffer {
    const prefix = Buffer.from(
        '%PDF-1.5\n' +
            '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' +
            '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n' +
            '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj\n',
        'latin1',
    );
    const middle = typeof extraObjects === 'string' ? Buffer.from(extraObjects, 'latin1') : extraObjects;
    const suffix = Buffer.from('\ntrailer << /Root 1 0 R >>\n%%EOF\n', 'latin1');
    return Buffer.concat([prefix, middle, suffix]);
}

async function createImageOnlyPdf(pageCount: number, imageWidth = 64, imageHeight = 64): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const png = await doc.embedPng(buildSolidPng(imageWidth, imageHeight));
    for (let i = 0; i < pageCount; i++) {
        const page = doc.addPage([612, 792]);
        page.drawImage(png, { x: 0, y: 0, width: 612, height: 792 });
    }
    // Default options use object streams (`useObjectStreams: true`).
    return doc.save();
}

async function createMultiPageTextPdf(pageCount: number): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < pageCount; i++) {
        const page = doc.addPage([612, 792]);
        page.drawText(`Page ${i + 1} content line for object-stream regression check.`, {
            x: 50,
            y: 700,
            size: 12,
            font,
        });
    }
    // Default options use object streams (`useObjectStreams: true`).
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

            // Valid PDF with a benign Flate /ObjStm opens cleanly through OpenPdfDocument & CountPdfPages
            const benignObjStmContent = Buffer.from('5 0 << /Benign true >>', 'latin1');
            const benignObjStmDeflated = deflateSync(benignObjStmContent);
            const benignObjStmPdf = buildValidOnePagePdfWithObjects(
                Buffer.concat([
                    Buffer.from(
                        `4 0 obj << /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${benignObjStmDeflated.byteLength} >>\nstream\n`,
                        'latin1',
                    ),
                    benignObjStmDeflated,
                    Buffer.from('\nendstream\nendobj\n', 'latin1'),
                ]),
            );
            expect(await CountPdfPages(benignObjStmPdf)).toBe(1);

            // Real /ObjStm and /XRef decompression bombs inside valid 1-page PDFs (all would open in pdf-lib if unguarded)
            const bombPayload = Buffer.alloc(MAX_PDF_OBJSTM_INFLATED_BYTES + 2 * 1024 * 1024, 0x20);
            const compressed = deflateSync(bombPayload);
            const endStreamFooter = Buffer.from('\nendstream\nendobj\n', 'latin1');
            expect(compressed.byteLength).toBeLessThan(1024 * 1024);

            // 1) Baseline Flate /ObjStm bomb
            const baselineBomb = buildValidOnePagePdfWithObjects(
                Buffer.concat([
                    Buffer.from(
                        `4 0 obj << /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
                        'latin1',
                    ),
                    compressed,
                    endStreamFooter,
                ]),
            );
            const startMs = Date.now();
            await expect(OpenPdfDocument(baselineBomb)).rejects.toMatchObject({
                Code: 'INVALID_PDF',
                message: expect.stringMatching(/exceed maximum decompressed size/i),
            });
            expect(Date.now() - startMs).toBeLessThan(5000);

            // 2) /XRef bomb
            const xrefBomb = buildValidOnePagePdfWithObjects(
                Buffer.concat([
                    Buffer.from(
                        `4 0 obj << /Type /XRef /Size 5 /W [1 1 1] /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
                        'latin1',
                    ),
                    compressed,
                    endStreamFooter,
                ]),
            );
            await expect(OpenPdfDocument(xrefBomb)).rejects.toMatchObject({
                Code: 'INVALID_PDF',
                message: expect.stringMatching(/exceed maximum decompressed size/i),
            });

            // 3) Hex-escaped /Obj#53tm, /T#79pe, and /Flate#44ecode bomb
            const hexEscapedBomb = buildValidOnePagePdfWithObjects(
                Buffer.concat([
                    Buffer.from(
                        `4 0 obj << /T#79pe /Obj#53tm /N 1 /First 5 /Filter /Flate#44ecode /Length ${compressed.byteLength} >>\nstream\n`,
                        'latin1',
                    ),
                    compressed,
                    endStreamFooter,
                ]),
            );
            await expect(OpenPdfDocument(hexEscapedBomb)).rejects.toMatchObject({
                Code: 'INVALID_PDF',
                message: expect.stringMatching(/exceed maximum decompressed size/i),
            });

            // 4) noEol: bare `stream` keyword immediately followed by compressed bytes (no CR/LF)
            const noEolBomb = buildValidOnePagePdfWithObjects(
                Buffer.concat([
                    Buffer.from(
                        `4 0 obj << /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream`,
                        'latin1',
                    ),
                    compressed,
                    endStreamFooter,
                ]),
            );
            await expect(OpenPdfDocument(noEolBomb)).rejects.toMatchObject({
                Code: 'INVALID_PDF',
                message: expect.stringMatching(/exceed maximum decompressed size/i),
            });

            // 5) spaceCrlf: `stream \r\n` (pdf-lib Keywords.streamEOF1)
            const spaceCrlfBomb = buildValidOnePagePdfWithObjects(
                Buffer.concat([
                    Buffer.from(
                        `4 0 obj << /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream \r\n`,
                        'latin1',
                    ),
                    compressed,
                    endStreamFooter,
                ]),
            );
            await expect(OpenPdfDocument(spaceCrlfBomb)).rejects.toMatchObject({
                Code: 'INVALID_PDF',
                message: expect.stringMatching(/exceed maximum decompressed size/i),
            });

            // 6) farType: /Type /ObjStm padded > 4 KiB before `stream`
            const padding = 'A'.repeat(8192);
            const farTypeBomb = buildValidOnePagePdfWithObjects(
                Buffer.concat([
                    Buffer.from(
                        `4 0 obj << /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length ${compressed.byteLength} /Pad (${padding}) >>\nstream\n`,
                        'latin1',
                    ),
                    compressed,
                    endStreamFooter,
                ]),
            );
            await expect(OpenPdfDocument(farTypeBomb)).rejects.toMatchObject({
                Code: 'INVALID_PDF',
                message: expect.stringMatching(/exceed maximum decompressed size/i),
            });

            // 7) Nested dictionary after /Type (/DecodeParms << /Foo 1 >>)
            const nestedDictBomb = buildValidOnePagePdfWithObjects(
                Buffer.concat([
                    Buffer.from(
                        `4 0 obj << /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /DecodeParms << /Foo 1 >> /Length ${compressed.byteLength} >>\nstream\n`,
                        'latin1',
                    ),
                    compressed,
                    endStreamFooter,
                ]),
            );
            await expect(OpenPdfDocument(nestedDictBomb)).rejects.toMatchObject({
                Code: 'INVALID_PDF',
                message: expect.stringMatching(/exceed maximum decompressed size/i),
            });

            // 8) storedEndstream: valid zlib stream containing literal `endstream` inside a stored block + direct /Length
            const storedEndstreamCompressed = buildStoredEndstreamZlibBomb(
                MAX_PDF_OBJSTM_INFLATED_BYTES + 2 * 1024 * 1024,
            );
            const storedEndstreamBomb = buildValidOnePagePdfWithObjects(
                Buffer.concat([
                    Buffer.from(
                        `4 0 obj << /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length ${storedEndstreamCompressed.byteLength} >>\nstream\n`,
                        'latin1',
                    ),
                    storedEndstreamCompressed,
                    endStreamFooter,
                ]),
            );
            await expect(OpenPdfDocument(storedEndstreamBomb)).rejects.toMatchObject({
                Code: 'INVALID_PDF',
                message: expect.stringMatching(/exceed maximum decompressed size/i),
            });

            // 8b) Indirect /Length with truncated/corrupt Flate /ObjStm fails closed instead of silently skipping
            const truncatedFlate = buildValidOnePagePdfWithObjects(
                Buffer.concat([
                    Buffer.from(
                        `5 0 obj ${storedEndstreamCompressed.byteLength} endobj\n` +
                            `4 0 obj << /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length 5 0 R >>\nstream\n`,
                        'latin1',
                    ),
                    storedEndstreamCompressed,
                    endStreamFooter,
                ]),
            );
            await expect(OpenPdfDocument(truncatedFlate)).rejects.toMatchObject({
                Code: 'INVALID_PDF',
                message: expect.stringMatching(/failed Flate decompression/i),
            });

            // 9) Non-Flate expanding filters on /ObjStm: RunLengthDecode, LZWDecode, ASCII85Decode, ASCIIHexDecode
            for (const filterName of ['RunLengthDecode', 'LZWDecode', 'ASCII85Decode', 'ASCIIHexDecode']) {
                const filterBomb = buildValidOnePagePdfWithObjects(
                    `4 0 obj << /Type /ObjStm /N 1 /First 5 /Filter /${filterName} /Length 4 >>\nstream\n\x80\x00\x00\x00\nendstream\nendobj\n`,
                );
                await expect(OpenPdfDocument(filterBomb)).rejects.toMatchObject({
                    Code: 'INVALID_PDF',
                    message: expect.stringMatching(/unsupported or indirect compression filter/i),
                });
            }

            // 10) indirectType: /Type 4 0 R where obj 4 resolves to /ObjStm
            const indirectTypeBomb = buildValidOnePagePdfWithObjects(
                Buffer.concat([
                    Buffer.from(
                        `4 0 obj /ObjStm endobj\n` +
                            `5 0 obj << /Type 4 0 R /N 1 /First 5 /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
                        'latin1',
                    ),
                    compressed,
                    endStreamFooter,
                ]),
            );
            await expect(OpenPdfDocument(indirectTypeBomb)).rejects.toMatchObject({
                Code: 'INVALID_PDF',
                message: expect.stringMatching(/unsupported indirect \/Type/i),
            });

            // 10b) Indirect /Filter on /ObjStm
            const indirectFilterBomb = buildValidOnePagePdfWithObjects(
                Buffer.concat([
                    Buffer.from(
                        `4 0 obj /FlateDecode endobj\n` +
                            `5 0 obj << /Type /ObjStm /N 1 /First 5 /Filter 4 0 R /Length ${compressed.byteLength} >>\nstream\n`,
                        'latin1',
                    ),
                    compressed,
                    endStreamFooter,
                ]),
            );
            await expect(OpenPdfDocument(indirectFilterBomb)).rejects.toMatchObject({
                Code: 'INVALID_PDF',
                message: expect.stringMatching(/unsupported or indirect compression filter/i),
            });

            // 11) Chained /Filter [/FlateDecode /FlateDecode] on /ObjStm
            const chainedFlateBomb = buildValidOnePagePdfWithObjects(
                Buffer.concat([
                    Buffer.from(
                        `4 0 obj << /Type /ObjStm /N 1 /First 5 /Filter [/FlateDecode /FlateDecode] /Length ${compressed.byteLength} >>\nstream\n`,
                        'latin1',
                    ),
                    compressed,
                    endStreamFooter,
                ]),
            );
            await expect(OpenPdfDocument(chainedFlateBomb)).rejects.toMatchObject({
                Code: 'INVALID_PDF',
                message: expect.stringMatching(/unsupported or indirect compression filter/i),
            });

            // 12) O(N) linear scan check: 50,000 tiny indirect stream objects followed by a sentinel
            // rejected by assertSafeObjectStreams (so timing isolates the pre-scan, not pdf-lib) finishes well under 500 ms.
            const tinyStreamChunk = '1 0 obj <<>>\nstream\n\nendstream\nendobj\n';
            const sentinelObjStm =
                '50001 0 obj << /Type /ObjStm /N 1 /First 5 /Filter /RunLengthDecode /Length 4 >>\nstream\n0000\nendstream\nendobj\n';
            const fiftyThousandStreams = Buffer.from(
                `%PDF-1.5\n${tinyStreamChunk.repeat(50_000)}${sentinelObjStm}%%EOF\n`,
                'latin1',
            );
            const linearStart = Date.now();
            await expect(OpenPdfDocument(fiftyThousandStreams)).rejects.toMatchObject({
                Code: 'INVALID_PDF',
                message: expect.stringMatching(/unsupported or indirect compression filter/i),
            });
            expect(Date.now() - linearStart).toBeLessThan(500);
        });

        it('should open real pdf-lib PDFs saved with useObjectStreams: true without false positives', async () => {
            // 3-page, 6-page, and 20-page image-only PDFs saved with default options (useObjectStreams: true)
            for (const pageCount of [3, 6, 20]) {
                const imgPdf = await createImageOnlyPdf(pageCount);
                const doc = await OpenPdfDocument(imgPdf);
                expect(doc.PageCount).toBe(pageCount);
                expect(await CountPdfPages(imgPdf)).toBe(pageCount);
            }

            // 10-page text PDF saved with default options (useObjectStreams: true)
            const text10 = await createMultiPageTextPdf(10);
            expect((await OpenPdfDocument(text10)).PageCount).toBe(10);
            expect(await CountPdfPages(text10)).toBe(10);

            // Large FlateDecode image stream (> MAX_PDF_OBJSTM_INFLATED_BYTES uncompressed, mimicking a 600 dpi scan)
            // immediately following a real /ObjStm must NOT be charged to the /ObjStm budget.
            const smallObjStm = deflateSync(Buffer.from('6 0 << /Meta 1 >>', 'latin1'));
            const hugeImageFlate = deflateSync(Buffer.alloc(MAX_PDF_OBJSTM_INFLATED_BYTES + 4 * 1024 * 1024, 0x00));
            const scanAfterObjStmPdf = buildValidOnePagePdfWithObjects(
                Buffer.concat([
                    Buffer.from(
                        `4 0 obj << /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${smallObjStm.byteLength} >>\nstream\n`,
                        'latin1',
                    ),
                    smallObjStm,
                    Buffer.from('\nendstream\nendobj\n', 'latin1'),
                    Buffer.from(
                        `5 0 obj << /Type /XObject /Subtype /Image /Width 8000 /Height 8500 /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /FlateDecode /Length ${hugeImageFlate.byteLength} >>\nstream\n`,
                        'latin1',
                    ),
                    hugeImageFlate,
                    Buffer.from('\nendstream\nendobj\n', 'latin1'),
                ]),
            );
            expect(await CountPdfPages(scanAfterObjStmPdf)).toBe(1);
        });
    });
});
