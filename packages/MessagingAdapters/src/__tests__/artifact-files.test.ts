/**
 * Unit tests for artifact-files.ts — the files a user can get for an artifact, made as that user.
 */
import { inflateRawSync } from 'node:zlib';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunView, UserInfo } from '@memberjunction/core';
import { ConversationUtility } from '@memberjunction/ai-core-plus';
import { DocumentLiveBlockEngine } from '@memberjunction/core-entities';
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

const sender = { ID: 'user-alice', Email: 'alice@example.com' } as UserInfo;

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const SQL = 'SELECT a.Name AS ActionName, COUNT(p.ID) AS ParamCount FROM __mj.vwActions a JOIN __mj.vwActionParams p ON p.ActionID = a.ID GROUP BY a.Name';

/** The text of a file, without a byte order mark. */
function fileText(data: Uint8Array): string {
    return new TextDecoder().decode(data).replace(/^﻿/, '');
}

/** True when the bytes are a ZIP archive, as .xlsx and .docx files are. */
function isZip(data: Uint8Array): boolean {
    return String.fromCharCode(data[0], data[1]) === 'PK';
}

/** The text runs of `word/document.xml` in a .docx file. */
function wordText(docx: Uint8Array): string[] {
    const view = new DataView(docx.buffer, docx.byteOffset, docx.byteLength);
    let end = docx.byteLength - 22;
    while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) {
        end--;
    }
    let offset = view.getUint32(end + 16, true);
    for (let i = 0; i < view.getUint16(end + 10, true); i++) {
        const nameLength = view.getUint16(offset + 28, true);
        if (new TextDecoder().decode(docx.subarray(offset + 46, offset + 46 + nameLength)) === 'word/document.xml') {
            const local = view.getUint32(offset + 42, true);
            const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
            const xml = new TextDecoder().decode(inflateRawSync(docx.subarray(start, start + view.getUint32(offset + 20, true))));
            return [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((match) => match[1]);
        }
        offset += 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    }
    return [];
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

    it('offers Word and Markdown', async () => {
        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([
            { Key: 'docx', Name: 'Word' },
            { Key: 'md', Name: 'Markdown' },
        ]);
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
        useArtifact('type-component', '{"name":"Report"}');

        expect(await ListArtifactFileTypes('art-1', sender)).toEqual([]);
        expect(await BuildArtifactFile('art-1', 'pdf', sender)).toBeNull();
    });

    it('builds no file for a type the artifact does not offer', async () => {
        expect(await BuildArtifactFile('art-1', 'docx', sender)).toBeNull();
    });
});
