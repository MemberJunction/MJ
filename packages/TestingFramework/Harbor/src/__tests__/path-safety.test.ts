import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_HARBOR_SECURITY_LIMITS, ResolveHarborSecurityLimits } from '../limits.js';
import {
    IsPathContained,
    NormalizeBundlePath,
    ReadDirectorySafely,
    SanitizeBundleFiles,
    ValidateArchiveEntries,
} from '../path-safety.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
});

describe('path-safety', () => {
    const limits = DEFAULT_HARBOR_SECURITY_LIMITS;

    it('accepts clean relative POSIX paths', () => {
        expect(NormalizeBundlePath('task.toml', limits)).toEqual({
            Ok: true,
            NormalizedPath: 'task.toml',
        });
        expect(NormalizeBundlePath('tests/sub/check.sh', limits)).toEqual({
            Ok: true,
            NormalizedPath: 'tests/sub/check.sh',
        });
    });

    it.each([
        ['', 'PATH_EMPTY'],
        ['../escape.txt', 'PATH_TRAVERSAL'],
        ['tests/../../etc/passwd', 'PATH_TRAVERSAL'],
        ['..\\windows\\system32', 'PATH_TRAVERSAL'],
        ['./task.toml', 'PATH_TRAVERSAL'],
        ['/etc/passwd', 'PATH_ABSOLUTE'],
        ['\\server\\share\\file', 'PATH_ABSOLUTE'],
        ['C:\\Windows\\win.ini', 'PATH_ABSOLUTE'],
        ['task.toml\0.png', 'PATH_CONTROL_CHAR'],
        ['dir/file\nname.txt', 'PATH_CONTROL_CHAR'],
        ['dir//double.txt', 'PATH_EMPTY_SEGMENT'],
        ['dir/', 'PATH_EMPTY_SEGMENT'],
        ['CON.txt', 'PATH_RESERVED_NAME'],
        ['tests/nul', 'PATH_RESERVED_NAME'],
    ])('rejects unsafe path %j with code %s', (badPath, expectedCode) => {
        const res = NormalizeBundlePath(badPath, limits);
        expect(res.Ok).toBe(false);
        expect(res.Issue?.Code).toBe(expectedCode);
    });

    it('rejects paths exceeding depth and length limits', () => {
        const tight = ResolveHarborSecurityLimits({ MaxPathDepth: 2, MaxPathLength: 20 });
        expect(NormalizeBundlePath('a/b/c.txt', tight).Issue?.Code).toBe('PATH_TOO_DEEP');
        expect(NormalizeBundlePath('very-long-filename-exceeding-limit.txt', tight).Issue?.Code).toBe('PATH_TOO_LONG');
    });

    it('blocks duplicate and case-colliding bundle paths', () => {
        const enc = new TextEncoder();
        const res = SanitizeBundleFiles(
            [
                { Path: 'Task.toml', Content: enc.encode('a') },
                { Path: 'task.toml', Content: enc.encode('b') },
            ],
            limits,
        );
        expect(res.Issues.some(i => i.Code === 'PATH_DUPLICATE')).toBe(true);
    });

    it('blocks archive symlinks, hardlinks, special files, and compression bombs', () => {
        const tight = ResolveHarborSecurityLimits({
            MaxCompressionRatio: 10,
            MaxFiles: 2,
            MaxFileBytes: 1000,
            MaxTotalBytes: 1500,
        });
        const issues = ValidateArchiveEntries(
            [
                { Path: 'link', EntryType: 'symlink', UncompressedBytes: 0 },
                { Path: 'hlink', EntryType: 'hardlink', UncompressedBytes: 0 },
                { Path: 'pipe', EntryType: 'fifo', UncompressedBytes: 0 },
                { Path: 'bomb.txt', EntryType: 'file', UncompressedBytes: 500, CompressedBytes: 10 },
                { Path: 'mismatch.txt', EntryType: 'file', UncompressedBytes: 200, DeclaredBytes: 100 },
                { Path: 'too-big.txt', EntryType: 'file', UncompressedBytes: 1200 },
            ],
            tight,
        );
        const codes = issues.map(i => i.Code);
        expect(codes).toContain('ARCHIVE_SYMLINK_FORBIDDEN');
        expect(codes).toContain('ARCHIVE_HARDLINK_FORBIDDEN');
        expect(codes).toContain('ARCHIVE_SPECIAL_FILE_FORBIDDEN');
        expect(codes).toContain('ARCHIVE_BOMB_RATIO');
        expect(codes).toContain('ARCHIVE_SIZE_MISMATCH');
        expect(codes).toContain('LIMIT_MAX_FILE_BYTES');
        expect(codes).toContain('LIMIT_MAX_FILES');
        expect(codes).toContain('LIMIT_MAX_TOTAL_BYTES');
    });

    it('rejects symlink files and symlink root directories on disk', () => {
        const root = makeTempDir('harbor-safe-');
        const outside = makeTempDir('harbor-outside-');
        const secretPath = path.join(outside, 'secret.txt');
        fs.writeFileSync(secretPath, 'secret');
        fs.writeFileSync(path.join(root, 'task.toml'), '[task]\nid = "ok"\n');
        fs.symlinkSync(secretPath, path.join(root, 'evil-link'));

        const fileRes = ReadDirectorySafely(root, limits);
        expect(fileRes.Issues.some(i => i.Code === 'FS_SYMLINK_FORBIDDEN')).toBe(true);

        const symRoot = path.join(outside, 'sym-root');
        fs.symlinkSync(root, symRoot);
        const rootRes = ReadDirectorySafely(symRoot, limits);
        expect(rootRes.Issues.some(i => i.Code === 'FS_SYMLINK_FORBIDDEN')).toBe(true);
    });

    it('rejects hard-linked files on disk', () => {
        const root = makeTempDir('harbor-hardlink-');
        const fileA = path.join(root, 'a.txt');
        const fileB = path.join(root, 'b.txt');
        fs.writeFileSync(fileA, 'data');
        fs.linkSync(fileA, fileB);

        const res = ReadDirectorySafely(root, limits);
        expect(res.Issues.some(i => i.Code === 'FS_HARDLINK_FORBIDDEN')).toBe(true);
    });

    it('checks path containment accurately', () => {
        expect(IsPathContained('/tmp/bundle', '/tmp/bundle/tests/test.sh')).toBe(true);
        expect(IsPathContained('/tmp/bundle', '/tmp/bundle')).toBe(false);
        expect(IsPathContained('/tmp/bundle', '/tmp/bundle-other/file')).toBe(false);
        expect(IsPathContained('/tmp/bundle', '/tmp/other/file')).toBe(false);
    });

    it('handles directory entries with many slashes in linear time without backtracking', () => {
        const start = performance.now();
        const issues = ValidateArchiveEntries(
            [
                { Path: 'tests///', EntryType: 'directory', UncompressedBytes: 0 },
                { Path: '///', EntryType: 'directory', UncompressedBytes: 0 },
                { Path: `${'/'.repeat(50_000)}x`, EntryType: 'directory', UncompressedBytes: 0 },
            ],
            limits,
        );
        const elapsedMs = performance.now() - start;
        expect(elapsedMs).toBeLessThan(1000);
        expect(issues).toHaveLength(1);
        expect(issues[0].Code).toBe('PATH_TOO_LONG');
    });
});
