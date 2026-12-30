/**
 * Strict payload validator for `MediaProjectSpec`.
 *
 * Enforces:
 * - Schema version (`'1.0'`), `MediaKind` discriminator, and integer tick timebase (`1000`)
 * - Serialized UTF-8 byte ceiling (`MEDIA_PROJECT_MAX_SERIALIZED_BYTES = 524_288`)
 * - Zero inline base64 media data URIs (`data:image/`, `data:video/`, `data:audio/`)
 * - Zero raw HTML source document blobs (`<!doctype html>`, `<html>`, `<script>`, etc.)
 * - Zero word-timing arrays (`WordTimings`) inside collaborative specs
 * - Valid fractional `OrderKey`s, non-negative integer ticks, and `[0..1]` image region bounds
 */

import { IsValidOrderKey } from './media-order-key.js';
import {
  MEDIA_PROJECT_MAX_SERIALIZED_BYTES,
  MEDIA_PROJECT_SPEC_VERSION,
  MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS,
  MEDIA_TICKS_PER_SECOND,
  type AudioProductionSpec,
  type ImageOutputFormat,
  type ImageProductionSpec,
  type MediaBeatSpec,
  type MediaKind,
  type MediaNarrationLineMeta,
  type MediaProjectSpec,
  type VideoProductionSpec,
} from './media-project-spec.js';
import { ComputeAudioEffectiveDurationTicks, ComputeMediaMasterTimeline } from './media-timeline.js';

/** Machine-readable validation error code emitted by {@link ValidateMediaProjectSpec}. */
export type MediaValidationCode =
  | 'INVALID_ROOT'
  | 'INVALID_VERSION'
  | 'INVALID_MEDIA_KIND'
  | 'INVALID_TIMEBASE'
  | 'PAYLOAD_TOO_LARGE'
  | 'PROHIBITED_BASE64_MEDIA'
  | 'PROHIBITED_RAW_HTML'
  | 'PROHIBITED_WORD_TIMINGS'
  | 'INVALID_ORDER_KEY'
  | 'INVALID_TICKS'
  | 'INVALID_REGION_BOUNDS'
  | 'DURATION_EXCEEDS_CAP'
  | 'INVALID_FIELD';

/** Single validation finding reported by {@link ValidateMediaProjectSpec}. */
export interface MediaValidationIssue {
  Code: MediaValidationCode;
  Path: string;
  Message: string;
}

/** Structured result returned by {@link ValidateMediaProjectSpec}. */
export interface MediaValidationResult {
  Valid: boolean;
  Errors: MediaValidationIssue[];
  SerializedByteLength: number;
}

const VALID_MEDIA_KINDS: ReadonlySet<string> = new Set<MediaKind>(['image', 'video', 'audio']);
const VALID_IMAGE_FORMATS: ReadonlySet<string> = new Set<ImageOutputFormat>(['png', 'webp', 'svg']);
const VALID_IMAGE_EDIT_MODES: ReadonlySet<string> = new Set([
  'generate',
  'variation',
  'inpaint',
  'restyle',
]);
const VALID_IMAGE_STYLE_PRESETS: ReadonlySet<string> = new Set([
  'photorealistic',
  'editorial',
  'illustration',
  'isometric',
  'product-hero',
  'diagram-visual',
  'custom',
]);
const VALID_IMAGE_ASPECT_RATIOS: ReadonlySet<string> = new Set([
  '16:9',
  '1:1',
  '4:5',
  '9:16',
  '3:2',
  '21:9',
]);

const VALID_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'artifact',
  'file',
  'url',
  'brand-asset',
  'query',
  'view',
  'other',
]);
const VALID_DATA_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'Query',
  'View',
  'Artifact',
  'Inline',
]);
const VALID_AUDIO_TRACK_KINDS: ReadonlySet<string> = new Set([
  'music',
  'sfx',
  'ambience',
  'voice-bed',
]);

const BASE64_MEDIA_URI_PATTERN = /data:(?:image|video|audio)\//i;
const GENERIC_BASE64_DATA_URI_PATTERN = /data:[^,\s]{0,128};base64,/i;
const MIN_RAW_BASE64_STANDALONE_LENGTH = 256; // 256+ unbroken base64 chars (~192+ binary bytes) catches raw binary blobs while ignoring hashes/UUIDs
const MIN_RAW_BASE64_EMBEDDED_LENGTH = 512; // 512+ unbroken base64 chars embedded in prose/JSON catches smuggled raw binary payloads
const MIN_WRAPPED_BASE64_LINE_LENGTH = 60; // 60+ char uniform lines match standard wrapped base64 (64-char PEM, 72/76-char MIME, 80-char) while ignoring word lists
const BASE64_PREFIX_DECODE_CHARS = 24; // 24 base64 chars decode up to 18 header bytes for binary file magic checks
const BASE64_STANDARD_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_BODY_LINE_PATTERN = /^[A-Za-z0-9+/_-]+$/;
const STANDALONE_BASE64_PATTERN = /^[A-Za-z0-9+/_-]+={0,2}$/;
const RAW_HTML_DOC_TAGS: ReadonlySet<string> = new Set([
  'html',
  'head',
  'body',
  'script',
  'style',
  'iframe',
  'svg',
]);
const RAW_HTML_ROOT_TAGS: ReadonlySet<string> = new Set(['html', 'head', 'body']);
const RAW_HTML_SELF_CLOSING_EXEC_TAGS: ReadonlySet<string> = new Set(['script', 'iframe']);
const RAW_HTML_NESTED_CHILD_TAGS: ReadonlySet<string> = new Set([
  'head',
  'body',
  'meta',
  'title',
  'link',
  'style',
  'script',
  'div',
  'section',
  'main',
  'svg',
]);
const PROHIBITED_BASE64_KEYS: ReadonlySet<string> = new Set([
  'inlinebase64',
  'database64',
  'imagebase64',
  'audiobase64',
  'videobase64',
  'binarybase64',
  'base64',
  'base64data',
  'base64content',
  'b64',
  'b64_json',
  'b64json',
  'imagebytes',
  'audiobytes',
  'videobytes',
  'binarybytes',
  'rawbytes',
  'imagedata',
]);
const PROHIBITED_WORD_TIMING_KEYS: ReadonlySet<string> = new Set([
  'wordtimings',
  'word_timings',
]);

const ALLOWED_IMAGE_ITERATION_FIELDS: ReadonlySet<string> = new Set([
  'IterationID',
  'OrderKey',
  'ParentIterationID',
  'Prompt',
  'RevisedPrompt',
  'EditMode',
  'SourceVariantID',
  'MaskFileID',
  'ModelName',
  'Parameters',
  'CreatedAt',
  'DeletedAt',
]);
const ALLOWED_IMAGE_VARIANT_FIELDS: ReadonlySet<string> = new Set([
  'VariantID',
  'IterationID',
  'RenditionID',
  'FileID',
  'Width',
  'Height',
  'Format',
  'IsSelected',
  'IsPublished',
  'Label',
  'ReviewNotes',
  'Provenance',
  'CreatedAt',
  'DeletedAt',
]);
const ALLOWED_IMAGE_PROVENANCE_FIELDS: ReadonlySet<string> = new Set([
  'PromptRunID',
  'ModelID',
  'ModelName',
  'Seed',
  'Revision',
  'Cost',
  'C2PA',
]);
const ALLOWED_IMAGE_ANNOTATION_FIELDS: ReadonlySet<string> = new Set([
  'AnnotationID',
  'VariantID',
  'RenditionID',
  'X',
  'Y',
  'Width',
  'Height',
  'Label',
  'Note',
  'ConversationID',
  'CreatedAt',
  'DeletedAt',
]);
const ALLOWED_RENDITION_FIELDS: ReadonlySet<string> = new Set([
  'RenditionID',
  'FileID',
  'OutputArtifactVersionID',
  'RecipeKey',
  'Format',
  'Width',
  'Height',
  'DurationTicks',
  'SizeBytes',
  'Status',
  'CreatedAt',
  'DeletedAt',
]);

const MAX_SCAN_DEPTH = 32; // Recursion ceiling guarding against deeply nested adversarial JSON payloads
const MAX_ERROR_KEY_PREVIEW_CHARS = 80; // Truncates oversized JSON keys in validation diagnostics to prevent log/frame echo
const ERROR_KEY_PREFIX_CHARS = 64; // Retained prefix length before length summary when truncating oversized keys

function formatSafeKeyForError(key: string): string {
  if (key.length <= MAX_ERROR_KEY_PREVIEW_CHARS) {
    return key;
  }
  const preview = key.slice(0, ERROR_KEY_PREFIX_CHARS).replace(/[\r\n]+/g, ' ');
  return `${preview}...[len=${key.length}]`;
}

/** Options controlling how {@link ScanValueForProhibitedMediaContent} scans decoded JSON values. */
export interface ProhibitedContentScanOptions {
  /** Skip unbroken raw-base64 string checks (reserved for server-owned Yjs version-vector metadata). */
  SkipRawBase64RunCheck?: boolean;
}

