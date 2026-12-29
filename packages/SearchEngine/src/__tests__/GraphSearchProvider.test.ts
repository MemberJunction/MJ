import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { EntityInfo, IMetadataProvider, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
    CanonGraphEngine,
    ComputeGraphRRFScore,
    GraphEngine,
    LoadGraphEdgeProviders,
    RegisterGraphExpansionService,
    type GraphExpansionParams,
    type GraphExpansionResult,
    type GraphSeedNode,
    type IGraphExpansionService,
} from '@memberjunction/core-entities';
import { GraphSearchProvider } from '../generic/GraphSearchProvider';
import { SearchFusion } from '../generic/SearchFusion';
import type { SearchResultItem } from '../generic/search.types';

function makeUser(id: string, roles: string[] = ['Analyst']): UserInfo {
    return { ID: id, Name: id, Email: `${id}@example.com`, Type: 'User', UserRoles: roles.map((r) => ({ UserID: id, RoleID: `role-${r}`, Role: r })) } as unknown as UserInfo;
}

const caller = makeUser('u-caller');
const reader = makeUser('u-reader');

/** A service returning a fixed expansion and recording what it was asked. */
function fixedService(result: GraphExpansionResult, seeds: GraphSeedNode[]): { Service: IGraphExpansionService; Calls: GraphExpansionParams[] } {
    const calls: GraphExpansionParams[] = [];
    return {
        Calls: calls,
        Service: {
            ResolveSeeds: async () => seeds,
            Expand: async (params) => {
                calls.push(params);
                return result;
            },
        },
    };
}

const seeds: GraphSeedNode[] = [
    { EntityName: 'MJ: Graph Concepts', RecordID: 'concept-open-ar', Title: 'Open AR', SeedScore: 0.9 },
    { EntityName: 'MJ: Graph Concepts', RecordID: 'concept-revenue', Title: 'Revenue', SeedScore: 0.8 },
];

const expansion: GraphExpansionResult = {
    Nodes: [
        {
            NodeID: 'k-view',
            EntityName: 'MJ: Entity Alternate Base Views',
            RecordID: 'view-001',
            Title: 'Invoices.Open',
            Snippet: 'Canonical open AR view',
            GraphName: 'MJ Canon',
            NodeKind: 'View',
            SeedScore: 0.9,
            SeedRank: 1,
            SeedTitle: 'Open AR',
            PathEdges: [{ FromNodeID: 'k-c', ToNodeID: 'k-view', EdgeType: 'Defined By', Weight: 0.95 }],
        },
        {
            NodeID: 'k-query',
            EntityName: 'MJ: Queries',
            RecordID: 'query-002',
            Title: 'AR Aging Summary',
            GraphName: 'MJ Canon',
            NodeKind: 'Query',
            SeedScore: 0.9,
            SeedRank: 1,
            SeedTitle: 'Open AR',
            PathEdges: [
                { FromNodeID: 'k-c', ToNodeID: 'k-mid', EdgeType: 'Narrower Than', Weight: 0.8 },
                { FromNodeID: 'k-mid', ToNodeID: 'k-query', EdgeType: 'Measured By', Weight: 0.75 },
            ],
        },
        {
            NodeID: 'k-rev-view',
            EntityName: 'MJ: Entity Alternate Base Views',
            RecordID: 'view-rev',
            Title: 'Revenue View',
            NodeKind: 'View',
            SeedScore: 0.8,
            SeedRank: 2,
            SeedTitle: 'Revenue',
            PathEdges: [{ FromNodeID: 'k-r', ToNodeID: 'k-rev-view', EdgeType: 'Defined By', Weight: 0.95 }],
        },
        {
            NodeID: 'k-weak',
            EntityName: 'Invoices',
            RecordID: 'inv-weak',
            Title: 'Peripheral',
            SeedScore: 0.5,
            SeedRank: 1,
            SeedTitle: 'Open AR',
            PathEdges: [{ FromNodeID: 'k-c', ToNodeID: 'k-weak', EdgeType: 'Related To', Weight: 0.2 }],
        },
    ],
    Edges: [],
};

