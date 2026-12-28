import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { FormatGraphNodeKey } from '../../graph/BaseGraphEdgeProvider';
import { GraphEngine } from '../../graph/GraphEngine';
import { CanonGraphEngine } from '../../engines/CanonGraphEngine';
import { RankSourcesForConcepts } from '../../graph/ConceptAuthorityResolver';

const USER_CLAIRE = {
    ID: 'ab120000-0000-4000-8000-000000000001',
    Name: 'Claire Dubois',
    Email: 'claire.dubois@cheese-federation.org',
    Type: 'User',
    UserRoles: [{ Role: 'User', RoleID: 'role-user' }],
} as unknown as UserInfo;

const CANON_GRAPH_ID = 'ab120000-0000-4000-8000-000000001000';
const SHARED_CONCEPT_1 = 'ab120000-0000-4000-8000-000000002001';
const SHARED_CONCEPT_2 = 'ab120000-0000-4000-8000-000000002002';

function makeGraphProvider(
    tag: string,
    runViewImpl: (q: { EntityName: string; ExtraFilter?: string }) => Promise<{ Success: boolean; Results: unknown[]; ErrorMessage?: string }>,
): IMetadataProvider {
    const fieldStub = (fieldName: string) => ({
        Name: fieldName,
        IsPrimaryKey: fieldName === 'ID',
        IsNameField: fieldName === 'Name',
        AllowsNull: true,
        EntityFieldPermissions: [],
        UserCanRead: () => true,
        GetUserPermissions: () => ({ CanRead: true, CanUpdate: true }),
    });
    const entityStub = (name: string) => ({
        ID: `ent-${name}`,
        Name: name,
        AllowAllRowsAPI: true,
        FirstPrimaryKey: fieldStub('ID'),
        NameField: fieldStub('Name'),
        PrimaryKeys: [fieldStub('ID')],
        Fields: ['ID', 'GraphID', 'Name', 'Synonyms', 'Description', 'Status', 'ParentID', 'AuthorityTierID'].map(fieldStub),
        GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
        GetUserRowLevelSecurityFilter: () => null,
        UserExemptFromRowLevelSecurity: () => true,
        IsFieldReadableByUser: () => true,
    });
    const entities = [
        entityStub('MJ: Graphs'),
        entityStub('MJ: Graph Types'),
        entityStub('MJ: Graph Concepts'),
        entityStub('MJ: Graph Edges'),
        entityStub('MJ: Graph Edge Types'),
        entityStub('MJ: Graph Edge Type Endpoints'),
        entityStub('MJ: Graph Edge Providers'),
        entityStub('MJ: Graph Authority Tiers'),
        entityStub('MJ: Content Sources'),
        entityStub('MJ: Content Items'),
    ];
    return {
        InstanceConnectionString: `postgres://${tag}-${Math.random().toString(36).slice(2)}.invalid/mj`,
        ProviderType: 'Database',
        Entities: entities,
        EntityByName: (name: string) => entities.find((e) => e.Name === name),
        EntityByID: (id: string) => entities.find((e) => e.ID === id),
        RunView: vi.fn(runViewImpl),
        RunViews: vi.fn((qs: Array<{ EntityName: string; ExtraFilter?: string }>) => Promise.all(qs.map(runViewImpl))),
        RunQuery: vi.fn(async () => ({ Success: true, Results: [] })),
        RunQueries: vi.fn(async () => []),
    } as unknown as IMetadataProvider;
}

