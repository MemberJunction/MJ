/**
 * End-to-end regression test for the verified live `"henri dubois"` ranking bug and
 * User Entity Affinity personalization.
 *
 * Exercises the REAL EntitySearchProvider, VectorScoreCalibration, ApplySemanticFloor,
 * SearchFusion, UserEntityAffinityService, and SearchEngine together to prove:
 * 1. Exact-match `People` record `"Henri Dubois"` (wide schema, 10 searchable fields) ranks
 *    #1 with Score >= 0.95 (well above 0.90), beating narrow-schema `Inbox Threads` (2 fields)
 *    and `Inbox Messages`.
 * 2. Unrelated `gte-small` `AI Models` (`Claude 4 Opus`, `claude-v1`, etc. at 0.78–0.82 raw
 *    cosine) are calibrated to 0.00–0.18 and filtered out cleanly by `MinScore = 0.30`.
 * 3. Even when an unrelated/borderline semantic hit survives `MinScore`, exact lexical
 *    `"Henri Dubois"` still ranks #1 with Score >= 0.95 (never squashed to 50%).
 * 4. A signed-in user with MRU/Favorites in entity X gets a tasteful favorable boost for X
 *    on tied/near-tied matches without EVER pushing a non-exact favorite above an exact match.
 * 5. User A's affinity cache is strictly isolated from User B.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockEntities, mockRunViewFn, mockRunViewsFn } = vi.hoisted(() => ({
    mockEntities: [] as Array<{
        ID: string;
        Name: string;
        DisplayName?: string;
        AllowUserSearchAPI: boolean;
        Fields: Array<{ Name: string; IncludeInUserSearchAPI: boolean; IsNameField: boolean; Sequence?: number }>;
        NameField?: { Name: string };
    }>,
    mockRunViewFn: vi.fn(),
    mockRunViewsFn: vi.fn(),
}));

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    const hydrate = (e: (typeof mockEntities)[number] | undefined) =>
        e
            ? {
                  ...e,
                  PrimaryKeys: [{ Name: 'ID' }],
                  FirstPrimaryKey: { Name: 'ID' },
                  HasSearchFields: e.Fields.some(f => f.IncludeInUserSearchAPI),
                  GetUserPermisions: () => ({ CanRead: true }),
              }
            : undefined;
    const allHydrated = () => mockEntities.map(e => hydrate(e)!);

    class MockMetadata {
        get Entities() { return allHydrated(); }
        EntityByName(name: string) {
            return hydrate(mockEntities.find(e => e.Name.toLowerCase() === name.trim().toLowerCase()));
        }
        EntityByID(id: string) {
            return hydrate(mockEntities.find(e => e.ID.toLowerCase() === id.trim().toLowerCase()));
        }
        static Provider = {
            get Entities() { return allHydrated(); },
            EntityByName: (name: string) =>
                hydrate(mockEntities.find(e => e.Name.toLowerCase() === name.trim().toLowerCase())),
            EntityByID: (id: string) =>
                hydrate(mockEntities.find(e => e.ID.toLowerCase() === id.trim().toLowerCase())),
        };
    }

    class MockRunView {
        public static FromMetadataProvider(): MockRunView {
            return new MockRunView();
        }
        RunView = mockRunViewFn;
        RunViews = mockRunViewsFn;
    }

    return {
        ...actual,
        Metadata: MockMetadata,
        RunView: MockRunView,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
    };
});

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { EntitySearchProvider } from '../generic/EntitySearchProvider';
import { BaseSearchProvider } from '../generic/ISearchProvider';
import { SearchEngine } from '../generic/SearchEngine';
import { CalibrateCosineScore, ResolveModelCosineBaseline } from '../generic/VectorScoreCalibration';
import type { SearchParams, SearchResultItem } from '../generic/search.types';

/**
 * Simulates a VectorSearchProvider backed by a specific embedding model (e.g. `Xenova/gte-small`),
 * applying the exact same `ResolveModelCosineBaseline` + `CalibrateCosineScore` pipeline.
 */
class CalibratedVectorStubProvider extends BaseSearchProvider {
    public override readonly SourceType = 'vector' as const;

    constructor(
        private readonly modelAPIName: string,
        private readonly rawHits: Array<{
            EntityName: string;
            RecordID: string;
            Title: string;
            RawCosine: number;
        }>
    ) {
        super();
    }

    public override IsAvailable(): boolean { return true; }
    public override async Initialize(): Promise<void> { /* no-op */ }

