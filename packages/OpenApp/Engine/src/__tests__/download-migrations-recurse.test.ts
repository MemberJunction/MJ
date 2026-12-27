/**
 * #3858 — DownloadMigrations must fetch what skyway will run: the RECURSIVE .sql set, and an empty
 * download is a failure, not a green install with an empty schema.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Intercept at the Octokit boundary — ListDirectory/FetchFileContent are private to the module,
// and mocking the transport keeps them (and the walk) genuinely under test.
const getContent = vi.hoisted(() => vi.fn());
vi.mock('@octokit/rest', () => ({
    Octokit: class {
        public repos = { getContent };
        public git = { getBlob: vi.fn() };
        public hook = { wrap: () => undefined };
    },
}));

import { DownloadMigrations, ExtractSqlFilesFromTarGz } from '../github/github-client';
import { gzipSync } from 'node:zlib';

const OPTIONS = {} as Parameters<typeof DownloadMigrations>[4];
let dir: string;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mj-3858-'));
    getContent.mockReset();
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/**
 * Wires the Contents API to a fake repo tree: a DIRECTORY path answers with its entry list, a FILE
 * path answers with inline base64 content — the same two shapes the real API returns.
 */
function treeOf(byDir: Record<string, { type: string; name: string; path: string }[]>): void {
    getContent.mockImplementation(async ({ path }: { path: string }) => {
        if (byDir[path]) {
            return { data: byDir[path].map(e => ({ ...e, sha: 'sha-' + e.name })) };
        }
        return {
            data: {
                type: 'file', sha: 'sha-file', encoding: 'base64',
                content: Buffer.from(`-- ${path}`).toString('base64'),
            },
        };
    });
}

describe('DownloadMigrations (#3858)', () => {
    it('descends into subdirectories and preserves relative paths on disk', async () => {
        treeOf({
            'migrations': [
                { type: 'file', name: 'V1__a.sql', path: 'migrations/V1__a.sql' },
                { type: 'dir', name: 'extra', path: 'migrations/extra' },
                { type: 'file', name: 'README.md', path: 'migrations/README.md' },
            ],
            'migrations/extra': [
                { type: 'file', name: 'V2__b.sql', path: 'migrations/extra/V2__b.sql' },
            ],
        });
        const result = await DownloadMigrations('https://github.com/o/r', undefined, 'migrations', dir, OPTIONS);
        expect(result.Success).toBe(true);
        expect(result.Files?.sort()).toEqual(['V1__a.sql', 'extra/V2__b.sql']);
        // Structure survives on disk — flattening file.name would let two same-named migrations in
        // different subdirectories silently overwrite each other.
        expect(readFileSync(join(dir, 'extra', 'V2__b.sql'), 'utf-8')).toContain('V2__b.sql');
    });

    it('treats ZERO downloaded files as a FAILURE with an actionable message', async () => {
        // The old `Success: true, Files: []` let an install proceed, record the app as installed,
        // and leave the host with an empty schema and a green result — the one place the migration
        // phase failed soft.
        treeOf({ 'migrations': [{ type: 'file', name: 'notes.md', path: 'migrations/notes.md' }] });
        const result = await DownloadMigrations('https://github.com/o/r', undefined, 'migrations', dir, OPTIONS);
        expect(result.Success).toBe(false);
        expect(result.NotFound).toBe(true);
        expect(result.ErrorMessage).toMatch(/No \.sql files/);
        expect(result.ErrorMessage).toMatch(/mj-app\.json/);
    });

    it('cleans up already-written files when Contents API download fails partway through', async () => {
        getContent.mockImplementation(async ({ path }: { path: string }) => {
            if (path === 'migrations') {
                return {
                    data: [
                        { type: 'file', name: 'V1__first.sql', path: 'migrations/V1__first.sql', sha: 'sha-1' },
                        { type: 'dir', name: 'nested', path: 'migrations/nested', sha: 'sha-dir' },
                    ],
                };
            }
            if (path === 'migrations/nested') {
                return {
                    data: [
                        { type: 'file', name: 'V2__fail.sql', path: 'migrations/nested/V2__fail.sql', sha: 'sha-2' },
                    ],
                };
            }
            if (path === 'migrations/V1__first.sql') {
                return {
                    data: {
                        type: 'file', sha: 'sha-1', encoding: 'base64',
                        content: Buffer.from('SELECT 1;').toString('base64'),
                    },
                };
            }
            throw new Error('simulated network drop');
        });

        const result = await DownloadMigrations('https://github.com/o/r', undefined, 'migrations', dir, OPTIONS);
        expect(result.Success).toBe(false);
        expect(result.NotFound).toBeFalsy();
        expect(result.ErrorMessage).toMatch(/simulated network drop/);
        expect(readdirSync(dir)).toEqual([]);
    });

    it('refuses a pathologically deep tree instead of walking forever', async () => {
        const deep: Record<string, { type: string; name: string; path: string }[]> = {};
        let path = 'migrations';
        for (let i = 0; i < 10; i++) {
            const child = `${path}/d${i}`;
            deep[path] = [{ type: 'dir', name: `d${i}`, path: child }];
            path = child;
        }
        deep[path] = [{ type: 'file', name: 'V9__deep.sql', path: `${path}/V9__deep.sql` }];
        treeOf(deep);
        const result = await DownloadMigrations('https://github.com/o/r', undefined, 'migrations', dir, OPTIONS);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/nesting exceeds/);
    });
});

