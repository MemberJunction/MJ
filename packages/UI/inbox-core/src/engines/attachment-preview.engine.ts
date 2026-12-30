/**
 * Pure L0 Attachment Preview Engine (zero DOM, zero framework, zero external dependencies).
 * Classifies attachments safely by ContentType/extension, decodes base64/UTF-8 text & JSON,
 * builds XSS-safe image data URLs, and performs bounded zero-dependency DOCX paragraph extraction.
 */

import { BlockExternalEmailImages } from './email-html.engine.js';
import { DecodeBasicHtmlEntities } from './email-quote.engine.js';
import { StripDisallowedHtmlLinear } from './message-format.engine.js';

/** High-level safe preview renderer category for an attachment. */
export type InboxAttachmentPreviewKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'spreadsheet'
  | 'html'
  | 'markdown'
  | 'text'
  | 'docx'
  | 'unsupported';

/**
 * Strict Content Security Policy injected into every sandboxed HTML attachment preview `srcdoc`:
 * allows inline CSS styles and inline `data:` images/fonts while blocking ALL scripts, plugins,
 * frames, forms, and external network tracking requests.
 */
export const SANDBOXED_HTML_PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;";

/** Semantic badge tone key for file-type badges in attachment cards. */
export type InboxAttachmentBadgeTone = 'pdf' | 'doc' | 'xls' | 'ppt' | 'img' | 'vid' | 'aud' | 'file';

/** Compact file-type badge label & semantic tone displayed on Inbox attachment cards. */
export interface InboxAttachmentFileBadge {
  Label: 'PDF' | 'DOC' | 'XLS' | 'PPT' | 'IMG' | 'VID' | 'AUD' | 'FILE';
  Tone: InboxAttachmentBadgeTone;
}

/** Metadata & renderer routing decision produced by {@link ClassifyAttachmentForPreview}. */
export interface InboxAttachmentPreviewDescriptor {
  Kind: InboxAttachmentPreviewKind;
  NormalizedContentType: string;
  FileExtension: string;
  IconClass: string;
  KindLabel: string;
  CanPrint: boolean;
  IsJson: boolean;
}

/** Decoded UTF-8 text preview result with deterministic truncation tracking. */
export interface InboxDecodedTextPreview {
  Text: string;
  Truncated: boolean;
  TotalChars: number;
}

/** Extracted plain-text paragraphs from a DOCX archive (`word/document.xml`). */
export interface InboxDocxPreviewResult {
  Paragraphs: string[];
  Truncated: boolean;
}

/** Maximum text characters rendered into an inline `<pre>` preview block. */
export const DEFAULT_MAX_PREVIEW_TEXT_CHARS = 200_000; // prevents multi-megabyte log files from freezing browser layout while keeping full download available

/** Maximum inflated byte size accepted for `word/document.xml` during DOCX preview extraction. */
const MAX_DOCX_DOCUMENT_XML_BYTES = 2 * 1024 * 1024; // 2 MiB ZIP-bomb safety ceiling for client-side XML extraction

/** Maximum paragraphs rendered into an inline DOCX preview card. */
const MAX_DOCX_PREVIEW_PARAGRAPHS = 500; // bounds DOM node count for huge Word documents while keeping full download 1-click away

/** ZIP end-of-central-directory signature (`PK\x05\x06`). */
const ZIP_EOCD_SIGNATURE = 0x06054b50; // standard PKWARE ZIP EOCD magic number

/** ZIP central-directory header signature (`PK\x01\x02`). */
const ZIP_CEN_SIGNATURE = 0x02014b50; // standard PKWARE ZIP central directory record magic number

/** ZIP local-file header signature (`PK\x03\x04`). */
const ZIP_LOC_SIGNATURE = 0x04034b50; // standard PKWARE ZIP local file header magic number

/** Maximum trailing search window for ZIP EOCD record (22-byte header + 64 KiB max comment). */
const ZIP_MAX_EOCD_SEARCH_BYTES = 65_557; // PKWARE APPNOTE maximum EOCD comment length (65535) + 22 bytes

/** Safe client RAM ceiling (25 MiB) for inline playable video blobs before falling back to Preview Pane/download. */
export const DEFAULT_MAX_INLINE_VIDEO_BYTES = 25 * 1024 * 1024; // prevents multi-hundred-MB videos from exhausting browser memory

/** Safe client threshold (8 MiB) below which visible inline video tiles auto-hydrate metadata on intersection. */
export const DEFAULT_AUTO_HYDRATE_VIDEO_BYTES = 8 * 1024 * 1024; // avoids eager bandwidth spikes for large videos while hydrating compact clips automatically

/** Safe client RAM ceiling (15 MiB) for inline playable audio blobs. */
export const DEFAULT_MAX_INLINE_AUDIO_BYTES = 15 * 1024 * 1024; // covers standard voice notes & recordings while keeping memory bounded

/** Safe client ceiling (4 MiB) when falling back to full attachment fetch for raster image thumbnails. */
export const DEFAULT_MAX_CLIENT_IMAGE_THUMBNAIL_BYTES = 4 * 1024 * 1024; // covers Retina screenshots & mobile photos while bounding memory

/** Supported discrete playback speed multipliers for inline audio players. */
export const DEFAULT_MEDIA_PLAYBACK_RATES: ReadonlyArray<number> = Object.freeze([1, 1.5, 2]);

const SAFE_RASTER_IMAGE_MIME_SET = new Set<string>([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/avif',
]);

