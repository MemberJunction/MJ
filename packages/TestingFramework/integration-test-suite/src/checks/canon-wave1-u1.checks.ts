/**
 * @fileoverview Integration check bundle `'canon-wave1-u1'` (`IT198`) — Real-database deterministic
 * verification for Wave 1 Slice 1.1:
 *   - Core adapter registration & retention for all 11 F1 Canon member entities (`LoadCoreCanonMemberAdapters`)
 *   - Registry override guards preventing external code from replacing core adapters
 *   - Real-DB `CanonGraphEngine.CanonContext` lifecycle: an approved `MJ: Queries` record edited
 *     after approval becomes `Stale`, disappears from `CanonContext` under the default `'Hide'`
 *     ceiling, and reappears when re-approved
 *   - Real-DB D20 `'Show With Warning'` enforcement in `GraphEngine.Subgraph`, surfacing
 *     `CanonState === 'Stale'`, `StaleWarning`, and the pre-edit `MJ: Record Changes` snapshot while
 *     honoring caller `'Hide'` tightening
 */

import { randomUUID } from 'node:crypto';
import { CompositeKey, RunView } from '@memberjunction/core';
import {
    BaseCanonMemberAdapter,
    CanonGraphEngine,
    CanonMemberAdapterRegistry,
    CORE_CANON_MEMBER_ADAPTERS,
    GraphEngine,
    LoadCoreCanonMemberAdapters,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEntity,
    MJQueryCategoryEntity,
    MJQueryEntity,
    QueryEngine,
    type CanonMemberEvaluation,
} from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import { FixtureQuerySaveOptions } from './query-fixture-save-options';

const BUNDLE = 'canon-wave1-u1';
const FIXTURE_TAG = '(mj-integration-test — safe to delete)';

class TestCoreOverrideAttemptAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: Queries';
    }

    public override async Evaluate(): Promise<CanonMemberEvaluation> {
        return { State: 'Approved', IsFingerprinted: false };
    }
}

interface SqlExecProvider {
    PlatformKey?: string;
    ExecuteSQL?<T>(query: string): Promise<T[]>;
}

type CleanupFn = () => Promise<void | boolean>;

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

async function deleteRecordChangesForRecord(
    ctx: IntegrationCheckContext,
    entityName: string,
    recordId: string,
): Promise<void> {
    const p = ctx.Provider as IntegrationCheckContext['Provider'] & SqlExecProvider;
    const entity = ctx.Provider.EntityByName(entityName);
    if (!entity || typeof p.ExecuteSQL !== 'function') {
        return;
    }
    const isPg = p.PlatformKey === 'postgresql';
    const schema = ctx.Schema || '__mj';
    const qIdent = (name: string) => (isPg ? `"${name}"` : `[${name}]`);
    const rcTable = isPg ? `"${schema}"."RecordChange"` : `[${schema}].[RecordChange]`;
    const safeId = EscapeSQLString(recordId.toLowerCase());
    await p.ExecuteSQL(
        `DELETE FROM ${rcTable} WHERE ${qIdent('EntityID')} = '${entity.ID}' AND LOWER(${qIdent('RecordID')}) IN ('${safeId}', 'id|${safeId}')`,
    );
}

