/**
 * Unit tests for markdown-to-docx.ts — the Word file of a Markdown document.
 */
import { inflateRawSync } from 'node:zlib';
import { describe, it, expect, vi } from 'vitest';
import { ConversationUtility } from '@memberjunction/ai-core-plus';
import { DocumentLiveBlockEngine, type DocumentBlockSpec } from '@memberjunction/core-entities';
import { RasterizeBlockDiagramToPng } from '../diagram-png-encoder';
import { ConvertMarkdownToDocxBytes } from '../markdown-to-docx';

/** ZIP signatures and the field offsets this reader uses. */
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const DEFLATE = 8;

/** The text of one file in a ZIP archive, or `null` when the archive does not hold it. */
function readZipEntry(zip: Uint8Array, entryName: string): string | null {
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    let end = zip.byteLength - 22;
    while (end >= 0 && view.getUint32(end, true) !== END_OF_CENTRAL_DIRECTORY) {
        end--;
    }
    let offset = view.getUint32(end + 16, true);
    for (let i = 0; i < view.getUint16(end + 10, true) && view.getUint32(offset, true) === CENTRAL_DIRECTORY_ENTRY; i++) {
        const nameLength = view.getUint16(offset + 28, true);
        const name = new TextDecoder().decode(zip.subarray(offset + 46, offset + 46 + nameLength));
        if (name === entryName) {
            const local = view.getUint32(offset + 42, true);
            const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
            const raw = zip.subarray(start, start + view.getUint32(offset + 20, true));
            return new TextDecoder().decode(view.getUint16(offset + 10, true) === DEFLATE ? inflateRawSync(raw) : raw);
        }
        offset += 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    }
    return null;
}

/** All entries in a ZIP archive whose names start with `prefix`. */
function findZipEntriesByPrefix(zip: Uint8Array, prefix: string): Array<{ Name: string; Bytes: Uint8Array }> {
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    let end = zip.byteLength - 22;
    while (end >= 0 && view.getUint32(end, true) !== END_OF_CENTRAL_DIRECTORY) {
        end--;
    }
    const found: Array<{ Name: string; Bytes: Uint8Array }> = [];
    let offset = view.getUint32(end + 16, true);
    for (let i = 0; i < view.getUint16(end + 10, true) && view.getUint32(offset, true) === CENTRAL_DIRECTORY_ENTRY; i++) {
        const nameLength = view.getUint16(offset + 28, true);
        const name = new TextDecoder().decode(zip.subarray(offset + 46, offset + 46 + nameLength));
        if (name.startsWith(prefix) && !name.endsWith('/')) {
            const local = view.getUint32(offset + 42, true);
            const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
            const raw = zip.subarray(start, start + view.getUint32(offset + 20, true));
            const bytes = view.getUint16(offset + 10, true) === DEFLATE ? new Uint8Array(inflateRawSync(raw)) : new Uint8Array(raw);
            found.push({ Name: name, Bytes: bytes });
        }
        offset += 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    }
    return found;
}

