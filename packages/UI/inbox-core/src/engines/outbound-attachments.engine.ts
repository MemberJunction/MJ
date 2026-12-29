/**
 * Pure L0 Outbound Attachment Validation, Sanitization, Formatting, and File-Tone Engine.
 * Shared across server validation (`@memberjunction/inbox-server`) and L1/L1R/L1A UI controllers
 * so limits, filename sanitization, and MIME/extension rules stay in strict lockstep.
 */

import type { InboxAttachmentModel } from '../types/inbox-models.js';

/** Default per-file outbound attachment size limit (3 MiB, matching Microsoft Graph inline fileAttachment limit). */
export const DEFAULT_MAX_OUTBOUND_ATTACHMENT_BYTES = 3 * 1024 * 1024; // 3 MiB Microsoft Graph inline fileAttachment ceiling

/** Default combined total outbound attachment payload limit across all files on one message (10 MiB). */
export const DEFAULT_MAX_OUTBOUND_TOTAL_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MiB combined payload cap preventing oversized GraphQL / DB outbox records

/** Default maximum number of outbound attachments permitted on a single message. */
export const DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT = 10; // bounds per-message attachment count against payload abuse

/** Maximum safe filename length accepted for outbound attachments. */
const MAX_OUTBOUND_ATTACHMENT_FILENAME_LENGTH = 255; // standard POSIX/NTFS/MIME filename ceiling

/** Bytes in one kibibyte for human-readable file size display. */
const BYTES_PER_KB = 1024; // binary unit conversion for attachment size formatting

/** Bytes in one mebibyte for human-readable file size display. */
const BYTES_PER_MB = 1024 * 1024; // binary unit conversion for attachment size formatting

/** RFC 6838 MIME type/subtype pattern (rejects CR/LF header injection and malformed MIME tokens). */
const SAFE_MIME_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,127}$/;

/** Executable/script file extensions blocked on outbound attachments for defense-in-depth. */
export const BLOCKED_OUTBOUND_ATTACHMENT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.msp',
  '.scr',
  '.pif',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.ps1',
  '.sh',
  '.dll',
  '.cpl',
  '.hta',
  '.jar',
  '.reg',
]);

/** Executable/active MIME types blocked on outbound attachments. */
export const BLOCKED_OUTBOUND_ATTACHMENT_MIMES: ReadonlySet<string> = new Set([
  'application/x-msdownload',
  'application/x-msdos-program',
  'application/x-executable',
  'application/x-dosexec',
  'application/x-msi',
  'application/x-sh',
  'application/x-shellscript',
  'application/x-bat',
  'application/x-csh',
  'application/x-httpd-php',
  'application/java-archive',
]);

/** Provider/channel attachment constraints evaluated on client and server. */
export interface InboxOutboundAttachmentLimits {
  MaxAttachmentSizeBytes?: number;
  MaxAttachmentCount?: number;
  MaxTotalAttachmentBytes?: number;
}

/** Visual file-type classification for outbound attachment chips. */
export interface InboxAttachmentFileTone {
  IconClass: string;
  Tone: 'pdf' | 'doc' | 'xls' | 'ppt' | 'img' | 'zip' | 'file';
  ExtLabel: string;
}

/**
 * Strictly validate and normalize an outbound attachment filename.
 * Rejects path traversal (`..`), path separators (`/` or `\`), null bytes, and CR/LF header injection.
 */
export function SanitizeOutboundAttachmentFileName(
  raw: string | null | undefined,
): { Ok: true; FileName: string } | { Ok: false; ErrorMessage: string } {
  if (typeof raw !== 'string') {
    return { Ok: false, ErrorMessage: 'Attachment is missing a valid filename.' };
  }
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    return { Ok: false, ErrorMessage: 'Attachment filename contains illegal control characters.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { Ok: false, ErrorMessage: 'Attachment filename cannot be empty.' };
  }
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    return {
      Ok: false,
      ErrorMessage: `Attachment filename "${trimmed}" contains disallowed path traversal or separator characters.`,
    };
  }
  if (trimmed === '.' || trimmed.startsWith('.')) {
    return {
      Ok: false,
      ErrorMessage: `Attachment filename "${trimmed}" cannot start with a dot.`,
    };
  }
  if (trimmed.length > MAX_OUTBOUND_ATTACHMENT_FILENAME_LENGTH) {
    return {
      Ok: false,
      ErrorMessage: `Attachment filename exceeds the ${MAX_OUTBOUND_ATTACHMENT_FILENAME_LENGTH}-character limit.`,
    };
  }
  const ext = extractLowerExtension(trimmed);
  if (ext && BLOCKED_OUTBOUND_ATTACHMENT_EXTENSIONS.has(ext)) {
    return {
      Ok: false,
      ErrorMessage: `Attachment "${trimmed}" uses a blocked executable file type (${ext}).`,
    };
  }
  return { Ok: true, FileName: trimmed };
}

