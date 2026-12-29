import type { OfficeFileFormat } from './office-round-trip-types.js';

/** Canonical ZIP safety limits shared across all Office/ODF archive adapters and bulk Library transfer. */
export interface OfficeZipLimits {
    /** Maximum compressed ZIP archive byte length. */
    MaxCompressedBytes: number;
    /** Maximum number of central-directory entries permitted in one archive. */
    MaxEntries: number;
    /** Maximum uncompressed byte size for any single entry. */
    MaxSingleEntryBytes: number;
    /** Maximum cumulative uncompressed byte size across the entire archive. */
    MaxTotalUncompressedBytes: number;
    /** Maximum decompression ratio (`uncompressed / max(compressed, 1024)`) guarding against zip bombs. */
    MaxCompressionRatio: number;
    /** Minimum uncompressed byte allowance floor before `MaxCompressionRatio` rejects small/sparse entries. */
    MinExpansionAllowanceBytes: number;
    /**
     * Optional minimum compressed entry size (bytes) at or above which a declared uncompressed size
     * within `MaxSingleEntryBytes` is accepted even when `uncompressed > compressed * MaxCompressionRatio`
     * (e.g. `64 * 1024` matching legacy Office archive extraction for large compressible BMP/XML parts
     * while still bounding cumulative archive size and rejecting small zip bombs).
     * Ignored when `StrictHeaderValidation` is `true`.
     */
    MinCompressedBytesForDeclaredSizeAllowance?: number;
    /**
     * When `true`, rejects duplicate normalized entry names (checked before inflation and before map insert).
     * Defaults to `false` to preserve existing Office/ODF extraction behavior.
     */
    RejectDuplicateNames?: boolean;
    /**
     * When `true`, enforces strict PKZIP header parity between local and central headers, rejects
     * encrypted entries, overlapping byte ranges, recursive archives, directory path traversals,
     * and declared-size exemptions. Defaults to `false` for existing Office/ODF callers.
     */
    StrictHeaderValidation?: boolean;
    /**
     * When `true`, rejects OPC part-name alias collisions (case-insensitive / percent-decoded normalized paths)
     * in addition to exact normalized duplicate names. Defaults to `false`.
     */
    OpcCanonicalDuplicateCheck?: boolean;
}

/** Default safety bounds balancing real-world rich Office decks/docs against zip-bomb attacks. */
export const DEFAULT_OFFICE_ZIP_LIMITS: Readonly<OfficeZipLimits> = {
    MaxCompressedBytes: 50 * 1024 * 1024, // 50 MiB ceiling for uploaded Office/ODF archives
    MaxEntries: 1024, // Rich .pptx/.docx files with charts/media rarely exceed ~400 parts; 1024 allows large decks safely
    MaxSingleEntryBytes: 24 * 1024 * 1024, // 24 MiB single XML/media part ceiling
    MaxTotalUncompressedBytes: 96 * 1024 * 1024, // 96 MiB cumulative uncompressed heap ceiling
    MaxCompressionRatio: 150, // 150:1 ratio catches bomb payloads while permitting sparse XML sheets
    MinExpansionAllowanceBytes: 1024 * 1024, // 1 MiB minimum allowance floor before compression-ratio check triggers
};

const ZIP_LFH_SIG = 0x04034b50;
const ZIP_CD_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_DD_SIG = 0x08074b50; // Optional PKZIP data descriptor signature (APPNOTE 4.3.9)
const MAX_EOCD_SEARCH_BYTES = 65557; // ZIP spec: 22-byte EOCD + up to 65,535-byte comment field

const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** Represents a single entry in a PKZIP archive, with optional uncompressed (`STORE`) flag for ODF `mimetype`. */
export interface OfficeZipEntry {
    /** Archive-relative POSIX path (e.g. `'word/document.xml'`). */
    Name: string;
    /** Raw uncompressed entry payload bytes. */
    Data: Uint8Array;
    /** When `true`, writes entry with compression method `0` (`STORE`), required for ODF `mimetype`. */
    StoreUncompressed?: boolean;
}

/**
 * Validates and normalizes an archive-relative or folder-relative POSIX path.
 * Rejects empty paths, absolute paths, `..` traversal segments, null bytes, Windows drive prefixes,
 * and prototype-pollution path segments (`__proto__`, `constructor`, `prototype`).
 */
export function NormalizeSafeArchivePath(rawPath: string): string {
    if (typeof rawPath !== 'string') {
        throw new Error('Archive entry path must be a string.');
    }
    if (rawPath.includes('\0')) {
        throw new Error(`Invalid archive entry path containing null byte.`);
    }
    const slashed = rawPath.replace(/\\/g, '/').trim();
    if (!slashed) {
        throw new Error('Archive entry path must not be empty.');
    }
    if (slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) {
        throw new Error(`Absolute archive path rejected: '${rawPath}'.`);
    }
    const segments = slashed.split('/');
    const safeSegments: string[] = [];
    for (const seg of segments) {
        if (!seg || seg === '.') {
            continue;
        }
        if (seg === '..') {
            throw new Error(`Path traversal segment ('..') rejected in archive path: '${rawPath}'.`);
        }
        if (FORBIDDEN_OBJECT_KEYS.has(seg)) {
            throw new Error(`Forbidden prototype-pollution segment ('${seg}') rejected in archive path: '${rawPath}'.`);
        }
        safeSegments.push(seg);
    }
    if (safeSegments.length === 0) {
        throw new Error(`Archive entry path resolved to empty: '${rawPath}'.`);
    }
    return safeSegments.join('/');
}

/** Returns `true` when `key` is safe to assign on a plain JS dictionary object. */
export function IsSafeDictionaryKey(key: string): boolean {
    return typeof key === 'string' && key.length > 0 && !FORBIDDEN_OBJECT_KEYS.has(key);
}

