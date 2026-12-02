/**
 * Unit tests for artifact-csv.ts — the CSV file of all rows of a data artifact.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunView, UserInfo } from '@memberjunction/core';
import { BuildDataArtifactCsv } from '../base/artifact-csv.js';

const state = vi.hoisted(() => ({
    types: [] as Array<{ ID: string; ParentID: string | null; DriverClass: string | null }>,
    artifact: null as Record<string, unknown> | null,
    version: null as Record<string, unknown> | null,
    refusal: null as string | null,
    queryRows: [] as Array<Record<string, unknown>>,
    queryCalls: [] as Array<{ params: Record<string, unknown>; user: unknown }>,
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

const sender = { ID: 'user-alice', Email: 'alice@example.com' } as UserInfo;

const SQL = 'SELECT a.Name AS ActionName, COUNT(p.ID) AS ParamCount FROM __mj.vwActions a JOIN __mj.vwActionParams p ON p.ActionID = a.ID GROUP BY a.Name';

/** The text of a CSV file, without the byte order mark. */
function csvText(data: Uint8Array): string {
    return new TextDecoder().decode(data).replace(/^﻿/, '');
}

beforeEach(() => {
    state.types = [
        { ID: 'type-data', ParentID: null, DriverClass: 'DataArtifactViewerPlugin' },
        { ID: 'type-pdf', ParentID: null, DriverClass: 'PdfArtifactViewerPlugin' },
    ];
    state.artifact = { ID: 'art-1', Name: 'Artifact name', Description: null, TypeID: 'type-data' };
    state.version = {
        ID: 'ver-1', VersionNumber: 1, Name: null, Description: null,
        Content: JSON.stringify({
            title: 'Actions: more than 7 parameters',
            columns: [
                { field: 'ActionName', displayName: 'Action' },
                { field: 'ParamCount', displayName: 'Parameters' },
            ],
            rows: [{ ActionName: 'Saved 1', ParamCount: 9 }, { ActionName: 'Saved 2', ParamCount: 8 }],
            metadata: { sql: SQL, rowCount: 361 },
        }),
    };
    state.refusal = null;
    state.queryRows = [
        { ActionName: 'HubSpot - Search Contact', ParamCount: 31 },
        { ActionName: 'Perplexity Search', ParamCount: 23 },
        { ActionName: 'Gamma, "Generate" Presentation', ParamCount: 22 },
    ];
    state.queryCalls = [];
    vi.mocked(RunView).mockImplementation(() => ({
        RunViews: vi.fn(async () => [
            { Success: true, Results: state.artifact ? [state.artifact] : [] },
            { Success: true, Results: state.version ? [state.version] : [] },
        ]),
    }) as unknown as RunView);
});

describe('BuildDataArtifactCsv', () => {
    it('runs the SQL again as the user and puts every row in a CSV file with the column names', async () => {
        const file = await BuildDataArtifactCsv('art-1', sender, 100_000);

        // One row more than the file holds shows whether the query returns more.
        expect(state.queryCalls).toEqual([{ params: { SQL, StartRow: 0, MaxRows: 100_001, TimeoutSeconds: 30 }, user: sender }]);
        expect(file?.FileName).toBe('Actions- more than 7 parameters.csv');
        expect(file?.RowCount).toBe(3);
        expect(file?.Note).toBeNull();
        expect(csvText(file!.Data)).toBe([
            'Action,Parameters',
            'HubSpot - Search Contact,31',
            'Perplexity Search,23',
            '"Gamma, ""Generate"" Presentation",22',
        ].join('\r\n'));
    });

    it('uses the saved rows, and says so, when the query is not allowed to run again', async () => {
        state.refusal = 'reads a view the user cannot read';

        const file = await BuildDataArtifactCsv('art-1', sender, 100_000);

        expect(state.queryCalls).toEqual([]);
        expect(csvText(file!.Data)).toBe('Action,Parameters\r\nSaved 1,9\r\nSaved 2,8');
        expect(file?.Note).toBe('Could not run the query again, so the file has only the 2 saved rows.');
    });

    it('does not run the query for a user whose access is limited to one shared item', async () => {
        const guest = { ...sender, IsMagicLinkAnonymous: true } as UserInfo;

        const file = await BuildDataArtifactCsv('art-1', guest, 100_000);

        expect(state.queryCalls).toEqual([]);
        expect(file?.RowCount).toBe(2);
    });

    it('says when the query returns more rows than the file can hold', async () => {
        const file = await BuildDataArtifactCsv('art-1', sender, 2);

        expect(file?.RowCount).toBe(2);
        expect(csvText(file!.Data).split('\r\n')).toHaveLength(3);
        expect(file?.Note).toBe('The file has the first 2 rows. The query returns more.');
    });

    it('returns null for an artifact that MJ Explorer does not show as data', async () => {
        state.artifact!.TypeID = 'type-pdf';

        expect(await BuildDataArtifactCsv('art-1', sender, 100_000)).toBeNull();
    });
});
