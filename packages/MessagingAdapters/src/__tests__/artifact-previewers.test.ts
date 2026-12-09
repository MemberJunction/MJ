/**
 * Unit tests for the artifact previewers: the short preview a chat reply shows for each kind of
 * artifact other than query data.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunView, UserInfo } from '@memberjunction/core';
import { DocumentLiveBlockEngine, SlideDeckEngine, SpreadsheetEngine } from '@memberjunction/core-entities';
import { ConvertMarkdownToDocxBytes } from '@memberjunction/export-engine';
import { LoadArtifactPreview } from '../base/artifact-preview.js';
import { DescribeFileSize } from '../base/artifact-previewer.js';

interface TestType {
    ID: string;
    Name: string;
    ParentID: string | null;
    DriverClass: string | null;
    ContentType: string;
}

const state = vi.hoisted(() => ({
    types: [] as TestType[],
    artifact: null as Record<string, unknown> | null,
    version: null as Record<string, unknown> | null,
    attributes: [] as Array<{ Name: string; Value: string }>,
    attributeQueries: [] as Array<{ params: Record<string, unknown>; user: unknown }>,
    downloads: [] as Array<{ fileId: string; user: unknown }>,
    storedFiles: {} as Record<string, string>,
    pdfPages: 8,
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...orig, RunView: vi.fn(), LogError: vi.fn(), LogStatus: vi.fn() };
});

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core-entities')>();
    return {
        ...orig,
        ArtifactMetadataEngine: {
            Instance: {
                Config: async () => undefined,
                FindArtifactTypeByID: (id: string) => state.types.find((t) => t.ID === id),
            },
        },
    };
});

vi.mock('@memberjunction/aiengine', () => ({
    GetAttachmentService: () => ({
        DownloadFileContent: async (fileId: string, user: unknown) => {
            state.downloads.push({ fileId, user });
            return state.storedFiles[fileId] ?? null;
        },
    }),
}));

vi.mock('@memberjunction/document-parsing', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/document-parsing')>();
    return { ...orig, ParsePdf: async () => ({ Text: 'PDF text', Pages: state.pdfPages }) };
});

const sender = { ID: 'user-alice', Email: 'alice@example.com', Name: 'Alice' } as UserInfo;

/** A 1 x 1 pixel PNG. */
const PIXEL_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const TYPES: TestType[] = [
    { ID: 'type-md', Name: 'Markdown Document', ParentID: null, DriverClass: 'MarkdownArtifactViewerPlugin', ContentType: 'text/markdown' },
    { ID: 'type-sql', Name: 'SQL', ParentID: null, DriverClass: 'CodeArtifactViewerPlugin', ContentType: 'application/sql' },
    { ID: 'type-json', Name: 'JSON', ParentID: null, DriverClass: 'JsonArtifactViewerPlugin', ContentType: 'application/json' },
    { ID: 'type-research', Name: 'Research Content', ParentID: 'type-json', DriverClass: null, ContentType: 'application/json' },
    { ID: 'type-text', Name: 'Generic Text', ParentID: null, DriverClass: null, ContentType: 'text/*' },
    { ID: 'type-csv', Name: 'CSV', ParentID: null, DriverClass: null, ContentType: 'text/csv' },
    { ID: 'type-html', Name: 'HTML', ParentID: null, DriverClass: 'HtmlArtifactViewerPlugin', ContentType: 'text/html' },
    { ID: 'type-slides', Name: 'Presentation', ParentID: null, DriverClass: 'SlideDeckArtifactViewerPlugin', ContentType: 'application/vnd.mj.presentation+json' },
    { ID: 'type-sheet', Name: 'Excel Spreadsheet', ParentID: null, DriverClass: 'SpreadsheetArtifactViewerPlugin', ContentType: 'application/vnd.mj.spreadsheet+json' },
    { ID: 'type-word', Name: 'Word Document', ParentID: null, DriverClass: 'DocxArtifactViewerPlugin', ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
    { ID: 'type-pdf', Name: 'PDF', ParentID: null, DriverClass: 'PdfArtifactViewerPlugin', ContentType: 'application/pdf' },
    { ID: 'type-board', Name: 'Whiteboard', ParentID: null, DriverClass: 'WhiteboardArtifactViewerPlugin', ContentType: 'application/json' },
    { ID: 'type-image', Name: 'Image', ParentID: null, DriverClass: 'ImageArtifactViewerPlugin', ContentType: 'image/*' },
    { ID: 'type-svg', Name: 'SVG Image', ParentID: null, DriverClass: 'SvgArtifactViewerPlugin', ContentType: 'image/svg+xml' },
    { ID: 'type-audio', Name: 'Audio', ParentID: null, DriverClass: 'AudioArtifactViewerPlugin', ContentType: 'audio/*' },
    { ID: 'type-binary', Name: 'Generic Binary', ParentID: null, DriverClass: null, ContentType: 'application/octet-stream' },
    { ID: 'type-other', Name: 'Other', ParentID: null, DriverClass: 'OtherArtifactViewerPlugin', ContentType: 'application/x-other' },
];

/** Sets the artifact and its latest version for the next preview. */
function artifactOf(typeId: string, version: Record<string, unknown>): void {
    state.artifact = { ID: 'art-1', Name: 'Launch plan', Description: null, TypeID: typeId };
    state.version = {
        ID: 'ver-1', VersionNumber: 1, Name: null, Description: null, Content: null, Configuration: null,
        ContentMode: 'Text', FileID: null, FileName: null, MimeType: null, ContentSizeBytes: null, ...version,
    };
}

function dataUrl(mimeType: string, bytes: Uint8Array): string {
    return `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`;
}

function csvWorkbookJson(csv: string, sheetName: string): string {
    const engine = SpreadsheetEngine.Instance;
    return engine.SerializeWorkbook(engine.ImportFromCsv(csv, sheetName, 'Sales', { SkipEvaluate: true }));
}

beforeEach(() => {
    state.types = TYPES;
    state.attributes = [];
    state.attributeQueries = [];
    state.downloads = [];
    state.storedFiles = {};
    state.pdfPages = 8;
    vi.mocked(RunView).mockImplementation(() => ({
        RunViews: vi.fn(async () => [
            { Success: true, Results: state.artifact ? [state.artifact] : [] },
            { Success: true, Results: state.version ? [state.version] : [] },
        ]),
        RunView: vi.fn(async (params: Record<string, unknown>, user: unknown) => {
            state.attributeQueries.push({ params, user });
            return { Success: true, Results: state.attributes };
        }),
    }) as unknown as RunView);
});

describe('DescribeFileSize', () => {
    it('gives bytes, KB and MB with one decimal for MB', () => {
        expect(DescribeFileSize(68)).toBe('68 bytes');
        expect(DescribeFileSize(245_760)).toBe('240 KB');
        expect(DescribeFileSize(1_250_000)).toBe('1.2 MB');
    });
});

describe('text previews', () => {
    it('shows a Markdown document that is an HTML page as a picture, without the escaped line breaks and quotes', async () => {
        const escaped = '<!DOCTYPE html>\\n<html>\\n<body>\\n<table border=\\"1\\">\\n<tr><td>Monday</td><td>Team Sync</td></tr>\\n</table>\\n</body>\\n</html>';
        artifactOf('type-md', { Content: escaped });

        expect(await LoadArtifactPreview('art-1', sender)).toEqual({
            Kind: 'picture', Title: 'Launch plan', Facts: ['HTML page'],
            Picture: { Format: 'html', Html: '<!DOCTYPE html><html><body><table border="1"><tr><td>Monday</td><td>Team Sync</td></tr></table></body></html>' },
        });
    });

    it('shows the start of a Markdown document without block IDs, with a note for each live data block', async () => {
        const block = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective({
            BlockID: 'blk-tasks', Kind: 'EntityView', Mode: 'Live', EntityName: 'MJ: Tasks', Title: 'Open tasks',
        });
        const markdown = ['# Launch plan', '', '<!-- mj-block-id: blk-1 -->', 'We launch in **March**.', '', block, '', 'Next steps follow.'].join('\n');
        artifactOf('type-md', { Content: markdown });

        expect(await LoadArtifactPreview('art-1', sender)).toEqual({
            Kind: 'text',
            Title: 'Launch plan',
            Format: 'markdown',
            Language: null,
            Text: '# Launch plan\n\nWe launch in **March**.\n\n_Open tasks: open the document in MJ Explorer to see this live data._\n\nNext steps follow.',
            Note: null,
        });
    });

    it('cuts a long document at the end of a paragraph and says that it shows the start', async () => {
        const paragraph = 'This paragraph has about one hundred characters of text to fill the document for the test. ';
        artifactOf('type-md', { Content: Array.from({ length: 30 }, (_, i) => `${i + 1}. ${paragraph}`).join('\n\n') });

        const preview = await LoadArtifactPreview('art-1', sender);

        expect(preview?.Kind === 'text' && preview.Text.length).toBeLessThanOrEqual(1_500);
        expect(preview?.Kind === 'text' && preview.Text.endsWith('for the test.')).toBe(true);
        expect(preview?.Kind === 'text' && preview.Note).toBe('The start of the document.');
    });

    it('closes a code fence that the cut leaves open', async () => {
        const code = Array.from({ length: 80 }, (_, i) => `const value${i} = ${i}; // a line of code to make the block long`).join('\n\n');
        artifactOf('type-md', { Content: `Intro.\n\n\`\`\`ts\n${code}\n\`\`\`` });

        const preview = await LoadArtifactPreview('art-1', sender);

        expect(preview?.Kind === 'text' && preview.Text.match(/```/g)?.length).toBe(2);
    });

    it('shows the first 20 lines of code with the language of its artifact type', async () => {
        artifactOf('type-sql', { Content: Array.from({ length: 45 }, (_, i) => `SELECT ${i + 1};`).join('\n') });

        expect(await LoadArtifactPreview('art-1', sender)).toEqual({
            Kind: 'text',
            Title: 'Launch plan',
            Format: 'code',
            Language: 'SQL',
            Text: Array.from({ length: 20 }, (_, i) => `SELECT ${i + 1};`).join('\n'),
            Note: 'First 20 of 45 lines.',
        });
    });

    it('shows all of short code with no note', async () => {
        artifactOf('type-sql', { Content: 'SELECT 1;\nSELECT 2;\n' });

        const preview = await LoadArtifactPreview('art-1', sender);

        expect(preview).toMatchObject({ Kind: 'text', Text: 'SELECT 1;\nSELECT 2;', Note: null });
    });

    it('shows the displayMarkdown summary of agent content, read as the user', async () => {
        state.attributes = [{ Name: 'displayMarkdown', Value: JSON.stringify('## Findings\n\nAI shortens diagnosis time.') }];
        artifactOf('type-research', { Content: '{"findings":[]}' });

        expect(await LoadArtifactPreview('art-1', sender)).toEqual({
            Kind: 'text', Title: 'Launch plan', Format: 'markdown', Language: null,
            Text: '## Findings\n\nAI shortens diagnosis time.', Note: null,
        });
        expect(state.attributeQueries[0].params).toMatchObject({ EntityName: 'MJ: Artifact Version Attributes' });
        expect(String(state.attributeQueries[0].params.ExtraFilter)).toContain("ArtifactVersionID='ver-1'");
        expect(state.attributeQueries[0].user).toBe(sender);
    });

    it('shows the displayHtml report of agent content as a picture, before displayMarkdown, as MJ Explorer does', async () => {
        const html = '<!DOCTYPE html>\n<html><body><h1>AI in Staff Scheduling</h1></body></html>';
        state.attributes = [
            { Name: 'displayHtml', Value: JSON.stringify(html) },
            { Name: 'displayMarkdown', Value: 'null' },
        ];
        artifactOf('type-research', { Content: '{"findings":[]}' });

        expect(await LoadArtifactPreview('art-1', sender)).toEqual({
            Kind: 'picture', Title: 'Launch plan', Facts: ['HTML page'], Picture: { Format: 'html', Html: html },
        });

        state.attributes.push({ Name: 'displayMarkdown', Value: JSON.stringify('## Findings') });
        expect(await LoadArtifactPreview('art-1', sender)).toMatchObject({ Kind: 'picture', Picture: { Format: 'html', Html: html } });
    });

    it('shows JSON with no summary as formatted JSON code', async () => {
        artifactOf('type-json', { Content: '{"name":"Plan","steps":[1,2]}' });

        expect(await LoadArtifactPreview('art-1', sender)).toMatchObject({
            Kind: 'text', Format: 'code', Language: 'JSON',
            Text: '{\n  "name": "Plan",\n  "steps": [\n    1,\n    2\n  ]\n}',
        });
    });

    it('shows a text artifact with no viewer as plain text', async () => {
        artifactOf('type-text', { Content: 'Call the vendor *today*.' });

        expect(await LoadArtifactPreview('art-1', sender)).toMatchObject({
            Kind: 'text', Format: 'plain', Text: 'Call the vendor *today*.', Note: null,
        });
    });
});

describe('table previews', () => {
    it('shows a CSV artifact as a table, with the first row as the column names', async () => {
        artifactOf('type-csv', { Content: 'Region,Sales\nEast,10\nWest,20\n' });

        expect(await LoadArtifactPreview('art-1', sender)).toEqual({
            Kind: 'data', Title: 'Launch plan', TotalRowCount: 2, SQL: null,
            Columns: ['Region', 'Sales'], Rows: [['East', '10'], ['West', '20']], MoreTableCount: 0,
        });
    });

    it('shows the active sheet of a spreadsheet and counts the other sheets', async () => {
        artifactOf('type-sheet', { Content: csvWorkbookJson('Region,Sales\nEast,10\nWest,20', 'Sales') });

        expect(await LoadArtifactPreview('art-1', sender)).toEqual({
            Kind: 'data', Title: 'Launch plan', TotalRowCount: 2, SQL: null,
            Columns: ['Region', 'Sales'], Rows: [['East', '10'], ['West', '20']], MoreTableCount: 0, TableNoun: 'sheet',
        });
    });

    it('shows the first sheet with data when the active sheet is empty, and counts only sheets with data', async () => {
        const engine = SpreadsheetEngine.Instance;
        const workbook = engine.CreateEmptyWorkbook('Plan', ['Sheet 1', 'Top 10 AI Uses', 'Notes', 'Empty'], 3, 3);
        const [, top, notes] = workbook.Worksheets;
        engine.SetCell(workbook, top.SheetID, 'A1', { Value: 'Use' }, false);
        engine.SetCell(workbook, top.SheetID, 'A2', { Value: 'Imaging' }, false);
        engine.SetCell(workbook, notes.SheetID, 'A1', { Value: 'Draft' }, false);
        workbook.ActiveSheetID = workbook.Worksheets[0].SheetID;
        artifactOf('type-sheet', { Content: engine.SerializeWorkbook(workbook) });

        expect(await LoadArtifactPreview('art-1', sender)).toMatchObject({
            Kind: 'data', Columns: ['Use'], Rows: [['Imaging']], TotalRowCount: 1, MoreTableCount: 1, TableNoun: 'sheet',
        });
    });

    it('shows the first rows of a stored Excel file', async () => {
        const engine = SpreadsheetEngine.Instance;
        const workbook = engine.ImportFromCsv('Region,Sales\nEast,10', 'Sales', 'Sales', { SkipEvaluate: true });
        const xlsx = engine.ExportToXlsxBytes(workbook, false, { SkipEvaluate: true });
        artifactOf('type-sheet', { Content: dataUrl('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsx) });

        expect(await LoadArtifactPreview('art-1', sender)).toMatchObject({
            Kind: 'data', Columns: ['Region', 'Sales'], Rows: [['East', '10']], TotalRowCount: 1, TableNoun: 'sheet',
        });
    });
});

describe('document previews', () => {
    it('lists the slide titles of a presentation', async () => {
        const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Board Deck', 'deck-1');
        artifactOf('type-slides', { Content: SlideDeckEngine.Instance.SerializeDeckSpec(deck) });

        const titles = deck.Slides.map((slide) => slide.Title);
        expect(await LoadArtifactPreview('art-1', sender)).toEqual({
            Kind: 'summary',
            Title: 'Launch plan',
            Facts: [`${titles.length} slides`],
            Items: titles.slice(0, 10),
            Note: titles.length > 10 ? `${titles.length - 10} more slides.` : null,
        });
    });

    it('shows the first paragraphs of a Word file', async () => {
        const docx = await ConvertMarkdownToDocxBytes('# Plan\n\nFirst paragraph.\n\nSecond paragraph.', 'Plan');
        artifactOf('type-word', { Content: dataUrl('application/vnd.openxmlformats-officedocument.wordprocessingml.document', docx) });

        const preview = await LoadArtifactPreview('art-1', sender);

        expect(preview).toMatchObject({ Kind: 'text', Format: 'plain', Language: null });
        expect(preview?.Kind === 'text' && preview.Text).toContain('First paragraph.');
        expect(preview?.Kind === 'text' && preview.Text).toContain('Second paragraph.');
    });

    it('gives the page count and size of a PDF stored in MJ storage, read as the user', async () => {
        state.storedFiles['file-pdf'] = Buffer.from('%PDF-1.4').toString('base64');
        artifactOf('type-pdf', { ContentMode: 'File', FileID: 'file-pdf', FileName: 'plan.pdf', ContentSizeBytes: 1_250_000 });

        expect(await LoadArtifactPreview('art-1', sender)).toEqual({
            Kind: 'summary', Title: 'Launch plan', Facts: ['8 pages', '1.2 MB'], Items: [], Note: null,
        });
        expect(state.downloads).toEqual([{ fileId: 'file-pdf', user: sender }]);
    });

    it('counts the items and pages of a whiteboard and lists the item labels', async () => {
        const board = {
            version: 2,
            pages: [
                { name: 'Plan', items: [{ Kind: 'sticky', Text: 'Goal' }, { Kind: 'shape', Label: 'Risk' }] },
                { name: 'Notes', items: [{ Kind: 'connector' }] },
            ],
        };
        artifactOf('type-board', { Content: JSON.stringify(board) });

        expect(await LoadArtifactPreview('art-1', sender)).toEqual({
            Kind: 'summary', Title: 'Launch plan', Facts: ['3 items', '2 pages'], Items: ['Goal', 'Risk'], Note: null,
        });
    });
});

describe('picture and file previews', () => {
    it('draws an HTML artifact as a picture', async () => {
        artifactOf('type-html', { Content: '<h1>Plan</h1>' });

        expect(await LoadArtifactPreview('art-1', sender)).toEqual({
            Kind: 'picture', Title: 'Launch plan', Facts: ['HTML page'], Picture: { Format: 'html', Html: '<h1>Plan</h1>' },
        });
    });

    it('shows an image artifact as its picture', async () => {
        artifactOf('type-image', { Content: `data:image/png;base64,${PIXEL_PNG}`, MimeType: 'image/png', ContentSizeBytes: 68 });

        expect(await LoadArtifactPreview('art-1', sender)).toEqual({
            Kind: 'picture', Title: 'Launch plan', Facts: ['PNG image', '68 bytes'],
            Picture: { Format: 'image', MimeType: 'image/png', Data: PIXEL_PNG },
        });
    });

    it('shows an SVG artifact as a picture of its image', async () => {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';
        artifactOf('type-svg', { Content: svg });

        expect(await LoadArtifactPreview('art-1', sender)).toEqual({
            Kind: 'picture', Title: 'Launch plan', Facts: ['SVG image'],
            Picture: { Format: 'image', MimeType: 'image/svg+xml', Data: Buffer.from(svg).toString('base64') },
        });
    });

    it('names the type, file and size of an audio file without reading the file', async () => {
        artifactOf('type-audio', { ContentMode: 'File', FileID: 'file-audio', FileName: 'call.mp3', MimeType: 'audio/mpeg', ContentSizeBytes: 2_500_000 });

        expect(await LoadArtifactPreview('art-1', sender)).toEqual({
            Kind: 'summary', Title: 'Launch plan', Facts: ['Audio', 'call.mp3', '2.4 MB'], Items: [], Note: null,
        });
        expect(state.downloads).toEqual([]);
    });

    it('names the type and file of a binary artifact with no viewer', async () => {
        artifactOf('type-binary', { ContentMode: 'File', FileID: 'file-bin', FileName: 'model.bin' });

        expect(await LoadArtifactPreview('art-1', sender)).toMatchObject({ Kind: 'summary', Facts: ['Generic Binary', 'model.bin'] });
    });

    it('returns null for a viewer with no previewer', async () => {
        artifactOf('type-other', { Content: 'anything' });

        expect(await LoadArtifactPreview('art-1', sender)).toBeNull();
    });
});