/** Sanitizes a single display name into a filesystem- and ZIP-safe filename stem. */
export function SanitizeArchiveSegmentName(rawName: string, fallback = 'Untitled'): string {
    const cleaned = String(rawName ?? '')
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .replace(/[<>:"/\\|?*]+/g, ' ')
        .replace(/\.\.+/g, '.')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[.\s]+|[.\s]+$/g, '');
    if (!cleaned || FORBIDDEN_OBJECT_KEYS.has(cleaned)) {
        return fallback;
    }
    return cleaned.slice(0, 120);
}

/** Escapes XML predefined entities and strips illegal XML 1.0 control characters. */
export function EscapeOfficeXml(raw: string): string {
    const cleaned = String(raw ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
    return cleaned
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

/**
 * Strips XML/HTML tags using a single-pass O(n) character state machine (`inTag` boolean)
 * instead of multi-character regexes, preventing nested-tag sanitization bypasses (CodeQL).
 */
export function StripXmlTagsLinear(xml: string, separator = ''): string {
    if (!xml) {
        return '';
    }
    let out = '';
    let inTag = false;
    for (let i = 0; i < xml.length; i++) {
        const ch = xml[i];
        if (ch === '<') {
            inTag = true;
            continue;
        }
        if (ch === '>') {
            if (inTag && separator) {
                out += separator;
            }
            inTag = false;
            continue;
        }
        if (!inTag) {
            out += ch;
        }
    }
    return out;
}

/**
 * Escapes Markdown table cell text cleanly: escapes backslashes BEFORE pipes so literal
 * backslashes cannot turn an escaped pipe back into an unescaped cell delimiter (CodeQL).
 */
export function EscapeMarkdownTableCell(raw: string): string {
    return String(raw ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

/** Linear-time XML entity decoder handling predefined, decimal, and hex numeric character references. */
export function DecodeOfficeXml(input: string): string {
    if (!input || !input.includes('&')) {
        return input;
    }
    let out = '';
    let i = 0;
    while (i < input.length) {
        const amp = input.indexOf('&', i);
        if (amp < 0) {
            out += input.slice(i);
            break;
        }
        out += input.slice(i, amp);
        const semi = input.indexOf(';', amp + 1);
        if (semi < 0 || semi - amp > 12) {
            out += '&';
            i = amp + 1;
            continue;
        }
        const entity = input.slice(amp + 1, semi);
        out += decodeSingleXmlEntity(entity);
        i = semi + 1;
    }
    return out;
}

function decodeSingleXmlEntity(entity: string): string {
    switch (entity) {
        case 'amp':
            return '&';
        case 'lt':
            return '<';
        case 'gt':
            return '>';
        case 'quot':
            return '"';
        case 'apos':
            return "'";
        default:
            return decodeNumericXmlEntity(entity);
    }
}

function decodeNumericXmlEntity(entity: string): string {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
        const cp = Number.parseInt(entity.slice(2), 16);
        return isValidXmlCodePoint(cp) ? String.fromCodePoint(cp) : '';
    }
    if (entity.startsWith('#')) {
        const cp = Number.parseInt(entity.slice(1), 10);
        return isValidXmlCodePoint(cp) ? String.fromCodePoint(cp) : '';
    }
    return `&${entity};`;
}

function isValidXmlCodePoint(cp: number): boolean {
    if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) {
        return false;
    }
    return !(cp < 0x20 && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d) && cp !== 0xfffe && cp !== 0xffff;
}

/** Reads an XML attribute value from an opening tag slice without backtracking regexes. */
export function ReadOfficeXmlAttr(tagSlice: string, attrName: string): string {
    const doublePrefix = `${attrName}="`;
    const dIdx = findAttrBoundary(tagSlice, doublePrefix);
    if (dIdx >= 0) {
        const start = dIdx + doublePrefix.length;
        const end = tagSlice.indexOf('"', start);
        if (end >= start) {
            return DecodeOfficeXml(tagSlice.slice(start, end));
        }
    }
    const singlePrefix = `${attrName}='`;
    const sIdx = findAttrBoundary(tagSlice, singlePrefix);
    if (sIdx >= 0) {
        const start = sIdx + singlePrefix.length;
        const end = tagSlice.indexOf("'", start);
        if (end >= start) {
            return DecodeOfficeXml(tagSlice.slice(start, end));
        }
    }
    return '';
}

function findAttrBoundary(tagSlice: string, prefix: string): number {
    let searchFrom = 0;
    while (searchFrom < tagSlice.length) {
        const idx = tagSlice.indexOf(prefix, searchFrom);
        if (idx < 0) {
            return -1;
        }
        if (idx === 0 || /[\s<]/.test(tagSlice[idx - 1])) {
            return idx;
        }
        searchFrom = idx + 1;
    }
    return -1;
}

/** Resolves an OOXML relationship `Target` relative to `baseDir`, rejecting escapes above archive root. */
export function ResolveOfficeRelTarget(baseDir: string, target: string): string | null {
    const cleaned = String(target ?? '').replace(/\\/g, '/').trim();
    if (!cleaned || /^https?:\/\//i.test(cleaned) || cleaned.startsWith('//') || cleaned.includes('\0')) {
        return null;
    }
    const rawSegments = cleaned.startsWith('/')
        ? cleaned.slice(1).split('/')
        : [...(baseDir ? baseDir.split('/').filter(Boolean) : []), ...cleaned.split('/')];
    const resolved: string[] = [];
    for (const seg of rawSegments) {
        if (!seg || seg === '.') {
            continue;
        }
        if (seg === '..') {
            if (resolved.length === 0) {
                return null;
            }
            resolved.pop();
        } else if (FORBIDDEN_OBJECT_KEYS.has(seg)) {
            return null;
        } else {
            resolved.push(seg);
        }
    }
    return resolved.length > 0 ? resolved.join('/') : null;
}

/** Encodes UTF-8 text into a `Uint8Array` (isomorphic). */
export function EncodeUtf8(text: string): Uint8Array {
    return new TextEncoder().encode(text);
}

/** Decodes a UTF-8 `Uint8Array` into text (isomorphic). */
export function DecodeUtf8(bytes: Uint8Array): string {
    return new TextDecoder('utf-8').decode(bytes);
}

let cachedCrcTable: Uint32Array | null = null;

/** Computes standard IEEE 802.3 CRC-32 checksum used by PKZIP headers (isomorphic). */
export function ComputeZipCrc32(data: Uint8Array): number {
    if (!cachedCrcTable) {
        cachedCrcTable = new Uint32Array(256);
        for (let i = 0; i < 256; i++) {
            let c = i;
            for (let j = 0; j < 8; j++) {
                c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            }
            cachedCrcTable[i] = c >>> 0;
        }
    }
    let crc = 0xffffffff;
    for (let i = 0; i < data.length; i++) {
        crc = cachedCrcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Pure-TypeScript RFC 1951 raw DEFLATE decompressor with strict entry byte limit.
 * Guarantees safe zip-bomb-bounded decompression identically in Node and browser runtimes.
 */
export function InflateRawDeflateBounded(data: Uint8Array, maxEntryBytes: number): Uint8Array {
    if (maxEntryBytes <= 0) {
        throw new Error('DEFLATE stream exceeds maximum allowed uncompressed size.');
    }
    const totalBits = data.length * 8;
    let bitPos = 0;
    let out = new Uint8Array(Math.min(Math.max(256, data.length * 2), maxEntryBytes));
    let outLen = 0;

    const ensureCap = (extra: number): void => {
        const needed = outLen + extra;
        if (needed > maxEntryBytes) {
            throw new Error(`DEFLATE stream exceeds maximum allowed entry size (${maxEntryBytes} bytes).`);
        }
        if (needed <= out.length) {
            return;
        }
        let nextCap = Math.max(256, out.length);
        while (nextCap < needed) {
            nextCap = Math.min(maxEntryBytes, nextCap * 2);
            if (nextCap === maxEntryBytes && nextCap < needed) {
                throw new Error(`DEFLATE stream exceeds maximum allowed entry size (${maxEntryBytes} bytes).`);
            }
        }
        const grown = new Uint8Array(nextCap);
        grown.set(out.subarray(0, outLen), 0);
        out = grown;
    };

    const readBits = (n: number): number => {
        if (bitPos + n > totalBits) {
            throw new Error('Truncated DEFLATE stream.');
        }
        let val = 0;
        for (let i = 0; i < n; i++) {
            const byte = data[bitPos >>> 3];
            val |= ((byte >>> (bitPos & 7)) & 1) << i;
            bitPos++;
        }
        return val;
    };

    const fixedLit = buildFixedLitLengths();
    const fixedDist = new Array<number>(30).fill(5);

    let isFinal = 0;
    while (!isFinal) {
        isFinal = readBits(1);
        const bType = readBits(2);
        if (bType === 0) {
            bitPos = (bitPos + 7) & ~7;
            const len = readBits(16);
            const nlen = readBits(16);
            if ((len ^ 0xffff) !== nlen) {
                throw new Error('Corrupt stored DEFLATE block length complement.');
            }
            const start = bitPos >>> 3;
            if (start + len > data.length) {
                throw new Error('Truncated stored DEFLATE block.');
            }
            ensureCap(len);
            out.set(data.subarray(start, start + len), outLen);
            outLen += len;
            bitPos += len * 8;
        } else if (bType === 1 || bType === 2) {
            const trees =
                bType === 1
                    ? { lit: buildHuffmanTree(fixedLit), dist: buildHuffmanTree(fixedDist) }
                    : readDynamicHuffmanTrees(readBits);
            outLen = decodeHuffmanBlock(readBits, trees.lit, trees.dist, ensureCap, () => out, (b) => {
                out[outLen++] = b;
            }, () => outLen, (next) => {
                outLen = next;
            });
        } else {
            throw new Error(`Invalid DEFLATE block type ${bType}.`);
        }
    }
    return out.subarray(0, outLen);
}

interface HuffmanTree {
    counts: number[];
    symbols: number[];
    totalSymbols: number;
}

const LENGTH_BASE = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LENGTH_EXTRA = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
    8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const CODE_LEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function buildFixedLitLengths(): number[] {
    const lens = new Array<number>(288);
    for (let i = 0; i <= 143; i++) lens[i] = 8;
    for (let i = 144; i <= 255; i++) lens[i] = 9;
    for (let i = 256; i <= 279; i++) lens[i] = 7;
    for (let i = 280; i <= 287; i++) lens[i] = 8;
    return lens;
}

function buildHuffmanTree(lengths: number[]): HuffmanTree {
    const maxBits = 15;
    const counts = new Array<number>(maxBits + 1).fill(0);
    let totalSymbols = 0;
    for (const len of lengths) {
        if (len < 0 || len > maxBits) {
            throw new Error('Invalid Huffman code length in DEFLATE stream.');
        }
        if (len > 0) {
            counts[len]++;
            totalSymbols++;
        }
    }
    let left = 1;
    for (let bits = 1; bits <= maxBits; bits++) {
        left = (left << 1) - counts[bits];
        if (left < 0) {
            throw new Error('Oversubscribed Huffman tree in DEFLATE stream.');
        }
    }
    const offsets = new Array<number>(maxBits + 1).fill(0);
    for (let bits = 1; bits < maxBits; bits++) {
        offsets[bits + 1] = offsets[bits] + counts[bits];
    }
    const symbols = new Array<number>(totalSymbols).fill(0);
    for (let sym = 0; sym < lengths.length; sym++) {
        const len = lengths[sym];
        if (len > 0) {
            symbols[offsets[len]++] = sym;
        }
    }
    return { counts, symbols, totalSymbols };
}

function decodeHuffmanSymbol(readBits: (n: number) => number, tree: HuffmanTree): number {
    if (tree.totalSymbols === 0) {
        throw new Error('Empty Huffman tree in DEFLATE stream.');
    }
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= 15; len++) {
        code |= readBits(1);
        const count = tree.counts[len];
        if (code - count < first) {
            return tree.symbols[index + (code - first)];
        }
        index += count;
        first += count;
        first <<= 1;
        code <<= 1;
    }
    throw new Error('Invalid Huffman code in DEFLATE stream.');
}

function readDynamicHuffmanTrees(readBits: (n: number) => number): { lit: HuffmanTree; dist: HuffmanTree } {
    const hlit = readBits(5) + 257;
    const hdist = readBits(5) + 1;
    const hclen = readBits(4) + 4;
    const codeLenLengths = new Array<number>(19).fill(0);
    for (let i = 0; i < hclen; i++) {
        codeLenLengths[CODE_LEN_ORDER[i]] = readBits(3);
    }
    const codeLenTree = buildHuffmanTree(codeLenLengths);
    const allLengths: number[] = [];
    while (allLengths.length < hlit + hdist) {
        const sym = decodeHuffmanSymbol(readBits, codeLenTree);
        if (sym < 16) {
            allLengths.push(sym);
        } else if (sym === 16) {
            if (allLengths.length === 0) {
                throw new Error('Invalid repeat code in dynamic DEFLATE header.');
            }
            const repeat = readBits(2) + 3;
            const prev = allLengths[allLengths.length - 1];
            for (let r = 0; r < repeat; r++) allLengths.push(prev);
        } else if (sym === 17) {
            const repeat = readBits(3) + 3;
            for (let r = 0; r < repeat; r++) allLengths.push(0);
        } else {
            const repeat = readBits(7) + 11;
            for (let r = 0; r < repeat; r++) allLengths.push(0);
        }
    }
    return {
        lit: buildHuffmanTree(allLengths.slice(0, hlit)),
        dist: buildHuffmanTree(allLengths.slice(hlit, hlit + hdist)),
    };
}

function decodeHuffmanBlock(
    readBits: (n: number) => number,
    litTree: HuffmanTree,
    distTree: HuffmanTree,
    ensureCap: (extra: number) => void,
    getBuf: () => Uint8Array,
    pushByte: (b: number) => void,
    getLen: () => number,
    setLen: (next: number) => void
): number {
    while (true) {
        const sym = decodeHuffmanSymbol(readBits, litTree);
        if (sym === 256) {
            return getLen();
        }
        if (sym < 256) {
            ensureCap(1);
            pushByte(sym);
            continue;
        }
        const lenIdx = sym - 257;
        if (lenIdx < 0 || lenIdx >= LENGTH_BASE.length) {
            throw new Error(`Invalid DEFLATE length symbol ${sym}.`);
        }
        const length = LENGTH_BASE[lenIdx] + readBits(LENGTH_EXTRA[lenIdx]);
        const distSym = decodeHuffmanSymbol(readBits, distTree);
        if (distSym < 0 || distSym >= DIST_BASE.length) {
            throw new Error(`Invalid DEFLATE distance symbol ${distSym}.`);
        }
        const distance = DIST_BASE[distSym] + readBits(DIST_EXTRA[distSym]);
        const currentLen = getLen();
        if (distance <= 0 || distance > currentLen) {
            throw new Error('Invalid DEFLATE lookback distance.');
        }
        ensureCap(length);
        const buf = getBuf();
        for (let i = 0; i < length; i++) {
            buf[currentLen + i] = buf[currentLen + i - distance];
        }
        setLen(currentLen + length);
    }
}

/**
 * Pure-TypeScript RFC 1951 raw DEFLATE compressor using LZ77 + fixed Huffman codes (`BTYPE=01`).
 * Produces compact archives compatible with Word, Excel, PowerPoint, LibreOffice, and `zlib.inflateRawSync`.
 */
export function DeflateRawFixedHuffman(data: Uint8Array): Uint8Array {
    const out = new Uint8Array(data.length + 128);
    let outIdx = 0;
    let bitBuf = 0;
    let bitCount = 0;

    const writeBitsLsb = (val: number, nBits: number): void => {
        for (let i = 0; i < nBits; i++) {
            bitBuf |= ((val >>> i) & 1) << bitCount;
            bitCount++;
            if (bitCount === 8) {
                if (outIdx < out.length) out[outIdx++] = bitBuf;
                bitBuf = 0;
                bitCount = 0;
            }
        }
    };

    const writeBitsMsb = (code: number, nBits: number): void => {
        for (let i = nBits - 1; i >= 0; i--) {
            writeBitsLsb((code >>> i) & 1, 1);
        }
    };

    const writeLit = (sym: number): void => {
        if (sym <= 143) writeBitsMsb(0x30 + sym, 8);
        else if (sym <= 255) writeBitsMsb(0x190 + (sym - 144), 9);
        else if (sym <= 279) writeBitsMsb(sym - 256, 7);
        else writeBitsMsb(0xc0 + (sym - 280), 8);
    };

    const head = new Int32Array(4096).fill(-1);
    const prev = new Int32Array(Math.max(1, data.length)).fill(-1);
    const hash3 = (pos: number): number =>
        ((data[pos] << 5) ^ (data[pos + 1] << 2) ^ data[pos + 2]) & 0xfff;

    // Final block (BFINAL=1), Fixed Huffman (BTYPE=01)
    writeBitsLsb(1, 1);
    writeBitsLsb(1, 2);

    let pos = 0;
    while (pos < data.length) {
        let bestLen = 0;
        let bestDist = 0;
        if (pos + 2 < data.length) {
            const h = hash3(pos);
            let candidate = head[h];
            prev[pos] = candidate;
            head[h] = pos;
            let chainSteps = 0;
            while (candidate >= 0 && pos - candidate <= 32768 && chainSteps < 16) {
                let matchLen = 0;
                const maxMatch = Math.min(258, data.length - pos);
                while (matchLen < maxMatch && data[candidate + matchLen] === data[pos + matchLen]) {
                    matchLen++;
                }
                if (matchLen >= 3 && matchLen > bestLen) {
                    bestLen = matchLen;
                    bestDist = pos - candidate;
                    if (bestLen === maxMatch) {
                        break;
                    }
                }
                candidate = prev[candidate];
                chainSteps++;
            }
        }
        if (bestLen >= 3) {
            const lIdx = findRangeIndex(LENGTH_BASE, LENGTH_EXTRA, bestLen);
            writeLit(257 + lIdx);
            if (LENGTH_EXTRA[lIdx] > 0) writeBitsLsb(bestLen - LENGTH_BASE[lIdx], LENGTH_EXTRA[lIdx]);
            const dIdx = findRangeIndex(DIST_BASE, DIST_EXTRA, bestDist);
            writeBitsMsb(dIdx, 5);
            if (DIST_EXTRA[dIdx] > 0) writeBitsLsb(bestDist - DIST_BASE[dIdx], DIST_EXTRA[dIdx]);
            for (let skip = 1; skip < bestLen; skip++) {
                if (pos + skip + 2 < data.length) {
                    const hs = hash3(pos + skip);
                    prev[pos + skip] = head[hs];
                    head[hs] = pos + skip;
                }
            }
            pos += bestLen;
        } else {
            writeLit(data[pos]);
            pos++;
        }
    }

    writeLit(256); // end-of-block
    if (bitCount > 0 && outIdx < out.length) {
        out[outIdx++] = bitBuf;
    }
    return out.subarray(0, outIdx);
}

function findRangeIndex(bases: readonly number[], extras: readonly number[], value: number): number {
    for (let i = bases.length - 1; i >= 0; i--) {
        if (value >= bases[i] && value <= bases[i] + ((1 << extras[i]) - 1)) {
            return i;
        }
    }
    return 0;
}

/**
 * Safely extracts all entries from a PKZIP archive, enforcing strict zip-bomb bounds,
 * CRC-32 validation, path-traversal rejection, and `__proto__` safety.
 * Note: directory entries (ending in `'/'`) are skipped cleanly.
 */
export function ExtractSafeZipArchive(
    zipBytes: Uint8Array | ArrayBuffer,
    limits: Partial<OfficeZipLimits> = {}
): Map<string, Uint8Array> {
    const bytes = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
    const cfg: OfficeZipLimits = { ...DEFAULT_OFFICE_ZIP_LIMITS, ...limits };

    if (bytes.byteLength > cfg.MaxCompressedBytes) {
        throw new Error(
            `ZIP archive size (${bytes.byteLength} bytes) exceeds maximum allowed compressed size (${cfg.MaxCompressedBytes} bytes).`
        );
    }
    if (bytes.byteLength < 22) {
        throw new Error('Invalid or truncated ZIP archive.');
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const eocdOffset = locateZipEocd(bytes, view);
    if (eocdOffset < 0) {
        throw new Error('Invalid ZIP archive: End of Central Directory signature not found.');
    }

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    if (totalEntries > cfg.MaxEntries) {
        throw new Error(`ZIP archive contains ${totalEntries} entries, exceeding maximum allowed (${cfg.MaxEntries}).`);
    }

    const strict = cfg.StrictHeaderValidation === true;
    const rejectDuplicates = cfg.RejectDuplicateNames === true;
    const opcDuplicateCheck = cfg.OpcCanonicalDuplicateCheck === true;
    const cdStartOffset = view.getUint32(eocdOffset + 16, true);
    const cdSize = view.getUint32(eocdOffset + 12, true);
    if (strict) {
        validateStrictEocd(view, eocdOffset, totalEntries, cdStartOffset, cdSize);
    }

    const files = new Map<string, Uint8Array>();
    const seenNormalized = new Set<string>();
    const seenOpcKeys = new Set<string>();
    const entrySpans: Array<{ Start: number; End: number; Name: string }> = [];
    let cdOffset = cdStartOffset;
    let totalUncompressed = 0;

    for (let i = 0; i < totalEntries; i++) {
        if (cdOffset + 46 > bytes.byteLength || view.getUint32(cdOffset, true) !== ZIP_CD_SIG) {
            throw new Error('Corrupt or truncated ZIP Central Directory entry.');
        }
        const cdFlags = view.getUint16(cdOffset + 8, true);
        const method = view.getUint16(cdOffset + 10, true);
        const expectedCrc = view.getUint32(cdOffset + 16, true);
        const compSize = view.getUint32(cdOffset + 20, true);
        const uncompSize = view.getUint32(cdOffset + 24, true);
        const nameLen = view.getUint16(cdOffset + 28, true);
        const extraLen = view.getUint16(cdOffset + 30, true);
        const commentLen = view.getUint16(cdOffset + 32, true);
        const localHeaderOffset = view.getUint32(cdOffset + 42, true);
        if (cdOffset + 46 + nameLen + extraLen + commentLen > bytes.byteLength) {
            throw new Error('Truncated ZIP entry filename or metadata.');
        }
        if ((cdFlags & 0x0001) !== 0) {
            throw new Error('Encrypted ZIP archives are not supported.');
        }
        if (uncompSize > cfg.MaxSingleEntryBytes) {
            throw new Error(
                `ZIP entry declared size (${uncompSize} bytes) exceeds maximum entry limit (${cfg.MaxSingleEntryBytes} bytes).`
            );
        }

        const rawName = DecodeUtf8(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
        cdOffset += 46 + nameLen + extraLen + commentLen;
        if (rawName.endsWith('/') || rawName.endsWith('\\')) {
            if (strict || rejectDuplicates) {
                validateDirectoryEntryPath(rawName);
            }
            if (strict) {
                if (uncompSize !== 0) {
                    throw new Error(`ZIP directory entry '${rawName}' must have zero uncompressed size.`);
                }
                const dirBounds = validateStrictLocalEntry(bytes, view, {
                    safeName: rawName,
                    rawName,
                    cdFlags,
                    cdMethod: method,
                    cdCrc: expectedCrc,
                    cdCompSize: compSize,
                    cdUncompSize: uncompSize,
                    localHeaderOffset,
                    cdStartOffset,
                });
                entrySpans.push({ Start: localHeaderOffset, End: dirBounds.EntryEnd, Name: rawName });
            }
            continue;
        }
        const safeName = NormalizeSafeArchivePath(rawName);
        if (rejectDuplicates) {
            if (seenNormalized.has(safeName)) {
                throw new Error(`Duplicate normalized ZIP entry name rejected: '${safeName}'.`);
            }
            seenNormalized.add(safeName);
        }
        if (opcDuplicateCheck) {
            const opcKey = canonicalOpcDuplicateKey(safeName);
            if (seenOpcKeys.has(opcKey)) {
                throw new Error(`Duplicate OPC canonical ZIP entry name rejected: '${safeName}'.`);
            }
            seenOpcKeys.add(opcKey);
        }
        let dataStart: number;
        let dataEnd: number;
        if (strict) {
            const strictBounds = validateStrictLocalEntry(bytes, view, {
                safeName,
                rawName,
                cdFlags,
                cdMethod: method,
                cdCrc: expectedCrc,
                cdCompSize: compSize,
                cdUncompSize: uncompSize,
                localHeaderOffset,
                cdStartOffset,
            });
            dataStart = strictBounds.DataStart;
            dataEnd = strictBounds.DataEnd;
            entrySpans.push({ Start: localHeaderOffset, End: strictBounds.EntryEnd, Name: safeName });
        } else {
            if (localHeaderOffset + 30 > bytes.byteLength || view.getUint32(localHeaderOffset, true) !== ZIP_LFH_SIG) {
                throw new Error(`Invalid or truncated local ZIP header for '${safeName}'.`);
            }
            const lfhFlags = view.getUint16(localHeaderOffset + 6, true);
            const localNameLen = view.getUint16(localHeaderOffset + 26, true);
            const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
            dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
            dataEnd = dataStart + compSize;
            if (dataEnd > bytes.byteLength) {
                throw new Error(`Truncated compressed payload for ZIP entry '${safeName}'.`);
            }
            if ((lfhFlags & 0x0001) !== 0) {
                throw new Error(`Encrypted local ZIP entry rejected: '${safeName}'.`);
            }
        }

        const rawSlice = bytes.subarray(dataStart, dataEnd);
        const remainingBudget = cfg.MaxTotalUncompressedBytes - totalUncompressed;
        const ratioFloor = Math.max(0, cfg.MinExpansionAllowanceBytes);
        const declaredAllowance =
            !strict &&
            typeof cfg.MinCompressedBytesForDeclaredSizeAllowance === 'number' &&
            cfg.MinCompressedBytesForDeclaredSizeAllowance > 0 &&
            uncompSize > 0 &&
            uncompSize <= cfg.MaxSingleEntryBytes &&
            compSize >= cfg.MinCompressedBytesForDeclaredSizeAllowance
                ? uncompSize
                : 0;
        const ratioCap = Math.max(ratioFloor, Math.max(compSize, 1024) * cfg.MaxCompressionRatio, declaredAllowance);
        const entryCap = Math.min(cfg.MaxSingleEntryBytes, remainingBudget, ratioCap);

        const extracted = extractSingleZipEntry(rawSlice, method, uncompSize, expectedCrc, entryCap, safeName, strict);
        if (strict && isNestedZipPayload(safeName, extracted)) {
            throw new Error(`Recursive archive entry rejected in strict ZIP mode: '${safeName}'.`);
        }
        totalUncompressed += extracted.byteLength;
        if (totalUncompressed > cfg.MaxTotalUncompressedBytes) {
            throw new Error(
                `Total uncompressed archive size exceeds maximum allowed limit (${cfg.MaxTotalUncompressedBytes} bytes).`
            );
        }
        files.set(safeName, extracted);
    }

    if (strict) {
        if (cdOffset !== cdStartOffset + cdSize) {
            throw new Error('ZIP Central Directory size mismatch.');
        }
        assertNonOverlappingSpans(entrySpans);
    }

    return files;
}

function validateStrictEocd(
    view: DataView,
    eocdOffset: number,
    totalEntries: number,
    cdStartOffset: number,
    cdSize: number,
): void {
    const diskNum = view.getUint16(eocdOffset + 4, true);
    const cdDisk = view.getUint16(eocdOffset + 6, true);
    const entriesOnDisk = view.getUint16(eocdOffset + 8, true);
    if (diskNum !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
        throw new Error('Multi-disk or inconsistent ZIP EOCD metadata is not supported.');
    }
    if (cdStartOffset + cdSize > eocdOffset) {
        throw new Error('ZIP Central Directory overlaps or exceeds End of Central Directory.');
    }
}

function validateDirectoryEntryPath(rawName: string): void {
    const trimmed = rawName.replace(/[\\/]+$/, '');
    if (!trimmed) {
        throw new Error(`Invalid ZIP directory entry path: '${rawName}'.`);
    }
    NormalizeSafeArchivePath(trimmed);
}

function canonicalOpcDuplicateKey(safeName: string): string {
    try {
        const decoded = decodeURIComponent(safeName);
        return NormalizeSafeArchivePath(decoded).toLowerCase();
    } catch {
        throw new Error(`Malformed percent-encoding in OPC entry path: '${safeName}'.`);
    }
}

interface StrictLocalEntryCheckInput {
    safeName: string;
    rawName: string;
    cdFlags: number;
    cdMethod: number;
    cdCrc: number;
    cdCompSize: number;
    cdUncompSize: number;
    localHeaderOffset: number;
    cdStartOffset: number;
}

function validateStrictLocalEntry(
    bytes: Uint8Array,
    view: DataView,
    input: StrictLocalEntryCheckInput,
): { DataStart: number; DataEnd: number; EntryEnd: number } {
    const off = input.localHeaderOffset;
    if (off + 30 > bytes.byteLength || view.getUint32(off, true) !== ZIP_LFH_SIG) {
        throw new Error(`Invalid or truncated local ZIP header for '${input.safeName}'.`);
    }
    const lfhFlags = view.getUint16(off + 6, true);
    const lfhMethod = view.getUint16(off + 8, true);
    const lfhCrc = view.getUint32(off + 14, true);
    const lfhCompSize = view.getUint32(off + 18, true);
    const lfhUncompSize = view.getUint32(off + 22, true);
    const localNameLen = view.getUint16(off + 26, true);
    const localExtraLen = view.getUint16(off + 28, true);
    const dataStart = off + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + input.cdCompSize;
    if (dataStart > bytes.byteLength || dataEnd > bytes.byteLength) {
        throw new Error(`Truncated compressed payload for ZIP entry '${input.safeName}'.`);
    }
    if ((lfhFlags & 0x0001) !== 0) {
        throw new Error(`Encrypted local ZIP entry rejected: '${input.safeName}'.`);
    }
    const localRawName = DecodeUtf8(bytes.subarray(off + 30, off + 30 + localNameLen));
    if (localRawName !== input.rawName) {
        throw new Error(`ZIP local/central filename mismatch for '${input.safeName}'.`);
    }
    if (input.cdMethod !== lfhMethod) {
        throw new Error(`ZIP local/central compression method mismatch for '${input.safeName}'.`);
    }
    if (input.cdFlags !== lfhFlags) {
        throw new Error(`ZIP local/central flags mismatch for '${input.safeName}'.`);
    }
    let entryEnd = dataEnd;
    if ((lfhFlags & 0x0008) !== 0) {
        if (lfhCrc !== 0 || lfhCompSize !== 0 || lfhUncompSize !== 0) {
            throw new Error(`ZIP data-descriptor local header must carry zeroed CRC/sizes for '${input.safeName}'.`);
        }
        entryEnd = validateStrictDataDescriptor(
            view,
            dataEnd,
            input.cdStartOffset,
            input.cdCrc,
            input.cdCompSize,
            input.cdUncompSize,
            input.safeName,
        );
    } else if (lfhCrc !== input.cdCrc || lfhCompSize !== input.cdCompSize || lfhUncompSize !== input.cdUncompSize) {
        throw new Error(`ZIP local/central size or CRC mismatch for '${input.safeName}'.`);
    }
    if (entryEnd > input.cdStartOffset) {
        throw new Error(`ZIP entry '${input.safeName}' overlaps the Central Directory.`);
    }
    return { DataStart: dataStart, DataEnd: dataEnd, EntryEnd: entryEnd };
}

function validateStrictDataDescriptor(
    view: DataView,
    dataEnd: number,
    cdStartOffset: number,
    expectedCrc: number,
    expectedCompSize: number,
    expectedUncompSize: number,
    safeName: string,
): number {
    if (
        dataEnd + 16 <= cdStartOffset &&
        view.getUint32(dataEnd, true) === ZIP_DD_SIG &&
        view.getUint32(dataEnd + 4, true) === expectedCrc &&
        view.getUint32(dataEnd + 8, true) === expectedCompSize &&
        view.getUint32(dataEnd + 12, true) === expectedUncompSize
    ) {
        return dataEnd + 16;
    }
    if (
        dataEnd + 12 <= cdStartOffset &&
        view.getUint32(dataEnd, true) === expectedCrc &&
        view.getUint32(dataEnd + 4, true) === expectedCompSize &&
        view.getUint32(dataEnd + 8, true) === expectedUncompSize
    ) {
        return dataEnd + 12;
    }
    throw new Error(`ZIP data descriptor mismatch or truncation for '${safeName}'.`);
}

function assertNonOverlappingSpans(spans: Array<{ Start: number; End: number; Name: string }>): void {
    if (spans.length <= 1) {
        return;
    }
    spans.sort((a, b) => a.Start - b.Start || a.End - b.End);
    for (let i = 1; i < spans.length; i++) {
        if (spans[i].Start < spans[i - 1].End) {
            throw new Error(`Overlapping ZIP entries rejected: '${spans[i - 1].Name}' and '${spans[i].Name}'.`);
        }
    }
}

function isNestedZipPayload(safeName: string, data: Uint8Array): boolean {
    if (/\.zip$/i.test(safeName)) {
        return true;
    }
    return data.byteLength >= 4 && data[0] === 0x50 && data[1] === 0x4b && (data[2] === 0x03 || data[2] === 0x05);
}

function locateZipEocd(bytes: Uint8Array, view: DataView): number {
    const start = Math.max(0, bytes.byteLength - MAX_EOCD_SEARCH_BYTES);
    for (let i = bytes.byteLength - 22; i >= start; i--) {
        if (view.getUint32(i, true) === ZIP_EOCD_SIG) {
            return i;
        }
    }
    return -1;
}

function extractSingleZipEntry(
    rawSlice: Uint8Array,
    method: number,
    uncompSize: number,
    expectedCrc: number,
    entryCap: number,
    safeName: string,
    strict = false,
): Uint8Array {
    if (method === 0) {
        if (rawSlice.byteLength > entryCap) {
            throw new Error(`Uncompressed ZIP entry '${safeName}' exceeds safe size limit.`);
        }
        if (strict && rawSlice.byteLength !== uncompSize) {
            throw new Error(
                `ZIP entry size mismatch for '${safeName}': expected ${uncompSize} bytes, got ${rawSlice.byteLength}.`
            );
        }
        if ((strict || expectedCrc !== 0) && ComputeZipCrc32(rawSlice) !== expectedCrc) {
            throw new Error(`ZIP CRC-32 mismatch for '${safeName}'.`);
        }
        return rawSlice.slice();
    }
    if (method === 8) {
        const inflated = InflateRawDeflateBounded(rawSlice, entryCap);
        if ((strict || uncompSize > 0) && inflated.byteLength !== uncompSize) {
            throw new Error(
                `ZIP entry size mismatch for '${safeName}': expected ${uncompSize} bytes, got ${inflated.byteLength}.`
            );
        }
        if ((strict || expectedCrc !== 0) && ComputeZipCrc32(inflated) !== expectedCrc) {
            throw new Error(`ZIP CRC-32 mismatch for '${safeName}'.`);
        }
        return inflated;
    }
    throw new Error(`Unsupported ZIP compression method ${method} for '${safeName}'.`);
}

/**
 * Builds a standards-compliant PKZIP archive from ordered entries.
 * Uses UTF-8 filename flag (`0x0800`) and honors `StoreUncompressed` (required for ODF `mimetype` entry).
 */
export function BuildSafeZipArchive(entries: readonly OfficeZipEntry[]): Uint8Array {
    const localParts: Uint8Array[] = [];
    const centralParts: Uint8Array[] = [];
    let offset = 0;

    for (const entry of entries) {
        const safeName = NormalizeSafeArchivePath(entry.Name);
        const nameBytes = EncodeUtf8(safeName);
        const crc = ComputeZipCrc32(entry.Data);
        const uncompSize = entry.Data.byteLength;
        let payload = entry.Data;
        let method = 0;
        if (!entry.StoreUncompressed && uncompSize >= 64) {
            const deflated = DeflateRawFixedHuffman(entry.Data);
            if (deflated.byteLength < uncompSize) {
                payload = deflated;
                method = 8;
            }
        }
        const compSize = payload.byteLength;
        const lfh = new Uint8Array(30 + nameBytes.byteLength);
        const lv = new DataView(lfh.buffer);
        lv.setUint32(0, ZIP_LFH_SIG, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0x0800, true); // UTF-8 filename encoding flag
        lv.setUint16(8, method, true);
        lv.setUint16(10, 0, true);
        lv.setUint16(12, 0x0021, true); // MS-DOS 1980-01-01
        lv.setUint32(14, crc, true);
        lv.setUint32(18, compSize, true);
        lv.setUint32(22, uncompSize, true);
        lv.setUint16(26, nameBytes.byteLength, true);
        lv.setUint16(28, 0, true);
        lfh.set(nameBytes, 30);

        const cdh = new Uint8Array(46 + nameBytes.byteLength);
        const cv = new DataView(cdh.buffer);
        cv.setUint32(0, ZIP_CD_SIG, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true); // UTF-8 filename encoding flag
        cv.setUint16(10, method, true);
        cv.setUint16(12, 0, true);
        cv.setUint16(14, 0x0021, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, compSize, true);
        cv.setUint32(24, uncompSize, true);
        cv.setUint16(28, nameBytes.byteLength, true);
        cv.setUint32(42, offset, true);
        cdh.set(nameBytes, 46);

        localParts.push(lfh, payload);
        centralParts.push(cdh);
        offset += lfh.byteLength + compSize;
    }

    const centralSize = centralParts.reduce((s, p) => s + p.byteLength, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, ZIP_EOCD_SIG, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    const out = new Uint8Array(offset + centralSize + eocd.byteLength);
    let cursor = 0;
    for (const part of localParts) {
        out.set(part, cursor);
        cursor += part.byteLength;
    }
    for (const part of centralParts) {
        out.set(part, cursor);
        cursor += part.byteLength;
    }
    out.set(eocd, cursor);
    return out;
}

/** Canonical MIME type lookup for every supported Office, OpenDocument, and portable text format. */
export function GetOfficeFormatMimeType(format: OfficeFileFormat): string {
    switch (format) {
        case 'docx':
            return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
        case 'xlsx':
            return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        case 'pptx':
            return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
        case 'odt':
            return 'application/vnd.oasis.opendocument.text';
        case 'ods':
            return 'application/vnd.oasis.opendocument.spreadsheet';
        case 'odp':
            return 'application/vnd.oasis.opendocument.presentation';
        case 'csv':
            return 'text/csv';
        case 'md':
        default:
            return 'text/markdown';
    }
}

/** Maps a supported format to its MJ Artifact Type name. */
export function GetArtifactTypeNameForFormat(format: OfficeFileFormat): 'Markdown Document' | 'Excel Spreadsheet' | 'Presentation' {
    switch (format) {
        case 'xlsx':
        case 'ods':
        case 'csv':
            return 'Excel Spreadsheet';
        case 'pptx':
        case 'odp':
            return 'Presentation';
        case 'docx':
        case 'odt':
        case 'md':
        default:
            return 'Markdown Document';
    }
}

/** Detects whether a byte buffer + filename represents `.docx`, `.xlsx`, `.pptx`, `.odt`, `.ods`, `.odp`, `.md`, or `.csv`. */
export function DetectOfficeFileFormat(bytes: Uint8Array, fileName?: string): OfficeFileFormat | null {
    const ext = (fileName ?? '').split('.').pop()?.trim().toLowerCase() ?? '';
    const isZip = bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05);
    if (isZip) {
        try {
            const entries = ExtractSafeZipArchive(bytes, { MaxCompressedBytes: DEFAULT_OFFICE_ZIP_LIMITS.MaxCompressedBytes });
            const mimetypeBytes = entries.get('mimetype');
            if (mimetypeBytes) {
                const mime = DecodeUtf8(mimetypeBytes).trim();
                if (mime === 'application/vnd.oasis.opendocument.text') return 'odt';
                if (mime === 'application/vnd.oasis.opendocument.spreadsheet') return 'ods';
                if (mime === 'application/vnd.oasis.opendocument.presentation') return 'odp';
            }
            if (entries.has('word/document.xml')) return 'docx';
            if (entries.has('xl/workbook.xml')) return 'xlsx';
            if (entries.has('ppt/presentation.xml')) return 'pptx';
        } catch {
            // Fall through to extension fallback only when archive cannot be inspected
        }
        if (ext === 'docx' || ext === 'xlsx' || ext === 'pptx' || ext === 'odt' || ext === 'ods' || ext === 'odp') {
            return ext;
        }
        return null;
    }
    if (ext === 'md' || ext === 'markdown' || ext === 'txt') return 'md';
    if (ext === 'csv' || ext === 'tsv') return 'csv';
    return null;
}

/** Extracts standard OpenXML relationship entries from a `.rels` XML string. */
export function ParseOfficeRelationshipsXml(xml: string): Array<{ Id: string; Type: string; Target: string; TargetMode?: string }> {
    const rels: Array<{ Id: string; Type: string; Target: string; TargetMode?: string }> = [];
    if (!xml) {
        return rels;
    }
    let cursor = 0;
    while (cursor < xml.length) {
        const start = xml.indexOf('<Relationship', cursor);
        if (start < 0) {
            break;
        }
        const after = xml[start + '<Relationship'.length] ?? '';
        if (!/[\s/>]/.test(after)) {
            cursor = start + '<Relationship'.length;
            continue;
        }
        const end = xml.indexOf('>', start);
        if (end < 0) {
            break;
        }
        const tag = xml.slice(start, end + 1);
        const id = ReadOfficeXmlAttr(tag, 'Id');
        const type = ReadOfficeXmlAttr(tag, 'Type');
        const target = ReadOfficeXmlAttr(tag, 'Target');
        const targetMode = ReadOfficeXmlAttr(tag, 'TargetMode');
        if (id && target) {
            rels.push({ Id: id, Type: type, Target: target, TargetMode: targetMode || undefined });
        }
        cursor = end + 1;
    }
    return rels;
}

/** Converts bytes to base64 without requiring Node `Buffer` (isomorphic). */
export function BytesToBase64Isomorphic(bytes: Uint8Array): string {
    if (typeof Buffer !== 'undefined') {
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    }
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.byteLength; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

/** Converts base64 to `Uint8Array` without requiring Node `Buffer` (isomorphic). */
export function Base64ToBytesIsomorphic(base64: string): Uint8Array {
    if (typeof Buffer !== 'undefined') {
        const buf = Buffer.from(base64, 'base64');
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
    }
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        out[i] = binary.charCodeAt(i);
    }
    return out;
}

/** Computes the next available `rIdN` relationship identifier in an OOXML `.rels` document. */
export function NextOfficeRelationshipId(relsXml: string): string {
    const rels = ParseOfficeRelationshipsXml(relsXml);
    let maxNum = 0;
    for (const rel of rels) {
        const match = /^rId(\d+)$/i.exec(rel.Id);
        if (match) {
            const num = Number.parseInt(match[1], 10);
            if (num > maxNum) {
                maxNum = num;
            }
        }
    }
    return `rId${maxNum + 1}`;
}

/** Ensures a `<Override PartName="..." ContentType="..."/>` entry exists in `[Content_Types].xml`. */
export function EnsureContentTypeOverride(contentTypesXml: string, partName: string, contentType: string): string {
    const normalized = partName.startsWith('/') ? partName : `/${partName}`;
    if (contentTypesXml.toLowerCase().includes(`partname="${normalized.toLowerCase()}"`)) {
        return contentTypesXml;
    }
    const override = `<Override PartName="${EscapeOfficeXml(normalized)}" ContentType="${EscapeOfficeXml(contentType)}"/>`;
    if (contentTypesXml.includes('</Types>')) {
        return contentTypesXml.replace('</Types>', () => `${override}</Types>`);
    }
    return contentTypesXml;
}

/** Ensures a `<Relationship .../>` entry with matching `Type` and `Target` exists in a `.rels` XML string. */
export function EnsureOfficeRelationship(
    relsXml: string,
    relType: string,
    target: string
): { Xml: string; RelId: string; Added: boolean } {
    const existing = ParseOfficeRelationshipsXml(relsXml).find(
        (r) => r.Type === relType && r.Target.replace(/\\/g, '/').toLowerCase() === target.replace(/\\/g, '/').toLowerCase()
    );
    if (existing) {
        return { Xml: relsXml, RelId: existing.Id, Added: false };
    }
    const relId = NextOfficeRelationshipId(relsXml);
    const tag = `<Relationship Id="${relId}" Type="${EscapeOfficeXml(relType)}" Target="${EscapeOfficeXml(target)}"/>`;
    const base = relsXml && relsXml.includes('</Relationships>')
        ? relsXml
        : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    return {
        Xml: base.replace('</Relationships>', () => `${tag}</Relationships>`),
        RelId: relId,
        Added: true,
    };
}
