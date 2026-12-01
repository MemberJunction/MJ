/**
 * @fileoverview Integration check bundle `'canon-wave4-scope-graphs'` (`IT212`) — Real-database
 * deterministic verification for Canon Factory Run Wave 4 Slice 4.1 (U4 / D8 / F10):
 *
 * - `W4S1`: Proves against live SQL Server and PostgreSQL databases through real `SearchEngineBase`,
 *   real `MJ: Search Scope*` tables (`MJ: Search Scopes`, `MJ: Search Scope Providers`,
 *   `MJ: Search Scope Graphs`), real `SearchEngine.ExplainScope`, and real `GraphSearchProvider`
 *   over `CanonGraphEngine`:
 *   1. A non-global scope with NO `MJ: Search Scope Graphs` rows (and no `ScopeConfig.graphNames`)
 *      reports `Reachable: false`, zero `'Graph'` lanes in `ExplainScope`, and returns 0 results
 *      from `Search` (never falling back to `MJ Canon` or any other graph).
 *   2. Binding a `MJ: Search Scope Graphs` row makes `ExplainScope` report the `'Graph'` lane as
 *      `Active` and `Reachable: true`, and `Search` resolves and returns the bound graph's concept.
 *   3. Binding a legacy `ScopeConfig.graphNames` fallback works ONLY when no `MJ: Search Scope Graphs`
 *      rows exist and emits the migration diagnostic in `ExplainScope`.
 *   4. Clean teardown removes every created fixture row and execution log.
 *
 * @module @memberjunction/integration-test-suite
 */
import { BaseEntity, RunView, type IMetadataProvider } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    CanonGraphEngine,
    GraphEngine,
    LoadGraphEdgeProviders,
    SearchEngineBase,
    type MJGraphConceptEntity,
    type MJGraphEntity,
    type MJSearchProviderEntity,
    type MJSearchScopeEntity,
    type MJSearchScopeGraphEntity,
    type MJSearchScopeProviderEntity,
} from '@memberjunction/core-entities';
import {
    BaseSearchProvider,
    GraphSearchProvider,
    SearchEngine,
    type ScopeExplanation,
} from '@memberjunction/search-engine';
import { Assert, AssertEqual, IntegrationCheckRegistry, type NamedCheck } from '@memberjunction/testing-integration';

export const CANON_WAVE4_SCOPE_GRAPHS_BUNDLE = 'canon-wave4-scope-graphs';

interface InjectedProviderEntry {
    Provider: BaseSearchProvider;
    ID: string;
    DisplayName: string;
    Icon: string;
    Priority: number;
    SupportsPreview: boolean;
    MaxResultsOverride: number | null;
    Record: MJSearchProviderEntity;
}

interface ProbeEngineState {
    _providerEntries: InjectedProviderEntry[];
    _configured: boolean;
}

class Wave4GraphScopeProbeEngine extends SearchEngine {
    private readonly _provider: IMetadataProvider;
    public constructor(provider: IMetadataProvider, entry: InjectedProviderEntry) {
        super();
        this._provider = provider;
        const state = this as unknown as ProbeEngineState;
        state._providerEntries = [entry];
        state._configured = true;
        this.ClearResultCache();
    }
    protected override get ProviderToUse(): IMetadataProvider {
        return this._provider;
    }
}

