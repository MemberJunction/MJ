/**
 * Unit tests for markdown-to-printable-html.ts — the printable HTML page of a Markdown document.
 */
import { describe, it, expect } from 'vitest';
import { ConversationUtility } from '@memberjunction/ai-core-plus';
import { DocumentLiveBlockEngine, type DocumentBlockSpec } from '@memberjunction/core-entities';
import { RasterizeBlockDiagramToPng } from '../diagram-png-encoder';
import { ConvertMarkdownToPrintableHtml } from '../markdown-to-printable-html';

function blockDirective(block: DocumentBlockSpec): string {
    return DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(block);
}

describe('ConvertMarkdownToPrintableHtml', () => {
    it('makes a full HTML document with the title and the A4 portrait page size', async () => {
        const html = await ConvertMarkdownToPrintableHtml('Hello', 'Q3 Report');

        expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
        expect(html).toContain('<meta charset="utf-8">');
        expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`);
        expect(html).toContain('<title>Q3 Report</title>');
        expect(html).toContain('@page { size: A4 portrait; margin: 18mm; }');
        expect(html).toContain('<p>Hello</p>');
    });

    it('uses the landscape page size when the options ask for it', async () => {
        const html = await ConvertMarkdownToPrintableHtml('Hello', 'Wide', { Orientation: 'landscape' });

        expect(html).toContain('@page { size: A4 landscape; margin: 18mm; }');
    });

    it('writes headings, paragraphs, lists, tables and code', async () => {
        const markdown = [
            '# Overview',
            '',
            'First line with **bold** text.',
            '',
            '- Apples',
            '- Pears',
            '',
            '1. One',
            '2. Two',
            '',
            '| Region | Sales |',
            '| --- | --- |',
            '| East | 12 |',
            '',
            '```ts',
            'const a = 1 < 2;',
            '```',
        ].join('\n');

        const html = await ConvertMarkdownToPrintableHtml(markdown, 'Overview');

        expect(html).toContain('<h1>Overview</h1>');
        expect(html).toContain('<p>First line with <strong>bold</strong> text.</p>');
        expect(html).toContain('<ul><li>Apples</li><li>Pears</li></ul>');
        expect(html).toContain('<ol><li>One</li><li>Two</li></ol>');
        expect(html).toContain('<table><thead><tr><th>Region</th><th>Sales</th></tr></thead><tbody><tr><td>East</td><td>12</td></tr></tbody></table>');
        expect(html).toContain('<pre><code>const a = 1 &lt; 2;</code></pre>');
    });

    it('writes a callout as a quote with its type', async () => {
        const html = await ConvertMarkdownToPrintableHtml('> [!WARNING]\n> Back up the data first.', 'Callout');

        expect(html).toContain('<blockquote><strong>WARNING:</strong> Back up the data first.</blockquote>');
    });

    it('escapes HTML in the document text and the title', async () => {
        const html = await ConvertMarkdownToPrintableHtml('Text <script>alert(1)</script> here', '<script>x</script>');

        expect(html).not.toContain('<script');
        expect(html).toContain('Text &lt;script&gt;alert(1)&lt;/script&gt; here');
        expect(html).toContain('<title>&lt;script&gt;x&lt;/script&gt;</title>');
    });

    it('writes record links as their labels', async () => {
        const link = ConversationUtility.CreateRecordLink('MJ: Artifacts', 'Pricing Policy', { ID: 'art-1' });

        const html = await ConvertMarkdownToPrintableHtml(`See ${link}.`, 'Links');

        expect(html).toContain('<p>See Pricing Policy.</p>');
        expect(html).not.toContain('art-1');
    });

    it('leaves out lines that are HTML comments', async () => {
        const markdown = ['# Overview', '<!-- mj-block-id: blk-c1edfbca -->', '## Benefits', '<!-- mj-lock: owner-only -->', 'Faster care.'].join('\n');

        const html = await ConvertMarkdownToPrintableHtml(markdown, 'Overview');

        expect(html).not.toContain('mj-block-id');
        expect(html).not.toContain('mj-lock');
        expect(html).toContain('<h1>Overview</h1>\n<h2>Benefits</h2>\n<p>Faster care.</p>');
    });

    it('writes the title and the note of a live block', async () => {
        const block: DocumentBlockSpec = { BlockID: 'blk-1', Kind: 'SavedQuery', Mode: 'Live', Title: 'Open orders', QueryName: 'Open Orders' };

        const html = await ConvertMarkdownToPrintableHtml(blockDirective(block), 'Status', { LiveBlockNote: 'Open the document in MJ Explorer to see live data.' });

        expect(html).toContain(
            '<div class="mj-print-block"><h3>Open orders</h3><p><em>Live MJ Block (SavedQuery)</em></p><p><em>Live block result unavailable. Refresh the block before exporting.</em></p><p><em>Open the document in MJ Explorer to see live data.</em></p></div>',
        );
    });

    it('writes the rows of a frozen block', async () => {
        const block: DocumentBlockSpec = {
            BlockID: 'blk-2',
            Kind: 'EntityView',
            Mode: 'Frozen',
            Title: 'Members',
            EntityName: 'Members',
            FrozenSnapshot: {
                FrozenAt: '2026-11-30T10:00:00.000Z',
                FrozenByUserID: 'user-1',
                FrozenByUserName: 'Ana',
                Columns: [
                    { Name: 'Name', DisplayName: 'Member Name' },
                    { Name: 'City', DisplayName: 'City' },
                ],
                Rows: [{ Name: 'Ana <A>', City: 'Oslo' }],
                TotalRowCount: 1,
                SecurityWarningAcknowledged: true,
            },
        };

        const html = await ConvertMarkdownToPrintableHtml(blockDirective(block), 'Members', {
            VerifyFrozenSnapshot: () => true,
            ProjectFrozenSnapshot: () => ({
                Allowed: true, Snapshot: block.FrozenSnapshot!, Rows: block.FrozenSnapshot!.Rows, Columns: block.FrozenSnapshot!.Columns,
            }),
        });

        expect(html).toContain('<h3>Members</h3>');
        expect(html).toContain('<thead><tr><th>Member Name</th><th>City</th></tr></thead><tbody><tr><td>Ana &lt;A&gt;</td><td>Oslo</td></tr></tbody>');
    });

    it('projects frozen entity snapshots for the viewer and omits restricted fields', async () => {
        const block: DocumentBlockSpec = {
            BlockID: 'blk-fls-1',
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

        const html = await ConvertMarkdownToPrintableHtml(blockDirective(block), 'Members', {
            ContextUser: viewer,
            VerifyFrozenSnapshot: () => true,
            Provider: provider,
        });

        expect(html).toContain('Ana');
        expect(html).not.toContain('TOP-SECRET-42');
        expect(html).not.toContain('Secret Code');
    });

    it('projects frozen chart snapshots before rasterizing printable HTML chart pictures', async () => {
        const makeChartBlock = (salaries: [number, number]): DocumentBlockSpec => ({
            BlockID: 'blk-fls-chart-html',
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
        const expectedBase64 = Buffer.from(RasterizeBlockDiagramToPng(projectedBlock)).toString('base64');
        const unprojectedBase64 = Buffer.from(RasterizeBlockDiagramToPng(blockA, undefined, {
            BlockID: blockA.BlockID, Kind: blockA.Kind, Mode: blockA.Mode, Success: true,
            Columns: blockA.FrozenSnapshot!.Columns, Rows: blockA.FrozenSnapshot!.Rows, TotalRowCount: 2,
        })).toString('base64');
        expect(expectedBase64).not.toBe(unprojectedBase64);

        const htmlA = await ConvertMarkdownToPrintableHtml(blockDirective(blockA), 'Members', {
            ContextUser: viewer,
            VerifyFrozenSnapshot: () => true,
            Provider: provider,
        });
        const htmlB = await ConvertMarkdownToPrintableHtml(blockDirective(blockB), 'Members', {
            ContextUser: viewer,
            VerifyFrozenSnapshot: () => true,
            Provider: provider,
        });

        const imgMatchA = /src="data:image\/png;base64,([^"]+)"/.exec(htmlA);
        const imgMatchB = /src="data:image\/png;base64,([^"]+)"/.exec(htmlB);
        expect(imgMatchA?.[1]).toBe(expectedBase64);
        expect(imgMatchB?.[1]).toBe(expectedBase64);
    });

    it('omits chart picture and writes restricted note when frozen snapshot projection is refused in printable HTML', async () => {
        const block: DocumentBlockSpec = {
            BlockID: 'blk-restricted-html',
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

        const html = await ConvertMarkdownToPrintableHtml(blockDirective(block), 'Secret', {
            ContextUser: viewer,
            VerifyFrozenSnapshot: () => true,
            Provider: emptyProvider,
        });

        expect(html).toContain('Frozen snapshot restricted.');
        expect(html).not.toContain('data:image/png');
        expect(html).not.toContain('Ana');
        expect(html).not.toContain('250000');
    });
});
