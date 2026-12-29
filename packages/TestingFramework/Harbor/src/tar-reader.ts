import { gunzipSync } from 'node:zlib';
import type { HarborSecurityLimits } from './limits.js';
import { IsHarborHostArtifactPath, ValidateArchiveEntries } from './path-safety.js';
import type {
    HarborArchiveEntryMetadata,
    HarborArchiveEntryType,
    HarborBundleFile,
    HarborValidationIssue,
} from './types.js';

const TAR_BLOCK_SIZE = 512; // Standard POSIX ustar tar header/data block size in bytes
const TAR_CHECKSUM_OFFSET = 148; // Byte offset of checksum field inside a 512-byte tar header
const TAR_CHECKSUM_LENGTH = 8; // Length of checksum field inside a 512-byte tar header
const TAR_HEADER_SLACK_BYTES = 1024; // Two trailing EOF zero blocks allowed past uncompressed total
const MAX_CONSECUTIVE_METADATA_HEADERS = 4; // Cap consecutive PAX/GNU extended headers to stop metadata-spam DoS
const MAX_TAR_HEADER_ENTRIES_MULTIPLIER = 4; // Bound total tar headers (incl. directories/PAX) relative to MaxFiles
const BASE256_FLAG = 0x80; // High bit marks GNU/POSIX base-256 numeric size encoding
const BASE256_SIGN_BIT = 0x40; // Bit 6 marks negative two's-complement base-256 size

interface TarHeaderParseResult {
    Ok: boolean;
    Entry?: HarborArchiveEntryMetadata;
    RawSize?: number;
    TypeFlag?: number;
    ErrorCode?: string;
    ErrorMessage?: string;
}

interface PendingTarOverrides {
    Path: string | null;
    Size: number | null;
    ConsecutiveMetaHeaders: number;
}

/** Result of safely decoding an in-memory `.tar` or `.tar.gz` archive buffer. */
export interface TarDecodeResult {
    Files: HarborBundleFile[];
    Issues: HarborValidationIssue[];
}

/**
 * Safely decompresses a `.tar.gz` buffer with `zlib.gunzipSync`'s native
 * `maxOutputLength` guard (blocking gzip bombs before unbounded allocation)
 * and parses the inner POSIX tar stream without executing any external tool.
 */
export function DecodeTarGzSafely(
    compressedBytes: Uint8Array,
    limits: HarborSecurityLimits,
): TarDecodeResult {
    if (compressedBytes.byteLength > limits.MaxArchiveCompressedBytes) {
        return {
            Files: [],
            Issues: [{
                Severity: 'error',
                Code: 'ARCHIVE_COMPRESSED_TOO_LARGE',
                Message: `Compressed archive (${compressedBytes.byteLength} bytes) exceeds limit of ${limits.MaxArchiveCompressedBytes} bytes.`,
            }],
        };
    }

    const maxInflated = limits.MaxTotalBytes + limits.MaxFiles * TAR_BLOCK_SIZE + TAR_HEADER_SLACK_BYTES;
    let rawTar: Buffer;
    try {
        rawTar = gunzipSync(compressedBytes, { maxOutputLength: maxInflated });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
            Files: [],
            Issues: [{
                Severity: 'error',
                Code: 'ARCHIVE_DECOMPRESS_FAILED',
                Message: `Failed to safely decompress .tar.gz archive (possible corruption or gzip bomb): ${message}`,
            }],
        };
    }

    if (compressedBytes.byteLength > 0) {
        const ratio = rawTar.byteLength / compressedBytes.byteLength;
        if (ratio > limits.MaxCompressionRatio) {
            return {
                Files: [],
                Issues: [{
                    Severity: 'error',
                    Code: 'ARCHIVE_BOMB_RATIO',
                    Message: `Archive expansion ratio (${ratio.toFixed(1)}:1) exceeds limit of ${limits.MaxCompressionRatio}:1.`,
                }],
            };
        }
    }

    return DecodeTarSafely(new Uint8Array(rawTar), limits);
}

/**
 * Safely decodes a POSIX ustar `.tar` archive buffer in pure TypeScript.
 * Verifies header checksums, rejects symlinks/hardlinks/device nodes/FIFOs,
 * checks path traversal, duplicate names, file counts, and byte caps.
 */
