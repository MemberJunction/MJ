/**
 * @fileoverview Integration check bundle `'canon-wave1-lookups'` (`IT199`) — Real-database
 * deterministic verification for Wave 1 Slice 1.2 (Graph-Scoped Concept Lookups By Name):
 *   - L1.1: Identical concept names across two active Canon graphs (`Graph A` & `Graph B`) plus an
 *     inactive graph resolve strictly to the requested graph across `ExplainConcept`, `FindConcepts`,
 *     `ResolveConcepts`, `ResolveGraphEndpoint`, `ExplainEntity`, `RenderCanonDocument`, and
 *     `CanonGraphExpansionService` with zero cross-graph bleed and fail-closed unknown/inactive handling.
 *   - L1.2: `Draft`/`Proposed`/unreadable rows never shadow `Approved` rows; `ExplainConcept`
 *     preserves positional backward compatibility and forwards `AudienceReaders` + owning graph;
 *     `CanonContext` expands matched seeds grouped by owning graph (`GraphID` -> `Graph.Name`).
 *   - L1.3: CoreActions (`Get Graph Context`, `Find Graph Path`, `Get Entity Details`) thread
 *     `GraphName` and `GraphNames` cleanly against real DB metadata and fail closed on unknown graphs.
 */

import { randomUUID } from 'node:crypto';
import { BaseRemotableOperation, RunView, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { ActionEngineServer } from '@memberjunction/actions';
import { RunActionParams, type ActionResult } from '@memberjunction/actions-base';
import {
    BaseGraphNodeAccessPolicy,
    CanonGraphEngine,
    GraphAccessPolicyRegistry,
    GraphEngine,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEntity,
    MJQueryCategoryEntity,
    MJQueryEntity,
    MJUserEntity,
    QueryEngine,
    type GraphAccessPolicyContext,
    type GraphFindPathInput,
    type GraphFindPathOutput,
    type GraphNodeAccessDecision,
    type GraphPolicyNode,
} from '@memberjunction/core-entities';
import { LoadGraphFindPathServerOperation } from '@memberjunction/core-entities-server';
import { EscapeSQLString, IsPlainObject, MJGlobal, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import { FixtureQuerySaveOptions } from './query-fixture-save-options';

const BUNDLE = 'canon-wave1-lookups';
const FIXTURE_TAG = '(mj-integration-test — safe to delete)';

interface SqlExecProvider {
    PlatformKey?: string;
    ExecuteSQL?<T>(query: string): Promise<T[]>;
}

type CleanupFn = () => Promise<unknown>;

async function runCleanups(cleanups: CleanupFn[], primaryFailed: boolean): Promise<void> {
    const errors: string[] = [];
    for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
            await cleanups[i]();
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`cleanup[${i}]: ${msg}`);
            console.error(`[${BUNDLE}] Cleanup step ${i} failed: ${msg}`);
        }
    }
    if (errors.length > 0 && !primaryFailed) {
        throw new Error(`${BUNDLE} teardown encountered ${errors.length} error(s): ${errors.join('; ')}`);
    }
}

function getSqlProvider(ctx: IntegrationCheckContext): IntegrationCheckContext['Provider'] & SqlExecProvider {
    return ctx.Provider as IntegrationCheckContext['Provider'] & SqlExecProvider;
}

async function execSql(ctx: IntegrationCheckContext, sql: string): Promise<void> {
    const p = getSqlProvider(ctx);
    if (typeof p.ExecuteSQL === 'function') {
        await p.ExecuteSQL(sql);
    }
}

async function deleteRecordChangesForRecord(ctx: IntegrationCheckContext, entityName: string, recordId: string): Promise<void> {
    const p = getSqlProvider(ctx);
    const entity = ctx.Provider.EntityByName(entityName);
    if (!entity || typeof p.ExecuteSQL !== 'function') {
        return;
    }
    const isPg = p.PlatformKey === 'postgresql';
    const schema = ctx.Schema || '__mj';
    const qIdent = (name: string) => (isPg ? `"${name}"` : `[${name}]`);
    const rcTable = isPg ? `"${schema}"."RecordChange"` : `[${schema}].[RecordChange]`;
    const safeId = EscapeSQLString(recordId.toLowerCase());
    await execSql(
        ctx,
        `DELETE FROM ${rcTable} WHERE ${qIdent('EntityID')} = '${entity.ID}' AND LOWER(${qIdent('RecordID')}) IN ('${safeId}', 'id|${safeId}')`,
    );
}

async function deleteTrackedActionExecutionLogs(
    ctx: IntegrationCheckContext,
    executionLogIds: readonly string[],
): Promise<void> {
    if (executionLogIds.length === 0) {
        return;
    }
    const p = getSqlProvider(ctx);
    if (typeof p.ExecuteSQL !== 'function') {
        return;
    }
    const isPg = p.PlatformKey === 'postgresql';
    const schema = ctx.Schema || '__mj';
    const qIdent = (name: string) => (isPg ? `"${name}"` : `[${name}]`);
    const qTbl = (t: string) => (isPg ? `"${schema}"."${t}"` : `[${schema}].[${t}]`);
    const uniqueIds = Array.from(new Set(executionLogIds.filter(Boolean)));
    if (uniqueIds.length === 0) {
        return;
    }
    const quoted = uniqueIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    await execSql(ctx, `DELETE FROM ${qTbl('ActionExecutionLog')} WHERE ${qIdent('ID')} IN (${quoted})`);
}

async function deleteAuditLogsForCreatedGraphs(
    ctx: IntegrationCheckContext,
    graphIds: readonly string[],
): Promise<void> {
    if (graphIds.length === 0) {
        return;
    }
    const graphsEntity = ctx.Provider.EntityByName('MJ: Graphs');
    const p = getSqlProvider(ctx);
    if (!graphsEntity || typeof p.ExecuteSQL !== 'function') {
        return;
    }
    const isPg = p.PlatformKey === 'postgresql';
    const schema = ctx.Schema || '__mj';
    const qIdent = (name: string) => (isPg ? `"${name}"` : `[${name}]`);
    const qTbl = (t: string) => (isPg ? `"${schema}"."${t}"` : `[${schema}].[${t}]`);
    const quoted = graphIds.map((id) => `'${EscapeSQLString(id.toLowerCase())}'`).join(',');
    await execSql(
        ctx,
        `DELETE FROM ${qTbl('AuditLog')} WHERE ${qIdent('EntityID')} = '${EscapeSQLString(graphsEntity.ID)}' AND LOWER(${qIdent('RecordID')}) IN (${quoted})`,
    );
}

interface LookupSeedContext {
    CanonGraphTypeID: string;
    TermConceptTypeID: string;
    MeasuresEdgeTypeID: string;
    DescribesEdgeTypeID: string;
    QueryCategoryID: string;
    EntitiesEntityID: string;
    QueryEntityID: string;
    ConceptEntityID: string;
    UsersEntityID: string;
}