/** Options controlling how {@link ValidateMediaProjectSpec} evaluates payload limits. */
export interface ValidateMediaProjectSpecOptions {
  /**
   * When `true`, skips the 512 KiB byte-cap early return and evaluates all structural and
   * prohibited-content rules. Reserved for server-side post-merge recovery inspection.
   */
  SkipSizeCapCheck?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isAsciiLetterCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigitCode(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAsciiWordCode(code: number): boolean {
  return isAsciiLetterCode(code) || isAsciiDigitCode(code) || code === 95; // '_'
}

function isAsciiWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

function isAttrNameCode(code: number): boolean {
  return isAsciiLetterCode(code) || isAsciiDigitCode(code) || code === 58 || code === 45; // ':' or '-'
}

function isBase64BodyCode(code: number): boolean {
  return (
    isAsciiLetterCode(code) ||
    isAsciiDigitCode(code) ||
    code === 43 || // '+'
    code === 47 || // '/'
    code === 95 || // '_'
    code === 45 // '-'
  );
}

function isEmbeddedBase64LeftBoundary(code: number): boolean {
  return (
    isAsciiWhitespaceCode(code) ||
    code === 44 || // ','
    code === 58 || // ':'
    code === 59 || // ';'
    code === 39 || // "'"
    code === 34 || // '"'
    code === 40 || // '('
    code === 123 || // '{'
    code === 91 // '['
  );
}

function isEmbeddedBase64RightBoundary(code: number): boolean {
  return (
    isAsciiWhitespaceCode(code) ||
    code === 44 || // ','
    code === 59 || // ';'
    code === 39 || // "'"
    code === 34 || // '"'
    code === 125 || // '}'
    code === 41 || // ')'
    code === 93 // ']'
  );
}

/** Single-pass O(N) detector for embedded `>= 512`-char base64 runs delimited by prose/JSON boundaries. */
function containsEmbeddedRawBase64Run(text: string): boolean {
  const len = text.length;
  let i = 0;
  while (i < len) {
    if (i > 0 && !isEmbeddedBase64LeftBoundary(text.charCodeAt(i - 1))) {
      i++;
      continue;
    }
    const start = i;
    while (i < len && isBase64BodyCode(text.charCodeAt(i))) {
      i++;
    }
    const bodyLen = i - start;
    if (bodyLen >= MIN_RAW_BASE64_EMBEDDED_LENGTH) {
      let padEnd = i;
      if (padEnd < len && text.charCodeAt(padEnd) === 61) padEnd++; // '='
      if (padEnd < len && text.charCodeAt(padEnd) === 61) padEnd++; // '=='
      if (padEnd === len || isEmbeddedBase64RightBoundary(text.charCodeAt(padEnd))) {
        return true;
      }
      i = padEnd;
    } else if (i === start) {
      i++;
    }
  }
  return false;
}

/** Single-pass O(N) detector for `<!doctype html\b` (case-insensitive). */
function containsHtmlDoctype(text: string): boolean {
  const len = text.length;
  let pos = 0;
  while (pos < len) {
    const lt = text.indexOf('<', pos);
    if (lt === -1 || lt + 14 > len) {
      return false;
    }
    if (text.charCodeAt(lt + 1) === 33) {
      // '!'
      if (text.slice(lt + 2, lt + 9).toLowerCase() === 'doctype') {
        let j = lt + 9;
        while (j < len && isAsciiWhitespaceCode(text.charCodeAt(j))) {
          j++;
        }
        if (
          j > lt + 9 &&
          j + 4 <= len &&
          text.slice(j, j + 4).toLowerCase() === 'html' &&
          (j + 4 === len || !isAsciiWordCode(text.charCodeAt(j + 4)))
        ) {
          return true;
        }
      }
    }
    pos = lt + 1;
  }
  return false;
}

function readAsciiTagNameEnd(text: string, start: number): number {
  const len = text.length;
  let idx = start;
  while (idx < len && isAsciiLetterCode(text.charCodeAt(idx))) {
    idx++;
  }
  return idx;
}

function isTagNameBoundary(text: string, pos: number): boolean {
  if (pos >= text.length) {
    return false;
  }
  const code = text.charCodeAt(pos);
  return code === 62 || code === 47 || isAsciiWhitespaceCode(code); // '>', '/', or whitespace
}

function hasNestedRootChildTag(text: string, afterGtPos: number): boolean {
  const len = text.length;
  let j = afterGtPos;
  while (j < len && isAsciiWhitespaceCode(text.charCodeAt(j))) {
    j++;
  }
  if (j + 2 >= len || text.charCodeAt(j) !== 60) {
    return false;
  }
  const nameEnd = readAsciiTagNameEnd(text, j + 1);
  if (nameEnd === j + 1) {
    return false;
  }
  if (nameEnd < len && isAsciiWordCode(text.charCodeAt(nameEnd))) {
    return false;
  }
  return RAW_HTML_NESTED_CHILD_TAGS.has(text.slice(j + 1, nameEnd).toLowerCase());
}

interface HtmlTagScanCache {
  NextGt: number;
  NextDQuote: number;
  NextSQuote: number;
}

function findNextQuote(text: string, quoteCode: number, fromPos: number, cache: HtmlTagScanCache): number {
  if (quoteCode === 34) {
    if (cache.NextDQuote !== -1 && cache.NextDQuote < fromPos) {
      cache.NextDQuote = text.indexOf('"', fromPos);
    }
    return cache.NextDQuote;
  }
  if (cache.NextSQuote !== -1 && cache.NextSQuote < fromPos) {
    cache.NextSQuote = text.indexOf("'", fromPos);
  }
  return cache.NextSQuote;
}

interface TagBodyScanOutcome {
  Completed: boolean;
  HasAttribute: boolean;
  IsSelfClosing: boolean;
  ResumeAt: number;
}

/**
 * Single-pass tag-body scanner over `[nameEnd, nextGt)`. Stops immediately at any unquoted `<`
 * so the caller resumes directly at that `<` and every byte in `text` is scanned at most once.
 */
function scanOpeningTagBody(
  text: string,
  nameEnd: number,
  nextGt: number,
  cache: HtmlTagScanCache,
): TagBodyScanOutcome {
  let j = nameEnd;
  let hasAttribute = false;
  let isSelfClosing = false;

  while (j < nextGt) {
    while (j < nextGt && isAsciiWhitespaceCode(text.charCodeAt(j))) {
      j++;
    }
    if (j >= nextGt) {
      break;
    }
    const ch = text.charCodeAt(j);
    if (ch === 60) {
      // Unquoted '<' before '>': abort this candidate tag and let outer loop resume here
      return { Completed: false, HasAttribute: false, IsSelfClosing: false, ResumeAt: j };
    }
    if (ch === 47) {
      // '/'
      j++;
      while (j < nextGt && isAsciiWhitespaceCode(text.charCodeAt(j))) {
        j++;
      }
      if (j === nextGt) {
        isSelfClosing = true;
        break;
      }
      continue;
    }
    if (isAsciiLetterCode(ch)) {
      j++;
      while (j < nextGt && isAttrNameCode(text.charCodeAt(j))) {
        j++;
      }
      while (j < nextGt && isAsciiWhitespaceCode(text.charCodeAt(j))) {
        j++;
      }
      if (j < nextGt && text.charCodeAt(j) === 61) {
        // '='
        j++;
        while (j < nextGt && isAsciiWhitespaceCode(text.charCodeAt(j))) {
          j++;
        }
        if (j < nextGt) {
          const valCode = text.charCodeAt(j);
          if (valCode === 60) {
            return { Completed: false, HasAttribute: false, IsSelfClosing: false, ResumeAt: j };
          }
          if (valCode === 34 || valCode === 39) {
            const closeQuote = findNextQuote(text, valCode, j + 1, cache);
            if (closeQuote !== -1 && closeQuote < nextGt) {
              hasAttribute = true;
              j = closeQuote + 1;
              continue;
            }
          }
          const valStart = j;
          while (j < nextGt && !isAsciiWhitespaceCode(text.charCodeAt(j)) && text.charCodeAt(j) !== 60) {
            j++;
          }
          if (j > valStart) {
            hasAttribute = true;
          }
        }
      }
      continue;
    }
    j++;
  }

  return {
    Completed: true,
    HasAttribute: hasAttribute,
    IsSelfClosing: isSelfClosing,
    ResumeAt: nextGt + 1,
  };
}

/** Computes exact UTF-8 byte length of a string in both browser and Node environments. */
export function MeasureUtf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Returns `true` when `text` contains an inline media data URI (`data:image/`, `data:video/`,
 * `data:audio/`) or any base64-encoded data URI (`data:*;base64,`).
 */
export function ContainsProhibitedMediaDataUri(text: string): boolean {
  return BASE64_MEDIA_URI_PATTERN.test(text) || GENERIC_BASE64_DATA_URI_PATTERN.test(text);
}

function decodeBase64Prefix(base64Text: string): Uint8Array {
  const limit = Math.min(base64Text.length, BASE64_PREFIX_DECODE_CHARS);
  const sextets: number[] = [];
  for (let i = 0; i < limit; i++) {
    const ch = base64Text[i];
    if (ch === '=') {
      break;
    }
    const normalized = ch === '-' ? '+' : ch === '_' ? '/' : ch;
    const idx = BASE64_STANDARD_ALPHABET.indexOf(normalized);
    if (idx === -1) {
      return new Uint8Array(0);
    }
    sextets.push(idx);
  }
  const bytes: number[] = [];
  for (let i = 0; i + 1 < sextets.length; i += 4) {
    const a = sextets[i];
    const b = sextets[i + 1];
    bytes.push((a << 2) | (b >> 4));
    if (i + 2 < sextets.length) {
      const c = sextets[i + 2];
      bytes.push(((b & 0x0f) << 4) | (c >> 2));
      if (i + 3 < sextets.length) {
        const d = sextets[i + 3];
        bytes.push(((c & 0x03) << 6) | d);
      }
    }
  }
  return Uint8Array.from(bytes);
}

function bytesMatchAt(bytes: Uint8Array, offset: number, expected: ReadonlyArray<number>): boolean {
  if (bytes.length < offset + expected.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected[i]) {
      return false;
    }
  }
  return true;
}

/** Detects decoded binary file magic headers (PNG, JPEG, GIF, WEBP/WAV/AVI, MP3, OGG, FLAC, MP4/ISO BMFF, WebM, PDF, ZIP, GZIP). */
function hasKnownBinaryMagicHeader(base64Text: string): boolean {
  if (base64Text.length % 4 === 1) {
    return false;
  }
  const b = decodeBase64Prefix(base64Text);
  if (b.length < 4) {
    return false;
  }
  // PNG, JPEG, GIF87a/GIF89a, WebM/MKV EBML, OGG, FLAC, PDF, ZIP, GZIP
  if (
    bytesMatchAt(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ||
    bytesMatchAt(b, 0, [0xff, 0xd8, 0xff]) ||
    bytesMatchAt(b, 0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]) ||
    bytesMatchAt(b, 0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    bytesMatchAt(b, 0, [0x1a, 0x45, 0xdf, 0xa3]) ||
    bytesMatchAt(b, 0, [0x4f, 0x67, 0x67, 0x53]) ||
    bytesMatchAt(b, 0, [0x66, 0x4c, 0x61, 0x43]) ||
    bytesMatchAt(b, 0, [0x25, 0x50, 0x44, 0x46, 0x2d]) ||
    bytesMatchAt(b, 0, [0x50, 0x4b, 0x03, 0x04]) ||
    bytesMatchAt(b, 0, [0x1f, 0x8b, 0x08])
  ) {
    return true;
  }
  // RIFF container (WEBP / WAVE / AVI)
  if (
    bytesMatchAt(b, 0, [0x52, 0x49, 0x46, 0x46]) &&
    (bytesMatchAt(b, 8, [0x57, 0x45, 0x42, 0x50]) ||
      bytesMatchAt(b, 8, [0x57, 0x41, 0x56, 0x45]) ||
      bytesMatchAt(b, 8, [0x41, 0x56, 0x49, 0x20]))
  ) {
    return true;
  }
  // ISO BMFF (MP4 / MOV / M4A / AVIF / HEIF): 32-bit big-endian small box size + 'ftyp'
  if (bytesMatchAt(b, 0, [0x00, 0x00, 0x00]) && bytesMatchAt(b, 4, [0x66, 0x74, 0x79, 0x70])) {
    return true;
  }
  // MP3 ID3v2 header ('ID3' + version 2..4 + valid flags byte with low 4 bits cleared)
  return b.length >= 6 && bytesMatchAt(b, 0, [0x49, 0x44, 0x33]) && b[3] >= 2 && b[3] <= 4 && (b[5] & 0x0f) === 0;
}

/**
 * Returns `true` when all lines of a multi-line value represent wrapped base64 rather than a
 * newline-separated word list: requires every line to use only base64 characters (`=` only on
 * the final line), total length >= 256, and EITHER uniform long wrap width (>= 60 chars on all
 * non-final lines with final line <= wrap width) OR a decoded binary magic header.
 */
function isStandaloneWrappedBase64(lines: ReadonlyArray<string>): boolean {
  if (lines.length < 2) {
    return false;
  }
  const lastIndex = lines.length - 1;
  let compactLen = 0;
  const firstLen = lines[0].length;
  let uniformLongLines = firstLen >= MIN_WRAPPED_BASE64_LINE_LENGTH;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length === 0) {
      return false;
    }
    const isLast = i === lastIndex;
    if (isLast ? !STANDALONE_BASE64_PATTERN.test(line) : !BASE64_BODY_LINE_PATTERN.test(line)) {
      return false;
    }
    if (uniformLongLines) {
      if (isLast ? line.length > firstLen : line.length !== firstLen) {
        uniformLongLines = false;
      }
    }
    compactLen += line.length;
  }

