/**
 * @fileoverview Pure-JS PDF inspection, page-range labeling/parsing, byte-verified window planning,
 * and page slicing built on `pdf-lib`. Free of MJ dependencies so any package or downstream app
 * can slice visual/scanned PDFs to match multimodal embedding and LLM limits.
 *
 * @module @memberjunction/document-parsing
 */

import { inflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';

/** Default maximum pages per PDF window, matching Gemini Embedding 2's 6-page limit. */
export const DEFAULT_MAX_PDF_PAGES_PER_WINDOW = 6; // Matches Gemini Embedding 2 hard limit of 6 PDF pages per request

/** Default maximum raw bytes per PDF window so base64 encoding (4/3x) stays within 20 MiB inline API limits. */
export const DEFAULT_MAX_PDF_WINDOW_BYTES = 14 * 1024 * 1024; // 14 MiB raw PDF (~18.7 MiB base64) stays safely inside 20 MiB inline request caps

/** Default ceiling on total pages windowed per scanned PDF to bound fan-out and memory. */
export const DEFAULT_MAX_PDF_TOTAL_PAGES = 120; // Caps multi-window fan-out (20 windows at 6 pages) on very long scanned PDFs

/** Default maximum compressed source PDF size (50 MiB) accepted for multimodal visual processing. */
export const DEFAULT_MAX_PDF_SOURCE_BYTES = 50 * 1024 * 1024; // Bounds compressed source PDF bytes; paired with MAX_PDF_OBJSTM_INFLATED_BYTES for /ObjStm decompression

/** Cumulative decompressed byte ceiling across `/ObjStm` object streams to block FlateDecode bombs before `pdf-lib` inflates them. */
export const MAX_PDF_OBJSTM_INFLATED_BYTES = 64 * 1024 * 1024; // Caps total inflated /ObjStm bytes (64 MiB) so a small crafted PDF cannot exhaust RAM in pdf-lib

/** Maximum byte distance searched around an `/ObjStm` token when locating its enclosing dictionary and `stream` keyword. */
const OBJSTM_DICT_WINDOW_BYTES = 4096; // Generous 4 KiB window around /ObjStm dictionary tokens without scanning the entire file

/** PDF specification allows the `%PDF-` header anywhere within the first 1024 bytes. */
const PDF_MAGIC_HEADER_SEARCH_BYTES = 1024; // PDF 1.7 / ISO 32000-1 header search window (first 1024 bytes)

/** Structured failure codes raised by PDF page-windowing and slicing helpers. */
export type PdfPageWindowErrorCode =
    | 'INVALID_PDF'
    | 'ENCRYPTED_PDF'
    | 'EMPTY_PDF'
    | 'INVALID_PAGE_RANGE'
    | 'OVERSIZED_PAGE'
    | 'OVERSIZED_SLICE';

/** Typed error for permanent PDF structure, encryption, page-range, or size failures. */
export class PdfPageWindowError extends Error {
    public readonly Code: PdfPageWindowErrorCode;
    /** Optional serialized slice or page byte length when `Code` is `OVERSIZED_SLICE` or `OVERSIZED_PAGE`. */
    public readonly ByteLength?: number;

    constructor(
        message: string,
        code: PdfPageWindowErrorCode,
        options?: ErrorOptions & { readonly ByteLength?: number },
    ) {
        super(message, options);
        this.name = 'PdfPageWindowError';
        this.Code = code;
        this.ByteLength = options?.ByteLength;
    }
}

/** Inclusive 1-based page range. */
export interface PdfPageRange {
    readonly StartPage: number;
    readonly EndPage: number;
}

/** Logical page window for a multi-page PDF. */
export interface PdfPageWindow extends PdfPageRange {
    readonly PageCount: number;
    readonly Label: string;
}

/** Byte-verified page window whose serialized PDF slice is proven to fit within the byte cap. */
export interface VerifiedPdfPageWindow extends PdfPageWindow {
    readonly ByteLength: number;
}

/** Options for {@link PlanPdfPageWindows}. */
export interface PlanPdfPageWindowsOptions {
    /** Maximum pages per window (defaults to {@link DEFAULT_MAX_PDF_PAGES_PER_WINDOW}). */
    readonly MaxPagesPerWindow?: number;
    /** Maximum total pages to include from the start of the document (defaults to {@link DEFAULT_MAX_PDF_TOTAL_PAGES}). */
    readonly MaxTotalPages?: number;
}

/** Options for {@link PlanVerifiedPdfPageWindows}. */
export interface PlanVerifiedPdfPageWindowsOptions extends PlanPdfPageWindowsOptions {
    /** Maximum raw byte length per serialized window (defaults to {@link DEFAULT_MAX_PDF_WINDOW_BYTES}). */
    readonly MaxBytesPerWindow?: number;
    /** Optional pre-opened document handle to avoid re-parsing the PDF. */
    readonly Document?: ParsedPdfDocument;
    /** Optional cancellation signal checked before slicing each page window. */
    readonly Signal?: AbortSignal;
}

/** Options for {@link SlicePdfPages}. */
export interface SlicePdfPagesOptions {
    /** Optional pre-opened document handle to avoid re-parsing the PDF across windows. */
    readonly Document?: ParsedPdfDocument;
    /** Optional maximum raw byte length for the sliced PDF; throws `OVERSIZED_SLICE` when exceeded. */
    readonly MaxBytes?: number;
}

/** Opaque handle over a parsed PDF document allowing multiple page slices without re-parsing. */
export interface ParsedPdfDocument {
    /** Total number of pages in the PDF. */
    readonly PageCount: number;
    /** Raw byte length of the source PDF buffer. */
    readonly ByteLength: number;
    /** Extracts an inclusive 1-based page range `[startPage, endPage]` as a standalone PDF. */
    SlicePages(startPage: number, endPage: number, options?: { readonly MaxBytes?: number }): Promise<Uint8Array>;
}

/** Returns `true` when `bytes` contains a `%PDF-` header within the first 1024 bytes. */
export function IsPdfMagicBytes(bytes: Uint8Array): boolean {
    if (bytes.byteLength < 5) {
        return false;
    }
    const limit = Math.min(bytes.byteLength, PDF_MAGIC_HEADER_SEARCH_BYTES) - 5;
    for (let i = 0; i <= limit; i++) {
        if (
            bytes[i] === 0x25 && // '%'
            bytes[i + 1] === 0x50 && // 'P'
            bytes[i + 2] === 0x44 && // 'D'
            bytes[i + 3] === 0x46 && // 'F'
            bytes[i + 4] === 0x2d // '-'
        ) {
            return true;
        }
    }
    return false;
}

/** Formats an inclusive 1-based page range as `"Page N"` or `"Pages N–M"`. */
export function FormatPdfPageRangeLabel(startPage: number, endPage: number): string {
    const start = Number.isFinite(startPage) ? Math.max(1, Math.floor(startPage)) : 1;
    const end = Number.isFinite(endPage) ? Math.max(start, Math.floor(endPage)) : start;
    return start === end ? `Page ${start}` : `Pages ${start}\u2013${end}`;
}

/**
 * Parses a page-range label produced by {@link FormatPdfPageRangeLabel} (or a `Pages N-M` ASCII hyphen
 * variant). Falls back to `{ StartPage: fallbackPage, EndPage: fallbackPage }` when `label` carries no
 * range and a valid 1-based `fallbackPage` is supplied.
 */
export function ParsePdfPageRange(
    label: string | null | undefined,
    fallbackPage?: number | null,
): PdfPageRange | null {
    if (typeof label === 'string' && label.trim().length > 0) {
        const rangeMatch = /\bPages?\s+(\d{1,6})\s*[\u2013-]\s*(\d{1,6})\b/i.exec(label);
        if (rangeMatch) {
            const start = Number.parseInt(rangeMatch[1], 10);
            const end = Number.parseInt(rangeMatch[2], 10);
            if (start >= 1 && end >= start) {
                return { StartPage: start, EndPage: end };
            }
            // Reject inverted/invalid explicit ranges like "Page 9-3" instead of falling through.
            return null;
        }
        const singleMatch = /\bPage\s+(\d{1,6})\b/i.exec(label);
        if (singleMatch) {
            const page = Number.parseInt(singleMatch[1], 10);
            if (page >= 1) {
                return { StartPage: page, EndPage: page };
            }
        }
    }
    if (typeof fallbackPage === 'number' && Number.isInteger(fallbackPage) && fallbackPage >= 1) {
        return { StartPage: fallbackPage, EndPage: fallbackPage };
    }
    return null;
}

/**
 * Parses a PDF into a reusable {@link ParsedPdfDocument} handle. Rejects non-PDF bytes and
 * password-encrypted PDFs deterministically (`ignoreEncryption: false`) so encrypted files never
 * produce blank visual pages.
 */
export async function OpenPdfDocument(bytes: Uint8Array | Buffer): Promise<ParsedPdfDocument> {
    const raw = toUint8Array(bytes);
    if (!IsPdfMagicBytes(raw)) {
        throw new PdfPageWindowError('Input bytes do not contain a valid %PDF- header', 'INVALID_PDF');
    }
    assertSafeObjectStreams(raw);
    let pdfDoc: PDFDocument;
    let pageCount: number;
    try {
        pdfDoc = await PDFDocument.load(raw, {
            ignoreEncryption: false,
            throwOnInvalidObject: false,
            updateMetadata: false,
        });
        pageCount = pdfDoc.getPageCount();
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        const isEncrypted = /encrypt/i.test(message);
        throw new PdfPageWindowError(
            isEncrypted ? `PDF is encrypted and cannot be sliced visually: ${message}` : `Failed to parse PDF: ${message}`,
            isEncrypted ? 'ENCRYPTED_PDF' : 'INVALID_PDF',
            { cause: error },
        );
    }
    // Only retain rawBytes when both page count and raw size can actually take the full-doc fast path
    // so heavy <=6-page PDFs (>14 MiB) do not pin an unusable raw buffer alongside the parsed PDFDocument.
    const retainRaw =
        pageCount <= DEFAULT_MAX_PDF_PAGES_PER_WINDOW && raw.byteLength <= DEFAULT_MAX_PDF_WINDOW_BYTES
            ? raw
            : null;
    return new PdfLibDocumentHandle(pdfDoc, retainRaw, raw.byteLength, pageCount);
}

/** Returns the number of pages in a valid, unencrypted PDF. Throws {@link PdfPageWindowError} on invalid/encrypted input. */
export async function CountPdfPages(bytes: Uint8Array | Buffer): Promise<number> {
    const doc = await OpenPdfDocument(bytes);
    return doc.PageCount;
}

/**
 * Plans fixed-size inclusive 1-based page windows without inspecting per-window byte sizes.
 * Use {@link PlanVerifiedPdfPageWindows} when enforcing an inline byte ceiling per window.
 */
export function PlanPdfPageWindows(
    totalPages: number,
    options: PlanPdfPageWindowsOptions = {},
): PdfPageWindow[] {
    if (!Number.isInteger(totalPages) || totalPages <= 0) {
        return [];
    }
    const maxPagesPerWindow = positiveInt(options.MaxPagesPerWindow, DEFAULT_MAX_PDF_PAGES_PER_WINDOW);
    const maxTotalPages = positiveInt(options.MaxTotalPages, DEFAULT_MAX_PDF_TOTAL_PAGES);
    const cappedTotal = Math.min(totalPages, maxTotalPages);
    const windows: PdfPageWindow[] = [];
    for (let start = 1; start <= cappedTotal; start += maxPagesPerWindow) {
        const end = Math.min(cappedTotal, start + maxPagesPerWindow - 1);
        windows.push({
            StartPage: start,
            EndPage: end,
            PageCount: end - start + 1,
            Label: FormatPdfPageRangeLabel(start, end),
        });
    }
    return windows;
}

/**
 * Extracts an inclusive 1-based page range `[startPage, endPage]` as a standalone PDF.
 * When `startPage === 1 && endPage === doc.PageCount` and the opened document retained its raw bytes
 * (`PageCount <= DEFAULT_MAX_PDF_PAGES_PER_WINDOW` and `ByteLength <= DEFAULT_MAX_PDF_WINDOW_BYTES`)
 * within `MaxBytes`, returns a copy of the original bytes without re-serializing.
 */
export async function SlicePdfPages(
    bytes: Uint8Array | Buffer,
    startPage: number,
    endPage: number,
    options: SlicePdfPagesOptions = {},
): Promise<Uint8Array> {
    const doc = options.Document ?? (await OpenPdfDocument(bytes));
    return doc.SlicePages(startPage, endPage, options.MaxBytes != null ? { MaxBytes: options.MaxBytes } : undefined);
}

/**
 * Plans byte-verified inclusive 1-based page windows for a PDF, shrinking any candidate window
 * whose serialized slice exceeds `MaxBytesPerWindow` down to as small as a single page.
 *
 * Fast-paths only when the entire PDF fits in a single window (`PageCount <= MaxPagesPerWindow`
 * and `ByteLength <= MaxBytesPerWindow`); multi-window PDFs always serialize and verify each
 * window so shared resources or skewed high-resolution pages cannot slip past segmentation and
 * fail later during embedding.
 */
export async function PlanVerifiedPdfPageWindows(
    bytes: Uint8Array | Buffer | null,
    options: PlanVerifiedPdfPageWindowsOptions = {},
): Promise<VerifiedPdfPageWindow[]> {
    if (options.Signal?.aborted) {
        throw new DOMException('PDF page-window planning aborted', 'AbortError');
    }
    const doc =
        options.Document ??
        (bytes != null
            ? await OpenPdfDocument(bytes)
            : (() => {
                  throw new PdfPageWindowError('Either PDF bytes or an opened Document must be provided', 'INVALID_PDF');
              })());
    if (doc.PageCount <= 0) {
        throw new PdfPageWindowError('PDF contains 0 pages', 'EMPTY_PDF');
    }
    const maxPagesPerWindow = positiveInt(options.MaxPagesPerWindow, DEFAULT_MAX_PDF_PAGES_PER_WINDOW);
    const maxBytesPerWindow = positiveInt(options.MaxBytesPerWindow, DEFAULT_MAX_PDF_WINDOW_BYTES);
    const maxTotalPages = positiveInt(options.MaxTotalPages, DEFAULT_MAX_PDF_TOTAL_PAGES);
    const effectiveTotalPages = Math.min(doc.PageCount, maxTotalPages);

    // Take the single-window raw-byte fast path only when OpenPdfDocument retained rawBytes
    // (PageCount <= DEFAULT_MAX_PDF_PAGES_PER_WINDOW && ByteLength <= DEFAULT_MAX_PDF_WINDOW_BYTES)
    // so the planned ByteLength always equals what SlicePages will actually return.
    if (
        doc.PageCount <= DEFAULT_MAX_PDF_PAGES_PER_WINDOW &&
        doc.ByteLength <= DEFAULT_MAX_PDF_WINDOW_BYTES &&
        doc.PageCount <= maxPagesPerWindow &&
        doc.PageCount <= maxTotalPages &&
        doc.ByteLength <= maxBytesPerWindow
    ) {
        return [
            {
                StartPage: 1,
                EndPage: doc.PageCount,
                PageCount: doc.PageCount,
                Label: FormatPdfPageRangeLabel(1, doc.PageCount),
                ByteLength: doc.ByteLength,
            },
        ];
    }

    const windows: VerifiedPdfPageWindow[] = [];
    let cursor = 1;
    // Track an adaptive starting span so heavy multi-hundred-page PDFs with large MaxPagesPerWindow
    // do not repeat full halving cascades from scratch on every window, while still allowing recovery
    // (up to 2x the last accepted span) after a single abnormally large page.
    let preferredSpan = maxPagesPerWindow;
    while (cursor <= effectiveTotalPages) {
        if (options.Signal?.aborted) {
            throw new DOMException('PDF page-window planning aborted', 'AbortError');
        }
        const remaining = effectiveTotalPages - cursor + 1;
        let span = Math.min(preferredSpan, remaining);
        let acceptedBytes = 0;

        while (true) {
            if (options.Signal?.aborted) {
                throw new DOMException('PDF page-window planning aborted', 'AbortError');
            }
            const endPage = cursor + span - 1;
            try {
                // Pass MaxBytes so full-document candidates exceeding raw byte cap still attempt
                // object-stream compression before splitting into smaller windows.
                const sliced = await doc.SlicePages(cursor, endPage, { MaxBytes: maxBytesPerWindow });
                acceptedBytes = sliced.byteLength;
                break;
            } catch (error: unknown) {
                if (!(error instanceof PdfPageWindowError) || error.Code !== 'OVERSIZED_SLICE') {
                    throw error;
                }
                if (span === 1) {
                    throw new PdfPageWindowError(
                        `PDF page ${cursor} exceeds maximum window size of ${maxBytesPerWindow} bytes`,
                        'OVERSIZED_PAGE',
                        { cause: error, ByteLength: error.ByteLength },
                    );
                }
                span = Math.max(1, Math.floor(span / 2));
            }
        }

        const endPage = cursor + span - 1;
        windows.push({
            StartPage: cursor,
            EndPage: endPage,
            PageCount: span,
            Label: FormatPdfPageRangeLabel(cursor, endPage),
            ByteLength: acceptedBytes,
        });
        preferredSpan = Math.min(maxPagesPerWindow, Math.max(1, span * 2));
        cursor = endPage + 1;
    }
    return windows;
}

class PdfLibDocumentHandle implements ParsedPdfDocument {
    public readonly PageCount: number;
    public readonly ByteLength: number;

    constructor(
        private readonly pdfDoc: PDFDocument,
        private readonly rawBytes: Uint8Array | null,
        byteLength: number,
        pageCount: number,
    ) {
        this.PageCount = pageCount;
        this.ByteLength = byteLength;
    }

    public async SlicePages(
        startPage: number,
        endPage: number,
        options?: { readonly MaxBytes?: number },
    ): Promise<Uint8Array> {
        if (
            !Number.isInteger(startPage) ||
            !Number.isInteger(endPage) ||
            startPage < 1 ||
            endPage < startPage ||
            endPage > this.PageCount
        ) {
            throw new PdfPageWindowError(
                `Invalid PDF page range [${startPage}, ${endPage}] for a ${this.PageCount}-page document`,
                'INVALID_PAGE_RANGE',
            );
        }
        const maxBytes = options?.MaxBytes;
        if (
            this.rawBytes != null &&
            startPage === 1 &&
            endPage === this.PageCount &&
            (maxBytes == null || this.rawBytes.byteLength <= maxBytes)
        ) {
            // Return an isolated copy so caller mutation cannot corrupt subsequent slices.
            return this.rawBytes.slice();
        }

        const pageIndices: number[] = [];
        for (let p = startPage; p <= endPage; p++) {
            pageIndices.push(p - 1);
        }
        let sliced: Uint8Array;
        try {
            const outDoc = await PDFDocument.create();
            const copied = await outDoc.copyPages(this.pdfDoc, pageIndices);
            if (copied.length !== pageIndices.length) {
                throw new PdfPageWindowError(
                    `PDF slice [${startPage}-${endPage}] copied ${copied.length} of ${pageIndices.length} page(s)`,
                    'INVALID_PDF',
                );
            }
            for (const page of copied) {
                outDoc.addPage(page);
            }
            sliced = await outDoc.save({ useObjectStreams: true });
        } catch (error: unknown) {
            if (error instanceof PdfPageWindowError) {
                throw error;
            }
            const message = error instanceof Error ? error.message : String(error);
            throw new PdfPageWindowError(
                `Failed to slice PDF pages [${startPage}-${endPage}]: ${message}`,
                'INVALID_PDF',
                { cause: error },
            );
        }
        if (maxBytes != null && sliced.byteLength > maxBytes) {
            throw new PdfPageWindowError(
                `PDF slice [${startPage}-${endPage}] (${sliced.byteLength} bytes) exceeds maximum allowed size of ${maxBytes} bytes`,
                'OVERSIZED_SLICE',
                { ByteLength: sliced.byteLength },
            );
        }
        return sliced;
    }
}

/** Maximum nested `/FlateDecode` filter layers expanded during pre-flight stream inspection. */
const MAX_OBJSTM_FLATE_LAYERS = 4; // Bounds chained [/FlateDecode /FlateDecode ...] inspection in linear time

/**
 * Decodes PDF name `#XX` hex escapes (e.g. `/Obj#53tm` -> `/ObjStm`) inside a small dictionary slice.
 */
function decodePdfNameEscapes(text: string): string {
    return text.replace(/#([0-9a-fA-F]{2})/g, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

/**
 * Single-pass O(N) pre-scan over PDF streams that checks `/ObjStm` and `/XRef` object/xref streams
 * (which `pdf-lib` decodes synchronously during `PDFDocument.load`). Bounds cumulative inflated
 * bytes via `zlib.inflateSync(..., { maxOutputLength })` and handles hex-escaped names, nested
 * `<< ... >>` dictionaries, and chained `/FlateDecode` layers so small crafted PDFs cannot
 * exhaust heap memory or cause O(N^2) scanning.
 */
function assertSafeObjectStreams(raw: Uint8Array): void {
    const buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    let remainingBudget = MAX_PDF_OBJSTM_INFLATED_BYTES;
    let searchFrom = 0;

    while (searchFrom < buf.byteLength) {
        const streamKwIdx = buf.indexOf('stream', searchFrom);
        if (streamKwIdx === -1) {
            break;
        }
        // Reject 'endstream' matches (preceded by 'end') or embedded identifiers.
        if (streamKwIdx >= 3 && buf[streamKwIdx - 3] === 0x65 && buf[streamKwIdx - 2] === 0x6e && buf[streamKwIdx - 1] === 0x64) {
            searchFrom = streamKwIdx + 6;
            continue;
        }
        let dataStart = streamKwIdx + 6;
        if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) {
            dataStart += 2;
        } else if (buf[dataStart] === 0x0a || buf[dataStart] === 0x0d) {
            dataStart += 1;
        } else {
            searchFrom = streamKwIdx + 6;
            continue;
        }
        const endStreamIdx = buf.indexOf('endstream', dataStart);
        if (endStreamIdx === -1) {
            break;
        }
        searchFrom = endStreamIdx + 9;

        // Inspect only a bounded window immediately before `stream` (O(1) per stream -> O(N) total).
        const dictWindowStart = Math.max(0, streamKwIdx - OBJSTM_DICT_WINDOW_BYTES);
        const dictSlice = buf.subarray(dictWindowStart, streamKwIdx);
        const rawDictText = decodePdfNameEscapes(dictSlice.toString('latin1'));
        // Find the last balanced `<< ... >>` dictionary immediately preceding `stream`.
        const lastClose = rawDictText.lastIndexOf('>>');
        if (lastClose === -1) {
            continue;
        }
        let depth = 0;
        let dictOpen = -1;
        for (let i = lastClose; i >= 1; i--) {
            if (rawDictText.charCodeAt(i - 1) === 0x3e && rawDictText.charCodeAt(i) === 0x3e) {
                depth++;
                i--;
            } else if (rawDictText.charCodeAt(i - 1) === 0x3c && rawDictText.charCodeAt(i) === 0x3c) {
                depth--;
                if (depth === 0) {
                    dictOpen = i - 1;
                    break;
                }
                i--;
            }
        }
        const dictText = dictOpen >= 0 ? rawDictText.slice(dictOpen, lastClose + 2) : rawDictText.slice(0, lastClose + 2);
        const isObjectOrXrefStream = /\/(?:ObjStm|XRef)\b/.test(dictText);
        if (!isObjectOrXrefStream) {
            continue;
        }

        let dataEnd = endStreamIdx;
        if (dataEnd > dataStart && buf[dataEnd - 1] === 0x0a) {
            dataEnd -= 1;
        }
        if (dataEnd > dataStart && buf[dataEnd - 1] === 0x0d) {
            dataEnd -= 1;
        }
        const streamSlice = buf.subarray(dataStart, dataEnd);
        if (streamSlice.byteLength === 0) {
            continue;
        }

        const hasNonFlateExpandableFilter = /\/(?:LZWDecode|RunLengthDecode|ASCII85Decode|ASCIIHexDecode)\b/.test(dictText);
        const flateMatches = dictText.match(/\/FlateDecode\b/g)?.length ?? 0;
        if (flateMatches > MAX_OBJSTM_FLATE_LAYERS || (hasNonFlateExpandableFilter && flateMatches > 0)) {
            throw new PdfPageWindowError(
                'PDF object/xref stream uses unsupported chained compression filters',
                'INVALID_PDF',
            );
        }

        const isFlate = flateMatches > 0 || streamSlice[0] === 0x78;
        if (isFlate) {
            let current: Uint8Array = streamSlice;
            const layers = Math.max(1, flateMatches);
            for (let layer = 0; layer < layers; layer++) {
                try {
                    const inflated = inflateSync(current, { maxOutputLength: Math.max(1, remainingBudget) });
                    remainingBudget -= inflated.byteLength;
                    current = inflated;
                } catch (error: unknown) {
                    const code = (error as { code?: string } | null)?.code;
                    const msg = error instanceof Error ? error.message : String(error);
                    if (code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|Cannot create a Buffer larger than/i.test(msg)) {
                        throw new PdfPageWindowError(
                            `PDF object/xref streams exceed maximum decompressed size of ${MAX_PDF_OBJSTM_INFLATED_BYTES} bytes`,
                            'INVALID_PDF',
                            { cause: error },
                        );
                    }
                    break;
                }
                if (remainingBudget < 0) {
                    throw new PdfPageWindowError(
                        `PDF object/xref streams exceed maximum decompressed size of ${MAX_PDF_OBJSTM_INFLATED_BYTES} bytes`,
                        'INVALID_PDF',
                    );
                }
            }
        } else {
            remainingBudget -= streamSlice.byteLength;
        }
        if (remainingBudget < 0) {
            throw new PdfPageWindowError(
                `PDF object/xref streams exceed maximum decompressed size of ${MAX_PDF_OBJSTM_INFLATED_BYTES} bytes`,
                'INVALID_PDF',
            );
        }
    }
}

function toUint8Array(bytes: Uint8Array | Buffer): Uint8Array {
    if (bytes instanceof Uint8Array && !Buffer.isBuffer(bytes)) {
        return bytes;
    }
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function positiveInt(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}
