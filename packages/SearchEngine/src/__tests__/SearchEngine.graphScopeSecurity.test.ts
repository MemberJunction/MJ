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
let sharedGraphRows: Array<{ ID: string; Name: string; Status: string }> = [];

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

function makeGraphProviderMetadata(graphRows: Array<{ ID: string; Name: string; Status: string }>): IMetadataProvider {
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
});