  if (compactLen < MIN_RAW_BASE64_STANDALONE_LENGTH) {
    return false;
  }
  if (uniformLongLines) {
    return true;
  }
  return hasKnownBinaryMagicHeader(lines.join(''));
}

/** Single-pass O(N) detector for a MIME/PEM-wrapped base64 block (`>= 512` chars) embedded inside multi-line prose. */
function containsEmbeddedWrappedBase64Block(lines: ReadonlyArray<string>): boolean {
  let i = 0;
  while (i < lines.length) {
    const first = lines[i];
    if (first.length < MIN_WRAPPED_BASE64_LINE_LENGTH || !BASE64_BODY_LINE_PATTERN.test(first)) {
      i++;
      continue;
    }
    const lineLen = first.length;
    let totalLen = lineLen;
    let j = i + 1;
    while (j < lines.length && lines[j].length === lineLen && BASE64_BODY_LINE_PATTERN.test(lines[j])) {
      totalLen += lineLen;
      j++;
    }
    if (j < lines.length && lines[j].length > 0 && lines[j].length <= lineLen && STANDALONE_BASE64_PATTERN.test(lines[j])) {
      totalLen += lines[j].length;
      j++;
    }
    if (j - i >= 2 && totalLen >= MIN_RAW_BASE64_EMBEDDED_LENGTH) {
      return true;
    }
    i = j;
  }
  return false;
}

/**
 * Returns `true` when `text` contains a raw base64 binary payload:
 * - Single-line standalone `>= 256` base64 chars with no whitespace
 * - Multi-line wrapped base64 (`>= 256` total chars) with uniform long lines (`>= 60` chars, e.g.
 *   64-char PEM or 76-char MIME) or a decoded binary file magic header — while permitting ordinary
 *   newline-separated word or tag lists
 * - Embedded unbroken (`>= 512` chars) or MIME/PEM-wrapped (`>= 512` chars) base64 blocks in prose
 */
export function ContainsProhibitedRawBase64Blob(text: string): boolean {
  if (text.length < MIN_RAW_BASE64_STANDALONE_LENGTH) {
    return false;
  }
  const trimmed = text.trim();
  if (trimmed.length < MIN_RAW_BASE64_STANDALONE_LENGTH) {
    return false;
  }
  if (trimmed.indexOf('\n') === -1 && trimmed.indexOf('\r') === -1) {
    if (STANDALONE_BASE64_PATTERN.test(trimmed)) {
      return true;
    }
    return text.length >= MIN_RAW_BASE64_EMBEDDED_LENGTH && containsEmbeddedRawBase64Run(text);
  }
  const lines = trimmed.split(/\r?\n/);
  if (isStandaloneWrappedBase64(lines)) {
    return true;
  }
  if (trimmed.length >= MIN_RAW_BASE64_EMBEDDED_LENGTH && containsEmbeddedWrappedBase64Block(lines)) {
    return true;
  }
  return text.length >= MIN_RAW_BASE64_EMBEDDED_LENGTH && containsEmbeddedRawBase64Run(text);
}

/**
 * Returns `true` when `text` contains raw HTML/SVG document source markup (e.g., `<!doctype html>`,
 * a paired `<script>...</script>` / `<svg>...</svg>` / `<style>...</style>` / `<html>...</html>`
 * element, an attributed document/embed tag, or nested structural document tags), while permitting
 * ordinary prose mentioning a bare tag token like `"The <svg> chart overflows"`.
 *
 * Implemented as a strictly linear single-pass `indexOf`-based tag walker so adversarial
 * unclosed-tag payloads (e.g. near-512 KiB repeated `'<svg '` or `'<svg a=xxxx'`) finish in
 * linear time without regex backtracking.
 */
