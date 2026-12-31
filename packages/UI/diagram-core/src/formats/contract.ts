/**
 * Shared public contracts, diagnostics, pure ES2022 text/Base64/JSON utilities,
 * and linear-time sanitization helpers for `@memberjunction/diagram-core/formats`.
 */
import type { DiagramSvgExportTheme } from '../export.js';
import { CanonicalDiagramKey, DIAGRAM_BASE_TOKENS, DIAGRAM_JSON_TOKENS, DiagramIdSet, DiagramModelError } from '../ids.js';
import { CheckDiagramColor, NormalizeDiagramDocument } from '../model-validation.js';
import type { DiagramAnnotation, DiagramDocument, DiagramEdge, DiagramGroup, DiagramNode, DiagramPage, DiagramPort } from '../types.js';
import type { DiagramArchivePort } from './archive-port.js';
import type { DiagramFormatLimits } from './limits.js';

export type DiagramFormatId = 'vsdx' | 'drawio' | 'lucid' | 'mermaid' | 'svg' | 'json';
export type DiagramMermaidDialect = 'flowchart' | 'sequence' | 'er' | 'class' | 'state';

export interface DiagramFormatLocation { File?: string; Line?: number; Column?: number; Offset?: number; }
export interface DiagramFormatDiagnostic { Code: string; Message: string; PageID?: string; ElementID?: string; Location?: DiagramFormatLocation; }
export interface DiagramAbortSignalLike { readonly aborted: boolean; }

export class DiagramFormatError extends Error {
    public readonly RawMessage: string;

    public constructor(
        public readonly Code: string,
        message: string,
        public readonly Location?: DiagramFormatLocation,
        public readonly Format?: DiagramFormatId,
    ) {
        super(formatErrorMessage(Code, message, Location));
        this.RawMessage = message;
        this.name = 'DiagramFormatError';
    }
}

function formatErrorMessage(code: string, message: string, loc?: DiagramFormatLocation): string {
    if (!loc) return `[${code}] ${message}`;
    const parts: string[] = [];
    if (loc.File) parts.push(loc.File);
    if (loc.Line !== undefined) parts.push(loc.Column !== undefined ? `${loc.Line}:${loc.Column}` : `line ${loc.Line}`);
    else if (loc.Offset !== undefined) parts.push(`offset ${loc.Offset}`);
    return parts.length > 0 ? `[${code}] (${parts.join(' ')}) ${message}` : `[${code}] ${message}`;
}

/** Convenience thrower for typed format errors. */
export function FailFormat(code: string, message: string, format?: DiagramFormatId, location?: DiagramFormatLocation): never {
    throw new DiagramFormatError(code, message, location, format);
}

export interface DiagramImportResult {
    Document: DiagramDocument;
    Format: DiagramFormatId;
    Warnings: DiagramFormatDiagnostic[];
    Losses: DiagramFormatDiagnostic[];
}

export interface DiagramExportResult {
    Format: DiagramFormatId;
    MimeType: string;
    FileName: string;
    Bytes: Uint8Array;
    Warnings: DiagramFormatDiagnostic[];
    Losses: DiagramFormatDiagnostic[];
}

export interface DiagramImportOptions {
    Format?: DiagramFormatId;
    FileName?: string;
    Archive?: DiagramArchivePort;
    Limits?: Partial<DiagramFormatLimits>;
    Signal?: DiagramAbortSignalLike;
}

export interface DiagramExportOptions {
    Format: DiagramFormatId;
    FileName?: string;
    PageID?: string;
    Archive?: DiagramArchivePort;
    Limits?: Partial<DiagramFormatLimits>;
    MermaidDialect?: DiagramMermaidDialect;
    CompressDrawio?: boolean;
    PrettyJson?: boolean;
    Theme?: Partial<DiagramSvgExportTheme>;
    /**
     * When true, export refuses with `STRICT_EXPORT_LOSS` if any fidelity `Losses` occur.
     * Note: Mermaid is a declarative auto-layout format; automatic layout (positions, sizes,
     * group bounds, and z-index stacking order) is reported via the `MERMAID_LAYOUT_NOT_PRESERVED`
     * warning rather than as a `Strict`-blocking loss.
     */
    Strict?: boolean;
}

export interface DiagramFormatCapability {
    Format: DiagramFormatId;
    Extensions: readonly string[];
    MimeType: string;
    CanImport: boolean;
    CanExport: boolean;
    RequiresArchiveForZip: boolean;
    SupportedInNode: boolean;
    SupportedInBrowser: boolean;
}

/** Concrete fallback palette for detached exports without CSS variables (§3.3). */
export const CONCRETE_EXPORT_PALETTE: Readonly<DiagramSvgExportTheme> = Object.freeze({
    Background: '#f8fafc', Surface: '#ffffff', SurfaceCard: '#f1f5f9', Border: '#cbd5e1',
    BorderStrong: '#94a3b8', TextPrimary: '#1e293b', TextSecondary: '#475569', Accent: '#0076b6', EdgeStroke: '#64748b',
});

