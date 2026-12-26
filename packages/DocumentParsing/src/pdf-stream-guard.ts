/**
 * @fileoverview Single-pass O(N) pre-parse safety guard over indirect PDF stream objects that
 * inspects `/ObjStm` and `/XRef` streams before `pdf-lib` decodes them during `PDFDocument.load`.
 *
 * @module @memberjunction/document-parsing
 */

import { inflateSync } from 'node:zlib';

/** Maximum recursive nesting depth accepted while scanning PDF stream header dictionaries. */
const MAX_PDF_DICT_NESTING_DEPTH = 64; // Bounds recursive PDF dictionary and array nesting during pre-flight stream inspection

type PdfStreamFilterKind = 'none' | 'flate' | 'unsupported';

interface ParsedStreamDictSuccess {
    readonly Valid: true;
    readonly End: number;
    readonly IsObjectOrXref: boolean;
    readonly HasIndirectType: boolean;
    readonly DirectLength: number | null;
    readonly Filter: PdfStreamFilterKind;
}

interface ParsedStreamDictFailure {
    readonly Valid: false;
    readonly ResumeAt: number;
}

type ParsedStreamDictResult = ParsedStreamDictSuccess | ParsedStreamDictFailure;

interface SkippedPdfValue {
    readonly End: number;
    readonly Kind: 'name' | 'number' | 'ref' | 'array' | 'dict' | 'null' | 'other';
    readonly Name?: string;
    readonly NumValue?: number;
}

/** Factory used by {@link AssertSafeObjectStreams} to raise caller-typed invalid-PDF errors. */
export type InvalidPdfErrorFactory = (message: string, cause?: unknown) => Error;

/**
 * Single-pass O(N) pre-parse safety guard over indirect PDF stream objects that inspects `/ObjStm`
 * and `/XRef` streams (which `pdf-lib` decodes during `PDFDocument.load`). Bounds cumulative
 * inflated bytes via `zlib.inflateSync(..., { maxOutputLength })`, parses each stream's own
 * dictionary boundaries cleanly (preventing cross-object bleed and nested-dictionary confusion),
 * follows direct `/Length` entries, matches `pdf-lib`'s `stream` keyword variants, and fails closed
 * on indirect `/Type` or `/Filter`, unsupported expanding filters, or corrupt Flate streams.
 */
export function AssertSafeObjectStreams(
    raw: Uint8Array,
    maxInflatedBytes: number,
    createInvalidError: InvalidPdfErrorFactory,
): void {
    const buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    const len = buf.byteLength;
    let remainingBudget = maxInflatedBytes;
    let pos = 0;
    let headerFloor = 0;

    while (pos < len) {
        const objIdx = buf.indexOf('obj', pos);
        if (objIdx === -1) {
            break;
        }
        if (findLineCommentBefore(buf, objIdx, headerFloor) !== -1) {
            let lineEnd = objIdx + 3;
            while (lineEnd < len && buf[lineEnd] !== 0x0a && buf[lineEnd] !== 0x0d) {
                lineEnd++;
            }
            pos = lineEnd;
            continue;
        }
        if (!hasPrecedingIndirectObjectHeader(buf, objIdx, headerFloor)) {
            pos = objIdx + 3;
            continue;
        }

        const valStart = skipPdfWhitespaceAndComments(buf, objIdx + 3);
        if (valStart + 1 < len && buf[valStart] === 0x3c && buf[valStart + 1] === 0x3c) {
            const dict = parseStreamDictionary(buf, valStart);
            if ('ResumeAt' in dict) {
                pos = Math.max(objIdx + 3, dict.ResumeAt);
                headerFloor = objIdx + 3;
                continue;
            }
            const afterDict = skipPdfWhitespaceAndComments(buf, dict.End);
            const dataStart = matchStreamKeyword(buf, afterDict);
            if (dataStart !== -1) {
                const { BodyEnd, NextPos } = findStreamBodyEnd(buf, dataStart, dict.DirectLength);
                remainingBudget = validateObjectOrXrefStream(
                    dict,
                    buf.subarray(dataStart, BodyEnd),
                    remainingBudget,
                    maxInflatedBytes,
                    createInvalidError,
                );
                pos = NextPos;
                headerFloor = NextPos;
                continue;
            }
            pos = dict.End;
            headerFloor = dict.End;
            continue;
        }
        if (valStart < len && buf[valStart] === 0x28) {
            const strEnd = skipPdfLiteralString(buf, valStart);
            if (strEnd !== -1) {
                pos = strEnd;
                headerFloor = strEnd;
                continue;
            }
        } else if (valStart < len && buf[valStart] === 0x5b) {
            const arr = skipPdfValue(buf, valStart, 0);
            if (arr.End !== -1) {
                pos = arr.End;
                headerFloor = arr.End;
                continue;
            }
        }
        pos = objIdx + 3;
        headerFloor = objIdx + 3;
    }
}

