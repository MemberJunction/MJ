import { describe, it, expect, vi, afterEach } from 'vitest';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    GraphEngine,
    SearchEngineBase,
    type MJGraphEntity,
    type MJSearchProviderEntity,
    type MJSearchScopeEntity,
    type MJSearchScopeGraphEntity,
    type MJSearchScopeProviderEntity,
} from '@memberjunction/core-entities';
import {
    GraphSearchProvider,
    SCOPE_GRAPHS_LOAD_FAILED_NOTICE,
    SearchEngine,
    type SearchEngineProviderEntry,
} from '../index';
import type { IGraphExpansionService } from '@memberjunction/core-entities';

const SCOPE_ID = '11111111-1111-4000-8000-000000000101';
const PROV_ID = '11111111-1111-4000-8000-000000000102';
const GRAPH_READABLE_ACTIVE = '22222222-2222-4000-8000-000000000201';
const GRAPH_UNREADABLE = '22222222-2222-4000-8000-000000000202';
const GRAPH_READABLE_INACTIVE = '22222222-2222-4000-8000-000000000203';

class TestProbeSearchEngine extends SearchEngine {
    private readonly _provider: IMetadataProvider;
    public constructor(provider: IMetadataProvider, entry: SearchEngineProviderEntry) {
        super();
        this._provider = provider;
        this.configureProbeProviders([entry]);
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

function makeUser(id: string): UserInfo {
    return new UserInfo(undefined, { ID: id, Name: `User ${id}`, Email: `${id}@example.com`, Type: 'User', UserRoles: [] });
}

function makeProbeEngine(expandMock: IGraphExpansionService): TestProbeSearchEngine {
    const provider = {
        ProviderType: 'Database',
        Entities: [],
        EntityByName: () => undefined,
        EntityByID: () => undefined,
        RunView: async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }),
    } as unknown as IMetadataProvider;
    const graphProvider = new GraphSearchProvider(expandMock);
    graphProvider.Provider = provider;
    return new TestProbeSearchEngine(provider, {
        Provider: graphProvider,
        ID: PROV_ID,
        DisplayName: 'Semantic Graph',
        Icon: 'fa-solid fa-diagram-project',
        Priority: 1,
        SupportsPreview: true,
        MaxResultsOverride: null,
        Record: { ID: PROV_ID, Name: 'Graph' } as unknown as MJSearchProviderEntity,
    });
}

describe('SearchEngine Graph lane security & fail-closed diagnostics (Findings 403, 406, 409)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Finding 403 & 409: ExplainScope omits unreadable bound graphs completely and marks readable inactive graphs Skipped with neutral reason', async () => {
        const caller = makeUser('u-restricted');
        const expand: IGraphExpansionService = {
            ResolveSeeds: async () => [],
            Expand: async () => ({ Nodes: [], Edges: [] }),
        };
        const engine = makeProbeEngine(expand);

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
        vi.spyOn(SearchEngineBase.Instance, 'ScopeGraphsLoadFailed', 'get').mockReturnValue(false);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockImplementation(async (_u, gid) =>
            gid.toLowerCase() === GRAPH_READABLE_INACTIVE.toLowerCase(),
        );
        vi.spyOn(GraphEngine.Instance, 'GetGraph').mockImplementation((idOrName) => {
            if (idOrName.toLowerCase() === GRAPH_READABLE_INACTIVE.toLowerCase()) {
                return { ID: GRAPH_READABLE_INACTIVE, Name: 'Archived Graph', Status: 'Inactive' } as unknown as MJGraphEntity;
            }
            if (idOrName.toLowerCase() === GRAPH_UNREADABLE.toLowerCase()) {
                return { ID: GRAPH_UNREADABLE, Name: 'TOP_SECRET_GRAPH', Status: 'Active' } as unknown as MJGraphEntity;
            }
            return undefined;
        });

        const [explain] = await engine.ExplainScope({ ScopeIDs: [SCOPE_ID] }, caller);
        // Finding 403: unreadable graph is omitted completely (no name, no ID, no lane)
        const serialized = JSON.stringify(explain);
        expect(serialized).not.toContain('TOP_SECRET_GRAPH');
        expect(serialized.toLowerCase()).not.toContain(GRAPH_UNREADABLE.toLowerCase());

        // Finding 409: readable inactive graph is Skipped with neutral reason, making scope unreachable
        expect(explain.Lanes).toHaveLength(1);
        expect(explain.Lanes[0].Kind).toBe('Graph');
        expect(explain.Lanes[0].Target).toBe('Archived Graph');
        expect(explain.Lanes[0].Status).toBe('Skipped');
        expect(explain.Lanes[0].Reason).toBe('graph is unavailable for search');
        expect(explain.Reachable).toBe(false);
    });

    it('Finding 406: ScopeGraphsLoadFailed fails closed (ignores legacy ScopeConfig.graphNames) and surfaces diagnostic on BOTH ExplainScope and SearchResult.Notices', async () => {
        const caller = makeUser('u-failclosed');
        const resolveSeedsSpy = vi.fn(async () => []);
        const engine = makeProbeEngine({
            ResolveSeeds: resolveSeedsSpy,
            Expand: async () => ({ Nodes: [], Edges: [] }),
        });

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
        vi.spyOn(SearchEngineBase.Instance, 'ScopeGraphsLoadFailed', 'get').mockReturnValue(true);
        vi.spyOn(GraphEngine.Instance, 'GetGraph').mockReturnValue({
            ID: GRAPH_READABLE_ACTIVE,
            Name: 'Legacy Graph',
            Status: 'Active',
        } as unknown as MJGraphEntity);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);

        const [explain] = await engine.ExplainScope({ ScopeIDs: [SCOPE_ID] }, caller);
        expect(explain.Reachable).toBe(false);
        expect(explain.Lanes).toHaveLength(0);
        expect(explain.Diagnostics).toContain(SCOPE_GRAPHS_LOAD_FAILED_NOTICE);

        const result = await engine.Search({ Query: 'revenue', ScopeIDs: [SCOPE_ID], MaxResults: 5 }, caller);
        expect(result.Success).toBe(true);
        expect(result.Results).toHaveLength(0);
        expect(resolveSeedsSpy).not.toHaveBeenCalled();
        expect(result.Notices).toContain(SCOPE_GRAPHS_LOAD_FAILED_NOTICE);
    });
});
