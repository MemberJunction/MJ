import * as fs from 'node:fs';
import * as path from 'node:path';
import type { HarborSecurityLimits } from './limits.js';
import type {
    HarborArchiveEntryMetadata,
    HarborBundleFile,
    HarborValidationIssue,
} from './types.js';

const RESERVED_WINDOWS_NAMES = new Set<string>([
    'con',
    'prn',
    'aux',
    'nul',
    'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
    'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

const HOST_ARTIFACT_BASENAMES = new Set<string>([
    '.ds_store',
    'thumbs.db',
    'desktop.ini',
]);

const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_REGEX = /^[A-Za-z]:/;

/**
 * Returns true when a relative POSIX path represents an OS/host metadata artifact
 * (`.DS_Store`, `Thumbs.db`, `desktop.ini`, `__MACOSX/...`, or macOS AppleDouble `._*`)
 * that should be excluded from bundle files and `taskDigestSha256`.
 */
export function IsHarborHostArtifactPath(relativePath: string): boolean {
    const normalized = relativePath.replace(/\\/g, '/');
    const segments = normalized.split('/').filter(s => s.length > 0);
    if (segments.length === 0) {
        return false;
    }
    if (segments.some(segment => segment.toLowerCase() === '__macosx')) {
        return true;
    }
    const baseName = segments[segments.length - 1];
    const lowerBase = baseName.toLowerCase();
    return HOST_ARTIFACT_BASENAMES.has(lowerBase) || baseName.startsWith('._');
}

/** Result of validating and normalizing a single bundle-relative path. */
export interface NormalizedPathResult {
    Ok: boolean;
    NormalizedPath?: string;
    Issue?: HarborValidationIssue;
}

/**
 * Validates and normalizes a single Harbor bundle relative path using strict POSIX rules.
 * Rejects empty paths, null bytes, control chars, absolute paths, UNC/drive prefixes,
 * `.` / `..` segments, Windows reserved device names, excessive length, and excessive depth.
 */
export function NormalizeBundlePath(
    rawPath: string,
    limits: HarborSecurityLimits,
): NormalizedPathResult {
    if (typeof rawPath !== 'string' || rawPath.length === 0) {
        return pathError('PATH_EMPTY', 'Bundle file path must be a non-empty string.', rawPath);
    }
    if (rawPath.includes('\0') || CONTROL_CHAR_REGEX.test(rawPath)) {
        return pathError('PATH_CONTROL_CHAR', 'Bundle file path contains null or control characters.', rawPath);
    }
    if (rawPath.length > limits.MaxPathLength) {
        return pathError(
            'PATH_TOO_LONG',
            `Bundle file path exceeds maximum length of ${limits.MaxPathLength} characters.`,
            rawPath,
        );
    }
    if (rawPath.startsWith('/') || rawPath.startsWith('\\') || WINDOWS_DRIVE_REGEX.test(rawPath)) {
        return pathError('PATH_ABSOLUTE', 'Bundle file path must be relative, not absolute or drive-qualified.', rawPath);
    }

    const slashNormalized = rawPath.replace(/\\/g, '/');
    const rawSegments = slashNormalized.split('/');
    const cleaned = validateAndCleanSegments(rawSegments, rawPath, limits);
    if (!cleaned.Ok || !cleaned.NormalizedPath) {
        return cleaned;
    }
    return cleaned;
}

function validateAndCleanSegments(
    rawSegments: string[],
    rawPath: string,
    limits: HarborSecurityLimits,
): NormalizedPathResult {
    const segments: string[] = [];
    for (const segment of rawSegments) {
        if (segment.length === 0) {
            return pathError('PATH_EMPTY_SEGMENT', 'Bundle file path contains empty or trailing slashes.', rawPath);
        }
        if (segment === '.' || segment === '..') {
            return pathError('PATH_TRAVERSAL', 'Bundle file path traversal segment ("." or "..") is forbidden.', rawPath);
        }
        const baseName = segment.split('.')[0]?.toLowerCase() ?? '';
        if (RESERVED_WINDOWS_NAMES.has(baseName)) {
            return pathError('PATH_RESERVED_NAME', `Bundle file path uses reserved device name "${segment}".`, rawPath);
        }
        segments.push(segment);
    }
    if (segments.length > limits.MaxPathDepth) {
        return pathError(
            'PATH_TOO_DEEP',
            `Bundle file path exceeds maximum nesting depth of ${limits.MaxPathDepth}.`,
            rawPath,
        );
    }
    return { Ok: true, NormalizedPath: segments.join('/') };
}

function pathError(code: string, message: string, rawPath: string): NormalizedPathResult {
    return {
        Ok: false,
        Issue: {
            Severity: 'error',
            Code: code,
            Message: message,
            Path: rawPath,
        },
    };
}

/**
 * Validates archive entry metadata before decompression or extraction.
 * Blocks symlinks, hardlinks, device nodes, FIFOs, path traversal, duplicate paths
 * (including case-insensitive collisions), count/size caps, and compression-ratio bombs.
 */
export function ValidateArchiveEntries(
    entries: HarborArchiveEntryMetadata[],
    limits: HarborSecurityLimits,
): HarborValidationIssue[] {
    const issues: HarborValidationIssue[] = [];
    const seenPaths = new Set<string>();
    let fileCount = 0;
    let totalBytes = 0;

    for (const entry of entries) {
        const entryIssue = validateSingleArchiveEntryType(entry);
        if (entryIssue) {
            issues.push(entryIssue);
            continue;
        }
        const norm = normalizeArchiveEntryPath(entry, limits);
        if (!norm.Ok || !norm.NormalizedPath) {
            if (norm.Issue) issues.push(norm.Issue);
            continue;
        }
        if (entry.EntryType === 'directory') {
            continue;
        }
        const lowerKey = norm.NormalizedPath.toLowerCase();
        if (seenPaths.has(lowerKey)) {
            issues.push({
                Severity: 'error',
                Code: 'PATH_DUPLICATE',
                Message: `Duplicate or case-colliding bundle path "${norm.NormalizedPath}".`,
                Path: norm.NormalizedPath,
            });
            continue;
        }
        seenPaths.add(lowerKey);
        fileCount += 1;
        totalBytes += entry.UncompressedBytes;
        issues.push(...validateArchiveEntrySizes(entry, norm.NormalizedPath, limits));
    }

    if (fileCount > limits.MaxFiles) {
        issues.push({
            Severity: 'error',
            Code: 'LIMIT_MAX_FILES',
            Message: `Bundle contains ${fileCount} files, exceeding limit of ${limits.MaxFiles}.`,
        });
    }
    if (totalBytes > limits.MaxTotalBytes) {
        issues.push({
            Severity: 'error',
            Code: 'LIMIT_MAX_TOTAL_BYTES',
            Message: `Bundle total size (${totalBytes} bytes) exceeds limit of ${limits.MaxTotalBytes} bytes.`,
        });
    }
    return issues;
}

function validateSingleArchiveEntryType(entry: HarborArchiveEntryMetadata): HarborValidationIssue | null {
    if (entry.EntryType === 'file' || entry.EntryType === 'directory') {
        return null;
    }
    const code = entry.EntryType === 'symlink'
        ? 'ARCHIVE_SYMLINK_FORBIDDEN'
        : entry.EntryType === 'hardlink'
            ? 'ARCHIVE_HARDLINK_FORBIDDEN'
            : 'ARCHIVE_SPECIAL_FILE_FORBIDDEN';
    return {
        Severity: 'error',
        Code: code,
        Message: `Archive entry type "${entry.EntryType}" is forbidden for safety.`,
        Path: entry.Path,
    };
}

function stripTrailingSlashes(value: string): string {
    let end = value.length;
    while (end > 0 && value[end - 1] === '/') {
        end -= 1;
    }
    return end === value.length ? value : value.slice(0, end);
}

function normalizeArchiveEntryPath(
    entry: HarborArchiveEntryMetadata,
    limits: HarborSecurityLimits,
): NormalizedPathResult {
    const candidate = entry.EntryType === 'directory'
        ? stripTrailingSlashes(entry.Path)
        : entry.Path;
    if (entry.EntryType === 'directory' && (candidate === '' || candidate === '.')) {
        return { Ok: true, NormalizedPath: '.' };
    }
    return NormalizeBundlePath(candidate, limits);
}

function validateArchiveEntrySizes(
    entry: HarborArchiveEntryMetadata,
    normalizedPath: string,
    limits: HarborSecurityLimits,
): HarborValidationIssue[] {
    const issues: HarborValidationIssue[] = [];
    if (!Number.isFinite(entry.UncompressedBytes) || entry.UncompressedBytes < 0) {
        issues.push({
            Severity: 'error',
            Code: 'ARCHIVE_INVALID_SIZE',
            Message: 'Archive entry uncompressed byte size must be a non-negative finite number.',
            Path: normalizedPath,
        });
        return issues;
    }
    if (entry.UncompressedBytes > limits.MaxFileBytes) {
        issues.push({
            Severity: 'error',
            Code: 'LIMIT_MAX_FILE_BYTES',
            Message: `File "${normalizedPath}" (${entry.UncompressedBytes} bytes) exceeds limit of ${limits.MaxFileBytes} bytes.`,
            Path: normalizedPath,
        });
    }
    if (entry.DeclaredBytes !== undefined && entry.DeclaredBytes !== entry.UncompressedBytes) {
        issues.push({
            Severity: 'error',
            Code: 'ARCHIVE_SIZE_MISMATCH',
            Message: `Declared size (${entry.DeclaredBytes}) does not match actual size (${entry.UncompressedBytes}).`,
            Path: normalizedPath,
        });
    }
    if (entry.CompressedBytes !== undefined && entry.UncompressedBytes > 0) {
        const effectiveCompressed = Math.max(entry.CompressedBytes, 1);
        const ratio = entry.UncompressedBytes / effectiveCompressed;
        if (ratio > limits.MaxCompressionRatio) {
            issues.push({
                Severity: 'error',
                Code: 'ARCHIVE_BOMB_RATIO',
                Message: `Entry compression ratio (${ratio.toFixed(1)}:1) exceeds limit of ${limits.MaxCompressionRatio}:1.`,
                Path: normalizedPath,
            });
        }
    }
    return issues;
}

/**
 * Validates and canonically sorts an in-memory array of {@link HarborBundleFile} entries.
 * Returns normalized files alongside any validation errors discovered.
 */
export function SanitizeBundleFiles(
    files: HarborBundleFile[],
    limits: HarborSecurityLimits,
): { Files: HarborBundleFile[]; Issues: HarborValidationIssue[]; TotalBytes: number } {
    const issues: HarborValidationIssue[] = [];
    const accepted: HarborBundleFile[] = [];
    const seen = new Set<string>();
    let totalBytes = 0;

    if (files.length > limits.MaxFiles) {
        issues.push({
            Severity: 'error',
            Code: 'LIMIT_MAX_FILES',
            Message: `Bundle contains ${files.length} files, exceeding limit of ${limits.MaxFiles}.`,
        });
    }

    for (const file of files) {
        const norm = NormalizeBundlePath(file.Path, limits);
        if (!norm.Ok || !norm.NormalizedPath) {
            if (norm.Issue) issues.push(norm.Issue);
            continue;
        }
        if (IsHarborHostArtifactPath(norm.NormalizedPath)) {
            continue;
        }
        const key = norm.NormalizedPath.toLowerCase();
        if (seen.has(key)) {
            issues.push({
                Severity: 'error',
                Code: 'PATH_DUPLICATE',
                Message: `Duplicate or case-colliding bundle path "${norm.NormalizedPath}".`,
                Path: norm.NormalizedPath,
            });
            continue;
        }
        seen.add(key);

        if (file.Content.byteLength > limits.MaxFileBytes) {
            issues.push({
                Severity: 'error',
                Code: 'LIMIT_MAX_FILE_BYTES',
                Message: `File "${norm.NormalizedPath}" (${file.Content.byteLength} bytes) exceeds limit of ${limits.MaxFileBytes} bytes.`,
                Path: norm.NormalizedPath,
            });
            continue;
        }
        totalBytes += file.Content.byteLength;
        accepted.push({ Path: norm.NormalizedPath, Content: file.Content });
    }

    if (totalBytes > limits.MaxTotalBytes) {
        issues.push({
            Severity: 'error',
            Code: 'LIMIT_MAX_TOTAL_BYTES',
            Message: `Bundle total size (${totalBytes} bytes) exceeds limit of ${limits.MaxTotalBytes} bytes.`,
        });
    }

    accepted.sort((a, b) => (a.Path < b.Path ? -1 : a.Path > b.Path ? 1 : 0));
    return { Files: accepted, Issues: issues, TotalBytes: totalBytes };
}

/**
 * Safely reads a Harbor task directory from disk without following symlinks,
 * rejecting special files, enforcing path containment, and enforcing all size/count caps.
 */
export function ReadDirectorySafely(
    rootDir: string,
    limits: HarborSecurityLimits,
): { Files: HarborBundleFile[]; Issues: HarborValidationIssue[] } {
    const issues: HarborValidationIssue[] = [];
    const files: HarborBundleFile[] = [];

    let rootStat: fs.Stats;
    try {
        rootStat = fs.lstatSync(rootDir);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
            Files: [],
            Issues: [{ Severity: 'error', Code: 'FS_READ_ERROR', Message: `Cannot access bundle directory: ${message}` }],
        };
    }

    if (rootStat.isSymbolicLink()) {
        return {
            Files: [],
            Issues: [{ Severity: 'error', Code: 'FS_SYMLINK_FORBIDDEN', Message: 'Bundle root directory must not be a symbolic link.' }],
        };
    }
    if (!rootStat.isDirectory()) {
        return {
            Files: [],
            Issues: [{ Severity: 'error', Code: 'FS_NOT_DIRECTORY', Message: 'Bundle path must be a directory.' }],
        };
    }

    const canonicalRoot = fs.realpathSync(rootDir);
    const state = { totalBytes: 0, fileCount: 0 };
    walkDirectory(canonicalRoot, canonicalRoot, '', limits, state, files, issues);
    files.sort((a, b) => (a.Path < b.Path ? -1 : a.Path > b.Path ? 1 : 0));
    return { Files: files, Issues: issues };
}

function walkDirectory(
    canonicalRoot: string,
    currentDir: string,
    relativePrefix: string,
    limits: HarborSecurityLimits,
    state: { totalBytes: number; fileCount: number },
    files: HarborBundleFile[],
    issues: HarborValidationIssue[],
): void {
    const entries = fs.readdirSync(currentDir).sort();
    for (const name of entries) {
        const relPath = relativePrefix ? `${relativePrefix}/${name}` : name;
        const absPath = path.join(currentDir, name);
        const stat = fs.lstatSync(absPath);

        if (stat.isSymbolicLink()) {
            issues.push({
                Severity: 'error',
                Code: 'FS_SYMLINK_FORBIDDEN',
                Message: `Symbolic link "${relPath}" is forbidden inside a Harbor bundle.`,
                Path: relPath,
            });
            continue;
        }
        const norm = NormalizeBundlePath(relPath, limits);
        if (!norm.Ok || !norm.NormalizedPath) {
            if (norm.Issue) issues.push(norm.Issue);
            continue;
        }
        if (IsHarborHostArtifactPath(norm.NormalizedPath)) {
            continue;
        }
        if (stat.isDirectory()) {
            walkDirectory(canonicalRoot, absPath, norm.NormalizedPath, limits, state, files, issues);
            continue;
        }
        if (!stat.isFile()) {
            issues.push({
                Severity: 'error',
                Code: 'FS_SPECIAL_FILE_FORBIDDEN',
                Message: `Non-regular file "${norm.NormalizedPath}" is forbidden inside a Harbor bundle.`,
                Path: norm.NormalizedPath,
            });
            continue;
        }
        readRegularFileEntry(canonicalRoot, absPath, norm.NormalizedPath, stat, limits, state, files, issues);
    }
}

function readRegularFileEntry(
    canonicalRoot: string,
    absPath: string,
    relPath: string,
    stat: fs.Stats,
    limits: HarborSecurityLimits,
    state: { totalBytes: number; fileCount: number },
    files: HarborBundleFile[],
    issues: HarborValidationIssue[],
): void {
    if (stat.nlink > 1) {
        issues.push({
            Severity: 'error',
            Code: 'FS_HARDLINK_FORBIDDEN',
            Message: `Hard-linked file "${relPath}" (nlink=${stat.nlink}) is forbidden inside a Harbor bundle.`,
            Path: relPath,
        });
        return;
    }
    const realFile = fs.realpathSync(absPath);
    if (!IsPathContained(canonicalRoot, realFile)) {
        issues.push({
            Severity: 'error',
            Code: 'PATH_ESCAPE',
            Message: `File "${relPath}" resolves outside the bundle root.`,
            Path: relPath,
        });
        return;
    }
    state.fileCount += 1;
    if (state.fileCount > limits.MaxFiles) {
        issues.push({
            Severity: 'error',
            Code: 'LIMIT_MAX_FILES',
            Message: `Bundle exceeds maximum file count of ${limits.MaxFiles}.`,
            Path: relPath,
        });
        return;
    }
    if (stat.size > limits.MaxFileBytes) {
        issues.push({
            Severity: 'error',
            Code: 'LIMIT_MAX_FILE_BYTES',
            Message: `File "${relPath}" (${stat.size} bytes) exceeds limit of ${limits.MaxFileBytes} bytes.`,
            Path: relPath,
        });
        return;
    }
    if (state.totalBytes + stat.size > limits.MaxTotalBytes) {
        issues.push({
            Severity: 'error',
            Code: 'LIMIT_MAX_TOTAL_BYTES',
            Message: `Bundle exceeds total uncompressed limit of ${limits.MaxTotalBytes} bytes.`,
            Path: relPath,
        });
        return;
    }
    const buffer = fs.readFileSync(absPath);
    state.totalBytes += buffer.byteLength;
    files.push({ Path: relPath, Content: new Uint8Array(buffer) });
}

/**
 * Checks whether `targetPath` is strictly inside `rootDir` after path resolution.
 */
export function IsPathContained(rootDir: string, targetPath: string): boolean {
    const resolvedRoot = path.resolve(rootDir);
    const resolvedTarget = path.resolve(targetPath);
    const relative = path.relative(resolvedRoot, resolvedTarget);
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}