/** Decodes PDF name `#XX` hex escapes (e.g. `/Obj#53tm` -> `/ObjStm`) when `#` is present. */
function decodePdfNameEscapes(text: string): string {
    if (!text.includes('#')) {
        return text;
    }
    return text.replace(/#([0-9a-fA-F]{2})/g, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function isPdfWhitespace(byte: number): boolean {
    return byte === 0x00 || byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d || byte === 0x20;
}

function isPdfDelimiter(byte: number): boolean {
    return (
        byte === 0x28 || // '('
        byte === 0x29 || // ')'
        byte === 0x3c || // '<'
        byte === 0x3e || // '>'
        byte === 0x5b || // '['
        byte === 0x5d || // ']'
        byte === 0x7b || // '{'
        byte === 0x7d || // '}'
        byte === 0x2f || // '/'
        byte === 0x25 // '%'
    );
}

function isPdfDigit(byte: number): boolean {
    return byte >= 0x30 && byte <= 0x39;
}

function isPdfNumericStart(byte: number): boolean {
    return isPdfDigit(byte) || byte === 0x2b || byte === 0x2d || byte === 0x2e;
}

function skipPdfWhitespaceAndComments(buf: Buffer, pos: number): number {
    const len = buf.byteLength;
    let p = pos;
    while (p < len) {
        while (p < len && isPdfWhitespace(buf[p])) {
            p++;
        }
        if (p < len && buf[p] === 0x25) {
            p++;
            while (p < len && buf[p] !== 0x0a && buf[p] !== 0x0d) {
                p++;
            }
            continue;
        }
        break;
    }
    return p;
}

/** Returns the index of `%` earlier on the same line as `pos` (down to `floor`), or `-1` if none. */
function findLineCommentBefore(buf: Buffer, pos: number, floor: number): number {
    let lineStart = pos;
    while (lineStart > floor && buf[lineStart - 1] !== 0x0a && buf[lineStart - 1] !== 0x0d) {
        lineStart--;
    }
    for (let j = lineStart; j < pos; j++) {
        if (buf[j] === 0x25) {
            return j;
        }
    }
    return -1;
}

function skipPdfWhitespaceAndCommentsBackward(buf: Buffer, pos: number, floor: number): number {
    let p = pos;
    while (p >= floor) {
        let sawEol = false;
        while (p >= floor && isPdfWhitespace(buf[p])) {
            if (buf[p] === 0x0a || buf[p] === 0x0d) {
                sawEol = true;
            }
            p--;
        }
        if (p < floor || !sawEol) {
            return p;
        }
        const commentIdx = findLineCommentBefore(buf, p + 1, floor);
        if (commentIdx === -1) {
            return p;
        }
        p = commentIdx - 1;
    }
    return p;
}

/**
 * Checks whether `obj` at `objIdx` terminates a `<objectNum> <genNum> obj` indirect object header
 * (matching `pdf-lib`'s `PDFParser.parseIndirectObjectHeader`).
 */
function hasPrecedingIndirectObjectHeader(buf: Buffer, objIdx: number, floor: number): boolean {
    if (objIdx >= 3 && buf[objIdx - 3] === 0x65 && buf[objIdx - 2] === 0x6e && buf[objIdx - 1] === 0x64) {
        return false; // 'endobj'
    }
    const genEnd = skipPdfWhitespaceAndCommentsBackward(buf, objIdx - 1, floor);
    if (genEnd < floor || !isPdfDigit(buf[genEnd])) {
        return false;
    }
    let genStart = genEnd;
    while (genStart > floor && isPdfDigit(buf[genStart - 1])) {
        genStart--;
    }
    if (findLineCommentBefore(buf, genStart, floor) !== -1) {
        return false;
    }
    const numEnd = skipPdfWhitespaceAndCommentsBackward(buf, genStart - 1, floor);
    // Object number and generation number must be separated by at least one whitespace/comment byte.
    if (numEnd >= genStart - 1 || numEnd < floor || !isPdfDigit(buf[numEnd])) {
        return false;
    }
    let numStart = numEnd;
    while (numStart > floor && isPdfDigit(buf[numStart - 1])) {
        numStart--;
    }
    return findLineCommentBefore(buf, numStart, floor) === -1;
}

function readPdfName(buf: Buffer, pos: number): { readonly Name: string; readonly End: number } {
    const len = buf.byteLength;
    let end = pos + 1;
    while (end < len && !isPdfWhitespace(buf[end]) && !isPdfDelimiter(buf[end])) {
        end++;
    }
    const raw = buf.subarray(pos + 1, end).toString('latin1');
    return { Name: decodePdfNameEscapes(raw), End: end };
}

function skipPdfLiteralString(buf: Buffer, pos: number): number {
    const len = buf.byteLength;
    let nesting = 0;
    let escaped = false;
    for (let p = pos; p < len; p++) {
        const byte = buf[p];
        if (!escaped) {
            if (byte === 0x28) {
                nesting++;
            } else if (byte === 0x29) {
                nesting--;
                if (nesting === 0) {
                    return p + 1;
                }
            }
        }
        if (byte === 0x5c) {
            escaped = !escaped;
        } else if (escaped) {
            escaped = false;
        }
    }
    return -1;
}

function skipPdfHexString(buf: Buffer, pos: number): number {
    const closeIdx = buf.indexOf(0x3e, pos + 1);
    return closeIdx === -1 ? -1 : closeIdx + 1;
}

function readRawPdfNumber(buf: Buffer, pos: number): { readonly End: number; readonly Value: number } {
    const len = buf.byteLength;
    let p = pos;
    while (p < len && isPdfNumericStart(buf[p])) {
        const byte = buf[p];
        p++;
        if (byte === 0x2e) {
            break;
        }
    }
    while (p < len && isPdfDigit(buf[p])) {
        p++;
    }
    if (p === pos) {
        return { End: -1, Value: Number.NaN };
    }
    const value = Number(buf.subarray(pos, p).toString('latin1'));
    return Number.isFinite(value) ? { End: p, Value: value } : { End: -1, Value: Number.NaN };
}

function readPdfNumberOrRef(buf: Buffer, pos: number): SkippedPdfValue {
    const first = readRawPdfNumber(buf, pos);
    if (first.End === -1) {
        return { End: -1, Kind: 'other' };
    }
    const afterFirst = skipPdfWhitespaceAndComments(buf, first.End);
    if (afterFirst < buf.byteLength && isPdfDigit(buf[afterFirst])) {
        const second = readRawPdfNumber(buf, afterFirst);
        if (second.End !== -1) {
            const afterSecond = skipPdfWhitespaceAndComments(buf, second.End);
            if (afterSecond < buf.byteLength && buf[afterSecond] === 0x52) {
                return { End: afterSecond + 1, Kind: 'ref' };
            }
        }
    }
    return { End: first.End, Kind: 'number', NumValue: first.Value };
}

function matchAsciiKeyword(buf: Buffer, pos: number, keyword: string): boolean {
    if (pos + keyword.length > buf.byteLength) {
        return false;
    }
    for (let i = 0; i < keyword.length; i++) {
        if (buf[pos + i] !== keyword.charCodeAt(i)) {
            return false;
        }
    }
    return true;
}

function skipPdfValue(buf: Buffer, pos: number, depth: number): SkippedPdfValue {
    if (depth > MAX_PDF_DICT_NESTING_DEPTH) {
        return { End: -1, Kind: 'other' };
    }
    const p = skipPdfWhitespaceAndComments(buf, pos);
    const len = buf.byteLength;
    if (p >= len) {
        return { End: -1, Kind: 'other' };
    }
    const byte = buf[p];
    if (byte === 0x2f) {
        const { Name, End } = readPdfName(buf, p);
        return { End, Kind: 'name', Name };
    }
    if (byte === 0x28) {
        return { End: skipPdfLiteralString(buf, p), Kind: 'other' };
    }
    if (byte === 0x3c) {
        if (p + 1 < len && buf[p + 1] === 0x3c) {
            return skipNestedPdfDict(buf, p, depth + 1);
        }
        return { End: skipPdfHexString(buf, p), Kind: 'other' };
    }
    if (byte === 0x5b) {
        return skipPdfArray(buf, p, depth + 1);
    }
    if (isPdfNumericStart(byte)) {
        return readPdfNumberOrRef(buf, p);
    }
    if (matchAsciiKeyword(buf, p, 'true')) {
        return { End: p + 4, Kind: 'other' };
    }
    if (matchAsciiKeyword(buf, p, 'false')) {
        return { End: p + 5, Kind: 'other' };
    }
    if (matchAsciiKeyword(buf, p, 'null')) {
        return { End: p + 4, Kind: 'null' };
    }
    return { End: -1, Kind: 'other' };
}

function skipPdfArray(buf: Buffer, pos: number, depth: number): SkippedPdfValue {
    let p = skipPdfWhitespaceAndComments(buf, pos + 1);
    const len = buf.byteLength;
    while (p < len && buf[p] !== 0x5d) {
        const item = skipPdfValue(buf, p, depth);
        if (item.End === -1) {
            return { End: -1, Kind: 'array' };
        }
        p = skipPdfWhitespaceAndComments(buf, item.End);
    }
    return p < len && buf[p] === 0x5d ? { End: p + 1, Kind: 'array' } : { End: -1, Kind: 'array' };
}

function skipNestedPdfDict(buf: Buffer, pos: number, depth: number): SkippedPdfValue {
    let p = skipPdfWhitespaceAndComments(buf, pos + 2);
    const len = buf.byteLength;
    while (p < len) {
        if (p + 1 < len && buf[p] === 0x3e && buf[p + 1] === 0x3e) {
            return { End: p + 2, Kind: 'dict' };
        }
        if (buf[p] !== 0x2f) {
            return { End: -1, Kind: 'dict' };
        }
        const key = readPdfName(buf, p);
        const val = skipPdfValue(buf, key.End, depth);
        if (val.End === -1) {
            return { End: -1, Kind: 'dict' };
        }
        p = skipPdfWhitespaceAndComments(buf, val.End);
    }
    return { End: -1, Kind: 'dict' };
}

function isAllowedFlateFilterName(name: string): boolean {
    return name === 'FlateDecode' || name === 'Fl';
}

function parseFilterArray(buf: Buffer, pos: number): { readonly End: number; readonly Filter: PdfStreamFilterKind } {
    let p = skipPdfWhitespaceAndComments(buf, pos + 1);
    const len = buf.byteLength;
    let elementCount = 0;
    let filter: PdfStreamFilterKind = 'none';
    while (p < len && buf[p] !== 0x5d) {
        const item = skipPdfValue(buf, p, 1);
        if (item.End === -1) {
            return { End: -1, Filter: 'unsupported' };
        }
        elementCount++;
        if (elementCount === 1 && item.Kind === 'name' && item.Name != null && isAllowedFlateFilterName(item.Name)) {
            filter = 'flate';
        } else {
            filter = 'unsupported';
        }
        p = skipPdfWhitespaceAndComments(buf, item.End);
    }
    if (p >= len || buf[p] !== 0x5d) {
        return { End: -1, Filter: 'unsupported' };
    }
    return { End: p + 1, Filter: filter };
}

function mergeFilterKind(current: PdfStreamFilterKind, incoming: PdfStreamFilterKind): PdfStreamFilterKind {
    // Reject conservatively if any /Filter entry in a dictionary is unsupported/indirect.
    return current === 'unsupported' || incoming === 'unsupported' ? 'unsupported' : incoming;
}

/**
 * Parses a single top-level PDF dictionary starting at `<<` (`startIdx`) and extracts only this
 * dictionary's own `/Type`, `/Length`, and `/Filter` entries so earlier objects or nested
 * dictionaries (e.g. `/DecodeParms << ... >>`) never bleed across boundaries.
 */
function parseStreamDictionary(buf: Buffer, startIdx: number): ParsedStreamDictResult {
    const len = buf.byteLength;
    let p = skipPdfWhitespaceAndComments(buf, startIdx + 2);
    let isObjectOrXref = false;
    let hasIndirectType = false;
    let directLength: number | null = null;
    let filter: PdfStreamFilterKind = 'none';

    while (p < len) {
        if (p + 1 < len && buf[p] === 0x3e && buf[p + 1] === 0x3e) {
            return {
                Valid: true,
                End: p + 2,
                IsObjectOrXref: isObjectOrXref,
                HasIndirectType: hasIndirectType,
                DirectLength: directLength,
                Filter: filter,
            };
        }
        if (buf[p] !== 0x2f) {
            return { Valid: false, ResumeAt: Math.max(startIdx + 2, p + 1) };
        }
        const key = readPdfName(buf, p);
        const valPos = skipPdfWhitespaceAndComments(buf, key.End);
        if (valPos >= len) {
            return { Valid: false, ResumeAt: len };
        }

        if (key.Name === 'Filter' && buf[valPos] === 0x5b) {
            const arr = parseFilterArray(buf, valPos);
            if (arr.End === -1) {
                return { Valid: false, ResumeAt: Math.max(startIdx + 2, valPos + 1) };
            }
            filter = mergeFilterKind(filter, arr.Filter);
            p = skipPdfWhitespaceAndComments(buf, arr.End);
            continue;
        }

        const val = skipPdfValue(buf, valPos, 0);
        if (val.End === -1) {
            return { Valid: false, ResumeAt: Math.max(startIdx + 2, valPos + 1) };
        }
        if (key.Name === 'Type') {
            if (val.Kind === 'name' && (val.Name === 'ObjStm' || val.Name === 'XRef')) {
                isObjectOrXref = true;
            } else if (val.Kind === 'ref') {
                hasIndirectType = true;
            }
        } else if (key.Name === 'Length') {
            directLength =
                val.Kind === 'number' && val.NumValue != null && Number.isInteger(val.NumValue) && val.NumValue >= 0
                    ? val.NumValue
                    : null;
        } else if (key.Name === 'Filter') {
            if (val.Kind === 'name' && val.Name != null && isAllowedFlateFilterName(val.Name)) {
                filter = mergeFilterKind(filter, 'flate');
            } else if (val.Kind === 'null') {
                filter = mergeFilterKind(filter, 'none');
            } else {
                filter = 'unsupported';
            }
        }
        p = skipPdfWhitespaceAndComments(buf, val.End);
    }
    return { Valid: false, ResumeAt: len };
}

/**
 * Matches `pdf-lib`'s `stream` keyword forms (`stream \r\n`, `stream\r\n`, `stream\r`, `stream\n`,
 * and bare `stream` with no EOL) and returns the byte offset where stream data begins, or `-1`.
 */
function matchStreamKeyword(buf: Buffer, pos: number): number {
    if (!matchAsciiKeyword(buf, pos, 'stream')) {
        return -1;
    }
    const afterKw = pos + 6;
    if (buf[afterKw] === 0x20 && buf[afterKw + 1] === 0x0d && buf[afterKw + 2] === 0x0a) {
        return afterKw + 3; // pdf-lib Keywords.streamEOF1
    }
    if (buf[afterKw] === 0x0d && buf[afterKw + 1] === 0x0a) {
        return afterKw + 2; // pdf-lib Keywords.streamEOF2
    }
    if (buf[afterKw] === 0x0d || buf[afterKw] === 0x0a) {
        return afterKw + 1; // pdf-lib Keywords.streamEOF3 / streamEOF4
    }
    return afterKw; // pdf-lib bare Keywords.stream (no EOL)
}

/**
 * Locates the stream body end matching `pdf-lib`'s `PDFObjectParser.parseDictOrStream`:
 * uses direct integer `/Length` when `endstream` follows at `dataStart + directLength`,
 * otherwise falls back to nesting-aware `endstream` search.
 */
function findStreamBodyEnd(
    buf: Buffer,
    dataStart: number,
    directLength: number | null,
): { readonly BodyEnd: number; readonly NextPos: number } {
    const len = buf.byteLength;
    if (directLength !== null && dataStart + directLength <= len) {
        const candidateEnd = dataStart + directLength;
        const afterWs = skipPdfWhitespaceAndComments(buf, candidateEnd);
        if (matchAsciiKeyword(buf, afterWs, 'endstream')) {
            return { BodyEnd: candidateEnd, NextPos: afterWs + 9 };
        }
    }
    let nesting = 1;
    let cur = dataStart;
    while (cur < len) {
        const idx = buf.indexOf('stream', cur);
        if (idx === -1) {
            return { BodyEnd: len, NextPos: len };
        }
        const isEndStream =
            idx >= dataStart + 3 && buf[idx - 3] === 0x65 && buf[idx - 2] === 0x6e && buf[idx - 1] === 0x64;
        if (isEndStream) {
            nesting--;
            if (nesting === 0) {
                let bodyEnd = idx - 3;
                if (bodyEnd >= dataStart + 2 && buf[bodyEnd - 2] === 0x0d && buf[bodyEnd - 1] === 0x0a) {
                    bodyEnd -= 2;
                } else if (bodyEnd >= dataStart + 1 && (buf[bodyEnd - 1] === 0x0d || buf[bodyEnd - 1] === 0x0a)) {
                    bodyEnd -= 1;
                }
                return { BodyEnd: bodyEnd, NextPos: idx + 6 };
            }
        } else {
            nesting++;
        }
        cur = idx + 6;
    }
    return { BodyEnd: len, NextPos: len };
}

function validateObjectOrXrefStream(
    dict: ParsedStreamDictSuccess,
    streamSlice: Buffer,
    remainingBudget: number,
    maxInflatedBytes: number,
    createInvalidError: InvalidPdfErrorFactory,
): number {
    if (dict.HasIndirectType) {
        throw createInvalidError('PDF stream dictionary uses unsupported indirect /Type reference');
    }
    if (!dict.IsObjectOrXref) {
        return remainingBudget;
    }
    if (dict.Filter === 'unsupported') {
        throw createInvalidError('PDF object/xref stream uses unsupported or indirect compression filter');
    }
    if (streamSlice.byteLength === 0) {
        return remainingBudget;
    }
    let updatedBudget = remainingBudget;
    if (dict.Filter === 'flate') {
        if (updatedBudget <= 0) {
            throw createInvalidError(
                `PDF object/xref streams exceed maximum decompressed size of ${maxInflatedBytes} bytes`,
            );
        }
        try {
            const inflated = inflateSync(streamSlice, { maxOutputLength: updatedBudget });
            updatedBudget -= inflated.byteLength;
        } catch (error: unknown) {
            const code = (error as { code?: string } | null)?.code;
            const msg = error instanceof Error ? error.message : String(error);
            if (code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|Cannot create a Buffer larger than/i.test(msg)) {
                throw createInvalidError(
                    `PDF object/xref streams exceed maximum decompressed size of ${maxInflatedBytes} bytes`,
                    error,
                );
            }
            throw createInvalidError(`PDF object/xref stream failed Flate decompression: ${msg}`, error);
        }
    } else {
        updatedBudget -= streamSlice.byteLength;
    }
    if (updatedBudget < 0) {
        throw createInvalidError(
            `PDF object/xref streams exceed maximum decompressed size of ${maxInflatedBytes} bytes`,
        );
    }
    return updatedBudget;
}