    public override async Search(): Promise<SearchResultItem[]> {
        const baseline = ResolveModelCosineBaseline(this.modelAPIName);
        return this.rawHits.map(hit => {
            const calibrated = CalibrateCosineScore(hit.RawCosine, baseline);
            return {
                ID: hit.RecordID,
                EntityName: hit.EntityName,
                RecordID: hit.RecordID,
                SourceType: 'vector',
                ResultType: 'entity-record',
                Title: hit.Title,
                Snippet: `Vector hit (${this.modelAPIName})`,
                Score: calibrated,
                ScoreBreakdown: { Vector: calibrated },
                Tags: [],
                MatchedAt: new Date(),
                FusionLane: `vector:${this.modelAPIName}`,
            };
        });
    }
}

class HarnessSearchEngine extends SearchEngine {
    public InjectProviders(entries: Array<{ Label: string; Provider: BaseSearchProvider }>): void {
        const state = this as unknown as {
            _providerEntries: Array<{
                Provider: BaseSearchProvider;
                ID: string;
                DisplayName: string;
                Icon: string;
                Priority: number;
                SupportsPreview: boolean;
                MaxResultsOverride: number | null;
                Record: unknown;
            }>;
            _configured: boolean;
        };
        state._providerEntries = entries.map((e, i) => ({
            Provider: e.Provider,
            ID: `prov-${i}`,
            DisplayName: e.Label,
            Icon: 'fa-solid fa-search',
            Priority: i,
            SupportsPreview: true,
            MaxResultsOverride: null,
            Record: {},
        }));
        state._configured = true;
    }

    public override async filterByPermissions(results: SearchResultItem[]): Promise<SearchResultItem[]> {
        return results;
    }

    protected override get ProviderToUse(): IMetadataProvider {
        const providerRef = {
            get Entities() {
                return mockEntities.map(e => ({
                    ...e,
                    PrimaryKeys: [{ Name: 'ID' }],
                    FirstPrimaryKey: { Name: 'ID' },
                    HasSearchFields: e.Fields.some(f => f.IncludeInUserSearchAPI),
                    GetUserPermisions: () => ({ CanRead: true }),
                }));
            },
            EntityByName: (name: string) => {
                const found = mockEntities.find(e => e.Name.toLowerCase() === name.trim().toLowerCase());
                if (!found) return undefined;
                return {
                    ...found,
                    PrimaryKeys: [{ Name: 'ID' }],
                    FirstPrimaryKey: { Name: 'ID' },
                    HasSearchFields: found.Fields.some(f => f.IncludeInUserSearchAPI),
                    GetUserPermisions: () => ({ CanRead: true }),
                };
            },
            EntityByID: (id: string) => {
                const found = mockEntities.find(e => e.ID.toLowerCase() === id.trim().toLowerCase());
                if (!found) return undefined;
                return { ...found, PrimaryKeys: [{ Name: 'ID' }], FirstPrimaryKey: { Name: 'ID' } };
            },
        };
        return providerRef as unknown as IMetadataProvider;
    }
}