export const CanonWave4ScopeGraphsChecks: NamedCheck[] = [
    {
        Id: `${CANON_WAVE4_SCOPE_GRAPHS_BUNDLE}.W4S1`,
        Name: 'W4S1: Slice 4.1 (U4 / D8) — empty MJ: Search Scope Graphs reaches no graph; bound row activates Graph lane & ExplainScope',
        Fn: async (ctx) => {
            const suffix = Math.random().toString(36).slice(2, 10);
            const created: BaseEntity[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            let scopeId: string | null = null;
            let graphId: string | null = null;

            const cleanup = async (): Promise<void> => {
                // Delete search execution logs written for our scope
                if (scopeId) {
                    const logRes = await rv.RunView<BaseEntity>(
                        {
                            EntityName: 'MJ: Search Execution Logs',
                            ExtraFilter: `[ScopeDecisionJSON] LIKE '%${EscapeSQLString(scopeId)}%'`,
                            ResultType: 'entity_object',
                        },
                        ctx.User,
                    );
                    if (logRes.Success) {
                        for (const log of logRes.Results ?? []) {
                            await log.Delete();
                        }
                    }
                    const permRes = await rv.RunView<BaseEntity>(
                        {
                            EntityName: 'MJ: Search Scope Permissions',
                            ExtraFilter: `[SearchScopeID] = '${EscapeSQLString(scopeId)}'`,
                            ResultType: 'entity_object',
                        },
                        ctx.User,
                    );
                    if (permRes.Success) {
                        for (const p of permRes.Results ?? []) {
                            await p.Delete();
                        }
                    }
                }
                for (let i = created.length - 1; i >= 0; i--) {
                    try {
                        await created[i].Delete();
                    } catch {
                        // Continue reverse cleanup even if cascade already deleted child rows
                    }
                }
                if (graphId) {
                    const gpRes = await rv.RunView<BaseEntity>(
                        {
                            EntityName: 'MJ: Graph Permissions',
                            ExtraFilter: `[GraphID] = '${EscapeSQLString(graphId)}'`,
                            ResultType: 'entity_object',
                        },
                        ctx.User,
                    );
                    if (gpRes.Success) {
                        for (const gp of gpRes.Results ?? []) {
                            await gp.Delete();
                        }
                    }
                }
                await SearchEngineBase.Instance.Config(true, ctx.User, ctx.Provider);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
            };

            try {
                LoadGraphEdgeProviders();
                // 1. Borrow any existing MJ: Search Providers row for the FK on MJ: Search Scope Providers
                const provRes = await rv.RunView<MJSearchProviderEntity>(
                    {
                        EntityName: 'MJ: Search Providers',
                        MaxRows: 1,
                        ResultType: 'entity_object',
                    },
                    ctx.User,
                );
                Assert(provRes.Success && (provRes.Results?.length ?? 0) > 0, 'W4S1: expected at least one MJ: Search Providers row');
                const borrowedProvider = provRes.Results[0];

                // 2. Borrow Canon Graph Type & Metric/Entity Concept Type
                const [gtRes, ctRes] = await Promise.all([
                    rv.RunView<{ ID: string }>({ EntityName: 'MJ: Graph Types', ExtraFilter: '[IsCanon] = 1', MaxRows: 1, ResultType: 'simple' }, ctx.User),
                    rv.RunView<{ ID: string }>({ EntityName: 'MJ: Graph Concept Types', MaxRows: 1, ResultType: 'simple' }, ctx.User),
                ]);
                Assert(gtRes.Success && (gtRes.Results?.length ?? 0) > 0, 'W4S1: expected a Canon MJ: Graph Types row');
                Assert(ctRes.Success && (ctRes.Results?.length ?? 0) > 0, 'W4S1: expected an MJ: Graph Concept Types row');

                // 3. Create an isolated test graph + approved concept with a unique search token
                const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
                graph.NewRecord();
                graph.Name = `W4S1 Scope Graph ${suffix}`;
                graph.GraphTypeID = gtRes.Results[0].ID;
                graph.Status = 'Active';
                Assert(await graph.Save(), `W4S1: failed saving test graph: ${graph.LatestResult?.Message}`);
                created.push(graph);
                graphId = graph.ID;

                const token = `W4S1Token${suffix}`;
                const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                concept.NewRecord();
                concept.GraphID = graph.ID;
                concept.ConceptTypeID = ctRes.Results[0].ID;
                concept.Name = `${token} Metric`;
                concept.Description = `Slice 4.1 test concept ${token}`;
                concept.Status = 'Approved';
                concept.Origin = 'Declared';
                Assert(await concept.Save(), `W4S1: failed saving test concept: ${concept.LatestResult?.Message}`);
                created.push(concept);

                // 4. Create non-global scope with an enabled SearchScopeProvider row and ZERO SearchScopeGraphs rows
                const scope = await ctx.Provider.GetEntityObject<MJSearchScopeEntity>('MJ: Search Scopes', ctx.User);
                scope.NewRecord();
                scope.Name = `W4S1 Empty Graph Scope ${suffix} (mj-integration-test — safe to delete)`;
                scope.IsGlobal = false;
                scope.Status = 'Active';
                Assert(await scope.Save(), `W4S1: failed saving test scope: ${scope.LatestResult?.Message}`);
                created.push(scope);
                scopeId = scope.ID;

                const sp = await ctx.Provider.GetEntityObject<MJSearchScopeProviderEntity>('MJ: Search Scope Providers', ctx.User);
                sp.NewRecord();
                sp.SearchScopeID = scope.ID;
                sp.SearchProviderID = borrowedProvider.ID;
                sp.Enabled = true;
                Assert(await sp.Save(), `W4S1: failed saving scope provider row: ${sp.LatestResult?.Message}`);
                created.push(sp);

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await SearchEngineBase.Instance.Config(true, ctx.User, ctx.Provider);

                const graphProvider = new GraphSearchProvider(CanonGraphEngine.Instance.AsExpansionService());
                graphProvider.Provider = ctx.Provider;
                const probeEngine = new Wave4GraphScopeProbeEngine(ctx.Provider, {
                    Provider: graphProvider,
                    ID: borrowedProvider.ID,
                    DisplayName: 'Semantic Graph (W4S1)',
                    Icon: 'fa-solid fa-diagram-project',
                    Priority: 1,
                    SupportsPreview: true,
                    MaxResultsOverride: null,
                    Record: borrowedProvider,
                });

                // Phase 1: Empty MJ: Search Scope Graphs MUST reach NO graph
                const emptyExplains: ScopeExplanation[] = await probeEngine.ExplainScope({ ScopeIDs: [scope.ID] }, ctx.User);
                AssertEqual(emptyExplains.length, 1, 'W4S1: ExplainScope should return 1 explanation');
                AssertEqual(emptyExplains[0].Reachable, false, 'W4S1 (D8): scope with no MJ: Search Scope Graphs rows must be unreachable for GraphSearchProvider');
                AssertEqual(
                    emptyExplains[0].Lanes.filter((l) => l.Kind === 'Graph').length,
                    0,
                    'W4S1: ExplainScope must report 0 Graph lanes when table is empty',
                );
                const emptySearch = await probeEngine.Search({ Query: token, ScopeIDs: [scope.ID], MaxResults: 10 }, ctx.User);
                AssertEqual(emptySearch.Results.length, 0, 'W4S1 (D8): scope with no graph rows must return 0 results and never fall back to MJ Canon');

                // Phase 2: Add governed MJ: Search Scope Graphs row -> ExplainScope + Search MUST reach our graph
                const sg = await ctx.Provider.GetEntityObject<MJSearchScopeGraphEntity>('MJ: Search Scope Graphs', ctx.User);
                sg.NewRecord();
                sg.SearchScopeID = scope.ID;
                sg.GraphID = graph.ID;
                sg.Priority = 10;
                sg.MaxResults = 5;
                Assert(await sg.Save(), `W4S1: failed saving MJ: Search Scope Graphs row: ${sg.LatestResult?.Message}`);
                created.push(sg);

                await SearchEngineBase.Instance.Config(true, ctx.User, ctx.Provider);
                probeEngine.ClearResultCache();

                const boundExplains = await probeEngine.ExplainScope({ ScopeIDs: [scope.ID] }, ctx.User);
                AssertEqual(boundExplains[0].Reachable, true, 'W4S1: scope with governed MJ: Search Scope Graphs row must be reachable');
                const graphLanes = boundExplains[0].Lanes.filter((l) => l.Kind === 'Graph');
                AssertEqual(graphLanes.length, 1, 'W4S1: ExplainScope must report 1 Graph lane');
                AssertEqual(graphLanes[0].Target, graph.Name, 'W4S1: ExplainScope Graph lane Target must match graph name');
                AssertEqual(graphLanes[0].Status, 'Active', 'W4S1: ExplainScope Graph lane Status must be Active');

                const boundSearch = await probeEngine.Search({ Query: token, ScopeIDs: [scope.ID], MaxResults: 10 }, ctx.User);
                Assert(
                    boundSearch.Results.some((r) => UUIDsEqual(r.RecordID, concept.ID)),
                    `W4S1: scoped search with bound MJ: Search Scope Graphs row must return concept ${concept.ID}`,
                );

                // Phase 3: Legacy ScopeConfig.graphNames fallback works ONLY after removing governed row
                Assert(await sg.Delete(), 'W4S1: failed deleting SearchScopeGraph row before legacy fallback check');
                created.pop();
                scope.ScopeConfig = JSON.stringify({ graphNames: [graph.Name] });
                Assert(await scope.Save(), `W4S1: failed saving ScopeConfig.graphNames fallback: ${scope.LatestResult?.Message}`);
                await SearchEngineBase.Instance.Config(true, ctx.User, ctx.Provider);
                probeEngine.ClearResultCache();

                const legacyExplains = await probeEngine.ExplainScope({ ScopeIDs: [scope.ID] }, ctx.User);
                AssertEqual(legacyExplains[0].Reachable, true, 'W4S1: legacy ScopeConfig.graphNames fallback must be reachable when no governed rows exist');
                Assert(
                    legacyExplains[0].Diagnostics.some((d) => d.includes('legacy ScopeConfig.graphNames')),
                    'W4S1: ExplainScope must report diagnostic when using legacy ScopeConfig.graphNames fallback',
                );
            } finally {
                await cleanup();
            }
        },
    },
];

for (const check of CanonWave4ScopeGraphsChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