describe('Round 12 MJCoreEntities Graph & Canon isolation (Astra H10, Opus H5/M4/M10)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Opus H5: Preload mode with two providers sharing MJ Canon graph ID serves strictly isolated edges', async () => {
        const graphA = { ID: CANON_GRAPH_ID, Name: 'MJ Canon', LoadMode: 'Preload', Status: 'Active', ScopeEntityID: null };
        const graphB = { ID: CANON_GRAPH_ID, Name: 'MJ Canon', LoadMode: 'Preload', Status: 'Active', ScopeEntityID: null };
        const conceptsA = [
            { ID: SHARED_CONCEPT_1, GraphID: CANON_GRAPH_ID, Name: 'Tenant A Concept 1', Status: 'Approved' },
            { ID: SHARED_CONCEPT_2, GraphID: CANON_GRAPH_ID, Name: 'Tenant A Concept 2', Status: 'Approved' },
        ];
        const conceptsB = [
            { ID: SHARED_CONCEPT_1, GraphID: CANON_GRAPH_ID, Name: 'ICF Comté Cave', Status: 'Approved' },
            { ID: SHARED_CONCEPT_2, GraphID: CANON_GRAPH_ID, Name: 'ICF Humidity Policy', Status: 'Approved' },
        ];
        const conceptEntityId = 'ent-MJ: Graph Concepts';
        const edgesA = [
            {
                ID: 'ab120000-0000-4000-8000-000000003001',
                GraphID: CANON_GRAPH_ID,
                SourceEntityID: conceptEntityId,
                SourceRecordID: SHARED_CONCEPT_1,
                TargetEntityID: conceptEntityId,
                TargetRecordID: SHARED_CONCEPT_2,
                EdgeTypeID: 'et-1',
                Label: 'SECRET TENANT A EDGE TEXT — MUST NEVER REACH TENANT B',
                Status: 'Approved',
            },
        ];
        const edgesB = [
            {
                ID: 'ab120000-0000-4000-8000-000000003002',
                GraphID: CANON_GRAPH_ID,
                SourceEntityID: conceptEntityId,
                SourceRecordID: SHARED_CONCEPT_1,
                TargetEntityID: conceptEntityId,
                TargetRecordID: SHARED_CONCEPT_2,
                EdgeTypeID: 'et-1',
                Label: 'ICF Tenant B Affinage Edge',
                Status: 'Approved',
            },
        ];

        const provA = makeGraphProvider('tenant-a-edges', async (q) => {
            if (q.EntityName === 'MJ: Graphs') return { Success: true, Results: [graphA] };
            if (q.EntityName === 'MJ: Graph Concepts') return { Success: true, Results: conceptsA };
            if (q.EntityName === 'MJ: Graph Edges') return { Success: true, Results: edgesA };
            return { Success: true, Results: [] };
        });
        const provB = makeGraphProvider('tenant-b-edges', async (q) => {
            if (q.EntityName === 'MJ: Graphs') return { Success: true, Results: [graphB] };
            if (q.EntityName === 'MJ: Graph Concepts') return { Success: true, Results: conceptsB };
            if (q.EntityName === 'MJ: Graph Edges') return { Success: true, Results: edgesB };
            return { Success: true, Results: [] };
        });

        const engine = GraphEngine.Instance;
        vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue(provA);
        vi.spyOn(engine, 'Graphs', 'get').mockReturnValue([graphA] as never);
        vi.spyOn(engine, 'EdgeTypes', 'get').mockReturnValue([{ ID: 'et-1', Name: 'Requires' }] as never);
        vi.spyOn(engine, 'CheckGraphPermission').mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(USER_CLAIRE);
        vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((prov) => ({
            RunView: (prov as unknown as { RunView: typeof RunView.prototype.RunView }).RunView,
        }) as unknown as RunView);

        const frontier = [{ EntityName: 'MJ: Graph Concepts', EntityID: conceptEntityId, RecordID: SHARED_CONCEPT_1 }];
        const frontierKeys = new Set([FormatGraphNodeKey(conceptEntityId, SHARED_CONCEPT_1)]);

        // Seed primary Preload edge cache via Provider A
        const loadedEdgesA = await (
            engine as unknown as {
                loadStoredEdges: (
                    g: typeof graphA,
                    f: typeof frontier,
                    fk: Set<string>,
                    o: Record<string, unknown>,
                    p: UserInfo[],
                    prov: IMetadataProvider,
                ) => Promise<Array<{ Label?: string }>>;
            }
        ).loadStoredEdges(graphA, frontier, frontierKeys, {}, [USER_CLAIRE], provA);
        expect(loadedEdgesA.map((e) => e.Label)).toEqual(['SECRET TENANT A EDGE TEXT — MUST NEVER REACH TENANT B']);

        // Tenant B queries the SAME graph ID in Preload mode — MUST bypass primary preload cache and return Tenant B edges!
        const loadedEdgesB = await (
            engine as unknown as {
                loadStoredEdges: (
                    g: typeof graphB,
                    f: typeof frontier,
                    fk: Set<string>,
                    o: Record<string, unknown>,
                    p: UserInfo[],
                    prov: IMetadataProvider,
                ) => Promise<Array<{ Label?: string }>>;
            }
        ).loadStoredEdges(graphB, frontier, frontierKeys, {}, [USER_CLAIRE], provB);
        expect(loadedEdgesB.map((e) => e.Label)).toEqual(['ICF Tenant B Affinage Edge']);
        expect(JSON.stringify(loadedEdgesB)).not.toContain('SECRET TENANT A EDGE TEXT');
    });

    it('Opus M10: clears in-flight concept load promise in .finally() so a single ECONNRESET does not poison subsequent loads', async () => {
        const provA = makeGraphProvider('primary-m10', async () => ({ Success: true, Results: [] }));
        let conceptAttempts = 0;
        const provB = makeGraphProvider('transient-econnreset', async (q) => {
            if (q.EntityName === 'MJ: Graphs') {
                return {
                    Success: true,
                    Results: [{ ID: CANON_GRAPH_ID, Name: 'MJ Canon', Status: 'Active', LoadMode: 'OnDemand', ScopeEntityID: null }],
                };
            }
            if (q.EntityName === 'MJ: Graph Concepts') {
                conceptAttempts++;
                if (conceptAttempts === 1) {
                    throw new Error('read ECONNRESET');
                }
                return {
                    Success: true,
                    Results: [{ ID: SHARED_CONCEPT_1, GraphID: CANON_GRAPH_ID, Name: 'ICF Gruyère', Status: 'Approved' }],
                };
            }
            return { Success: true, Results: [] };
        });
        const engine = GraphEngine.Instance;
        vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue(provA);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(USER_CLAIRE);
        vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((prov) => ({
            RunView: (prov as unknown as { RunView: typeof RunView.prototype.RunView }).RunView,
        }) as unknown as RunView);

        // First attempt hits transient ECONNRESET — returns [] without poisoning cache or in-flight map
        const firstAttempt = await engine.EnsureGraphConceptsLoaded(CANON_GRAPH_ID, USER_CLAIRE, provB);
        expect(firstAttempt).toEqual([]);
        expect(engine.GetConceptsForProvider(provB)).toEqual([]);
        // Immediate retry MUST re-attempt the database load and succeed (not reuse rejected/empty promise)!
        const loaded = await engine.EnsureGraphConceptsLoaded(CANON_GRAPH_ID, USER_CLAIRE, provB);
        expect(conceptAttempts).toBe(2);
        expect(loaded.map((c) => c.Name)).toEqual(['ICF Gruyère']);
        expect(engine.GetConceptsForProvider(provB).map((c) => c.Name)).toEqual(['ICF Gruyère']);
    });

    it('Astra H10 / Opus M4: CanonGraphEngine and ConceptAuthorityResolver resolve Tenant B concepts from provider-scoped cache even when primary cache is cold', async () => {
        const provA = makeGraphProvider('primary-cold-h10', async () => ({ Success: true, Results: [] }));
        const provB = makeGraphProvider('secondary-icf-h10', async (q) => {
            if (q.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: SHARED_CONCEPT_1,
                            GraphID: CANON_GRAPH_ID,
                            Name: 'ICF Comté Aging Rule',
                            Description: 'Minimum 12 months at 90% RH.',
                            Status: 'Approved',
                            Synonyms: JSON.stringify(['Comte Cellar Standard']),
                        },
                    ],
                };
            }
            if (q.EntityName === 'MJ: Graphs') {
                return {
                    Success: true,
                    Results: [{ ID: CANON_GRAPH_ID, Name: 'MJ Canon', Status: 'Active', LoadMode: 'OnDemand', GraphTypeID: 'gt-canon', ScopeEntityID: null }],
                };
            }
            if (q.EntityName === 'MJ: Graph Types') {
                return {
                    Success: true,
                    Results: [{ ID: 'gt-canon', Name: 'Canon' }],
                };
            }
            return { Success: true, Results: [] };
        });

        const engine = GraphEngine.Instance;
        vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue(provA);
        vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(engine, 'CanUserReadGraph').mockResolvedValue(true);
        vi.spyOn(engine, 'FilterReadableGraphs').mockResolvedValue([
            { ID: CANON_GRAPH_ID, Name: 'MJ Canon', Status: 'Active', LoadMode: 'OnDemand', GraphTypeID: 'gt-canon', ScopeEntityID: null },
        ] as never);
        // Primary cache is empty (cold)
        vi.spyOn(engine, 'Concepts', 'get').mockReturnValue([]);
        vi.spyOn(engine, 'ConceptsByID', 'get').mockReturnValue(new Map() as never);
        vi.spyOn(engine, 'Graphs', 'get').mockReturnValue([
            { ID: CANON_GRAPH_ID, Name: 'MJ Canon', Status: 'Active', LoadMode: 'OnDemand', GraphTypeID: 'gt-canon', ScopeEntityID: null },
        ] as never);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(USER_CLAIRE);
        vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((prov) => ({
            RunView: (prov as unknown as { RunView: typeof RunView.prototype.RunView }).RunView,
            RunViews: (prov as unknown as { RunViews: typeof RunView.prototype.RunViews }).RunViews,
        }) as unknown as RunView);

        await engine.EnsureGraphConceptsLoaded(CANON_GRAPH_ID, USER_CLAIRE, provB);
        expect(engine.GetConceptsForProvider(provB)).toHaveLength(1);
        expect(engine.ConceptsForGraph(CANON_GRAPH_ID, provB)).toHaveLength(1);
        expect(engine.GetConceptsByIDForProvider(provB).Get(SHARED_CONCEPT_1)?.Name).toBe('ICF Comté Aging Rule');

        // CanonGraphEngine.ResolveConcepts scores Tenant B's concept using provB (not cold primary cache)!
        vi.spyOn(engine, 'GraphTypes', 'get').mockReturnValue([{ ID: 'gt-canon', Name: 'Canon' }] as never);
        const canonEngine = CanonGraphEngine.Instance;
        const resolved = await canonEngine.ResolveConcepts('ICF Comté Aging Rule', USER_CLAIRE, {
            GraphName: 'MJ Canon',
            Provider: provB,
        });
        expect(resolved.Matches.some((m) => m.Node.RecordID === SHARED_CONCEPT_1)).toBe(true);

        // ConceptAuthorityResolver resolves Tenant B's concept ID from provider-scoped cache without skipping!
        const rankings = await RankSourcesForConcepts(
            {
                ConceptIDs: [SHARED_CONCEPT_1],
                Sources: [{ ContentSourceID: 'ab120000-0000-4000-8000-000000009001', Label: 'ICF Cave Handbook' }],
                Provider: provB,
            },
            USER_CLAIRE,
        );
        expect(rankings.some((r) => r.ConceptID === SHARED_CONCEPT_1)).toBe(true);
    });

    it('Astra R13-H6 & R13-M4: secondary provider isolates divergent EdgeTypes/AuthorityTiers/B-only graphs AND ref-keyed provider cache evicts on UnloadGraph', async () => {
        const bOnlyGraphId = 'ab130000-0000-4000-8000-000000009001';
        const bOnlyConceptId = 'ab130000-0000-4000-8000-000000009002';
        const gtCanonBId = 'ab130000-0000-4000-8000-000000009010';
        const etSharedId = 'ab130000-0000-4000-8000-000000009020';
        const tierSharedId = 'ab130000-0000-4000-8000-000000009030';

        const provPrimary = makeGraphProvider('primary-r13-h6', async () => ({ Success: true, Results: [] }));
        let refProviderConceptReads = 0;
        const provBNoConn = makeGraphProvider('secondary-r13-h6', async (q) => {
            if (q.EntityName === 'MJ: Graphs') {
                return {
                    Success: true,
                    Results: [{ ID: bOnlyGraphId, Name: 'ICF Cheese Canon', Status: 'Active', LoadMode: 'OnDemand', GraphTypeID: gtCanonBId, ScopeEntityID: null }],
                };
            }
            if (q.EntityName === 'MJ: Graph Types') {
                return { Success: true, Results: [{ ID: gtCanonBId, Name: 'Canon' }] };
            }
            if (q.EntityName === 'MJ: Graph Edge Types') {
                return { Success: true, Results: [{ ID: etSharedId, Name: 'AgedInCave', InverseName: 'HousesCheese', IsDirected: true }] };
            }
            if (q.EntityName === 'MJ: Graph Authority Tiers') {
                return { Success: true, Results: [{ ID: tierSharedId, Name: 'ICF Master Affineur', Rank: 1, GraphID: bOnlyGraphId }] };
            }
            if (q.EntityName === 'MJ: Graph Concepts') {
                refProviderConceptReads++;
                return {
                    Success: true,
                    Results: [{ ID: bOnlyConceptId, GraphID: bOnlyGraphId, Name: 'ICF Beaufort Alpage', Status: 'Approved', AuthorityTierID: tierSharedId }],
                };
            }
            return { Success: true, Results: [] };
        });
        // Remove InstanceConnectionString so this exercises the WeakMap reference-keyed bucket (Astra R13-M4)!
        delete (provBNoConn as unknown as { InstanceConnectionString?: string }).InstanceConnectionString;

        const engine = GraphEngine.Instance;
        vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue(provPrimary);
        vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(engine, 'CanUserReadGraph').mockResolvedValue(true);
        // Primary singleton holds completely DIFFERENT metadata (no B-only graph, different EdgeType name, different AuthorityTier name)!
        vi.spyOn(engine, 'Graphs', 'get').mockReturnValue([]);
        vi.spyOn(engine, 'GraphTypes', 'get').mockReturnValue([]);
        vi.spyOn(engine, 'EdgeTypes', 'get').mockReturnValue([{ ID: etSharedId, Name: 'PRIMARY_WRONG_EDGE_TYPE', InverseName: 'WRONG' }] as never);
        vi.spyOn(engine, 'AuthorityTiers', 'get').mockReturnValue([{ ID: tierSharedId, Name: 'PRIMARY_WRONG_TIER', Rank: 99 }] as never);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(USER_CLAIRE);
        vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((prov) => ({
            RunView: (prov as unknown as { RunView: typeof RunView.prototype.RunView }).RunView,
            RunViews: (prov as unknown as { RunViews: typeof RunView.prototype.RunViews }).RunViews,
        }) as unknown as RunView);

        // 1. Astra R13-H6: B-only graph + divergent EdgeTypes & AuthorityTiers resolve from provider B, NEVER primary!
        const metaB = await engine.EnsureProviderGraphMetadataLoaded(provBNoConn, USER_CLAIRE);
        expect(metaB.Graphs.map((g) => g.Name)).toEqual(['ICF Cheese Canon']);
        expect(metaB.EdgeTypes.map((e) => e.Name)).toEqual(['AgedInCave']);
        expect(metaB.AuthorityTiers.map((t) => t.Name)).toEqual(['ICF Master Affineur']);

        const resolvedBOnly = await CanonGraphEngine.Instance.ResolveConcepts('ICF Beaufort Alpage', USER_CLAIRE, {
            GraphName: 'ICF Cheese Canon',
            Provider: provBNoConn,
        });
        expect(resolvedBOnly.Matches.some((m) => m.Node.RecordID === bOnlyConceptId)).toBe(true);

        // 2. Astra R13-M4: Ensure -> UnloadGraph -> Ensure on ref-keyed provider (no InstanceConnectionString) MUST perform 2 fresh provider reads!
        engine.UnloadGraph(bOnlyGraphId);
        const beforeReads = refProviderConceptReads;
        await engine.EnsureGraphConceptsLoaded(bOnlyGraphId, USER_CLAIRE, provBNoConn);
        expect(refProviderConceptReads - beforeReads).toBe(1);
        // Cached hit before UnloadGraph performs 0 additional reads
        await engine.EnsureGraphConceptsLoaded(bOnlyGraphId, USER_CLAIRE, provBNoConn);
        expect(refProviderConceptReads - beforeReads).toBe(1);
        // UnloadGraph evicts the generation-versioned ref-keyed cache -> next Ensure MUST re-read from provider!
        engine.UnloadGraph(bOnlyGraphId);
        await engine.EnsureGraphConceptsLoaded(bOnlyGraphId, USER_CLAIRE, provBNoConn);
        expect(refProviderConceptReads - beforeReads).toBe(2);
    });

    it('Round 14 (Astra H5, Opus M2 & L5): isolates secondary EdgeProviders, FindPathBetween / ResolveGraphEndpoint, custom EdgeType filter IDs, and forced refresh metadata invalidation', async () => {
        const bGraphId = 'ab140000-0000-4000-8000-000000009001';
        const bGtCanonId = 'ab140000-0000-4000-8000-000000009010';
        const bEtCustomId = 'ab140000-0000-4000-8000-000000009020';
        const aEtDifferentId = 'ab140000-0000-4000-8000-000000009029';
        const bEpId = 'ab140000-0000-4000-8000-000000009030';
        const aEpId = 'ab140000-0000-4000-8000-000000009039';
        const bConcept1 = 'ab140000-0000-4000-8000-000000009041';
        const bConcept2 = 'ab140000-0000-4000-8000-000000009042';

        let bMetaLoadCount = 0;
        let bGraphName = 'ICF Affineur Canon';
        const capturedEdgeFilters: string[] = [];

        const provPrimary = makeGraphProvider('primary-r14-h5', async () => ({ Success: true, Results: [] }));
        const provB = makeGraphProvider('secondary-r14-h5', async (q) => {
            if (q.EntityName === 'MJ: Graphs') {
                bMetaLoadCount++;
                return {
                    Success: true,
                    Results: [{ ID: bGraphId, Name: bGraphName, Status: 'Active', LoadMode: 'OnDemand', GraphTypeID: bGtCanonId, ScopeEntityID: null }],
                };
            }
            if (q.EntityName === 'MJ: Graph Types') {
                return { Success: true, Results: [{ ID: bGtCanonId, Name: 'Canon' }] };
            }
            if (q.EntityName === 'MJ: Graph Edge Types') {
                return {
                    Success: true,
                    Results: [{ ID: bEtCustomId, Name: 'PairedWithWine', InverseName: 'PairedWithCheese', IsDirected: true }],
                };
            }
            if (q.EntityName === 'MJ: Graph Edge Providers') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: bEpId,
                            GraphID: bGraphId,
                            Name: 'ICF Secondary Derived Provider',
                            DriverClass: 'ICFSecondaryDerivedEdgeProvider',
                            IsActive: true,
                            Status: 'Active',
                        },
                    ],
                };
            }
            if (q.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: [
                        { ID: bConcept1, GraphID: bGraphId, Name: 'Comte 24m', Status: 'Approved' },
                        { ID: bConcept2, GraphID: bGraphId, Name: 'Vin Jaune', Status: 'Approved' },
                    ],
                };
            }
            if (q.EntityName === 'MJ: Graph Edges') {
                capturedEdgeFilters.push(String(q.ExtraFilter ?? ''));
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        });

        const engine = GraphEngine.Instance;
        vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue(provPrimary);
        vi.spyOn(engine, 'CanUserReadGraph').mockResolvedValue(true);
        // Primary singleton holds DIFFERENT EdgeType ID under the same name, NO B-only graph, and a Tenant A EdgeProvider!
        vi.spyOn(engine, 'Graphs', 'get').mockReturnValue([]);
        vi.spyOn(engine, 'GraphTypes', 'get').mockReturnValue([]);
        vi.spyOn(engine, 'EdgeTypes', 'get').mockReturnValue([
            { ID: aEtDifferentId, Name: 'PairedWithWine', InverseName: 'WRONG', IsDirected: true },
        ] as never);
        vi.spyOn(engine, 'EdgeProviders', 'get').mockReturnValue([
            { ID: aEpId, GraphID: bGraphId, Name: 'Tenant A Primary Provider', DriverClass: 'TenantAPrimaryDerived', IsActive: true, Status: 'Active' },
        ] as never);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(USER_CLAIRE);
        vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((prov) => ({
            RunView: (prov as unknown as { RunView: typeof RunView.prototype.RunView }).RunView,
            RunViews: (prov as unknown as { RunViews: typeof RunView.prototype.RunViews }).RunViews,
        }) as unknown as RunView);

        // 1. Astra R14-H5: Secondary metadata bundle loads B's EdgeProviders (NOT Tenant A's!)
        const metaB1 = await engine.EnsureProviderGraphMetadataLoaded(provB, USER_CLAIRE);
        expect(metaB1.EdgeProviders.map((ep) => ep.ID)).toEqual([bEpId]);
        expect(metaB1.EdgeProviders.map((ep) => ep.ID)).not.toContain(aEpId);

        // 2. Opus R14-M2: ResolveGraphEndpoint resolves B-only graph even when primary Graphs is empty!
        const endpoint = await CanonGraphEngine.Instance.ResolveGraphEndpoint(
            { Concept: 'Comte 24m' },
            'ICF Affineur Canon',
            USER_CLAIRE,
            { Provider: provB },
        );
        expect(endpoint.Status).toBe('Resolved');
        expect(endpoint.Node?.RecordID).toBe(bConcept1);

        // 3. Opus R14-M2: Stored-edge query with custom EdgeType name 'PairedWithWine' on provB MUST use bEtCustomId (NOT aEtDifferentId!)
        capturedEdgeFilters.length = 0;
        await engine.GetEdgesForNodes(
            'ICF Affineur Canon',
            [{ EntityName: 'MJ: Graph Concepts', RecordID: bConcept1 }],
            { EdgeTypes: ['PairedWithWine'] },
            USER_CLAIRE,
            provB,
        );
        expect(capturedEdgeFilters.length).toBeGreaterThan(0);
        expect(capturedEdgeFilters.some((f) => f.toLowerCase().includes(bEtCustomId.toLowerCase()))).toBe(true);
        expect(capturedEdgeFilters.some((f) => f.toLowerCase().includes(aEtDifferentId.toLowerCase()))).toBe(false);

        // 4. Opus R14-L5: Forced refresh invalidates secondary graph metadata cache so next read fetches updated B metadata!
        const loadsBeforeRefresh = bMetaLoadCount;
        bGraphName = 'ICF Affineur Canon v2';
        await engine.Config(true, USER_CLAIRE, provPrimary);
        const metaB2 = await engine.EnsureProviderGraphMetadataLoaded(provB, USER_CLAIRE);
        expect(bMetaLoadCount).toBeGreaterThan(loadsBeforeRefresh);
        expect(metaB2.Graphs[0]?.Name).toBe('ICF Affineur Canon v2');

        // 5. Round 15 Hardening (Opus M5/M6 / Astra M8):
        //    (a) IsSecondaryGraphProvider distinguishes secondary provB from primary provPrimary.
        expect(engine.IsSecondaryGraphProvider(provPrimary)).toBe(false);
        expect(engine.IsSecondaryGraphProvider(provB)).toBe(true);
        //    (b) Entity event on 'MJ: Graph Edge Providers' invalidates secondary graph metadata!
        const loadsBeforeProviderEvent = bMetaLoadCount;
        const handleEvent = (
            engine as unknown as {
                HandleIndividualBaseEntityEvent: (ev: { type: string; baseEntity: { EntityInfo: { Name: string }; ProviderToUse?: unknown } }) => Promise<boolean>;
            }
        ).HandleIndividualBaseEntityEvent.bind(engine);
        await handleEvent({
            type: 'save',
            baseEntity: { EntityInfo: { Name: 'MJ: Graph Edge Providers' }, ProviderToUse: provB },
        });
        await engine.EnsureProviderGraphMetadataLoaded(provB, USER_CLAIRE);
        expect(bMetaLoadCount).toBeGreaterThan(loadsBeforeProviderEvent);
    });

    it('Opus R16-M5: secondary database provider loads MJ: Queries fingerprint via RunView (hiding edited Stale queries) and omits missing ApprovedFingerprint on fallback', async () => {
        const engine = GraphEngine.Instance;
        const { CanonMemberAdapterRegistry } = await import('../../graph/canon-members/CanonMemberAdapterRegistry');
        const { LoadCoreCanonMemberAdapters } = await import('../../graph/canon-members/CoreCanonMemberAdapters');
        const { IsCanonStateAdmitted } = await import('../../graph/canon-members/BaseCanonMemberAdapter');
        LoadCoreCanonMemberAdapters();
        const queryAdapter = CanonMemberAdapterRegistry.Instance.GetAdapter('MJ: Queries')!;

        const editedQueryId = 'ab160000-0000-4000-8000-000000009001';
        const provEditedDb = makeGraphProvider('secondary-edited-query', async (q) => {
            if (q.EntityName === 'MJ: Queries') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: editedQueryId,
                            Name: 'ICF Cave Yield',
                            Status: 'Approved',
                            ApprovedFingerprint: 'sha256-old-approved-fingerprint-before-edit',
                            ApprovedAt: new Date('2026-06-01T00:00:00Z'),
                            ApprovedByUserID: USER_CLAIRE.ID,
                            SQL: 'SELECT * FROM __mj.vwCheeseBatches -- EDITED AFTER APPROVAL',
                            UsesTemplate: false,
                            ExternalDataSourceID: null,
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        });
        (provEditedDb.Entities as unknown[]).push({ ID: 'ent-MJ: Queries', Name: 'MJ: Queries' });
        vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((prov) => ({
            RunView: (prov as unknown as { RunView: typeof RunView.prototype.RunView }).RunView,
        }) as unknown as RunView);

        // 1. Secondary DB with edited SQL & mismatched stored ApprovedFingerprint MUST evaluate Stale (hidden by default)!
        const queryInfoStub = {
            ID: editedQueryId,
            Name: 'ICF Cave Yield',
            Status: 'Approved',
            SQL: 'SELECT * FROM __mj.vwCheeseBatches -- EDITED AFTER APPROVAL',
            UsesTemplate: false,
            UserCanRun: () => true,
        } as unknown as Parameters<typeof engine.LoadSecondaryQueryEvaluationInput>[0];
        const loadedInput = await engine.LoadSecondaryQueryEvaluationInput(
            queryInfoStub,
            provEditedDb as never,
            USER_CLAIRE,
            queryAdapter.RequiredFields,
        );
        const evalEdited = await queryAdapter.Evaluate(loadedInput.Record, {
            Provider: provEditedDb,
            QueryRows: loadedInput.QueryRows,
        });
        expect(evalEdited.State).toBe('Stale');
        expect(IsCanonStateAdmitted(evalEdited.State, { IncludeProposed: false, StaleMemberPolicy: 'Hide' })).toBe(false);

        // 2. Fallback when MJ: Queries RunView is unavailable and QueryInfo lacks ApprovedFingerprint
        //    MUST omit the key so QueryCanonMemberAdapter fails closed as 'Stale' (never falsely 'Approved')!
        const provNoQueriesEntity = makeGraphProvider('secondary-no-queries-meta', async () => ({ Success: true, Results: [] }));
        const fallbackInput = await engine.LoadSecondaryQueryEvaluationInput(
            queryInfoStub,
            provNoQueriesEntity as never,
            USER_CLAIRE,
            queryAdapter.RequiredFields,
        );
        expect('ApprovedFingerprint' in (fallbackInput.Record as Record<string, unknown>)).toBe(false);
        const evalFallback = await queryAdapter.Evaluate(fallbackInput.Record, {
            Provider: provNoQueriesEntity,
            QueryRows: fallbackInput.QueryRows,
        });
        expect(evalFallback.State).toBe('Stale');
        expect(IsCanonStateAdmitted(evalFallback.State, { IncludeProposed: false, StaleMemberPolicy: 'Hide' })).toBe(false);
    });
});
