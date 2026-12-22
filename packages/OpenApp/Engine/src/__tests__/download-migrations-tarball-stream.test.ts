import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createGzip, gzipSync, constants as zlibConstants } from 'node:zlib';

const downloadTarballArchive = vi.hoisted(() => vi.fn());
vi.mock('@octokit/rest', () => ({
    Octokit: class {
        public repos = {
            downloadTarballArchive,
            listTags: vi.fn().mockResolvedValue({ data: [] }),
        };
        public git = { getBlob: vi.fn() };
        public hook = { wrap: () => undefined };
    },
}));

import {
    DownloadMigrations,
    ClearGitHubTagCache,
    ExtractSqlFilesFromTarGz,
    ExtractSqlFilesFromTarGzStreaming,
} from '../github/github-client';

const OPTIONS = {} as Parameters<typeof DownloadMigrations>[4];

function createTarHeader(path: string, size: number, typeFlag = '0'): Buffer {
    const header = Buffer.alloc(512, 0);
    header.write(path.slice(0, 100), 0, 'utf-8');
    if (size <= 0o77777777777) {
        header.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
    } else {
        header[124] = 0x80;
        let remaining = BigInt(size);
        for (let i = 135; i >= 125; i--) {
            header[i] = Number(remaining & 0xffn);
            remaining >>= 8n;
        }
    }
    header[156] = typeFlag.charCodeAt(0);
    return header;
}

function padTarBlock(data: Buffer): Buffer {
    if (data.length === 0) return Buffer.alloc(0);
    const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512, 0);
    data.copy(padded);
    return padded;
}

function createPaxBlocks(records: Record<string, string>): Buffer[] {
    const chunks: Buffer[] = [];
    for (const [key, value] of Object.entries(records)) {
        const lineBody = ` ${key}=${value}\n`;
        const bodyLen = Buffer.byteLength(lineBody, 'utf-8');
        let totalLen = bodyLen + String(bodyLen).length;
        totalLen = bodyLen + String(totalLen).length;
        chunks.push(Buffer.from(`${totalLen}${lineBody}`, 'utf-8'));
    }
    const paxData = Buffer.concat(chunks);
    return [createTarHeader('PaxHeader/entry', paxData.length, 'x'), padTarBlock(paxData)];
}

function createPaxEntryBlocks(fullPath: string): Buffer[] {
    return createPaxBlocks({ path: fullPath });
}

function createGnuLongNameBlocks(fullPath: string): Buffer[] {
    const nameData = Buffer.from(`${fullPath}\0`, 'utf-8');
    return [createTarHeader('././@LongLink', nameData.length, 'L'), padTarBlock(nameData)];
}

function buildFileEntry(path: string, content: string): Buffer {
    const data = Buffer.from(content, 'utf-8');
    return Buffer.concat([createTarHeader(path, data.length), padTarBlock(data)]);
}

/**
 * Builds a `.tar.gz` archive containing a large zero-filled non-matching file whose
 * uncompressed size exceeds Node's 512 MB Buffer cap, followed by matching `.sql` entries.
 */
async function buildOversizedRepoTarGz(fillerMegabytes: number): Promise<Buffer> {
    const gzip = createGzip({ level: 1 });
    const compressedChunks: Buffer[] = [];
    const done = new Promise<Buffer>((resolve, reject) => {
        gzip.on('data', (chunk: Buffer) => compressedChunks.push(chunk));
        gzip.on('end', () => resolve(Buffer.concat(compressedChunks)));
        gzip.on('error', reject);
    });

    const writeChunk = async (buf: Buffer): Promise<void> => {
        if (!gzip.write(buf)) {
            await new Promise<void>(resolve => gzip.once('drain', resolve));
        }
    };

    const oneMbZeros = Buffer.alloc(1024 * 1024, 0);
    const fillerSize = fillerMegabytes * oneMbZeros.length;
    await writeChunk(createTarHeader('o-r-abc1234/other/large-connector.sql', fillerSize));
    for (let i = 0; i < fillerMegabytes; i++) {
        await writeChunk(oneMbZeros);
    }

    const sql1 = Buffer.from('CREATE TABLE T_AFTER_LARGE (ID INT);', 'utf-8');
    await writeChunk(createTarHeader('o-r-abc1234/AMS/NetForum/migrations-pg/V1__after_large.pg.sql', sql1.length));
    await writeChunk(padTarBlock(sql1));

    const paxPath = 'o-r-abc1234/AMS/NetForum/migrations-pg/nested/V2__pax_after_large.pg.sql';
    for (const block of createPaxEntryBlocks(paxPath)) {
        await writeChunk(block);
    }
    const sql2 = Buffer.from('INSERT INTO T_AFTER_LARGE VALUES (1);', 'utf-8');
    await writeChunk(createTarHeader('truncated', sql2.length));
    await writeChunk(padTarBlock(sql2));

    await writeChunk(Buffer.alloc(1024, 0));
    gzip.end();
    return done;
}