describe('GraphSearchProvider', () => {
    beforeEach(() => RegisterGraphExpansionService(null));

    it('is unavailable, and searches nothing, when no graph expansion service is registered', async () => {
        const provider = new GraphSearchProvider();
        expect(provider.IsAvailable()).toBe(false);
        expect(await provider.Search('Open AR', 10, undefined, caller)).toEqual([]);
    });

    it('uses the service registered for the process', () => {
        const { Service } = fixedService(expansion, seeds);
        RegisterGraphExpansionService(Service);
        expect(new GraphSearchProvider().IsAvailable()).toBe(true);
    });

    it('ranks by hop-attenuated RRF (1/(k + seedRank + 15*hops) x product(weights) x seedScore) and drops low path weights', async () => {
        const { Service, Calls } = fixedService(expansion, seeds);
        const results = await new GraphSearchProvider(Service).Search('Open AR', 10, undefined, caller);

        expect(Calls[0].MaxDepth).toBe(2);
        expect(Calls[0].MaxNodes).toBe(25);
        expect(Calls[0].MinWeight).toBe(0.25);
        // inv-weak: path weight 0.5 * 0.2 = 0.10 < MinWeight 0.25
        expect(results.map((r) => r.RecordID)).toEqual(['view-001', 'view-rev', 'query-002']);
        expect(results[0].Score).toBeCloseTo((1 / (60 + 1 + 15)) * 0.9 * 0.95, 12);
        expect(results[1].Score).toBeCloseTo((1 / (60 + 2 + 15)) * 0.8 * 0.95, 12);
        expect(results[2].Score).toBeCloseTo((1 / (60 + 1 + 30)) * 0.9 * 0.8 * 0.75, 12);
        expect(results[0].Score).toBe(ComputeGraphRRFScore(expansion.Nodes[0]));
        expect(results[0].SourceType).toBe('SemanticGraph');
        expect(results[2].Snippet).toBe('"Open AR" --[Narrower Than (0.80)]--> --[Measured By (0.75)]--> Query "AR Aging Summary"');
    });

    it('clamps scope-supplied MaxNodes to 200 and depth to 4', async () => {
        const { Service, Calls } = fixedService(expansion, seeds);
        await new GraphSearchProvider(Service).Search('Open AR', 10, undefined, caller, { ScopeConfig: { maxNodes: 9999, maxDepth: 12 } });
        expect(Calls[0].MaxNodes).toBe(200);
        expect(Calls[0].MaxDepth).toBe(4);
    });

    it('hands the audience to the expansion service so it applies it to the seeds and during traversal', async () => {
        const { Service, Calls } = fixedService(expansion, seeds);
        const seedAudiences: Array<string[] | undefined> = [];
        const recording: IGraphExpansionService = {
            ResolveSeeds: async (q, g, u, p, audienceReaders) => {
                seedAudiences.push(audienceReaders?.map((r) => r.ID));
                return Service.ResolveSeeds(q, g, u, p, audienceReaders);
            },
            Expand: (params, u, p) => Service.Expand(params, u, p),
        };
        await new GraphSearchProvider(recording).Search('Open AR', 10, undefined, caller, { AudienceReaders: [reader] });
        expect(seedAudiences).toEqual([[reader.ID]]);
        expect(Calls[0].AudienceReaders?.map((r) => r.ID)).toEqual([reader.ID]);
    });

    it('fuses with lexical lanes, boosting a node both lanes found', async () => {
        const { Service } = fixedService(expansion, seeds);
        const graph = await new GraphSearchProvider(Service).Search('Open AR', 10, undefined, caller);
        const lexical: SearchResultItem[] = [
            { ID: 'doc', EntityName: 'Documents', RecordID: 'doc', SourceType: 'fulltext', ResultType: 'entity-record', Title: 'Doc', Snippet: '', Score: 0.88, ScoreBreakdown: { FullText: 0.88 }, Tags: [], MatchedAt: new Date() },
            { ID: 'view-001', EntityName: 'MJ: Entity Alternate Base Views', RecordID: 'view-001', SourceType: 'fulltext', ResultType: 'entity-record', Title: 'Invoices.Open', Snippet: '', Score: 0.72, ScoreBreakdown: { FullText: 0.72 }, Tags: [], MatchedAt: new Date() },
        ];
        const fused = new SearchFusion().Fuse([{ Source: 'fulltext', Results: lexical }, { Source: 'SemanticGraph', Results: graph }], 10);
        expect(fused[0].RecordID).toBe('view-001');
    });

    it('Slice 4.1 (U4 / D8): declares ConsumesLaneKinds=["Graph"], returns [] when Graphs=[], and honors Priority + MaxResults over legacy ScopeConfig.graphNames', async () => {
        const { Service, Calls } = fixedService(expansion, seeds);
        const provider = new GraphSearchProvider(Service);
        expect(provider.ConsumesLaneKinds).toEqual(['Graph']);

        // 1. Empty `Graphs: []` returns [] immediately even if ScopeConfig.graphNames is populated
        const emptyRes = await provider.Search('Open AR', 10, undefined, caller, {
            Graphs: [],
            ScopeConfig: { graphNames: ['MJ Canon'] },
        });
        expect(emptyRes).toEqual([]);
        expect(Calls).toHaveLength(0);

        // 2. Governed `Graphs` rows win over ScopeConfig.graphNames, ordered by Priority ascending, and respect MaxResults
        const governedRes = await provider.Search('Open AR', 10, undefined, caller, {
            Graphs: [
                { GraphID: 'g-2', GraphName: 'Secondary Graph', Priority: 200, MaxResults: 1 },
                { GraphID: 'g-1', GraphName: 'Primary Graph', Priority: 10, MaxResults: 1 },
            ],
            ScopeConfig: { graphNames: ['Legacy Ignored'] },
        });
        expect(Calls).toHaveLength(1);
        // Finding 405: governed rows pass GraphIDs (ordered by Priority), never cached names
        expect(Calls[0].GraphNames).toEqual(['g-1', 'g-2']);
        // Sum of per-graph MaxResults is 2 (1 + 1), capping the 3 surviving nodes to 2
        expect(governedRes).toHaveLength(2);
    });
});

