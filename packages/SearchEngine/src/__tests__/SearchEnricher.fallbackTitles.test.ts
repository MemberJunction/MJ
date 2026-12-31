import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { SearchResultItem } from '../generic/search.types';

const { mockRunViewFn } = vi.hoisted(() => ({
    mockRunViewFn: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        RunView: vi.fn().mockImplementation(function (this: { RunView: typeof mockRunViewFn }) {
            this.RunView = mockRunViewFn;
        }),
    };
});

import { SearchEnricher } from '../generic/SearchEnricher';

const USER_A = { ID: 'user-a', Email: 'a@acme.test' } as UserInfo;
const USER_B = { ID: 'user-b', Email: 'b@acme.test' } as UserInfo;

function makePlaceholderResult(overrides: Partial<SearchResultItem> & { EntityName: string; RecordID: string }): SearchResultItem {
    const placeholder = `${overrides.EntityName} Record`;
    return {
        ID: overrides.ID ?? overrides.RecordID,
        EntityName: overrides.EntityName,
        RecordID: overrides.RecordID,
        SourceType: overrides.SourceType ?? 'vector',
        ResultType: overrides.ResultType ?? 'entity-record',
        Title: overrides.Title ?? placeholder,
        RecordName: overrides.RecordName ?? placeholder,
        Snippet: overrides.Snippet ?? 'Matched from index "Default" with score 0.8500',
        Score: overrides.Score ?? 0.9,
        ScoreBreakdown: overrides.ScoreBreakdown ?? { Vector: 0.9 },
        Tags: [],
        MatchedAt: new Date('2026-01-01'),
    };
}