const SAFE_IMAGE_MIME_SET = new Set<string>([
  ...SAFE_RASTER_IMAGE_MIME_SET,
  'image/svg+xml',
]);

const SAFE_VIDEO_MIME_SET = new Set<string>([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/ogg',
  'video/x-m4v',
]);

const VIDEO_EXT_TO_MIME: Readonly<Record<string, string>> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  ogv: 'video/ogg',
};

const SAFE_AUDIO_MIME_SET = new Set<string>([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/ogg',
  'audio/opus',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/webm',
  'audio/flac',
  'audio/x-flac',
  'audio/aac',
]);

const AUDIO_EXT_TO_MIME: Readonly<Record<string, string>> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  weba: 'audio/webm',
  flac: 'audio/flac',
  aac: 'audio/aac',
};

const IMAGE_EXT_TO_MIME: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
};

const SPREADSHEET_EXTENSIONS = new Set<string>(['xlsx', 'xls', 'csv', 'tsv']);

const SPREADSHEET_MIME_SET = new Set<string>([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/msexcel',
  'application/x-excel',
  'application/x-msexcel',
  'text/csv',
  'application/csv',
  'text/tab-separated-values',
]);

const HTML_EXTENSIONS = new Set<string>(['html', 'htm']);
const MARKDOWN_EXTENSIONS = new Set<string>(['md', 'markdown']);

const TEXT_EXTENSIONS = new Set<string>([
  'txt',
  'json',
  'log',
  'xml',
  'yaml',
  'yml',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'css',
  'scss',
  'less',
  'sql',
  'py',
  'sh',
  'bash',
  'zsh',
  'ini',
  'toml',
  'env',
  'graphql',
  'gql',
  'ics',
  'vcf',
]);

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const BASE64_CLEAN_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const URL_FORBIDDEN_CHAR_RE = /[\u0000-\u001f\u007f\t\r\n"<>]/;
const REAL_MIME_RE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;

const EXTENSION_TO_MIME: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: DOCX_MIME,
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  xml: 'application/xml',
  html: 'text/html',
  htm: 'text/html',
  zip: 'application/zip',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  weba: 'audio/webm',
  flac: 'audio/flac',
  aac: 'audio/aac',
  eml: 'message/rfc822',
  msg: 'application/vnd.ms-outlook',
};

/**
 * Strictly validate an external attachment or thumbnail URL.
 * Accepts ONLY `https://` URLs with a non-empty hostname, no control characters,
 * no embedded quotes/angle brackets/tabs/newlines, and no embedded userinfo credentials.
 * Percent-encodes literal spaces and apostrophes (common in SharePoint `"Microsoft Teams Chat Files"`
 * paths) before WHATWG URL parsing. Rejects `http:`, `javascript:`, `data:`, `vbscript:`, `file:`,
 * `blob:`, and relative paths.
 */
export function ValidateSafeHttpsUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || URL_FORBIDDEN_CHAR_RE.test(trimmed)) {
    return undefined;
  }
  const normalized = trimmed.replace(/ /g, '%20').replace(/'/g, '%27');
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'https:') return undefined;
    if (!parsed.hostname || /[\s%]/.test(parsed.hostname)) return undefined;
    if (parsed.username || parsed.password) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

/**
 * Resolve a reliable MIME type for an attachment, inferring from filename extension
 * when providers such as Microsoft Graph Teams send non-MIME placeholders like `"reference"`
 * or generic `"application/octet-stream"`.
 */