export function DecodeTarSafely(
    tarBytes: Uint8Array,
    limits: HarborSecurityLimits,
): TarDecodeResult {
    const entries: HarborArchiveEntryMetadata[] = [];
    const files: HarborBundleFile[] = [];
    const issues: HarborValidationIssue[] = [];
    const pending: PendingTarOverrides = { Path: null, Size: null, ConsecutiveMetaHeaders: 0 };
    const maxHeaders = limits.MaxFiles * MAX_TAR_HEADER_ENTRIES_MULTIPLIER;
    let offset = 0;
    let totalBytes = 0;
    let headerCount = 0;

    while (offset + TAR_BLOCK_SIZE <= tarBytes.byteLength) {
        const header = tarBytes.subarray(offset, offset + TAR_BLOCK_SIZE);
        if (isZeroBlock(header)) {
            if (pending.Path !== null || pending.Size !== null) {
                return failTar(issues, 'ARCHIVE_TRUNCATED', 'Extended tar metadata header had no following entry.');
            }
            break;
        }
        headerCount += 1;
        if (headerCount > maxHeaders) {
            return failTar(issues, 'LIMIT_MAX_FILES', `Archive exceeds maximum header count of ${maxHeaders}.`);
        }
        if (!verifyTarChecksum(header)) {
            return failTar(issues, 'ARCHIVE_INVALID_CHECKSUM', `Invalid POSIX tar header checksum at offset ${offset}.`);
        }
        const parsed = parseTarHeader(header);
        if (!parsed.Ok || !parsed.Entry || parsed.RawSize === undefined || parsed.TypeFlag === undefined) {
            return failTar(
                issues,
                parsed.ErrorCode ?? 'ARCHIVE_INVALID_SIZE',
                parsed.ErrorMessage ?? `Invalid tar header at offset ${offset}.`,
            );
        }

        const dataOffset = offset + TAR_BLOCK_SIZE;
        const metaOutcome = handleExtendedMetadataHeader(tarBytes, dataOffset, parsed.TypeFlag, parsed.RawSize, limits, pending);
        if (metaOutcome.Handled) {
            if (metaOutcome.Issue) {
                issues.push(metaOutcome.Issue);
                return { Files: [], Issues: issues };
            }
            if (metaOutcome.NextOffset <= offset) {
                return failTar(issues, 'ARCHIVE_INVALID_SIZE', 'Tar metadata header failed to advance archive offset.');
            }
            offset = metaOutcome.NextOffset;
            continue;
        }

        const step = consumeTarEntry(tarBytes, dataOffset, parsed.Entry, parsed.RawSize, limits, pending, files, entries, totalBytes);
        if (step.Issue) {
            issues.push(step.Issue);
            return { Files: [], Issues: issues };
        }
        if (step.NextOffset <= offset) {
            return failTar(issues, 'ARCHIVE_INVALID_SIZE', 'Tar entry failed to advance archive offset.');
        }
        totalBytes = step.TotalBytes;
        offset = step.NextOffset;
    }

    if (pending.Path !== null || pending.Size !== null) {
        return failTar(issues, 'ARCHIVE_TRUNCATED', 'Extended tar metadata header had no following entry.');
    }

    issues.push(...ValidateArchiveEntries(entries, limits));
    if (issues.some(issue => issue.Severity === 'error')) {
        return { Files: [], Issues: issues };
    }
    files.sort((a, b) => (a.Path < b.Path ? -1 : a.Path > b.Path ? 1 : 0));
    return { Files: files, Issues: issues };
}

function failTar(
    issues: HarborValidationIssue[],
    code: string,
    message: string,
    entryPath?: string,
): TarDecodeResult {
    issues.push({ Severity: 'error', Code: code, Message: message, ...(entryPath ? { Path: entryPath } : {}) });
    return { Files: [], Issues: issues };
}