export function ContainsProhibitedRawHtmlBlob(text: string): boolean {
  const len = text.length;
  if (len < 6 || text.indexOf('<') === -1) {
    return false;
  }
  if (containsHtmlDoctype(text)) {
    return true;
  }

  const seenOpenTags = new Set<string>();
  const cache: HtmlTagScanCache = {
    NextGt: -2,
    NextDQuote: -2,
    NextSQuote: -2,
  };

  let i = 0;
  while (i < len) {
    const lt = text.indexOf('<', i);
    if (lt === -1 || lt + 2 >= len) {
      return false;
    }

    const nextCode = text.charCodeAt(lt + 1);
    if (nextCode === 47) {
      // Closing tag `</tagName\s*>`
      const nameEnd = readAsciiTagNameEnd(text, lt + 2);
      if (nameEnd > lt + 2) {
        const tagName = text.slice(lt + 2, nameEnd).toLowerCase();
        if (RAW_HTML_DOC_TAGS.has(tagName) && seenOpenTags.has(tagName)) {
          let k = nameEnd;
          while (k < len && isAsciiWhitespaceCode(text.charCodeAt(k))) {
            k++;
          }
          if (k < len && text.charCodeAt(k) === 62) {
            return true;
          }
        }
      }
      i = nameEnd;
      continue;
    }

    if (!isAsciiLetterCode(nextCode)) {
      i = lt + 1;
      continue;
    }

    const nameEnd = readAsciiTagNameEnd(text, lt + 1);
    const tagName = text.slice(lt + 1, nameEnd).toLowerCase();
    if (!RAW_HTML_DOC_TAGS.has(tagName) || !isTagNameBoundary(text, nameEnd)) {
      i = nameEnd;
      continue;
    }

    if (cache.NextGt < nameEnd) {
      cache.NextGt = text.indexOf('>', nameEnd);
      if (cache.NextGt === -1) {
        return false;
      }
    }

    const body = scanOpeningTagBody(text, nameEnd, cache.NextGt, cache);
    if (!body.Completed) {
      i = body.ResumeAt;
      continue;
    }

    if (body.HasAttribute) {
      return true;
    }
    if (body.IsSelfClosing && RAW_HTML_SELF_CLOSING_EXEC_TAGS.has(tagName)) {
      return true;
    }
    seenOpenTags.add(tagName);
    if (RAW_HTML_ROOT_TAGS.has(tagName) && hasNestedRootChildTag(text, body.ResumeAt)) {
      return true;
    }
    i = body.ResumeAt;
  }

  return false;
}

/**
 * Recursively scans a decoded JSON value for prohibited inline base64 data URIs, raw base64
 * binary blobs, raw HTML/SVG markup documents, and word-timing keys.
 */
export function ScanValueForProhibitedMediaContent(
  value: unknown,
  path: string,
  options?: ProhibitedContentScanOptions,
): MediaValidationIssue[] {
  const issues: MediaValidationIssue[] = [];
  scanValueForProhibitedContent(value, path, issues, 0, options?.SkipRawBase64RunCheck === true);
  return issues;
}

function scanProhibitedString(
  text: string,
  path: string,
  errors: MediaValidationIssue[],
  skipRawBase64RunCheck: boolean,
): void {
  if (ContainsProhibitedMediaDataUri(text)) {
    errors.push({
      Code: 'PROHIBITED_BASE64_MEDIA',
      Path: path,
      Message: 'Inline base64/media data URIs (data:*;base64, data:image/, data:video/, data:audio/) are forbidden; store binaries in MJ: Files and reference by FileID.',
    });
  } else if (!skipRawBase64RunCheck && ContainsProhibitedRawBase64Blob(text)) {
    errors.push({
      Code: 'PROHIBITED_BASE64_MEDIA',
      Path: path,
      Message: 'Raw base64 binary payloads are forbidden inside MediaProjectSpec; store binaries in MJ: Files and reference by FileID.',
    });
  }
  if (ContainsProhibitedRawHtmlBlob(text)) {
    errors.push({
      Code: 'PROHIBITED_RAW_HTML',
      Path: path,
      Message: 'Raw HTML/SVG source blobs are forbidden inside MediaProjectSpec.',
    });
  }
}

function scanValueForProhibitedContent(
  value: unknown,
  path: string,
  errors: MediaValidationIssue[],
  depth: number,
  skipRawBase64RunCheck: boolean,
): void {
  if (depth > MAX_SCAN_DEPTH) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: path,
      Message: `Nesting depth exceeds maximum allowed depth (${MAX_SCAN_DEPTH}).`,
    });
    return;
  }

  if (typeof value === 'string') {
    scanProhibitedString(value, path, errors, skipRawBase64RunCheck);
    return;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanValueForProhibitedContent(value[i], `${path}[${i}]`, errors, depth + 1, skipRawBase64RunCheck);
    }
    return;
  }

  if (!isPlainObject(value)) {
    return;
  }

  for (const [key, child] of Object.entries(value)) {
    const safeKey = formatSafeKeyForError(key);
    const childPath = path ? `${path}.${safeKey}` : safeKey;
    const lowered = key.toLowerCase();

    scanProhibitedString(key, childPath, errors, skipRawBase64RunCheck);

    if (PROHIBITED_WORD_TIMING_KEYS.has(lowered) && child !== undefined) {
      errors.push({
        Code: 'PROHIBITED_WORD_TIMINGS',
        Path: childPath,
        Message: 'Word-timing arrays are forbidden inside collaborative MediaProjectSpec; store timings in sidecar files.',
      });
      continue;
    }

    const hasBase64Value =
      typeof child === 'string' ? child.trim().length > 0 : child !== undefined && child !== null;
    if (PROHIBITED_BASE64_KEYS.has(lowered) && hasBase64Value) {
      errors.push({
        Code: 'PROHIBITED_BASE64_MEDIA',
        Path: childPath,
        Message: `Inline base64/binary field "${safeKey}" is forbidden; store binaries in MJ: Files and reference by FileID.`,
      });
      continue;
    }

    scanValueForProhibitedContent(child, childPath, errors, depth + 1, skipRawBase64RunCheck);
  }
}

function validateAllowedObjectKeys(
  record: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  basePath: string,
  recordLabel: string,
  errors: MediaValidationIssue[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      const safeKey = formatSafeKeyForError(key);
      errors.push({
        Code: 'INVALID_FIELD',
        Path: `${basePath}.${safeKey}`,
        Message: `Unexpected field "${safeKey}" is not allowed on ${recordLabel}.`,
      });
    }
  }
}

function validateNormalizedUnitCoord(
  value: unknown,
  path: string,
  errors: MediaValidationIssue[],
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    errors.push({
      Code: 'INVALID_REGION_BOUNDS',
      Path: path,
      Message: 'Normalized image coordinate must be a finite number in [0, 1].',
    });
    return null;
  }
  return value;
}

function validateImageSpec(image: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(image)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Image', Message: 'Image production payload must be an object.' });
    return;
  }
  const typed = image as Partial<ImageProductionSpec>;
  validateImageBrief(typed.CreativeBrief, errors);
  validateImageIterations(typed.IterationsById, errors);
  validateImageVariants(typed.VariantsById, errors);
  validateImageAnnotations(typed.RegionAnnotations, errors);
}

function validateImageBrief(brief: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(brief)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Image.CreativeBrief', Message: 'CreativeBrief must be an object.' });
    return;
  }
  for (const field of ['Objective', 'Audience', 'Subject'] as const) {
    if (typeof brief[field] !== 'string') {
      errors.push({
        Code: 'INVALID_FIELD',
        Path: `Image.CreativeBrief.${field}`,
        Message: `${field} must be a string.`,
      });
    }
  }
  if (typeof brief.StylePreset !== 'string' || !VALID_IMAGE_STYLE_PRESETS.has(brief.StylePreset)) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: 'Image.CreativeBrief.StylePreset',
      Message: 'StylePreset must be a recognized image style preset.',
    });
  }
  if (typeof brief.AspectRatio !== 'string' || !VALID_IMAGE_ASPECT_RATIOS.has(brief.AspectRatio)) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: 'Image.CreativeBrief.AspectRatio',
      Message: 'AspectRatio must be a recognized aspect ratio.',
    });
  }
  if (typeof brief.OutputFormat !== 'string' || !VALID_IMAGE_FORMATS.has(brief.OutputFormat)) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: 'Image.CreativeBrief.OutputFormat',
      Message: 'OutputFormat must be one of png, webp, or svg.',
    });
  }
}

function validateDeletedAtField(
  value: unknown,
  basePath: string,
  errors: MediaValidationIssue[],
): void {
  if (value !== undefined && value !== null && typeof value !== 'string') {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: `${basePath}.DeletedAt`,
      Message: 'DeletedAt must be a string, null, or undefined.',
    });
  }
}

function validateRecordIdMatchesKey(
  id: unknown,
  idField: string,
  mapKey: string,
  basePath: string,
  errors: MediaValidationIssue[],
): void {
  if (typeof id !== 'string' || id.trim().length === 0) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: `${basePath}.${idField}`,
      Message: `${idField} must be a non-empty string.`,
    });
    return;
  }
  if (id !== mapKey) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: `${basePath}.${idField}`,
      Message: `${idField} ("${formatSafeKeyForError(id)}") must match its map key ("${formatSafeKeyForError(mapKey)}").`,
    });
  }
}

function validateOptionalNonNegativeInt(
  value: unknown,
  path: string,
  fieldLabel: string,
  code: MediaValidationCode,
  errors: MediaValidationIssue[],
): void {
  if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < 0)) {
    errors.push({
      Code: code,
      Path: path,
      Message: `${fieldLabel} must be a non-negative integer when provided.`,
    });
  }
}

