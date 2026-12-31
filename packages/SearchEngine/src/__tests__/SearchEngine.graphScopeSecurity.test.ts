import { describe, it, expect, vi, afterEach } from 'vitest';
import { EntityInfo, IMetadataProvider, RunViewParams, RunViewResult, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
    GraphEngine,
    SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY,
    SearchEngineBase,
    type MJGraphEntity,
    type MJSearchProviderEntity,
    type MJSearchScopeEntity,
    type MJSearchScopeEntityEntity,
    type MJSearchScopeGraphEntity,
    type MJSearchScopeProviderEntity,
} from '@memberjunction/core-entities';
import {
    BaseSearchProvider,
    GraphSearchProvider,
    SCOPE_GRAPHS_LOAD_FAILED_NOTICE,
    ScopeDimensionResolver,
    SearchEngine,
    type LaneKind,
    type ScopeConstraints,
    type SearchEngineProviderEntry,
    type SearchFilters,
    type SearchResultItem,
    type SearchSource,
} from '../index';
import type { IGraphExpansionService } from '@memberjunction/core-entities';

const SCOPE_ID = '11111111-1111-4000-8000-000000000101';
const PROV_ID = '11111111-1111-4000-8000-000000000102';
const ENTITY_PROV_ID = '11111111-1111-4000-8000-000000000103';
const ACCOUNTS_ENTITY_ID = '11111111-1111-4000-8000-000000000104';
const GRAPH_READABLE_ACTIVE = '22222222-2222-4000-8000-000000000201';
const GRAPH_UNREADABLE = '22222222-2222-4000-8000-000000000202';
const GRAPH_READABLE_INACTIVE = '22222222-2222-4000-8000-000000000203';
const GRAPH_COLLISION_NAME = '22222222-2222-4000-8000-000000000204';

class TestProbeSearchEngine extends SearchEngine {
    private readonly _provider: IMetadataProvider;
    public constructor(provider: IMetadataProvider, entries: SearchEngineProviderEntry | SearchEngineProviderEntry[]) {
        super();
        this._provider = provider;
        this.configureProbeProviders(Array.isArray(entries) ? entries : [entries]);
    }
    protected override get ProviderToUse(): IMetadataProvider {
        return this._provider;
    }
    protected override async explainEntitlement() {
        return {
            Allowed: true,
            Level: 'Search' as const,
            Source: 'DirectGrant' as const,
            Reason: 'test grant',
            Principals: { UserID: 'u-1', AgentID: null, SkillID: null, PrimaryScopeRecordID: null },
        };
    }
}

class StubEntitySearchProvider extends BaseSearchProvider {
    public readonly SourceType: SearchSource = 'entity';
    public override readonly ConsumesLaneKinds: readonly LaneKind[] = ['Entity'];
    public override readonly AppliesLaneExtraFilter = true;
    public Calls: Array<{ query: string; constraints: ScopeConstraints | undefined }> = [];
    private readonly _hits: SearchResultItem[];

    public constructor(hits: SearchResultItem[]) {
        super();
        this._hits = hits;
    }

    public override IsAvailable(): boolean {
        return true;
    }

    public async Search(
        query: string,
        _topK: number,
        _filters: SearchFilters | undefined,
        _contextUser: UserInfo,
        scopeConstraints?: ScopeConstraints,
    ): Promise<SearchResultItem[]> {
        this.Calls.push({ query, constraints: scopeConstraints });
        return this._hits.map((h) => ({ ...h }));
    }
}

function makeUser(id: string): UserInfo {
    return new UserInfo(undefined, { ID: id, Name: `User ${id}`, Email: `${id}@example.com`, Type: 'User', UserRoles: [] });
}

/**
 * One shared mutable metadata provider for the file: `BaseEngine` binds the first provider it is
 * configured with, so mutating `sharedGraphRows` and calling `GraphEngine.Instance.Config(true, ...)`
 * reloads real `GraphEngine.Instance` rows cleanly for every test in this file.
 */
let sharedGraphRows: Array<{
    ID: string;
    Name: string;
    Status: string;
    ScopeRecordID?: string | null;
    ScopeEntityID?: string | null;
}> = [];

const makeEntityInfo = (id: string, name: string): EntityInfo =>
    ({
        ID: id,
        Name: name,
        DisplayNameOrName: name,
        FirstPrimaryKey: { Name: 'ID' },
        PrimaryKeys: [{ Name: 'ID' }],
        Fields: [],
        AlternateBaseViews: [],
        GetUserPermisions: () => ({ CanRead: true }),
        UserExemptFromRowLevelSecurity: () => true,
        GetEffectiveRowFilterWhereClause: () => '',
        GetEffectiveDeniedReadFields: () => [],
        IsFieldReadableByUser: () => true,
    }) as unknown as EntityInfo;

const sharedEntities: EntityInfo[] = [
    makeEntityInfo(ACCOUNTS_ENTITY_ID, 'Accounts'),
    ...[
        'MJ: Graphs',
        'MJ: Graph Types',
        'MJ: Graph Edge Types',
        'MJ: Graph Edge Type Endpoints',
        'MJ: Graph Edge Providers',
        'MJ: Graph Concepts',
        'MJ: Graph Concept Types',
        'MJ: Graph Authority Tiers',
    ].map((name, i) => makeEntityInfo(`33333333-3333-4000-8000-0000000000${String(10 + i)}`, name)),
];

const sharedRunView = async (params: RunViewParams): Promise<RunViewResult> => {
    let result: Array<Record<string, unknown>> = [];
    if (params.EntityName === 'MJ: Graphs') {
        result = sharedGraphRows.map((g) => ({
            ID: g.ID,
            Name: g.Name,
            GraphTypeID: 'gt-canon',
            LoadMode: 'Preload',
            Status: g.Status,
            ScopeRecordID: g.ScopeRecordID ?? null,
            ScopeEntityID: g.ScopeEntityID ?? null,
        }));
    } else if (params.EntityName === 'MJ: Graph Types') {
        result = [{ ID: 'gt-canon', Name: 'Canon', IsCanon: true }];
    } else if (params.EntityName === 'Accounts') {
        result = [{ ID: 'acct-1', Name: 'Acme Corp' }];
    }
    return {
        Success: true,
        Results: result,
        RowCount: result.length,
        TotalRowCount: result.length,
        ExecutionTime: 0,
        ErrorMessage: '',
        UserViewRunID: '',
    } as RunViewResult;
};

const sharedProvider = {
    Entities: sharedEntities,
    EntityByName: (n: string) => sharedEntities.find((e) => e.Name.toLowerCase() === n.trim().toLowerCase()),
    EntityByID: (id: string) => sharedEntities.find((e) => UUIDsEqual(e.ID, id)),
    RunView: sharedRunView,
    RunViews: (ps: RunViewParams[]) => Promise.all(ps.map((p) => sharedRunView(p))),
    RunQuery: async () => ({ Success: true, Results: [] }),
} as unknown as IMetadataProvider;

function makeGraphProviderMetadata(
    graphRows: Array<{
        ID: string;
        Name: string;
        Status: string;
        ScopeRecordID?: string | null;
        ScopeEntityID?: string | null;
    }>,
): IMetadataProvider {
    sharedGraphRows = graphRows;
    return sharedProvider;
}

function makeProbeEngine(expandMock: IGraphExpansionService, providerOverride?: IMetadataProvider, extraEntries: SearchEngineProviderEntry[] = []): { engine: TestProbeSearchEngine; provider: IMetadataProvider } {
    const provider =
        providerOverride ??
        ({
            ProviderType: 'Database',
            Entities: [],
            EntityByName: () => undefined,
            EntityByID: () => undefined,
            RunView: async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }),
        } as unknown as IMetadataProvider);
    const graphProvider = new GraphSearchProvider(expandMock);
    graphProvider.Provider = provider;
    const graphEntry: SearchEngineProviderEntry = {
        Provider: graphProvider,
        ID: PROV_ID,
        DisplayName: 'Semantic Graph',
        Icon: 'fa-solid fa-diagram-project',
        Priority: 1,
        SupportsPreview: true,
        MaxResultsOverride: null,
        Record: { ID: PROV_ID, Name: 'Graph' } as unknown as MJSearchProviderEntity,
    };
    return {
        engine: new TestProbeSearchEngine(provider, [graphEntry, ...extraEntries]),
        provider,
    };
}

