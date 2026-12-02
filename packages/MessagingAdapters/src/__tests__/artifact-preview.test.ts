/**
 * Unit tests for artifact-preview.ts — the short preview of an artifact that a chat reply shows.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunView, UserInfo } from '@memberjunction/core';
import { LoadArtifactPreview } from '../base/artifact-preview.js';

const state = vi.hoisted(() => ({
    types: [] as Array<{ ID: string; ParentID: string | null; DriverClass: string | null }>,
    artifact: null as Record<string, unknown> | null,
    version: null as Record<string, unknown> | null,
    runViewsCalls: [] as Array<{ params: Array<Record<string, unknown>>; user: unknown }>,
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...orig, RunView: vi.fn(), LogError: vi.fn(), LogStatus: vi.fn() };
});

vi.mock('@memberjunction/core-entities', () => ({
    ArtifactMetadataEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            FindArtifactTypeByID: (id: string) => state.types.find((t) => t.ID === id),
        },
    },
}));

const sender = { ID: 'user-alice', Email: 'alice@example.com' } as UserInfo;

const SQL = 'SELECT a.Name AS ActionName, COUNT(p.ID) AS ParamCount\nFROM __mj.vwActions a\nJOIN __mj.vwActionParams p ON p.ActionID = a.ID\nGROUP BY a.Name';

/** Query Builder's artifact content: sample rows, the total row count and the SQL. */
function queryBuilderContent(sampleRows: number): Record<string, unknown> {
    return {
        source: 'query',
        title: 'Actions with more than 7 parameters',
        plan: 'Count the parameters of each action.',
        columns: [
            { field: 'ActionName', displayName: 'Action', sqlBaseType: 'nvarchar' },
            { field: 'ParamCount', displayName: 'Parameters', sqlBaseType: 'int' },
        ],
        rows: Array.from({ length: sampleRows }, (_, i) => ({ ActionName: `Action ${i + 1}`, ParamCount: 40 - i })),
        metadata: { sql: SQL, rowCount: 361, executionTimeMs: 39 },
    };
}

beforeEach(() => {
    state.types = [
        { ID: 'type-data', ParentID: null, DriverClass: 'DataArtifactViewerPlugin' },
        { ID: 'type-pdf', ParentID: null, DriverClass: 'PdfArtifactViewerPlugin' },
    ];
    state.artifact = { ID: 'art-1', Name: 'Artifact name', Description: null, TypeID: 'type-data' };
    state.version = { ID: 'ver-1', VersionNumber: 1, Name: null, Description: null, Content: JSON.stringify(queryBuilderContent(30)) };
    state.runViewsCalls = [];
    vi.mocked(RunView).mockImplementation(() => ({
        RunViews: vi.fn(async (params: Array<Record<string, unknown>>, user: unknown) => {
            state.runViewsCalls.push({ params, user });
            return [
                { Success: true, Results: state.artifact ? [state.artifact] : [] },
                { Success: true, Results: state.version ? [state.version] : [] },
            ];
        }),
    }) as unknown as RunView);
});

describe('LoadArtifactPreview', () => {
    it('previews a data artifact: title, total rows, SQL, column names and the first 25 rows', async () => {
        const preview = await LoadArtifactPreview('art-1', sender);

        expect(preview).toEqual({
            Kind: 'data',
            Title: 'Actions with more than 7 parameters',
            TotalRowCount: 361,
            SQL,
            Columns: ['Action', 'Parameters'],
            Rows: Array.from({ length: 25 }, (_, i) => [`Action ${i + 1}`, String(40 - i)]),
            MoreTableCount: 0,
        });
        expect(state.runViewsCalls[0].user).toBe(sender);
    });

    it('shows each value as one line of text', async () => {
        const longText = 'x'.repeat(300);
        state.version!.Content = JSON.stringify({
            columns: [{ field: 'A' }, { field: 'B' }, { field: 'C' }, { field: 'D' }, { field: 'E' }],
            rows: [{ A: null, B: true, C: { level: 2 }, D: 'line one\nline two', E: longText }],
        });

        const preview = await LoadArtifactPreview('art-1', sender);

        expect(preview?.Columns).toEqual(['A', 'B', 'C', 'D', 'E']);
        const [nullValue, boolValue, objectValue, multiLine, longValue] = preview!.Rows[0];
        expect([nullValue, boolValue, objectValue, multiLine]).toEqual(['', 'true', '{"level":2}', 'line one line two']);
        expect(longValue.length).toBeLessThan(longText.length);
        expect(longValue.endsWith('…')).toBe(true);
    });

    it('keeps the column order of the query, also for columns that hold only IDs', async () => {
        const actionId = '8AC7433E-F36B-1410-8DB6-00021F8B792E';
        state.version!.Content = JSON.stringify({
            columns: [
                { field: 'ActionID', displayName: 'Action ID' },
                { field: 'ActionName', displayName: 'Action Name' },
                { field: 'ParamCount', displayName: 'Parameters' },
            ],
            rows: [
                { ActionID: actionId, ActionName: 'HubSpot - Search Contact', ParamCount: 31 },
                { ActionID: null, ActionName: 'HubSpot - Get Contact', ParamCount: 28 },
            ],
        });

        const preview = await LoadArtifactPreview('art-1', sender);

        expect(preview?.Columns).toEqual(['Action ID', 'Action Name', 'Parameters']);
        expect(preview?.Rows).toEqual([
            [actionId, 'HubSpot - Search Contact', '31'],
            ['', 'HubSpot - Get Contact', '28'],
        ]);
    });

    it('previews the first table of an artifact with many tables and counts the others', async () => {
        state.version!.Content = JSON.stringify({
            title: 'Sales',
            tables: [
                { name: 'byRegion', columns: [{ field: 'Region' }], rows: [{ Region: 'West' }], metadata: { rowCount: 1 } },
                { name: 'byMonth', columns: [{ field: 'Month' }], rows: [{ Month: 'May' }] },
                { name: 'byRep', columns: [{ field: 'Rep' }], rows: [{ Rep: 'Ann' }] },
            ],
        });

        const preview = await LoadArtifactPreview('art-1', sender);

        expect(preview).toMatchObject({ Title: 'Sales', Columns: ['Region'], Rows: [['West']], SQL: null, MoreTableCount: 2 });
    });

    it('returns null for an artifact that MJ Explorer does not show as data', async () => {
        state.artifact!.TypeID = 'type-pdf';

        expect(await LoadArtifactPreview('art-1', sender)).toBeNull();
    });
});