/**
 * End to end through the engine-backed service: a reader who cannot see the middle node stops the
 * lane from producing the node behind it.
 */
describe('GraphSearchProvider over CanonGraphEngine', () => {
    const conceptEntityId = '22222222-2222-4222-8222-222222222205';
    const accountsEntityId = '33333333-3333-4333-8333-333333333302';
    const graphId = '11111111-1111-4111-8111-111111111102';
    const conceptId = '77777777-7777-4777-8777-777777777701';
    const hidden: Record<string, string[]> = {};

    const entity = (id: string, name: string, nameField?: string): EntityInfo =>
        ({
            ID: id,
            Name: name,
            DisplayNameOrName: name,
            FirstPrimaryKey: { Name: 'ID' },
            NameField: nameField ? { Name: nameField } : undefined,
            Fields: [],
            AlternateBaseViews: [],
            GetUserPermisions: () => ({ CanRead: true }),
            UserExemptFromRowLevelSecurity: () => true,
            IsFieldReadableByUser: () => true,
        }) as unknown as EntityInfo;

    const entities: EntityInfo[] = [
        entity(conceptEntityId, 'MJ: Graph Concepts', 'Name'),
        entity(accountsEntityId, 'Accounts', 'Name'),
        entity('22222222-2222-4222-8222-222222222206', 'MJ: Graph Edges'),
        ...['MJ: Graphs', 'MJ: Graph Types', 'MJ: Graph Edge Types', 'MJ: Graph Edge Type Endpoints', 'MJ: Graph Edge Providers', 'MJ: Graph Concept Types', 'MJ: Graph Authority Tiers'].map((n, i) =>
            entity(`22222222-2222-4222-8222-2222222222${String(10 + i)}`, n),
        ),
    ];
    const edge = (id: string, sourceEntity: string, source: string, targetEntity: string, target: string): Record<string, unknown> => ({
        ID: id,
        GraphID: graphId,
        EdgeTypeID: 'et-related',
        EdgeType: 'Related To',
        SourceEntityID: sourceEntity,
        SourceRecordID: source,
        TargetEntityID: targetEntity,
        TargetRecordID: target,
        Weight: 0.9,
        Status: 'Approved',
        Origin: 'Declared',
        Description: null,
        Attributes: null,
        Confidence: null,
    });
    const rows: Record<string, Array<Record<string, unknown>>> = {
        'MJ: Graphs': [{ ID: graphId, Name: 'MJ Canon', GraphTypeID: 'gt', LoadMode: 'Preload', Status: 'Active', ScopeEntityID: null, ScopeRecordID: null }],
        'MJ: Graph Types': [{ ID: 'gt', Name: 'Canon', IsCanon: true }],
        'MJ: Graph Edge Types': [{ ID: 'et-related', Name: 'Related To', IsDirected: false, DefaultWeight: 0.5 }],
        'MJ: Graph Concepts': [{ ID: conceptId, GraphID: graphId, Name: 'Open AR', Synonyms: null, Status: 'Approved' }],
        'MJ: Graph Edges': [edge('e1', conceptEntityId, conceptId, accountsEntityId, 'mid'), edge('e2', accountsEntityId, 'mid', accountsEntityId, 'far')],
        Accounts: [
            { ID: 'mid', Name: 'Middle' },
            { ID: 'far', Name: 'Far' },
        ],
    };
    const runView = async (params: RunViewParams, user?: UserInfo): Promise<RunViewResult> => {
        const deny = new Set(user ? (hidden[user.ID] ?? []) : []);
        let result = (rows[params.EntityName ?? ''] ?? []).filter((r) => !deny.has(String(r['ID'])));
        const ids = /^\[ID\] IN \(([^)]*)\)$/.exec((params.ExtraFilter ?? '').trim());
        if (ids) {
            const wanted = Array.from(ids[1].matchAll(/'([^']*)'/g)).map((m) => m[1].toLowerCase());
            result = result.filter((r) => wanted.includes(String(r['ID']).toLowerCase()));
        }
        return { Success: true, Results: result, RowCount: result.length, TotalRowCount: result.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' } as RunViewResult;
    };
    const provider = {
        Entities: entities,
        EntityByName: (n: string) => entities.find((e) => e.Name.toLowerCase() === n.trim().toLowerCase()),
        EntityByID: (id: string) => entities.find((e) => UUIDsEqual(e.ID, id)),
        RunView: runView,
        RunViews: (ps: RunViewParams[], u?: UserInfo) => Promise.all(ps.map((p) => runView(p, u))),
        RunQuery: async () => ({ Success: true, Results: [] }),
    } as unknown as IMetadataProvider;

    it('does not return a node reachable only through a node an audience reader cannot see', async () => {
        LoadGraphEdgeProviders();
        await GraphEngine.Instance.Config(true, caller, provider);
        const lane = new GraphSearchProvider(CanonGraphEngine.Instance.AsExpansionService());
        lane.Provider = provider;

        const alone = await lane.Search('Open AR', 10, undefined, caller, { ScopeConfig: { minWeight: 0 } });
        expect(alone.map((r) => r.RecordID).sort()).toEqual(['far', 'mid', conceptId].sort());

        hidden[reader.ID] = ['mid'];
        const withReader = await lane.Search('Open AR', 10, undefined, caller, { ScopeConfig: { minWeight: 0 }, AudienceReaders: [reader] });
        expect(withReader.map((r) => r.RecordID)).toEqual([conceptId]);
    });
});