describe('SearchEngine Graph lane security & fail-closed diagnostics (Findings 403, 406, 409, 432, 433, 434, 436)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Finding 403 & 409: ExplainScope omits unreadable bound graphs completely and marks readable inactive graphs Skipped with neutral reason', async () => {
        const caller = makeUser('u-restricted');
        const expand: IGraphExpansionService = {
            ResolveSeeds: async () => [],
            Expand: async () => ({ Nodes: [], Edges: [] }),
        };
        const provider = makeGraphProviderMetadata([
            { ID: GRAPH_UNREADABLE, Name: 'TOP_SECRET_GRAPH', Status: 'Active' },
            { ID: GRAPH_READABLE_INACTIVE, Name: 'Archived Graph', Status: 'Inactive' },
        ]);
        await GraphEngine.Instance.Config(true, caller, provider);
        const { engine } = makeProbeEngine(expand, provider);

        const scope = { ID: SCOPE_ID, Name: 'Mixed Scope', IsGlobal: false, Status: 'Active', ScopeConfig: null, SearchContextConfig: null } as unknown as MJSearchScopeEntity;
        const bundle = {
            Scope: scope,
            Providers: [{ ID: 'sp-1', SearchScopeID: SCOPE_ID, SearchProviderID: PROV_ID, Enabled: true }] as unknown as MJSearchScopeProviderEntity[],
            ExternalIndexes: [],
            Entities: [],
            StorageAccounts: [],
            Graphs: [
                { ID: 'sg-1', SearchScopeID: SCOPE_ID, GraphID: GRAPH_UNREADABLE, Graph: 'TOP_SECRET_GRAPH', Priority: 10 },
                { ID: 'sg-2', SearchScopeID: SCOPE_ID, GraphID: GRAPH_READABLE_INACTIVE, Graph: 'Archived Graph', Priority: 20 },
            ] as unknown as MJSearchScopeGraphEntity[],
        };

        vi.spyOn(SearchEngineBase.Instance, 'Config').mockResolvedValue();
        vi.spyOn(SearchEngineBase.Instance, 'GetActiveScopeByID').mockReturnValue(scope);
        vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(bundle);
        vi.spyOn(SearchEngineBase.Instance, 'IsScopeGraphsLoadFailed').mockReturnValue(false);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockImplementation(async (_u, gid) =>
            gid.toLowerCase() === GRAPH_READABLE_INACTIVE.toLowerCase(),
        );

        // Using REAL GraphEngine.Instance.GetGraph (never returns Inactive graphs!)
        expect(GraphEngine.Instance.GetGraph(GRAPH_READABLE_INACTIVE)).toBeUndefined();

        const [explain] = await engine.ExplainScope({ ScopeIDs: [SCOPE_ID] }, caller);
        // Finding 403: unreadable graph is omitted completely (no name, no ID, no lane)
        const serialized = JSON.stringify(explain);
        expect(serialized).not.toContain('TOP_SECRET_GRAPH');
        expect(serialized.toLowerCase()).not.toContain(GRAPH_UNREADABLE.toLowerCase());

        // Finding 409: readable inactive graph is Skipped with neutral reason, making graph-only scope unreachable
        expect(explain.Lanes).toHaveLength(1);
        expect(explain.Lanes[0].Kind).toBe('Graph');
        expect(explain.Lanes[0].Target).toBe('Archived Graph');
        expect(explain.Lanes[0].Status).toBe('Skipped');
        expect(explain.Lanes[0].Reason).toBe('graph is unavailable for search');
        expect(explain.Reachable).toBe(false);
    });

    it('Finding 406 & 436: IsScopeGraphsLoadFailed(provider) fails closed (ignores legacy ScopeConfig.graphNames) and surfaces diagnostic on BOTH ExplainScope and SearchResult.Notices', async () => {
        const caller = makeUser('u-failclosed');
        const resolveSeedsSpy = vi.fn(async () => []);
        const provider = makeGraphProviderMetadata([{ ID: GRAPH_READABLE_ACTIVE, Name: 'Legacy Graph', Status: 'Active' }]);
        await GraphEngine.Instance.Config(true, caller, provider);
        const { engine } = makeProbeEngine(
            {
                ResolveSeeds: resolveSeedsSpy,
                Expand: async () => ({ Nodes: [], Edges: [] }),
            },
            provider,
        );

        const scope = {
            ID: SCOPE_ID,
            Name: 'Legacy Scope',
            IsGlobal: false,
            Status: 'Active',
            ScopeConfig: JSON.stringify({ graphNames: ['Legacy Graph'] }),
            SearchContextConfig: null,
        } as unknown as MJSearchScopeEntity;
        const bundle = {
            Scope: scope,
            Providers: [{ ID: 'sp-1', SearchScopeID: SCOPE_ID, SearchProviderID: PROV_ID, Enabled: true }] as unknown as MJSearchScopeProviderEntity[],
            ExternalIndexes: [],
            Entities: [],
            StorageAccounts: [],
            Graphs: [],
        };

        vi.spyOn(SearchEngineBase.Instance, 'Config').mockResolvedValue();
        vi.spyOn(SearchEngineBase.Instance, 'GetActiveScopeByID').mockReturnValue(scope);
        vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(bundle);
        const loadFailedSpy = vi.spyOn(SearchEngineBase.Instance, 'IsScopeGraphsLoadFailed').mockImplementation((p) => p === provider);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);

        const [explain] = await engine.ExplainScope({ ScopeIDs: [SCOPE_ID] }, caller);
        expect(explain.Reachable).toBe(false);
        expect(explain.Lanes).toHaveLength(0);
        expect(explain.Diagnostics).toContain(SCOPE_GRAPHS_LOAD_FAILED_NOTICE);
        expect(loadFailedSpy).toHaveBeenCalledWith(provider);

        const result = await engine.Search({ Query: 'revenue', ScopeIDs: [SCOPE_ID], MaxResults: 5 }, caller);
        expect(result.Success).toBe(true);
        expect(result.Results).toHaveLength(0);
        expect(resolveSeedsSpy).not.toHaveBeenCalled();
        expect(result.Notices).toContain(SCOPE_GRAPHS_LOAD_FAILED_NOTICE);
    });

    it('Finding 433 (real GraphEngine.Instance.GetGraph): one Inactive graph does NOT stop a scope from executing its healthy Entity lane on Search, while ExplainScope reports the inactive graph lane Skipped', async () => {
        const caller = makeUser('u-mixed-active-inactive');
        const resolveSeedsSpy = vi.fn(async () => []);
        const provider = makeGraphProviderMetadata([
            { ID: GRAPH_READABLE_INACTIVE, Name: 'Archived Graph', Status: 'Inactive' },
        ]);
        await GraphEngine.Instance.Config(true, caller, provider);

        // Real GraphEngine.Instance.GetGraph NEVER returns Inactive graphs
        expect(GraphEngine.Instance.GetGraph(GRAPH_READABLE_INACTIVE)).toBeUndefined();

        const entityHit: SearchResultItem = {
            ID: 'acct-1',
            EntityName: 'Accounts',
            RecordID: 'acct-1',
            SourceType: 'entity',
            ResultType: 'entity-record',
            Title: 'Acme Corp',
            Snippet: 'Active account hit',
            Score: 0.9,
            ScoreBreakdown: { Entity: 0.9 },
            Tags: [],
            MatchedAt: new Date(),
        };
        const entityProvider = new StubEntitySearchProvider([entityHit]);
        entityProvider.Provider = provider;
        const entityEntry: SearchEngineProviderEntry = {
            Provider: entityProvider,
            ID: ENTITY_PROV_ID,
            DisplayName: 'Database Entities',
            Icon: 'fa-solid fa-table',
            Priority: 2,
            SupportsPreview: true,
            MaxResultsOverride: null,
            Record: { ID: ENTITY_PROV_ID, Name: 'Entity' } as unknown as MJSearchProviderEntity,
        };

        const { engine } = makeProbeEngine(
            {
                ResolveSeeds: resolveSeedsSpy,
                Expand: async () => ({ Nodes: [], Edges: [] }),
            },
            provider,
            [entityEntry],
        );

        const scope = { ID: SCOPE_ID, Name: 'Entity + Inactive Graph Scope', IsGlobal: false, Status: 'Active', ScopeConfig: null, SearchContextConfig: null } as unknown as MJSearchScopeEntity;
        const bundle = {
            Scope: scope,
            Providers: [
                { ID: 'sp-graph', SearchScopeID: SCOPE_ID, SearchProviderID: PROV_ID, Enabled: true },
                { ID: 'sp-entity', SearchScopeID: SCOPE_ID, SearchProviderID: ENTITY_PROV_ID, Enabled: true },
            ] as unknown as MJSearchScopeProviderEntity[],
            ExternalIndexes: [],
            Entities: [
                { ID: 'se-1', SearchScopeID: SCOPE_ID, EntityID: ACCOUNTS_ENTITY_ID, ExtraFilter: null, UserSearchString: null, RequiredMetadataKeys: null },
            ] as unknown as MJSearchScopeEntityEntity[],
            StorageAccounts: [],
            Graphs: [
                { ID: 'sg-inactive', SearchScopeID: SCOPE_ID, GraphID: GRAPH_READABLE_INACTIVE, Graph: 'Archived Graph', Priority: 10 },
            ] as unknown as MJSearchScopeGraphEntity[],
        };

        vi.spyOn(SearchEngineBase.Instance, 'Config').mockResolvedValue();
        vi.spyOn(SearchEngineBase.Instance, 'GetActiveScopeByID').mockReturnValue(scope);
        vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(bundle);
        vi.spyOn(SearchEngineBase.Instance, 'IsScopeGraphsLoadFailed').mockReturnValue(false);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);

        // 1. ExplainScope reports the Entity lane Active AND the Inactive graph lane Skipped with neutral reason
        const [explain] = await engine.ExplainScope({ ScopeIDs: [SCOPE_ID] }, caller);
        expect(explain.Reachable).toBe(true);
        const entityLane = explain.Lanes.find((l) => l.Kind === 'Entity');
        const graphLane = explain.Lanes.find((l) => l.Kind === 'Graph');
        expect(entityLane?.Status).toBe('Active');
        expect(graphLane?.Status).toBe('Skipped');
        expect(graphLane?.Target).toBe('Archived Graph');
        expect(graphLane?.Reason).toBe('graph is unavailable for search');

        // 2. Real Search drops the inactive graph lane and STILL executes the Entity lane, returning its results!
        const searchRes = await engine.Search({ Query: 'Acme', ScopeIDs: [SCOPE_ID], MaxResults: 10 }, caller);
        expect(searchRes.Success).toBe(true);
        expect(entityProvider.Calls).toHaveLength(1);
        expect(searchRes.Results.map((r) => r.RecordID)).toEqual(['acct-1']);
        expect(resolveSeedsSpy).not.toHaveBeenCalled();

        // 3. When the scope has ONLY that inactive graph lane (zero other lanes), Search returns 0 results and ExplainScope is unreachable
        const graphOnlyBundle = {
            ...bundle,
            Providers: [{ ID: 'sp-graph', SearchScopeID: SCOPE_ID, SearchProviderID: PROV_ID, Enabled: true }] as unknown as MJSearchScopeProviderEntity[],
            Entities: [],
        };
        vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(graphOnlyBundle);
        engine.ClearResultCache();

        const [graphOnlyExplain] = await engine.ExplainScope({ ScopeIDs: [SCOPE_ID] }, caller);
        expect(graphOnlyExplain.Reachable).toBe(false);
        expect(graphOnlyExplain.Lanes).toHaveLength(1);
        expect(graphOnlyExplain.Lanes[0].Status).toBe('Skipped');
        expect(graphOnlyExplain.Lanes[0].Reason).toBe('graph is unavailable for search');

        const graphOnlySearch = await engine.Search({ Query: 'Acme', ScopeIDs: [SCOPE_ID], MaxResults: 10 }, caller);
        expect(graphOnlySearch.Success).toBe(true);
        expect(graphOnlySearch.Results).toHaveLength(0);
    });

    it('Finding 434 (real GraphEngine.Instance.GetGraph): matches ID before Name so a graph named with another graph UUID cannot capture an ID lookup', async () => {
        const caller = makeUser('u-id-precedence');
        const provider = makeGraphProviderMetadata([
            // Intentionally place the colliding-name graph FIRST so a single-pass scan would pick it erroneously!
            { ID: GRAPH_COLLISION_NAME, Name: GRAPH_READABLE_ACTIVE, Status: 'Active' },
            { ID: GRAPH_READABLE_ACTIVE, Name: 'True Target Graph', Status: 'Active' },
        ]);
        await GraphEngine.Instance.Config(true, caller, provider);

        const resolved = GraphEngine.Instance.GetGraph(GRAPH_READABLE_ACTIVE);
        expect(resolved).toBeDefined();
        expect(UUIDsEqual(resolved!.ID, GRAPH_READABLE_ACTIVE)).toBe(true);
        expect(resolved!.Name).toBe('True Target Graph');
    });

    it('Finding 432: ScopeConfig.hasGovernedGraphRows=true blocks legacy ScopeConfig.graphNames fallback even when bundle.Graphs is empty', async () => {
        const caller = makeUser('u-has-governed');
        const resolveSeedsSpy = vi.fn(async () => []);
        const provider = makeGraphProviderMetadata([{ ID: GRAPH_READABLE_ACTIVE, Name: 'Legacy Graph', Status: 'Active' }]);
        await GraphEngine.Instance.Config(true, caller, provider);
        const { engine } = makeProbeEngine(
            {
                ResolveSeeds: resolveSeedsSpy,
                Expand: async () => ({ Nodes: [], Edges: [] }),
            },
            provider,
        );

        const scope = {
            ID: SCOPE_ID,
            Name: 'Migrated Empty Scope',
            IsGlobal: false,
            Status: 'Active',
            ScopeConfig: JSON.stringify({
                [SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY]: true,
                graphNames: ['Legacy Graph'],
            }),
            SearchContextConfig: null,
        } as unknown as MJSearchScopeEntity;
        const bundle = {
            Scope: scope,
            Providers: [{ ID: 'sp-1', SearchScopeID: SCOPE_ID, SearchProviderID: PROV_ID, Enabled: true }] as unknown as MJSearchScopeProviderEntity[],
            ExternalIndexes: [],
            Entities: [],
            StorageAccounts: [],
            Graphs: [],
        };

        vi.spyOn(SearchEngineBase.Instance, 'Config').mockResolvedValue();
        vi.spyOn(SearchEngineBase.Instance, 'GetActiveScopeByID').mockReturnValue(scope);
        vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(bundle);
        vi.spyOn(SearchEngineBase.Instance, 'IsScopeGraphsLoadFailed').mockReturnValue(false);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);

        const [explain] = await engine.ExplainScope({ ScopeIDs: [SCOPE_ID] }, caller);
        expect(explain.Reachable).toBe(false);
        expect(explain.Lanes).toHaveLength(0);
        expect(explain.Diagnostics.some((d) => d.includes('legacy ScopeConfig.graphNames'))).toBe(false);

        const result = await engine.Search({ Query: 'revenue', ScopeIDs: [SCOPE_ID], MaxResults: 5 }, caller);
        expect(result.Success).toBe(true);
        expect(result.Results).toHaveLength(0);
        expect(resolveSeedsSpy).not.toHaveBeenCalled();
    });

    it('Finding 447 & 464 (435 post-delete without manual marker): derives governed status from loaded ScopeGraphs when marker is absent in ScopeConfig and never resurrects legacy graphNames after row removal', async () => {
        const caller = makeUser('u-premarker-derived');
        const resolveSeedsSpy = vi.fn(async () => []);
        const provider = makeGraphProviderMetadata([
            { ID: GRAPH_READABLE_ACTIVE, Name: 'Governed Graph', Status: 'Active' },
        ]);
        await GraphEngine.Instance.Config(true, caller, provider);
        const { engine } = makeProbeEngine(
            {
                ResolveSeeds: resolveSeedsSpy,
                Expand: async () => ({ Nodes: [], Edges: [] }),
            },
            provider,
        );

        // Pre-marker scope: ScopeConfig still has legacy graphNames and NO hasGovernedGraphRows marker!
        const scope = {
            ID: SCOPE_ID,
            Name: 'Pre-Marker Governed Scope',
            IsGlobal: false,
            Status: 'Active',
            ScopeConfig: JSON.stringify({ graphNames: ['Governed Graph'] }),
            SearchContextConfig: null,
        } as unknown as MJSearchScopeEntity;
        const loadedRow = {
            ID: 'sg-premarker-1',
            SearchScopeID: SCOPE_ID,
            GraphID: GRAPH_READABLE_ACTIVE,
            Graph: 'Governed Graph',
            Priority: 10,
        } as unknown as MJSearchScopeGraphEntity;
        const bundleWithoutGraphsField = {
            Scope: scope,
            Providers: [{ ID: 'sp-1', SearchScopeID: SCOPE_ID, SearchProviderID: PROV_ID, Enabled: true }] as unknown as MJSearchScopeProviderEntity[],
            ExternalIndexes: [],
            Entities: [],
            StorageAccounts: [],
            Graphs: [] as MJSearchScopeGraphEntity[],
        };

        vi.spyOn(SearchEngineBase.Instance, 'Config').mockResolvedValue();
        vi.spyOn(SearchEngineBase.Instance, 'GetActiveScopeByID').mockReturnValue(scope);
        vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(bundleWithoutGraphsField);
        vi.spyOn(SearchEngineBase.Instance, 'IsScopeGraphsLoadFailed').mockReturnValue(false);
        const scopeGraphsSpy = vi.spyOn(SearchEngineBase.Instance, 'ScopeGraphs', 'get').mockReturnValue([loadedRow]);
        vi.spyOn(SearchEngineBase.Instance, 'ProviderToUse', 'get').mockReturnValue(provider);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);

        // 1. Even with bundle.Graphs=[] and NO hasGovernedGraphRows marker, SearchEngine derives the
        //    governed row from the single batched SearchEngineBase.ScopeGraphs cache (never legacy fallback).
        const [explainWhilePresent] = await engine.ExplainScope({ ScopeIDs: [SCOPE_ID] }, caller);
        expect(explainWhilePresent.Reachable).toBe(true);
        expect(explainWhilePresent.Lanes).toHaveLength(1);
        expect(explainWhilePresent.Lanes[0].LaneID).toBe('sg-premarker-1');
        expect(explainWhilePresent.Diagnostics.some((d) => d.includes('legacy ScopeConfig.graphNames'))).toBe(false);

        // 2. After deleting the governed row (ScopeGraphs=[] and bundle.Graphs=[]), WITHOUT manually writing
        //    hasGovernedGraphRows into ScopeConfig, SearchEngine STILL refuses to fall back to legacy graphNames!
        scopeGraphsSpy.mockReturnValue([]);
        engine.ClearResultCache();

        const [explainPostDelete] = await engine.ExplainScope({ ScopeIDs: [SCOPE_ID] }, caller);
        expect(explainPostDelete.Reachable).toBe(false);
        expect(explainPostDelete.Lanes).toHaveLength(0);
        expect(explainPostDelete.Diagnostics.some((d) => d.includes('legacy ScopeConfig.graphNames'))).toBe(false);

        const searchPostDelete = await engine.Search({ Query: 'revenue', ScopeIDs: [SCOPE_ID], MaxResults: 5 }, caller);
        expect(searchPostDelete.Success).toBe(true);
        expect(searchPostDelete.Results).toHaveLength(0);
        expect(resolveSeedsSpy).not.toHaveBeenCalled();
    });

    it('Finding 464 (436): SearchEngineBase.IsScopeGraphsLoadFailed(unknownProvider) does NOT fall back to process-wide failure flag after another provider fails', async () => {
        const failedProvider = {
            ProviderType: 'Database',
            Entities: [makeEntityInfo('e-ssg-436', 'MJ: Search Scope Graphs')],
            EntityByName: (name: string) =>
                name.trim().toLowerCase() === 'mj: search scope graphs' ? makeEntityInfo('e-ssg-436', 'MJ: Search Scope Graphs') : undefined,
            RunView: async () => ({
                Success: false,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: 'simulated db failure',
                UserViewRunID: '',
            }),
        } as unknown as IMetadataProvider;
        const unknownProvider = {
            ProviderType: 'Database',
            Entities: [],
            EntityByName: () => undefined,
        } as unknown as IMetadataProvider;

        const base = SearchEngineBase.Instance as unknown as {
            loadScopeGraphsCache: (p: IMetadataProvider | undefined, u?: UserInfo) => Promise<void>;
        };
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            await base.loadScopeGraphsCache(failedProvider, makeUser('u-436'));
            expect(SearchEngineBase.Instance.IsScopeGraphsLoadFailed(failedProvider)).toBe(true);
            // Unknown provider MUST return false — NOT inherit failedProvider's process-wide failure flag!
            expect(SearchEngineBase.Instance.IsScopeGraphsLoadFailed(unknownProvider)).toBe(false);
        } finally {
            errSpy.mockRestore();
        }
    });

    it('Finding 473 (A33): SearchEngine persists hasGovernedGraphRows=true once as system user (deduplicated per scope) so retirement survives restarts', async () => {
        const caller = makeUser('u-473-caller');
        const systemUser = new UserInfo(undefined, {
            ID: '00000000-0000-4000-8000-000000000001',
            Name: 'System',
            Email: 'system@example.com',
            Type: 'Owner',
            UserRoles: [],
        });
        const resolveSeedsSpy = vi.fn(async () => []);
        const baseProv = makeGraphProviderMetadata([
            { ID: GRAPH_READABLE_ACTIVE, Name: 'Governed Graph', Status: 'Active' },
        ]);
        await GraphEngine.Instance.Config(true, caller, baseProv);

        let persistedScopeConfig: string | null = JSON.stringify({ graphNames: ['Legacy Graph'], minWeight: 0.4 });
        const saveCalls: Array<{ userId: string | undefined; config: string | null }> = [];
        const searchScopesEntity = makeEntityInfo('33333333-3333-4000-8000-000000000473', 'MJ: Search Scopes');
        const persistProvider = {
            ProviderType: 'Database',
            Entities: [...sharedEntities, searchScopesEntity],
            EntityByName: (n: string) =>
                n.trim().toLowerCase() === 'mj: search scopes' ? searchScopesEntity : baseProv.EntityByName(n),
            EntityByID: (id: string) =>
                UUIDsEqual(id, searchScopesEntity.ID) ? searchScopesEntity : baseProv.EntityByID(id),
            RunView: sharedRunView,
            RunViews: (ps: RunViewParams[]) => Promise.all(ps.map((p) => sharedRunView(p))),
            GetEntityObject: async (entityName: string, ctxUser?: UserInfo) => {
                if (entityName !== 'MJ: Search Scopes') {
                    throw new Error(`Unexpected entity ${entityName}`);
                }
                const fakeScope = {
                    ID: '',
                    Name: 'Pre-Marker Scope',
                    ScopeConfig: null as string | null,
                    LatestResult: null,
                    Load: async (id: string) => {
                        fakeScope.ID = id;
                        fakeScope.ScopeConfig = persistedScopeConfig;
                        return true;
                    },
                    Save: async () => {
                        persistedScopeConfig = fakeScope.ScopeConfig;
                        saveCalls.push({ userId: ctxUser?.ID, config: fakeScope.ScopeConfig });
                        return true;
                    },
                };
                return fakeScope;
            },
        } as unknown as IMetadataProvider;

        const { engine } = makeProbeEngine(
            {
                ResolveSeeds: resolveSeedsSpy,
                Expand: async () => ({ Nodes: [], Edges: [] }),
            },
            persistProvider,
        );

        const scope = {
            ID: SCOPE_ID,
            Name: 'Pre-Marker Scope',
            IsGlobal: false,
            Status: 'Active',
            ScopeConfig: persistedScopeConfig,
            SearchContextConfig: null,
        } as unknown as MJSearchScopeEntity;
        const governedRow = {
            ID: 'sg-473-1',
            SearchScopeID: SCOPE_ID,
            GraphID: GRAPH_READABLE_ACTIVE,
            Graph: 'Governed Graph',
            Priority: 10,
        } as unknown as MJSearchScopeGraphEntity;
        const bundle = {
            Scope: scope,
            Providers: [{ ID: 'sp-1', SearchScopeID: SCOPE_ID, SearchProviderID: PROV_ID, Enabled: true }] as unknown as MJSearchScopeProviderEntity[],
            ExternalIndexes: [],
            Entities: [],
            StorageAccounts: [],
            Graphs: [governedRow],
        };

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(SearchEngineBase.Instance, 'Config').mockResolvedValue();
        vi.spyOn(SearchEngineBase.Instance, 'GetActiveScopeByID').mockReturnValue(scope);
        vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(bundle);
        vi.spyOn(SearchEngineBase.Instance, 'IsScopeGraphsLoadFailed').mockReturnValue(false);
        vi.spyOn(SearchEngineBase.Instance, 'ScopeGraphs', 'get').mockReturnValue([governedRow]);
        vi.spyOn(SearchEngineBase.Instance, 'ProviderToUse', 'get').mockReturnValue(persistProvider);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);

        // Run ExplainScope and Search repeatedly -> marker is persisted ONCE as system user (deduplicated!)
        await engine.ExplainScope({ ScopeIDs: [SCOPE_ID] }, caller);
        await engine.Search({ Query: 'revenue', ScopeIDs: [SCOPE_ID], MaxResults: 5 }, caller);
        await vi.waitFor(() => {
            expect(saveCalls).toHaveLength(1);
        });
        expect(saveCalls[0].userId).toBe(systemUser.ID);
        // Finding 506 / A33: marker write MUST preserve legacy `graphNames` in place (retire fallback without erasing config).
        expect(JSON.parse(saveCalls[0].config!)).toEqual({
            graphNames: ['Legacy Graph'],
            minWeight: 0.4,
            [SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY]: true,
        });

        // A second search on the same scope MUST NOT re-write the marker!
        engine.ClearResultCache();
        await engine.Search({ Query: 'margin', ScopeIDs: [SCOPE_ID], MaxResults: 5 }, caller);
        await new Promise((r) => setTimeout(r, 10));
        expect(saveCalls).toHaveLength(1);

        // Simulate process restart (brand-new SearchEngine instance, empty in-process memory, 0 governed rows left):
        // persisted ScopeConfig survives restart and blocks legacy graphNames fallback!
        const { engine: restartedEngine } = makeProbeEngine(
            {
                ResolveSeeds: resolveSeedsSpy,
                Expand: async () => ({ Nodes: [], Edges: [] }),
            },
            persistProvider,
        );
        const restartedScope = {
            ...scope,
            ScopeConfig: persistedScopeConfig,
        } as unknown as MJSearchScopeEntity;
        const restartedBundle = {
            ...bundle,
            Scope: restartedScope,
            Graphs: [],
        };
        vi.spyOn(SearchEngineBase.Instance, 'GetActiveScopeByID').mockReturnValue(restartedScope);
        vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(restartedBundle);
        vi.spyOn(SearchEngineBase.Instance, 'ScopeGraphs', 'get').mockReturnValue([]);

        const [postRestartExplain] = await restartedEngine.ExplainScope({ ScopeIDs: [SCOPE_ID] }, caller);
        expect(postRestartExplain.Reachable).toBe(false);
        expect(postRestartExplain.Lanes).toHaveLength(0);
        expect(postRestartExplain.Diagnostics.some((d) => d.includes('legacy ScopeConfig.graphNames'))).toBe(false);
    });

    it('narrows governed graph rows via graphIdDimension across ExplainScope and Search without widening or leaking on empty intersection', async () => {
        const caller = makeUser('u-dim-narrow');
        const G_EXTRA_OUTSIDE_SCOPE = '22222222-2222-4000-8000-000000000299';
        const resolveCalls: Array<readonly string[] | undefined> = [];
        const provider = makeGraphProviderMetadata([
            { ID: GRAPH_READABLE_ACTIVE, Name: 'Org A Graph', Status: 'Active' },
            { ID: GRAPH_COLLISION_NAME, Name: 'Org B Graph', Status: 'Active' },
            { ID: G_EXTRA_OUTSIDE_SCOPE, Name: 'Extra Graph Outside Scope', Status: 'Active' },
        ]);
        await GraphEngine.Instance.Config(true, caller, provider);

        const { engine } = makeProbeEngine(
            {
                ResolveSeeds: async (_q, graphNames) => {
                    resolveCalls.push(graphNames);
                    return [];
                },
                Expand: async () => ({ Nodes: [], Edges: [] }),
            },
            provider,
        );

        // Governed scope WITHOUT hasGovernedGraphRows persisted yet: tests runtime stamping + intersection
        // with EntitledGraphIDs declared `trust: 'ServerDerived'` in SearchContextConfig.
        const scope = {
            ID: SCOPE_ID,
            Name: 'Governed Dim Scope',
            IsGlobal: false,
            Status: 'Active',
            ScopeConfig: JSON.stringify({ graphIdDimension: 'EntitledGraphIDs' }),
            SearchContextConfig: JSON.stringify({
                dimensions: [{ name: 'EntitledGraphIDs', trust: 'ServerDerived', valueType: 'uuid[]' }],
            }),
        } as unknown as MJSearchScopeEntity;
        let serverDerivedGraphIds: string[] = [GRAPH_READABLE_ACTIVE, G_EXTRA_OUTSIDE_SCOPE];
        vi.spyOn(ScopeDimensionResolver.prototype, 'Resolve').mockImplementation(async (input) => ({
            Context: {
                ...(input.CallerContext ?? {}),
                SecondaryScopes: {
                    ...(input.CallerContext?.SecondaryScopes ?? {}),
                    EntitledGraphIDs: serverDerivedGraphIds,
                },
            },
            Diagnostics: [],
            Provenance: [],
        }));
        const bundle = {
            Scope: scope,
            Providers: [{ ID: 'sp-1', SearchScopeID: SCOPE_ID, SearchProviderID: PROV_ID, Enabled: true }] as unknown as MJSearchScopeProviderEntity[],
            ExternalIndexes: [],
            Entities: [],
            StorageAccounts: [],
            Graphs: [
                { ID: 'sg-a', SearchScopeID: SCOPE_ID, GraphID: GRAPH_READABLE_ACTIVE, Graph: 'Org A Graph', Priority: 10 },
                { ID: 'sg-b', SearchScopeID: SCOPE_ID, GraphID: GRAPH_COLLISION_NAME, Graph: 'Org B Graph', Priority: 20 },
            ] as unknown as MJSearchScopeGraphEntity[],
        };

        vi.spyOn(SearchEngineBase.Instance, 'Config').mockResolvedValue();
        vi.spyOn(SearchEngineBase.Instance, 'GetActiveScopeByID').mockReturnValue(scope);
        vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(bundle);
        vi.spyOn(SearchEngineBase.Instance, 'IsScopeGraphsLoadFailed').mockReturnValue(false);
        vi.spyOn(SearchEngineBase.Instance, 'ScopeGraphs', 'get').mockReturnValue(bundle.Graphs);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);

        // 1. Dimension contains one governed graph and one un-governed graph -> ONLY governed intersection runs
        const matchCtx = { SecondaryScopes: { EntitledGraphIDs: [GRAPH_READABLE_ACTIVE, G_EXTRA_OUTSIDE_SCOPE] } };
        const [explainMatch] = await engine.ExplainScope({ ScopeIDs: [SCOPE_ID], SearchContext: matchCtx }, caller);
        expect(explainMatch.Reachable).toBe(true);
        expect(explainMatch.Lanes).toHaveLength(1);
        expect(explainMatch.Lanes[0].Target).toBe('Org A Graph');

        await engine.Search({ Query: 'margin', ScopeIDs: [SCOPE_ID], MaxResults: 5, SearchContext: matchCtx }, caller);
        expect(resolveCalls).toHaveLength(1);
        expect(resolveCalls[0]).toEqual([GRAPH_READABLE_ACTIVE]);

        // 2. Disjoint dimension narrows governed rows to [] -> MUST NOT widen to G_EXTRA_OUTSIDE_SCOPE in GraphSearchProvider
        engine.ClearResultCache();
        serverDerivedGraphIds = [G_EXTRA_OUTSIDE_SCOPE];
        const disjointCtx = { SecondaryScopes: { EntitledGraphIDs: [G_EXTRA_OUTSIDE_SCOPE] } };
        const [explainDisjoint] = await engine.ExplainScope({ ScopeIDs: [SCOPE_ID], SearchContext: disjointCtx }, caller);
        expect(explainDisjoint.Reachable).toBe(false);
        expect(explainDisjoint.Lanes).toHaveLength(0);

        await engine.Search({ Query: 'margin', ScopeIDs: [SCOPE_ID], MaxResults: 5, SearchContext: disjointCtx }, caller);
        expect(resolveCalls).toHaveLength(1);

        // 3. Malformed non-UUID dimension fails closed across ExplainScope and Search
        engine.ClearResultCache();
        serverDerivedGraphIds = [GRAPH_READABLE_ACTIVE, 'not-a-uuid'];
        const malformedCtx = { SecondaryScopes: { EntitledGraphIDs: [GRAPH_READABLE_ACTIVE, 'not-a-uuid'] } };
        const [explainBad] = await engine.ExplainScope({ ScopeIDs: [SCOPE_ID], SearchContext: malformedCtx }, caller);
        expect(explainBad.Reachable).toBe(false);
        expect(explainBad.Lanes).toHaveLength(0);

        await engine.Search({ Query: 'margin', ScopeIDs: [SCOPE_ID], MaxResults: 5, SearchContext: malformedCtx }, caller);
        expect(resolveCalls).toHaveLength(1);
    });

    it('refuses ScopeConfig.graphIdDimension when the dimension is not declared ServerDerived in SearchContextConfig', async () => {
        const caller = makeUser('u-dim-untrusted');
        const resolveCalls: Array<readonly string[] | undefined> = [];
        const provider = makeGraphProviderMetadata([
            { ID: GRAPH_READABLE_ACTIVE, Name: 'Org A Graph', Status: 'Active' },
        ]);
        await GraphEngine.Instance.Config(true, caller, provider);

        const { engine } = makeProbeEngine(
            {
                ResolveSeeds: async (_q, graphNames) => {
                    resolveCalls.push(graphNames);
                    return [];
                },
                Expand: async () => ({ Nodes: [], Edges: [] }),
            },
            provider,
        );

        const untrustedConfigs: Array<{ label: string; config: string | null; scopeConfig?: Record<string, unknown> }> = [
            { label: 'null SearchContextConfig', config: null },
            {
                label: 'CallerSupplied trust',
                config: JSON.stringify({
                    dimensions: [{ name: 'EntitledGraphIDs', trust: 'CallerSupplied', valueType: 'uuid[]' }],
                }),
            },
            {
                label: 'missing dimension in non-empty SearchContextConfig',
                config: JSON.stringify({
                    dimensions: [{ name: 'OtherDimension', trust: 'ServerDerived', valueType: 'uuid[]' }],
                }),
            },
            {
                label: 'advisory ServerDerived',
                config: JSON.stringify({
                    dimensions: [{ name: 'EntitledGraphIDs', trust: 'ServerDerived', advisory: true, valueType: 'uuid[]' }],
                }),
            },
            {
                label: 'untrusted dimension with hasGovernedGraphRows marker still emits refusal diagnostic',
                config: null,
                scopeConfig: { graphIdDimension: 'EntitledGraphIDs', [SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY]: true },
            },
        ];

        for (const { label, config, scopeConfig } of untrustedConfigs) {
            const scope = {
                ID: SCOPE_ID,
                Name: `Untrusted Dim Scope (${label})`,
                IsGlobal: false,
                Status: 'Active',
                ScopeConfig: JSON.stringify(scopeConfig ?? { graphIdDimension: 'EntitledGraphIDs' }),
                SearchContextConfig: config,
            } as unknown as MJSearchScopeEntity;
            const bundle = {
                Scope: scope,
                Providers: [{ ID: 'sp-1', SearchScopeID: SCOPE_ID, SearchProviderID: PROV_ID, Enabled: true }] as unknown as MJSearchScopeProviderEntity[],
                ExternalIndexes: [],
                Entities: [],
                StorageAccounts: [],
                Graphs: [] as MJSearchScopeGraphEntity[],
            };

            vi.spyOn(SearchEngineBase.Instance, 'Config').mockResolvedValue();
            vi.spyOn(SearchEngineBase.Instance, 'GetActiveScopeByID').mockReturnValue(scope);
            vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(bundle);
            vi.spyOn(SearchEngineBase.Instance, 'IsScopeGraphsLoadFailed').mockReturnValue(false);
            vi.spyOn(SearchEngineBase.Instance, 'ScopeGraphs', 'get').mockReturnValue([]);
            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
            engine.ClearResultCache();

            const ctx = { SecondaryScopes: { EntitledGraphIDs: [GRAPH_READABLE_ACTIVE] } };
            const [explain] = await engine.ExplainScope({ ScopeIDs: [SCOPE_ID], SearchContext: ctx }, caller);
            expect(explain.Reachable, label).toBe(false);
            expect(explain.Lanes, label).toHaveLength(0);
            expect(
                explain.Diagnostics.some((d) => d.includes('must be declared with trust: "ServerDerived"')),
                label,
            ).toBe(true);

            await engine.Search({ Query: 'margin', ScopeIDs: [SCOPE_ID], MaxResults: 5, SearchContext: ctx }, caller);
            expect(resolveCalls, label).toHaveLength(0);
        }

        // Accepts `restricts: true` (implies ServerDerived) and intersects graphIdDimension with tenantScopedGraphs when no governed rows exist.
        const ORG_A = 'D61B109F-AEC4-4FF0-9F4E-245641D72600';
        const ORG_B = '6616EBC5-FEA3-45FE-8379-2385F67E6A2C';
        const G_ORG_A = 'CC4E1CBE-8606-4C21-99F3-AB4696EB5A9F';
        const G_ORG_B = '460BC58D-06D7-47B7-987D-8B85BAA134D7';
        const tenantProv = makeGraphProviderMetadata([
            { ID: G_ORG_A, Name: 'Org A Restricts Graph', Status: 'Active', ScopeRecordID: ORG_A, ScopeEntityID: ACCOUNTS_ENTITY_ID },
            { ID: G_ORG_B, Name: 'Org B Restricts Graph', Status: 'Active', ScopeRecordID: ORG_B, ScopeEntityID: ACCOUNTS_ENTITY_ID },
        ]);
        await GraphEngine.Instance.Config(true, caller, tenantProv);

        const restrictsScope = {
            ID: SCOPE_ID,
            Name: 'Restricts Dim + Tenant Scope',
            IsGlobal: false,
            Status: 'Active',
            ScopeConfig: JSON.stringify({ graphIdDimension: 'EntitledGraphIDs', tenantScopedGraphs: true }),
            SearchContextConfig: JSON.stringify({
                dimensions: [{ name: 'EntitledGraphIDs', restricts: true, valueType: 'uuid[]' }],
            }),
        } as unknown as MJSearchScopeEntity;
        const restrictsBundle = {
            Scope: restrictsScope,
            Providers: [{ ID: 'sp-1', SearchScopeID: SCOPE_ID, SearchProviderID: PROV_ID, Enabled: true }] as unknown as MJSearchScopeProviderEntity[],
            ExternalIndexes: [],
            Entities: [],
            StorageAccounts: [],
            Graphs: [] as MJSearchScopeGraphEntity[],
        };
        vi.spyOn(SearchEngineBase.Instance, 'GetActiveScopeByID').mockReturnValue(restrictsScope);
        vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(restrictsBundle);
        vi.spyOn(ScopeDimensionResolver.prototype, 'Resolve').mockResolvedValue({
            Context: {
                PrimaryScopeRecordID: ORG_A,
                PrimaryScopeEntityID: ACCOUNTS_ENTITY_ID,
                SecondaryScopes: { EntitledGraphIDs: [G_ORG_A, G_ORG_B] },
            },
            Diagnostics: [],
            Provenance: [],
        });
        engine.ClearResultCache();

        const [explainRestricts] = await engine.ExplainScope(
            { ScopeIDs: [SCOPE_ID], SearchContext: { PrimaryScopeRecordID: ORG_A, PrimaryScopeEntityID: ACCOUNTS_ENTITY_ID } },
            caller,
        );
        expect(explainRestricts.Reachable).toBe(true);
        expect(explainRestricts.Lanes.map((l) => l.Target)).toEqual(['Org A Restricts Graph']);

        await engine.Search(
            { Query: 'margin', ScopeIDs: [SCOPE_ID], MaxResults: 5, SearchContext: { PrimaryScopeRecordID: ORG_A, PrimaryScopeEntityID: ACCOUNTS_ENTITY_ID } },
            caller,
        );
        expect(resolveCalls).toEqual([[G_ORG_A]]);
    });

    it('reports global scopes with dynamic graph scoping keys as unbounded with an explicit diagnostic matching unconstrained Search', async () => {
        const caller = makeUser('u-global-dynamic');
        const ORG_A = 'D61B109F-AEC4-4FF0-9F4E-245641D72600';
        const G_ORG_A = 'CC4E1CBE-8606-4C21-99F3-AB4696EB5A9F';
        const resolveCalls: Array<readonly string[] | undefined> = [];
        const provider = makeGraphProviderMetadata([
            { ID: G_ORG_A, Name: 'Org A Graph', Status: 'Active', ScopeRecordID: ORG_A, ScopeEntityID: null },
        ]);
        await GraphEngine.Instance.Config(true, caller, provider);

        const { engine } = makeProbeEngine(
            {
                ResolveSeeds: async (_q, graphNames) => {
                    resolveCalls.push(graphNames);
                    return [];
                },
                Expand: async () => ({ Nodes: [], Edges: [] }),
            },
            provider,
        );

        const globalScope = {
            ID: SCOPE_ID,
            Name: 'Global Dynamic Scope',
            IsGlobal: true,
            Status: 'Active',
            ScopeConfig: JSON.stringify({ tenantScopedGraphs: true }),
            SearchContextConfig: null,
        } as unknown as MJSearchScopeEntity;
        const globalBundle = {
            Scope: globalScope,
            Providers: [{ ID: 'sp-1', SearchScopeID: SCOPE_ID, SearchProviderID: PROV_ID, Enabled: true }] as unknown as MJSearchScopeProviderEntity[],
            ExternalIndexes: [],
            Entities: [],
            StorageAccounts: [],
            Graphs: [] as MJSearchScopeGraphEntity[],
        };

        vi.spyOn(SearchEngineBase.Instance, 'Config').mockResolvedValue();
        vi.spyOn(SearchEngineBase.Instance, 'GetActiveScopeByID').mockReturnValue(globalScope);
        vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(globalBundle);
        vi.spyOn(SearchEngineBase.Instance, 'IsScopeGraphsLoadFailed').mockReturnValue(false);
        vi.spyOn(SearchEngineBase.Instance, 'ScopeGraphs', 'get').mockReturnValue([]);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
        vi.spyOn(GraphEngine.Instance, 'Loaded', 'get').mockReturnValue(false);
        const globalConfigSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue(true);

        const [explain] = await engine.ExplainScope(
            { ScopeIDs: [SCOPE_ID], SearchContext: { PrimaryScopeRecordID: ORG_A } },
            caller,
        );
        expect(globalConfigSpy).not.toHaveBeenCalled();
        expect(explain.Unbounded).toBe(true);
        expect(explain.Reachable).toBe(true);
        expect(explain.Lanes).toEqual([]);
        expect(
            explain.Diagnostics.some((d) => d.includes('have no effect on a global scope (IsGlobal = true)')),
        ).toBe(true);

        await engine.Search(
            { Query: 'margin', ScopeIDs: [SCOPE_ID], MaxResults: 5, SearchContext: { PrimaryScopeRecordID: ORG_A } },
            caller,
        );
        // Global scope runs unconstrained (undefined graph list), matching ExplainScope's Unbounded: true report.
        expect(resolveCalls).toEqual([undefined]);
    });

    it('preloads GraphEngine for dynamic tenantScopedGraphs before ExplainScope/Search and fails closed when GraphEngine is unloaded', async () => {
        const caller = makeUser('u-tenant-scope');
        const ORG_A = 'D61B109F-AEC4-4FF0-9F4E-245641D72600';
        const ORG_B = '6616EBC5-FEA3-45FE-8379-2385F67E6A2C';
        const G_ORG_A = 'CC4E1CBE-8606-4C21-99F3-AB4696EB5A9F';
        const G_ORG_B = '460BC58D-06D7-47B7-987D-8B85BAA134D7';
        const G_GLOBAL = '3EE0E98C-6498-4C30-9C45-F3475E67750D';
        const G_ENTITY_ONLY = '7E87A3F9-8499-44BA-942B-B4E56936DA8A';

        const resolveCalls: Array<readonly string[] | undefined> = [];
        const provider = makeGraphProviderMetadata([
            { ID: G_ORG_A, Name: 'Org A Graph', Status: 'Active', ScopeRecordID: ORG_A, ScopeEntityID: null },
            { ID: G_ORG_B, Name: 'Org B Graph', Status: 'Active', ScopeRecordID: ORG_B, ScopeEntityID: null },
            { ID: G_GLOBAL, Name: 'Global Graph', Status: 'Active', ScopeRecordID: null, ScopeEntityID: null },
            { ID: G_ENTITY_ONLY, Name: 'Entity Scoped Graph', Status: 'Active', ScopeRecordID: null, ScopeEntityID: ACCOUNTS_ENTITY_ID },
        ]);
        await GraphEngine.Instance.Config(true, caller, provider);

        const { engine } = makeProbeEngine(
            {
                ResolveSeeds: async (_q, graphNames) => {
                    resolveCalls.push(graphNames);
                    return [];
                },
                Expand: async () => ({ Nodes: [], Edges: [] }),
            },
            provider,
        );

        // Dynamic scope (no governed rows) with tenantScopedGraphs + includeGlobalGraphs + stray legacy graphNames
        const dynamicScope = {
            ID: SCOPE_ID,
            Name: 'Tenant Dynamic Scope',
            IsGlobal: false,
            Status: 'Active',
            ScopeConfig: JSON.stringify({
                tenantScopedGraphs: true,
                includeGlobalGraphs: true,
                graphNames: ['Stale Legacy'],
            }),
            SearchContextConfig: null,
        } as unknown as MJSearchScopeEntity;
        const dynamicBundle = {
            Scope: dynamicScope,
            Providers: [{ ID: 'sp-1', SearchScopeID: SCOPE_ID, SearchProviderID: PROV_ID, Enabled: true }] as unknown as MJSearchScopeProviderEntity[],
            ExternalIndexes: [],
            Entities: [],
            StorageAccounts: [],
            Graphs: [] as MJSearchScopeGraphEntity[],
        };

        vi.spyOn(SearchEngineBase.Instance, 'Config').mockResolvedValue();
        vi.spyOn(SearchEngineBase.Instance, 'GetActiveScopeByID').mockReturnValue(dynamicScope);
        vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(dynamicBundle);
        vi.spyOn(SearchEngineBase.Instance, 'IsScopeGraphsLoadFailed').mockReturnValue(false);
        vi.spyOn(SearchEngineBase.Instance, 'ScopeGraphs', 'get').mockReturnValue([]);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);

        // 1. Even if GraphEngine starts unloaded, ExplainScope triggers ensureGraphEngineLoaded before building constraints
        const loadedOnceUnloaded = vi.spyOn(GraphEngine.Instance, 'Loaded', 'get');
        let engineLoaded = false;
        loadedOnceUnloaded.mockImplementation(() => engineLoaded);
        const configSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockImplementation(async () => {
            engineLoaded = true;
        });

        const [explainDynamic] = await engine.ExplainScope(
            { ScopeIDs: [SCOPE_ID], SearchContext: { PrimaryScopeRecordID: ORG_A } },
            caller,
        );
        expect(configSpy).toHaveBeenCalledTimes(1);
        expect(explainDynamic.Reachable).toBe(true);
        expect(explainDynamic.Lanes.map((l) => l.Target)).toEqual(['Org A Graph', 'Global Graph']);
        expect(explainDynamic.Diagnostics.some((d) => d.includes('legacy ScopeConfig.graphNames'))).toBe(false);
        expect(explainDynamic.Diagnostics.some((d) => d.includes('PrimaryScopeRecordID / PrimaryScopeEntityID'))).toBe(true);

        await engine.Search(
            { Query: 'margin', ScopeIDs: [SCOPE_ID], MaxResults: 5, SearchContext: { PrimaryScopeRecordID: ORG_A } },
            caller,
        );
        expect(resolveCalls).toHaveLength(1);
        expect(resolveCalls[0]).toEqual([G_ORG_A, G_GLOBAL]);

        // 2. Fail closed when GraphEngine fails to load (!Loaded) on a GOVERNED scope with tenantScopedGraphs=true
        const governedScope = {
            ...dynamicScope,
            ScopeConfig: JSON.stringify({ tenantScopedGraphs: true }),
        } as unknown as MJSearchScopeEntity;
        const governedBundle = {
            ...dynamicBundle,
            Scope: governedScope,
            Graphs: [
                { ID: 'sg-a', SearchScopeID: SCOPE_ID, GraphID: G_ORG_A, Graph: 'Org A Graph', Priority: 10 },
                { ID: 'sg-b', SearchScopeID: SCOPE_ID, GraphID: G_ORG_B, Graph: 'Org B Graph', Priority: 20 },
            ] as unknown as MJSearchScopeGraphEntity[],
        };
        vi.spyOn(SearchEngineBase.Instance, 'GetActiveScopeByID').mockReturnValue(governedScope);
        vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(governedBundle);
        vi.spyOn(SearchEngineBase.Instance, 'ScopeGraphs', 'get').mockReturnValue(governedBundle.Graphs);

        engineLoaded = false;
        configSpy.mockImplementation(async () => {
            throw new Error('simulated graph load failure');
        });
        engine.ClearResultCache();

        const [explainUnloaded] = await engine.ExplainScope(
            { ScopeIDs: [SCOPE_ID], SearchContext: { PrimaryScopeRecordID: ORG_A } },
            caller,
        );
        expect(explainUnloaded.Reachable).toBe(false);
        expect(explainUnloaded.Lanes).toHaveLength(0);

        await engine.Search(
            { Query: 'margin', ScopeIDs: [SCOPE_ID], MaxResults: 5, SearchContext: { PrimaryScopeRecordID: ORG_A } },
            caller,
        );
        // Never widened to Org B or Org A while GraphEngine.Loaded is false!
        expect(resolveCalls).toHaveLength(1);

        // 3. When GraphEngine IS loaded on a governed scope with tenantScopedGraphs=true, governed rows
        //    STRICTLY intersect with tenant graphs (matching PrimaryScopeEntityID and Active status only)
        const G_ORG_A_UNGOVERNED = 'AA112233-4455-4666-8777-8899AABBCCDD';
        const G_ORG_A_WRONG_ENTITY = 'BB112233-4455-4666-8777-8899AABBCCDD';
        const G_ORG_A_DISABLED = 'CC112233-4455-4666-8777-8899AABBCCDD';
        const OTHER_ENTITY_ID = '99999999-9999-4999-8999-999999999999';
        const intersectedProvider = makeGraphProviderMetadata([
            { ID: G_ORG_A, Name: 'Org A Governed', Status: 'Active', ScopeRecordID: ORG_A, ScopeEntityID: ACCOUNTS_ENTITY_ID },
            { ID: G_ORG_A_UNGOVERNED, Name: 'Org A Ungoverned', Status: 'Active', ScopeRecordID: ORG_A, ScopeEntityID: ACCOUNTS_ENTITY_ID },
            { ID: G_ORG_A_WRONG_ENTITY, Name: 'Org A Wrong Entity', Status: 'Active', ScopeRecordID: ORG_A, ScopeEntityID: OTHER_ENTITY_ID },
            { ID: G_ORG_A_DISABLED, Name: 'Org A Disabled', Status: 'Disabled', ScopeRecordID: ORG_A, ScopeEntityID: ACCOUNTS_ENTITY_ID },
            { ID: G_ORG_B, Name: 'Org B Governed', Status: 'Active', ScopeRecordID: ORG_B, ScopeEntityID: ACCOUNTS_ENTITY_ID },
        ]);
        engineLoaded = true;
        configSpy.mockRestore();
        await GraphEngine.Instance.Config(true, caller, intersectedProvider);

        const governedIntersectionBundle = {
            ...governedBundle,
            Graphs: [
                { ID: 'sg-a', SearchScopeID: SCOPE_ID, GraphID: G_ORG_A, Graph: 'Org A Governed', Priority: 10 },
                { ID: 'sg-wrong-ent', SearchScopeID: SCOPE_ID, GraphID: G_ORG_A_WRONG_ENTITY, Graph: 'Org A Wrong Entity', Priority: 15 },
                { ID: 'sg-disabled', SearchScopeID: SCOPE_ID, GraphID: G_ORG_A_DISABLED, Graph: 'Org A Disabled', Priority: 18 },
                { ID: 'sg-b', SearchScopeID: SCOPE_ID, GraphID: G_ORG_B, Graph: 'Org B Governed', Priority: 20 },
            ] as unknown as MJSearchScopeGraphEntity[],
        };
        vi.spyOn(SearchEngineBase.Instance, 'GetScopeBundle').mockReturnValue(governedIntersectionBundle);
        vi.spyOn(SearchEngineBase.Instance, 'ScopeGraphs', 'get').mockReturnValue(governedIntersectionBundle.Graphs);
        engine.ClearResultCache();

        const tenantCtx = { PrimaryScopeRecordID: ORG_A, PrimaryScopeEntityID: ACCOUNTS_ENTITY_ID };
        const [explainIntersected] = await engine.ExplainScope({ ScopeIDs: [SCOPE_ID], SearchContext: tenantCtx }, caller);
        expect(explainIntersected.Reachable).toBe(true);
        // Only G_ORG_A survives: G_ORG_A_UNGOVERNED excluded (not in governed rows), G_ORG_B excluded (wrong org),
        // G_ORG_A_WRONG_ENTITY excluded (wrong entity), G_ORG_A_DISABLED excluded (not Active).
        expect(explainIntersected.Lanes.map((l) => l.Target)).toEqual(['Org A Governed']);

        await engine.Search({ Query: 'margin', ScopeIDs: [SCOPE_ID], MaxResults: 5, SearchContext: tenantCtx }, caller);
        expect(resolveCalls).toHaveLength(2);
        expect(resolveCalls[1]).toEqual([G_ORG_A]);
    });
});
