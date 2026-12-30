/**
 * Unit tests for artifact-files.ts — the files a user can get for an artifact, made as that user.
 */
import { inflateRawSync } from 'node:zlib';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RunView, UserInfo } from '@memberjunction/core';
import { ConversationUtility } from '@memberjunction/ai-core-plus';
import {
    BuildBlockIdentityBinding, ComputeFrozenSnapshotHash, DocumentBlockSpec, DocumentLiveBlockEngine, FrozenBlockSnapshot,
    RegisterSpreadsheetWorkerRunner, SetSpreadsheetWorkerIsolationRequired, SlideDeckEngine, SpreadsheetEngine, WorkbookSpec,
} from '@memberjunction/core-entities';
import { BuildArtifactFile, ListArtifactFileTypes } from '../base/artifact-files.js';

const state = vi.hoisted(() => ({
    types: [] as Array<{ ID: string; ParentID: string | null; DriverClass: string | null; Name: string; ContentType: string }>,
    artifact: null as Record<string, unknown> | null,
    version: null as Record<string, unknown> | null,
    refusal: null as string | null,
    queryRows: [] as Array<Record<string, unknown>>,
    queryCalls: [] as Array<{ params: Record<string, unknown>; user: unknown }>,
    versionFields: [] as string[],
    storedFile: null as string | null,
    downloads: [] as Array<{ FileID: string; User: unknown }>,
    canRead: true,
    permissionChecks: [] as Array<{ ArtifactID: string; User: unknown; Action: string }>,
    printedHtml: [] as string[],
    printedReports: [] as Array<{ Spec: { name: string }; User: unknown; Orientation: string }>,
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
                Config: vi.fn(async () => undefined),
                FindArtifactTypeByID: (id: string) => state.types.find((t) => t.ID === id),
            },
        },
        ArtifactPermissionEngine: {
            Instance: {
                CheckPermission: vi.fn(async (_provider: unknown, artifactId: string, user: unknown, action: string) => {
                    state.permissionChecks.push({ ArtifactID: artifactId, User: user, Action: action });
                    return state.canRead;
                }),
            },
        },
    };
});

vi.mock('@memberjunction/actions', () => {
    const provider = {
        RunQuery: vi.fn(async (params: Record<string, unknown>, user: unknown) => {
            state.queryCalls.push({ params, user });
            return { Success: true, Results: state.queryRows };
        }),
    };
    return {
        ActionEngineServer: {
            Instance: {
                AdhocSQLAuthorizer: {
                    Authorize: () => state.refusal,
                    ClampTimeoutSeconds: () => 30,
                },
                GetReadOnlyProvider: async () => provider,
            },
        },
    };
});

vi.mock('@memberjunction/aiengine', () => ({
    GetAttachmentService: () => ({
        DownloadFileContent: vi.fn(async (fileId: string, user: unknown) => {
            state.downloads.push({ FileID: fileId, User: user });
            return state.storedFile;
        }),
    }),
}));

vi.mock('../base/headless-pdf-printer.js', () => ({
    HeadlessPdfPrinter: {
        Instance: {
            PrintHtml: vi.fn(async (html: string) => {
                state.printedHtml.push(html);
                return new TextEncoder().encode('%PDF-html');
            }),
            PrintReport: vi.fn(async (spec: { name: string }, user: unknown, orientation: string) => {
                state.printedReports.push({ Spec: spec, User: user, Orientation: orientation });
                return new TextEncoder().encode('%PDF-report');
            }),
        },
    },
}));

const sender = { ID: 'user-alice', Name: 'Alice', Email: 'alice@example.com' } as UserInfo;

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const SQL = 'SELECT a.Name AS ActionName, COUNT(p.ID) AS ParamCount FROM __mj.vwActions a JOIN __mj.vwActionParams p ON p.ActionID = a.ID GROUP BY a.Name';

/** The text of a file, without a byte order mark. */
function fileText(data: Uint8Array): string {
    return new TextDecoder().decode(data).replace(/^﻿/, '');
}

/** True when the bytes are a ZIP archive, as .xlsx and .docx files are. */
function isZip(data: Uint8Array): boolean {
    return String.fromCharCode(data[0], data[1]) === 'PK';
}

/** The text of one entry in a ZIP archive, or `null` when the archive has no such entry. */
function zipEntryText(zip: Uint8Array, entryName: string): string | null {
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    let end = zip.byteLength - 22;
    while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) {
        end--;
    }
    let offset = view.getUint32(end + 16, true);
    for (let i = 0; i < view.getUint16(end + 10, true); i++) {
        const nameLength = view.getUint16(offset + 28, true);
        if (new TextDecoder().decode(zip.subarray(offset + 46, offset + 46 + nameLength)) === entryName) {
            const local = view.getUint32(offset + 42, true);
            const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
            const stored = zip.subarray(start, start + view.getUint32(offset + 20, true));
            return new TextDecoder().decode(view.getUint16(offset + 10, true) === 0 ? stored : inflateRawSync(stored));
        }
        offset += 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    }
    return null;
}