async function loadLookupSeedContext(
    ctx: IntegrationCheckContext,
    suffix: string,
    cleanups: CleanupFn[],
): Promise<LookupSeedContext> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const [graphTypes, conceptTypes, edgeTypes, categories] = await rv.RunViews<{ ID: string; Name: string }>(
        [
            { EntityName: 'MJ: Graph Types', ExtraFilter: `Name = 'Canon'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
            { EntityName: 'MJ: Graph Concept Types', ExtraFilter: `Name = 'Term'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
            { EntityName: 'MJ: Graph Edge Types', ExtraFilter: `Name IN ('Measures', 'Describes')`, Fields: ['ID', 'Name'], ResultType: 'simple' },
            { EntityName: 'MJ: Query Categories', MaxRows: 1, Fields: ['ID', 'Name'], ResultType: 'simple' },
        ],
        ctx.User,
    );
    Assert(graphTypes.Success && graphTypes.Results.length > 0, 'Seeded Canon GraphType required');
    Assert(conceptTypes.Success && conceptTypes.Results.length > 0, 'Seeded Term ConceptType required');
    Assert(edgeTypes.Success && edgeTypes.Results.length >= 2, 'Seeded Measures and Describes EdgeTypes required');

    const measures = edgeTypes.Results.find((e) => e.Name === 'Measures');
    const describes = edgeTypes.Results.find((e) => e.Name === 'Describes');
    Assert(measures != null && describes != null, 'Measures and Describes EdgeTypes must exist');

    let queryCategoryId = categories.Success && categories.Results.length > 0 ? categories.Results[0].ID : '';
    if (!queryCategoryId) {
        const cat = await ctx.Provider.GetEntityObject<MJQueryCategoryEntity>('MJ: Query Categories', ctx.User);
        cat.NewRecord();
        cat.Name = `CW1 L1 Category ${suffix} ${FIXTURE_TAG}`;
        Assert(await cat.Save(), `Failed creating Query Category: ${cat.LatestResult?.CompleteMessage}`);
        queryCategoryId = cat.ID;
        cleanups.push(async () => {
            await deleteRecordChangesForRecord(ctx, 'MJ: Query Categories', cat.ID);
            await cat.Delete();
        });
    }

    const entitiesEntity = ctx.Provider.EntityByName('MJ: Entities');
    const queryEntity = ctx.Provider.EntityByName('MJ: Queries');
    const conceptEntity = ctx.Provider.EntityByName('MJ: Graph Concepts');
    const usersEntity = ctx.Provider.EntityByName('MJ: Users');
    Assert(entitiesEntity != null && queryEntity != null && conceptEntity != null && usersEntity != null, 'Core metadata entities required');

    return {
        CanonGraphTypeID: graphTypes.Results[0].ID,
        TermConceptTypeID: conceptTypes.Results[0].ID,
        MeasuresEdgeTypeID: measures!.ID,
        DescribesEdgeTypeID: describes!.ID,
        QueryCategoryID: queryCategoryId,
        EntitiesEntityID: entitiesEntity!.ID,
        QueryEntityID: queryEntity!.ID,
        ConceptEntityID: conceptEntity!.ID,
        UsersEntityID: usersEntity!.ID,
    };
}

async function createGraph(
    ctx: IntegrationCheckContext,
    seedCtx: LookupSeedContext,
    name: string,
    status: 'Active' | 'Disabled',
    cleanups: CleanupFn[],
): Promise<MJGraphEntity> {
    const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
    graph.NewRecord();
    graph.Name = name;
    graph.GraphTypeID = seedCtx.CanonGraphTypeID;
    graph.LoadMode = 'OnDemand';
    graph.Status = status;
    Assert(await graph.Save(), `Failed creating graph '${name}': ${graph.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesForRecord(ctx, 'MJ: Graphs', graph.ID);
        await graph.Delete();
    });
    return graph;
}

async function createApprovedQuery(
    ctx: IntegrationCheckContext,
    seedCtx: LookupSeedContext,
    name: string,
    sqlTag: string,
    cleanups: CleanupFn[],
): Promise<MJQueryEntity> {
    const query = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
    query.NewRecord();
    query.Name = name;
    query.CategoryID = seedCtx.QueryCategoryID;
    query.SQL = `SELECT 1 AS MetricValue -- ${sqlTag}`;
    query.Status = 'Approved';
    Assert(await query.Save(FixtureQuerySaveOptions()), `Failed saving query '${name}': ${query.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesForRecord(ctx, 'MJ: Queries', query.ID);
        await query.Delete(FixtureQuerySaveOptions());
    });
    return query;
}

async function createConcept(
    ctx: IntegrationCheckContext,
    seedCtx: LookupSeedContext,
    graphId: string,
    name: string,
    specification: string,
    status: MJGraphConceptEntity['Status'],
    cleanups: CleanupFn[],
): Promise<MJGraphConceptEntity> {
    const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    concept.NewRecord();
    concept.GraphID = graphId;
    concept.ConceptTypeID = seedCtx.TermConceptTypeID;
    concept.Name = name;
    concept.Description = `${name} (${status})`;
    concept.Specification = specification;
    concept.Status = status;
    concept.Origin = 'Declared';
    Assert(await concept.Save(), `Failed saving concept '${name}': ${concept.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesForRecord(ctx, 'MJ: Graph Concepts', concept.ID);
        await concept.Delete();
    });
    return concept;
}

async function createEdge(
    ctx: IntegrationCheckContext,
    graphId: string,
    edgeTypeId: string,
    sourceEntityId: string,
    sourceRecordId: string,
    targetEntityId: string,
    targetRecordId: string,
    cleanups: CleanupFn[],
): Promise<MJGraphEdgeEntity> {
    const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    edge.NewRecord();
    edge.GraphID = graphId;
    edge.EdgeTypeID = edgeTypeId;
    edge.SourceEntityID = sourceEntityId;
    edge.SourceRecordID = sourceRecordId;
    edge.TargetEntityID = targetEntityId;
    edge.TargetRecordID = targetRecordId;
    edge.Status = 'Approved';
    edge.Origin = 'Declared';
    edge.Weight = 0.9;
    Assert(await edge.Save(), `Failed saving graph edge: ${edge.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesForRecord(ctx, 'MJ: Graph Edges', edge.ID);
        await edge.Delete();
    });
    return edge;
}