/**
 * Builds a `.tar.gz` archive that flushes gzip every `flushEveryBytes` bytes so the
 * gunzip stream emits small chunks that split 512-byte tar headers and file data.
 */
async function gzipWithSmallFlushes(rawTar: Buffer, flushEveryBytes: number): Promise<Buffer> {
    const gzip = createGzip({ level: 1 });
    const compressedChunks: Buffer[] = [];
    const done = new Promise<Buffer>((resolve, reject) => {
        gzip.on('data', (chunk: Buffer) => compressedChunks.push(chunk));
        gzip.on('end', () => resolve(Buffer.concat(compressedChunks)));
        gzip.on('error', reject);
    });

    for (let offset = 0; offset < rawTar.length; offset += flushEveryBytes) {
        gzip.write(rawTar.subarray(offset, Math.min(offset + flushEveryBytes, rawTar.length)));
        await new Promise<void>(resolve => gzip.flush(zlibConstants.Z_SYNC_FLUSH, () => resolve()));
    }
    gzip.end();
    return done;
}

describe('DownloadMigrations streaming tarball extraction (>512 MB uncompressed)', () => {
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'mj-tar-stream-'));
        downloadTarballArchive.mockReset();
        ClearGitHubTagCache();
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    it('extracts migrations from a repository tarball that unpacks past 512 MB', async () => {
        const tarGz = await buildOversizedRepoTarGz(520);
        downloadTarballArchive.mockResolvedValueOnce({ data: tarGz });

        const result = await DownloadMigrations(
            'https://github.com/o/r',
            undefined,
            'migrations-pg',
            dir,
            OPTIONS,
            'AMS/NetForum',
        );

        expect(result.ErrorMessage).toBeUndefined();
        expect(result.Success).toBe(true);
        expect(result.Files?.sort()).toEqual([
            'V1__after_large.pg.sql',
            'nested/V2__pax_after_large.pg.sql',
        ]);
        expect(readFileSync(join(dir, 'V1__after_large.pg.sql'), 'utf-8'))
            .toBe('CREATE TABLE T_AFTER_LARGE (ID INT);');
        expect(readFileSync(join(dir, 'nested', 'V2__pax_after_large.pg.sql'), 'utf-8'))
            .toBe('INSERT INTO T_AFTER_LARGE VALUES (1);');
    }, 30_000);

    it('sets NotFound when no .sql files match and leaves NotFound unset on extraction errors', async () => {
        const emptyTar = gzipSync(Buffer.concat([
            buildFileEntry('o-r-abc1234/migrations/README.md', '# none'),
            Buffer.alloc(1024, 0),
        ]));
        downloadTarballArchive.mockResolvedValueOnce({ data: emptyTar });

        const emptyResult = await DownloadMigrations('https://github.com/o/r', undefined, 'migrations-pg', dir, OPTIONS);
        expect(emptyResult.Success).toBe(false);
        expect(emptyResult.NotFound).toBe(true);

        ClearGitHubTagCache();
        const oversizedSqlTar = gzipSync(Buffer.concat([
            createTarHeader('o-r-abc1234/migrations-pg/V1__huge.sql', 600 * 1024 * 1024),
        ]));
        downloadTarballArchive.mockResolvedValueOnce({ data: oversizedSqlTar });

        const errorResult = await DownloadMigrations('https://github.com/o/r', undefined, 'migrations-pg', dir, OPTIONS);
        expect(errorResult.Success).toBe(false);
        expect(errorResult.NotFound).toBeFalsy();
        expect(errorResult.ErrorMessage).toMatch(/maximum total size/i);
    });
});