/** The text runs of `word/document.xml` in a .docx file. */
function wordText(docx: Uint8Array): string[] {
    const xml = zipEntryText(docx, 'word/document.xml') ?? '';
    return [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((match) => match[1]);
}

/** Makes the artifact one of the given type, with the given content in its latest version. */
function useArtifact(typeId: string, content: string, versionName: string | null = null): void {
    state.artifact = { ID: 'art-1', Name: 'Artifact name', Description: null, TypeID: typeId };
    state.version = { ID: 'ver-1', VersionNumber: 1, Name: versionName, Description: null, Content: content };
}

/** Makes the artifact a file of the given type, kept inline or in MJ storage. */
function useStoredFile(typeId: string, file: { Content: string | null; ContentMode: 'File' | 'Text'; FileID: string | null; FileName: string; MimeType: string }): void {
    state.artifact = { ID: 'art-1', Name: file.FileName, Description: null, TypeID: typeId };
    state.version = { ID: 'ver-1', VersionNumber: 1, Name: null, Description: null, ...file };
}

beforeEach(() => {
    state.types = [
        { ID: 'type-data', ParentID: null, DriverClass: 'DataArtifactViewerPlugin', Name: 'Data', ContentType: 'application/vnd.mj.data' },
        { ID: 'type-md', ParentID: null, DriverClass: 'MarkdownArtifactViewerPlugin', Name: 'Markdown Document', ContentType: 'text/markdown' },
        { ID: 'type-ts', ParentID: null, DriverClass: 'CodeArtifactViewerPlugin', Name: 'TypeScript', ContentType: 'application/typescript' },
        { ID: 'type-json', ParentID: null, DriverClass: 'JsonArtifactViewerPlugin', Name: 'JSON', ContentType: 'application/json' },
        { ID: 'type-research', ParentID: 'type-json', DriverClass: null, Name: 'Research Content', ContentType: 'application/json' },
        { ID: 'type-html', ParentID: null, DriverClass: 'HtmlArtifactViewerPlugin', Name: 'HTML', ContentType: 'text/html' },
        { ID: 'type-svg', ParentID: null, DriverClass: 'SvgArtifactViewerPlugin', Name: 'SVG Image', ContentType: 'image/svg+xml' },
        { ID: 'type-component', ParentID: null, DriverClass: 'ComponentArtifactViewerPlugin', Name: 'Component', ContentType: 'application/vnd.mj.component' },
        { ID: 'type-docx', ParentID: null, DriverClass: 'DocxArtifactViewerPlugin', Name: 'Word Document', ContentType: DOCX_MIME },
        { ID: 'type-pdf', ParentID: null, DriverClass: 'PdfArtifactViewerPlugin', Name: 'PDF', ContentType: 'application/pdf' },
        { ID: 'type-xlsx', ParentID: null, DriverClass: 'XlsxArtifactViewerPlugin', Name: 'Excel File', ContentType: XLSX_MIME },
        { ID: 'type-slides', ParentID: null, DriverClass: 'SlideDeckArtifactViewerPlugin', Name: 'Presentation', ContentType: 'application/vnd.mj.slides' },
        { ID: 'type-other', ParentID: null, DriverClass: 'OtherArtifactViewerPlugin', Name: 'Other', ContentType: 'application/vnd.mj.other' },
        { ID: 'type-sheet', ParentID: null, DriverClass: 'SpreadsheetArtifactViewerPlugin', Name: 'Excel Spreadsheet', ContentType: 'application/vnd.mj.spreadsheet' },
    ];
    useArtifact('type-data', JSON.stringify({
        title: 'Actions: more than 7 parameters',
        columns: [
            { field: 'ActionName', displayName: 'Action' },
            { field: 'ParamCount', displayName: 'Parameters' },
        ],
        rows: [{ ActionName: 'Saved 1', ParamCount: 9 }, { ActionName: 'Saved 2', ParamCount: 8 }],
        metadata: { sql: SQL, rowCount: 361 },
    }));
    state.refusal = null;
    state.queryRows = [
        { ActionName: 'HubSpot - Search Contact', ParamCount: 31 },
        { ActionName: 'Perplexity Search', ParamCount: 23 },
        { ActionName: 'Gamma, "Generate" Presentation', ParamCount: 22 },
    ];
    state.queryCalls = [];
    state.versionFields = [];
    state.storedFile = null;
    state.downloads = [];
    state.canRead = true;
    state.permissionChecks = [];
    state.printedHtml = [];
    state.printedReports = [];
    vi.mocked(RunView).mockImplementation(() => ({
        RunViews: vi.fn(async (params: Array<{ EntityName: string; Fields?: string[] }>) => {
            state.versionFields = params.find((view) => view.EntityName === 'MJ: Artifact Versions')?.Fields ?? [];
            return [
            { Success: true, Results: state.artifact ? [state.artifact] : [] },
            { Success: true, Results: state.version ? [state.version] : [] },
            ];
        }),
    }) as unknown as RunView);
});

describe('data artifacts', () => {
    it('offers Excel, CSV and JSON, in the order of the MJ Explorer Export menu', async () => {
        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([
            { Key: 'excel', Name: 'Excel' },
            { Key: 'csv', Name: 'CSV' },
            { Key: 'json', Name: 'JSON' },
        ]);
    });

    it('runs the SQL again as the user and puts every row in a CSV file with the column names', async () => {
        const file = await BuildArtifactFile('art-1', 'csv', sender);

        // One row more than the file holds shows whether the query returns more.
        expect(state.queryCalls).toEqual([{ params: { SQL, StartRow: 0, MaxRows: 100_001, TimeoutSeconds: 30 }, user: sender }]);
        expect(file?.FileName).toBe('Actions- more than 7 parameters.csv');
        expect(file?.Description).toBe('3 rows in CSV format.');
        expect(fileText(file!.Data)).toBe([
            'Action,Parameters',
            'HubSpot - Search Contact,31',
            'Perplexity Search,23',
            '"Gamma, ""Generate"" Presentation",22',
        ].join('\r\n'));
    });

    it('uses the saved rows, and says so, when the query is not allowed to run again', async () => {
        state.refusal = 'reads a view the user cannot read';

        const file = await BuildArtifactFile('art-1', 'csv', sender);

        expect(state.queryCalls).toEqual([]);
        expect(fileText(file!.Data)).toBe('Action,Parameters\r\nSaved 1,9\r\nSaved 2,8');
        expect(file?.Description).toBe('2 rows in CSV format. Could not run the query again, so the file has only the 2 saved rows.');
    });

    it('does not run the query for a user whose access is limited to one shared item', async () => {
        const guest = { ...sender, IsMagicLinkAnonymous: true } as UserInfo;

        const file = await BuildArtifactFile('art-1', 'csv', guest);

        expect(state.queryCalls).toEqual([]);
        expect(file?.Description).toContain('2 rows');
    });

    it('builds an Excel workbook with the same rows', async () => {
        const file = await BuildArtifactFile('art-1', 'excel', sender);

        expect(file?.FileName).toBe('Actions- more than 7 parameters.xlsx');
        expect(isZip(file!.Data)).toBe(true);
        expect(file?.Description).toBe('3 rows in Excel format.');
    });

    it('builds a JSON file with one object per row, keyed by column name', async () => {
        const file = await BuildArtifactFile('art-1', 'json', sender);

        expect(file?.FileName).toBe('Actions- more than 7 parameters.json');
        expect(JSON.parse(fileText(file!.Data))[0]).toEqual({ Action: 'HubSpot - Search Contact', Parameters: 31 });
    });
});

describe('Markdown documents', () => {
    const link = ConversationUtility.CreateRecordLink('MJ: Artifacts', 'Pricing Policy', { ID: 'art-9' });
    const liveBlock = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective({
        BlockID: 'blk-1', Kind: 'SavedQuery', Mode: 'Live', Title: 'Open orders', QueryName: 'Open Orders',
    });

    beforeEach(() => {
        useArtifact('type-md', ['# AI Impact on Healthcare', '', `See ${link}.`, '', liveBlock].join('\n'), 'AI Impact on Healthcare');
    });

    it('offers Word, Markdown and PDF, in the order of the MJ Explorer Export menu', async () => {
        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([
            { Key: 'docx', Name: 'Word' },
            { Key: 'md', Name: 'Markdown' },
            { Key: 'pdf', Name: 'PDF' },
        ]);
    });

    it('offers only an HTML file of a document that is a whole HTML page, as MJ Explorer does for HTML', async () => {
        useArtifact('type-md', '<!DOCTYPE html>\\n<html>\\n<body><table border=\\"1\\"><tr><td>Monday</td></tr></table></body>\\n</html>', 'Weekly Meeting Schedule');

        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([{ Key: 'html', Name: 'HTML' }]);
        const file = await BuildArtifactFile('art-1', 'html', sender);
        expect(file?.FileName).toBe('Weekly Meeting Schedule.html');
        expect(fileText(file!.Data)).toBe('<!DOCTYPE html><html><body><table border="1"><tr><td>Monday</td></tr></table></body></html>');
        expect(await BuildArtifactFile('art-1', 'docx', sender)).toBeNull();
    });

    it('prints a portrait PDF, with record links as their labels and a note where live data would be', async () => {
        const file = await BuildArtifactFile('art-1', 'pdf', sender);

        expect(file?.FileName).toBe('AI Impact on Healthcare.pdf');
        expect(fileText(file!.Data)).toBe('%PDF-html');
        const html = state.printedHtml[0];
        expect(html).toContain('size: A4 portrait');
        expect(html).toContain('Pricing Policy');
        expect(html).not.toContain('mj-record-link');
        expect(html).toContain('Open the document in MJ Explorer to see live data.');
    });

    it('builds a Word file, with record links as their labels and a note where live data would be', async () => {
        const file = await BuildArtifactFile('art-1', 'docx', sender);

        expect(file?.FileName).toBe('AI Impact on Healthcare.docx');
        expect(wordText(file!.Data)).toEqual(expect.arrayContaining([
            'AI Impact on Healthcare',
            'See Pricing Policy.',
            'Open the document in MJ Explorer to see live data.',
        ]));
    });

    it('leaves the block ID lines out of the Markdown file', async () => {
        useArtifact('type-md', ['# AI Impact on Healthcare', '', '<!-- mj-block-id: blk-c1edfbca -->', '# Impact of AI on Healthcare'].join('\n'), 'AI Impact on Healthcare');

        const file = await BuildArtifactFile('art-1', 'md', sender);

        expect(fileText(file!.Data)).toBe(['# AI Impact on Healthcare', '', '# Impact of AI on Healthcare'].join('\n'));
    });

    it('builds a Markdown file with record links as their labels', async () => {
        const file = await BuildArtifactFile('art-1', 'md', sender);

        expect(file?.FileName).toBe('AI Impact on Healthcare.md');
        expect(fileText(file!.Data)).toContain('See Pricing Policy.');
    });
});

describe('text artifacts', () => {
    it.each([
        { typeId: 'type-ts', content: 'export const A = 1;', type: { Key: 'ts', Name: 'TypeScript' }, fileName: 'Artifact name.ts' },
        { typeId: 'type-json', content: '{"a":1}', type: { Key: 'json', Name: 'JSON' }, fileName: 'Artifact name.json' },
        { typeId: 'type-research', content: '{"a":1}', type: { Key: 'json', Name: 'JSON' }, fileName: 'Artifact name.json' },
        { typeId: 'type-html', content: '<p>Hi</p>', type: { Key: 'html', Name: 'HTML' }, fileName: 'Artifact name.html' },
        { typeId: 'type-svg', content: '<svg></svg>', type: { Key: 'svg', Name: 'SVG' }, fileName: 'Artifact name.svg' },
    ])('offers the content of a $typeId artifact as a $type.Name file', async ({ typeId, content, type, fileName }) => {
        useArtifact(typeId, content);

        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([type]);
        const file = await BuildArtifactFile('art-1', type.Key, sender);
        expect(file?.FileName).toBe(fileName);
        expect(fileText(file!.Data)).toBe(content);
    });

    it('offers no file when the artifact has no content', async () => {
        useArtifact('type-ts', '   ');

        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([]);
    });
});

describe('stored files', () => {
    const wordBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);

    it('offers the Word file the agent made, with its own name and bytes', async () => {
        useStoredFile('type-docx', {
            Content: `data:${DOCX_MIME};base64,${Buffer.from(wordBytes).toString('base64')}`,
            ContentMode: 'Text',
            FileID: null,
            FileName: 'AI Impact on Healthcare.docx',
            MimeType: DOCX_MIME,
        });

        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([{ Key: 'docx', Name: 'Word' }]);
        expect(state.versionFields).toEqual(expect.arrayContaining(['ContentMode', 'FileID', 'FileName', 'MimeType']));
        const file = await BuildArtifactFile('art-1', 'docx', sender);
        expect(file?.FileName).toBe('AI Impact on Healthcare.docx');
        expect(file?.Description).toBe('The original Word file.');
        expect([...file!.Data]).toEqual([...wordBytes]);
    });

    it('offers the Excel file the agent made', async () => {
        state.storedFile = Buffer.from(wordBytes).toString('base64');
        useStoredFile('type-xlsx', { Content: null, ContentMode: 'File', FileID: 'file-3', FileName: 'Budget.xlsx', MimeType: XLSX_MIME });

        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([{ Key: 'xlsx', Name: 'Excel' }]);
        const file = await BuildArtifactFile('art-1', 'xlsx', sender);
        expect(file?.FileName).toBe('Budget.xlsx');
        expect([...file!.Data]).toEqual([...wordBytes]);
    });

    it('reads a file kept in MJ storage as the user', async () => {
        state.storedFile = Buffer.from(pdfBytes).toString('base64');
        useStoredFile('type-pdf', { Content: null, ContentMode: 'File', FileID: 'file-1', FileName: 'Q3 report.pdf', MimeType: 'application/pdf' });

        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([{ Key: 'pdf', Name: 'PDF' }]);
        const file = await BuildArtifactFile('art-1', 'pdf', sender);
        expect(state.downloads).toEqual([{ FileID: 'file-1', User: sender }]);
        expect(file?.FileName).toBe('Q3 report.pdf');
        expect([...file!.Data]).toEqual([...pdfBytes]);
    });
});