const UNRESOLVED_COLOR_RE = /\bvar\s*\(|\bcurrentcolor\b|\burl\s*\(|\bexpression\s*\(/i;
export const FORBIDDEN_DIAGRAM_IDENTIFIERS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_JSON_KEYS: ReadonlySet<string> = FORBIDDEN_DIAGRAM_IDENTIFIERS;

export function IsForbiddenDiagramIdentifier(rawId: string): boolean {
    return FORBIDDEN_DIAGRAM_IDENTIFIERS.has(rawId.trim());
}

export function AssertSafeFormatIdentifier(
    rawId: string,
    format: DiagramFormatId,
    location?: DiagramFormatLocation,
    code = 'FORBIDDEN_IDENTIFIER',
): string {
    const trimmed = rawId.trim();
    if (!trimmed || FORBIDDEN_DIAGRAM_IDENTIFIERS.has(trimmed)) {
        FailFormat(code, `Reserved or invalid identifier '${rawId}' is forbidden.`, format, location);
    }
    return trimmed;
}

/** Converts a native `DiagramModelError` into a located `DiagramFormatError` carrying format context. */
export function WrapDiagramModelError(
    error: DiagramModelError,
    format: DiagramFormatId,
    fileName?: string,
    location?: DiagramFormatLocation,
): DiagramFormatError {
    const offsetMatch = /\bat offset (\d+)\b/.exec(error.message);
    const parsedOffset = offsetMatch ? Number.parseInt(offsetMatch[1]!, 10) : undefined;
    const mergedLoc: DiagramFormatLocation | undefined =
        location || fileName || parsedOffset !== undefined
            ? {
                  ...(fileName ? { File: fileName } : {}),
                  ...(location ?? {}),
                  ...(parsedOffset !== undefined && location?.Offset === undefined ? { Offset: parsedOffset } : {}),
              }
            : undefined;
    let code = 'DIAGRAM_MODEL_INVALID';
    if (format === 'json' && error.message.includes('duplicate JSON key')) code = 'JSON_DUPLICATE_KEY';
    else if (format === 'json' && error.message.includes('Invalid diagram JSON')) code = 'JSON_SYNTAX_ERROR';
    else if (error.Code === 'invalid-schema-version' || error.Code === 'future-schema-version') code = 'INVALID_SCHEMA_VERSION';
    return new DiagramFormatError(code, error.message, mergedLoc, format);
}

/** Ensures any `DiagramModelError` or untagged `DiagramFormatError` carries the owning format and location. */
export function EnsureDiagramFormatError(
    error: unknown,
    format: DiagramFormatId,
    fileName?: string,
    location?: DiagramFormatLocation,
): unknown {
    if (error instanceof DiagramFormatError) {
        if (error.Format && (error.Location || !location)) return error;
        return new DiagramFormatError(
            error.Code,
            error.RawMessage,
            error.Location ?? location ?? (fileName ? { File: fileName } : undefined),
            error.Format ?? format,
        );
    }
    if (error instanceof DiagramModelError) {
        return WrapDiagramModelError(error, format, fileName, location);
    }
    return error;
}

/** Normalizes an imported document into wire order while wrapping any `DiagramModelError` into a typed `DiagramFormatError`. */
export function NormalizeImportedDocument(
    rawDoc: DiagramDocument,
    format: DiagramFormatId,
    fileName?: string,
    maxTokens?: number,
): DiagramDocument {
    try {
        return NormalizeDiagramDocument(rawDoc, { wire: true, maxTokens });
    } catch (error) {
        throw EnsureDiagramFormatError(error, format, fileName);
    }
}

/** Replaces unpaired UTF-16 surrogates with U+FFFD while preserving valid supplementary pairs. */
export function SanitizeLoneSurrogates(text: string): string {
    let out = '';
    let last = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
            const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
            if (next >= 0xdc00 && next <= 0xdfff) {
                i++;
                continue;
            }
            out += text.slice(last, i) + '\uFFFD';
            last = i + 1;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            out += text.slice(last, i) + '\uFFFD';
            last = i + 1;
        }
    }
    return last === 0 ? text : out + text.slice(last);
}

export function AssertFormatNotAborted(signal?: DiagramAbortSignalLike, format?: DiagramFormatId): void {
    if (signal?.aborted) FailFormat('ABORTED', 'Diagram format operation was cancelled.', format);
}

export function RoundFormatPx(value: number): number {
    return Math.round(value * 100) / 100;
}

/** Trims leading and trailing occurrences of a single ASCII character in O(n) time without regex backtracking. */
export function TrimEdgeChar(text: string, charCode: number): string {
    let start = 0;
    let end = text.length;
    while (start < end && text.charCodeAt(start) === charCode) start++;
    while (end > start && text.charCodeAt(end - 1) === charCode) end--;
    return start === 0 && end === text.length ? text : text.slice(start, end);
}

export function SanitizeFormatId(raw: string, fallback: string | number): string {
    const cleaned = TrimEdgeChar(raw.replace(/[^a-zA-Z0-9_-]/g, '_'), 95);
    return cleaned || String(fallback);
}

/** Per-import O(1) amortized collision-free ID allocator preserving distinct sanitized keys. */
export class FormatIdAllocator {
    private readonly used = new DiagramIdSet();
    private readonly nextSuffix = new Map<string, number>();

    public Reserve(id: string): void {
        this.used.Add(id);
    }

    public Allocate(rawBase: string, fallback: string | number = 'el'): string {
        const base = SanitizeFormatId(rawBase, fallback);
        const key = CanonicalDiagramKey(base);
        if (!this.used.Has(base)) {
            this.used.Add(base);
            return base;
        }
        let suffix = this.nextSuffix.get(key) ?? 2;
        while (this.used.Has(`${base}_${suffix}`)) {
            suffix++;
        }
        const candidate = `${base}_${suffix}`;
        this.nextSuffix.set(key, suffix + 1);
        this.used.Add(candidate);
        return candidate;
    }
}

/** Enforces `options.Strict` by failing closed when an export produced any fidelity loss. */
export function EnforceStrictExport(result: DiagramExportResult, options: DiagramExportOptions): DiagramExportResult {
    if (options.Strict && result.Losses.length > 0) {
        const detail = result.Losses.slice(0, 3)
            .map((l) => `${l.Code}: ${l.Message}`)
            .join('; ');
        FailFormat(
            'STRICT_EXPORT_LOSS',
            `Strict export to '${result.Format}' refused because ${result.Losses.length} loss(es) occurred: ${detail}`,
            result.Format,
        );
    }
    return result;
}

/** Slices a UTF-8 byte buffer to at most `maxBytes` without splitting a valid multi-byte code point. */
export function SliceUtf8Prefix(bytes: Uint8Array, maxBytes: number): Uint8Array {
    if (bytes.byteLength <= maxBytes) return bytes;
    let end = maxBytes;
    if (end > 0 && (bytes[end]! & 0xc0) === 0x80) {
        let lead = end - 1;
        let steps = 0;
        while (lead > 0 && steps < 3 && (bytes[lead]! & 0xc0) === 0x80) {
            lead--;
            steps++;
        }
        const b0 = bytes[lead]!;
        const seqLen = (b0 & 0xe0) === 0xc0 ? 2 : (b0 & 0xf0) === 0xe0 ? 3 : (b0 & 0xf8) === 0xf0 ? 4 : 0;
        if (seqLen > 0 && lead + seqLen > end) {
            end = lead;
        }
    }
    return bytes.subarray(0, end);
}

export function BumpImportedElements(
    counter: { Count: number },
    limits: Readonly<DiagramFormatLimits>,
    format: DiagramFormatId,
    location?: DiagramFormatLocation,
): void {
    if (++counter.Count > limits.MaxImportedElements) {
        FailFormat('ELEMENT_LIMIT_EXCEEDED', `Imported diagram exceeded maximum element limit (${limits.MaxImportedElements}).`, format, location);
    }
}

export function EncodeDiagramUtf8(text: string): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < text.length; i++) {
        let cp = text.codePointAt(i)!;
        if (cp > 0xffff) i++;
        else if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd; // Replace lone UTF-16 surrogates with U+FFFD per UTF-8 spec
        if (cp <= 0x7f) out.push(cp);
        else if (cp <= 0x7ff) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
        else if (cp <= 0xffff) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
        else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
    return new Uint8Array(out);
}

