/**
 * Unit tests for markdown-to-docx.ts — the Word file of a Markdown document.
 */
import { inflateRawSync } from 'node:zlib';
import { describe, it, expect } from 'vitest';
import { ConversationUtility } from '@memberjunction/ai-core-plus';
import { DocumentLiveBlockEngine, type DocumentBlockSpec } from '@memberjunction/core-entities';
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

/** The text runs of the Word document, in order. */
function documentText(docx: Uint8Array): string[] {
    const xml = readZipEntry(docx, 'word/document.xml') ?? '';
    return [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((match) => match[1]);
}

describe('ConvertMarkdownToDocxBytes', () => {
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
            GetDeniedReadFields: () => new Set(['SecretCode']),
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
            Provider: provider,
        });
        const xml = readZipEntry(docx, 'word/document.xml') ?? '';

        expect(xml).toContain('Ana');
        expect(xml).not.toContain('TOP-SECRET-42');
        expect(xml).not.toContain('SecretCode');
    });
});