describe('spreadsheets', () => {
    const engine = SpreadsheetEngine.Instance;
    let workbook: WorkbookSpec;

    /** The ID of the workbook's sheet with this name. */
    function sheetId(name: string): string {
        return workbook.Worksheets.find((sheet) => sheet.Name === name)!.SheetID;
    }

    /** A workbook with an empty active sheet, and the given sheets, each with one value in A1. */
    function workbookWithSheets(names: string[]): WorkbookSpec {
        const result = engine.CreateEmptyWorkbook('Q3 Sales', ['Sheet 1', ...names], 3, 3);
        for (const sheet of result.Worksheets.slice(1)) {
            engine.SetCell(result, sheet.SheetID, 'A1', { Value: `${sheet.Name} value` }, false);
        }
        result.ActiveSheetID = result.Worksheets[0].SheetID;
        return result;
    }

    /** A workbook with a formula on its active sheet and a second sheet. */
    function salesWorkbook(): WorkbookSpec {
        const workbook = engine.CreateEmptyWorkbook('Q3 Sales', ['Totals', 'Notes'], 3, 3);
        const totals = workbook.Worksheets[0].SheetID;
        engine.SetCell(workbook, totals, 'A1', { Value: 'Region' }, false);
        engine.SetCell(workbook, totals, 'B1', { Value: 'Sales' }, false);
        engine.SetCell(workbook, totals, 'A2', { Value: 'East' }, false);
        engine.SetCell(workbook, totals, 'B2', { Value: 100 }, false);
        engine.SetCell(workbook, totals, 'A3', { Value: 'West' }, false);
        engine.SetCell(workbook, totals, 'B3', { Formula: '=B2*2' }, false);
        engine.SetCell(workbook, workbook.Worksheets[1].SheetID, 'A1', { Value: 'Draft' }, false);
        workbook.ActiveSheetID = totals;
        return workbook;
    }

    /** Runs the work as the server's spreadsheet worker does, where the engine may evaluate formulas. */
    function inWorker<T>(work: () => T): T {
        SetSpreadsheetWorkerIsolationRequired(false);
        try {
            return work();
        } finally {
            SetSpreadsheetWorkerIsolationRequired(true);
        }
    }

    beforeEach(() => {
        SetSpreadsheetWorkerIsolationRequired(true);
        RegisterSpreadsheetWorkerRunner({
            EvaluateWorkbook: async (workbook) => inWorker(() => {
                engine.EvaluateWorkbook(workbook);
                return { Workbook: workbook, EvaluatedFormulaCount: 1 };
            }),
            ImportFromXlsxBytes: async (bytes, configuration, options) => inWorker(() => engine.ImportFromXlsxBytes(bytes, configuration, options)),
            PatchXlsxBytes: async (bytes, workbook) => inWorker(() => engine.PatchXlsxBytes(bytes, workbook)),
        });
        workbook = salesWorkbook();
        useArtifact('type-sheet', JSON.stringify(workbook), 'Q3 Sales');
    });

    afterEach(() => {
        SetSpreadsheetWorkerIsolationRequired(false);
        RegisterSpreadsheetWorkerRunner(null);
    });

    it('offers Excel, then a CSV file for each sheet with data, in tab order', async () => {
        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([
            { Key: 'xlsx', Name: 'Excel' },
            { Key: `csv:${sheetId('Totals')}`, Name: 'Totals CSV' },
            { Key: `csv:${sheetId('Notes')}`, Name: 'Notes CSV' },
        ]);
        expect(state.versionFields).toEqual(expect.arrayContaining(['Configuration']));
    });

    it('offers one CSV file of the only sheet with data, also when the active sheet is empty', async () => {
        workbook = workbookWithSheets(['Top 10 AI Uses']);
        useArtifact('type-sheet', JSON.stringify(workbook), 'Q3 Sales');

        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([{ Key: 'xlsx', Name: 'Excel' }, { Key: 'csv', Name: 'CSV' }]);
        const file = await BuildArtifactFile('art-1', 'csv', sender);
        expect(file?.FileName).toBe('Q3 Sales.csv');
        expect(fileText(file!.Data).trim()).toBe('Top 10 AI Uses value');
    });

    it('offers CSV files for the first four sheets with data only', async () => {
        workbook = workbookWithSheets(['A', 'B', 'C', 'D', 'E']);
        useArtifact('type-sheet', JSON.stringify(workbook), 'Q3 Sales');

        const names = (await ListArtifactFileTypes('art-1', sender)).map((type) => type.Name);
        expect(names).toEqual(['Excel', 'A CSV', 'B CSV', 'C CSV', 'D CSV']);
    });

    it('offers only Excel when no sheet has data', async () => {
        workbook = engine.CreateEmptyWorkbook('Q3 Sales', ['Sheet 1'], 3, 3);
        useArtifact('type-sheet', JSON.stringify(workbook), 'Q3 Sales');

        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([{ Key: 'xlsx', Name: 'Excel' }]);
    });

    it('builds an Excel workbook with every sheet and its formulas', async () => {
        const file = await BuildArtifactFile('art-1', 'xlsx', sender);

        expect(file?.FileName).toBe('Q3 Sales.xlsx');
        expect(isZip(file!.Data)).toBe(true);
        const sheets = [...(zipEntryText(file!.Data, 'xl/workbook.xml') ?? '').matchAll(/<sheet [^>]*name="([^"]*)"/g)].map((m) => m[1]);
        expect(sheets).toEqual(expect.arrayContaining(['Totals', 'Notes']));
        expect(zipEntryText(file!.Data, 'xl/worksheets/sheet1.xml')).toContain('<f>B2*2</f>');
    });

    it('builds the CSV file of the chosen sheet with the computed values, named after the sheet', async () => {
        const totals = await BuildArtifactFile('art-1', `csv:${sheetId('Totals')}`, sender);
        const notes = await BuildArtifactFile('art-1', `csv:${sheetId('Notes')}`, sender);

        expect(totals?.FileName).toBe('Q3 Sales - Totals.csv');
        expect(fileText(totals!.Data).split(/\r?\n/).filter((line) => line !== '')).toEqual(['Region,Sales', 'East,100', 'West,200']);
        expect(notes?.FileName).toBe('Q3 Sales - Notes.csv');
        expect(fileText(notes!.Data).trim()).toBe('Draft');
    });

    it('reads a workbook kept as an Excel file in MJ storage as the user', async () => {
        const xlsx = inWorker(() => engine.ExportToXlsxBytes(salesWorkbook(), true));
        state.storedFile = Buffer.from(xlsx).toString('base64');
        useStoredFile('type-sheet', {
            Content: null, ContentMode: 'File', FileID: 'file-2', FileName: 'Q3 Sales.xlsx',
            MimeType: XLSX_MIME,
        });

        const totalsCsv = (await ListArtifactFileTypes('art-1', sender)).find((type) => type.Name === 'Totals CSV');
        const file = await BuildArtifactFile('art-1', totalsCsv!.Key, sender);
        expect(state.downloads[0]).toEqual({ FileID: 'file-2', User: sender });
        expect(fileText(file!.Data)).toContain('West,200');
    });
});