/**
 * Sanitize a browser-supplied `File.name` to a safe basename for display and validation.
 * Strips directory prefixes if a browser supplies a relative path (e.g. webkitRelativePath),
 * while preserving `..` so strict validators still reject traversal attempts.
 */
export function ExtractSafeClientFileName(raw: string): string {
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!cleaned) return '';
  const segments = cleaned.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] ?? cleaned;
}

/**
 * Strictly validate an outbound attachment MIME content type (RFC 6838 syntax, zero header injection,
 * and blocks active executable MIME types).
 */
export function ValidateOutboundAttachmentMimeType(
  raw: string | null | undefined,
): { Ok: true; ContentType: string } | { Ok: false; ErrorMessage: string } {
  if (raw === undefined || raw === null || raw.trim() === '') {
    return { Ok: true, ContentType: 'application/octet-stream' };
  }
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    return { Ok: false, ErrorMessage: 'Attachment content type contains illegal control characters.' };
  }
  const baseType = raw.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!baseType || !SAFE_MIME_TYPE_RE.test(baseType)) {
    return { Ok: false, ErrorMessage: `Attachment content type "${raw.trim()}" is not a valid MIME type.` };
  }
  if (BLOCKED_OUTBOUND_ATTACHMENT_MIMES.has(baseType)) {
    return {
      Ok: false,
      ErrorMessage: `Attachment content type "${baseType}" is blocked for security reasons.`,
    };
  }
  return { Ok: true, ContentType: baseType };
}

/** Resolve effective positive attachment limits from optional provider capability overrides. */
export function ResolveEffectiveAttachmentLimits(
  limits?: InboxOutboundAttachmentLimits | null,
): Required<InboxOutboundAttachmentLimits> {
  const maxFileBytes =
    typeof limits?.MaxAttachmentSizeBytes === 'number' &&
    Number.isFinite(limits.MaxAttachmentSizeBytes) &&
    limits.MaxAttachmentSizeBytes > 0
      ? Math.floor(limits.MaxAttachmentSizeBytes)
      : DEFAULT_MAX_OUTBOUND_ATTACHMENT_BYTES;
  const maxCount =
    typeof limits?.MaxAttachmentCount === 'number' &&
    Number.isFinite(limits.MaxAttachmentCount) &&
    limits.MaxAttachmentCount > 0
      ? Math.floor(limits.MaxAttachmentCount)
      : DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT;
  const maxTotalBytes =
    typeof limits?.MaxTotalAttachmentBytes === 'number' &&
    Number.isFinite(limits.MaxTotalAttachmentBytes) &&
    limits.MaxTotalAttachmentBytes > 0
      ? Math.floor(limits.MaxTotalAttachmentBytes)
      : Math.max(DEFAULT_MAX_OUTBOUND_TOTAL_ATTACHMENT_BYTES, maxFileBytes);
  return {
    MaxAttachmentSizeBytes: maxFileBytes,
    MaxAttachmentCount: maxCount,
    MaxTotalAttachmentBytes: maxTotalBytes,
  };
}

/**
 * Validate a candidate outbound attachment against filename safety, MIME policy,
 * per-file size limit, attachment count cap, and combined total size limit.
 */