function validateSourcesMap(sourcesById: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(sourcesById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'SourcesById', Message: 'SourcesById must be an object map.' });
    return;
  }
  for (const [key, item] of Object.entries(sourcesById)) {
    const base = `SourcesById.${key}`;
    if (!isPlainObject(item)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'Source entry must be an object.' });
      continue;
    }
    validateRecordIdMatchesKey(item.SourceID, 'SourceID', key, base, errors);
    validateDeletedAtField(item.DeletedAt, base, errors);
    if (item.OrderKey !== undefined && !IsValidOrderKey(item.OrderKey as string)) {
      errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${base}.OrderKey`, Message: 'Source OrderKey is invalid.' });
    }
    if (typeof item.Kind !== 'string' || !VALID_SOURCE_KINDS.has(item.Kind)) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Kind`, Message: 'Source Kind is invalid.' });
    }
    if (typeof item.Label !== 'string') {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Label`, Message: 'Source Label must be a string.' });
    }
  }
}

function validateDataBindingsMap(bindingsById: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(bindingsById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'DataBindingsById', Message: 'DataBindingsById must be an object map.' });
    return;
  }
  for (const [key, item] of Object.entries(bindingsById)) {
    const base = `DataBindingsById.${key}`;
    if (!isPlainObject(item)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'DataBinding entry must be an object.' });
      continue;
    }
    validateRecordIdMatchesKey(item.BindingID, 'BindingID', key, base, errors);
    validateDeletedAtField(item.DeletedAt, base, errors);
    if (item.OrderKey !== undefined && !IsValidOrderKey(item.OrderKey as string)) {
      errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${base}.OrderKey`, Message: 'DataBinding OrderKey is invalid.' });
    }
    if (typeof item.Key !== 'string' || item.Key.trim().length === 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Key`, Message: 'DataBinding Key must be a non-empty string.' });
    }
    if (typeof item.SourceKind !== 'string' || !VALID_DATA_SOURCE_KINDS.has(item.SourceKind)) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.SourceKind`, Message: 'DataBinding SourceKind is invalid.' });
    }
  }
}

function validateRenditionsMap(renditionsById: unknown, errors: MediaValidationIssue[]): void {
  if (renditionsById === undefined) {
    return;
  }
  if (!isPlainObject(renditionsById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'RenditionsById', Message: 'RenditionsById must be an object map when provided.' });
    return;
  }
  for (const [key, item] of Object.entries(renditionsById)) {
    const base = `RenditionsById.${key}`;
    if (!isPlainObject(item)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'Rendition entry must be an object.' });
      continue;
    }
    validateAllowedObjectKeys(item, ALLOWED_RENDITION_FIELDS, base, 'MediaRenditionRef', errors);
    validateRecordIdMatchesKey(item.RenditionID, 'RenditionID', key, base, errors);
    validateDeletedAtField(item.DeletedAt, base, errors);
    validateOptionalNonNegativeInt(item.Width, `${base}.Width`, 'Width', 'INVALID_FIELD', errors);
    validateOptionalNonNegativeInt(item.Height, `${base}.Height`, 'Height', 'INVALID_FIELD', errors);
    validateOptionalNonNegativeInt(item.DurationTicks, `${base}.DurationTicks`, 'DurationTicks', 'INVALID_TICKS', errors);
    validateOptionalNonNegativeInt(item.SizeBytes, `${base}.SizeBytes`, 'SizeBytes', 'INVALID_FIELD', errors);
  }
}

function validateSlottedModulesMap(slottedById: unknown, errors: MediaValidationIssue[]): void {
  if (slottedById === undefined) {
    return;
  }
  if (!isPlainObject(slottedById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Video.SlottedModulesById', Message: 'SlottedModulesById must be an object map when provided.' });
    return;
  }
  for (const [key, item] of Object.entries(slottedById)) {
    const base = `Video.SlottedModulesById.${key}`;
    if (!isPlainObject(item)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'SlottedModule entry must be an object.' });
      continue;
    }
    validateRecordIdMatchesKey(item.ModuleID, 'ModuleID', key, base, errors);
    validateDeletedAtField(item.DeletedAt, base, errors);
    if (typeof item.BeatKey !== 'string' || item.BeatKey.trim().length === 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.BeatKey`, Message: 'SlottedModule BeatKey must be a non-empty string.' });
    }
    if (typeof item.Name !== 'string' || item.Name.trim().length === 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Name`, Message: 'SlottedModule Name must be a non-empty string.' });
    }
    if (!Array.isArray(item.SlotSchema)) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.SlotSchema`, Message: 'SlottedModule SlotSchema must be an array.' });
    }
    if (!isPlainObject(item.SlotValues)) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.SlotValues`, Message: 'SlottedModule SlotValues must be an object map.' });
    }
  }
}

function validateImageIterations(iterations: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(iterations)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Image.IterationsById', Message: 'IterationsById must be an object map.' });
    return;
  }
  for (const [key, item] of Object.entries(iterations)) {
    const base = `Image.IterationsById.${key}`;
    if (!isPlainObject(item)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'Iteration entry must be an object.' });
      continue;
    }
    validateAllowedObjectKeys(item, ALLOWED_IMAGE_ITERATION_FIELDS, base, 'ImageIterationSpec', errors);
    validateRecordIdMatchesKey(item.IterationID, 'IterationID', key, base, errors);
    validateDeletedAtField(item.DeletedAt, base, errors);
    if (!IsValidOrderKey(item.OrderKey as string)) {
      errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${base}.OrderKey`, Message: 'Iteration OrderKey is invalid.' });
    }
    if (typeof item.Prompt !== 'string') {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Prompt`, Message: 'Iteration Prompt must be a string.' });
    }
    if (typeof item.EditMode !== 'string' || !VALID_IMAGE_EDIT_MODES.has(item.EditMode)) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.EditMode`, Message: 'Iteration EditMode is invalid.' });
    }
  }
}

function validateImageVariants(variants: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(variants)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Image.VariantsById', Message: 'VariantsById must be an object map.' });
    return;
  }
  for (const [key, item] of Object.entries(variants)) {
    const base = `Image.VariantsById.${key}`;
    if (!isPlainObject(item)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'Variant entry must be an object.' });
      continue;
    }
    validateAllowedObjectKeys(item, ALLOWED_IMAGE_VARIANT_FIELDS, base, 'ImageVariantSpec', errors);
    validateRecordIdMatchesKey(item.VariantID, 'VariantID', key, base, errors);
    validateDeletedAtField(item.DeletedAt, base, errors);
    if (item.Provenance !== undefined) {
      if (!isPlainObject(item.Provenance)) {
        errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Provenance`, Message: 'Variant Provenance must be an object when provided.' });
      } else {
        validateAllowedObjectKeys(
          item.Provenance,
          ALLOWED_IMAGE_PROVENANCE_FIELDS,
          `${base}.Provenance`,
          'ImageVariantProvenance',
          errors,
        );
      }
    }
    if (typeof item.IterationID !== 'string' || item.IterationID.trim().length === 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.IterationID`, Message: 'IterationID must be a non-empty string.' });
    }
    if (typeof item.Format !== 'string' || !VALID_IMAGE_FORMATS.has(item.Format)) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Format`, Message: 'Variant Format must be png, webp, or svg.' });
    }
    if (typeof item.Width !== 'number' || !Number.isInteger(item.Width) || item.Width < 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Width`, Message: 'Variant Width must be a non-negative integer.' });
    }
    if (typeof item.Height !== 'number' || !Number.isInteger(item.Height) || item.Height < 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Height`, Message: 'Variant Height must be a non-negative integer.' });
    }
    if (typeof item.IsSelected !== 'boolean' || typeof item.IsPublished !== 'boolean') {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'Variant IsSelected and IsPublished must be booleans.' });
    }
  }
}