describe('presentations', () => {
    const liveBlock: DocumentBlockSpec = { BlockID: 'blk-live', Kind: 'EntityView', Mode: 'Live', Title: 'Open Opportunities', EntityName: 'Opportunities' };

    beforeEach(() => {
        const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Q3 Review', 'deck-1');
        deck.Slides[2] = {
            ...deck.Slides[2],
            Regions: [{ RegionID: 'live', Label: 'Open Opportunities', Kind: 'mj-block', MarkdownContent: '', BlockSpec: liveBlock }],
        };
        useArtifact('type-slides', JSON.stringify(deck), 'Q3 Review');
    });

    it('M03 embeds photos from approved origins and reports omitted assets in the attachment', async () => {
        const deck = SlideDeckEngine.Instance.CreateDefaultDeck();
        deck.Slides = [SlideDeckEngine.Instance.CreateSlide('FullBleedImage')];
        deck.Slides[0].Regions[0].ImageUrl = 'https://cdn.example/photo';
        deck.Theme.LogoVariants = { ForLightSurface: 'https://other.example/logo' };
        useArtifact('type-slides', JSON.stringify(deck), 'Report');
        const png = Uint8Array.from(Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));
        const load = vi.fn(async () => new Response(png));
        vi.stubEnv('MJ_SLIDES_ASSET_ORIGINS', 'https://cdn.example');
        vi.stubGlobal('fetch', load);
        try {
            const file = await BuildArtifactFile('art-1', 'pptx', sender);
            expect(load).toHaveBeenCalledTimes(1);
            expect(zipEntryText(file!.Data, 'ppt/slides/slide1.xml')).toContain('<p:pic>');
            expect(file?.Description).toContain('logo');
        } finally {
            vi.unstubAllEnvs();
            vi.unstubAllGlobals();
        }
    });

    it('offers PowerPoint and PDF, in the order of the MJ Explorer Export menu', async () => {
        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([
            { Key: 'pptx', Name: 'PowerPoint' },
            { Key: 'pdf', Name: 'PDF' },
        ]);
    });

    it('builds a PowerPoint file with every slide and a note where live data would be', async () => {
        const file = await BuildArtifactFile('art-1', 'pptx', sender);

        expect(file?.FileName).toBe('Q3 Review.pptx');
        expect(isZip(file!.Data)).toBe(true);
        expect(zipEntryText(file!.Data, 'ppt/slides/slide1.xml')).toContain('Q3 Review');
        expect(zipEntryText(file!.Data, 'ppt/slides/slide3.xml')).toContain('Open the presentation in MJ Explorer to see live data.');
    });

    it('prints a PDF of the slides, with a note where live data would be', async () => {
        const file = await BuildArtifactFile('art-1', 'pdf', sender);

        expect(file?.FileName).toBe('Q3 Review.pdf');
        expect(fileText(file!.Data)).toBe('%PDF-html');
        expect(state.printedHtml[0]).toContain('Q3 Review');
        expect(state.printedHtml[0]).toContain('Open the presentation in MJ Explorer to see live data.');
    });

    it('includes saved rows from a signed frozen entity block in the PowerPoint file', async () => {
        vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', 'test-hmac-secret-at-least-32-bytes-long-012345');
        try {
            const membersEntity = {
                Name: 'Members',
                Fields: [{ Name: 'Name', DisplayName: 'Member Name', GetUserPermissions: () => ({ CanRead: true }) }],
                GetUserPermisions: () => ({ CanRead: true }),
                GetUserPermissions: () => ({ CanRead: true }),
            };
            const userWithProvider = {
                ...sender,
                UserRoles: [{ Role: 'UI', RoleID: 'role-ui' }],
                OwningProvider: {
                    Entities: [membersEntity],
                    EntityByName: (name: string) => (name === 'Members' ? membersEntity : undefined),
                },
            } as unknown as UserInfo;
            const blockBase: DocumentBlockSpec = {
                BlockID: 'blk-frozen',
                Kind: 'EntityView',
                Mode: 'Frozen',
                Title: 'Members Snapshot',
                EntityName: 'Members',
            };
            const snapBase: FrozenBlockSnapshot = {
                FrozenAt: '2026-12-01T00:00:00.000Z',
                FrozenByUserID: sender.ID,
                FrozenByUserName: sender.Name,
                EntityName: 'Members',
                Columns: [{ Name: 'Name', DisplayName: 'Member Name', Type: 'nvarchar' }],
                Rows: [{ Name: 'Frozen Member Alice' }],
                TotalRowCount: 1,
                SecurityWarningAcknowledged: true,
                Binding: BuildBlockIdentityBinding(blockBase, 'art-1'),
            };
            const frozenBlock: DocumentBlockSpec = {
                ...blockBase,
                FrozenSnapshot: { ...snapBase, SnapshotContentHash: ComputeFrozenSnapshotHash(snapBase) },
            };
            const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Q3 Review', 'deck-1');
            deck.Slides[2] = {
                ...deck.Slides[2],
                Regions: [{ RegionID: 'frozen', Label: 'Members Snapshot', Kind: 'mj-block', MarkdownContent: '', BlockSpec: frozenBlock }],
            };
            useArtifact('type-slides', JSON.stringify(deck), 'Q3 Review');

            const file = await BuildArtifactFile('art-1', 'pptx', userWithProvider);
            const slide3 = zipEntryText(file!.Data, 'ppt/slides/slide3.xml') ?? '';
            expect(slide3).toContain('Frozen Member Alice');
            expect(slide3).not.toContain('Frozen snapshot restricted');
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('projects frozen entity snapshots for restricted viewers across Word, Markdown, document PDF, and presentation PDF', async () => {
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
        const restrictedUser = {
            ...sender,
            UserRoles: [{ Role: 'UI', RoleID: 'role-ui' }],
            OwningProvider: {
                Entities: [membersEntity],
                EntityByName: (name: string) => (name === 'Members' ? membersEntity : undefined),
            },
        } as unknown as UserInfo;
        const frozenBlock: DocumentBlockSpec = {
            BlockID: 'blk-fls-chat',
            Kind: 'EntityView',
            Mode: 'Frozen',
            Title: 'Members Snapshot',
            EntityName: 'Members',
            FrozenSnapshot: {
                FrozenAt: '2026-12-01T00:00:00.000Z',
                FrozenByUserID: sender.ID,
                FrozenByUserName: sender.Name,
                EntityName: 'Members',
                Columns: [
                    { Name: 'Name', DisplayName: 'Member Name', Type: 'nvarchar' },
                    { Name: 'SecretCode', DisplayName: 'Secret Code', Type: 'nvarchar' },
                ],
                Rows: [{ Name: 'Visible Alice', SecretCode: 'TOP-SECRET-99' }],
                TotalRowCount: 1,
                SecurityWarningAcknowledged: true,
            },
        };

        const unsignedMarkdownDoc = ['# Members', '', DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(frozenBlock)].join('\n');
        // Both Docs and Slides hosts require a bound HMAC signature before projecting even readable fields.
        useArtifact('type-md', unsignedMarkdownDoc, 'Members Doc');

        const unsignedDocx = await BuildArtifactFile('art-1', 'docx', restrictedUser);
        const unsignedDocxXml = zipEntryText(unsignedDocx!.Data, 'word/document.xml') ?? '';
        expect(unsignedDocxXml).not.toContain('Visible Alice');
        expect(unsignedDocxXml).not.toContain('TOP-SECRET-99');

        const unsignedMd = await BuildArtifactFile('art-1', 'md', restrictedUser);
        const unsignedMdText = fileText(unsignedMd!.Data);
        expect(unsignedMdText).not.toContain('Visible Alice');
        expect(unsignedMdText).not.toContain('TOP-SECRET-99');

        state.printedHtml.length = 0;
        await BuildArtifactFile('art-1', 'pdf', restrictedUser);
        expect(state.printedHtml[0]).not.toContain('Visible Alice');
        expect(state.printedHtml[0]).not.toContain('TOP-SECRET-99');

        const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Q3 Review', 'deck-1');
        deck.Slides[2] = {
            ...deck.Slides[2],
            Regions: [{ RegionID: 'frozen', Label: 'Members Snapshot', Kind: 'mj-block', MarkdownContent: '', BlockSpec: frozenBlock }],
        };
        useArtifact('type-slides', JSON.stringify(deck), 'Q3 Review');
        state.printedHtml.length = 0;
        await BuildArtifactFile('art-1', 'pdf', restrictedUser);
        expect(state.printedHtml[0]).not.toContain('Visible Alice');
        expect(state.printedHtml[0]).not.toContain('TOP-SECRET-99');

        vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', 'test-hmac-secret-at-least-32-bytes-long-012345');
        try {
            const snapshot = { ...frozenBlock.FrozenSnapshot!, Binding: BuildBlockIdentityBinding(frozenBlock, 'art-1') };
            frozenBlock.FrozenSnapshot = { ...snapshot, SnapshotContentHash: ComputeFrozenSnapshotHash(snapshot) };

            const signedMarkdownDoc = ['# Members', '', DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(frozenBlock)].join('\n');
            useArtifact('type-md', signedMarkdownDoc, 'Members Doc');

            const docxFile = await BuildArtifactFile('art-1', 'docx', restrictedUser);
            const docxXml = zipEntryText(docxFile!.Data, 'word/document.xml') ?? '';
            expect(docxXml).toContain('Visible Alice');
            expect(docxXml).not.toContain('TOP-SECRET-99');

            const mdFile = await BuildArtifactFile('art-1', 'md', restrictedUser);
            const mdText = fileText(mdFile!.Data);
            expect(mdText).toContain('Visible Alice');
            expect(mdText).not.toContain('TOP-SECRET-99');

            state.printedHtml.length = 0;
            await BuildArtifactFile('art-1', 'pdf', restrictedUser);
            expect(state.printedHtml[0]).toContain('Visible Alice');
            expect(state.printedHtml[0]).not.toContain('TOP-SECRET-99');

            useArtifact('type-slides', JSON.stringify(deck), 'Q3 Review');
            state.printedHtml.length = 0;
            await BuildArtifactFile('art-1', 'pdf', restrictedUser);
            expect(state.printedHtml[0]).toContain('Visible Alice');
            expect(state.printedHtml[0]).not.toContain('TOP-SECRET-99');
            const pptx = await BuildArtifactFile('art-1', 'pptx', restrictedUser);
            const xml = zipEntryText(pptx!.Data, 'ppt/slides/slide3.xml');
            expect(xml).toContain('Visible Alice');
            expect(xml).not.toContain('TOP-SECRET-99');
        } finally {
            vi.unstubAllEnvs();
        }
    });
});

describe('reports', () => {
    const spec = { name: 'SalesByRegion', title: 'Sales by Region', code: 'function SalesByRegion() {}' };

    beforeEach(() => {
        useArtifact('type-component', JSON.stringify(spec), 'v1');
    });

    it('offers a PDF, as the MJ Explorer Export menu does', async () => {
        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([{ Key: 'pdf', Name: 'PDF' }]);
    });

    it('offers no file for a report that has only its requirements and mockup, because it has no code to run', async () => {
        const mockupOnly = { name: 'SalesByRegion', title: 'Sales by Region', functionalRequirements: '## Mockup\n<div>Sales</div>' };
        useArtifact('type-component', JSON.stringify(mockupOnly), 'v1');

        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([]);
        expect(await BuildArtifactFile('art-1', 'pdf', sender)).toBeNull();
        expect(state.printedReports).toEqual([]);
    });

    it('offers a PDF for a report kept in a component registry', async () => {
        const reference = { name: 'SalesByRegion', title: 'Sales by Region', location: 'registry', registry: 'Skip', namespace: 'skip/reports' };
        useArtifact('type-component', JSON.stringify(reference), 'v1');

        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([{ Key: 'pdf', Name: 'PDF' }]);
    });

    it('prints the report as the user on landscape pages, named by its title', async () => {
        const file = await BuildArtifactFile('art-1', 'pdf', sender);

        expect(file?.FileName).toBe('Sales by Region.pdf');
        expect(fileText(file!.Data)).toBe('%PDF-report');
        expect(state.printedReports).toEqual([{ Spec: expect.objectContaining({ name: 'SalesByRegion' }), User: sender, Orientation: 'landscape' }]);
    });
});

describe('artifact read access', () => {
    it('offers and makes no file of an artifact the user may not read', async () => {
        state.canRead = false;

        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([]);
        expect(await BuildArtifactFile('art-1', 'csv', sender)).toBeNull();
        expect(state.permissionChecks).toContainEqual({ ArtifactID: 'art-1', User: sender, Action: 'Read' });
        expect(state.queryCalls).toEqual([]);
    });
});

describe('artifacts without a file exporter', () => {
    it('offers no file and builds none', async () => {
        useArtifact('type-other', '{"name":"Report"}');

        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([]);
        expect(await BuildArtifactFile('art-1', 'pdf', sender)).toBeNull();
    });

    it('builds no file for a type the artifact does not offer', async () => {
        expect(await BuildArtifactFile('art-1', 'docx', sender)).toBeNull();
    });
});