function handleExtendedMetadataHeader(
    tarBytes: Uint8Array,
    dataOffset: number,
    typeFlag: number,
    rawSize: number,
    limits: HarborSecurityLimits,
    pending: PendingTarOverrides,
): { Handled: boolean; NextOffset: number; Issue?: HarborValidationIssue } {
    const ch = String.fromCharCode(typeFlag);
    if (ch !== 'x' && ch !== 'g' && ch !== 'L') {
        return { Handled: false, NextOffset: dataOffset };
    }
    pending.ConsecutiveMetaHeaders += 1;
    if (pending.ConsecutiveMetaHeaders > MAX_CONSECUTIVE_METADATA_HEADERS) {
        return {
            Handled: true,
            NextOffset: dataOffset,
            Issue: {
                Severity: 'error',
                Code: 'ARCHIVE_INVALID_METADATA',
                Message: `Too many consecutive tar metadata headers (>${MAX_CONSECUTIVE_METADATA_HEADERS}).`,
            },
        };
    }
    const maxMetaBytes = ch === 'L' ? limits.MaxPathLength + 1 : limits.MaxManifestBytes;
    if (rawSize > maxMetaBytes) {
        return {
            Handled: true,
            NextOffset: dataOffset,
            Issue: {
                Severity: 'error',
                Code: 'ARCHIVE_INVALID_METADATA',
                Message: `Extended tar metadata header (${rawSize} bytes) exceeds limit of ${maxMetaBytes} bytes.`,
            },
        };
    }
    const padded = alignedBlockSize(rawSize);
    if (padded === null || padded > tarBytes.byteLength - dataOffset) {
        return {
            Handled: true,
            NextOffset: dataOffset,
            Issue: {
                Severity: 'error',
                Code: 'ARCHIVE_TRUNCATED',
                Message: 'Extended tar metadata header extends past end of archive.',
            },
        };
    }
    const payload = tarBytes.subarray(dataOffset, dataOffset + rawSize);
    const metaErr = applyExtendedMetadata(ch, payload, limits, pending);
    if (metaErr) {
        return { Handled: true, NextOffset: dataOffset, Issue: metaErr };
    }
    return { Handled: true, NextOffset: dataOffset + padded };
}

function applyExtendedMetadata(
    kind: string,
    payload: Uint8Array,
    limits: HarborSecurityLimits,
    pending: PendingTarOverrides,
): HarborValidationIssue | null {
    if (kind === 'L') {
        const longName = readNullTerminatedAscii(payload, 0, payload.byteLength);
        if (longName.length > limits.MaxPathLength) {
            return {
                Severity: 'error',
                Code: 'PATH_TOO_LONG',
                Message: `GNU long filename exceeds maximum length of ${limits.MaxPathLength}.`,
            };
        }
        pending.Path = longName;
        return null;
    }
    const parsed = parsePaxRecords(payload, limits);
    if (!parsed.Ok) {
        return {
            Severity: 'error',
            Code: parsed.Code ?? 'ARCHIVE_INVALID_METADATA',
            Message: parsed.Error ?? 'Malformed PAX extended header.',
        };
    }
    if (kind === 'x') {
        if (parsed.Path !== undefined) {
            pending.Path = parsed.Path;
        }
        if (parsed.Size !== undefined) {
            pending.Size = parsed.Size;
        }
    }
    return null;
}

function parsePaxRecords(
    payload: Uint8Array,
    limits: HarborSecurityLimits,
): { Ok: boolean; Path?: string; Size?: number; Code?: string; Error?: string } {
    const buf = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
    let cursor = 0;
    let foundPath: string | undefined;
    let foundSize: number | undefined;

    while (cursor < buf.byteLength) {
        const spaceIdx = buf.indexOf(0x20, cursor);
        if (spaceIdx <= cursor) {
            return { Ok: false, Error: 'Malformed PAX record length delimiter.' };
        }
        const lenStr = buf.subarray(cursor, spaceIdx).toString('ascii');
        if (!/^[0-9]+$/.test(lenStr)) {
            return { Ok: false, Error: 'Non-numeric PAX record length.' };
        }
        const recordLen = Number(lenStr);
        if (!Number.isSafeInteger(recordLen) || recordLen <= spaceIdx - cursor + 1 || cursor + recordLen > buf.byteLength) {
            return { Ok: false, Error: 'Out-of-bounds PAX record length.' };
        }
        const recordEnd = cursor + recordLen;
        if (buf[recordEnd - 1] !== 0x0a) {
            return { Ok: false, Error: 'PAX record missing trailing newline.' };
        }
        const kvBuf = buf.subarray(spaceIdx + 1, recordEnd - 1);
        cursor = recordEnd;
        const eqIdx = kvBuf.indexOf(0x3d);
        if (eqIdx <= 0) {
            return { Ok: false, Error: 'PAX record missing key=value separator.' };
        }
        const key = kvBuf.subarray(0, eqIdx).toString('utf8');
        const value = kvBuf.subarray(eqIdx + 1).toString('utf8');
        if (key === 'path') {
            if (value.length > limits.MaxPathLength) {
                return { Ok: false, Code: 'PATH_TOO_LONG', Error: `PAX path exceeds maximum length of ${limits.MaxPathLength}.` };
            }
            foundPath = value;
        } else if (key === 'size') {
            if (!/^[0-9]+$/.test(value)) {
                return { Ok: false, Code: 'ARCHIVE_INVALID_SIZE', Error: 'Invalid non-negative integer in PAX size header.' };
            }
            const parsedSize = Number(value);
            if (!Number.isSafeInteger(parsedSize) || parsedSize < 0) {
                return { Ok: false, Code: 'ARCHIVE_INVALID_SIZE', Error: 'Out-of-range PAX size header.' };
            }
            foundSize = parsedSize;
        }
    }
    return { Ok: true, Path: foundPath, Size: foundSize };
}