describe('SearchEnricher — nameless entity title & snippet fallback hydration', () => {
    let enricher: SearchEnricher;
    let getEntityRecordNamesSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.clearAllMocks();
        getEntityRecordNamesSpy = vi.fn(async () => [{ Success: true, RecordName: '' }]);
        enricher = new SearchEnricher();
        enricher.Provider = {
            EntityByName: (name: string) => {
                if (name === 'MJ_BizApps_Collaboration: Space Items') {
                    return {
                        ID: 'ent-space-items',
                        Name: name,
                        DisplayName: 'Space Items',
                        Icon: 'fa-solid fa-layer-group',
                        PrimaryKeys: [{ Name: 'ID' }],
                        FirstPrimaryKey: { Name: 'ID' },
                        Fields: [
                            { Name: 'ID' },
                            { Name: 'Folder' },
                            { Name: 'Space' },
                            { Name: 'Entity' },
                            { Name: 'Band' },
                        ],
                    };
                }
                if (name === 'MJ: Inbox Threads') {
                    return {
                        ID: 'ent-inbox-threads',
                        Name: name,
                        DisplayName: 'Inbox Threads',
                        Icon: 'fa-solid fa-envelope',
                        PrimaryKeys: [{ Name: 'ID' }],
                        FirstPrimaryKey: { Name: 'ID' },
                        Fields: [
                            { Name: 'ID' },
                            { Name: 'Subject' },
                            { Name: 'Snippet' },
                            { Name: 'TriageSummary' },
                        ],
                    };
                }
                return undefined;
            },
            GetEntityRecordNames: getEntityRecordNamesSpy,
        } as unknown as IMetadataProvider;
    });

    it('normalizes both Title and RecordName and hydrates structured context for Space Items when GetEntityRecordNames returns empty', async () => {
        mockRunViewFn.mockResolvedValueOnce({
            Success: true,
            Results: [
                { ID: 'si-1', Folder: 'Approved Minutes', Space: 'Board Portal', Entity: 'MJ: Artifacts', Band: 'Shared' },
            ],
        });

        const results = [
            makePlaceholderResult({ EntityName: 'MJ_BizApps_Collaboration: Space Items', RecordID: 'si-1' }),
        ];

        await enricher.Enrich(results, USER_A);

        expect(results[0].Title).toBe('Approved Minutes · Board Portal');
        expect(results[0].RecordName).toBe('Approved Minutes · Board Portal');
        expect(results[0].Snippet).toBe('MJ: Artifacts · Shared');
        expect(mockRunViewFn).toHaveBeenCalledWith(
            expect.objectContaining({
                EntityName: 'MJ_BizApps_Collaboration: Space Items',
                ResultType: 'simple',
            }),
            USER_A
        );
    });

    it('never leaks raw schema-qualified `<EntityName> Record` in RecordName even when RLS hides the fallback row', async () => {
        mockRunViewFn.mockResolvedValueOnce({
            Success: true,
            Results: [],
        });

        const results = [
            makePlaceholderResult({ EntityName: 'MJ_BizApps_Collaboration: Space Items', RecordID: 'si-hidden' }),
        ];

        await enricher.Enrich(results, USER_B);

        expect(results[0].Title).toBe('Space Items Record');
        expect(results[0].RecordName).toBe('Space Items Record');
        expect(results[0].RecordName).not.toContain('MJ_BizApps_Collaboration:');
    });

    it('hydrates Inbox Thread Subject and Snippet as contextUser when GetEntityRecordNames returns empty', async () => {
        mockRunViewFn.mockResolvedValueOnce({
            Success: true,
            Results: [
                { ID: 'thr-1', Subject: 'Vendor Contract Review', Snippet: 'Alex shared redlines for section 4.' },
            ],
        });

        const results = [
            makePlaceholderResult({ EntityName: 'MJ: Inbox Threads', RecordID: 'thr-1' }),
        ];

        await enricher.Enrich(results, USER_A);

        expect(results[0].Title).toBe('Vendor Contract Review');
        expect(results[0].RecordName).toBe('Vendor Contract Review');
        expect(results[0].Snippet).toBe('Alex shared redlines for section 4.');
        expect(mockRunViewFn).toHaveBeenCalledWith(
            expect.objectContaining({ EntityName: 'MJ: Inbox Threads' }),
            USER_A
        );
    });

    it('omits fields denied by FLS to any AudienceReader so fallback hydration never leaks restricted fields', async () => {
        enricher.Provider = {
            EntityByName: (name: string) => ({
                ID: 'ent-inbox-threads',
                Name: name,
                DisplayName: 'Inbox Threads',
                Icon: 'fa-solid fa-envelope',
                PrimaryKeys: [{ Name: 'ID' }],
                FirstPrimaryKey: { Name: 'ID' },
                Fields: [
                    { Name: 'ID' },
                    { Name: 'Subject' },
                    { Name: 'Snippet' },
                ],
                // The entity's own field security is off; a declared column's source is closed to USER_B.
                GetDeniedReadFields: () => new Set<string>(),
                GetEffectiveDeniedReadFields: (user: UserInfo) =>
                    user.ID === USER_B.ID ? new Set(['subject', 'snippet']) : new Set<string>(),
            }),
            GetEntityRecordNames: getEntityRecordNamesSpy,
        } as unknown as IMetadataProvider;

        const results = [
            makePlaceholderResult({
                EntityName: 'MJ: Inbox Threads',
                RecordID: 'thr-restricted',
                Snippet: '',
            }),
        ];

        await enricher.Enrich(results, USER_A, { AudienceReaders: [USER_B] });

        // Every display/snippet candidate was denied to USER_B — RunView must not be issued
        expect(mockRunViewFn).not.toHaveBeenCalled();
        expect(results[0].Title).toBe('Inbox Threads Record');
        expect(results[0].RecordName).toBe('Inbox Threads Record');
        expect(results[0].Snippet).toBe('');
    });

    it('never substitutes fallback columns when an entity declares an IsNameField and GetEntityRecordNames withholds the name (FLS24)', async () => {
        enricher.Provider = {
            EntityByName: (name: string) => ({
                ID: 'ent-employees',
                Name: name,
                DisplayName: 'Employees',
                Icon: 'fa-solid fa-user',
                PrimaryKeys: [{ Name: 'ID' }],
                FirstPrimaryKey: { Name: 'ID' },
                NameField: { Name: 'Name' },
                Fields: [
                    { Name: 'ID', IsNameField: false },
                    { Name: 'Name', IsNameField: true },
                    { Name: 'Title', IsNameField: false },
                ],
            }),
            GetEntityRecordNames: getEntityRecordNamesSpy,
        } as unknown as IMetadataProvider;

        const results = [
            makePlaceholderResult({
                EntityName: 'Employees',
                RecordID: 'emp-1',
                RecordName: undefined,
            }),
        ];
        results[0].RecordName = undefined;

        await enricher.Enrich(results, USER_B);

        expect(mockRunViewFn).not.toHaveBeenCalled();
        expect(results[0].RecordName).toBeUndefined();
    });
});