/** The text runs of the Word document, in order. */
function documentText(docx: Uint8Array): string[] {
    const xml = readZipEntry(docx, 'word/document.xml') ?? '';
    return [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((match) => match[1]);
}

describe('ConvertMarkdownToDocxBytes', () => {
    it('rejects unsigned frozen rows in strict mode and withholds them even without a viewer context', async () => {
        const block: DocumentBlockSpec = {
            BlockID: 'unverified', Kind: 'SavedQuery', Mode: 'Frozen', DisplayMode: 'chart',
            FrozenSnapshot: {
                FrozenAt: '2026-12-10T00:00:00.000Z', FrozenByUserID: 'author', FrozenByUserName: 'Author',
                Columns: [{ Name: 'Name', DisplayName: 'Name' }], Rows: [{ Name: 'PROBE_ONLY_41' }],
                TotalRowCount: 1, SecurityWarningAcknowledged: true,
            },
        };
        const markdown = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(block);
        await expect(ConvertMarkdownToDocxBytes(markdown, 'Report', { Strict: true })).rejects.toThrow(/unverified/i);
        const bytes = await ConvertMarkdownToDocxBytes(markdown, 'Report');
        expect(readZipEntry(bytes, 'word/document.xml')).not.toContain('PROBE_ONLY_41');
        expect(readZipEntry(bytes, 'word/document.xml')).toContain('Unverified frozen snapshot');
    });

    it('writes headings, table cells and record links as Word text', async () => {
        const link = ConversationUtility.CreateRecordLink('MJ: Artifacts', 'Pricing Policy', { ID: 'art-1' });
        const markdown = ['# Overview', '', `See ${link}.`, '', '| Region | Sales |', '| --- | --- |', '| East | 12 |'].join('\n');

        const text = documentText(await ConvertMarkdownToDocxBytes(markdown, 'Overview'));

        expect(text).toEqual(expect.arrayContaining(['Overview', 'See Pricing Policy.', 'Region', 'Sales', 'East', '12']));
    });

    it('leaves out lines that are HTML comments, such as block IDs and lock directives', async () => {
        const markdown = ['# Overview', '<!-- mj-block-id: blk-c1edfbca -->', '## Benefits', '<!-- mj-lock: owner-only -->', 'Faster care.'].join('\n');

        const text = documentText(await ConvertMarkdownToDocxBytes(markdown, 'Overview'));

        expect(text).toEqual(['Overview', 'Benefits', 'Faster care.']);
    });

    it('writes the note under a live data block when the caller has no live rows', async () => {
        const block: DocumentBlockSpec = { BlockID: 'blk-1', Kind: 'SavedQuery', Mode: 'Live', Title: 'Open orders', QueryName: 'Open Orders' };
        const markdown = ['# Status', '', DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(block)].join('\n');

        const text = documentText(await ConvertMarkdownToDocxBytes(markdown, 'Status', { LiveBlockNote: 'Open the document in MJ Explorer to see live data.' }));

        expect(text).toEqual(expect.arrayContaining(['[MJ SavedQuery Block: Open orders] (Live MJ Block)', 'Open the document in MJ Explorer to see live data.']));
    });

    it('strips XML-illegal control characters from text and title so word/document.xml stays valid', async () => {
        const docx = await ConvertMarkdownToDocxBytes('Hello\u0000World\u0007!\u001F', 'Title\u0008Clean');
        const xml = readZipEntry(docx, 'word/document.xml') ?? '';
        expect(xml).toContain('HelloWorld!');
        expect(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(xml)).toBe(false);
    });

    it('projects frozen entity snapshots for the viewer and omits restricted fields from Word output', async () => {
        const block: DocumentBlockSpec = {
            BlockID: 'blk-fls-docx',
            Kind: 'EntityView',
            Mode: 'Frozen',
            Title: 'Members',
            EntityName: 'Members',
            FrozenSnapshot: {
                FrozenAt: '2026-11-30T10:00:00.000Z',
                FrozenByUserID: 'user-admin',
                FrozenByUserName: 'Admin',
                EntityName: 'Members',
                Columns: [
                    { Name: 'Name', DisplayName: 'Member Name' },
                    { Name: 'SecretCode', DisplayName: 'Secret Code' },
                ],
                Rows: [{ Name: 'Ana', SecretCode: 'TOP-SECRET-42' }],
                TotalRowCount: 1,
                SecurityWarningAcknowledged: true,
            },
        };
        const viewer = { ID: 'user-ui', Name: 'Viewer', UserRoles: [{ Role: 'UI', RoleID: 'role-ui' }] } as never;
        const membersEntity = {
            Name: 'Members',
            FieldLevelSecurityApplies: true,
            EffectiveReadFieldSecurityApplies: true,
            GetDeniedReadFields: () => new Set(['SecretCode']),
            GetEffectiveDeniedReadFields: () => new Set(['SecretCode']),
            Fields: [
                { Name: 'Name', DisplayName: 'Member Name', GetUserPermissions: () => ({ CanRead: true }) },
                { Name: 'SecretCode', DisplayName: 'Secret Code', GetUserPermissions: () => ({ CanRead: false }) },
            ],
            GetUserPermisions: () => ({ CanRead: true }),
            GetUserPermissions: () => ({ CanRead: true }),
        };
        const provider = {
            Entities: [membersEntity],
            EntityByName: (name: string) => (name === 'Members' ? membersEntity : undefined),
        } as never;

        const markdown = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(block);
        const docx = await ConvertMarkdownToDocxBytes(markdown, 'Members', {
            ContextUser: viewer,
            VerifyFrozenSnapshot: () => true,
            Provider: provider,
        });
        const xml = readZipEntry(docx, 'word/document.xml') ?? '';

        expect(xml).toContain('Ana');
        expect(xml).not.toContain('TOP-SECRET-42');
        expect(xml).not.toContain('SecretCode');
    });

    it('projects frozen chart snapshots before rasterizing Word chart pictures and passing to RasterizeBlockToPng', async () => {
        const makeChartBlock = (salaries: [number, number]): DocumentBlockSpec => ({
            BlockID: 'blk-fls-chart-docx',
            Kind: 'EntityView',
            Mode: 'Frozen',
            DisplayMode: 'chart',
            ChartType: 'bar',
            Title: 'Member Compensation',
            EntityName: 'Members',
            FrozenSnapshot: {
                FrozenAt: '2026-11-30T10:00:00.000Z',
                FrozenByUserID: 'user-admin',
                FrozenByUserName: 'Admin',
                EntityName: 'Members',
                Columns: [
                    { Name: 'Name', DisplayName: 'Member Name' },
                    { Name: 'Salary', DisplayName: 'Salary' },
                ],
                Rows: [
                    { Name: 'Ana', Salary: salaries[0] },
                    { Name: 'Ben', Salary: salaries[1] },
                ],
                TotalRowCount: 2,
                SecurityWarningAcknowledged: true,
            },
        });
        const viewer = { ID: 'user-ui', Name: 'Viewer', UserRoles: [{ Role: 'UI', RoleID: 'role-ui' }] } as never;
        const membersEntity = {
            Name: 'Members',
            FieldLevelSecurityApplies: true,
            EffectiveReadFieldSecurityApplies: true,
            GetDeniedReadFields: () => new Set(['Salary']),
            GetEffectiveDeniedReadFields: () => new Set(['Salary']),
            Fields: [
                { Name: 'Name', DisplayName: 'Member Name', GetUserPermissions: () => ({ CanRead: true }) },
                { Name: 'Salary', DisplayName: 'Salary', GetUserPermissions: () => ({ CanRead: false }) },
            ],
            GetUserPermisions: () => ({ CanRead: true }),
            GetUserPermissions: () => ({ CanRead: true }),
        };
        const provider = {
            Entities: [membersEntity],
            EntityByName: (name: string) => (name === 'Members' ? membersEntity : undefined),
        } as never;

        const blockA = makeChartBlock([100_000, 300_000]);
        const blockB = makeChartBlock([500_000, 10_000]);
        const projectedBlock: DocumentBlockSpec = {
            ...blockA,
            FrozenSnapshot: {
                ...blockA.FrozenSnapshot!,
                Columns: [{ Name: 'Name', DisplayName: 'Member Name' }],
                Rows: [{ Name: 'Ana' }, { Name: 'Ben' }],
            },
        };
        const expectedPng = RasterizeBlockDiagramToPng(projectedBlock);
        const unprojectedPng = RasterizeBlockDiagramToPng(blockA, undefined, {
            BlockID: blockA.BlockID, Kind: blockA.Kind, Mode: blockA.Mode, Success: true,
            Columns: blockA.FrozenSnapshot!.Columns, Rows: blockA.FrozenSnapshot!.Rows, TotalRowCount: 2,
        });
        expect(Buffer.from(expectedPng).equals(Buffer.from(unprojectedPng))).toBe(false);

        const rasterizeSpy = vi.fn(async () => null);
        const docxA = await ConvertMarkdownToDocxBytes(
            DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(blockA),
            'Members',
            { ContextUser: viewer, VerifyFrozenSnapshot: () => true, Provider: provider, RasterizeBlockToPng: rasterizeSpy },
        );
        const docxB = await ConvertMarkdownToDocxBytes(
            DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(blockB),
            'Members',
            { ContextUser: viewer, VerifyFrozenSnapshot: () => true, Provider: provider },
        );

        const mediaA = findZipEntriesByPrefix(docxA, 'word/media/');
        const mediaB = findZipEntriesByPrefix(docxB, 'word/media/');
        expect(mediaA).toHaveLength(1);
        expect(mediaB).toHaveLength(1);
        expect(Buffer.from(mediaA[0].Bytes).equals(Buffer.from(expectedPng))).toBe(true);
        expect(Buffer.from(mediaB[0].Bytes).equals(Buffer.from(expectedPng))).toBe(true);
        expect(rasterizeSpy).toHaveBeenCalledTimes(1);
        const passedBlock = (rasterizeSpy.mock.calls[0] as unknown as [DocumentBlockSpec])[0];
        expect(passedBlock.FrozenSnapshot?.Columns.map((c) => c.Name)).toEqual(['Name']);
        expect(passedBlock.FrozenSnapshot?.Rows).toEqual([{ Name: 'Ana' }, { Name: 'Ben' }]);
    });

    it('omits chart picture and writes restricted note when frozen snapshot projection is refused in Word export', async () => {
        const block: DocumentBlockSpec = {
            BlockID: 'blk-restricted-docx',
            Kind: 'EntityView',
            Mode: 'Frozen',
            DisplayMode: 'chart',
            ChartType: 'bar',
            Title: 'Secret Chart',
            EntityName: 'UnknownEntity',
            FrozenSnapshot: {
                FrozenAt: '2026-11-30T10:00:00.000Z',
                FrozenByUserID: 'user-admin',
                FrozenByUserName: 'Admin',
                EntityName: 'UnknownEntity',
                Columns: [
                    { Name: 'Name', DisplayName: 'Name' },
                    { Name: 'Salary', DisplayName: 'Salary' },
                ],
                Rows: [{ Name: 'Ana', Salary: 250_000 }],
                TotalRowCount: 1,
                SecurityWarningAcknowledged: true,
            },
        };
        const viewer = { ID: 'user-ui', Name: 'Viewer', UserRoles: [{ Role: 'UI', RoleID: 'role-ui' }] } as never;
        const emptyProvider = { Entities: [], EntityByName: () => undefined } as never;
        const rasterizeSpy = vi.fn(async () => null);

        const docx = await ConvertMarkdownToDocxBytes(
            DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(block),
            'Secret',
            { ContextUser: viewer, VerifyFrozenSnapshot: () => true, Provider: emptyProvider, RasterizeBlockToPng: rasterizeSpy },
        );
        const xml = readZipEntry(docx, 'word/document.xml') ?? '';

        expect(xml).toContain('Frozen snapshot restricted.');
        expect(xml).not.toContain('Ana');
        expect(xml).not.toContain('250000');
        expect(findZipEntriesByPrefix(docx, 'word/media/')).toHaveLength(0);
        expect(rasterizeSpy).not.toHaveBeenCalled();
    });
});