function consumeTarEntry(
    tarBytes: Uint8Array,
    dataOffset: number,
    baseEntry: HarborArchiveEntryMetadata,
    rawSize: number,
    limits: HarborSecurityLimits,
    pending: PendingTarOverrides,
    files: HarborBundleFile[],
    entries: HarborArchiveEntryMetadata[],
    currentTotalBytes: number,
): { NextOffset: number; TotalBytes: number; Issue?: HarborValidationIssue } {
    pending.ConsecutiveMetaHeaders = 0;
    const rawPath = pending.Path ?? baseEntry.Path;
    const entrySize = pending.Size ?? rawSize;
    pending.Path = null;
    pending.Size = null;

    if (!Number.isSafeInteger(entrySize) || entrySize < 0) {
        return {
            NextOffset: dataOffset,
            TotalBytes: currentTotalBytes,
            Issue: { Severity: 'error', Code: 'ARCHIVE_INVALID_SIZE', Message: 'Archive entry size must be a non-negative integer.', Path: rawPath },
        };
    }

    const padded = alignedBlockSize(entrySize);
    if (padded === null || entrySize > tarBytes.byteLength - dataOffset || padded > tarBytes.byteLength - dataOffset) {
        return {
            NextOffset: dataOffset,
            TotalBytes: currentTotalBytes,
            Issue: { Severity: 'error', Code: 'ARCHIVE_TRUNCATED', Message: `Archive entry "${rawPath}" extends past end of archive.`, Path: rawPath },
        };
    }

    const entryType: HarborArchiveEntryType = baseEntry.EntryType === 'file' && rawPath.endsWith('/')
        ? 'directory'
        : baseEntry.EntryType;
    const cleanedPath = stripSafeLeadingDotSlash(rawPath, entryType);
    const isIgnorableHostArtifact = (entryType === 'file' || entryType === 'directory')
        && IsHarborHostArtifactPath(cleanedPath);
    if (isIgnorableHostArtifact) {
        return { NextOffset: dataOffset + padded, TotalBytes: currentTotalBytes };
    }
    const entryInfo: HarborArchiveEntryMetadata = { Path: cleanedPath, EntryType: entryType, UncompressedBytes: entrySize };
    let nextTotalBytes = currentTotalBytes;

    if (entryType === 'file') {
        const limitIssue = checkEarlyFileLimits(cleanedPath, entrySize, files.length, currentTotalBytes, limits);
        if (limitIssue) {
            return { NextOffset: dataOffset, TotalBytes: currentTotalBytes, Issue: limitIssue };
        }
        const payload = tarBytes.slice(dataOffset, dataOffset + entrySize);
        files.push({ Path: cleanedPath, Content: payload });
        nextTotalBytes += entrySize;
    }

    entries.push(entryInfo);
    return { NextOffset: dataOffset + padded, TotalBytes: nextTotalBytes };
}

function checkEarlyFileLimits(
    entryPath: string,
    entrySize: number,
    currentFileCount: number,
    currentTotalBytes: number,
    limits: HarborSecurityLimits,
): HarborValidationIssue | null {
    if (currentFileCount + 1 > limits.MaxFiles) {
        return { Severity: 'error', Code: 'LIMIT_MAX_FILES', Message: `Archive exceeds limit of ${limits.MaxFiles} files.`, Path: entryPath };
    }
    if (entrySize > limits.MaxFileBytes) {
        return { Severity: 'error', Code: 'LIMIT_MAX_FILE_BYTES', Message: `File "${entryPath}" (${entrySize} bytes) exceeds limit of ${limits.MaxFileBytes} bytes.`, Path: entryPath };
    }
    if (currentTotalBytes + entrySize > limits.MaxTotalBytes) {
        return { Severity: 'error', Code: 'LIMIT_MAX_TOTAL_BYTES', Message: `Archive total size exceeds limit of ${limits.MaxTotalBytes} bytes.`, Path: entryPath };
    }
    return null;
}