function buildTarGz(entries: { path: string; content: string; usePax?: boolean }[]): Buffer {
    const blocks: Buffer[] = [];
    for (const entry of entries) {
        const data = Buffer.from(entry.content, 'utf-8');
        if (entry.usePax) {
            const paxLineBody = ` path=${entry.path}\n`;
            const bodyLen = Buffer.byteLength(paxLineBody, 'utf-8');
            let totalLen = bodyLen + String(bodyLen).length;
            totalLen = bodyLen + String(totalLen).length;
            const paxRecord = `${totalLen}${paxLineBody}`;
            const paxData = Buffer.from(paxRecord, 'utf-8');
            const paxHeader = Buffer.alloc(512, 0);
            paxHeader.write('PaxHeader/entry', 0, 'utf-8');
            paxHeader.write(paxData.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
            paxHeader[156] = 'x'.charCodeAt(0);
            blocks.push(paxHeader);
            const paddedPax = Buffer.alloc(Math.ceil(paxData.length / 512) * 512, 0);
            paxData.copy(paddedPax);
            blocks.push(paddedPax);
        }

        const header = Buffer.alloc(512, 0);
        header.write(entry.usePax ? 'truncated' : entry.path.slice(0, 100), 0, 'utf-8');
        header.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
        header[156] = '0'.charCodeAt(0);
        blocks.push(header);
        const paddedData = Buffer.alloc(Math.ceil(data.length / 512) * 512, 0);
        data.copy(paddedData);
        blocks.push(paddedData);
    }
    blocks.push(Buffer.alloc(1024, 0));
    return gzipSync(Buffer.concat(blocks));
}

describe('ExtractSqlFilesFromTarGz (single-tarball migration extraction)', () => {
    it('extracts .sql files under cleanPath and strips the GitHub top-level directory prefix', () => {
        const tarGz = buildTarGz([
            { path: 'o-r-abc1234/migrations/V1__init.sql', content: 'CREATE TABLE T1 (ID INT);' },
            { path: 'o-r-abc1234/migrations/nested/V2__seed.sql', content: 'INSERT INTO T1 VALUES (1);', usePax: true },
            { path: 'o-r-abc1234/migrations/README.md', content: '# Ignore non-SQL' },
            { path: 'o-r-abc1234/other/V3__ignore.sql', content: 'SELECT 1;' },
        ]);

        const files = ExtractSqlFilesFromTarGz(tarGz, 'migrations', dir);
        expect(files.sort()).toEqual(['V1__init.sql', 'nested/V2__seed.sql']);
        expect(readFileSync(join(dir, 'V1__init.sql'), 'utf-8')).toBe('CREATE TABLE T1 (ID INT);');
        expect(readFileSync(join(dir, 'nested', 'V2__seed.sql'), 'utf-8')).toBe('INSERT INTO T1 VALUES (1);');
        expect(existsSync(join(dir, 'README.md'))).toBe(false);
    });
});