describe('ExtractSqlFilesFromTarGzStreaming rollback, limits, and parser edge cases', () => {
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'mj-tar-edge-'));
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    it('cleans up written files and subdirectories when tar data is truncated mid-entry', async () => {
        const rawTar = Buffer.concat([
            buildFileEntry('o-r-abc/migrations/V1__first.sql', 'SELECT 1;'),
            createTarHeader('o-r-abc/migrations/nested/V2__partial.sql', 4096),
            Buffer.alloc(1024, 0x41),
        ]);

        await expect(ExtractSqlFilesFromTarGzStreaming(gzipSync(rawTar), 'migrations', dir))
            .rejects.toThrow(/extends past end of buffer/i);
        expect(readdirSync(dir)).toEqual([]);
    });

    it('cleans up written files and subdirectories when gzip stream is truncated before trailer', async () => {
        const rawTar = Buffer.concat([
            buildFileEntry('o-r-abc/migrations/V1__first.sql', 'SELECT 1;'),
            buildFileEntry('o-r-abc/migrations/nested/V2__second.sql', 'SELECT 2;'),
            Buffer.alloc(1024, 0),
        ]);
        const fullGz = gzipSync(rawTar);
        const truncatedGz = fullGz.subarray(0, fullGz.length - 6);

        await expect(ExtractSqlFilesFromTarGzStreaming(truncatedGz, 'migrations', dir))
            .rejects.toThrow();
        expect(readdirSync(dir)).toEqual([]);
    });

    it('cleans up previously written files when a later entry exceeds the 512 MB SQL limit', async () => {
        const rawTar = Buffer.concat([
            buildFileEntry('o-r-abc/migrations/nested/V1__ok.sql', 'SELECT 1;'),
            createTarHeader('o-r-abc/migrations/V2__too_big.sql', 600 * 1024 * 1024),
        ]);

        await expect(ExtractSqlFilesFromTarGzStreaming(gzipSync(rawTar), 'migrations', dir))
            .rejects.toThrow(/maximum total size/i);
        expect(readdirSync(dir)).toEqual([]);
    });

    it('cleans up partial output in the synchronous ExtractSqlFilesFromTarGz wrapper on failure', () => {
        const rawTar = Buffer.concat([
            buildFileEntry('o-r-abc/migrations/nested/V1__ok.sql', 'SELECT 1;'),
            createTarHeader('o-r-abc/migrations/V2__partial.sql', 4096),
            Buffer.alloc(512, 0x42),
        ]);

        expect(() => ExtractSqlFilesFromTarGz(gzipSync(rawTar), 'migrations', dir))
            .toThrow(/extends past end of buffer/i);
        expect(readdirSync(dir)).toEqual([]);
    });

    it('rejects PAX metadata blocks exceeding 1 MB', async () => {
        const rawTar = createTarHeader('PaxHeader/huge', 2 * 1024 * 1024, 'x');
        await expect(ExtractSqlFilesFromTarGzStreaming(gzipSync(rawTar), 'migrations', dir))
            .rejects.toThrow(/metadata entry exceeds/i);
        expect(readdirSync(dir)).toEqual([]);
    });

    it('rejects archives exceeding the 4 GB uncompressed stream limit', async () => {
        const gzip = createGzip({ level: 1 });
        const compressedChunks: Buffer[] = [];
        const done = new Promise<Buffer>((resolve, reject) => {
            gzip.on('data', (chunk: Buffer) => compressedChunks.push(chunk));
            gzip.on('end', () => resolve(Buffer.concat(compressedChunks)));
            gzip.on('error', reject);
        });
        const writeChunk = async (buf: Buffer): Promise<void> => {
            if (!gzip.write(buf)) {
                await new Promise<void>(resolve => gzip.once('drain', resolve));
            }
        };

        const fillerMegabytes = 4100;
        const oneMbZeros = Buffer.alloc(1024 * 1024, 0);
        await writeChunk(createTarHeader('o-r-abc/other/huge.bin', fillerMegabytes * oneMbZeros.length));
        for (let i = 0; i < fillerMegabytes; i++) {
            await writeChunk(oneMbZeros);
        }
        await writeChunk(Buffer.alloc(1024, 0));
        gzip.end();
        const tarGz = await done;

        await expect(ExtractSqlFilesFromTarGzStreaming(tarGz, 'migrations', dir))
            .rejects.toThrow(/maximum uncompressed size/i);
        expect(readdirSync(dir)).toEqual([]);
    }, 30_000);

    it('enforces the extracted file-count limit and cleans up on breach', async () => {
        const blocks: Buffer[] = [];
        for (let i = 0; i < 10_001; i++) {
            blocks.push(createTarHeader(`o-r-abc/migrations/V${i}.sql`, 0));
        }
        blocks.push(Buffer.alloc(1024, 0));

        await expect(ExtractSqlFilesFromTarGzStreaming(gzipSync(Buffer.concat(blocks)), 'migrations', dir))
            .rejects.toThrow(/maximum file count/i);
        expect(readdirSync(dir)).toEqual([]);
    });

    it('rejects path traversal segments, backslashes, and NUL bytes and cleans up prior files', async () => {
        const traversalUstar = Buffer.concat([
            buildFileEntry('o-r-abc/migrations/V1__ok.sql', 'SELECT 1;'),
            buildFileEntry('o-r-abc/migrations/../evil.sql', 'DROP TABLE X;'),
            Buffer.alloc(1024, 0),
        ]);
        await expect(ExtractSqlFilesFromTarGzStreaming(gzipSync(traversalUstar), 'migrations', dir))
            .rejects.toThrow(/traversal segment/i);
        expect(readdirSync(dir)).toEqual([]);

        const traversalPax = Buffer.concat([
            buildFileEntry('o-r-abc/migrations/V1__ok.sql', 'SELECT 1;'),
            ...createPaxEntryBlocks('o-r-abc/migrations/sub/../../evil.sql'),
            buildFileEntry('truncated', 'DROP TABLE X;'),
            Buffer.alloc(1024, 0),
        ]);
        await expect(ExtractSqlFilesFromTarGzStreaming(gzipSync(traversalPax), 'migrations', dir))
            .rejects.toThrow(/traversal segment/i);
        expect(readdirSync(dir)).toEqual([]);

        const backslashTar = Buffer.concat([
            buildFileEntry('o-r-abc/migrations/V1__ok.sql', 'SELECT 1;'),
            buildFileEntry('o-r-abc/migrations/sub\\evil.sql', 'DROP TABLE X;'),
            Buffer.alloc(1024, 0),
        ]);
        await expect(ExtractSqlFilesFromTarGzStreaming(gzipSync(backslashTar), 'migrations', dir))
            .rejects.toThrow(/backslash/i);
        expect(readdirSync(dir)).toEqual([]);

        const nulByteTar = Buffer.concat([
            buildFileEntry('o-r-abc/migrations/V1__ok.sql', 'SELECT 1;'),
            ...createPaxEntryBlocks('o-r-abc/migrations/bad\0name.sql'),
            buildFileEntry('truncated', 'SELECT 2;'),
            Buffer.alloc(1024, 0),
        ]);
        await expect(ExtractSqlFilesFromTarGzStreaming(gzipSync(nulByteTar), 'migrations', dir))
            .rejects.toThrow(/null byte/i);
        expect(readdirSync(dir)).toEqual([]);
    });

    it('extracts GNU long-name entries and headers split across small gunzip chunks', async () => {
        const longName = `o-r-abc/migrations/deep/${'a'.repeat(90)}/V1__gnu_long.sql`;
        const sqlContent = 'CREATE TABLE T_GNU (ID INT);';
        const rawTar = Buffer.concat([
            ...createGnuLongNameBlocks(longName),
            createTarHeader('short-placeholder', Buffer.byteLength(sqlContent, 'utf-8')),
            padTarBlock(Buffer.from(sqlContent, 'utf-8')),
            buildFileEntry('o-r-abc/migrations/V2__split_header.sql', 'SELECT 42;'),
            Buffer.alloc(1024, 0),
        ]);
        const chunkedGz = await gzipWithSmallFlushes(rawTar, 100);

        const files = await ExtractSqlFilesFromTarGzStreaming(chunkedGz, 'migrations', dir);
        expect(files.sort()).toEqual([
            'V2__split_header.sql',
            `deep/${'a'.repeat(90)}/V1__gnu_long.sql`,
        ]);
        expect(readFileSync(join(dir, 'deep', 'a'.repeat(90), 'V1__gnu_long.sql'), 'utf-8')).toBe(sqlContent);
        expect(readFileSync(join(dir, 'V2__split_header.sql'), 'utf-8')).toBe('SELECT 42;');
    });

    it('rejects archives truncated mid-header, mid-padding, or with dangling metadata and rolls back', async () => {
        const midHeader = Buffer.concat([
            buildFileEntry('o-r-abc/migrations/V1__ok.sql', 'SELECT 1;'),
            createTarHeader('o-r-abc/migrations/V2__cut.sql', 10).subarray(0, 200),
        ]);
        await expect(ExtractSqlFilesFromTarGzStreaming(gzipSync(midHeader), 'migrations', dir))
            .rejects.toThrow(/corrupt tar archive/i);
        expect(readdirSync(dir)).toEqual([]);

        const data = Buffer.from('SELECT 1;', 'utf-8');
        const midPadding = Buffer.concat([
            createTarHeader('o-r-abc/migrations/V1__pad.sql', data.length),
            data,
            Buffer.alloc(100, 0),
        ]);
        await expect(ExtractSqlFilesFromTarGzStreaming(gzipSync(midPadding), 'migrations', dir))
            .rejects.toThrow(/corrupt tar archive/i);
        expect(readdirSync(dir)).toEqual([]);

        const danglingPax = Buffer.concat([
            buildFileEntry('o-r-abc/migrations/V1__ok.sql', 'SELECT 1;'),
            ...createPaxEntryBlocks('o-r-abc/migrations/V2__missing.sql'),
        ]);
        await expect(ExtractSqlFilesFromTarGzStreaming(gzipSync(danglingPax), 'migrations', dir))
            .rejects.toThrow(/corrupt tar archive/i);
        expect(readdirSync(dir)).toEqual([]);
    });

    it('does not apply a PAX size override to a following GNU long-name metadata header', async () => {
        const payload = Buffer.alloc(2 * 1024 * 1024, 0x20);
        const longPath = `o-r-abc/migrations/${'p'.repeat(95)}/V1__pax_and_gnu.sql`;
        const rawTar = Buffer.concat([
            ...createPaxBlocks({ size: String(payload.length) }),
            ...createGnuLongNameBlocks(longPath),
            createTarHeader('placeholder', 0),
            padTarBlock(payload),
            Buffer.alloc(1024, 0),
        ]);

        const files = await ExtractSqlFilesFromTarGzStreaming(gzipSync(rawTar), 'migrations', dir);
        expect(files).toEqual([`${'p'.repeat(95)}/V1__pax_and_gnu.sql`]);
        expect(readFileSync(join(dir, 'p'.repeat(95), 'V1__pax_and_gnu.sql')).length).toBe(payload.length);
    });

    it('deduplicates repeated tar entry paths in the returned file list', async () => {
        const rawTar = Buffer.concat([
            buildFileEntry('o-r-abc/migrations/V1__dup.sql', 'SELECT 1;'),
            buildFileEntry('o-r-abc/migrations/V1__dup.sql', 'SELECT 2;'),
            Buffer.alloc(1024, 0),
        ]);

        const files = await ExtractSqlFilesFromTarGzStreaming(gzipSync(rawTar), 'migrations', dir);
        expect(files).toEqual(['V1__dup.sql']);
        expect(readFileSync(join(dir, 'V1__dup.sql'), 'utf-8')).toBe('SELECT 2;');
    });
});