function stripSafeLeadingDotSlash(rawPath: string, entryType: HarborArchiveEntryType): string {
    if (entryType === 'directory' && (rawPath === '.' || rawPath === './')) {
        return '.';
    }
    let candidate = rawPath;
    while (candidate.startsWith('./')) {
        candidate = candidate.slice(2);
    }
    if (entryType === 'directory' && candidate === '') {
        return '.';
    }
    return candidate.length > 0 ? candidate : rawPath;
}

function alignedBlockSize(size: number): number | null {
    if (!Number.isSafeInteger(size) || size < 0) {
        return null;
    }
    const remainder = size % TAR_BLOCK_SIZE;
    const padded = remainder === 0 ? size : size + (TAR_BLOCK_SIZE - remainder);
    return Number.isSafeInteger(padded) ? padded : null;
}

function parseTarHeader(header: Uint8Array): TarHeaderParseResult {
    const name = readNullTerminatedAscii(header, 0, 100);
    const isPosixUstar = header[257] === 0x75 && header[258] === 0x73 && header[259] === 0x74
        && header[260] === 0x61 && header[261] === 0x72 && header[262] === 0x00;
    const prefix = isPosixUstar ? readNullTerminatedAscii(header, 345, 155) : '';
    const fullPath = prefix ? `${prefix}/${name}` : name;
    const sizeResult = parseTarSizeField(header);
    if (!sizeResult.Ok) {
        return {
            Ok: false,
            ErrorCode: 'ARCHIVE_INVALID_SIZE',
            ErrorMessage: `Invalid tar entry size for "${fullPath}".`,
        };
    }
    const typeFlag = header[156];
    return {
        Ok: true,
        TypeFlag: typeFlag,
        RawSize: sizeResult.Size,
        Entry: {
            Path: fullPath,
            EntryType: mapTarTypeFlag(typeFlag),
            UncompressedBytes: sizeResult.Size,
        },
    };
}

function parseTarSizeField(header: Uint8Array): { Ok: boolean; Size: number } {
    if ((header[124] & BASE256_FLAG) !== 0) {
        if ((header[124] & BASE256_SIGN_BIT) !== 0) {
            return { Ok: false, Size: -1 };
        }
        let value = header[124] & 0x3f;
        for (let i = 125; i < 136; i++) {
            if (value > Math.floor((Number.MAX_SAFE_INTEGER - header[i]) / 256)) {
                return { Ok: false, Size: -1 };
            }
            value = value * 256 + header[i];
        }
        return { Ok: true, Size: value };
    }
    const sizeOctal = readNullTerminatedAscii(header, 124, 12).trim();
    if (sizeOctal.length === 0) {
        return { Ok: true, Size: 0 };
    }
    if (!/^[0-7]+$/.test(sizeOctal)) {
        return { Ok: false, Size: -1 };
    }
    const size = parseInt(sizeOctal, 8);
    if (!Number.isSafeInteger(size) || size < 0) {
        return { Ok: false, Size: -1 };
    }
    return { Ok: true, Size: size };
}

function mapTarTypeFlag(flag: number): HarborArchiveEntryType {
    const ch = String.fromCharCode(flag);
    if (flag === 0 || ch === '0') return 'file';
    if (ch === '5') return 'directory';
    if (ch === '2') return 'symlink';
    if (ch === '1') return 'hardlink';
    if (ch === '3') return 'char_device';
    if (ch === '4') return 'block_device';
    if (ch === '6') return 'fifo';
    return 'other';
}

function verifyTarChecksum(header: Uint8Array): boolean {
    const storedRaw = readNullTerminatedAscii(header, TAR_CHECKSUM_OFFSET, TAR_CHECKSUM_LENGTH).trim();
    if (!/^[0-7]+$/.test(storedRaw)) {
        return false;
    }
    const stored = parseInt(storedRaw, 8);
    let sum = 0;
    for (let i = 0; i < TAR_BLOCK_SIZE; i++) {
        const isChecksumField = i >= TAR_CHECKSUM_OFFSET && i < TAR_CHECKSUM_OFFSET + TAR_CHECKSUM_LENGTH;
        sum += isChecksumField ? 32 : header[i];
    }
    return sum === stored;
}

function readNullTerminatedAscii(bytes: Uint8Array, start: number, length: number): string {
    let end = start;
    const limit = Math.min(start + length, bytes.byteLength);
    while (end < limit && bytes[end] !== 0) {
        end++;
    }
    return Buffer.from(bytes.subarray(start, end)).toString('utf8');
}

function isZeroBlock(block: Uint8Array): boolean {
    for (let i = 0; i < block.byteLength; i++) {
        if (block[i] !== 0) {
            return false;
        }
    }
    return true;
}