function seedHenriDuboisSchema(): void {
    mockEntities.length = 0;
    mockEntities.push(
        // Wide-schema People entity (10 searchable fields — previously penalized by fieldRatio)
        {
            ID: 'ent-people',
            Name: 'People',
            DisplayName: 'People',
            AllowUserSearchAPI: true,
            NameField: { Name: 'DisplayName' },
            Fields: [
                { Name: 'DisplayName', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                { Name: 'FirstName', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 2 },
                { Name: 'LastName', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 3 },
                { Name: 'Email', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 4 },
                { Name: 'Phone', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 5 },
                { Name: 'Company', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 6 },
                { Name: 'JobTitle', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 7 },
                { Name: 'Department', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 8 },
                { Name: 'Location', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 9 },
                { Name: 'Bio', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 10 },
            ],
        },
        // Narrow-schema Inbox Threads entity (only 2 searchable fields — previously inflated to 0.95)
        {
            ID: 'ent-threads',
            Name: 'MJ: Inbox Threads',
            DisplayName: 'Inbox Threads',
            AllowUserSearchAPI: true,
            Fields: [
                { Name: 'Subject', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 1 },
                { Name: 'Snippet', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 2 },
            ],
        },
        // Inbox Messages entity
        {
            ID: 'ent-messages',
            Name: 'MJ: Inbox Messages',
            DisplayName: 'Inbox Messages',
            AllowUserSearchAPI: true,
            Fields: [
                { Name: 'Subject', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 1 },
                { Name: 'BodyPlainText', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 2 },
            ],
        },
        // Companies entity for tie-break affinity tests
        {
            ID: 'ent-companies',
            Name: 'Companies',
            DisplayName: 'Companies',
            AllowUserSearchAPI: true,
            NameField: { Name: 'Name' },
            Fields: [
                { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                { Name: 'Description', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 2 },
            ],
        },
        // Projects entity for tie-break affinity tests
        {
            ID: 'ent-projects',
            Name: 'Projects',
            DisplayName: 'Projects',
            AllowUserSearchAPI: true,
            NameField: { Name: 'Name' },
            Fields: [
                { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                { Name: 'Summary', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 2 },
            ],
        },
        // Affinity metadata entities (AllowUserSearchAPI = false)
        {
            ID: 'ent-mru',
            Name: 'MJ: User Record Logs',
            AllowUserSearchAPI: false,
            Fields: [],
        },
        {
            ID: 'ent-fav',
            Name: 'MJ: User Favorites',
            AllowUserSearchAPI: false,
            Fields: [],
        },
    );
}

describe('End-to-end Search Ranking, Calibration & User Entity Affinity ("henri dubois" regression)', () => {
    const userA = { ID: 'user-a-001', Name: 'Amith', Email: 'amith@example.com' } as UserInfo;
    const userB = { ID: 'user-b-002', Name: 'Jordan', Email: 'jordan@example.com' } as UserInfo;

    beforeEach(() => {
        seedHenriDuboisSchema();
        mockRunViewFn.mockReset();
        mockRunViewsFn.mockReset();
    });

    it('ranks exact-match "Henri Dubois" (People) #1 with score >= 0.90 and filters out unrelated gte-small AI Models (0.78–0.82)', async () => {
        // 21 unrelated AI Models returned by gte-small at 0.78–0.82 raw cosine (the exact live bug)
        const noisyAIModels = Array.from({ length: 21 }, (_, i) => ({
            EntityName: 'MJ: AI Models',
            RecordID: `ai-model-${i + 1}`,
            Title: i === 0 ? 'Claude 4 Opus' : i === 1 ? 'claude-v1' : `AI Model ${i + 1}`,
            RawCosine: 0.82 - i * 0.002, // 0.82 down to 0.78
        }));

        // Database lane returns People ("Henri Dubois") + narrow-schema Inbox Threads & Messages
        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'People') {
                return {
                    Success: true,
                    Results: [{
                        ID: 'person-henri',
                        DisplayName: 'Henri Dubois',
                        FirstName: 'Henri',
                        LastName: 'Dubois',
                        Email: 'hdubois@example.com',
                        Phone: '555-0100',
                        Company: 'Acme Corp',
                        JobTitle: 'VP Engineering',
                        Department: 'Engineering',
                        Location: 'Paris',
                        Bio: 'Engineering leader.',
                    }],
                };
            }
            if (params.EntityName === 'MJ: Inbox Threads') {
                return {
                    Success: true,
                    Results: [{
                        ID: 'thread-1',
                        Subject: 'Follow-up meeting with Henri Dubois next week',
                        Snippet: 'Henri Dubois confirmed availability for Tuesday.',
                    }],
                };
            }
            if (params.EntityName === 'MJ: Inbox Messages') {
                return {
                    Success: true,
                    Results: [{
                        ID: 'msg-1',
                        Subject: 'Q4 Roadmap',
                        BodyPlainText: 'Looping in Henri Dubois to review the architecture.',
                    }],
                };
            }
            return { Success: true, Results: [] };
        });

        // No user affinity activity for baseline test
        mockRunViewsFn.mockResolvedValue([
            { Success: true, Results: [] },
            { Success: true, Results: [] },
        ]);

        const engine = new HarnessSearchEngine();
        const entityProvider = new EntitySearchProvider();
        const vectorProvider = new CalibratedVectorStubProvider('Xenova/gte-small', noisyAIModels);
        engine.InjectProviders([
            { Label: 'Semantic Search', Provider: vectorProvider },
            { Label: 'Database', Provider: entityProvider },
        ]);

        const result = await engine.Search(
            { Query: 'henri dubois', MaxResults: 25, MinScore: 0.30 } as SearchParams,
            userA
        );

        expect(result.Success).toBe(true);
        // 1. All 21 unrelated gte-small AI Models (0.78–0.82 raw cosine) filtered out cleanly!
        expect(result.SourceCounts.Vector).toBe(0);
        expect(result.Results.some(r => r.EntityName === 'MJ: AI Models')).toBe(false);

        // 2. "Henri Dubois" (People) ranks #1 with score >= 0.90 (and >= 0.95)!
        expect(result.Results[0].EntityName).toBe('People');
        expect(result.Results[0].RecordID).toBe('person-henri');
        expect(result.Results[0].Title).toBe('Henri Dubois');
        expect(result.Results[0].Score).toBeGreaterThanOrEqual(0.95);

        // 3. Narrow-schema Inbox Threads (title phrase) ranks #2, Inbox Messages (body) ranks #3
        expect(result.Results[1].RecordID).toBe('thread-1');
        expect(result.Results[1].Score).toBeLessThan(result.Results[0].Score);
        expect(result.Results[2].RecordID).toBe('msg-1');
        expect(result.Results[2].Score).toBeLessThan(result.Results[1].Score);
    });

    it('keeps exact lexical "Henri Dubois" #1 with Score >= 0.95 even when a semantic vector hit survives MinScore (no 50% cap)', async () => {
        // Suppose one vector hit DOES pass MinScore (e.g. a genuine semantic doc from OpenAI embeddings)
        const survivingVectorHits = [
            { EntityName: 'MJ: AI Models', RecordID: 'vec-doc-1', Title: 'French Leadership Overview', RawCosine: 0.85 },
        ];

        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'People') {
                return {
                    Success: true,
                    Results: [{ ID: 'person-henri', DisplayName: 'Henri Dubois' }],
                };
            }
            return { Success: true, Results: [] };
        });

        // Even if the user heavily favors MJ: Inbox Threads / MJ: AI Models, exact match STILL wins #1!
        mockRunViewsFn.mockResolvedValue([
            { Success: true, Results: [{ Entity: 'MJ: AI Models', TotalCount: 100, LatestAt: new Date() }] },
            { Success: true, Results: [{ Entity: 'MJ: AI Models', __mj_CreatedAt: new Date() }] },
        ]);

        const engine = new HarnessSearchEngine();
        engine.InjectProviders([
            { Label: 'Semantic Search', Provider: new CalibratedVectorStubProvider('text-embedding-3-small', survivingVectorHits) },
            { Label: 'Database', Provider: new EntitySearchProvider() },
        ]);

        const result = await engine.Search(
            { Query: 'henri dubois', MaxResults: 20, MinScore: 0.30 } as SearchParams,
            userA
        );

        expect(result.Success).toBe(true);
        expect(result.Results).toHaveLength(2);
        // Exact match Henri Dubois is #1 with >= 0.95 (NOT squashed to 50%!)
        expect(result.Results[0].RecordID).toBe('person-henri');
        expect(result.Results[0].Score).toBeGreaterThanOrEqual(0.95);
        // Favorite non-exact vector hit stays strictly below exact match
        expect(result.Results[1].RecordID).toBe('vec-doc-1');
        expect(result.Results[1].Score).toBeLessThan(0.95);
    });

    it('personalizes tied/near-tied matches via User Entity Affinity AND strictly isolates User A from User B', async () => {
        // Both Companies and Projects have an equally scored title-phrase match for "horizon"
        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'Companies') {
                return {
                    Success: true,
                    Results: [{ ID: 'comp-horizon', Name: 'Blue Horizon Labs', Description: 'Enterprise partner' }],
                };
            }
            if (params.EntityName === 'Projects') {
                return {
                    Success: true,
                    Results: [{ ID: 'proj-horizon', Name: 'New Horizon Initiative', Summary: 'Q4 roadmap' }],
                };
            }
            return { Success: true, Results: [] };
        });

        // User A works heavily in Projects; User B works heavily in Companies
        mockRunViewsFn.mockImplementation(async (_params: unknown, user: UserInfo) => {
            if (user.ID === userA.ID) {
                return [
                    { Success: true, Results: [{ Entity: 'Projects', TotalCount: 30, LatestAt: new Date() }] },
                    { Success: true, Results: [{ Entity: 'Projects', __mj_CreatedAt: new Date() }] },
                ];
            }
            if (user.ID === userB.ID) {
                return [
                    { Success: true, Results: [{ Entity: 'Companies', TotalCount: 30, LatestAt: new Date() }] },
                    { Success: true, Results: [{ Entity: 'Companies', __mj_CreatedAt: new Date() }] },
                ];
            }
            return [
                { Success: true, Results: [] },
                { Success: true, Results: [] },
            ];
        });

        const engine = new HarnessSearchEngine();
        engine.InjectProviders([
            { Label: 'Database', Provider: new EntitySearchProvider() },
        ]);

        const resA = await engine.Search({ Query: 'horizon', MaxResults: 10 } as SearchParams, userA);
        const resB = await engine.Search({ Query: 'horizon', MaxResults: 10 } as SearchParams, userB);

        // User A gets Projects boosted to #1
        expect(resA.Results[0].EntityName).toBe('Projects');
        expect(resA.Results[0].ScoreBreakdown.EntityAffinity).toBeGreaterThan(0);
        expect(resA.Results[1].EntityName).toBe('Companies');
        expect(resA.Results[1].ScoreBreakdown.EntityAffinity).toBeUndefined();

        // User B gets Companies boosted to #1 (zero leakage from User A's cache!)
        expect(resB.Results[0].EntityName).toBe('Companies');
        expect(resB.Results[0].ScoreBreakdown.EntityAffinity).toBeGreaterThan(0);
        expect(resB.Results[1].EntityName).toBe('Projects');
        expect(resB.Results[1].ScoreBreakdown.EntityAffinity).toBeUndefined();
    });
});
