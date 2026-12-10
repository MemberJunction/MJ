import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createGzip } from 'node:zlib';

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

import { DownloadMigrations, ClearGitHubTagCache } from '../github/github-client';

const OPTIONS = {} as Parameters<typeof DownloadMigrations>[4];

function createTarHeader(path: string, size: number, typeFlag = '0'): Buffer {
    const header = Buffer.alloc(512, 0);
    header.write(path.slice(0, 100), 0, 'utf-8');
    header.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
    header[156] = typeFlag.charCodeAt(0);
    return header;
}

function createPaxEntryBlocks(fullPath: string): Buffer[] {
    const paxLineBody = ` path=${fullPath}\n`;
    const bodyLen = Buffer.byteLength(paxLineBody, 'utf-8');
    let totalLen = bodyLen + String(bodyLen).length;
    totalLen = bodyLen + String(totalLen).length;
    const paxData = Buffer.from(`${totalLen}${paxLineBody}`, 'utf-8');
    const padded = Buffer.alloc(Math.ceil(paxData.length / 512) * 512, 0);
    paxData.copy(padded);
    return [createTarHeader('PaxHeader/entry', paxData.length, 'x'), padded];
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
    const sql1Padded = Buffer.alloc(Math.ceil(sql1.length / 512) * 512, 0);
    sql1.copy(sql1Padded);
    await writeChunk(createTarHeader('o-r-abc1234/AMS/NetForum/migrations-pg/V1__after_large.pg.sql', sql1.length));
    await writeChunk(sql1Padded);

    const paxPath = 'o-r-abc1234/AMS/NetForum/migrations-pg/nested/V2__pax_after_large.pg.sql';
    for (const block of createPaxEntryBlocks(paxPath)) {
        await writeChunk(block);
    }
    const sql2 = Buffer.from('INSERT INTO T_AFTER_LARGE VALUES (1);', 'utf-8');
    const sql2Padded = Buffer.alloc(Math.ceil(sql2.length / 512) * 512, 0);
    sql2.copy(sql2Padded);
    await writeChunk(createTarHeader('truncated', sql2.length));
    await writeChunk(sql2Padded);

    await writeChunk(Buffer.alloc(1024, 0));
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
});