function validateImageAnnotations(annotations: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(annotations)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Image.RegionAnnotations', Message: 'RegionAnnotations must be an object map.' });
    return;
  }
  for (const [key, item] of Object.entries(annotations)) {
    const base = `Image.RegionAnnotations.${key}`;
    if (!isPlainObject(item)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'RegionAnnotation must be an object.' });
      continue;
    }
    validateAllowedObjectKeys(item, ALLOWED_IMAGE_ANNOTATION_FIELDS, base, 'ImageRegionAnnotation', errors);
    validateRecordIdMatchesKey(item.AnnotationID, 'AnnotationID', key, base, errors);
    validateDeletedAtField(item.DeletedAt, base, errors);
    if (typeof item.VariantID !== 'string' || item.VariantID.trim().length === 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.VariantID`, Message: 'VariantID must be a non-empty string.' });
    }
    const x = validateNormalizedUnitCoord(item.X, `${base}.X`, errors);
    const y = validateNormalizedUnitCoord(item.Y, `${base}.Y`, errors);
    if (item.Width !== undefined) {
      const w = validateNormalizedUnitCoord(item.Width, `${base}.Width`, errors);
      if (x !== null && w !== null && x + w > 1) {
        errors.push({ Code: 'INVALID_REGION_BOUNDS', Path: `${base}.Width`, Message: 'Region X + Width must not exceed 1.' });
      }
    }
    if (item.Height !== undefined) {
      const h = validateNormalizedUnitCoord(item.Height, `${base}.Height`, errors);
      if (y !== null && h !== null && y + h > 1) {
        errors.push({ Code: 'INVALID_REGION_BOUNDS', Path: `${base}.Height`, Message: 'Region Y + Height must not exceed 1.' });
      }
    }
  }
}

function validateSpeakersMap(
  prefix: 'Audio' | 'Video',
  speakersById: unknown,
  errors: MediaValidationIssue[],
): void {
  if (!isPlainObject(speakersById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.SpeakersById`, Message: 'SpeakersById must be an object map.' });
    return;
  }
  for (const [key, raw] of Object.entries(speakersById)) {
    const base = `${prefix}.SpeakersById.${key}`;
    if (!isPlainObject(raw)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'Speaker entry must be an object.' });
      continue;
    }
    validateRecordIdMatchesKey(raw.SpeakerID, 'SpeakerID', key, base, errors);
    validateDeletedAtField(raw.DeletedAt, base, errors);
    if (typeof raw.Name !== 'string') {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Name`, Message: 'Speaker Name must be a string.' });
    }
    if (typeof raw.Provider !== 'string') {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Provider`, Message: 'Speaker Provider must be a string.' });
    }
    if (typeof raw.VoiceID !== 'string') {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.VoiceID`, Message: 'Speaker VoiceID must be a string.' });
    }
    if (
      raw.SpeakingRate !== undefined &&
      (typeof raw.SpeakingRate !== 'number' || !Number.isFinite(raw.SpeakingRate) || raw.SpeakingRate <= 0)
    ) {
      errors.push({
        Code: 'INVALID_FIELD',
        Path: `${base}.SpeakingRate`,
        Message: 'Speaker SpeakingRate must be a finite positive number when provided.',
      });
    }
    validateOptionalUnitIntervalNumber(raw.Stability, `${base}.Stability`, 'Speaker Stability', errors);
    validateOptionalUnitIntervalNumber(raw.SimilarityBoost, `${base}.SimilarityBoost`, 'Speaker SimilarityBoost', errors);
    validateOptionalUnitIntervalNumber(raw.Style, `${base}.Style`, 'Speaker Style', errors);
    if (raw.UseSpeakerBoost !== undefined && typeof raw.UseSpeakerBoost !== 'boolean') {
      errors.push({
        Code: 'INVALID_FIELD',
        Path: `${base}.UseSpeakerBoost`,
        Message: 'Speaker UseSpeakerBoost must be a boolean when provided.',
      });
    }
    for (const optStr of ['VoiceName', 'TTSModelID', 'TTSModelName', 'TTSVendorID', 'TTSVendorName', 'Instructions'] as const) {
      if (raw[optStr] !== undefined && typeof raw[optStr] !== 'string') {
        errors.push({
          Code: 'INVALID_FIELD',
          Path: `${base}.${optStr}`,
          Message: `Speaker ${optStr} must be a string when provided.`,
        });
      }
    }
  }
}

function validateOptionalUnitIntervalNumber(
  value: unknown,
  path: string,
  label: string,
  errors: MediaValidationIssue[],
): void {
  if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: path,
      Message: `${label} must be a finite number between 0 and 1 when provided.`,
    });
  }
}

function validateNarrationSettings(
  prefix: 'Audio' | 'Video',
  settings: unknown,
  errors: MediaValidationIssue[],
): void {
  if (settings === undefined) {
    return;
  }
  const base = `${prefix}.NarrationSettings`;
  if (!isPlainObject(settings)) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: base,
      Message: 'NarrationSettings must be an object when provided.',
    });
    return;
  }
  if (settings.InheritFromBrandKit !== undefined && typeof settings.InheritFromBrandKit !== 'boolean') {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: `${base}.InheritFromBrandKit`,
      Message: 'InheritFromBrandKit must be a boolean when provided.',
    });
  }
  if (settings.UseSpeakerBoost !== undefined && typeof settings.UseSpeakerBoost !== 'boolean') {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: `${base}.UseSpeakerBoost`,
      Message: 'UseSpeakerBoost must be a boolean when provided.',
    });
  }
  if (
    settings.Speed !== undefined &&
    (typeof settings.Speed !== 'number' || !Number.isFinite(settings.Speed) || settings.Speed < 0.25 || settings.Speed > 4.0)
  ) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: `${base}.Speed`,
      Message: 'NarrationSettings Speed must be a finite number between 0.25 and 4.0 when provided.',
    });
  }
  validateOptionalUnitIntervalNumber(settings.Stability, `${base}.Stability`, 'NarrationSettings Stability', errors);
  validateOptionalUnitIntervalNumber(
    settings.SimilarityBoost,
    `${base}.SimilarityBoost`,
    'NarrationSettings SimilarityBoost',
    errors,
  );
  validateOptionalUnitIntervalNumber(settings.Style, `${base}.Style`, 'NarrationSettings Style', errors);
  for (const strKey of [
    'TTSModelID',
    'TTSModelName',
    'TTSVendorID',
    'TTSVendorName',
    'VoiceID',
    'VoiceName',
    'Instructions',
    'Language',
  ] as const) {
    if (settings[strKey] !== undefined && typeof settings[strKey] !== 'string') {
      errors.push({
        Code: 'INVALID_FIELD',
        Path: `${base}.${strKey}`,
        Message: `NarrationSettings ${strKey} must be a string when provided.`,
      });
    }
  }
}

function validateTimelineCollections(
  prefix: 'Audio' | 'Video',
  beatsById: unknown,
  narrationLinesById: unknown,
  lineMetaById: unknown,
  speakersById: unknown,
  audioTracksById: unknown,
  errors: MediaValidationIssue[],
): void {
  if (!isPlainObject(beatsById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.BeatsById`, Message: 'BeatsById must be an object map.' });
  } else {
    for (const [key, raw] of Object.entries(beatsById)) {
      validateBeatEntry(`${prefix}.BeatsById.${key}`, key, raw, errors);
    }
  }

  if (!isPlainObject(narrationLinesById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.NarrationLinesById`, Message: 'NarrationLinesById must be an object map.' });
  } else {
    for (const [key, text] of Object.entries(narrationLinesById)) {
      if (typeof text !== 'string') {
        errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.NarrationLinesById.${key}`, Message: 'Narration line text must be a string.' });
      }
    }
  }

  if (!isPlainObject(lineMetaById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.LineMetaById`, Message: 'LineMetaById must be an object map.' });
  } else {
    for (const [key, raw] of Object.entries(lineMetaById)) {
      validateLineMetaEntry(`${prefix}.LineMetaById.${key}`, key, raw, errors);
    }
  }

  validateSpeakersMap(prefix, speakersById, errors);

  if (!isPlainObject(audioTracksById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.AudioTracksById`, Message: 'AudioTracksById must be an object map.' });
  } else {
    for (const [key, raw] of Object.entries(audioTracksById)) {
      const base = `${prefix}.AudioTracksById.${key}`;
      if (!isPlainObject(raw)) {
        errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'AudioTrack entry must be an object.' });
        continue;
      }
      validateRecordIdMatchesKey(raw.TrackID, 'TrackID', key, base, errors);
      validateDeletedAtField(raw.DeletedAt, base, errors);
      if (typeof raw.Kind !== 'string' || !VALID_AUDIO_TRACK_KINDS.has(raw.Kind)) {
        errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Kind`, Message: 'AudioTrack Kind is invalid.' });
      }
      if (!IsValidOrderKey(raw.OrderKey as string)) {
        errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${base}.OrderKey`, Message: 'AudioTrack OrderKey is invalid.' });
      }
      validateOptionalNonNegativeInt(raw.StartTicks, `${base}.StartTicks`, 'StartTicks', 'INVALID_TICKS', errors);
      validateOptionalNonNegativeInt(
        raw.OffsetInBeatTicks,
        `${base}.OffsetInBeatTicks`,
        'OffsetInBeatTicks',
        'INVALID_TICKS',
        errors,
      );
      if (raw.StartTicks === undefined && raw.OffsetInBeatTicks === undefined) {
        errors.push({
          Code: 'INVALID_TICKS',
          Path: `${base}.StartTicks`,
          Message: 'AudioTrack must specify StartTicks or beat-relative OffsetInBeatTicks.',
        });
      }
      if (
        raw.OffsetInBeatTicks !== undefined &&
        (typeof raw.BeatID !== 'string' || raw.BeatID.trim().length === 0)
      ) {
        errors.push({
          Code: 'INVALID_FIELD',
          Path: `${base}.BeatID`,
          Message: 'AudioTrack OffsetInBeatTicks requires a non-empty BeatID.',
        });
      }
      validateOptionalNonNegativeInt(raw.DurationTicks, `${base}.DurationTicks`, 'DurationTicks', 'INVALID_TICKS', errors);
      if (raw.BeatGridTicks !== undefined) {
        if (
          !Array.isArray(raw.BeatGridTicks) ||
          !raw.BeatGridTicks.every((t) => typeof t === 'number' && Number.isInteger(t) && t >= 0)
        ) {
          errors.push({ Code: 'INVALID_TICKS', Path: `${base}.BeatGridTicks`, Message: 'BeatGridTicks must be an array of non-negative integers.' });
        }
      }
    }
  }
}