async function resolveQueryCategoryId(ctx: IntegrationCheckContext, suffix: string, cleanups: CleanupFn[]): Promise<string> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const existing = await rv.RunView<{ ID: string }>(
        { EntityName: 'MJ: Query Categories', MaxRows: 1, Fields: ['ID'], ResultType: 'simple' },
        ctx.User,
    );
    if (existing.Success && existing.Results.length > 0) {
        return existing.Results[0].ID;
    }
    const category = await ctx.Provider.GetEntityObject<MJQueryCategoryEntity>('MJ: Query Categories', ctx.User);
    category.NewRecord();
    category.Name = `CW1 U1 Test Category ${suffix} ${FIXTURE_TAG}`;
    Assert(await category.Save(), `Failed creating throwaway Query Category: ${category.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesForRecord(ctx, 'MJ: Query Categories', category.ID);
        await category.Delete();
    });
    return category.ID;
}

export const CanonWave1U1Checks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.U1_1`,
        Name: 'U1.1: Core Canon member adapters (all 11 F1 kinds) are retained and protected from external overrides in live DB metadata',
        Fn: async (ctx: IntegrationCheckContext) => {
            LoadCoreCanonMemberAdapters();
            AssertEqual(CORE_CANON_MEMBER_ADAPTERS.length, 11, 'Expected exactly 11 F1 core Canon member adapters');

            const expectedFingerprinted = new Set(['MJ: Queries', 'MJ: Components', 'MJ: User Views', 'MJ: Dashboards']);
            for (const entry of CORE_CANON_MEMBER_ADAPTERS) {
                const entity = ctx.Provider.EntityByName(entry.EntityName);
                Assert(entity != null, `Live DB metadata must include core Canon entity '${entry.EntityName}'`);
                Assert(
                    CanonMemberAdapterRegistry.Instance.IsCoreEntityKey(entry.EntityName),
                    `Registry must lock core entity '${entry.EntityName}'`,
                );
                const adapter = CanonMemberAdapterRegistry.Instance.GetAdapter(entry.EntityName);
                Assert(adapter != null, `Registry must resolve adapter for '${entry.EntityName}'`);
                AssertEqual(
                    adapter!.IsFingerprinted,
                    expectedFingerprinted.has(entry.EntityName),
                    `IsFingerprinted mismatch for '${entry.EntityName}'`,
                );

                let blocked = false;
                try {
                    CanonMemberAdapterRegistry.Instance.RegisterExternalAdapter(
                        entry.EntityName,
                        TestCoreOverrideAttemptAdapter,
                    );
                } catch {
                    blocked = true;
                }
                Assert(blocked, `RegisterExternalAdapter must reject override for core entity '${entry.EntityName}'`);
            }
            CanonMemberAdapterRegistry.Instance.AssertNoCoreOverrides();
        },
    },
    {
        Id: `${BUNDLE}.U1_2`,
        Name: 'U1.2: Query edited after approval disappears from CanonContext, surfaces D20 warning & Record Changes snapshot when enabled, and reappears when re-approved',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const suffix = randomUUID().slice(0, 8);
            const conceptToken = `CanonU1Term_${suffix}`;
            const originalSql = `SELECT 1 AS HealthCheck -- u1-${suffix}-v1`;
            const editedSql = `SELECT 2 AS HealthCheck -- u1-${suffix}-v2`;
            let failed = false;

            try {
                // Ensure seeded primary Canon graph exists and ships StaleMemberPolicy = 'Hide'
                const canonGraphName = CanonGraphEngine.Instance.ResolvePrimaryCanonGraphName();
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
                const primaryGraph = GraphEngine.Instance.GetGraph(canonGraphName);
                Assert(primaryGraph != null, `Primary Canon graph '${canonGraphName}' must exist`);
                AssertEqual(primaryGraph!.StaleMemberPolicy, 'Hide', `${canonGraphName} must ship StaleMemberPolicy='Hide'`);

                const [conceptTypesRes, edgeTypesRes, graphTypesRes] = await rv.RunViews<{ ID: string; Name: string }>([
                    { EntityName: 'MJ: Graph Concept Types', ExtraFilter: `Name = 'Term'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
                    { EntityName: 'MJ: Graph Edge Types', ExtraFilter: `Name = 'Measures'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
                    { EntityName: 'MJ: Graph Types', ExtraFilter: `Name = 'Canon'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
                ], ctx.User);
                Assert(conceptTypesRes.Success && conceptTypesRes.Results.length > 0, 'Seeded Term ConceptType required');
                Assert(edgeTypesRes.Success && edgeTypesRes.Results.length > 0, 'Seeded Measures EdgeType required');
                Assert(graphTypesRes.Success && graphTypesRes.Results.length > 0, 'Seeded Canon GraphType required');

                const conceptTypeId = conceptTypesRes.Results[0].ID;
                const measuresEdgeTypeId = edgeTypesRes.Results[0].ID;
                const canonGraphTypeId = graphTypesRes.Results[0].ID;
                const queryEntityInfo = ctx.Provider.EntityByName('MJ: Queries');
                const conceptEntityInfo = ctx.Provider.EntityByName('MJ: Graph Concepts');
                Assert(queryEntityInfo != null && conceptEntityInfo != null, 'Queries and Graph Concepts metadata required');

                // 1. Create and approve throwaway Query in real DB (server stamps ApprovedFingerprint + writes Record Change)
                const categoryId = await resolveQueryCategoryId(ctx, suffix, cleanups);
                const query = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                query.NewRecord();
                query.Name = `CW1 U1 Query ${suffix} ${FIXTURE_TAG}`;
                query.CategoryID = categoryId;
                query.SQL = originalSql;
                query.Status = 'Approved';
                Assert(await query.Save(FixtureQuerySaveOptions()), `Initial approved query save failed: ${query.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Queries', query.ID);
                    await query.Delete(FixtureQuerySaveOptions());
                });

                const reloadedApprovedQuery = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                Assert(await reloadedApprovedQuery.InnerLoad(CompositeKey.FromID(query.ID)), 'Failed reloading approved query');
                Assert(
                    Boolean(reloadedApprovedQuery.ApprovedFingerprint),
                    'Approved query save must stamp ApprovedFingerprint on server',
                );

                // 2. Create throwaway Approved Concept + Measures Edge on primary 'MJ Canon' graph (StaleMemberPolicy='Hide')
                const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                concept.NewRecord();
                concept.GraphID = primaryGraph!.ID;
                concept.ConceptTypeID = conceptTypeId;
                concept.Name = conceptToken;
                concept.Description = `Wave 1 Slice 1.1 test concept ${suffix}`;
                concept.Status = 'Approved';
                concept.Origin = 'Declared';
                Assert(await concept.Save(), `Failed saving throwaway concept: ${concept.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Graph Concepts', concept.ID);
                    await concept.Delete();
                });

                const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                edge.NewRecord();
                edge.GraphID = primaryGraph!.ID;
                edge.EdgeTypeID = measuresEdgeTypeId;
                edge.SourceEntityID = queryEntityInfo!.ID;
                edge.SourceRecordID = query.ID;
                edge.TargetEntityID = conceptEntityInfo!.ID;
                edge.TargetRecordID = concept.ID;
                edge.Status = 'Approved';
                edge.Origin = 'Declared';
                edge.Weight = 0.95;
                Assert(await edge.Save(), `Failed saving throwaway Measures edge: ${edge.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Graph Edges', edge.ID);
                    await edge.Delete();
                });

                // Also create throwaway Canon graph with D20 StaleMemberPolicy = 'Show With Warning'
                const warnGraph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
                warnGraph.NewRecord();
                warnGraph.Name = `CW1 U1 Warn Graph ${suffix} ${FIXTURE_TAG}`;
                warnGraph.GraphTypeID = canonGraphTypeId;
                warnGraph.LoadMode = 'OnDemand';
                warnGraph.Status = 'Active';
                warnGraph.StaleMemberPolicy = 'Show With Warning';
                Assert(await warnGraph.Save(), `Failed creating warn graph: ${warnGraph.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Graphs', warnGraph.ID);
                    await warnGraph.Delete();
                });

                const warnConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                warnConcept.NewRecord();
                warnConcept.GraphID = warnGraph.ID;
                warnConcept.ConceptTypeID = conceptTypeId;
                warnConcept.Name = `Warn${conceptToken}`;
                warnConcept.Description = `Wave 1 Slice 1.1 warn concept ${suffix}`;
                warnConcept.Status = 'Approved';
                warnConcept.Origin = 'Declared';
                Assert(await warnConcept.Save(), `Failed saving warn concept: ${warnConcept.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Graph Concepts', warnConcept.ID);
                    await warnConcept.Delete();
                });

                const warnEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                warnEdge.NewRecord();
                warnEdge.GraphID = warnGraph.ID;
                warnEdge.EdgeTypeID = measuresEdgeTypeId;
                warnEdge.SourceEntityID = queryEntityInfo!.ID;
                warnEdge.SourceRecordID = query.ID;
                warnEdge.TargetEntityID = conceptEntityInfo!.ID;
                warnEdge.TargetRecordID = warnConcept.ID;
                warnEdge.Status = 'Approved';
                warnEdge.Origin = 'Declared';
                warnEdge.Weight = 0.95;
                Assert(await warnEdge.Save(), `Failed saving warn Measures edge: ${warnEdge.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Graph Edges', warnEdge.ID);
                    await warnEdge.Delete();
                });

                // Refresh caches so CanonContext sees our approved fixtures
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                // 3. Before edit: approved query appears in CanonContext with CanonState === 'Approved'
                const initialContext = await CanonGraphEngine.Instance.CanonContext(conceptToken, { Depth: 2 }, ctx.User);
                const initialNode = initialContext.Nodes.find((n) => n.EntityName === 'MJ: Queries' && n.RecordID === query.ID);
                Assert(initialNode != null, 'Approved query must appear in CanonContext before definition edit');
                AssertEqual(initialNode!.CanonState, 'Approved', 'Initial query node CanonState must be Approved');

                // 4. Unratified SQL edit after approval (keep Status='Approved'): Approved -> Stale
                reloadedApprovedQuery.SQL = editedSql;
                Assert(
                    await reloadedApprovedQuery.Save(FixtureQuerySaveOptions()),
                    `Post-approval query edit save failed: ${reloadedApprovedQuery.LatestResult?.CompleteMessage}`,
                );
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const queryAdapter = CanonMemberAdapterRegistry.Instance.GetAdapter('MJ: Queries')!;
                const cachedEditedQuery = QueryEngine.Instance.FindQueryByID(query.ID)!;
                const staleEval = await queryAdapter.Evaluate(cachedEditedQuery, { Provider: ctx.Provider });
                AssertEqual(staleEval.State, 'Stale', 'Edited query must evaluate to Stale without re-approval');

                // Must disappear from CanonContext (primary graph ceiling is 'Hide') even if caller passes 'Show With Warning'
                const staleHiddenContext = await CanonGraphEngine.Instance.CanonContext(conceptToken, { Depth: 2 }, ctx.User);
                Assert(
                    !staleHiddenContext.Nodes.some((n) => n.EntityName === 'MJ: Queries' && n.RecordID === query.ID),
                    'Stale query must disappear from CanonContext after unratified SQL edit',
                );
                const blockedCallerOverrideContext = await CanonGraphEngine.Instance.CanonContext(
                    conceptToken,
                    { Depth: 2, StaleMemberPolicy: 'Show With Warning' },
                    ctx.User,
                );
                Assert(
                    !blockedCallerOverrideContext.Nodes.some((n) => n.EntityName === 'MJ: Queries' && n.RecordID === query.ID),
                    'D20 graph ceiling Hide must block caller Show With Warning on CanonContext',
                );

                // D20 'Show With Warning' on warnGraph surfaces CanonState='Stale', StaleWarning, and pre-edit Record Changes snapshot
                const warnSubgraph = await GraphEngine.Instance.Subgraph(
                    warnGraph.Name,
                    [{ EntityName: 'MJ: Graph Concepts', RecordID: warnConcept.ID }],
                    { Depth: 1 },
                    ctx.User,
                    ctx.Provider,
                );
                const staleWarnNode = warnSubgraph.Nodes.find((n) => n.EntityName === 'MJ: Queries' && n.RecordID === query.ID);
                Assert(staleWarnNode != null, 'D20 Show With Warning graph must surface stale query when caller omits override');
                AssertEqual(staleWarnNode!.CanonState, 'Stale', 'Surfaced stale query node must report CanonState=Stale');
                Assert(Boolean(staleWarnNode!.StaleWarning), 'Surfaced stale query node must include StaleWarning');
                Assert(
                    staleWarnNode!.ApprovedSnapshot != null && staleWarnNode!.ApprovedSnapshot['SQL'] === originalSql,
                    `Surfaced stale query ApprovedSnapshot must carry pre-edit SQL from Record Changes (got: ${String(staleWarnNode!.ApprovedSnapshot?.['SQL'])})`,
                );

                // Caller tightening to 'Hide' on warnGraph hides the stale query
                const callerTightenedSubgraph = await GraphEngine.Instance.Subgraph(
                    warnGraph.Name,
                    [{ EntityName: 'MJ: Graph Concepts', RecordID: warnConcept.ID }],
                    { Depth: 1, StaleMemberPolicy: 'Hide' },
                    ctx.User,
                    ctx.Provider,
                );
                Assert(
                    !callerTightenedSubgraph.Nodes.some((n) => n.EntityName === 'MJ: Queries' && n.RecordID === query.ID),
                    'D20 Show With Warning graph must honor caller StaleMemberPolicy=Hide',
                );

                // 5. Re-approve edited query (Pending -> Approved stamps new ApprovedFingerprint) -> reappears in CanonContext
                reloadedApprovedQuery.Status = 'Pending';
                Assert(
                    await reloadedApprovedQuery.Save(FixtureQuerySaveOptions()),
                    `Re-approval transition Pending save failed: ${reloadedApprovedQuery.LatestResult?.CompleteMessage}`,
                );
                reloadedApprovedQuery.Status = 'Approved';
                Assert(
                    await reloadedApprovedQuery.Save(FixtureQuerySaveOptions()),
                    `Re-approval transition Approved save failed: ${reloadedApprovedQuery.LatestResult?.CompleteMessage}`,
                );
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const reapprovedContext = await CanonGraphEngine.Instance.CanonContext(conceptToken, { Depth: 2 }, ctx.User);
                const reapprovedNode = reapprovedContext.Nodes.find((n) => n.EntityName === 'MJ: Queries' && n.RecordID === query.ID);
                Assert(reapprovedNode != null, 'Re-approved query must reappear in CanonContext');
                AssertEqual(reapprovedNode!.CanonState, 'Approved', 'Re-approved query must report CanonState=Approved');
                Assert(reapprovedNode!.StaleWarning === undefined, 'Re-approved query must not carry StaleWarning');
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

for (const check of CanonWave1U1Checks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
