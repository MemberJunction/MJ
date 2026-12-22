import { gunzipSync } from 'node:zlib';
import type { HarborSecurityLimits } from './limits.js';
import { ValidateArchiveEntries } from './path-safety.js';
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
    let offset = 0;

    while (offset + TAR_BLOCK_SIZE <= tarBytes.byteLength) {
        const header = tarBytes.subarray(offset, offset + TAR_BLOCK_SIZE);
        if (isZeroBlock(header)) {
            break;
        }
        if (!verifyTarChecksum(header)) {
            issues.push({
                Severity: 'error',
                Code: 'ARCHIVE_INVALID_CHECKSUM',
                Message: `Invalid POSIX tar header checksum at offset ${offset}.`,
            });
            return { Files: [], Issues: issues };
        }
        const entryInfo = parseTarHeader(header);
        offset += TAR_BLOCK_SIZE;

        if (entryInfo.EntryType === 'file') {
            if (offset + entryInfo.UncompressedBytes > tarBytes.byteLength) {
                issues.push({
                    Severity: 'error',
                    Code: 'ARCHIVE_TRUNCATED',
                    Message: `Archive entry "${entryInfo.Path}" extends past end of archive.`,
                    Path: entryInfo.Path,
                });
                return { Files: [], Issues: issues };
            }
            const payload = tarBytes.slice(offset, offset + entryInfo.UncompressedBytes);
            files.push({ Path: entryInfo.Path, Content: payload });
            const padded = Math.ceil(entryInfo.UncompressedBytes / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
            offset += padded;
        } else if (entryInfo.UncompressedBytes > 0) {
            const padded = Math.ceil(entryInfo.UncompressedBytes / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
            offset += padded;
        }
        entries.push(entryInfo);
    }

    const entryIssues = ValidateArchiveEntries(entries, limits);
    issues.push(...entryIssues);
    if (issues.some(issue => issue.Severity === 'error')) {
        return { Files: [], Issues: issues };
    }
    files.sort((a, b) => (a.Path < b.Path ? -1 : a.Path > b.Path ? 1 : 0));
    return { Files: files, Issues: issues };
}

function parseTarHeader(header: Uint8Array): HarborArchiveEntryMetadata {
    const name = readNullTerminatedAscii(header, 0, 100);
    const prefix = readNullTerminatedAscii(header, 345, 155);
    const fullPath = prefix ? `${prefix}/${name}` : name;
    const sizeOctal = readNullTerminatedAscii(header, 124, 12).trim();
    const size = sizeOctal.length > 0 ? parseInt(sizeOctal, 8) : 0;
    const typeFlag = header[156];

    return {
        Path: fullPath,
        EntryType: mapTarTypeFlag(typeFlag),
        UncompressedBytes: Number.isFinite(size) ? size : -1,
    };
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