export function ValidateClientOutboundAttachment(
  candidate: { FileName: string; ContentType?: string | null; SizeBytes: number },
  existing: ReadonlyArray<Pick<InboxAttachmentModel, 'SizeBytes'>>,
  limits?: InboxOutboundAttachmentLimits | null,
): { Valid: true; SafeFileName: string; SafeContentType: string } | { Valid: false; ErrorMessage: string } {
  const effective = ResolveEffectiveAttachmentLimits(limits);
  if (existing.length >= effective.MaxAttachmentCount) {
    return {
      Valid: false,
      ErrorMessage: `Maximum of ${effective.MaxAttachmentCount} attachments reached. Remove a file before adding more.`,
    };
  }
  const nameRes = SanitizeOutboundAttachmentFileName(candidate.FileName);
  if (nameRes.Ok === false) {
    return { Valid: false, ErrorMessage: nameRes.ErrorMessage };
  }
  const mimeRes = ValidateOutboundAttachmentMimeType(candidate.ContentType);
  if (mimeRes.Ok === false) {
    return { Valid: false, ErrorMessage: mimeRes.ErrorMessage };
  }
  if (!Number.isFinite(candidate.SizeBytes) || candidate.SizeBytes <= 0) {
    return {
      Valid: false,
      ErrorMessage: `Attachment "${nameRes.FileName}" is empty (0 bytes) and cannot be attached.`,
    };
  }
  if (candidate.SizeBytes > effective.MaxAttachmentSizeBytes) {
    return {
      Valid: false,
      ErrorMessage: `"${nameRes.FileName}" (${FormatAttachmentFileSize(candidate.SizeBytes)}) exceeds the ${FormatAttachmentFileSize(effective.MaxAttachmentSizeBytes)} per-file limit.`,
    };
  }
  const existingTotal = existing.reduce(
    (sum, att) => sum + (Number.isFinite(att.SizeBytes) && att.SizeBytes > 0 ? att.SizeBytes : 0),
    0,
  );
  if (existingTotal + candidate.SizeBytes > effective.MaxTotalAttachmentBytes) {
    return {
      Valid: false,
      ErrorMessage: `Adding "${nameRes.FileName}" exceeds the ${FormatAttachmentFileSize(effective.MaxTotalAttachmentBytes)} total attachment limit.`,
    };
  }
  return {
    Valid: true,
    SafeFileName: nameRes.FileName,
    SafeContentType: mimeRes.ContentType,
  };
}

/** Format an attachment byte count into a crisp human-readable label (`420 B`, `18 KB`, `2.4 MB`). */
export function FormatAttachmentFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes < BYTES_PER_KB) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < BYTES_PER_MB) {
    return `${Math.max(1, Math.round(bytes / BYTES_PER_KB))} KB`;
  }
  const mb = bytes / BYTES_PER_MB;
  return `${mb >= 10 ? Math.round(mb) : Number(mb.toFixed(1))} MB`;
}

/** Resolve semantic Font Awesome icon class and file-type tone badge for an attachment chip. */
export function ResolveAttachmentFileTone(
  fileName: string,
  contentType?: string | null,
): InboxAttachmentFileTone {
  const ext = extractLowerExtension(fileName);
  const mime = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';

  if (ext === '.pdf' || mime === 'application/pdf') {
    return { IconClass: 'fa-solid fa-file-pdf', Tone: 'pdf', ExtLabel: 'PDF' };
  }
  if (
    ext === '.doc' ||
    ext === '.docx' ||
    ext === '.rtf' ||
    mime.includes('wordprocessingml') ||
    mime === 'application/msword'
  ) {
    return { IconClass: 'fa-solid fa-file-word', Tone: 'doc', ExtLabel: 'DOC' };
  }
  if (
    ext === '.xls' ||
    ext === '.xlsx' ||
    ext === '.csv' ||
    mime.includes('spreadsheetml') ||
    mime === 'text/csv'
  ) {
    return { IconClass: 'fa-solid fa-file-excel', Tone: 'xls', ExtLabel: ext === '.csv' ? 'CSV' : 'XLS' };
  }
  if (ext === '.ppt' || ext === '.pptx' || mime.includes('presentationml')) {
    return { IconClass: 'fa-solid fa-file-powerpoint', Tone: 'ppt', ExtLabel: 'PPT' };
  }
  if (
    mime.startsWith('image/') ||
    ext === '.png' ||
    ext === '.jpg' ||
    ext === '.jpeg' ||
    ext === '.gif' ||
    ext === '.webp'
  ) {
    return { IconClass: 'fa-solid fa-file-image', Tone: 'img', ExtLabel: 'IMG' };
  }
  if (ext === '.zip' || ext === '.gz' || ext === '.tar' || mime === 'application/zip') {
    return { IconClass: 'fa-solid fa-file-zipper', Tone: 'zip', ExtLabel: 'ZIP' };
  }
  const label = ext ? ext.slice(1).toUpperCase().slice(0, 4) : 'FILE';
  return { IconClass: 'fa-solid fa-file-lines', Tone: 'file', ExtLabel: label };
}

function extractLowerExtension(fileName: string): string {
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === fileName.length - 1) {
    return '';
  }
  return fileName.slice(dotIdx).toLowerCase();
}