async function createThrowawayUser(ctx: IntegrationCheckContext, suffix: string, cleanups: CleanupFn[]): Promise<UserInfo> {
    const user = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
    user.NewRecord();
    user.Name = `cw1-l1-user-${suffix}`;
    user.FirstName = 'CW1';
    user.LastName = suffix;
    user.Email = `cw1-l1-${suffix}@integration.test`;
    user.Type = 'User';
    user.IsActive = true;
    Assert(await user.Save(), `Failed saving throwaway user: ${user.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesForRecord(ctx, 'MJ: Users', user.ID);
        await user.Delete();
    });
    return new UserInfo(ctx.Provider, {
        ID: user.ID,
        Name: user.Name,
        Email: user.Email,
        FirstName: user.FirstName,
        LastName: user.LastName,
        IsActive: true,
        Type: 'User',
        UserRoles: [],
    });
}

/**
 * Runs an action the way an agent does (Finding 44): builds the input list strictly from the
 * action's declared metadata `MJ: Action Params` (`Type === 'Input' || Type === 'Both'`). Any
 * undeclared parameter name fails the check immediately rather than bypassing tool schema metadata.
 * Also records `result.LogEntry?.ID` into `trackedExecutionLogIds` for surgical cleanup (Finding 45).
 */
async function runCoreAction(
    actionName: string,
    paramsList: Array<{ Name: string; Value: unknown }>,
    user: UserInfo,
    provider: IMetadataProvider,
    trackedExecutionLogIds: string[],
): Promise<ActionResult> {
    const action = ActionEngineServer.Instance.Actions.find((a) => a.Name === actionName);
    Assert(action != null, `Seeded action '${actionName}' must exist`);
    const declaredInputParams = ActionEngineServer.Instance.ActionParams.filter(
        (p) => UUIDsEqual(p.ActionID, action!.ID) && (p.Type === 'Input' || p.Type === 'Both'),
    );
    const declaredByLower = new Map(declaredInputParams.map((p) => [p.Name.trim().toLowerCase(), p]));
    const boundParams = paramsList.map((p) => {
        const declared = declaredByLower.get(p.Name.trim().toLowerCase());
        Assert(
            declared != null,
            `Action '${actionName}' does not declare input parameter '${p.Name}' in MJ: Action Params (Finding 44)`,
        );
        return { Name: declared!.Name, Value: p.Value, Type: 'Input' as const };
    });

    const runParams = new RunActionParams();
    runParams.Action = action!;
    runParams.ContextUser = user;
    runParams.Provider = provider;
    // L1.3 exercises Wave 1 lexical Get Graph Context scoping without a semantic search provider;
    // opt out of D64 semantic-only CanonContextResolver so L1.3 stays deterministic when the host flag is ON.
    runParams.Params =
        actionName === 'Get Graph Context'
            ? [...boundParams, { Name: 'UseCanonContextResolver', Value: false, Type: 'Input' as const }]
            : boundParams;
    const result = await ActionEngineServer.Instance.RunAction(runParams);
    if (result.LogEntry?.ID) {
        trackedExecutionLogIds.push(result.LogEntry.ID);
    }
    return result;
}

interface OutputCandidate {
    Name?: string;
    RecordID?: string;
    GraphName?: string;
    GraphID?: string;
    Status?: string;
}

function extractOutputCandidates(result: ActionResult): OutputCandidate[] {
    const raw = result.Params?.find((p) => p.Name === 'Candidates' && p.Type === 'Output')?.Value;
    if (!Array.isArray(raw)) {
        return [];
    }
    const candidates: OutputCandidate[] = [];
    for (const item of raw) {
        if (!IsPlainObject(item)) {
            continue;
        }
        candidates.push({
            Name: typeof item['Name'] === 'string' ? item['Name'] : undefined,
            RecordID: typeof item['RecordID'] === 'string' ? item['RecordID'] : undefined,
            GraphName: typeof item['GraphName'] === 'string' ? item['GraphName'] : undefined,
            GraphID: typeof item['GraphID'] === 'string' ? item['GraphID'] : undefined,
            Status: typeof item['Status'] === 'string' ? item['Status'] : undefined,
        });
    }
    return candidates;
}

export const CanonWave1LookupsChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.L1_1`,
        Name: 'L1.1: Identical concept names across Graph A, Graph B, and inactive graphs stay strictly isolated and fail closed',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);
            const sharedName = `SharedMetric_${suffix}`;
            let failed = false;

            try {
                const seedCtx = await loadLookupSeedContext(ctx, suffix, cleanups);
                const graphA = await createGraph(ctx, seedCtx, `CW1 L1 Graph A ${suffix} ${FIXTURE_TAG}`, 'Active', cleanups);
                const graphB = await createGraph(ctx, seedCtx, `CW1 L1 Graph B ${suffix} ${FIXTURE_TAG}`, 'Active', cleanups);
                const graphInactive = await createGraph(ctx, seedCtx, `CW1 L1 Graph Off ${suffix} ${FIXTURE_TAG}`, 'Disabled', cleanups);

                const queryA = await createApprovedQuery(ctx, seedCtx, `CW1 L1 Query A ${suffix} ${FIXTURE_TAG}`, `a-${suffix}`, cleanups);
                const queryB = await createApprovedQuery(ctx, seedCtx, `CW1 L1 Query B ${suffix} ${FIXTURE_TAG}`, `b-${suffix}`, cleanups);

                const conceptA = await createConcept(ctx, seedCtx, graphA.ID, sharedName, `Spec Alpha ${suffix}`, 'Approved', cleanups);
                const conceptB = await createConcept(ctx, seedCtx, graphB.ID, sharedName, `Spec Beta ${suffix}`, 'Approved', cleanups);
                await createConcept(ctx, seedCtx, graphInactive.ID, sharedName, `Spec Inactive ${suffix}`, 'Approved', cleanups);

                await createEdge(ctx, graphA.ID, seedCtx.MeasuresEdgeTypeID, seedCtx.QueryEntityID, queryA.ID, seedCtx.ConceptEntityID, conceptA.ID, cleanups);
                await createEdge(ctx, graphB.ID, seedCtx.MeasuresEdgeTypeID, seedCtx.QueryEntityID, queryB.ID, seedCtx.ConceptEntityID, conceptB.ID, cleanups);
                await createEdge(ctx, graphA.ID, seedCtx.DescribesEdgeTypeID, seedCtx.EntitiesEntityID, seedCtx.UsersEntityID, seedCtx.ConceptEntityID, conceptA.ID, cleanups);
                await createEdge(ctx, graphB.ID, seedCtx.DescribesEdgeTypeID, seedCtx.EntitiesEntityID, seedCtx.UsersEntityID, seedCtx.ConceptEntityID, conceptB.ID, cleanups);

                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const expA = await CanonGraphEngine.Instance.ExplainConcept(sharedName, ctx.User, { GraphName: graphA.Name });
                AssertEqual(expA.Status, 'Matched', 'ExplainConcept(Graph A) must return Matched');
                Assert(expA.Explanation != null && UUIDsEqual(expA.Explanation.Concept.RecordID, conceptA.ID), 'ExplainConcept(Graph A) must resolve strictly to Concept A');
                AssertEqual(expA.Explanation!.GraphName, graphA.Name, 'ExplainConcept(Graph A) must report owning Graph A');
                AssertEqual(expA.Explanation!.Specification, `Spec Alpha ${suffix}`, 'ExplainConcept(Graph A) must return Spec Alpha');
                Assert(expA.Explanation!.Subgraph.Nodes.some((n) => UUIDsEqual(n.RecordID, queryA.ID)), 'ExplainConcept(Graph A) must include Query A');
                Assert(!expA.Explanation!.Subgraph.Nodes.some((n) => UUIDsEqual(n.RecordID, queryB.ID)), 'ExplainConcept(Graph A) must NOT leak Query B');

                const expB = await CanonGraphEngine.Instance.ExplainConcept(sharedName, ctx.User, { GraphName: graphB.Name });
                AssertEqual(expB.Status, 'Matched', 'ExplainConcept(Graph B) must return Matched');
                Assert(expB.Explanation != null && UUIDsEqual(expB.Explanation.Concept.RecordID, conceptB.ID), 'ExplainConcept(Graph B) must resolve strictly to Concept B');
                AssertEqual(expB.Explanation!.GraphName, graphB.Name, 'ExplainConcept(Graph B) must report owning Graph B');
                Assert(expB.Explanation!.Subgraph.Nodes.some((n) => UUIDsEqual(n.RecordID, queryB.ID)), 'ExplainConcept(Graph B) must include Query B');
                Assert(!expB.Explanation!.Subgraph.Nodes.some((n) => UUIDsEqual(n.RecordID, queryA.ID)), 'ExplainConcept(Graph B) must NOT leak Query A');

                // D52: unscoped ExplainConcept with the same approved name in two graphs (neither MJ Canon) returns Ambiguous with BOTH and their graphs
                const expUnscopedAmbig = await CanonGraphEngine.Instance.ExplainConcept(sharedName, ctx.User);
                AssertEqual(expUnscopedAmbig.Status, 'Ambiguous', 'D52: unscoped ExplainConcept across two active graphs must return Ambiguous');
                AssertEqual(expUnscopedAmbig.Explanation, null, 'D52: Ambiguous ExplainConcept must not silently pick an explanation');
                AssertEqual(expUnscopedAmbig.Candidates.length, 2, 'D52: Ambiguous ExplainConcept must return both matching concepts');
                Assert(
                    expUnscopedAmbig.Candidates.some((c) => UUIDsEqual(c.Node.RecordID, conceptA.ID) && c.GraphName === graphA.Name),
                    'D52: Ambiguous candidates must include Concept A with Graph A',
                );
                Assert(
                    expUnscopedAmbig.Candidates.some((c) => UUIDsEqual(c.Node.RecordID, conceptB.ID) && c.GraphName === graphB.Name),
                    'D52: Ambiguous candidates must include Concept B with Graph B',
                );

                // D52 / D44: when one of the two concepts is hidden from the caller/audience, unscoped ExplainConcept returns the single visible one (not Ambiguous)
                const origGetNodePolicy = GraphAccessPolicyRegistry.GetNodePolicy;
                class HideConceptAPolicy extends BaseGraphNodeAccessPolicy {
                    public async FilterNodes(
                        nodes: readonly GraphPolicyNode[],
                        policyCtx: GraphAccessPolicyContext,
                    ): Promise<Map<string, GraphNodeAccessDecision>> {
                        const base = origGetNodePolicy.call(GraphAccessPolicyRegistry, 'MJ: Graph Concepts');
                        const baseDecisions = base ? await base.FilterNodes(nodes, policyCtx) : new Map<string, GraphNodeAccessDecision>();
                        const decisions = new Map<string, GraphNodeAccessDecision>();
                        for (const node of nodes) {
                            if (UUIDsEqual(node.Ref.RecordID, conceptA.ID)) {
                                decisions.set(node.Key, 'Hidden');
                            } else {
                                decisions.set(node.Key, baseDecisions.get(node.Key) ?? 'Visible');
                            }
                        }
                        return decisions;
                    }
                }
                GraphAccessPolicyRegistry.GetNodePolicy = (entityName: string) =>
                    entityName === 'MJ: Graph Concepts' ? new HideConceptAPolicy() : origGetNodePolicy.call(GraphAccessPolicyRegistry, entityName);
                try {
                    const expOneHidden = await CanonGraphEngine.Instance.ExplainConcept(sharedName, ctx.User);
                    AssertEqual(expOneHidden.Status, 'Matched', 'D52: hiding one of two matching concepts must return Matched (not Ambiguous)');
                    Assert(
                        expOneHidden.Explanation != null && UUIDsEqual(expOneHidden.Explanation.Concept.RecordID, conceptB.ID),
                        'D52: single visible match must resolve to Concept B',
                    );
                    AssertEqual(expOneHidden.Explanation!.GraphName, graphB.Name, 'D52: single visible match must report Graph B');
                    AssertEqual(expOneHidden.Candidates.length, 0, 'D52: Matched ExplainConcept must have empty Candidates');
                } finally {
                    GraphAccessPolicyRegistry.GetNodePolicy = origGetNodePolicy;
                }

                AssertEqual(
                    (await CanonGraphEngine.Instance.ExplainConcept(conceptB.ID, ctx.User, { GraphName: graphA.Name })).Status,
                    'NoMatch',
                    'Cross-graph ConceptID lookup scoped to Graph A must fail closed',
                );
                AssertEqual(
                    (await CanonGraphEngine.Instance.ExplainConcept(sharedName, ctx.User, { GraphName: graphInactive.Name })).Status,
                    'NoMatch',
                    'ExplainConcept on inactive graph must fail closed',
                );
                AssertEqual(
                    (await CanonGraphEngine.Instance.ExplainConcept(sharedName, ctx.User, { GraphName: `Unknown_${suffix}` })).Status,
                    'NoMatch',
                    'ExplainConcept on unknown graph must fail closed',
                );

                const findA = await CanonGraphEngine.Instance.FindConcepts(sharedName, ctx.User, { GraphNames: [graphA.Name] });
                AssertEqual(findA.length, 1, 'FindConcepts(Graph A) must return exactly 1 concept');
                Assert(UUIDsEqual(findA[0].RecordID, conceptA.ID), 'FindConcepts(Graph A) must match Concept A');
                AssertEqual(
                    (await CanonGraphEngine.Instance.FindConcepts(sharedName, ctx.User, { GraphNames: [`Unknown_${suffix}`] })).length,
                    0,
                    'FindConcepts on unknown graph must return []',
                );

                const resA = await CanonGraphEngine.Instance.ResolveConcepts(sharedName, ctx.User, { GraphNames: [graphA.Name] });
                AssertEqual(resA.Status, 'Matched', 'ResolveConcepts(Graph A) must be Matched');
                const resBoth = await CanonGraphEngine.Instance.ResolveConcepts(sharedName, ctx.User, { GraphNames: [graphA.Name, graphB.Name] });
                AssertEqual(resBoth.Status, 'Ambiguous', 'ResolveConcepts across both active graphs with identical name must be Ambiguous');

                const epA = await CanonGraphEngine.Instance.ResolveGraphEndpoint({ Concept: sharedName }, graphA.Name, ctx.User);
                AssertEqual(epA.Status, 'Resolved', 'ResolveGraphEndpoint(Graph A) must resolve');
                Assert(epA.Node != null && UUIDsEqual(epA.Node.RecordID, conceptA.ID), 'ResolveGraphEndpoint(Graph A) must resolve Concept A');
                const epOff = await CanonGraphEngine.Instance.ResolveGraphEndpoint({ Concept: sharedName }, graphInactive.Name, ctx.User);
                AssertEqual(epOff.Status, 'NotFound', 'ResolveGraphEndpoint(inactive) must fail closed');

                const entA = await CanonGraphEngine.Instance.ExplainEntity('MJ: Users', ctx.User, { GraphName: graphA.Name });
                Assert(entA.DescribedConcepts.some((c) => UUIDsEqual(c.RecordID, conceptA.ID)), 'ExplainEntity(Graph A) must include Concept A');
                Assert(!entA.DescribedConcepts.some((c) => UUIDsEqual(c.RecordID, conceptB.ID)), 'ExplainEntity(Graph A) must NOT leak Concept B');
                const entOff = await CanonGraphEngine.Instance.ExplainEntity('MJ: Users', ctx.User, { GraphName: `Unknown_${suffix}` });
                AssertEqual(entOff.DescribedConcepts.length, 0, 'ExplainEntity(unknown) must fail closed');

                const docA = await CanonGraphEngine.Instance.RenderCanonDocument(ctx.User, { GraphName: graphA.Name, Question: sharedName });
                Assert(docA.includes(`Spec Alpha ${suffix}`), 'RenderCanonDocument(Graph A) must contain Graph A spec');
                Assert(!docA.includes(`Spec Beta ${suffix}`), 'RenderCanonDocument(Graph A) must NOT leak Graph B spec');
                AssertEqual(await CanonGraphEngine.Instance.RenderCanonDocument(ctx.User, { GraphName: graphInactive.Name }), '', 'RenderCanonDocument(inactive) must return empty string');

                const expansion = CanonGraphEngine.Instance.AsExpansionService();
                const seeds = await expansion.ResolveSeeds(sharedName, [graphA.Name, graphB.Name], ctx.User);
                const seedA = seeds.find((s) => UUIDsEqual(s.RecordID, conceptA.ID));
                const seedB = seeds.find((s) => UUIDsEqual(s.RecordID, conceptB.ID));
                AssertEqual(seedA?.GraphName, graphA.Name, 'ResolveSeeds must tag Concept A with Graph A');
                AssertEqual(seedB?.GraphName, graphB.Name, 'ResolveSeeds must tag Concept B with Graph B');

                const bleedCheck = await expansion.Expand(
                    { Seeds: [{ EntityName: 'MJ: Graph Concepts', RecordID: conceptB.ID }], GraphNames: [graphA.Name], MaxDepth: 2 },
                    ctx.User,
                );
                AssertEqual(bleedCheck.Nodes.length, 0, 'Expand(Graph A) must never admit Concept B seed');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
            }
        },
    },
    {
        Id: `${BUNDLE}.L1_2`,
        Name: 'L1.2: Draft/Proposed/unreadable rows never shadow Approved rows, and CanonContext groups seeds by owning graph',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);
            const shadowName = `ShadowTerm_${suffix}`;
            const tokenC = `FinanceUnique_${suffix}`;
            const tokenD = `SalesUnique_${suffix}`;
            let failed = false;

            try {
                const seedCtx = await loadLookupSeedContext(ctx, suffix, cleanups);
                const graphDraft = await createGraph(ctx, seedCtx, `CW1 L1 Draft ${suffix} ${FIXTURE_TAG}`, 'Active', cleanups);
                const graphProposed = await createGraph(ctx, seedCtx, `CW1 L1 Prop ${suffix} ${FIXTURE_TAG}`, 'Active', cleanups);
                const graphC = await createGraph(ctx, seedCtx, `CW1 L1 Graph C ${suffix} ${FIXTURE_TAG}`, 'Active', cleanups);
                const graphD = await createGraph(ctx, seedCtx, `CW1 L1 Graph D ${suffix} ${FIXTURE_TAG}`, 'Active', cleanups);
                const queryC = await createApprovedQuery(ctx, seedCtx, `CW1 L1 Query C ${suffix} ${FIXTURE_TAG}`, `c-${suffix}`, cleanups);
                const queryD = await createApprovedQuery(ctx, seedCtx, `CW1 L1 Query D ${suffix} ${FIXTURE_TAG}`, `d-${suffix}`, cleanups);

                // UQ_GraphConcept_GraphID_Name allows one row per (GraphID, Name): place Draft and Proposed
                // in separate active graphs created earlier in cache order than Graph C's Approved row.
                await createConcept(ctx, seedCtx, graphDraft.ID, shadowName, `DRAFT_SPEC_${suffix}`, 'Draft', cleanups);
                await createConcept(ctx, seedCtx, graphProposed.ID, shadowName, `PROPOSED_SPEC_${suffix}`, 'Proposed', cleanups);
                const approvedConcept = await createConcept(ctx, seedCtx, graphC.ID, shadowName, `APPROVED_SPEC_${suffix}`, 'Approved', cleanups);

                // Create distinct concepts in Graph C and Graph D (neither in MJ Canon) for CanonContext grouping check
                const conceptC = await createConcept(ctx, seedCtx, graphC.ID, tokenC, `Spec C ${suffix}`, 'Approved', cleanups);
                const conceptD = await createConcept(ctx, seedCtx, graphD.ID, tokenD, `Spec D ${suffix}`, 'Approved', cleanups);
                await createEdge(ctx, graphC.ID, seedCtx.MeasuresEdgeTypeID, seedCtx.QueryEntityID, queryC.ID, seedCtx.ConceptEntityID, conceptC.ID, cleanups);
                await createEdge(ctx, graphD.ID, seedCtx.MeasuresEdgeTypeID, seedCtx.QueryEntityID, queryD.ID, seedCtx.ConceptEntityID, conceptD.ID, cleanups);

                // Create restricted audience reader with no roles (denied Read on MJ: Graph Concepts)
                const restrictedUser = await createThrowawayUser(ctx, suffix, cleanups);

                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const shadowScope = [graphDraft.Name, graphProposed.Name, graphC.Name];
                const expDefault = await CanonGraphEngine.Instance.ExplainConcept(shadowName, ctx.User, { GraphNames: shadowScope });
                AssertEqual(expDefault.Status, 'Matched', 'Draft must never shadow Approved');
                Assert(expDefault.Explanation != null && UUIDsEqual(expDefault.Explanation.Concept.RecordID, approvedConcept.ID), 'Draft must never shadow Approved');
                AssertEqual(expDefault.Explanation!.Specification, `APPROVED_SPEC_${suffix}`, 'ExplainConcept must return Approved spec');

                const expIncludeProp = await CanonGraphEngine.Instance.ExplainConcept(shadowName, ctx.User, {
                    GraphNames: shadowScope,
                    IncludeProposed: true,
                });
                // D52 / Finding 56: an Approved name in one graph and a Proposed one in another (with IncludeProposed)
                // returns BOTH, each with its graph and status — never a silent pick by status tier.
                AssertEqual(expIncludeProp.Status, 'Ambiguous', 'Approved + Proposed in different graphs must be Ambiguous with IncludeProposed (D52)');
                const propMatchIds = new UUIDSet(expIncludeProp.Matches.map((m) => m.Node.RecordID));
                Assert(propMatchIds.Has(approvedConcept.ID), 'Ambiguous result must include the Approved concept');
                Assert(
                    expIncludeProp.Matches.some((m) => m.Status === 'Proposed' && UUIDsEqual(m.GraphID, graphProposed.ID)),
                    'Ambiguous result must include the Proposed concept with its graph and status',
                );
                Assert(
                    !expIncludeProp.Matches.some((m) => UUIDsEqual(m.GraphID, graphDraft.ID)),
                    'A Draft concept is never visible, so it never appears in the matches',
                );

                // Positional backward compat: (name, user, provider, includeProposed)
                const proposedOnlyName = `ProposedOnly_${suffix}`;
                const proposedOnly = await createConcept(ctx, seedCtx, graphC.ID, proposedOnlyName, `PROP_ONLY_${suffix}`, 'Proposed', cleanups);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
                AssertEqual(
                    (await CanonGraphEngine.Instance.ExplainConcept(proposedOnlyName, ctx.User, ctx.Provider, false)).Status,
                    'NoMatch',
                    'Positional includeProposed=false must return NoMatch for Proposed concept',
                );
                const expPositional = await CanonGraphEngine.Instance.ExplainConcept(proposedOnlyName, ctx.User, ctx.Provider, true);
                AssertEqual(expPositional.Status, 'Matched', 'Positional includeProposed=true must resolve Proposed concept');
                Assert(expPositional.Explanation != null && UUIDsEqual(expPositional.Explanation.Concept.RecordID, proposedOnly.ID), 'Positional includeProposed=true must resolve Proposed concept');

                // AudienceReaders enforcement: even when ctx.User is System, restrictedUser (no Read role) makes ExplainConcept fail closed (NoMatch)
                const expDeniedAudience = await CanonGraphEngine.Instance.ExplainConcept(shadowName, ctx.User, {
                    GraphNames: [graphC.Name, graphD.Name],
                    AudienceReaders: [restrictedUser],
                });
                AssertEqual(expDeniedAudience.Status, 'NoMatch', 'AudienceReaders without entity Read access must fail closed (NoMatch)');
                AssertEqual(expDeniedAudience.Explanation, null, 'AudienceReaders without entity Read access must return null Explanation');

                // When AudienceReaders can read Graph D's concept, ExplainConcept forwards matched owning graph D into Subgraph
                const expOwningSubgraph = await CanonGraphEngine.Instance.ExplainConcept(tokenD, ctx.User, {
                    GraphNames: [graphC.Name, graphD.Name],
                    AudienceReaders: [ctx.User],
                });
                AssertEqual(expOwningSubgraph.Status, 'Matched', 'ExplainConcept must resolve conceptD across [graphC, graphD]');
                Assert(
                    expOwningSubgraph.Explanation != null && UUIDsEqual(expOwningSubgraph.Explanation.Concept.RecordID, conceptD.ID),
                    'ExplainConcept must resolve conceptD across [graphC, graphD]',
                );
                Assert(
                    expOwningSubgraph.Explanation!.Subgraph.Nodes.some((n) => UUIDsEqual(n.RecordID, queryD.ID)) &&
                        !expOwningSubgraph.Explanation!.Subgraph.Nodes.some((n) => UUIDsEqual(n.RecordID, queryC.ID)),
                    'ExplainConcept must expand Subgraph strictly inside matched owning graph D',
                );

                // Verify CanonContext expands seeds grouped by owning graph (Graph C and Graph D), not collapsed into MJ Canon
                const multiCtx = await CanonGraphEngine.Instance.CanonContext(`Compare ${tokenC} with ${tokenD}`, { Depth: 1 }, ctx.User, ctx.Provider);
                Assert(multiCtx.Nodes.some((n) => UUIDsEqual(n.RecordID, queryC.ID)), 'CanonContext must expand Graph C seed in Graph C');
                Assert(multiCtx.Nodes.some((n) => UUIDsEqual(n.RecordID, queryD.ID)), 'CanonContext must expand Graph D seed in Graph D');

                // Verify fail closed on unknown explicit GraphNames
                const unknownCtx = await CanonGraphEngine.Instance.CanonContext(
                    tokenC,
                    { GraphNames: [`NoSuchGraph_${suffix}`], Depth: 1 },
                    ctx.User,
                    ctx.Provider,
                );
                AssertEqual(unknownCtx.Nodes.length, 0, 'CanonContext must fail closed on unknown explicit GraphNames');
                AssertEqual(unknownCtx.Edges.length, 0, 'CanonContext must return zero edges on unknown explicit GraphNames');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
            }
        },
    },
    {
        Id: `${BUNDLE}.L1_3`,
        Name: 'L1.3: CoreActions (Get Graph Context, Find Graph Path, Get Entity Details) thread GraphName/GraphNames and fail closed',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);
            const sharedName = `ActionShared_${suffix}`;
            let failed = false;
            const createdGraphIds: string[] = [];
            const trackedExecutionLogIds: string[] = [];

            try {
                await ActionEngineServer.Instance.Config(true, ctx.User);
                const getCtxAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Get Graph Context');
                const findPathAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Find Graph Path');
                const detailsAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Get Entity Details');
                Assert(getCtxAction != null && findPathAction != null && detailsAction != null, 'All 3 CoreActions must be seeded');

                // Finding 44: verify all 3 actions explicitly declare GraphName and GraphNames in MJ: Action Params metadata
                const inputParamNamesByActionId = new UUIDMap<Set<string>>();
                for (const p of ActionEngineServer.Instance.ActionParams) {
                    if (p.Type !== 'Input' && p.Type !== 'Both') {
                        continue;
                    }
                    let set = inputParamNamesByActionId.Get(p.ActionID);
                    if (!set) {
                        set = new Set<string>();
                        inputParamNamesByActionId.Set(p.ActionID, set);
                    }
                    set.add(p.Name.trim().toLowerCase());
                }
                for (const action of [getCtxAction!, findPathAction!, detailsAction!]) {
                    const inputParamNames = inputParamNamesByActionId.Get(action.ID) ?? new Set<string>();
                    Assert(inputParamNames.has('graphname'), `Action '${action.Name}' must declare GraphName in MJ: Action Params`);
                    Assert(inputParamNames.has('graphnames'), `Action '${action.Name}' must declare GraphNames in MJ: Action Params`);
                }

                // Finding 45: surgical cleanup by exact ActionExecutionLog IDs collected from RunAction + throwaway Graph IDs only
                cleanups.push(async () => {
                    await deleteTrackedActionExecutionLogs(ctx, trackedExecutionLogIds);
                    await deleteAuditLogsForCreatedGraphs(ctx, createdGraphIds);
                });

                const seedCtx = await loadLookupSeedContext(ctx, suffix, cleanups);
                const graphA = await createGraph(ctx, seedCtx, `CW1 L1 Action A ${suffix} ${FIXTURE_TAG}`, 'Active', cleanups);
                const graphB = await createGraph(ctx, seedCtx, `CW1 L1 Action B ${suffix} ${FIXTURE_TAG}`, 'Active', cleanups);
                const graphInactive = await createGraph(ctx, seedCtx, `CW1 L1 Action Off ${suffix} ${FIXTURE_TAG}`, 'Disabled', cleanups);
                createdGraphIds.push(graphA.ID, graphB.ID, graphInactive.ID);

                const queryA = await createApprovedQuery(ctx, seedCtx, `CW1 L1 ActQuery A ${suffix} ${FIXTURE_TAG}`, `qa-${suffix}`, cleanups);
                const queryB = await createApprovedQuery(ctx, seedCtx, `CW1 L1 ActQuery B ${suffix} ${FIXTURE_TAG}`, `qb-${suffix}`, cleanups);
                const conceptA = await createConcept(ctx, seedCtx, graphA.ID, sharedName, `ActSpec A ${suffix}`, 'Approved', cleanups);
                const conceptB = await createConcept(ctx, seedCtx, graphB.ID, sharedName, `ActSpec B ${suffix}`, 'Approved', cleanups);
                const onlyInBName = `OnlyInGraphB_${suffix}`;
                const onlyInBConcept = await createConcept(ctx, seedCtx, graphB.ID, onlyInBName, `OnlyB Spec ${suffix}`, 'Approved', cleanups);

                await createEdge(ctx, graphA.ID, seedCtx.MeasuresEdgeTypeID, seedCtx.QueryEntityID, queryA.ID, seedCtx.ConceptEntityID, conceptA.ID, cleanups);
                await createEdge(ctx, graphB.ID, seedCtx.MeasuresEdgeTypeID, seedCtx.QueryEntityID, queryB.ID, seedCtx.ConceptEntityID, conceptB.ID, cleanups);
                await createEdge(ctx, graphA.ID, seedCtx.DescribesEdgeTypeID, seedCtx.EntitiesEntityID, seedCtx.UsersEntityID, seedCtx.ConceptEntityID, conceptA.ID, cleanups);
                await createEdge(ctx, graphB.ID, seedCtx.DescribesEdgeTypeID, seedCtx.EntitiesEntityID, seedCtx.UsersEntityID, seedCtx.ConceptEntityID, conceptB.ID, cleanups);
                await createEdge(ctx, graphB.ID, seedCtx.DescribesEdgeTypeID, seedCtx.EntitiesEntityID, seedCtx.UsersEntityID, seedCtx.ConceptEntityID, onlyInBConcept.ID, cleanups);

                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                // 1. Get Graph Context scoped by GraphName and GraphNames (bound through declared MJ: Action Params)
                const ctxA = await runCoreAction('Get Graph Context', [{ Name: 'GraphName', Value: graphA.Name }, { Name: 'Question', Value: sharedName }, { Name: 'Depth', Value: 1 }], ctx.User, ctx.Provider, trackedExecutionLogIds);
                AssertEqual(ctxA.ResultCode, 'SUCCESS', `Get Graph Context(Graph A) failed: ${ctxA.Message}`);
                Assert(ctxA.Message?.includes(queryA.Name) === true && !ctxA.Message?.includes(queryB.Name), 'Get Graph Context(Graph A) must only include Graph A nodes');

                const ctxMulti = await runCoreAction('Get Graph Context', [{ Name: 'GraphNames', Value: [graphA.Name, graphB.Name] }, { Name: 'Question', Value: sharedName }, { Name: 'Depth', Value: 1 }], ctx.User, ctx.Provider, trackedExecutionLogIds);
                AssertEqual(ctxMulti.ResultCode, 'AMBIGUOUS_CONCEPT', 'Get Graph Context across Graph A + B with shared name must return AMBIGUOUS_CONCEPT covering both');
                Assert(ctxMulti.Message?.includes(queryA.Name) === true && ctxMulti.Message?.includes(queryB.Name) === true, 'Multi-graph Get Graph Context must expand each seed in its owning graph');
                const candOut = extractOutputCandidates(ctxMulti);
                Assert(
                    candOut.some((c) => c.GraphName === graphA.Name) &&
                        candOut.some((c) => c.GraphName === graphB.Name),
                    'D52: Get Graph Context AMBIGUOUS_CONCEPT Candidates must include owning GraphName for each match',
                );

                const ctxUnknown = await runCoreAction('Get Graph Context', [{ Name: 'GraphName', Value: `NoSuchGraph_${suffix}` }, { Name: 'Question', Value: sharedName }], ctx.User, ctx.Provider, trackedExecutionLogIds);
                AssertEqual(ctxUnknown.ResultCode, 'GRAPH_NOT_FOUND', 'Get Graph Context must fail closed with GRAPH_NOT_FOUND');

                for (const blankName of ['', '   ']) {
                    const ctxBlank = await runCoreAction('Get Graph Context', [{ Name: 'GraphName', Value: blankName }, { Name: 'Question', Value: sharedName }], ctx.User, ctx.Provider, trackedExecutionLogIds);
                    AssertEqual(ctxBlank.ResultCode, 'GRAPH_NOT_FOUND', `Get Graph Context(GraphName=${JSON.stringify(blankName)}) must fail closed with GRAPH_NOT_FOUND`);
                }
                const ctxEmptyNames = await runCoreAction('Get Graph Context', [{ Name: 'GraphNames', Value: [] }, { Name: 'Question', Value: sharedName }], ctx.User, ctx.Provider, trackedExecutionLogIds);
                AssertEqual(ctxEmptyNames.ResultCode, 'GRAPH_NOT_FOUND', 'Get Graph Context(empty GraphNames) must fail closed with GRAPH_NOT_FOUND');

                // D52 / Finding 53 & Finding 65: with no graph named, every readable active Canon graph is in scope,
                // ambiguity message instructs passing candidate RecordID or GraphName (not concept's name), and retrying with RecordID resolves.
                const ctxNoGraph = await runCoreAction('Get Graph Context', [{ Name: 'Question', Value: sharedName }, { Name: 'Depth', Value: 1 }], ctx.User, ctx.Provider, trackedExecutionLogIds);
                AssertEqual(ctxNoGraph.ResultCode, 'AMBIGUOUS_CONCEPT', `Finding 53: Get Graph Context with no graph must return AMBIGUOUS_CONCEPT for a name in two graphs (got ${ctxNoGraph.ResultCode}: ${ctxNoGraph.Message})`);
                Assert(
                    ctxNoGraph.Message?.includes('RecordID') === true &&
                        ctxNoGraph.Message?.includes('GraphName') === true &&
                        ctxNoGraph.Message?.includes("concept's name") === false,
                    'Finding 65: Get Graph Context ambiguity message must tell callers to pass RecordID or GraphName (never concept name)',
                );
                const noGraphCandidates = extractOutputCandidates(ctxNoGraph);
                Assert(
                    noGraphCandidates.some((c) => c.GraphName === graphA.Name) &&
                        noGraphCandidates.some((c) => c.GraphName === graphB.Name),
                    'Finding 53: Get Graph Context with no graph must list the Graph A and Graph B candidates',
                );
                const candidateA = noGraphCandidates.find((c) => c.GraphName === graphA.Name);
                Assert(candidateA?.RecordID != null, 'Finding 65: Candidate A must carry RecordID for retry');
                const ctxRetryById = await runCoreAction(
                    'Get Graph Context',
                    [{ Name: 'Seeds', Value: [candidateA!.RecordID] }, { Name: 'Depth', Value: 1 }],
                    ctx.User,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(ctxRetryById.ResultCode, 'SUCCESS', `Finding 65: Retrying Get Graph Context with candidate RecordID must succeed (got ${ctxRetryById.ResultCode}: ${ctxRetryById.Message})`);
                Assert(
                    ctxRetryById.Message?.includes(queryA.Name) === true && ctxRetryById.Message?.includes(queryB.Name) === false,
                    'Finding 65: Candidate-ID retry on Get Graph Context must resolve strictly to Graph A',
                );

                // 2. Find Graph Path scoped by GraphName and GraphNames
                const pathB = await runCoreAction(
                    'Find Graph Path',
                    [
                        { Name: 'GraphNames', Value: [graphB.Name] },
                        { Name: 'From', Value: sharedName },
                        { Name: 'To', Value: { EntityName: 'MJ: Queries', RecordID: queryB.ID } },
                    ],
                    ctx.User,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(pathB.ResultCode, 'SUCCESS', `Find Graph Path(Graph B) failed: ${pathB.Message}`);
                const pathCross = await runCoreAction(
                    'Find Graph Path',
                    [
                        { Name: 'GraphName', Value: graphA.Name },
                        { Name: 'From', Value: sharedName },
                        { Name: 'To', Value: { EntityName: 'MJ: Queries', RecordID: queryB.ID } },
                    ],
                    ctx.User,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(pathCross.ResultCode, 'NO_PATH', 'Find Graph Path(Graph A -> Query B) must find NO_PATH');

                // D52 / Findings 53, 54, 65: a From name matching in Graph A and Graph B is ambiguous, both with no graph
                // named (every active Canon graph) and with both graphs named; retrying with candidate RecordID resolves.
                let retryCandidateBId: string | undefined;
                for (const scopeParams of [[], [{ Name: 'GraphNames', Value: [graphA.Name, graphB.Name] }]]) {
                    const ambiguousPath = await runCoreAction(
                        'Find Graph Path',
                        [...scopeParams, { Name: 'From', Value: sharedName }, { Name: 'To', Value: { EntityName: 'MJ: Queries', RecordID: queryB.ID } }],
                        ctx.User,
                        ctx.Provider,
                        trackedExecutionLogIds,
                    );
                    const scopeLabel = scopeParams.length === 0 ? 'no graph' : 'GraphNames [A, B]';
                    AssertEqual(ambiguousPath.ResultCode, 'AMBIGUOUS_ENDPOINT', `Finding 54: Find Graph Path(${scopeLabel}) must return AMBIGUOUS_ENDPOINT (got ${ambiguousPath.ResultCode}: ${ambiguousPath.Message})`);
                    Assert(
                        ambiguousPath.Message?.includes('RecordID') === true &&
                            ambiguousPath.Message?.includes('GraphName') === true &&
                            ambiguousPath.Message?.includes('exact name') === false,
                        `Finding 65: Find Graph Path(${scopeLabel}) ambiguity message must tell callers to pass RecordID or GraphName`,
                    );
                    const pathCandidates = extractOutputCandidates(ambiguousPath);
                    Assert(
                        pathCandidates.some((c) => c.GraphName === graphA.Name && c.GraphID != null && c.Status === 'Approved') &&
                            pathCandidates.some((c) => c.GraphName === graphB.Name && c.GraphID != null && c.Status === 'Approved'),
                        `Finding 54: Find Graph Path(${scopeLabel}) must list Graph A and Graph B candidates with GraphName, GraphID, and Status`,
                    );
                    retryCandidateBId = pathCandidates.find((c) => c.GraphName === graphB.Name)?.RecordID;
                }
                Assert(retryCandidateBId != null, 'Finding 65: Ambiguous Find Graph Path must provide candidate B RecordID');
                const pathRetryById = await runCoreAction(
                    'Find Graph Path',
                    [{ Name: 'From', Value: retryCandidateBId }, { Name: 'To', Value: { EntityName: 'MJ: Queries', RecordID: queryB.ID } }],
                    ctx.User,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(pathRetryById.ResultCode, 'SUCCESS', `Finding 65: Retrying Find Graph Path with candidate RecordID must succeed (got ${pathRetryById.ResultCode}: ${pathRetryById.Message})`);

                // Finding 64: Graph.FindPath remote operation returns GraphName/GraphID/Status on candidates and fails closed on blank GraphName
                LoadGraphFindPathServerOperation();
                const remoteOp = MJGlobal.Instance.ClassFactory.CreateInstance<BaseRemotableOperation<GraphFindPathInput, GraphFindPathOutput>>(
                    BaseRemotableOperation,
                    'Graph.FindPath',
                );
                Assert(remoteOp != null, 'Graph.FindPath remote operation must be registered');
                const remoteBlank = await remoteOp!.Execute(
                    { GraphName: '   ', From: { Concept: sharedName }, To: { EntityName: 'MJ: Queries', RecordID: queryB.ID } },
                    { provider: ctx.Provider, user: ctx.User },
                );
                Assert(remoteBlank.Success && remoteBlank.Output?.Status === 'GraphNotFound', 'Finding 64: Graph.FindPath blank GraphName must fail closed with GraphNotFound');
                const remoteAmbig = await remoteOp!.Execute(
                    { From: { Concept: sharedName }, To: { EntityName: 'MJ: Queries', RecordID: queryB.ID } },
                    { provider: ctx.Provider, user: ctx.User },
                );
                Assert(remoteAmbig.Success && remoteAmbig.Output?.Status === 'AmbiguousEndpoint', 'Finding 64: Graph.FindPath unscoped shared name must return AmbiguousEndpoint');
                Assert(
                    remoteAmbig.Output!.Candidates.some((c) => c.GraphName === graphA.Name && UUIDsEqual(c.GraphID, graphA.ID) && c.Status === 'Approved') &&
                        remoteAmbig.Output!.Candidates.some((c) => c.GraphName === graphB.Name && UUIDsEqual(c.GraphID, graphB.ID) && c.Status === 'Approved'),
                    'Finding 64: Graph.FindPath candidates must carry GraphName, GraphID, and Status',
                );

                // Finding 66: caller with zero readable graphs gets NO_MATCH / NO_PATH with zero graph names leaked
                const noAccessUser = await createThrowawayUser(ctx, `no-graph-${suffix}`, cleanups);
                const noAccessCtx = await runCoreAction(
                    'Get Graph Context',
                    [{ Name: 'Question', Value: sharedName }],
                    noAccessUser,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(noAccessCtx.ResultCode, 'NO_MATCH', 'Finding 66: Unscoped Get Graph Context with zero readable graphs must return NO_MATCH');
                Assert(
                    noAccessCtx.Message?.includes(graphA.Name) === false && noAccessCtx.Message?.includes(graphB.Name) === false,
                    'Finding 66: Unscoped Get Graph Context NO_MATCH must not leak graph names',
                );
                const noAccessPath = await runCoreAction(
                    'Find Graph Path',
                    [{ Name: 'From', Value: sharedName }, { Name: 'To', Value: { EntityName: 'MJ: Queries', RecordID: queryB.ID } }],
                    noAccessUser,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(noAccessPath.ResultCode, 'NO_PATH', 'Finding 66: Unscoped Find Graph Path with zero readable graphs must return NO_PATH');
                Assert(
                    noAccessPath.Message?.includes(graphA.Name) === false && noAccessPath.Message?.includes(graphB.Name) === false,
                    'Finding 66: Unscoped Find Graph Path NO_PATH must not leak graph names',
                );

                const missingGraph = `NoSuchGraph_${suffix}`;
                for (const mixedNames of [
                    [graphB.Name, missingGraph],
                    [missingGraph, graphB.Name],
                    [graphB.Name, graphInactive.Name],
                    [graphInactive.Name, graphB.Name],
                ]) {
                    const mixedPath = await runCoreAction(
                        'Find Graph Path',
                        [
                            { Name: 'GraphNames', Value: mixedNames },
                            { Name: 'From', Value: sharedName },
                            { Name: 'To', Value: { EntityName: 'MJ: Queries', RecordID: queryB.ID } },
                        ],
                        ctx.User,
                        ctx.Provider,
                        trackedExecutionLogIds,
                    );
                    AssertEqual(
                        mixedPath.ResultCode,
                        'GRAPH_NOT_FOUND',
                        `Find Graph Path(${mixedNames.join(', ')}) must fail closed with GRAPH_NOT_FOUND regardless of ordering`,
                    );
                }

                for (const blankName of ['', '   ']) {
                    const blankPath = await runCoreAction(
                        'Find Graph Path',
                        [
                            { Name: 'GraphName', Value: blankName },
                            { Name: 'From', Value: sharedName },
                            { Name: 'To', Value: { EntityName: 'MJ: Queries', RecordID: queryB.ID } },
                        ],
                        ctx.User,
                        ctx.Provider,
                        trackedExecutionLogIds,
                    );
                    AssertEqual(
                        blankPath.ResultCode,
                        'GRAPH_NOT_FOUND',
                        `Find Graph Path(GraphName=${JSON.stringify(blankName)}) must fail closed with GRAPH_NOT_FOUND`,
                    );
                }
                const emptyNamesPath = await runCoreAction(
                    'Find Graph Path',
                    [
                        { Name: 'GraphNames', Value: [] },
                        { Name: 'From', Value: sharedName },
                        { Name: 'To', Value: { EntityName: 'MJ: Queries', RecordID: queryB.ID } },
                    ],
                    ctx.User,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(
                    emptyNamesPath.ResultCode,
                    'GRAPH_NOT_FOUND',
                    'Find Graph Path(empty GraphNames) must fail closed with GRAPH_NOT_FOUND',
                );

                // 3. Get Entity Details scoped by GraphName / GraphNames
                const detA = await runCoreAction(
                    'Get Entity Details',
                    [{ Name: 'EntityName', Value: 'MJ: Users' }, { Name: 'SampleRowCount', Value: 0 }, { Name: 'GraphName', Value: graphA.Name }],
                    ctx.User,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(detA.ResultCode, 'SUCCESS', 'Get Entity Details(Graph A) must succeed');
                Assert(detA.Message?.includes('## Canon Context') === true && detA.Message?.includes(sharedName) === true, 'Get Entity Details(Graph A) must include Graph A Canon Context');
                Assert(detA.Message?.includes(onlyInBName) === false, 'Get Entity Details(Graph A) must NOT include Graph B-only concept');

                const detB = await runCoreAction(
                    'Get Entity Details',
                    [{ Name: 'EntityName', Value: 'MJ: Users' }, { Name: 'SampleRowCount', Value: 0 }, { Name: 'GraphNames', Value: [graphB.Name] }],
                    ctx.User,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(detB.ResultCode, 'SUCCESS', 'Get Entity Details(Graph B) must succeed');
                Assert(detB.Message?.includes(onlyInBName) === true, 'Get Entity Details(Graph B) must include Graph B concept');

                const detUnknown = await runCoreAction(
                    'Get Entity Details',
                    [{ Name: 'EntityName', Value: 'MJ: Users' }, { Name: 'SampleRowCount', Value: 0 }, { Name: 'GraphName', Value: `NoSuchGraph_${suffix}` }],
                    ctx.User,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(detUnknown.ResultCode, 'SUCCESS', 'Get Entity Details(unknown graph) still returns entity details');
                Assert(detUnknown.Message?.includes('## Canon Context') === false, 'Get Entity Details(unknown graph) must fail closed with no Canon Context section');

                const detBlank = await runCoreAction(
                    'Get Entity Details',
                    [{ Name: 'EntityName', Value: 'MJ: Users' }, { Name: 'SampleRowCount', Value: 0 }, { Name: 'GraphName', Value: '' }],
                    ctx.User,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(detBlank.ResultCode, 'SUCCESS', 'Get Entity Details(blank GraphName) still returns entity details');
                Assert(detBlank.Message?.includes('## Canon Context') === false, 'Get Entity Details(blank GraphName) must fail closed with no Canon Context section');

                const detWhitespace = await runCoreAction(
                    'Get Entity Details',
                    [{ Name: 'EntityName', Value: 'MJ: Users' }, { Name: 'SampleRowCount', Value: 0 }, { Name: 'GraphName', Value: '   ' }],
                    ctx.User,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(detWhitespace.ResultCode, 'SUCCESS', 'Get Entity Details(whitespace GraphName) still returns entity details');
                Assert(detWhitespace.Message?.includes('## Canon Context') === false, 'Get Entity Details(whitespace GraphName) must fail closed with no Canon Context section');

                const detEmptyGraphNames = await runCoreAction(
                    'Get Entity Details',
                    [{ Name: 'EntityName', Value: 'MJ: Users' }, { Name: 'SampleRowCount', Value: 0 }, { Name: 'GraphNames', Value: [] }],
                    ctx.User,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(detEmptyGraphNames.ResultCode, 'SUCCESS', 'Get Entity Details(empty GraphNames) still returns entity details');
                Assert(detEmptyGraphNames.Message?.includes('## Canon Context') === false, 'Get Entity Details(empty GraphNames) must fail closed with no Canon Context section');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
            }
        },
    },
];

for (const check of CanonWave1LookupsChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