function validateBeatEntry(path: string, mapKey: string, raw: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(raw)) {
    errors.push({ Code: 'INVALID_FIELD', Path: path, Message: 'Beat entry must be an object.' });
    return;
  }
  const beat = raw as Partial<MediaBeatSpec>;
  validateRecordIdMatchesKey(beat.BeatID, 'BeatID', mapKey, path, errors);
  validateDeletedAtField(beat.DeletedAt, path, errors);
  if (typeof beat.Label !== 'string') {
    errors.push({ Code: 'INVALID_FIELD', Path: `${path}.Label`, Message: 'Beat Label must be a string.' });
  }
  if (!IsValidOrderKey(beat.OrderKey)) {
    errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${path}.OrderKey`, Message: 'Beat OrderKey is invalid.' });
  }
  if (typeof beat.DurationTicks !== 'number' || !Number.isInteger(beat.DurationTicks) || beat.DurationTicks < 0) {
    errors.push({ Code: 'INVALID_TICKS', Path: `${path}.DurationTicks`, Message: 'Beat DurationTicks must be a non-negative integer.' });
  }
  validateOptionalNonNegativeInt(beat.GapBeforeTicks, `${path}.GapBeforeTicks`, 'Beat GapBeforeTicks', 'INVALID_TICKS', errors);
  validateOptionalNonNegativeInt(
    beat.StartTicksOverride,
    `${path}.StartTicksOverride`,
    'Beat StartTicksOverride',
    'INVALID_TICKS',
    errors,
  );
}

function validateLineMetaEntry(path: string, mapKey: string, raw: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(raw)) {
    errors.push({ Code: 'INVALID_FIELD', Path: path, Message: 'LineMeta entry must be an object.' });
    return;
  }
  const meta = raw as Partial<MediaNarrationLineMeta>;
  validateRecordIdMatchesKey(meta.LineID, 'LineID', mapKey, path, errors);
  validateDeletedAtField(meta.DeletedAt, path, errors);
  if (typeof meta.BeatID !== 'string' || meta.BeatID.trim().length === 0) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${path}.BeatID`, Message: 'BeatID must be a non-empty string.' });
  }
  if (!IsValidOrderKey(meta.OrderKey)) {
    errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${path}.OrderKey`, Message: 'LineMeta OrderKey is invalid.' });
  }
  for (const tickField of [
    'StartTicks',
    'OffsetInBeatTicks',
    'DurationTicks',
    'PauseBeforeTicks',
    'PauseAfterTicks',
  ] as const) {
    validateOptionalNonNegativeInt(meta[tickField], `${path}.${tickField}`, tickField, 'INVALID_TICKS', errors);
  }
}

function validateAudioSpec(spec: MediaProjectSpec, errors: MediaValidationIssue[]): void {
  if (spec.MediaKind !== 'audio') {
    return;
  }
  const audio = spec.Audio as unknown;
  if (!isPlainObject(audio)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Audio', Message: 'Audio production payload must be an object.' });
    return;
  }
  const typed = audio as Partial<AudioProductionSpec>;
  if (!isPlainObject(typed.Brief)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Audio.Brief', Message: 'Audio.Brief must be an object.' });
  }
  validateNarrationSettings('Audio', typed.NarrationSettings, errors);
  if (typeof typed.TargetLoudnessLufs !== 'number' || !Number.isFinite(typed.TargetLoudnessLufs)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Audio.TargetLoudnessLufs', Message: 'TargetLoudnessLufs must be a finite number.' });
  } else if (typed.TargetLoudnessLufs < -70 || typed.TargetLoudnessLufs > -5) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: 'Audio.TargetLoudnessLufs',
      Message: `TargetLoudnessLufs (${typed.TargetLoudnessLufs} LUFS) must be between -70 and -5 LUFS for FFmpeg EBU R128 loudnorm.`,
    });
  }
  if (typeof typed.MaxDurationSeconds !== 'number' || !Number.isFinite(typed.MaxDurationSeconds) || typed.MaxDurationSeconds <= 0) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Audio.MaxDurationSeconds', Message: 'MaxDurationSeconds must be a positive number.' });
  } else if (typed.MaxDurationSeconds > MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS) {
    errors.push({
      Code: 'DURATION_EXCEEDS_CAP',
      Path: 'Audio.MaxDurationSeconds',
      Message: `MaxDurationSeconds (${typed.MaxDurationSeconds}s) cannot exceed the ${MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS}s audio cap.`,
    });
  }
  validateTimelineCollections(
    'Audio',
    typed.BeatsById,
    typed.NarrationLinesById,
    typed.LineMetaById,
    typed.SpeakersById,
    typed.AudioTracksById,
    errors,
  );
  if (
    errors.length === 0 &&
    typeof typed.MaxDurationSeconds === 'number' &&
    typed.MaxDurationSeconds > 0
  ) {
    const timeline = ComputeMediaMasterTimeline(spec);
    const effectiveDurationTicks = ComputeAudioEffectiveDurationTicks(timeline);
    const effectiveDurationSeconds = effectiveDurationTicks / timeline.TicksPerSecond;
    if (effectiveDurationSeconds > typed.MaxDurationSeconds) {
      const exceededByTrack = effectiveDurationTicks > timeline.TotalDurationTicks;
      errors.push({
        Code: 'DURATION_EXCEEDS_CAP',
        Path: exceededByTrack ? 'Audio.AudioTracksById' : 'Audio.BeatsById',
        Message: `Derived audio duration (${effectiveDurationSeconds.toFixed(2)}s) exceeds MaxDurationSeconds (${typed.MaxDurationSeconds}s).`,
      });
    }
  }
}

function validateOptionalNonNegativeFiniteNumber(
  value: unknown,
  path: string,
  label: string,
  errors: MediaValidationIssue[],
): void {
  if (value === undefined) {
    return;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: path,
      Message: `${label} must be a non-negative finite number.`,
    });
  }
}

function validateImportedTimingSnapshot(importedTiming: unknown, errors: MediaValidationIssue[]): void {
  if (importedTiming === undefined) {
    return;
  }
  if (!isPlainObject(importedTiming)) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: 'Video.ImportedTiming',
      Message: 'ImportedTiming must be an object when provided.',
    });
    return;
  }
  if (typeof importedTiming.TimelineFingerprint !== 'string' || importedTiming.TimelineFingerprint.trim().length === 0) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: 'Video.ImportedTiming.TimelineFingerprint',
      Message: 'ImportedTiming.TimelineFingerprint must be a non-empty string.',
    });
  }
  if (
    typeof importedTiming.FilmDurationTicks !== 'number' ||
    !Number.isInteger(importedTiming.FilmDurationTicks) ||
    importedTiming.FilmDurationTicks < 0
  ) {
    errors.push({
      Code: 'INVALID_TICKS',
      Path: 'Video.ImportedTiming.FilmDurationTicks',
      Message: 'ImportedTiming.FilmDurationTicks must be a non-negative integer.',
    });
  }
  validateOptionalNonNegativeFiniteNumber(
    importedTiming.FilmDurationSeconds,
    'Video.ImportedTiming.FilmDurationSeconds',
    'ImportedTiming.FilmDurationSeconds',
    errors,
  );
  validateImportedTimingMaps(importedTiming, errors);
  validateImportedTimingPrecisionMaps(importedTiming, errors);
}

function validateImportedTimingMaps(importedTiming: Record<string, unknown>, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(importedTiming.BeatSpansById)) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: 'Video.ImportedTiming.BeatSpansById',
      Message: 'ImportedTiming.BeatSpansById must be an object map.',
    });
  } else {
    for (const [beatId, span] of Object.entries(importedTiming.BeatSpansById)) {
      if (!isPlainObject(span) || !Number.isInteger(span.StartTicks) || !Number.isInteger(span.EndTicks)) {
        errors.push({
          Code: 'INVALID_TICKS',
          Path: `Video.ImportedTiming.BeatSpansById.${beatId}`,
          Message: 'Imported beat span StartTicks and EndTicks must be integers.',
        });
        continue;
      }
      validateOptionalNonNegativeFiniteNumber(
        span.StartSeconds,
        `Video.ImportedTiming.BeatSpansById.${beatId}.StartSeconds`,
        'Imported beat span StartSeconds',
        errors,
      );
      validateOptionalNonNegativeFiniteNumber(
        span.EndSeconds,
        `Video.ImportedTiming.BeatSpansById.${beatId}.EndSeconds`,
        'Imported beat span EndSeconds',
        errors,
      );
    }
  }
  if (!isPlainObject(importedTiming.LineStartTicksById)) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: 'Video.ImportedTiming.LineStartTicksById',
      Message: 'ImportedTiming.LineStartTicksById must be an object map.',
    });
  } else {
    for (const [lineId, startTicks] of Object.entries(importedTiming.LineStartTicksById)) {
      if (typeof startTicks !== 'number' || !Number.isInteger(startTicks)) {
        errors.push({
          Code: 'INVALID_TICKS',
          Path: `Video.ImportedTiming.LineStartTicksById.${lineId}`,
          Message: 'Imported line StartTicks must be an integer.',
        });
      }
    }
  }
  if (importedTiming.CueTimestampsByTrackId !== undefined) {
    if (!isPlainObject(importedTiming.CueTimestampsByTrackId)) {
      errors.push({
        Code: 'INVALID_FIELD',
        Path: 'Video.ImportedTiming.CueTimestampsByTrackId',
        Message: 'ImportedTiming.CueTimestampsByTrackId must be an object map when provided.',
      });
    } else {
      for (const [trackId, entry] of Object.entries(importedTiming.CueTimestampsByTrackId)) {
        if (
          !isPlainObject(entry) ||
          typeof entry.TimestampTicks !== 'number' ||
          !Number.isInteger(entry.TimestampTicks) ||
          typeof entry.InputFingerprint !== 'string'
        ) {
          errors.push({
            Code: 'INVALID_TICKS',
            Path: `Video.ImportedTiming.CueTimestampsByTrackId.${trackId}`,
            Message: 'Imported cue timestamp must include integer TimestampTicks and string InputFingerprint.',
          });
          continue;
        }
        validateOptionalNonNegativeFiniteNumber(
          entry.TimestampSeconds,
          `Video.ImportedTiming.CueTimestampsByTrackId.${trackId}.TimestampSeconds`,
          'Imported cue TimestampSeconds',
          errors,
        );
        validateOptionalNonNegativeFiniteNumber(
          entry.DurationSeconds,
          `Video.ImportedTiming.CueTimestampsByTrackId.${trackId}.DurationSeconds`,
          'Imported cue DurationSeconds',
          errors,
        );
        validateOptionalNonNegativeInt(
          entry.DurationTicks,
          `Video.ImportedTiming.CueTimestampsByTrackId.${trackId}.DurationTicks`,
          'Imported cue DurationTicks',
          'INVALID_TICKS',
          errors,
        );
      }
    }
  }
}

function validateImportedTimingPrecisionMaps(
  importedTiming: Record<string, unknown>,
  errors: MediaValidationIssue[],
): void {
  if (importedTiming.LineTimingById !== undefined) {
    if (!isPlainObject(importedTiming.LineTimingById)) {
      errors.push({
        Code: 'INVALID_FIELD',
        Path: 'Video.ImportedTiming.LineTimingById',
        Message: 'ImportedTiming.LineTimingById must be an object map when provided.',
      });
    } else {
      for (const [lineId, entry] of Object.entries(importedTiming.LineTimingById)) {
        const base = `Video.ImportedTiming.LineTimingById.${lineId}`;
        if (!isPlainObject(entry)) {
          errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'Imported line timing must be an object.' });
          continue;
        }
        for (const field of ['StartSeconds', 'DurationSeconds', 'PauseBeforeSeconds', 'PauseAfterSeconds'] as const) {
          validateOptionalNonNegativeFiniteNumber(entry[field], `${base}.${field}`, `Imported line ${field}`, errors);
        }
      }
    }
  }

  if (importedTiming.MusicBeatGridByTrackId !== undefined) {
    if (!isPlainObject(importedTiming.MusicBeatGridByTrackId)) {
      errors.push({
        Code: 'INVALID_FIELD',
        Path: 'Video.ImportedTiming.MusicBeatGridByTrackId',
        Message: 'ImportedTiming.MusicBeatGridByTrackId must be an object map when provided.',
      });
    } else {
      for (const [trackId, entry] of Object.entries(importedTiming.MusicBeatGridByTrackId)) {
        const base = `Video.ImportedTiming.MusicBeatGridByTrackId.${trackId}`;
        if (
          !isPlainObject(entry) ||
          typeof entry.InputFingerprint !== 'string' ||
          !Array.isArray(entry.BeatGridSeconds) ||
          !entry.BeatGridSeconds.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
        ) {
          errors.push({
            Code: 'INVALID_FIELD',
            Path: base,
            Message: 'Imported music beat grid must include BeatGridSeconds (non-negative finite numbers) and string InputFingerprint.',
          });
        }
      }
    }
  }
}

function validateVideoSpec(video: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(video)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Video', Message: 'Video production payload must be an object.' });
    return;
  }
  const typed = video as Partial<VideoProductionSpec>;
  if (!isPlainObject(typed.Brief)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Video.Brief', Message: 'Video.Brief must be an object.' });
  } else if (
    typeof typed.Brief.TargetDurationTicks !== 'number' ||
    !Number.isInteger(typed.Brief.TargetDurationTicks) ||
    typed.Brief.TargetDurationTicks < 0
  ) {
    errors.push({
      Code: 'INVALID_TICKS',
      Path: 'Video.Brief.TargetDurationTicks',
      Message: 'TargetDurationTicks must be a non-negative integer.',
    });
  }
  validateNarrationSettings('Video', typed.NarrationSettings, errors);
  validateTimelineCollections(
    'Video',
    typed.BeatsById,
    typed.NarrationLinesById,
    typed.LineMetaById,
    typed.SpeakersById,
    typed.AudioTracksById,
    errors,
  );
  validateSlottedModulesMap(typed.SlottedModulesById, errors);
  validateImportedTimingSnapshot(typed.ImportedTiming, errors);
}

/**
 * Validates any candidate `MediaProjectSpec` payload, rejecting inline base64 data URIs,
 * raw HTML source blobs, word-timing arrays, payloads exceeding 512 KiB, and structural errors.
 * Guaranteed never to throw on malformed or adversarial inputs.
 */
export function ValidateMediaProjectSpec(
  input: unknown,
  options?: ValidateMediaProjectSpecOptions,
): MediaValidationResult {
  try {
    return validateMediaProjectSpecInternal(input, options);
  } catch (err) {
    return {
      Valid: false,
      Errors: [
        {
          Code: 'INVALID_ROOT',
          Path: '',
          Message: `Unexpected validation failure: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
      SerializedByteLength: 0,
    };
  }
}