export function MeasureUtf8ByteLength(text: string): number {
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
        const cp = text.codePointAt(i)!;
        if (cp > 0xffff) { i++; bytes += 4; }
        else bytes += cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : 3;
    }
    return bytes;
}

export function DecodeDiagramUtf8(bytes: Uint8Array, maxBytes?: number, file?: string): string {
    if (maxBytes !== undefined && bytes.byteLength > maxBytes) {
        FailFormat('BYTE_LIMIT_EXCEEDED', `Payload size (${bytes.byteLength} bytes) exceeds limit (${maxBytes} bytes).`, undefined, file ? { File: file } : undefined);
    }
    const chunks: string[] = [];
    let current = '';
    const flushChunkLimit = 4096; // Flush chunk at 4,096 chars to avoid quadratic string concatenation
    let i = bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    while (i < bytes.byteLength) {
        const b0 = bytes[i++]!;
        let cp: number;
        if (b0 <= 0x7f) {
            cp = b0;
        } else if ((b0 & 0xe0) === 0xc0) {
            if (i >= bytes.byteLength) throw invalidUtf8(i - 1, file);
            const b1 = bytes[i++]!;
            if ((b1 & 0xc0) !== 0x80) throw invalidUtf8(i - 2, file);
            cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
            if (cp < 0x80) throw invalidUtf8(i - 2, file);
        } else if ((b0 & 0xf0) === 0xe0) {
            if (i + 1 >= bytes.byteLength) throw invalidUtf8(i - 1, file);
            const b1 = bytes[i++]!, b2 = bytes[i++]!;
            if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) throw invalidUtf8(i - 3, file);
            cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
            if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) throw invalidUtf8(i - 3, file);
        } else if ((b0 & 0xf8) === 0xf0) {
            if (i + 2 >= bytes.byteLength) throw invalidUtf8(i - 1, file);
            const b1 = bytes[i++]!, b2 = bytes[i++]!, b3 = bytes[i++]!;
            if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) throw invalidUtf8(i - 4, file);
            cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
            if (cp < 0x10000 || cp > 0x10ffff) throw invalidUtf8(i - 4, file);
        } else {
            throw invalidUtf8(i - 1, file);
        }
        current += cp <= 0xffff ? String.fromCharCode(cp) : String.fromCodePoint(cp);
        if (current.length >= flushChunkLimit) { chunks.push(current); current = ''; }
    }
    if (current) chunks.push(current);
    return chunks.join('');
}

