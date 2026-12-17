/**
 * @fileoverview Integration check bundle `'canon-wave4-scope-graphs'` (`IT212`) — Real-database
 * deterministic verification for Canon Factory Run Wave 4 Slice 4.1 (U4 / D8 / F10) and Review 1
 * hardenings (Findings 401, 403, 404, 406, 407, 408):
 *
 * - `W4S1`: Proves against live SQL Server and PostgreSQL databases through real `SearchEngineBase`,
 *   real `MJ: Search Scope*` tables (`MJ: Search Scopes`, `MJ: Search Scope Providers`,
 *   `MJ: Search Scope Graphs`, `MJ: Search Scope Permissions`), real `SearchEngine.ExplainScope`,
 *   real `GraphSearchProvider` over `CanonGraphEngine`, `MJSearchScopeGraphEntityServer`, and
 *   `GenericDatabaseProvider.RunQuery`:
 *   1. A non-global scope with NO `MJ: Search Scope Graphs` rows (and no `ScopeConfig.graphNames`)
 *      reports `Reachable: false`, zero `'Graph'` lanes in `ExplainScope`, and returns 0 results
 *      from `Search` (never falling back to `MJ Canon` or any other graph).
 *   2. Legacy `ScopeConfig.graphNames` works ONLY before any governed row exists; creating the
 *      first `MJ: Search Scope Graphs` row clears `ScopeConfig.graphNames` in the same transaction,
 *      and deleting that governed row NEVER resurrects the legacy name in a real `Search` (406).
 *   3. Binding a `MJ: Search Scope Graphs` row with `MaxResults = 1` over 2 matching concepts caps
 *      the graph to 1 hit and surfaces a per-graph cap notice on `SearchResult.Notices` (407).
 *   4. A restricted non-Owner user with `Search` on the scope and NO `Read` on the bound graph:
 *      - gets 0 hits from `Search` and sees NO graph name, ID, or Graph lane in `ExplainScope` (403);
 *      - gets 0 rows for the unreadable binding from `RunView('MJ: Search Scope Graphs')` (404);
 *      - is refused with the neutral unavailable-query error when running an Approved saved query
 *        selecting `Name, Description` from `vwGraphConcepts` (401).
 *   5. Clean teardown removes every created fixture row, query, user, and execution log.
 *
 * @module @memberjunction/integration-test-suite
 */
import { BaseEntity, LogError, RunQuery, RunView, UserInfo, type IMetadataProvider, type IRunQueryProvider } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    CanonGraphEngine,
    GraphEngine,
    LoadGraphEdgeProviders,
    QueryEngine,
    SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY,
    SearchEngineBase,
    type MJGraphConceptEntity,
    type MJGraphEntity,
    type MJQueryEntity,
    type MJSearchProviderEntity,
    type MJSearchScopeEntity,
    type MJSearchScopeGraphEntity,
    type MJSearchScopePermissionEntity,
    type MJSearchScopeProviderEntity,
    type MJUserEntity,
    type MJUserRoleEntity,
} from '@memberjunction/core-entities';
import {
    GraphSearchProvider,
    SearchEngine,
    type ScopeExplanation,
    type SearchEngineProviderEntry,
} from '@memberjunction/search-engine';
import { Assert, AssertEqual, IntegrationCheckRegistry, type NamedCheck } from '@memberjunction/testing-integration';

export const CANON_WAVE4_SCOPE_GRAPHS_BUNDLE = 'canon-wave4-scope-graphs';

class Wave4GraphScopeProbeEngine extends SearchEngine {
    private readonly _provider: IMetadataProvider;
    public constructor(provider: IMetadataProvider, entry: SearchEngineProviderEntry) {
        super();
        this._provider = provider;
        this.configureProbeProviders([entry]);
    }
    protected override get ProviderToUse(): IMetadataProvider {
        return this._provider;
    }
}