function validateMediaProjectSpecInternal(
  input: unknown,
  options?: ValidateMediaProjectSpecOptions,
): MediaValidationResult {
  const errors: MediaValidationIssue[] = [];
  if (!isPlainObject(input)) {
    return {
      Valid: false,
      Errors: [{ Code: 'INVALID_ROOT', Path: '', Message: 'MediaProjectSpec must be a plain JSON object.' }],
      SerializedByteLength: 0,
    };
  }

  let serialized = '';
  try {
    serialized = JSON.stringify(input);
  } catch {
    return {
      Valid: false,
      Errors: [{ Code: 'INVALID_ROOT', Path: '', Message: 'MediaProjectSpec is not JSON-serializable.' }],
      SerializedByteLength: 0,
    };
  }

  const byteLength = MeasureUtf8ByteLength(serialized);
  if (byteLength > MEDIA_PROJECT_MAX_SERIALIZED_BYTES) {
    const sizeIssue: MediaValidationIssue = {
      Code: 'PAYLOAD_TOO_LARGE',
      Path: '',
      Message: `Serialized MediaProjectSpec (${byteLength} bytes) exceeds the ${MEDIA_PROJECT_MAX_SERIALIZED_BYTES}-byte (512 KiB) cap.`,
    };
    if (options?.SkipSizeCapCheck !== true) {
      return {
        Valid: false,
        Errors: [sizeIssue],
        SerializedByteLength: byteLength,
      };
    }
    errors.push(sizeIssue);
  }

  if (input.SpecVersion !== MEDIA_PROJECT_SPEC_VERSION) {
    errors.push({
      Code: 'INVALID_VERSION',
      Path: 'SpecVersion',
      Message: `SpecVersion must be "${MEDIA_PROJECT_SPEC_VERSION}".`,
    });
  }

  if (typeof input.ProjectID !== 'string' || input.ProjectID.trim().length === 0) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'ProjectID', Message: 'ProjectID must be a non-empty string.' });
  }
  if (typeof input.Title !== 'string') {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Title', Message: 'Title must be a string.' });
  }
  if (input.TimebaseTicksPerSecond !== MEDIA_TICKS_PER_SECOND) {
    errors.push({
      Code: 'INVALID_TIMEBASE',
      Path: 'TimebaseTicksPerSecond',
      Message: `TimebaseTicksPerSecond must equal ${MEDIA_TICKS_PER_SECOND}.`,
    });
  }
  validateSourcesMap(input.SourcesById, errors);
  validateDataBindingsMap(input.DataBindingsById, errors);
  validateRenditionsMap(input.RenditionsById, errors);

  const kind = input.MediaKind;
  if (typeof kind !== 'string' || !VALID_MEDIA_KINDS.has(kind)) {
    errors.push({
      Code: 'INVALID_MEDIA_KIND',
      Path: 'MediaKind',
      Message: 'MediaKind must be one of "image", "video", or "audio".',
    });
  } else {
    scanValueForProhibitedContent(input, '', errors, 0, false);
    if (kind === 'image') {
      validateImageSpec(input.Image, errors);
    } else if (kind === 'audio') {
      validateAudioSpec(input as unknown as MediaProjectSpec, errors);
    } else if (kind === 'video') {
      validateVideoSpec(input.Video, errors);
    }
  }

  return {
    Valid: errors.length === 0,
    Errors: errors,
    SerializedByteLength: byteLength,
  };
}