function invalidUtf8(offset: number, file?: string): DiagramFormatError {
    return new DiagramFormatError('INVALID_UTF8', 'Input contains invalid UTF-8 byte sequence.', { File: file, Offset: offset });
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = (() => {
    const t = new Int16Array(128).fill(-1);
    for (let i = 0; i < BASE64_ALPHABET.length; i++) t[BASE64_ALPHABET.charCodeAt(i)] = i;
    return t;
})();

export function EncodeDiagramBase64(bytes: Uint8Array): string {
    const out: string[] = [];
    for (let i = 0; i < bytes.byteLength; i += 3) {
        const b0 = bytes[i]!, hasB1 = i + 1 < bytes.byteLength, hasB2 = i + 2 < bytes.byteLength;
        const triple = (b0 << 16) | ((hasB1 ? bytes[i + 1]! : 0) << 8) | (hasB2 ? bytes[i + 2]! : 0);
        out.push(
            BASE64_ALPHABET[(triple >> 18) & 0x3f]!, BASE64_ALPHABET[(triple >> 12) & 0x3f]!,
            hasB1 ? BASE64_ALPHABET[(triple >> 6) & 0x3f]! : '=', hasB2 ? BASE64_ALPHABET[triple & 0x3f]! : '=',
        );
    }
    return out.join('');
}

export function DecodeDiagramBase64Strict(encoded: string, maxDecodedBytes?: number, file?: string): Uint8Array {
    const trimmed = encoded.trim();
    if (trimmed.length === 0) return new Uint8Array(0);
    if (trimmed.length % 4 !== 0) FailFormat('INVALID_BASE64', 'Base64 payload length must be a multiple of 4.', undefined, { File: file });
    const padCount = trimmed.endsWith('==') ? 2 : trimmed.endsWith('=') ? 1 : 0;
    const outputLength = (trimmed.length / 4) * 3 - padCount;
    if (maxDecodedBytes !== undefined && outputLength > maxDecodedBytes) {
        FailFormat('BASE64_LIMIT_EXCEEDED', `Decoded Base64 length (${outputLength} bytes) exceeds limit (${maxDecodedBytes} bytes).`, undefined, { File: file });
    }
    const out = new Uint8Array(outputLength);
    let outIdx = 0;
    for (let i = 0; i < trimmed.length; i += 4) {
        const isLast = i + 4 === trimmed.length;
        const c0 = decodeB64Char(trimmed, i, file), c1 = decodeB64Char(trimmed, i + 1, file);
        const isPad2 = trimmed.charCodeAt(i + 2) === 61, isPad3 = trimmed.charCodeAt(i + 3) === 61;
        if ((isPad2 || isPad3) && !isLast) FailFormat('INVALID_BASE64', 'Unexpected Base64 padding before final quantum.', undefined, { File: file, Offset: i });
        if (isPad2 && !isPad3) FailFormat('INVALID_BASE64', 'Malformed Base64 padding sequence.', undefined, { File: file, Offset: i });
        const c2 = isPad2 ? 0 : decodeB64Char(trimmed, i + 2, file);
        const c3 = isPad3 ? 0 : decodeB64Char(trimmed, i + 3, file);
        if ((isPad2 && (c1 & 0x0f) !== 0) || (isPad3 && !isPad2 && (c2 & 0x03) !== 0)) {
            FailFormat('INVALID_BASE64', 'Non-canonical Base64 padding bits.', undefined, { File: file, Offset: i });
        }
        const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
        out[outIdx++] = (triple >> 16) & 0xff;
        if (!isPad2) out[outIdx++] = (triple >> 8) & 0xff;
        if (!isPad3) out[outIdx++] = triple & 0xff;
    }
    return out;
}

function decodeB64Char(input: string, index: number, file?: string): number {
    const code = input.charCodeAt(index);
    const val = code < 128 ? BASE64_LOOKUP[code]! : -1;
    if (val < 0) FailFormat('INVALID_BASE64', `Illegal Base64 character at offset ${index}.`, undefined, { File: file, Offset: index });
    return val;
}

export function EscapeFormatXml(raw: string): string {
    return SanitizeLoneSurrogates(String(raw ?? ''))
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** Escapes XML attribute values, encoding TAB/LF/CR as numeric character references so XML attribute normalization preserves whitespace. */
export function EscapeFormatXmlAttribute(raw: string): string {
    return EscapeFormatXml(raw)
        .replace(/\t/g, '&#9;')
        .replace(/\n/g, '&#10;')
        .replace(/\r/g, '&#13;');
}

const HTML_ABORT_CHECK_INTERVAL = 4096; // Check abort signal every 4,096 scan steps to stay responsive on large labels
const MAX_ENTITY_TOKEN_LENGTH = 12; // Bound HTML entity ';' search to 12 chars preventing quadratic scans on repeated '&'

export function StripHtmlToPlainText(raw: string, signal?: DiagramAbortSignalLike): string {
    AssertFormatNotAborted(signal);
    if (!raw) return '';
    const outParts: string[] = [];
    let hasOutput = false;
    let endsWithNewline = false;
    const appendText = (chunk: string): void => {
        if (!chunk) return;
        outParts.push(chunk);
        hasOutput = true;
        endsWithNewline = chunk.charCodeAt(chunk.length - 1) === 10;
    };

    let i = 0;
    let steps = 0;
    let skipUntilTag: 'script' | 'style' | null = null;
    let noCommentEnd = false;
    let noClosingGt = false;

    while (i < raw.length) {
        if ((++steps & (HTML_ABORT_CHECK_INTERVAL - 1)) === 0) AssertFormatNotAborted(signal);
        const lt = raw.indexOf('<', i);
        if (lt < 0) {
            if (!skipUntilTag) appendText(decodeBasicEntities(raw.slice(i), signal));
            break;
        }
        if (!skipUntilTag && lt > i) appendText(decodeBasicEntities(raw.slice(i, lt), signal));
        if (noClosingGt) {
            if (!skipUntilTag) appendText(decodeBasicEntities(raw.slice(lt), signal));
            break;
        }
        if (raw.startsWith('<!--', lt)) {
            if (!noCommentEnd) {
                const endComment = raw.indexOf('-->', lt + 4);
                if (endComment >= 0) {
                    i = endComment + 3;
                    continue;
                }
                noCommentEnd = true;
            }
            if (!skipUntilTag) appendText('<');
            i = lt + 1;
            continue;
        }
        const match = matchHtmlTag(raw, lt);
        if (match.Kind === 'none') {
            if (match.NoGtRemaining) {
                noClosingGt = true;
                if (!skipUntilTag) appendText(decodeBasicEntities(raw.slice(lt), signal));
                break;
            }
            if (!skipUntilTag) appendText('<');
            i = lt + 1;
            continue;
        }
        if (skipUntilTag) {
            if (match.Closing && match.Name === skipUntilTag) skipUntilTag = null;
        } else if (!match.Closing && (match.Name === 'script' || match.Name === 'style')) {
            if (!match.SelfClosing) skipUntilTag = match.Name;
        } else if ((match.Name === 'br' || match.Name === 'p' || match.Name === 'div' || match.Name === 'li') && hasOutput && !endsWithNewline) {
            appendText('\n');
        }
        i = match.EndIndex;
    }
    return outParts.join('').replace(/\r\n?/g, '\n').trim();
}

type HtmlTagMatch =
    | { Kind: 'tag'; Name: string; Closing: boolean; SelfClosing: boolean; EndIndex: number }
    | { Kind: 'none'; NoGtRemaining: boolean };

function matchHtmlTag(raw: string, lt: number): HtmlTagMatch {
    let pos = lt + 1;
    if (pos >= raw.length) return { Kind: 'none', NoGtRemaining: false };
    const closing = raw[pos] === '/';
    if (closing) pos++;
    const isDecl = !closing && raw[pos] === '!';
    if (isDecl) pos++;
    const nameStart = pos;
    if (pos >= raw.length || !isAsciiAlpha(raw.charCodeAt(pos))) return { Kind: 'none', NoGtRemaining: false };
    pos++;
    while (pos < raw.length && isTagNameChar(raw.charCodeAt(pos))) pos++;
    const name = raw.slice(nameStart, pos).toLowerCase();
    const afterName = raw[pos];
    if (afterName !== undefined && afterName !== '>' && afterName !== '/' && !isHtmlSpace(afterName)) {
        return { Kind: 'none', NoGtRemaining: false };
    }
    let quote: string | null = null;
    let sawGt = false;
    while (pos < raw.length) {
        const ch = raw[pos]!;
        if (quote) {
            if (ch === quote) quote = null;
            else if (ch === '>') sawGt = true;
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (ch === '<') {
            return { Kind: 'none', NoGtRemaining: false };
        } else if (ch === '>') {
            return { Kind: 'tag', Name: name, Closing: closing, SelfClosing: !closing && raw[pos - 1] === '/', EndIndex: pos + 1 };
        }
        pos++;
    }
    return { Kind: 'none', NoGtRemaining: !sawGt };
}

function isAsciiAlpha(ch: number): boolean {
    return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122);
}

function isTagNameChar(ch: number): boolean {
    return isAsciiAlpha(ch) || (ch >= 48 && ch <= 57) || ch === 45 || ch === 58;
}

function isHtmlSpace(ch: string): boolean {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function decodeBasicEntities(text: string, signal?: DiagramAbortSignalLike): string {
    if (!text.includes('&')) return text;
    const outParts: string[] = [];
    let i = 0;
    let steps = 0;
    while (i < text.length) {
        if ((++steps & (HTML_ABORT_CHECK_INTERVAL - 1)) === 0) AssertFormatNotAborted(signal);
        const amp = text.indexOf('&', i);
        if (amp < 0) { outParts.push(text.slice(i)); break; }
        if (amp > i) outParts.push(text.slice(i, amp));
        const maxSemi = Math.min(text.length, amp + MAX_ENTITY_TOKEN_LENGTH + 1);
        let semi = -1;
        for (let p = amp + 1; p < maxSemi; p++) {
            const code = text.charCodeAt(p);
            if (code === 59) { semi = p; break; }
            if (code === 38) break;
        }
        if (semi < 0) { outParts.push('&'); i = amp + 1; continue; }
        outParts.push(decodeEntityToken(text.slice(amp + 1, semi)));
        i = semi + 1;
    }
    return outParts.join('');
}

function hasNonEmptyRecord(record: Record<string, unknown> | undefined): boolean {
    return Boolean(record && Object.keys(record).length > 0);
}

/** Records honest loss diagnostics for document-level and page-level fields omitted by detached foreign writers. */
export function CollectUnemittedDocumentAndPageFieldLosses(
    doc: DiagramDocument,
    pages: readonly DiagramPage[],
    codePrefix: string,
    losses: DiagramFormatDiagnostic[],
    options: { SupportsDescription?: boolean; SupportsDirection?: boolean; SupportsPageSize?: boolean; SupportsPageBackground?: boolean } = {},
): void {
    const droppedDoc: string[] = [];
    if (!options.SupportsDescription && doc.Description?.trim()) droppedDoc.push('Description');
    if (!options.SupportsDirection && doc.Direction === 'vertical') droppedDoc.push('Direction');
    if (doc.GridSize !== undefined) droppedDoc.push('GridSize');
    if (doc.ShowGrid !== undefined) droppedDoc.push('ShowGrid');
    if (doc.Preset !== undefined) droppedDoc.push('Preset');
    if (doc.Theme !== undefined) droppedDoc.push('Theme');
    if (hasNonEmptyRecord(doc.Metadata)) droppedDoc.push('Metadata');
    if (droppedDoc.length > 0) {
        losses.push({
            Code: `${codePrefix}_DOCUMENT_METADATA_LOST`,
            Message: `Document field(s) (${droppedDoc.join(', ')}) cannot be represented in ${codePrefix} export.`,
        });
    }
    for (const page of pages) {
        const dropped: string[] = [];
        if (!options.SupportsPageSize && page.Size) dropped.push('Size');
        if (!options.SupportsPageBackground && page.BackgroundToken?.trim()) dropped.push('BackgroundToken');
        if (dropped.length > 0) {
            losses.push({
                Code: `${codePrefix}_PAGE_METADATA_LOST`,
                Message: `Page '${page.ID}' field(s) (${dropped.join(', ')}) cannot be represented in ${codePrefix} export.`,
                PageID: page.ID,
            });
        }
    }
}

/** Records honest loss diagnostics for DiagramPort metadata fields that a foreign exporter cannot preserve. */
export function CollectUnemittedPortFieldLosses(
    nodeId: string,
    port: DiagramPort,
    pageId: string,
    codePrefix: string,
    losses: DiagramFormatDiagnostic[],
    options: { SupportsLabel?: boolean } = {},
): void {
    const dropped: string[] = [];
    if (port.Direction !== 'both') dropped.push('Direction');
    if (!options.SupportsLabel) {
        if (port.Label !== undefined && port.Label.length > 0) dropped.push('Label');
    } else if (port.Label !== undefined && port.Label.length > 0 && port.Label.trim() !== port.Label) {
        dropped.push('Label');
    }
    if (port.Multiple !== undefined) dropped.push('Multiple');
    if (port.Disabled !== undefined) dropped.push('Disabled');
    if (port.Category !== undefined && port.Category.length > 0) dropped.push('Category');
    if (dropped.length > 0) {
        losses.push({
            Code: `${codePrefix}_PORT_METADATA_LOST`,
            Message: `Port '${port.ID}' on node '${nodeId}' field(s) (${dropped.join(', ')}) cannot be represented in ${codePrefix} export.`,
            PageID: pageId,
            ElementID: nodeId,
        });
    }
}

/** Records honest loss diagnostics for rich DiagramNode fields that detached foreign formats cannot serialize. */
export function CollectUnemittedNodeFieldLosses(
    node: DiagramNode,
    pageId: string,
    codePrefix: string,
    losses: DiagramFormatDiagnostic[],
    options: { IncludeTargetPage?: boolean; IncludeAccentColor?: boolean; ExcludeSubtitle?: boolean } = {},
): void {
    const dropped: string[] = [];
    if (node.Type !== undefined && node.Type.length > 0) dropped.push('Type');
    if (!options.ExcludeSubtitle && node.Subtitle?.trim()) dropped.push('Subtitle');
    if (node.Description?.trim()) dropped.push('Description');
    if (node.Status && node.Status !== 'default') dropped.push('Status');
    if (node.StatusMessage?.trim()) dropped.push('StatusMessage');
    if (node.Badges && node.Badges.length > 0) dropped.push('Badges');
    if (node.Icon?.trim()) dropped.push('Icon');
    if (options.IncludeAccentColor && node.AccentColor?.trim()) dropped.push('AccentColor');
    if (node.Locked === true) dropped.push('Locked');
    if (node.Collapsed === true) dropped.push('Collapsed');
    if (hasNonEmptyRecord(node.Data)) dropped.push('Data');
    if (dropped.length > 0) {
        losses.push({
            Code: `${codePrefix}_NODE_METADATA_LOST`,
            Message: `Node '${node.ID}' field(s) (${dropped.join(', ')}) cannot be represented in ${codePrefix} export.`,
            PageID: pageId,
            ElementID: node.ID,
        });
    }
    if (options.IncludeTargetPage && node.TargetPageID) {
        losses.push({
            Code: `${codePrefix}_PAGE_REFERENCE_TARGET_LOST`,
            Message: `Page-reference target '${node.TargetPageID}' on node '${node.ID}' cannot be represented in ${codePrefix} export.`,
            PageID: pageId,
            ElementID: node.ID,
        });
    }
}

/** Records honest loss diagnostics for rich DiagramGroup, DiagramEdge, and DiagramAnnotation fields omitted by foreign writers. */
export function CollectUnemittedGroupFieldLosses(
    group: DiagramGroup,
    pageId: string,
    codePrefix: string,
    losses: DiagramFormatDiagnostic[],
    options: { IncludeAccentColor?: boolean; SupportsVerticalOrientation?: boolean } = {},
): void {
    const dropped: string[] = [];
    if (group.Subtitle?.trim()) dropped.push('Subtitle');
    if (group.Locked === true) dropped.push('Locked');
    if (group.Collapsed === true) dropped.push('Collapsed');
    if (group.Orientation && !(options.SupportsVerticalOrientation && group.Orientation === 'vertical')) dropped.push('Orientation');
    if (options.IncludeAccentColor && group.AccentColor?.trim()) dropped.push('AccentColor');
    if (group.Padding !== undefined) dropped.push('Padding');
    if (group.HeaderHeight !== undefined) dropped.push('HeaderHeight');
    if (hasNonEmptyRecord(group.Data)) dropped.push('Data');
    if (dropped.length > 0) {
        losses.push({
            Code: `${codePrefix}_GROUP_METADATA_LOST`,
            Message: `Group '${group.ID}' field(s) (${dropped.join(', ')}) cannot be represented in ${codePrefix} export.`,
            PageID: pageId,
            ElementID: group.ID,
        });
    }
}

export function CollectUnemittedEdgeFieldLosses(edge: DiagramEdge, pageId: string, codePrefix: string, losses: DiagramFormatDiagnostic[]): void {
    const dropped: string[] = [];
    if (edge.LabelDetail?.trim()) dropped.push('LabelDetail');
    if (edge.Animated === true) dropped.push('Animated');
    if (hasNonEmptyRecord(edge.Data)) dropped.push('Data');
    if (dropped.length > 0) {
        losses.push({
            Code: `${codePrefix}_EDGE_METADATA_LOST`,
            Message: `Edge '${edge.ID}' field(s) (${dropped.join(', ')}) cannot be represented in ${codePrefix} export.`,
            PageID: pageId,
            ElementID: edge.ID,
        });
    }
}

export function CollectUnemittedAnnotationFieldLosses(annotation: DiagramAnnotation, pageId: string, codePrefix: string, losses: DiagramFormatDiagnostic[]): void {
    const dropped: string[] = [];
    if (annotation.Tone) dropped.push('Tone');
    if (annotation.Locked === true) dropped.push('Locked');
    if (dropped.length > 0) {
        losses.push({
            Code: `${codePrefix}_ANNOTATION_METADATA_LOST`,
            Message: `Annotation '${annotation.ID}' field(s) (${dropped.join(', ')}) cannot be represented in ${codePrefix} export.`,
            PageID: pageId,
            ElementID: annotation.ID,
        });
    }
}

function decodeEntityToken(entity: string): string {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };
    if (Object.hasOwn(named, entity)) return named[entity]!;
    if (entity.startsWith('#x') || entity.startsWith('#X')) return safeCodePointStr(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith('#')) return safeCodePointStr(Number.parseInt(entity.slice(1), 10));
    return `&${entity};`;
}

function safeCodePointStr(cp: number): string {
    if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '';
    return !(cp < 0x20 && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d) && cp !== 0xfffe && cp !== 0xffff ? String.fromCodePoint(cp) : '';
}

export function ResolveConcreteExportTheme(
    docTokens?: Partial<DiagramSvgExportTheme>,
    overrideTokens?: Partial<DiagramSvgExportTheme>,
): DiagramSvgExportTheme {
    const merged: DiagramSvgExportTheme = { ...CONCRETE_EXPORT_PALETTE, ...docTokens, ...overrideTokens };
    for (const [role, value] of Object.entries(merged)) AssertConcreteColor(value, `Theme.${role}`);
    return merged;
}

export function AssertConcreteColor(value: string, label: string): string {
    const trimmed = value.trim();
    if (!trimmed || UNRESOLVED_COLOR_RE.test(trimmed)) FailFormat('UNRESOLVED_COLOR', `${label} must be a concrete color value, got '${value}'.`);
    CheckDiagramColor(trimmed, label);
    return trimmed;
}

export function SanitizeImportedColor(raw: string | undefined): string | undefined {
    const trimmed = raw?.trim();
    if (!trimmed || trimmed.toLowerCase() === 'none' || UNRESOLVED_COLOR_RE.test(trimmed)) return undefined;
    try { CheckDiagramColor(trimmed, 'color'); return trimmed; } catch { return undefined; }
}

export function ResolveConcreteColorOrFallback(raw: string | undefined, fallback: string): string {
    return SanitizeImportedColor(raw) ?? fallback;
}

export function ParseBoundedJson(raw: string, maxBytes: number, maxDepth: number, maxTokens: number, file?: string): unknown {
    const byteLength = MeasureUtf8ByteLength(raw);
    if (byteLength > maxBytes) FailFormat('JSON_BYTE_LIMIT_EXCEEDED', `JSON input (${byteLength} bytes) exceeds limit (${maxBytes} bytes).`, undefined, file ? { File: file } : undefined);
    preflightJsonTokens(raw, maxDepth, maxTokens, undefined, file);
    try {
        const parsed: unknown = JSON.parse(raw);
        verifyParsedJsonNumbers(parsed, file);
        return parsed;
    } catch (error) {
        if (error instanceof DiagramFormatError) throw error;
        FailFormat('JSON_SYNTAX_ERROR', 'Malformed JSON input.', undefined, file ? { File: file } : undefined);
    }
}

/** Validates that a serialized JSON string fits within depth and token budgets, throwing a typed `DiagramFormatError`. */
export function AssertBoundedJsonTokens(
    raw: string,
    maxDepth: number,
    maxTokens: number,
    format: DiagramFormatId,
    file?: string,
): number {
    return preflightJsonTokens(raw, maxDepth, maxTokens, format, file);
}

export interface ProjectedImportTokenOptions {
    PagesCount: number;
    LayersCount: number;
    Nodes: readonly DiagramNode[];
    Groups: readonly DiagramGroup[];
    Edges: readonly DiagramEdge[];
    Annotations: readonly DiagramAnnotation[];
    NodeAlwaysHasAccent: boolean;
    GroupAlwaysHasAccent: boolean;
    PreserveNodeGroupId: boolean;
    PreserveNodeSubtitle: boolean;
    PreserveNodeTargetPageId: boolean;
    PreserveGroupParentId: boolean;
    PreservePageSize: boolean;
    AnnotationsBecomeNodes: boolean;
    LabelAnnotationsStayAnnotations?: boolean;
    EdgeAlwaysHasRouting: boolean;
    EdgeAlwaysHasLineStyle: boolean;
    EdgeAlwaysHasColor: boolean;
    EdgeAlwaysHasStrokeWidth: boolean;
    SwimlaneGroupAlwaysHasAccent?: boolean;
}

const DOC_ROOT_BASE_TOKENS = 27; // Compact root object wrapper + 5 scalar fields + 5 array keys/brackets
const ANNOTATIONS_ARRAY_WRAPPER_TOKENS = 3; // "Annotations": [ ... ]
const PAGE_BASE_TOKENS = 8; // { ID, Name, Order }
const PAGE_SIZE_TOKENS = 7; // Size: { Width, Height }
const LAYER_BASE_TOKENS = 14; // { ID, PageID, Name, Order, Visible, Locked }
const NODE_BASE_TOKENS = 31; // { ID, PageID, LayerID, ZIndex, Kind, Label, Position:{X,Y}, Size:{Width,Height}, Ports:[] }
const GROUP_BASE_TOKENS = 26; // { ID, PageID, LayerID, ZIndex, Kind, Label, Position:{X,Y}, Size:{Width,Height} }
const EDGE_BASE_TOKENS = 18; // { ID, PageID, LayerID, ZIndex, SourceNodeID, TargetNodeID, StartMarker, EndMarker }
const ANNOTATION_BASE_TOKENS = 26; // { ID, PageID, LayerID, ZIndex, Kind, Text, Position:{X,Y}, Size:{Width,Height} }
const WAYPOINTS_ARRAY_WRAPPER_TOKENS = 3; // "Waypoints": [ ... ]
const WAYPOINT_OBJECT_TOKENS = 6; // { "X": n, "Y": n }
const SCALAR_FIELD_TOKENS = 2; // "Key": value
const ANCHOR_OBJECT_TOKENS = 9; // "Anchor": { "Kind", "PageID", "ElementID" }

/**
 * Verifies that the native `DiagramDocument` reconstructed by re-importing an exported artifact
 * will stay within `model-validation.ts`'s `DIAGRAM_BASE_TOKENS` and caller `JsonMaxTokens` ceilings.
 */
export function AssertProjectedImportNativeTokenBudget(
    format: DiagramFormatId,
    limits: Readonly<DiagramFormatLimits>,
    opts: ProjectedImportTokenOptions,
    file?: string,
): void {
    const baseCap = Math.min(limits.JsonMaxTokens, DIAGRAM_BASE_TOKENS);
    const totalCap = DIAGRAM_JSON_TOKENS;
    let baseTokens = DOC_ROOT_BASE_TOKENS;
    let portTokens = 0;

    baseTokens += opts.PagesCount * (PAGE_BASE_TOKENS + (opts.PreservePageSize ? PAGE_SIZE_TOKENS : 0));
    baseTokens += opts.LayersCount * LAYER_BASE_TOKENS;

    let projectedAnnotationCount = 0;
    for (const n of opts.Nodes) {
        let nt = NODE_BASE_TOKENS;
        if (opts.NodeAlwaysHasAccent || n.AccentColor) nt += SCALAR_FIELD_TOKENS;
        if (opts.PreserveNodeGroupId && n.GroupID) nt += SCALAR_FIELD_TOKENS;
        if (opts.PreserveNodeSubtitle && n.Subtitle) nt += SCALAR_FIELD_TOKENS;
        if (opts.PreserveNodeTargetPageId && n.Kind === 'page-reference' && n.TargetPageID) nt += SCALAR_FIELD_TOKENS;
        baseTokens += nt;
        for (const p of n.Ports) portTokens += 2 + 2 * Object.keys(p).length;
    }

    for (const g of opts.Groups) {
        let gt = GROUP_BASE_TOKENS;
        if (opts.PreserveGroupParentId && g.ParentGroupID) gt += SCALAR_FIELD_TOKENS;
        if (opts.GroupAlwaysHasAccent || (opts.SwimlaneGroupAlwaysHasAccent && g.Kind === 'swimlane')) gt += SCALAR_FIELD_TOKENS;
        if (opts.SwimlaneGroupAlwaysHasAccent && g.Kind === 'swimlane' && g.Orientation === 'vertical') gt += SCALAR_FIELD_TOKENS;
        baseTokens += gt;
    }

    for (const e of opts.Edges) {
        let et = EDGE_BASE_TOKENS;
        if (opts.EdgeAlwaysHasRouting || e.Routing === 'straight') et += SCALAR_FIELD_TOKENS;
        if (opts.EdgeAlwaysHasLineStyle || e.LineStyle) et += SCALAR_FIELD_TOKENS;
        if (opts.EdgeAlwaysHasColor || e.Color) et += SCALAR_FIELD_TOKENS;
        if (opts.EdgeAlwaysHasStrokeWidth || e.StrokeWidth !== undefined) et += SCALAR_FIELD_TOKENS;
        if (e.Label?.trim()) et += SCALAR_FIELD_TOKENS;
        if (e.SourcePortID) et += SCALAR_FIELD_TOKENS;
        if (e.TargetPortID) et += SCALAR_FIELD_TOKENS;
        if (e.SourceSide && e.SourceSide !== 'auto') et += SCALAR_FIELD_TOKENS;
        if (e.TargetSide && e.TargetSide !== 'auto') et += SCALAR_FIELD_TOKENS;
        if (e.SourceCardinality) et += SCALAR_FIELD_TOKENS;
        if (e.TargetCardinality) et += SCALAR_FIELD_TOKENS;
        if (e.Waypoints && e.Waypoints.length > 0) et += WAYPOINTS_ARRAY_WRAPPER_TOKENS + e.Waypoints.length * WAYPOINT_OBJECT_TOKENS;
        baseTokens += et;
    }

    for (const a of opts.Annotations) {
        const staysAnn = !opts.AnnotationsBecomeNodes || (opts.LabelAnnotationsStayAnnotations === true && a.Kind === 'label');
        if (staysAnn) {
            projectedAnnotationCount++;
            baseTokens += ANNOTATION_BASE_TOKENS + (a.Anchor ? ANCHOR_OBJECT_TOKENS : 0);
        } else {
            baseTokens += NODE_BASE_TOKENS + (opts.NodeAlwaysHasAccent ? SCALAR_FIELD_TOKENS : 0);
        }
    }
    if (projectedAnnotationCount > 0) baseTokens += ANNOTATIONS_ARRAY_WRAPPER_TOKENS;

    if (baseTokens > baseCap || baseTokens + portTokens > totalCap) {
        FailFormat(
            'JSON_TOKEN_LIMIT_EXCEEDED',
            `Exported ${format} diagram would require ~${baseTokens} re-imported native JSON tokens, exceeding budget (${baseCap}).`,
            format,
            file ? { File: file } : undefined,
        );
    }
}

/** Counts approximate XML streaming events (open, close, text) in a serialized XML document in O(n) time. */
export function CountSerializedXmlEvents(xml: string): number {
    let events = 0;
    let i = 0;
    let inText = false;
    while (i < xml.length) {
        if (xml.charCodeAt(i) === 60) { // '<'
            if (inText) {
                events++;
                inText = false;
            }
            const next = xml.charCodeAt(i + 1);
            if (next === 63 || next === 33) { // '<?xml ...?>' or '<!-- ... -->'
                const close = xml.indexOf('>', i + 2);
                i = close >= 0 ? close + 1 : xml.length;
                continue;
            }
            const isClosing = next === 47; // '/'
            let j = i + 1;
            let quote = 0;
            while (j < xml.length) {
                const c = xml.charCodeAt(j);
                if (quote !== 0) {
                    if (c === quote) quote = 0;
                } else if (c === 34 || c === 39) {
                    quote = c;
                } else if (c === 62) { // '>'
                    break;
                }
                j++;
            }
            const isSelfClosing = !isClosing && j > i + 1 && xml.charCodeAt(j - 1) === 47;
            events += isSelfClosing ? 2 : 1;
            i = j < xml.length ? j + 1 : xml.length;
        } else {
            inText = true;
            i++;
        }
    }
    if (inText) events++;
    return events;
}

function preflightJsonTokens(raw: string, maxDepth: number, maxTokens: number, format?: DiagramFormatId, file?: string): number {
    const stack: Set<string>[] = [];
    let tokens = 0;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i]!;
        if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',' || ch === ':') continue;
        if (++tokens > maxTokens) FailFormat('JSON_TOKEN_LIMIT_EXCEEDED', `JSON token limit (${maxTokens}) exceeded.`, format, { File: file, Offset: i });
        if (ch === '{' || ch === '[') {
            if (stack.length >= maxDepth) FailFormat('JSON_DEPTH_LIMIT_EXCEEDED', `JSON depth limit (${maxDepth}) exceeded.`, format, { File: file, Offset: i });
            stack.push(new Set<string>());
        } else if (ch === '}' || ch === ']') {
            stack.pop();
        } else if (ch === '"') {
            const start = i;
            while (++i < raw.length && raw[i] !== '"') if (raw[i] === '\\') i++;
            if (i >= raw.length) FailFormat('JSON_SYNTAX_ERROR', 'Unterminated JSON string.', format, { File: file, Offset: start });
            let look = i + 1;
            while (look < raw.length && (raw[look] === ' ' || raw[look] === '\t' || raw[look] === '\n' || raw[look] === '\r')) look++;
            if (raw[look] === ':') {
                let key: string;
                try { key = JSON.parse(raw.slice(start, i + 1)) as string; }
                catch { FailFormat('JSON_SYNTAX_ERROR', 'Malformed JSON object key.', format, { File: file, Offset: start }); }
                if (FORBIDDEN_JSON_KEYS.has(key)) FailFormat('JSON_FORBIDDEN_KEY', `Forbidden JSON key '${key}'.`, format, { File: file, Offset: start });
                const currentKeys = stack[stack.length - 1];
                if (currentKeys?.has(key)) FailFormat('JSON_DUPLICATE_KEY', `Duplicate JSON key '${key}'.`, format, { File: file, Offset: start });
                currentKeys?.add(key);
            }
        } else {
            while (i + 1 < raw.length && /[a-zA-Z0-9.+-]/.test(raw[i + 1]!)) i++;
        }
    }
    return tokens;
}