export const CanonWave4ScopeGraphsChecks: NamedCheck[] = [
    {
        Id: `${CANON_WAVE4_SCOPE_GRAPHS_BUNDLE}.W4S1`,
        Name: 'W4S1: Slice 4.1 (U4/D8/401/403/404/406/407/408) — governed graph lane, restricted-user isolation, legacy removal, per-graph cap, and RunQuery gate',
        Fn: async (ctx) => {
            const suffix = Math.random().toString(36).slice(2, 10);
            const created: BaseEntity[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            let scopeId: string | null = null;
            let graphId: string | null = null;
            let testQueryId: string | null = null;
            let restrictedUserId: string | null = null;
            let testFailed = false;

            const cleanup = async (): Promise<void> => {
                const cleanupFailures: string[] = [];
                const deleteChecked = async (entity: BaseEntity, label: string): Promise<void> => {
                    const deleted = await entity.Delete();
                    if (!deleted) {
                        const detail = entity.LatestResult?.CompleteMessage ?? entity.LatestResult?.Message ?? 'unknown error';
                        const msg = `W4S1 cleanup: failed deleting ${label} (${entity.EntityInfo.Name}): ${detail}`;
                        LogError(msg);
                        cleanupFailures.push(msg);
                    }
                };

                if (scopeId) {
                    const logRes = await rv.RunView<BaseEntity>(
                        {
                            EntityName: 'MJ: Search Execution Logs',
                            ExtraFilter: `[ScopeDecisionJSON] LIKE '%${EscapeSQLString(scopeId)}%'`,
                            ResultType: 'entity_object',
                        },
                        ctx.User,
                    );
                    if (!logRes.Success) {
                        const msg = `W4S1 cleanup: failed querying MJ: Search Execution Logs: ${logRes.ErrorMessage ?? 'unknown error'}`;
                        LogError(msg);
                        cleanupFailures.push(msg);
                    } else {
                        for (const log of logRes.Results ?? []) {
                            await deleteChecked(log, 'search execution log');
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
                    if (!permRes.Success) {
                        const msg = `W4S1 cleanup: failed querying MJ: Search Scope Permissions: ${permRes.ErrorMessage ?? 'unknown error'}`;
                        LogError(msg);
                        cleanupFailures.push(msg);
                    } else {
                        for (const p of permRes.Results ?? []) {
                            await deleteChecked(p, 'search scope permission');
                        }
                    }
                }
                for (let i = created.length - 1; i >= 0; i--) {
                    const rec = created[i];
                    if (!rec.IsSaved) {
                        continue;
                    }
                    await deleteChecked(rec, `created fixture #${i}`);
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
                    if (!gpRes.Success) {
                        const msg = `W4S1 cleanup: failed querying MJ: Graph Permissions: ${gpRes.ErrorMessage ?? 'unknown error'}`;
                        LogError(msg);
                        cleanupFailures.push(msg);
                    } else {
                        for (const gp of gpRes.Results ?? []) {
                            await deleteChecked(gp, 'graph permission');
                        }
                    }
                }
                if (restrictedUserId) {
                    const urRes = await rv.RunView<BaseEntity>(
                        {
                            EntityName: 'MJ: User Roles',
                            ExtraFilter: `[UserID] = '${EscapeSQLString(restrictedUserId)}'`,
                            ResultType: 'entity_object',
                        },
                        ctx.User,
                    );
                    if (!urRes.Success) {
                        const msg = `W4S1 cleanup: failed querying MJ: User Roles: ${urRes.ErrorMessage ?? 'unknown error'}`;
                        LogError(msg);
                        cleanupFailures.push(msg);
                    } else {
                        for (const ur of urRes.Results ?? []) {
                            await deleteChecked(ur, 'restricted user role');
                        }
                    }
                    const u = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
                    if (await u.Load(restrictedUserId)) {
                        await deleteChecked(u, 'restricted user');
                    }
                }
                if (testQueryId) {
                    await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                }
                await SearchEngineBase.Instance.Config(true, ctx.User, ctx.Provider);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
                if (cleanupFailures.length > 0 && !testFailed) {
                    throw new Error(`W4S1 cleanup failed:\n${cleanupFailures.join('\n')}`);
                }
            };

            try {
                LoadGraphEdgeProviders();

                // 1. Borrow existing provider, Canon graph type, concept type, and UI role
                const [provRes, gtRes, ctRes, uiRoleRes] = await Promise.all([
                    rv.RunView<MJSearchProviderEntity>({ EntityName: 'MJ: Search Providers', MaxRows: 1, ResultType: 'entity_object' }, ctx.User),
                    rv.RunView<{ ID: string }>({ EntityName: 'MJ: Graph Types', ExtraFilter: '[IsCanon] = 1', MaxRows: 1, ResultType: 'simple' }, ctx.User),
                    rv.RunView<{ ID: string }>({ EntityName: 'MJ: Graph Concept Types', MaxRows: 1, ResultType: 'simple' }, ctx.User),
                    rv.RunView<{ ID: string; Name: string }>({ EntityName: 'MJ: Roles', ExtraFilter: "[Name] = 'UI'", MaxRows: 1, ResultType: 'simple' }, ctx.User),
                ]);
                Assert(provRes.Success && (provRes.Results?.length ?? 0) > 0, 'W4S1: expected at least one MJ: Search Providers row');
                Assert(gtRes.Success && (gtRes.Results?.length ?? 0) > 0, 'W4S1: expected a Canon MJ: Graph Types row');
                Assert(ctRes.Success && (ctRes.Results?.length ?? 0) > 0, 'W4S1: expected an MJ: Graph Concept Types row');
                Assert(uiRoleRes.Success && (uiRoleRes.Results?.length ?? 0) > 0, 'W4S1: expected UI role in MJ: Roles');
                const borrowedProvider = provRes.Results[0];
                const uiRole = uiRoleRes.Results[0];

                // 2. Create a restricted non-Owner user holding ONLY the UI role (no grant on our new graph!)
                const uRec = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
                uRec.NewRecord();
                uRec.Name = `W4S1 Restricted ${suffix}`;
                uRec.FirstName = 'W4S1';
                uRec.LastName = `Restricted${suffix}`;
                uRec.Email = `w4s1-restricted-${suffix}@example.com`;
                uRec.Type = 'User';
                uRec.IsActive = true;
                Assert(await uRec.Save(), `W4S1: failed saving restricted user: ${uRec.LatestResult?.CompleteMessage}`);
                restrictedUserId = uRec.ID;

                const urRec = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
                urRec.NewRecord();
                urRec.UserID = uRec.ID;
                urRec.RoleID = uiRole.ID;
                Assert(await urRec.Save(), `W4S1: failed assigning UI role to restricted user: ${urRec.LatestResult?.CompleteMessage}`);

                const restrictedUser = new UserInfo(undefined, {
                    ID: uRec.ID,
                    Name: uRec.Name,
                    Email: uRec.Email,
                    Type: 'User',
                    UserRoles: [{ UserID: uRec.ID, RoleID: uiRole.ID, Role: uiRole.Name }],
                });

                // 3. Create an isolated test graph + TWO approved concepts with a unique search token
                //    (newly created graph grants Approve to ctx.User and NOTHING to restrictedUser)
                const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
                graph.NewRecord();
                graph.Name = `W4S1 Secret Scope Graph ${suffix}`;
                graph.GraphTypeID = gtRes.Results[0].ID;
                graph.Status = 'Active';
                Assert(await graph.Save(), `W4S1: failed saving test graph: ${graph.LatestResult?.Message}`);
                created.push(graph);
                graphId = graph.ID;

                const token = `W4S1Token${suffix}`;
                const concept1 = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                concept1.NewRecord();
                concept1.GraphID = graph.ID;
                concept1.ConceptTypeID = ctRes.Results[0].ID;
                concept1.Name = `${token} Alpha Metric`;
                concept1.Description = `Slice 4.1 concept one ${token}`;
                concept1.Status = 'Approved';
                concept1.Origin = 'Declared';
                Assert(await concept1.Save(), `W4S1: failed saving test concept 1: ${concept1.LatestResult?.Message}`);
                created.push(concept1);

                const concept2 = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                concept2.NewRecord();
                concept2.GraphID = graph.ID;
                concept2.ConceptTypeID = ctRes.Results[0].ID;
                concept2.Name = `${token} Beta Metric`;
                concept2.Description = `Slice 4.1 concept two ${token}`;
                concept2.Status = 'Approved';
                concept2.Origin = 'Declared';
                Assert(await concept2.Save(), `W4S1: failed saving test concept 2: ${concept2.LatestResult?.Message}`);
                created.push(concept2);

                // 4. Create non-global scope with enabled SearchScopeProvider and ZERO SearchScopeGraphs rows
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

                // Grant restrictedUser Search (NOT Manage) on the scope
                const ssp = await ctx.Provider.GetEntityObject<MJSearchScopePermissionEntity>('MJ: Search Scope Permissions', ctx.User);
                ssp.NewRecord();
                ssp.SearchScopeID = scope.ID;
                ssp.UserID = restrictedUser.ID;
                ssp.RoleID = null;
                ssp.PermissionLevel = 'Search';
                Assert(await ssp.Save(), `W4S1: failed granting Search on scope to restricted user: ${ssp.LatestResult?.Message}`);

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

                // Phase 1 (D8): Empty MJ: Search Scope Graphs MUST reach NO graph
                const emptyExplains: ScopeExplanation[] = await probeEngine.ExplainScope({ ScopeIDs: [scope.ID] }, ctx.User);
                AssertEqual(emptyExplains.length, 1, 'W4S1: ExplainScope should return 1 explanation');
                AssertEqual(emptyExplains[0].Reachable, false, 'W4S1 (D8): scope with no MJ: Search Scope Graphs rows must be unreachable for GraphSearchProvider');
                AssertEqual(emptyExplains[0].Lanes.filter((l) => l.Kind === 'Graph').length, 0, 'W4S1: ExplainScope must report 0 Graph lanes when table is empty');
                const emptySearch = await probeEngine.Search({ Query: token, ScopeIDs: [scope.ID], MaxResults: 10 }, ctx.User);
                AssertEqual(emptySearch.Results.length, 0, 'W4S1 (D8): scope with no graph rows must return 0 results and never fall back to MJ Canon');

                // Phase 2 (Finding 406): Legacy ScopeConfig.graphNames works ONLY before first governed row,
                // and creating the first governed row removes graphNames from ScopeConfig in the same save!
                scope.ScopeConfig = JSON.stringify({ graphNames: [graph.Name] });
                Assert(await scope.Save(), `W4S1: failed saving legacy ScopeConfig.graphNames: ${scope.LatestResult?.Message}`);
                await SearchEngineBase.Instance.Config(true, ctx.User, ctx.Provider);
                probeEngine.ClearResultCache();

                const legacyExplains = await probeEngine.ExplainScope({ ScopeIDs: [scope.ID] }, ctx.User);
                AssertEqual(legacyExplains[0].Reachable, true, 'W4S1: legacy ScopeConfig.graphNames fallback must be reachable before first governed row');
                Assert(
                    legacyExplains[0].Diagnostics.some((d) => d.includes('legacy ScopeConfig.graphNames')),
                    'W4S1: ExplainScope must report migration diagnostic for legacy ScopeConfig.graphNames',
                );
                const legacySearch = await probeEngine.Search({ Query: token, ScopeIDs: [scope.ID], MaxResults: 10 }, ctx.User);
                AssertEqual(
                    legacySearch.Results.length,
                    2,
                    'W4S1: legacy ScopeConfig.graphNames fallback must return both matching concepts before first governed row',
                );

                // Phase 3 (Findings 406, 407, 432, 435): Add governed MJ: Search Scope Graphs row with MaxResults = 1
                const sg = await ctx.Provider.GetEntityObject<MJSearchScopeGraphEntity>('MJ: Search Scope Graphs', ctx.User);
                sg.NewRecord();
                sg.SearchScopeID = scope.ID;
                sg.GraphID = graph.ID;
                sg.Priority = 10;
                sg.MaxResults = 1;
                Assert(await sg.Save(), `W4S1: failed saving MJ: Search Scope Graphs row: ${sg.LatestResult?.Message}`);
                created.push(sg);

                // Reload scope from DB and verify legacy graphNames was cleared in the same transaction!
                const reloadedScope = await ctx.Provider.GetEntityObject<MJSearchScopeEntity>('MJ: Search Scopes', ctx.User);
                Assert(await reloadedScope.Load(scope.ID), 'W4S1: failed reloading scope after creating governed graph row');
                const parsedAfterGoverned = reloadedScope.ScopeConfig ? (JSON.parse(reloadedScope.ScopeConfig) as Record<string, unknown>) : null;
                Assert(
                    !parsedAfterGoverned || !Object.prototype.hasOwnProperty.call(parsedAfterGoverned, 'graphNames'),
                    `W4S1 (406): creating first governed row must clear legacy graphNames from ScopeConfig, got: ${reloadedScope.ScopeConfig}`,
                );

                await SearchEngineBase.Instance.Config(true, ctx.User, ctx.Provider);
                probeEngine.ClearResultCache();

                const boundExplains = await probeEngine.ExplainScope({ ScopeIDs: [scope.ID] }, ctx.User);
                AssertEqual(boundExplains[0].Reachable, true, 'W4S1: scope with governed MJ: Search Scope Graphs row must be reachable');
                const graphLanes = boundExplains[0].Lanes.filter((l) => l.Kind === 'Graph');
                AssertEqual(graphLanes.length, 1, 'W4S1: ExplainScope must report 1 Graph lane');
                AssertEqual(graphLanes[0].Target, graph.Name, 'W4S1: ExplainScope Graph lane Target must match graph name');
                AssertEqual(graphLanes[0].Status, 'Active', 'W4S1: ExplainScope Graph lane Status must be Active');

                // Finding 407: Per-graph MaxResults=1 must cap the 2 matching concepts to 1 AND return a notice!
                const cappedSearch = await probeEngine.Search({ Query: token, ScopeIDs: [scope.ID], MaxResults: 10 }, ctx.User);
                AssertEqual(cappedSearch.Results.length, 1, 'W4S1 (407): MaxResults=1 on bound graph must return at most 1 hit from that graph');
                Assert(
                    UUIDsEqual(cappedSearch.Results[0].RecordID, concept1.ID) || UUIDsEqual(cappedSearch.Results[0].RecordID, concept2.ID),
                    'W4S1: capped result must be one of our bound graph concepts',
                );
                Assert(
                    (cappedSearch.Notices ?? []).some((n) => n.includes('MaxResults=1') && n.includes(graph.Name)),
                    `W4S1 (407): SearchResult.Notices must report per-graph MaxResults cap, got: ${JSON.stringify(cappedSearch.Notices)}`,
                );

                // Findings 406 / 432 / 435: Manually attempting to re-add legacy ScopeConfig.graphNames
                // while a governed row exists must either be refused on Save OR ignored by Search/ExplainScope.
                const reAddWhileGoverned = await ctx.Provider.GetEntityObject<MJSearchScopeEntity>('MJ: Search Scopes', ctx.User);
                Assert(await reAddWhileGoverned.Load(scope.ID), 'W4S1 (432/435): failed reloading scope for re-add check');
                const cfgWhileGoverned = reAddWhileGoverned.ScopeConfig
                    ? (JSON.parse(reAddWhileGoverned.ScopeConfig) as Record<string, unknown>)
                    : {};
                reAddWhileGoverned.ScopeConfig = JSON.stringify({
                    ...cfgWhileGoverned,
                    graphNames: [graph.Name],
                });
                const reAddWhileGovernedSaved = await reAddWhileGoverned.Save();
                await SearchEngineBase.Instance.Config(true, ctx.User, ctx.Provider);
                probeEngine.ClearResultCache();
                const explainWhileReAdded = await probeEngine.ExplainScope({ ScopeIDs: [scope.ID] }, ctx.User);
                Assert(
                    !explainWhileReAdded[0].Diagnostics.some((d) => d.includes('legacy ScopeConfig.graphNames')),
                    `W4S1 (406/432/435): legacy graphNames fallback must remain disabled while a governed row exists (saveReturned=${reAddWhileGovernedSaved})`,
                );
                const searchWhileReAdded = await probeEngine.Search({ Query: token, ScopeIDs: [scope.ID], MaxResults: 10 }, ctx.User);
                AssertEqual(
                    searchWhileReAdded.Results.length,
                    1,
                    `W4S1 (406/432/435): governed MaxResults=1 must remain authoritative in real Search even after attempting to re-add graphNames (saveReturned=${reAddWhileGovernedSaved})`,
                );

                // Phase 4 (Findings 403, 404, 408): Restricted non-Owner user CANNOT see unreadable bound graph
                // in Search, ExplainScope, OR RunView('MJ: Search Scope Graphs')!
                probeEngine.ClearResultCache();
                const restrictedExplain = await probeEngine.ExplainScope({ ScopeIDs: [scope.ID] }, restrictedUser);
                AssertEqual(restrictedExplain.length, 1, 'W4S1 (403): restricted ExplainScope should return 1 explanation');
                AssertEqual(restrictedExplain[0].Entitlement?.Allowed, true, 'W4S1 (403): restricted user has Search entitlement on the scope');
                AssertEqual(restrictedExplain[0].Lanes.filter((l) => l.Kind === 'Graph').length, 0, 'W4S1 (403): unreadable bound graph must be omitted from ExplainScope.Lanes');
                AssertEqual(restrictedExplain[0].Reachable, false, 'W4S1 (403): scope with only unreadable graph must be Reachable=false for restricted user');
                const serializedExplain = JSON.stringify(restrictedExplain[0]);
                Assert(!serializedExplain.includes(graph.Name), 'W4S1 (403): ExplainScope must NOT disclose unreadable graph name');
                Assert(!serializedExplain.toLowerCase().includes(graph.ID.toLowerCase()), 'W4S1 (403): ExplainScope must NOT disclose unreadable graph ID');

                const restrictedSearch = await probeEngine.Search({ Query: token, ScopeIDs: [scope.ID], MaxResults: 10 }, restrictedUser);
                AssertEqual(restrictedSearch.Results.length, 0, 'W4S1 (403/408): restricted user must get 0 hits from unreadable bound graph');

                const restrictedBindings = await rv.RunView<{ ID: string; Graph?: string }>(
                    {
                        EntityName: 'MJ: Search Scope Graphs',
                        ExtraFilter: `[SearchScopeID] = '${EscapeSQLString(scope.ID)}'`,
                        ResultType: 'simple',
                    },
                    restrictedUser,
                );
                Assert(restrictedBindings.Success, `W4S1 (404): RunView on MJ: Search Scope Graphs should succeed: ${restrictedBindings.ErrorMessage}`);
                AssertEqual(
                    restrictedBindings.Results.length,
                    0,
                    'W4S1 (404): restricted user without Read on graph or Manage on scope must see 0 MJ: Search Scope Graphs rows',
                );

                // Phase 5 (Findings 406, 432, 435): Deleting the governed row MUST NOT resurrect legacy
                // ScopeConfig.graphNames in real Search, and manually re-adding graphNames when
                // hasGovernedGraphRows is set must still reach 0 graphs in real Search!
                Assert(await sg.Delete(), 'W4S1: failed deleting SearchScopeGraph row');
                created.pop();
                await SearchEngineBase.Instance.Config(true, ctx.User, ctx.Provider);
                probeEngine.ClearResultCache();

                const afterDeleteSearch = await probeEngine.Search({ Query: token, ScopeIDs: [scope.ID], MaxResults: 10 }, ctx.User);
                AssertEqual(
                    afterDeleteSearch.Results.length,
                    0,
                    'W4S1 (406): deleting the last governed row must leave the scope reaching 0 graphs (never resurrecting legacy graphNames)',
                );

                const scopeAfterDelete = await ctx.Provider.GetEntityObject<MJSearchScopeEntity>('MJ: Search Scopes', ctx.User);
                Assert(await scopeAfterDelete.Load(scope.ID), 'W4S1 (432/435): failed reloading scope after deleting last governed row');
                const cfgAfterDelete = scopeAfterDelete.ScopeConfig
                    ? (JSON.parse(scopeAfterDelete.ScopeConfig) as Record<string, unknown>)
                    : {};
                scopeAfterDelete.ScopeConfig = JSON.stringify({
                    ...cfgAfterDelete,
                    [SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY]: true,
                    graphNames: [graph.Name],
                });
                const reAddAfterDeleteSaved = await scopeAfterDelete.Save();
                await SearchEngineBase.Instance.Config(true, ctx.User, ctx.Provider);
                probeEngine.ClearResultCache();

                const searchAfterReAdd = await probeEngine.Search({ Query: token, ScopeIDs: [scope.ID], MaxResults: 10 }, ctx.User);
                AssertEqual(
                    searchAfterReAdd.Results.length,
                    0,
                    `W4S1 (406/432/435): real Search must return 0 hits when hasGovernedGraphRows=true even if graphNames is re-added after deleting last governed row (saveReturned=${reAddAfterDeleteSaved})`,
                );
                const explainAfterReAdd = await probeEngine.ExplainScope({ ScopeIDs: [scope.ID] }, ctx.User);
                AssertEqual(
                    explainAfterReAdd[0].Reachable,
                    false,
                    'W4S1 (432/435): ExplainScope must remain unreachable when hasGovernedGraphRows=true and no governed rows exist',
                );
                AssertEqual(
                    explainAfterReAdd[0].Lanes.filter((l) => l.Kind === 'Graph').length,
                    0,
                    'W4S1 (432/435): ExplainScope must report 0 Graph lanes when hasGovernedGraphRows=true and no governed rows exist',
                );

                // Phase 6 (Finding 401): Restricted user running an Approved saved query over vwGraphConcepts MUST be refused
                const conceptEntity = ctx.Provider.EntityByName('MJ: Graph Concepts');
                if (!conceptEntity) {
                    throw new Error('W4S1 (401): expected MJ: Graph Concepts metadata');
                }
                const schemaPrefix = conceptEntity.SchemaName ? `${conceptEntity.SchemaName}.` : '';
                const testQuery = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                testQuery.NewRecord();
                testQuery.Name = `W4S1 Concept Probe Query ${suffix}`;
                testQuery.SQL = `SELECT Name, Description FROM ${schemaPrefix}${conceptEntity.BaseView}`;
                testQuery.Status = 'Approved';
                Assert(await testQuery.Save(), `W4S1 (401): failed saving test Approved query: ${testQuery.LatestResult?.CompleteMessage}`);
                created.push(testQuery);
                testQueryId = testQuery.ID;
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const queryProvider = 'RunQuery' in ctx.Provider ? (ctx.Provider as IMetadataProvider & IRunQueryProvider) : null;
                const rq = new RunQuery(queryProvider);
                const restrictedQueryRes = await rq.RunQuery({ QueryID: testQuery.ID }, restrictedUser);
                AssertEqual(
                    restrictedQueryRes.Success,
                    false,
                    'W4S1 (401): non-Owner restricted user must be refused when running an Approved saved query over vwGraphConcepts',
                );
                Assert(
                    (restrictedQueryRes.ErrorMessage ?? '').includes('does not exist or you do not have permission to run it'),
                    `W4S1 (401): refusal must use neutral unavailable-query message, got: ${restrictedQueryRes.ErrorMessage}`,
                );
            } catch (err) {
                testFailed = true;
                throw err;
            } finally {
                await cleanup();
            }
        },
    },
];

for (const check of CanonWave4ScopeGraphsChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