describe('Slice 4.1 Review 1 hardenings (Findings 403, 405, 406, 407, 409)', () => {
    it('Finding 405: passes GraphID (not cached GraphName) to ResolveSeeds and Expand so renames never lose or cross-bind a graph', async () => {
        const receivedSeedGraphRefs: Array<readonly string[] | undefined> = [];
        const receivedExpandGraphRefs: Array<readonly string[] | undefined> = [];
        const service: IGraphExpansionService = {
            ResolveSeeds: async (_q, refs) => {
                receivedSeedGraphRefs.push(refs);
                return [{ EntityName: 'MJ: Graph Concepts', RecordID: 'c-1', Title: 'ARR', GraphID: '11111111-1111-4111-8111-1111111111aa', GraphName: 'Renamed Graph' }];
            },
            Expand: async (params) => {
                receivedExpandGraphRefs.push(params.GraphNames);
                return {
                    Nodes: [
                        {
                            NodeID: 'c|c-1',
                            EntityName: 'MJ: Graph Concepts',
                            RecordID: 'c-1',
                            Title: 'ARR',
                            GraphID: '11111111-1111-4111-8111-1111111111aa',
                            GraphName: 'Renamed Graph',
                            SeedScore: 1,
                            SeedRank: 1,
                            PathEdges: [],
                        },
                    ],
                    Edges: [],
                };
            },
        };
        const lane = new GraphSearchProvider(service);
        const renameCaller = makeUser('u-rename');
        const results = await lane.Search('ARR', 10, undefined, renameCaller, {
            Graphs: [
                {
                    GraphID: '11111111-1111-4111-8111-1111111111aa',
                    GraphName: 'Stale Old Graph Name',
                    Priority: 10,
                },
            ],
        });
        expect(results).toHaveLength(1);
        expect(receivedSeedGraphRefs[0]).toEqual(['11111111-1111-4111-8111-1111111111aa']);
        expect(receivedExpandGraphRefs[0]).toEqual(['11111111-1111-4111-8111-1111111111aa']);
    });

    it('Finding 407: enforces MaxResults per graph independently and records a cap notice when hits are removed', async () => {
        const G_A = '11111111-1111-4111-8111-1111111111a1';
        const G_B = '11111111-1111-4111-8111-1111111111b2';
        const service: IGraphExpansionService = {
            ResolveSeeds: async () => [{ EntityName: 'MJ: Graph Concepts', RecordID: 'a1', Title: 'Seed', GraphID: G_A, GraphName: 'Alpha' }],
            Expand: async () => ({
                Nodes: [
                    { NodeID: 'n-a1', EntityName: 'MJ: Graph Concepts', RecordID: 'a1', Title: 'A1', GraphID: G_A, GraphName: 'Alpha', SeedScore: 1.0, SeedRank: 1, PathEdges: [] },
                    { NodeID: 'n-a2', EntityName: 'MJ: Graph Concepts', RecordID: 'a2', Title: 'A2', GraphID: G_A, GraphName: 'Alpha', SeedScore: 0.9, SeedRank: 1, PathEdges: [] },
                    { NodeID: 'n-a3', EntityName: 'MJ: Graph Concepts', RecordID: 'a3', Title: 'A3', GraphID: G_A, GraphName: 'Alpha', SeedScore: 0.8, SeedRank: 1, PathEdges: [] },
                    { NodeID: 'n-b1', EntityName: 'MJ: Graph Concepts', RecordID: 'b1', Title: 'B1', GraphID: G_B, GraphName: 'Beta', SeedScore: 0.7, SeedRank: 1, PathEdges: [] },
                    { NodeID: 'n-b2', EntityName: 'MJ: Graph Concepts', RecordID: 'b2', Title: 'B2', GraphID: G_B, GraphName: 'Beta', SeedScore: 0.6, SeedRank: 1, PathEdges: [] },
                ],
                Edges: [],
            }),
        };
        const lane = new GraphSearchProvider(service);
        const capCaller = makeUser('u-cap');
        const notices: string[] = [];
        const results = await lane.Search('Seed', 10, undefined, capCaller, {
            Graphs: [
                { GraphID: G_A, GraphName: 'Alpha', Priority: 10, MaxResults: 1 },
                { GraphID: G_B, GraphName: 'Beta', Priority: 20 },
            ],
            Notices: notices,
        });
        expect(results.map((r) => r.RecordID)).toEqual(['a1', 'b1', 'b2']);
        expect(notices).toHaveLength(1);
        expect(notices[0]).toContain('Alpha');
        expect(notices[0]).toContain('MaxResults=1');
        expect(notices[0]).toContain('2 additional hits omitted');
    });

    it('Finding 434: cap notice uses live renamed graph name from GraphEngine.Instance instead of stale constraint.GraphName', async () => {
        const G_RENAMED = '11111111-1111-4111-8111-1111111111c3';
        const getGraphSpy = vi.spyOn(GraphEngine.Instance, 'GetGraph').mockImplementation((idOrName: string) =>
            UUIDsEqual(idOrName, G_RENAMED)
                ? ({ ID: G_RENAMED, Name: 'Live Renamed Graph', Status: 'Active' } as unknown as ReturnType<typeof GraphEngine.Instance.GetGraph>)
                : undefined,
        );
        try {
            const renameCaller = makeUser('u-live-name');
            const service: IGraphExpansionService = {
                ResolveSeeds: async () => [{ EntityName: 'MJ: Graph Concepts', RecordID: 'r1', Title: 'Seed', GraphID: G_RENAMED, GraphName: 'Live Renamed Graph' }],
                Expand: async () => ({
                    Nodes: [
                        { NodeID: 'n-r1', EntityName: 'MJ: Graph Concepts', RecordID: 'r1', Title: 'R1', GraphID: G_RENAMED, GraphName: 'Live Renamed Graph', SeedScore: 1.0, SeedRank: 1, PathEdges: [] },
                        { NodeID: 'n-r2', EntityName: 'MJ: Graph Concepts', RecordID: 'r2', Title: 'R2', GraphID: G_RENAMED, GraphName: 'Live Renamed Graph', SeedScore: 0.9, SeedRank: 1, PathEdges: [] },
                    ],
                    Edges: [],
                }),
            };
            const lane = new GraphSearchProvider(service);
            const notices: string[] = [];
            const results = await lane.Search('Seed', 10, undefined, renameCaller, {
                Graphs: [{ GraphID: G_RENAMED, GraphName: 'Stale Cached Row Name', Priority: 10, MaxResults: 1 }],
                Notices: notices,
            });
            expect(results).toHaveLength(1);
            expect(notices).toHaveLength(1);
            expect(notices[0]).toContain('Live Renamed Graph');
            expect(notices[0]).not.toContain('Stale Cached Row Name');
        } finally {
            getGraphSpy.mockRestore();
        }
    });

    it('Finding 432: ScopeConfig.hasGovernedGraphRows=true blocks legacy ScopeConfig.graphNames fallback in GraphSearchProvider', async () => {
        const { Service, Calls } = fixedService(expansion, seeds);
        const provider = new GraphSearchProvider(Service);
        const res = await provider.Search('Open AR', 10, undefined, caller, {
            ScopeConfig: { hasGovernedGraphRows: true, graphNames: ['MJ Canon'] },
        });
        expect(res).toEqual([]);
        expect(Calls).toHaveLength(0);
    });

    it('supports ScopeConfig.graphIdDimension for dynamic multi-tenant graph narrowing and fails closed when missing/empty', async () => {
        const G_ORG_A = 'D10F79C4-95CC-4371-8BDE-F0F064482E21';
        const G_ORG_B = 'B3E31F20-2304-4FEC-A502-2C1AD9B59421';
        const { Service, Calls } = fixedService(expansion, seeds);
        const provider = new GraphSearchProvider(Service);

        // Missing dimension -> fails closed
        const missing = await provider.Search('Open AR', 10, undefined, caller, {
            Graphs: [],
            ScopeConfig: { graphIdDimension: 'EntitledGraphIDs' },
            Context: { PrimaryScopeRecordID: 'org-a', SecondaryScopes: {} },
        });
        expect(missing).toEqual([]);
        expect(Calls).toHaveLength(0);

        // Dynamic dimension on non-governed scope -> searches exact dimension graphs
        await provider.Search('Open AR', 10, undefined, caller, {
            Graphs: [],
            ScopeConfig: { graphIdDimension: 'EntitledGraphIDs' },
            Context: { PrimaryScopeRecordID: 'org-a', SecondaryScopes: { EntitledGraphIDs: [G_ORG_A] } },
        });
        expect(Calls).toHaveLength(1);
        expect(Calls[0].GraphNames).toEqual([G_ORG_A]);

        // Governed rows + dimension -> strictly intersects (narrowing only, never widens)
        await provider.Search('Open AR', 10, undefined, caller, {
            Graphs: [{ GraphID: G_ORG_A, GraphName: 'Org A Canon', Priority: 10 }],
            ScopeConfig: { graphIdDimension: 'EntitledGraphIDs' },
            Context: { PrimaryScopeRecordID: 'org-a', SecondaryScopes: { EntitledGraphIDs: [G_ORG_A, G_ORG_B] } },
        });
        expect(Calls).toHaveLength(2);
        expect(Calls[1].GraphNames).toEqual([G_ORG_A]);

        // Malformed dimension entries (graph names, non-UUIDs, empty elements, or mixed arrays) fail closed
        const nonUuidName = await provider.Search('Open AR', 10, undefined, caller, {
            Graphs: [],
            ScopeConfig: { graphIdDimension: 'EntitledGraphIDs' },
            Context: { PrimaryScopeRecordID: 'org-a', SecondaryScopes: { EntitledGraphIDs: 'MJ Canon' } },
        });
        expect(nonUuidName).toEqual([]);
        const mixedInvalid = await provider.Search('Open AR', 10, undefined, caller, {
            Graphs: [],
            ScopeConfig: { graphIdDimension: 'EntitledGraphIDs' },
            Context: { PrimaryScopeRecordID: 'org-a', SecondaryScopes: { EntitledGraphIDs: [G_ORG_A, 'not-a-uuid'] } },
        });
        expect(mixedInvalid).toEqual([]);
        const emptyElem = await provider.Search('Open AR', 10, undefined, caller, {
            Graphs: [],
            ScopeConfig: { graphIdDimension: 'EntitledGraphIDs' },
            Context: { PrimaryScopeRecordID: 'org-a', SecondaryScopes: { EntitledGraphIDs: [G_ORG_A, ''] } },
        });
        expect(emptyElem).toEqual([]);
        expect(Calls).toHaveLength(2);

        // Deduplicates case-insensitive UUIDs cleanly
        await provider.Search('Open AR', 10, undefined, caller, {
            Graphs: [],
            ScopeConfig: { graphIdDimension: 'EntitledGraphIDs' },
            Context: { PrimaryScopeRecordID: 'org-a', SecondaryScopes: { EntitledGraphIDs: [G_ORG_A.toLowerCase(), G_ORG_A.toUpperCase()] } },
        });
        expect(Calls).toHaveLength(3);
        expect(Calls[2].GraphNames).toEqual([G_ORG_A.toLowerCase()]);
    });

    it('supports ScopeConfig.tenantScopedGraphs=true to scope active graphs to PrimaryScopeRecordID and fails closed when GraphEngine is unloaded', async () => {
        const ORG_A = 'D61B109F-AEC4-4FF0-9F4E-245641D72600';
        const ORG_B = '6616EBC5-FEA3-45FE-8379-2385F67E6A2C';
        const ENTITY_ID = '9D3D2315-8D25-4452-AB37-C4E602FA0E11';
        const G_ORG_A = 'CC4E1CBE-8606-4C21-99F3-AB4696EB5A9F';
        const G_ORG_B = '460BC58D-06D7-47B7-987D-8B85BAA134D7';
        const G_GLOBAL = '3EE0E98C-6498-4C30-9C45-F3475E67750D';
        const G_ENTITY_ONLY = '7E87A3F9-8499-44BA-942B-B4E56936DA8A';

        const graphsSpy = vi.spyOn(GraphEngine.Instance, 'Graphs', 'get').mockReturnValue([
            { ID: G_ORG_A, Name: 'Org A Canon', Status: 'Active', ScopeRecordID: ORG_A, ScopeEntityID: null },
            { ID: G_ORG_B, Name: 'Org B Canon', Status: 'Active', ScopeRecordID: ORG_B, ScopeEntityID: null },
            { ID: G_GLOBAL, Name: 'Global Canon', Status: 'Active', ScopeRecordID: null, ScopeEntityID: null },
            { ID: G_ENTITY_ONLY, Name: 'Entity Scoped Canon', Status: 'Active', ScopeRecordID: null, ScopeEntityID: ENTITY_ID },
        ] as unknown as typeof GraphEngine.Instance.Graphs);
        const loadedSpy = vi.spyOn(GraphEngine.Instance, 'Loaded', 'get').mockReturnValue(true);

        try {
            const { Service, Calls } = fixedService(expansion, seeds);
            const provider = new GraphSearchProvider(Service);

            // Missing PrimaryScopeRecordID without includeGlobalGraphs -> fails closed
            const noOrg = await provider.Search('Open AR', 10, undefined, caller, {
                Graphs: [],
                ScopeConfig: { tenantScopedGraphs: true },
            });
            expect(noOrg).toEqual([]);
            expect(Calls).toHaveLength(0);

            // Unloaded GraphEngine -> fails closed even if Graphs getter holds rows
            loadedSpy.mockReturnValueOnce(false);
            const unloaded = await provider.Search('Open AR', 10, undefined, caller, {
                Graphs: [],
                ScopeConfig: { tenantScopedGraphs: true },
                Context: { PrimaryScopeRecordID: ORG_A },
            });
            expect(unloaded).toEqual([]);
            expect(Calls).toHaveLength(0);

            // Tenant A only (no global, no entity-only)
            await provider.Search('Open AR', 10, undefined, caller, {
                Graphs: [],
                ScopeConfig: { tenantScopedGraphs: true },
                Context: { PrimaryScopeRecordID: ORG_A },
            });
            expect(Calls).toHaveLength(1);
            expect(Calls[0].GraphNames).toEqual([G_ORG_A]);

            // Tenant A + includeGlobalGraphs excludes entity-scoped graph (ScopeRecordID null, ScopeEntityID non-null)
            await provider.Search('Open AR', 10, undefined, caller, {
                Graphs: [],
                ScopeConfig: { tenantScopedGraphs: true, includeGlobalGraphs: true },
                Context: { PrimaryScopeRecordID: ORG_A },
            });
            expect(Calls).toHaveLength(2);
            expect(Calls[1].GraphNames).toEqual([G_ORG_A, G_GLOBAL]);

            // TenantScoped + legacy graphNames without Graphs ignores legacy names instead of intersecting to []
            await provider.Search('Open AR', 10, undefined, caller, {
                ScopeConfig: { tenantScopedGraphs: true, graphNames: ['Legacy Name'] },
                Context: { PrimaryScopeRecordID: ORG_A },
            });
            expect(Calls).toHaveLength(3);
            expect(Calls[2].GraphNames).toEqual([G_ORG_A]);

            // Empty graphIdDimension + includeGlobalGraphs still fails closed (dimension is an allowlist)
            const emptyDimWithGlobal = await provider.Search('Open AR', 10, undefined, caller, {
                Graphs: [],
                ScopeConfig: { graphIdDimension: 'EntitledGraphIDs', tenantScopedGraphs: true, includeGlobalGraphs: true },
                Context: { PrimaryScopeRecordID: ORG_A, SecondaryScopes: { EntitledGraphIDs: [] } },
            });
            expect(emptyDimWithGlobal).toEqual([]);
            expect(Calls).toHaveLength(3);

            // TenantScopedGraphs + governed Graphs rows strictly INTERSECTS (never replaces or widens past governed rows)
            await provider.Search('Open AR', 10, undefined, caller, {
                Graphs: [
                    { GraphID: G_ORG_B, GraphName: 'Org B Canon', Priority: 10 },
                    { GraphID: G_GLOBAL, GraphName: 'Global Canon', Priority: 20 },
                ],
                ScopeConfig: { tenantScopedGraphs: true, includeGlobalGraphs: true },
                Context: { PrimaryScopeRecordID: ORG_A },
            });
            expect(Calls).toHaveLength(4);
            expect(Calls[3].GraphNames).toEqual([G_GLOBAL]);

            // PrimaryScopeEntityID must match ScopeEntityID (different entity fails closed)
            const G_ORG_A_ENTITY_OTHER = '8F97B4EA-9500-45CB-A53C-C5F67047EB9B';
            const G_ORG_A_DISABLED = '90A8C5FB-A611-46DC-B64D-D6078158FC0C';
            const ENTITY_A = '11111111-1111-4111-8111-1111111111AA';
            const ENTITY_OTHER = '22222222-2222-4222-8222-2222222222BB';
            graphsSpy.mockReturnValue([
                { ID: G_ORG_A, Name: 'Org A Active', Status: 'Active', ScopeRecordID: ORG_A, ScopeEntityID: ENTITY_A },
                { ID: G_ORG_A_ENTITY_OTHER, Name: 'Org A Wrong Entity', Status: 'Active', ScopeRecordID: ORG_A, ScopeEntityID: ENTITY_OTHER },
                { ID: G_ORG_A_DISABLED, Name: 'Org A Disabled', Status: 'Disabled', ScopeRecordID: ORG_A, ScopeEntityID: ENTITY_A },
            ] as unknown as typeof GraphEngine.Instance.Graphs);

            await provider.Search('Open AR', 10, undefined, caller, {
                Graphs: [],
                ScopeConfig: { tenantScopedGraphs: true },
                Context: { PrimaryScopeRecordID: ORG_A, PrimaryScopeEntityID: ENTITY_A },
            });
            expect(Calls).toHaveLength(5);
            expect(Calls[4].GraphNames).toEqual([G_ORG_A]);

            // graphIdDimension + tenantScopedGraphs intersect when no governed rows exist
            await provider.Search('Open AR', 10, undefined, caller, {
                Graphs: [],
                ScopeConfig: { graphIdDimension: 'EntitledGraphIDs', tenantScopedGraphs: true },
                Context: {
                    PrimaryScopeRecordID: ORG_A,
                    PrimaryScopeEntityID: ENTITY_A,
                    SecondaryScopes: { EntitledGraphIDs: [G_ORG_A, G_ORG_B] },
                },
            });
            expect(Calls).toHaveLength(6);
            expect(Calls[5].GraphNames).toEqual([G_ORG_A]);

            // Direct caller passing Graphs: [] WITH hasGovernedGraphRows=true still fails closed even with dynamic keys
            const retiredGoverned = await provider.Search('Open AR', 10, undefined, caller, {
                Graphs: [],
                ScopeConfig: { hasGovernedGraphRows: true, tenantScopedGraphs: true },
                Context: { PrimaryScopeRecordID: ORG_A, PrimaryScopeEntityID: ENTITY_A },
            });
            expect(retiredGoverned).toEqual([]);
            expect(Calls).toHaveLength(6);
        } finally {
            loadedSpy.mockRestore();
            graphsSpy.mockRestore();
        }
    });

    it('supports ScopeConfig.graphEntityNames to override scopeConstraints.Entities on hybrid scopes while intersecting caller EntityNames and failing closed on empty array', async () => {
        const { Service } = fixedService(expansion, seeds);
        const provider = new GraphSearchProvider(Service);

        // 1. Without graphEntityNames, hybrid scopeConstraints.Entities=['Accounts'] filters out graph hits
        const withoutOverride = await provider.Search('Open AR', 10, undefined, caller, {
            Entities: [{ EntityName: 'Accounts', EntityID: 'ent-acc' }],
        });
        expect(withoutOverride).toEqual([]);

        // 2. With ScopeConfig.graphEntityNames, Graph lane admits configured entities despite scopeConstraints.Entities
        const withOverride = await provider.Search('Open AR', 10, undefined, caller, {
            Entities: [{ EntityName: 'Accounts', EntityID: 'ent-acc' }],
            ScopeConfig: { graphEntityNames: ['MJ: Queries'] },
        });
        expect(withOverride.map((r) => r.RecordID)).toEqual(['query-002']);

        // 3. Caller filters.EntityNames still intersects with ScopeConfig.graphEntityNames
        const intersected = await provider.Search(
            'Open AR',
            10,
            { EntityNames: ['MJ: Entity Alternate Base Views'] },
            caller,
            {
                Entities: [{ EntityName: 'Accounts', EntityID: 'ent-acc' }],
                ScopeConfig: { graphEntityNames: ['MJ: Queries', 'MJ: Entity Alternate Base Views'] },
            },
        );
        expect(intersected.map((r) => r.RecordID)).toEqual(['view-001', 'view-rev']);

        // 4. Explicit empty ScopeConfig.graphEntityNames fails closed to []
        const emptyOverride = await provider.Search('Open AR', 10, undefined, caller, {
            ScopeConfig: { graphEntityNames: [] },
        });
        expect(emptyOverride).toEqual([]);
    });
});