function verifyParsedJsonNumbers(value: unknown, file?: string): void {
    const stack: unknown[] = [value];
    while (stack.length > 0) {
        const cur = stack.pop();
        if (typeof cur === 'number') {
            if (!Number.isFinite(cur)) FailFormat('JSON_NON_FINITE_NUMBER', 'JSON contains a non-finite number.', undefined, { File: file });
        } else if (Array.isArray(cur)) {
            for (const item of cur) stack.push(item);
        } else if (typeof cur === 'object' && cur !== null) {
            for (const val of Object.values(cur as Record<string, unknown>)) stack.push(val);
        }
    }
}

export function IsZipSignature(bytes: Uint8Array): boolean {
    return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05);
}

export function DetectUnsupportedBinaryFormat(bytes: Uint8Array): 'png' | 'pdf' | null {
    if (bytes.byteLength >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'png';
    if (bytes.byteLength >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) return 'pdf';
    return null;
}

function isStemTrimCode(code: number): boolean {
    return code === 46 || code === 45 || code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11 || code === 0xa0;
}

const KNOWN_DIAGRAM_EXTENSIONS: readonly string[] = [
    '.drawio.xml', '.lucid.json', '.vsdx', '.drawio', '.lucid', '.mmd', '.mermaid', '.svg', '.json', '.xml',
];

function stripKnownDiagramExtension(name: string): string {
    const lower = name.toLowerCase();
    for (const ext of KNOWN_DIAGRAM_EXTENSIONS) {
        if (lower.endsWith(ext)) {
            return name.slice(0, name.length - ext.length);
        }
    }
    return name;
}

export function SanitizeExportFileStem(rawName: string | undefined, fallback = 'diagram', stripKnownExtension = true): string {
    let cleaned = String(rawName ?? '')
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .replace(/[<>:"/\\|?*]+/g, '-')
        .trim();
    if (stripKnownExtension) {
        cleaned = stripKnownDiagramExtension(cleaned);
    }
    let start = 0;
    let end = cleaned.length;
    while (start < end && isStemTrimCode(cleaned.charCodeAt(start))) start++;
    while (end > start && isStemTrimCode(cleaned.charCodeAt(end - 1))) end--;
    return end > start ? cleaned.slice(start, Math.min(end, start + 120)) : fallback;
}

/** Resolves an export filename stem, stripping known diagram extensions only from explicit FileName input and never from document Title. */
export function ResolveExportFileStem(fileName: string | undefined, title: string | undefined, fallback = 'diagram'): string {
    if (fileName !== undefined && fileName.trim().length > 0) {
        return SanitizeExportFileStem(fileName, fallback, true);
    }
    return SanitizeExportFileStem(title, fallback, false);
}