export function InferAttachmentMimeType(fileName: string, rawContentType?: string | null): string {
  const base = (rawContentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (base === 'image/jpg') return 'image/jpeg';
  if (base && base !== 'application/octet-stream' && REAL_MIME_RE.test(base)) {
    return base;
  }
  const ext = ExtractFileExtension(fileName);
  if (ext && ext in EXTENSION_TO_MIME) {
    return EXTENSION_TO_MIME[ext]!;
  }
  return 'application/octet-stream';
}

/**
 * Derive a concise cloud storage source label (`'OneDrive'`, `'SharePoint'`, `'Teams'`, or host)
 * from a validated `https://` external attachment URL.
 */
export function InferAttachmentSourceLabel(externalUrl?: string | null): string | undefined {
  const safeUrl = ValidateSafeHttpsUrl(externalUrl);
  if (!safeUrl) return undefined;
  try {
    const parsed = new URL(safeUrl);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    const isSharePointSubdomain = host.endsWith('.sharepoint.com');
    const sharePointTenantLabel = isSharePointSubdomain
      ? host.slice(0, -'.sharepoint.com'.length)
      : '';
    const isOneDriveSharePointHost =
      isSharePointSubdomain &&
      !sharePointTenantLabel.includes('.') &&
      sharePointTenantLabel.endsWith('-my');
    if (
      isOneDriveSharePointHost ||
      host === 'onedrive.live.com' ||
      host.endsWith('.onedrive.live.com') ||
      host === '1drv.ms' ||
      (isSharePointSubdomain && path.startsWith('/personal/'))
    ) {
      return 'OneDrive';
    }
    if (host === 'sharepoint.com' || isSharePointSubdomain) {
      return 'SharePoint';
    }
    if (host === 'teams.microsoft.com' || host.endsWith('.teams.microsoft.com')) {
      return 'Teams';
    }
    return host.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

/**
 * Map an attachment's filename and content type to a concise visual badge (`PDF`, `DOC`, `XLS`, `PPT`, `IMG`, `FILE`)
 * paired with a semantic CSS tone key.
 */
export function ResolveAttachmentFileTypeBadge(
  fileName: string,
  contentType?: string | null,
): InboxAttachmentFileBadge {
  const ext = ExtractFileExtension(fileName);
  const mime = InferAttachmentMimeType(fileName, contentType);

  if (mime === 'application/pdf' || ext === 'pdf') {
    return { Label: 'PDF', Tone: 'pdf' };
  }
  if (
    mime === 'application/msword' ||
    mime === DOCX_MIME ||
    ext === 'doc' ||
    ext === 'docx'
  ) {
    return { Label: 'DOC', Tone: 'doc' };
  }
  if (
    mime.includes('spreadsheet') ||
    mime.includes('excel') ||
    mime === 'text/csv' ||
    ext === 'xls' ||
    ext === 'xlsx' ||
    ext === 'csv'
  ) {
    return { Label: 'XLS', Tone: 'xls' };
  }
  if (
    mime.includes('presentation') ||
    mime.includes('powerpoint') ||
    ext === 'ppt' ||
    ext === 'pptx'
  ) {
    return { Label: 'PPT', Tone: 'ppt' };
  }
  if (SAFE_IMAGE_MIME_SET.has(mime)) {
    return { Label: 'IMG', Tone: 'img' };
  }
  if (SAFE_AUDIO_MIME_SET.has(mime)) {
    return { Label: 'AUD', Tone: 'aud' };
  }
  if (SAFE_VIDEO_MIME_SET.has(mime)) {
    return { Label: 'VID', Tone: 'vid' };
  }
  if (ext in IMAGE_EXT_TO_MIME) {
    return { Label: 'IMG', Tone: 'img' };
  }
  if (ext in AUDIO_EXT_TO_MIME) {
    return { Label: 'AUD', Tone: 'aud' };
  }
  if (ext in VIDEO_EXT_TO_MIME) {
    return { Label: 'VID', Tone: 'vid' };
  }
  return { Label: 'FILE', Tone: 'file' };
}

/** Extract lowercase file extension (without leading dot) from a filename. */
export function ExtractFileExtension(fileName: string): string {
  const cleaned = fileName.trim();
  const lastSlash = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  const base = lastSlash >= 0 ? cleaned.slice(lastSlash + 1) : cleaned;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

/** Normalize a MIME type header by stripping parameters (`; charset=...`) and lowercasing. */
export function NormalizeAttachmentContentType(contentType?: string | null): string {
  if (!contentType) return 'application/octet-stream';
  const base = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (base === 'image/jpg') return 'image/jpeg';
  return base || 'application/octet-stream';
}

/**
 * Classify an attachment into a safe preview renderer kind
 * (`image`, `pdf`, `spreadsheet`, `html`, `markdown`, `text`, `docx`, `unsupported`).
 * HTML attachments (`text/html`, `.html`, `.htm`) route to `'html'` for strictly sandboxed
 * `<iframe sandbox="" srcdoc="...">` preview with strict CSP + `Preview | Source` toggle;
 * Markdown attachments (`text/markdown`, `.md`, `.markdown`) route to `'markdown'` for
 * AST-rendered sanitized Markdown preview + `Preview | Source` toggle.
 */
export function ClassifyAttachmentForPreview(
  fileName: string,
  contentType?: string | null,
): InboxAttachmentPreviewDescriptor {
  const ext = ExtractFileExtension(fileName);
  const rawMime = NormalizeAttachmentContentType(contentType);

  // Explicit recognized MIME types take precedence over extension inference (e.g. audio/webm .webm, audio/mp4 .mp4).
  if (SAFE_IMAGE_MIME_SET.has(rawMime)) {
    return {
      Kind: 'image',
      NormalizedContentType: rawMime,
      FileExtension: ext,
      IconClass: 'fa-regular fa-file-image',
      KindLabel: rawMime === 'image/svg+xml' ? 'SVG Image' : 'Image',
      CanPrint: true,
      IsJson: false,
    };
  }

  if (SAFE_AUDIO_MIME_SET.has(rawMime)) {
    return {
      Kind: 'audio',
      NormalizedContentType: normalizeAudioPlaybackMime(rawMime),
      FileExtension: ext || 'mp3',
      IconClass: 'fa-regular fa-file-audio',
      KindLabel: 'Audio',
      CanPrint: false,
      IsJson: false,
    };
  }

  if (SAFE_VIDEO_MIME_SET.has(rawMime)) {
    return {
      Kind: 'video',
      NormalizedContentType: rawMime,
      FileExtension: ext || 'mp4',
      IconClass: 'fa-regular fa-file-video',
      KindLabel: 'Video',
      CanPrint: false,
      IsJson: false,
    };
  }

  if (ext in IMAGE_EXT_TO_MIME) {
    const resolvedMime = IMAGE_EXT_TO_MIME[ext] ?? 'image/png';
    return {
      Kind: 'image',
      NormalizedContentType: resolvedMime,
      FileExtension: ext,
      IconClass: 'fa-regular fa-file-image',
      KindLabel: resolvedMime === 'image/svg+xml' ? 'SVG Image' : 'Image',
      CanPrint: true,
      IsJson: false,
    };
  }

  if (ext in AUDIO_EXT_TO_MIME) {
    return {
      Kind: 'audio',
      NormalizedContentType: normalizeAudioPlaybackMime(AUDIO_EXT_TO_MIME[ext] ?? 'audio/mpeg'),
      FileExtension: ext || 'mp3',
      IconClass: 'fa-regular fa-file-audio',
      KindLabel: 'Audio',
      CanPrint: false,
      IsJson: false,
    };
  }

  if (ext in VIDEO_EXT_TO_MIME) {
    return {
      Kind: 'video',
      NormalizedContentType: VIDEO_EXT_TO_MIME[ext] ?? 'video/mp4',
      FileExtension: ext || 'mp4',
      IconClass: 'fa-regular fa-file-video',
      KindLabel: 'Video',
      CanPrint: false,
      IsJson: false,
    };
  }

  if (rawMime === 'application/pdf' || ext === 'pdf') {
    return {
      Kind: 'pdf',
      NormalizedContentType: 'application/pdf',
      FileExtension: ext || 'pdf',
      IconClass: 'fa-regular fa-file-pdf',
      KindLabel: 'PDF Document',
      CanPrint: true,
      IsJson: false,
    };
  }

  if (
    SPREADSHEET_MIME_SET.has(rawMime) ||
    rawMime.includes('spreadsheet') ||
    rawMime.includes('excel') ||
    SPREADSHEET_EXTENSIONS.has(ext)
  ) {
    const resolvedSheetMime =
      rawMime === 'application/octet-stream' ? (EXTENSION_TO_MIME[ext] ?? 'application/vnd.ms-excel') : rawMime;
    return {
      Kind: 'spreadsheet',
      NormalizedContentType: resolvedSheetMime,
      FileExtension: ext || 'xlsx',
      IconClass: 'fa-regular fa-file-excel',
      KindLabel: ext === 'csv' ? 'CSV' : ext === 'tsv' ? 'TSV' : 'Spreadsheet',
      CanPrint: true,
      IsJson: false,
    };
  }

  if (rawMime === DOCX_MIME || ext === 'docx') {
    return {
      Kind: 'docx',
      NormalizedContentType: DOCX_MIME,
      FileExtension: ext || 'docx',
      IconClass: 'fa-regular fa-file-word',
      KindLabel: 'Word Document',
      CanPrint: true,
      IsJson: false,
    };
  }

  if (rawMime === 'text/html' || rawMime === 'application/xhtml+xml' || HTML_EXTENSIONS.has(ext)) {
    return {
      Kind: 'html',
      NormalizedContentType: 'text/html',
      FileExtension: ext || 'html',
      IconClass: 'fa-regular fa-file-code',
      KindLabel: 'HTML Document',
      CanPrint: true,
      IsJson: false,
    };
  }

  if (rawMime === 'text/markdown' || rawMime === 'text/x-markdown' || MARKDOWN_EXTENSIONS.has(ext)) {
    return {
      Kind: 'markdown',
      NormalizedContentType: 'text/markdown',
      FileExtension: ext || 'md',
      IconClass: 'fa-regular fa-file-lines',
      KindLabel: 'Markdown',
      CanPrint: true,
      IsJson: false,
    };
  }

  const isJson = rawMime === 'application/json' || rawMime.endsWith('+json') || ext === 'json';
  const isTextMime =
    rawMime.startsWith('text/') ||
    isJson ||
    rawMime === 'application/xml' ||
    rawMime.endsWith('+xml') ||
    rawMime === 'application/javascript' ||
    rawMime === 'application/x-yaml';
  if (isTextMime || TEXT_EXTENSIONS.has(ext)) {
    return {
      Kind: 'text',
      NormalizedContentType: rawMime === 'application/octet-stream' ? inferTextMime(ext) : rawMime,
      FileExtension: ext,
      IconClass: resolveTextIconClass(ext, isJson),
      KindLabel: resolveTextKindLabel(ext, isJson, rawMime),
      CanPrint: true,
      IsJson: isJson,
    };
  }

  return {
    Kind: 'unsupported',
    NormalizedContentType: rawMime,
    FileExtension: ext,
    IconClass: resolveBinaryIconClass(rawMime, ext),
    KindLabel: resolveBinaryKindLabel(rawMime, ext),
    CanPrint: false,
    IsJson: false,
  };
}

/**
 * Verify that raw bytes contain a valid `%PDF-` header signature within the first 1024 bytes
 * (per PDF 1.7 / ISO 32000-1 spec), ensuring non-PDF HTML/script payloads are never loaded
 * into an unsandboxed PDF viewer frame.
 */
export function IsValidPdfBytes(bytes: Uint8Array): boolean {
  if (!bytes || bytes.byteLength < 5) return false;
  const searchLimit = Math.min(bytes.byteLength - 4, 1024);
  for (let i = 0; i < searchLimit; i++) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

/** Decode a Base64 string into raw bytes cleanly across browser, jsdom, and Node runtimes. */
export function DecodeBase64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  if (!cleaned) return new Uint8Array(0);
  if (typeof atob === 'function') {
    try {
      const binary = atob(cleaned);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    } catch {
      return new Uint8Array(0);
    }
  }
  if (typeof Buffer !== 'undefined') {
    try {
      const buf = Buffer.from(cleaned, 'base64');
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch {
      return new Uint8Array(0);
    }
  }
  return new Uint8Array(0);
}

/**
 * Build a strictly validated `data:image/...;base64,...` URL for `<img src>`,
 * ensuring even `image/svg+xml` renders exclusively inside `<img>` (never inline SVG DOM).
 */
export function BuildSafeImageDataUrl(base64: string, contentType: string): string | null {
  const safeMime = NormalizeAttachmentContentType(contentType);
  if (!SAFE_IMAGE_MIME_SET.has(safeMime)) {
    return null;
  }
  const cleaned = base64.replace(/\s+/g, '');
  if (!cleaned || !BASE64_CLEAN_RE.test(cleaned)) {
    return null;
  }
  return `data:${safeMime};base64,${cleaned}`;
}

/**
 * Decode raw attachment bytes via `TextDecoder` (UTF-8), optionally pretty-printing valid JSON,
 * and capping rendered characters so multi-megabyte text files stay responsive.
 */
export function DecodeAttachmentText(
  bytes: Uint8Array,
  isJson: boolean,
  maxDisplayChars: number = DEFAULT_MAX_PREVIEW_TEXT_CHARS,
): InboxDecodedTextPreview {
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let text = decoder.decode(bytes);
  if (isJson && text.length <= maxDisplayChars) {
    try {
      const parsed: unknown = JSON.parse(text);
      text = JSON.stringify(parsed, null, 2);
    } catch {
      // Keep original text when JSON is malformed or comments are present.
    }
  }
  const totalChars = text.length;
  if (totalChars > maxDisplayChars) {
    return {
      Text: text.slice(0, maxDisplayChars),
      Truncated: true,
      TotalChars: totalChars,
    };
  }
  return { Text: text, Truncated: false, TotalChars: totalChars };
}

/**
 * Extract plain-text paragraphs from a `.docx` ZIP archive (`word/document.xml`) with zero
 * external dependencies, using native `DecompressionStream('deflate-raw')` for deflated entries
 * and strict size ceilings against ZIP bombs. Returns `null` when extraction is unsupported or empty.
 */
export async function ExtractDocxParagraphs(bytes: Uint8Array): Promise<InboxDocxPreviewResult | null> {
  const entry = findZipEntry(bytes, 'word/document.xml');
  if (!entry) return null;
  if (entry.UncompressedSize > MAX_DOCX_DOCUMENT_XML_BYTES) return null;

  const xmlBytes = await readZipEntryBytes(bytes, entry);
  if (!xmlBytes || xmlBytes.byteLength === 0) return null;

  const xml = new TextDecoder('utf-8', { fatal: false }).decode(xmlBytes);
  return parseWordDocumentXmlParagraphs(xml);
}

interface ZipEntryLocation {
  CompressionMethod: number;
  CompressedSize: number;
  UncompressedSize: number;
  LocalHeaderOffset: number;
}

function findZipEntry(bytes: Uint8Array, targetPath: string): ZipEntryLocation | null {
  if (bytes.byteLength < 22) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minOffset = Math.max(0, bytes.byteLength - ZIP_MAX_EOCD_SEARCH_BYTES);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === ZIP_EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return null;

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let cursor = centralDirOffset;
  const needle = targetPath.toLowerCase();

  for (let i = 0; i < entryCount && cursor + 46 <= bytes.byteLength; i++) {
    if (view.getUint32(cursor, true) !== ZIP_CEN_SIGNATURE) break;
    const compressionMethod = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);
    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd > bytes.byteLength) break;

    const entryName = decoder.decode(bytes.subarray(cursor + 46, nameEnd)).toLowerCase();
    if (entryName === needle) {
      return {
        CompressionMethod: compressionMethod,
        CompressedSize: compressedSize,
        UncompressedSize: uncompressedSize,
        LocalHeaderOffset: localHeaderOffset,
      };
    }
    cursor = nameEnd + extraLen + commentLen;
  }
  return null;
}

async function readZipEntryBytes(
  bytes: Uint8Array,
  entry: ZipEntryLocation,
): Promise<Uint8Array | null> {
  const offset = entry.LocalHeaderOffset;
  if (offset + 30 > bytes.byteLength) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(offset, true) !== ZIP_LOC_SIGNATURE) return null;

  const nameLen = view.getUint16(offset + 26, true);
  const extraLen = view.getUint16(offset + 28, true);
  const dataStart = offset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.CompressedSize;
  if (dataEnd > bytes.byteLength) return null;

  const payload = bytes.subarray(dataStart, dataEnd);
  if (entry.CompressionMethod === 0) {
    return payload.byteLength <= MAX_DOCX_DOCUMENT_XML_BYTES ? payload : null;
  }
  if (entry.CompressionMethod === 8 && typeof DecompressionStream === 'function') {
    return inflateRawBounded(payload, MAX_DOCX_DOCUMENT_XML_BYTES);
  }
  return null;
}

async function inflateRawBounded(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array | null> {
  try {
    const stream = new DecompressionStream('deflate-raw');
    const writer = stream.writable.getWriter();
    const copy = new Uint8Array(compressed.byteLength);
    copy.set(compressed);
    const writePromise = writer.write(copy).then(() => writer.close());
    const reader = stream.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
    }
    await writePromise;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const chunk of chunks) {
      out.set(chunk, pos);
      pos += chunk.byteLength;
    }
    return out;
  } catch {
    return null;
  }
}

function parseWordDocumentXmlParagraphs(xml: string): InboxDocxPreviewResult | null {
  const paragraphs: string[] = [];
  let truncated = false;
  const paragraphRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gi;
  let pMatch: RegExpExecArray | null = paragraphRe.exec(xml);

  while (pMatch !== null) {
    const inner = pMatch[1] ?? '';
    const line = extractWordParagraphText(inner).trim();
    if (line.length > 0) {
      if (paragraphs.length >= MAX_DOCX_PREVIEW_PARAGRAPHS) {
        truncated = true;
        break;
      }
      paragraphs.push(line);
    }
    pMatch = paragraphRe.exec(xml);
  }
  return paragraphs.length > 0 ? { Paragraphs: paragraphs, Truncated: truncated } : null;
}

function extractWordParagraphText(paragraphXml: string): string {
  const parts: string[] = [];
  const tokenRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:(tab|br)\b[^>]*\/>/gi;
  let match: RegExpExecArray | null = tokenRe.exec(paragraphXml);
  while (match !== null) {
    if (match[1] !== undefined) {
      parts.push(decodeBasicXmlEntities(match[1]));
    } else if (match[2]?.toLowerCase() === 'tab') {
      parts.push('\t');
    } else if (match[2]?.toLowerCase() === 'br') {
      parts.push('\n');
    }
    match = tokenRe.exec(paragraphXml);
  }
  return parts.join('');
}

function decodeBasicXmlEntities(text: string): string {
  return text.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g, (full, hex, dec, named) => {
    if (hex) {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (dec) {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    switch (named) {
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
        return full;
    }
  });
}

function inferTextMime(ext: string): string {
  switch (ext) {
    case 'json':
      return 'application/json';
    case 'csv':
      return 'text/csv';
    case 'md':
    case 'markdown':
      return 'text/markdown';
    case 'html':
    case 'htm':
      return 'text/html';
    case 'xml':
      return 'application/xml';
    default:
      return 'text/plain';
  }
}

function resolveTextIconClass(ext: string, isJson: boolean): string {
  if (ext === 'csv' || ext === 'tsv') return 'fa-regular fa-file-excel';
  if (isJson || ['ts', 'tsx', 'js', 'jsx', 'css', 'scss', 'sql', 'py', 'sh', 'xml', 'yaml', 'yml', 'html', 'htm'].includes(ext)) {
    return 'fa-regular fa-file-code';
  }
  return 'fa-regular fa-file-lines';
}

function resolveTextKindLabel(ext: string, isJson: boolean, mime: string): string {
  if (isJson) return 'JSON';
  if (ext === 'csv' || mime === 'text/csv') return 'CSV';
  if (ext === 'md' || ext === 'markdown' || mime === 'text/markdown') return 'Markdown';
  if (ext === 'html' || ext === 'htm' || mime === 'text/html') return 'HTML Source';
  if (ext === 'xml' || mime === 'application/xml') return 'XML';
  if (['ts', 'tsx', 'js', 'jsx', 'css', 'scss', 'sql', 'py', 'sh', 'yaml', 'yml'].includes(ext)) {
    return ext.toUpperCase();
  }
  return 'Plain Text';
}

function resolveBinaryIconClass(mime: string, ext: string): string {
  if (mime.includes('spreadsheet') || mime.includes('excel') || ext === 'xlsx' || ext === 'xls') {
    return 'fa-regular fa-file-excel';
  }
  if (mime.includes('presentation') || mime.includes('powerpoint') || ext === 'pptx' || ext === 'ppt') {
    return 'fa-regular fa-file-powerpoint';
  }
  if (mime.includes('msword') || ext === 'doc') {
    return 'fa-regular fa-file-word';
  }
  if (mime.includes('zip') || mime.includes('compressed') || ext === 'zip' || ext === 'gz' || ext === 'tar') {
    return 'fa-regular fa-file-zipper';
  }
  return 'fa-solid fa-paperclip';
}

function resolveBinaryKindLabel(mime: string, ext: string): string {
  if (mime.includes('spreadsheet') || mime.includes('excel') || ext === 'xlsx' || ext === 'xls') {
    return 'Spreadsheet';
  }
  if (mime.includes('presentation') || mime.includes('powerpoint') || ext === 'pptx' || ext === 'ppt') {
    return 'Presentation';
  }
  if (mime.includes('msword') || ext === 'doc') {
    return 'Word Document';
  }
  if (ext) {
    return `${ext.toUpperCase()} File`;
  }
  return 'Attachment';
}

const HTML_PREVIEW_BLOCK_TAGS = new Set<string>([
  'script',
  'noscript',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'base',
  'portal',
  'foreignobject',
  'audio',
  'video',
]);

const HTML_PREVIEW_VOID_TAGS = new Set<string>(['link']);

const UNSAFE_HTML_URI_ATTR_RE =
  /(^|[\s/"'])(href|xlink:href|src|action|formaction|data|srcdoc)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;

const SANDBOXED_HTML_CSP_META = `<meta http-equiv="Content-Security-Policy" content="${SANDBOXED_HTML_PREVIEW_CSP}">`;

const SANDBOXED_HTML_BASE_STYLE =
  '<style>:where(:root){color-scheme:light;}:where(html,body){background-color:#ffffff;color:#111827;}</style>';

const SANDBOXED_HTML_FRAGMENT_STYLE =
  '<style>:where(:root){color-scheme:light;}:where(html,body){background-color:#ffffff;color:#111827;margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;line-height:1.6;}:where(body){padding:20px;}</style>';

function isDangerousUriValue(rawValue: string): boolean {
  const decoded = DecodeBasicHtmlEntities(rawValue);
  let collapsed = '';
  for (let i = 0; i < decoded.length; i++) {
    const code = decoded.charCodeAt(i);
    if (code > 32) {
      collapsed += decoded[i]!;
    }
  }
  const lower = collapsed.toLowerCase();
  return (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('data:text/html') ||
    lower.startsWith('data:application/xhtml')
  );
}

function stripDangerousHtmlUriAttrs(html: string): string {
  return html.replace(
    UNSAFE_HTML_URI_ATTR_RE,
    (
      full,
      leadSep: string,
      attrName: string,
      dq: string | undefined,
      sq: string | undefined,
      bare: string | undefined,
    ) => {
      const lowerAttr = attrName.toLowerCase();
      const value = (dq ?? sq ?? bare ?? '').trim();
      if (lowerAttr !== 'srcdoc' && !isDangerousUriValue(value)) {
        return full;
      }
      const prefix = leadSep === '/' ? ' ' : leadSep === '"' || leadSep === "'" ? `${leadSep} ` : leadSep;
      return `${prefix}data-mj-stripped-${lowerAttr.replace(/[^a-z]/g, '')}="blocked"`;
    },
  );
}

/**
 * Quote-aware linear scan for the closing `>` of an HTML opening tag so quoted attribute values
 * containing `>` (e.g. `<head data-x=">">`) never terminate the tag early.
 */
function findHtmlTagCloseIndex(html: string, openLtIndex: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = openLtIndex + 1; i < html.length; i++) {
    const ch = html[i]!;
    if (quote !== null) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

/**
 * Find the end index of a top-level opening `<head...>` or `<html...>` tag occurring strictly
 * before any body/visible elements (linear scan, immune to attribute-quoted decoy tags).
 */
function findTopLevelTagEnd(html: string, targetTag: 'head' | 'html'): number {
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) return -1;
    const between = html.slice(i, lt);
    if (between.trim().length > 0) {
      return -1;
    }
    if (html.startsWith('<!--', lt)) {
      const commentEnd = html.indexOf('-->', lt + 4);
      if (commentEnd === -1) return -1;
      i = commentEnd + 3;
      continue;
    }
    const gt = findHtmlTagCloseIndex(html, lt);
    if (gt === -1) return -1;
    const rawTag = html.slice(lt + 1, gt).trim();
    const tagMatch = /^([!?/]?[a-z][a-z0-9-]*)/i.exec(rawTag);
    const tagName = tagMatch ? tagMatch[1]!.toLowerCase() : '';
    if (tagName === targetTag) {
      return gt + 1;
    }
    if (tagName === '!doctype' || (targetTag === 'head' && tagName === 'html')) {
      i = gt + 1;
      continue;
    }
    return -1;
  }
  return -1;
}

/**
 * Prepare untrusted HTML attachment source for strictly sandboxed `<iframe sandbox="" srcdoc="...">`
 * preview:
 * 1. Strips `<script>`, `<iframe>`, `<frame>`, `<frameset>`, `<object>`, `<embed>`, `<applet>`,
 *    `<base>`, `<portal>`, `<foreignObject>`, `<audio>`, `<video>`, `<link>`, ALL `<meta http-equiv=...>`,
 *    inline `on*=` event handlers, `srcdoc=`, and `javascript:`/`vbscript:`/`data:text/html` URI attributes.
 * 2. Neutralizes external remote image/CSS `url(...)`/`@import` tracking requests (preserving `data:`).
 * 3. Injects strict CSP `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;">`
 *    at the start of `<head>` plus a zero-specificity readable light-canvas fallback style.
 */
export function BuildSandboxedHtmlPreviewDocument(rawHtml: string): string {
  const noNulls = (rawHtml ?? '').replace(/\u0000/g, '');
  let cleaned = StripDisallowedHtmlLinear(noNulls, {
    BlockTags: HTML_PREVIEW_BLOCK_TAGS,
    VoidOrSingleTags: HTML_PREVIEW_VOID_TAGS,
    StripMetaRefresh: true,
    StripAllMetaHttpEquiv: true,
  });
  cleaned = stripDangerousHtmlUriAttrs(cleaned);
  cleaned = BlockExternalEmailImages(cleaned).Html;

  const headEnd = findTopLevelTagEnd(cleaned, 'head');
  if (headEnd !== -1) {
    return `${cleaned.slice(0, headEnd)}${SANDBOXED_HTML_CSP_META}${SANDBOXED_HTML_BASE_STYLE}${cleaned.slice(headEnd)}`;
  }

  const htmlEnd = findTopLevelTagEnd(cleaned, 'html');
  if (htmlEnd !== -1) {
    return `${cleaned.slice(0, htmlEnd)}<head><meta charset="utf-8">${SANDBOXED_HTML_CSP_META}${SANDBOXED_HTML_BASE_STYLE}</head>${cleaned.slice(htmlEnd)}`;
  }

  return `<!DOCTYPE html><html><head><meta charset="utf-8">${SANDBOXED_HTML_CSP_META}${SANDBOXED_HTML_FRAGMENT_STYLE}</head><body>${cleaned}</body></html>`;
}

/** The inline pane holds decoded bytes and a Base64 copy at once. Leave larger documents to the native viewer. */
export const MAX_INLINE_PREVIEW_BYTES = 10 * 1024 * 1024;

export function CanPreviewInboxDocument(fileName: string, contentType?: string | null, sizeBytes?: number | null): boolean {
  if (sizeBytes != null && (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || sizeBytes > MAX_INLINE_PREVIEW_BYTES)) return false;
  const mime = InferAttachmentMimeType(fileName, contentType);
  const { Kind, FileExtension, NormalizedContentType } = ClassifyAttachmentForPreview(fileName, mime);
  if (/^(?:docx?|xlsx?|pptx?|svg)$/i.test(FileExtension) || mime === 'image/svg+xml') return false;
  return Kind === 'pdf' || Kind === 'html' || Kind === 'markdown' ||
    (Kind === 'image' && NormalizedContentType !== 'image/svg+xml') ||
    (Kind === 'text' && (NormalizedContentType.startsWith('text/') || NormalizedContentType === 'application/json' ||
      NormalizedContentType.endsWith('+json')));
}


function normalizeAudioPlaybackMime(mime: string): string {
  switch (mime) {
    case 'audio/mp3':
      return 'audio/mpeg';
    case 'audio/x-wav':
    case 'audio/wave':
      return 'audio/wav';
    case 'audio/x-m4a':
    case 'audio/m4a':
      return 'audio/mp4';
    case 'audio/x-flac':
      return 'audio/flac';
    default:
      return mime;
  }
}

/** True ONLY for safe raster image MIME types permitted in thumbnails (explicitly excludes image/svg+xml). */
export function IsSafeRasterImageMime(contentType?: string | null): boolean {
  const normalized = NormalizeAttachmentContentType(contentType);
  return SAFE_RASTER_IMAGE_MIME_SET.has(normalized);
}

/** True ONLY for explicitly allowlisted browser-playable video MIME types. */
export function IsSafeVideoMime(contentType?: string | null): boolean {
  const normalized = NormalizeAttachmentContentType(contentType);
  return SAFE_VIDEO_MIME_SET.has(normalized);
}

/** True ONLY for explicitly allowlisted browser-playable audio MIME types. */
export function IsSafeAudioMime(contentType?: string | null): boolean {
  const normalized = NormalizeAttachmentContentType(contentType);
  return SAFE_AUDIO_MIME_SET.has(normalized);
}

/**
 * Inspect leading magic bytes of a decoded buffer to verify it is genuinely a safe raster image
 * (PNG, JPEG, GIF, WebP, BMP, or AVIF). Returns the canonical raster MIME type or `null` when
 * bytes do not match a known raster header (blocks SVG/HTML payloads spoofing `image/png`).
 */
export function SniffSafeRasterImageMime(bytes: Uint8Array): string | null {
  if (!bytes || bytes.byteLength < 4) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF87a / GIF89a
  if (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  // BMP: BM
  if (bytes[0] === 0x42 && bytes[1] === 0x4d && bytes.byteLength >= 14) {
    return 'image/bmp';
  }
  // AVIF: ....ftypavif / ....ftypavis
  if (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70 &&
    bytes[8] === 0x61 &&
    bytes[9] === 0x76 &&
    bytes[10] === 0x69 &&
    (bytes[11] === 0x66 || bytes[11] === 0x73)
  ) {
    return 'image/avif';
  }
  return null;
}

/** Minimal attachment metadata accepted by {@link IsAttachmentThumbnailEligible}. */
export interface InboxThumbnailEligibilityInput {
  FileName: string;
  ContentType?: string | null;
  ContentBase64?: string | null;
  AttachmentKind?: string | null;
  ExternalUrl?: string | null;
}

/**
 * Determine whether an attachment should lazily fetch a visual thumbnail preview from the host.
 * Covers Teams `HostedImage`, cloud `Reference` attachments with validated `https://` URLs,
 * and all raster `image/*` attachments (inferred from ContentType OR filename extension).
 * Explicitly returns `false` for inline-base64 attachments (already hydrated) and `image/svg+xml`
 * (SVGs are rendered exclusively inside sandboxed `<img src="data:image/svg+xml;base64,...">` on click/inline).
 */
export function IsAttachmentThumbnailEligible(att: InboxThumbnailEligibilityInput): boolean {
  if (att.ContentBase64) {
    return false;
  }
  if (att.AttachmentKind === 'Reference' && Boolean(ValidateSafeHttpsUrl(att.ExternalUrl))) {
    return true;
  }
  if (att.AttachmentKind === 'HostedImage') {
    return true;
  }
  const inferred = InferAttachmentMimeType(att.FileName, att.ContentType);
  return IsSafeRasterImageMime(inferred);
}

/** Format media duration in seconds into a compact `m:ss` or `h:mm:ss` display label. */
export function FormatMediaDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '--:--';
  }
  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const paddedSecs = secs < 10 ? `0${secs}` : String(secs);
  if (hours > 0) {
    const paddedMins = minutes < 10 ? `0${minutes}` : String(minutes);
    return `${hours}:${paddedMins}:${paddedSecs}`;
  }
  return `${minutes}:${paddedSecs}`;
}

/** Cycle inline audio/video playback speed across `1x -> 1.5x -> 2x -> 1x`. */
export function NextMediaPlaybackRate(current: number): number {
  const idx = DEFAULT_MEDIA_PLAYBACK_RATES.findIndex((r) => Math.abs(r - current) < 0.01);
  if (idx === -1) {
    return DEFAULT_MEDIA_PLAYBACK_RATES[0]!;
  }
  return DEFAULT_MEDIA_PLAYBACK_RATES[(idx + 1) % DEFAULT_MEDIA_PLAYBACK_RATES.length]!;
}
