/**
 * @fileoverview Integration check bundle `'canon-wave2-effective-dates'` — Real-database
 * verification for Wave 2 Slice 2.3 (Effective Dates in the Engine — MJ #6998, Decision D16):
 *   - W2E1: Effective-window concept resolution (D16): expired concept stays `Status = 'Approved'`,
 *           hidden for today (zero false `Ambiguous` tie with current concept sharing a synonym),
 *           returned for past `AsOfDate` including inclusive boundaries, plus `ExplainConcept` and
 *           `RenderCanonDocument`.
 *   - W2E2: `GraphEngine.Subgraph`, `FindPathBetween`, and `DescribeForPrompt` thread `AsOfDate`
 *           cleanly against real DB rows, exposing only concepts effective as of `AsOfDate`.
 *   - W2E3: `Get Graph Context` CoreAction honors `AsOfDate` (historical vs current concept) and
 *           fails closed with `MISSING_PARAMETER` when `AsOfDate` is invalid.
 */

import { randomUUID } from 'node:crypto';
import { RunView, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { ActionEngineServer } from '@memberjunction/actions';
import { RunActionParams, type ActionResult } from '@memberjunction/actions-base';
import {
    CanonGraphEngine,
    GraphEngine,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEntity,
    type GraphSubgraph,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    CreateRestrictedRoleAndUser,
    EnableTemporaryFieldDenials,
    ExecDialectSQL,
    QuoteIdent,
    QuoteTable,
} from './canon-wave2-security.fixtures';

const BUNDLE = 'canon-wave2-effective-dates';

interface SqlExecProvider {
    PlatformKey?: string;
    ExecuteSQL?<T>(query: string): Promise<T[]>;
}

type CleanupFn = () => Promise<void>;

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

interface EffectiveDateSeedContext {
    CanonGraphTypeID: string;
    TermConceptTypeID: string;
    DescribesEdgeTypeID: string;
    EntitiesEntityID: string;
    ConceptEntityID: string;
    UsersEntityID: string;
}

async function loadSeedContext(ctx: IntegrationCheckContext): Promise<EffectiveDateSeedContext> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const [graphTypes, conceptTypes, edgeTypes] = await rv.RunViews<{ ID: string; Name: string }>(
        [
            { EntityName: 'MJ: Graph Types', ExtraFilter: `Name = 'Canon'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
            { EntityName: 'MJ: Graph Concept Types', ExtraFilter: `Name = 'Term'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
            { EntityName: 'MJ: Graph Edge Types', ExtraFilter: `Name = 'Describes'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
        ],
        ctx.User,
    );
    Assert(graphTypes.Success && graphTypes.Results.length > 0, 'Seeded Canon GraphType required');
    Assert(conceptTypes.Success && conceptTypes.Results.length > 0, 'Seeded Term ConceptType required');
    Assert(edgeTypes.Success && edgeTypes.Results.length > 0, 'Seeded Describes EdgeType required');

    const entitiesMeta = ctx.Provider.EntityByName('MJ: Entities');
    const conceptMeta = ctx.Provider.EntityByName('MJ: Graph Concepts');
    const usersMeta = ctx.Provider.EntityByName('MJ: Users');
    Assert(entitiesMeta != null && conceptMeta != null && usersMeta != null, 'Core entities metadata required');

    return {
        CanonGraphTypeID: graphTypes.Results[0].ID,
        TermConceptTypeID: conceptTypes.Results[0].ID,
        DescribesEdgeTypeID: edgeTypes.Results[0].ID,
        EntitiesEntityID: entitiesMeta!.ID,
        ConceptEntityID: conceptMeta!.ID,
        UsersEntityID: usersMeta!.ID,
    };
}

async function createTempCanonGraph(
    ctx: IntegrationCheckContext,
    seedCtx: EffectiveDateSeedContext,
    name: string,
    cleanups: CleanupFn[],
): Promise<MJGraphEntity> {
    const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
    graph.NewRecord();
    graph.Name = name;
    graph.GraphTypeID = seedCtx.CanonGraphTypeID;
    graph.LoadMode = 'OnDemand';
    graph.Status = 'Active';
    Assert(await graph.Save(), `Failed saving graph '${name}': ${graph.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteAuditLogsForCreatedGraphs(ctx, [graph.ID]);
        await deleteRecordChangesForRecord(ctx, 'MJ: Graphs', graph.ID);
        await graph.Delete();
    });
    return graph;
}

async function createEffectiveConcept(
    ctx: IntegrationCheckContext,
    seedCtx: EffectiveDateSeedContext,
    graphId: string,
    opts: {
        Name: string;
        Synonyms?: string[];
        Description: string;
        EffectiveFrom: Date | null;
        EffectiveTo: Date | null;
    },
    cleanups: CleanupFn[],
): Promise<MJGraphConceptEntity> {
    const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    concept.NewRecord();
    concept.GraphID = graphId;
    concept.ConceptTypeID = seedCtx.TermConceptTypeID;
    concept.Name = opts.Name;
    concept.Description = opts.Description;
    concept.Synonyms = opts.Synonyms ? JSON.stringify(opts.Synonyms) : null;
    concept.Status = 'Approved';
    concept.Origin = 'Declared';
    concept.EffectiveFrom = opts.EffectiveFrom;
    concept.EffectiveTo = opts.EffectiveTo;
    Assert(await concept.Save(), `Failed saving concept '${opts.Name}': ${concept.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesForRecord(ctx, 'MJ: Graph Concepts', concept.ID);
        await concept.Delete();
    });
    return concept;
}

async function createApprovedEdge(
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
    edge.Weight = 1.0;
    Assert(await edge.Save(), `Failed saving edge: ${edge.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesForRecord(ctx, 'MJ: Graph Edges', edge.ID);
        await edge.Delete();
    });
    return edge;
}

async function runGetGraphContextAction(
    paramsList: Array<{ Name: string; Value: unknown }>,
    user: UserInfo,
    provider: IMetadataProvider,
    trackedExecutionLogIds: string[],
): Promise<ActionResult> {
    const action = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Get Graph Context');
    Assert(action != null, `Seeded action 'Get Graph Context' must exist`);
    const runParams = new RunActionParams();
    runParams.Action = action!;
    runParams.ContextUser = user;
    runParams.Provider = provider;
    // W2E3 exercises Wave 2 lexical AsOfDate filtering without a semantic search provider;
    // opt out of D64 semantic-only CanonContextResolver so W2E3 stays deterministic when the host flag is ON.
    runParams.Params = [
        ...paramsList.map((p) => ({ Name: p.Name, Value: p.Value, Type: 'Input' as const })),
        { Name: 'UseCanonContextResolver', Value: false, Type: 'Input' as const },
    ];
    const result = await ActionEngineServer.Instance.RunAction(runParams);
    if (result.LogEntry?.ID) {
        trackedExecutionLogIds.push(result.LogEntry.ID);
    }
    return result;
}

export const CanonWave2EffectiveDatesChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.W2E1`,
        Name: 'W2E1: Effective dates — D16 resolution, zero false ambiguity, ExplainConcept & RenderCanonDocument',
        Fn: async (ctx: IntegrationCheckContext) => {
            const suffix = randomUUID().slice(0, 8);
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
                const seedCtx = await loadSeedContext(ctx);
                const graph = await createTempCanonGraph(ctx, seedCtx, `W2E1_EffectiveDates_${suffix}`, cleanups);
                const sharedSynonym = `W2E1ActiveMember_${suffix}`;
                const evergreenName = `W2E1Evergreen_${suffix}`;

                const legacy = await createEffectiveConcept(
                    ctx,
                    seedCtx,
                    graph.ID,
                    {
                        Name: `W2E1 Legacy Member ${suffix}`,
                        Synonyms: [sharedSynonym],
                        Description: '2024 historical definition',
                        EffectiveFrom: new Date('2024-01-01T00:00:00.000Z'),
                        EffectiveTo: new Date('2024-12-31T23:59:59.000Z'),
                    },
                    cleanups,
                );
                // Finding 248: non-UTC-midnight stored bounds for exact-instant vs date-only checks
                const intradayName = `W2E1IntradayPolicy_${suffix}`;
                const intraday = await createEffectiveConcept(
                    ctx,
                    seedCtx,
                    graph.ID,
                    {
                        Name: intradayName,
                        Description: 'Non-UTC-midnight effective window',
                        EffectiveFrom: new Date('2024-06-15T14:00:00.000Z'),
                        EffectiveTo: new Date('2024-06-20T09:30:00.000Z'),
                    },
                    cleanups,
                );
                const current = await createEffectiveConcept(
                    ctx,
                    seedCtx,
                    graph.ID,
                    {
                        Name: `W2E1 Current Member ${suffix}`,
                        Synonyms: [sharedSynonym],
                        Description: '2025+ current definition',
                        EffectiveFrom: new Date('2025-01-01T00:00:00.000Z'),
                        EffectiveTo: null,
                    },
                    cleanups,
                );
                const evergreen = await createEffectiveConcept(
                    ctx,
                    seedCtx,
                    graph.ID,
                    {
                        Name: evergreenName,
                        Description: 'Unbounded evergreen term',
                        EffectiveFrom: null,
                        EffectiveTo: null,
                    },
                    cleanups,
                );

                // D16: expired concept remains Status = 'Approved' in DB (D38: load graph concepts lazily on request)
                await GraphEngine.Instance.EnsureGraphConceptsLoaded(graph.ID, ctx.User, ctx.Provider);
                const reloadedLegacy = GraphEngine.Instance.Concepts.find((c) => UUIDsEqual(c.ID, legacy.ID));
                AssertEqual(reloadedLegacy?.Status, 'Approved', 'Expired concept must stay Status=Approved (D16)');

                // Default (today): matches ONLY current concept with zero false Ambiguous tie
                const todayRes = await CanonGraphEngine.Instance.ResolveConcepts(sharedSynonym, ctx.User, {
                    GraphName: graph.Name,
                    Provider: ctx.Provider,
                });
                AssertEqual(todayRes.Status, 'Matched', 'Default today lookup must not produce false Ambiguous tie');
                AssertEqual(todayRes.Matches.length, 1, 'Exactly one concept effective today');
                Assert(UUIDsEqual(todayRes.Matches[0].Node.RecordID, current.ID), 'Today lookup must resolve to current concept');

                // Historical AsOfDate (including start/end boundaries): matches ONLY legacy concept
                for (const historicalDate of ['2024-01-01', '2024-06-15', '2024-12-31']) {
                    const pastRes = await CanonGraphEngine.Instance.ResolveConcepts(sharedSynonym, ctx.User, {
                        GraphName: graph.Name,
                        AsOfDate: historicalDate,
                        Provider: ctx.Provider,
                    });
                    AssertEqual(pastRes.Status, 'Matched', `Lookup as of ${historicalDate} must match cleanly`);
                    Assert(UUIDsEqual(pastRes.Matches[0].Node.RecordID, legacy.ID), `Lookup as of ${historicalDate} must return legacy concept`);
                }

                // Evergreen (null/null) matches both today and historical date
                const everPast = await CanonGraphEngine.Instance.ResolveConcepts(evergreenName, ctx.User, {
                    GraphName: graph.Name,
                    AsOfDate: '2024-06-15',
                    Provider: ctx.Provider,
                });
                AssertEqual(everPast.Status, 'Matched', 'Unbounded concept must match historical AsOfDate');
                Assert(UUIDsEqual(everPast.Matches[0].Node.RecordID, evergreen.ID), 'Unbounded concept ID match');

                // ExplainConcept honors AsOfDate and surfaces EffectiveFrom/EffectiveTo
                const explainLegacyToday = await CanonGraphEngine.Instance.ExplainConcept(legacy.Name, ctx.User, {
                    GraphName: graph.Name,
                    Provider: ctx.Provider,
                });
                AssertEqual(explainLegacyToday.Status, 'NoMatch', 'ExplainConcept for expired concept today must return NoMatch');

                const explainLegacyPast = await CanonGraphEngine.Instance.ExplainConcept(legacy.Name, ctx.User, {
                    GraphName: graph.Name,
                    AsOfDate: '2024-06-15',
                    Provider: ctx.Provider,
                });
                AssertEqual(explainLegacyPast.Status, 'Matched', 'ExplainConcept for expired concept with 2024 AsOfDate must return Matched');
                Assert(explainLegacyPast.Explanation?.EffectiveFrom != null, 'ExplainConcept must expose EffectiveFrom');
                Assert(explainLegacyPast.Explanation?.EffectiveTo != null, 'ExplainConcept must expose EffectiveTo');

                // RenderCanonDocument filters concepts by AsOfDate and includes UTC instant effective window (Finding 255)
                const docPast = await CanonGraphEngine.Instance.RenderCanonDocument(ctx.User, {
                    GraphName: graph.Name,
                    AsOfDate: '2024-06-15',
                    Provider: ctx.Provider,
                });
                Assert(docPast.includes(legacy.Name), 'RenderCanonDocument(2024-06-15) must include legacy concept');
                Assert(
                    docPast.includes('Effective 2024-01-01T00:00:00Z to 2024-12-31T23:59:59Z'),
                    'RenderCanonDocument(2024-06-15) must include UTC-formatted effective window',
                );
                Assert(!docPast.includes(current.Name), 'RenderCanonDocument(2024-06-15) must exclude 2025+ concept');

                // Finding 248: non-UTC-midnight stored bounds under default "now", date-only AsOfDate, and exact ISO timestamps
                const intradayNow = await CanonGraphEngine.Instance.ResolveConcepts(intradayName, ctx.User, {
                    GraphName: graph.Name,
                    Provider: ctx.Provider,
                });
                AssertEqual(intradayNow.Status, 'NoMatch', 'Non-midnight expired concept must be hidden for default now');

                for (const [asOf, expectMatched] of [
                    ['2024-06-14', false],
                    ['2024-06-15', true],
                    ['2024-06-20', true],
                    ['2024-06-21', false],
                    ['2024-06-15T13:59:59Z', false],
                    ['2024-06-15T14:00:00Z', true],
                    ['2024-06-20T09:30:00Z', true],
                    ['2024-06-20T09:30:01Z', false],
                ] as const) {
                    const res = await CanonGraphEngine.Instance.ResolveConcepts(intradayName, ctx.User, {
                        GraphName: graph.Name,
                        AsOfDate: asOf,
                        Provider: ctx.Provider,
                    });
                    AssertEqual(
                        res.Status,
                        expectMatched ? 'Matched' : 'NoMatch',
                        `Non-midnight bounds check for AsOfDate=${asOf} expected ${expectMatched ? 'Matched' : 'NoMatch'}`,
                    );
                    if (expectMatched) {
                        Assert(UUIDsEqual(res.Matches[0].Node.RecordID, intraday.ID), `Expected intraday concept ID for ${asOf}`);
                    }
                }
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
            }
        },
    },
    {
        Id: `${BUNDLE}.W2E2`,
        Name: 'W2E2: Effective dates — Subgraph, ExplainEntity, FindPathBetween & DescribeForPrompt thread AsOfDate',
        Fn: async (ctx: IntegrationCheckContext) => {
            const suffix = randomUUID().slice(0, 8);
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
                const seedCtx = await loadSeedContext(ctx);
                const graph = await createTempCanonGraph(ctx, seedCtx, `W2E2_TraversalDates_${suffix}`, cleanups);

                const legacy = await createEffectiveConcept(
                    ctx,
                    seedCtx,
                    graph.ID,
                    {
                        Name: `LegacyTariff_${suffix}`,
                        Description: 'Historical entity concept',
                        EffectiveFrom: new Date('2024-01-01T00:00:00.000Z'),
                        EffectiveTo: new Date('2024-12-31T23:59:59.000Z'),
                    },
                    cleanups,
                );
                const current = await createEffectiveConcept(
                    ctx,
                    seedCtx,
                    graph.ID,
                    {
                        Name: `CurrentShipping_${suffix}`,
                        Description: 'Current entity concept',
                        EffectiveFrom: new Date('2025-01-01T00:00:00.000Z'),
                        EffectiveTo: null,
                    },
                    cleanups,
                );

                await createApprovedEdge(
                    ctx,
                    graph.ID,
                    seedCtx.DescribesEdgeTypeID,
                    seedCtx.EntitiesEntityID,
                    seedCtx.UsersEntityID,
                    seedCtx.ConceptEntityID,
                    legacy.ID,
                    cleanups,
                );
                await createApprovedEdge(
                    ctx,
                    graph.ID,
                    seedCtx.DescribesEdgeTypeID,
                    seedCtx.EntitiesEntityID,
                    seedCtx.UsersEntityID,
                    seedCtx.ConceptEntityID,
                    current.ID,
                    cleanups,
                );

                const entityToday = await CanonGraphEngine.Instance.ExplainEntity('MJ: Users', ctx.User, {
                    GraphName: graph.Name,
                    Provider: ctx.Provider,
                });
                Assert(
                    entityToday.DescribedConcepts.some((n) => UUIDsEqual(n.RecordID, current.ID)),
                    'ExplainEntity(today) must include current concept',
                );
                Assert(
                    !entityToday.DescribedConcepts.some((n) => UUIDsEqual(n.RecordID, legacy.ID)),
                    'ExplainEntity(today) must exclude expired concept',
                );

                const entityPast = await CanonGraphEngine.Instance.ExplainEntity('MJ: Users', ctx.User, {
                    GraphName: graph.Name,
                    AsOfDate: '2024-06-15',
                    Provider: ctx.Provider,
                });
                Assert(
                    entityPast.DescribedConcepts.some((n) => UUIDsEqual(n.RecordID, legacy.ID)),
                    'ExplainEntity(2024-06-15) must include legacy concept',
                );
                Assert(
                    !entityPast.DescribedConcepts.some((n) => UUIDsEqual(n.RecordID, current.ID)),
                    'ExplainEntity(2024-06-15) must exclude future 2025+ concept',
                );

                // FindPathBetween respects AsOfDate
                const pathToday = await CanonGraphEngine.Instance.FindPathBetween(
                    graph.Name,
                    { EntityName: 'MJ: Entities', RecordID: seedCtx.UsersEntityID },
                    { Concept: legacy.Name },
                    { Depth: 2 },
                    ctx.User,
                    ctx.Provider,
                );
                AssertEqual(pathToday.Status, 'EndpointNotFound', 'FindPathBetween(today) must not resolve expired concept');

                const pathPast = await CanonGraphEngine.Instance.FindPathBetween(
                    graph.Name,
                    { EntityName: 'MJ: Entities', RecordID: seedCtx.UsersEntityID },
                    { Concept: legacy.Name },
                    { Depth: 2, AsOfDate: '2024-06-15' },
                    ctx.User,
                    ctx.Provider,
                );
                AssertEqual(pathPast.Status, 'Found', 'FindPathBetween(2024-06-15) must find path to legacy concept');

                // DescribeForPrompt shows UTC-formatted effective window (Finding 255)
                const pastSubgraph = await GraphEngine.Instance.Subgraph(
                    graph.Name,
                    [{ EntityName: 'MJ: Graph Concepts', RecordID: legacy.ID }],
                    { Depth: 1, AsOfDate: '2024-06-15' },
                    ctx.User,
                    ctx.Provider,
                );
                const prompt = GraphEngine.Instance.DescribeForPrompt(pastSubgraph);
                Assert(
                    prompt.includes('Effective 2024-01-01T00:00:00Z to 2024-12-31T23:59:59Z'),
                    'DescribeForPrompt must include UTC-formatted Effective window',
                );

                // Findings 250 & 316: insert an uncached concept via raw SQL (absent from
                // GraphEngine.ConceptsByID) and verify the control check BEFORE enabling FLS
                // (since FLS is default-deny across roles that lack explicit Allow rows), then
                // assert that an FLS date-denied reader fails closed on the uncached concept.
                const uncachedId = randomUUID();
                const conceptTable = QuoteTable(ctx, 'GraphConcept');
                await ExecDialectSQL(
                    ctx,
                    `INSERT INTO ${conceptTable} (${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'GraphID')}, ${QuoteIdent(ctx, 'ConceptTypeID')}, ${QuoteIdent(ctx, 'Name')}, ${QuoteIdent(ctx, 'Description')}, ${QuoteIdent(ctx, 'Status')}, ${QuoteIdent(ctx, 'Origin')}, ${QuoteIdent(ctx, 'EffectiveFrom')}, ${QuoteIdent(ctx, 'EffectiveTo')}) VALUES ('${EscapeSQLString(uncachedId)}', '${EscapeSQLString(graph.ID)}', '${EscapeSQLString(seedCtx.TermConceptTypeID)}', 'W2E2_UncachedExpired_${suffix}', 'Raw SQL uncached expired concept', 'Approved', 'Declared', '2024-01-01T00:00:00Z', '2024-12-31T23:59:59Z')`,
                );
                cleanups.push(async () => {
                    await ExecDialectSQL(
                        ctx,
                        `DELETE FROM ${conceptTable} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(uncachedId)}'`,
                    );
                });
                AssertEqual(
                    GraphEngine.Instance.ConceptsByID.Get(uncachedId),
                    undefined,
                    'Raw-SQL concept must not be in GraphEngine.ConceptsByID cache (Finding 316)',
                );
                // Control check (before FLS): reader with date access sees the uncached concept for 2024-06-15
                const ownerUncachedPast = await GraphEngine.Instance.FilterNodesForUser(
                    [{ EntityName: 'MJ: Graph Concepts', RecordID: uncachedId }],
                    ctx.User,
                    undefined,
                    { Provider: ctx.Provider, AsOfDate: '2024-06-15' },
                );
                AssertEqual(ownerUncachedPast.size, 1, 'Control check: owner must see uncached concept for 2024-06-15');

                // Finding 250: Restricted user denied EffectiveFrom & EffectiveTo via real DB FLS
                const flsDateReader = await CreateRestrictedRoleAndUser(ctx, cleanups, {
                    Tag: `W2E2_${suffix}`,
                    ReadEntities: ['MJ: Graphs', 'MJ: Graph Concepts', 'MJ: Graph Edges'],
                    GraphGrantIDs: [graph.ID],
                });
                await EnableTemporaryFieldDenials(ctx, cleanups, {
                    EntityName: 'MJ: Graph Concepts',
                    RoleID: flsDateReader.RoleID,
                    DeniedFieldNames: ['EffectiveFrom', 'EffectiveTo'],
                });

                const flsVisibleToday = await GraphEngine.Instance.FilterNodesForUser(
                    [
                        { EntityName: 'MJ: Graph Concepts', RecordID: legacy.ID },
                        { EntityName: 'MJ: Graph Concepts', RecordID: current.ID },
                    ],
                    flsDateReader.User,
                    undefined,
                    { Provider: ctx.Provider },
                );
                const flsIds = Array.from(flsVisibleToday.values()).map((n) => n.RecordID);
                AssertEqual(flsIds.length, 1, 'FLS-denied reader must still have expired concept filtered out for today');
                Assert(UUIDsEqual(flsIds[0], current.ID), 'FLS-denied reader must see only the currently effective concept');
                const flsCurrentView = Array.from(flsVisibleToday.values())[0];
                AssertEqual(flsCurrentView.EffectiveFrom, undefined, 'FLS-denied reader must not receive EffectiveFrom on GraphNodeView');
                AssertEqual(flsCurrentView.EffectiveTo, undefined, 'FLS-denied reader must not receive EffectiveTo on GraphNodeView');
                const flsPrompt = GraphEngine.Instance.DescribeForPrompt({ Nodes: [flsCurrentView], Edges: [] });
                Assert(
                    !flsPrompt.includes('Effective from 2025-01-01'),
                    'DescribeForPrompt must not leak FLS-denied effective dates',
                );

                // FLS date-denied reader MUST fail closed on uncached concept (both today and historical)
                const flsUncachedToday = await GraphEngine.Instance.FilterNodesForUser(
                    [{ EntityName: 'MJ: Graph Concepts', RecordID: uncachedId }],
                    flsDateReader.User,
                    undefined,
                    { Provider: ctx.Provider },
                );
                AssertEqual(
                    flsUncachedToday.size,
                    0,
                    'FLS date-denied reader must fail closed (hide) an uncached concept (Findings 250 & 316)',
                );
                const flsUncachedPast = await GraphEngine.Instance.FilterNodesForUser(
                    [{ EntityName: 'MJ: Graph Concepts', RecordID: uncachedId }],
                    flsDateReader.User,
                    undefined,
                    { Provider: ctx.Provider, AsOfDate: '2024-06-15' },
                );
                AssertEqual(
                    flsUncachedPast.size,
                    0,
                    'FLS date-denied reader must fail closed on uncached concept even for historical AsOfDate (Finding 250)',
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
            }
        },
    },
    {
        Id: `${BUNDLE}.W2E3`,
        Name: 'W2E3: Effective dates — Get Graph Context action honors AsOfDate and fails closed on invalid input',
        Fn: async (ctx: IntegrationCheckContext) => {
            const suffix = randomUUID().slice(0, 8);
            const cleanups: CleanupFn[] = [];
            const trackedExecutionLogIds: string[] = [];
            let failed = false;
            try {
                await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
                await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
                const seedCtx = await loadSeedContext(ctx);
                const graph = await createTempCanonGraph(ctx, seedCtx, `W2E3_ActionDates_${suffix}`, cleanups);
                const sharedSynonym = `W2E3RevenueRule_${suffix}`;

                const legacy = await createEffectiveConcept(
                    ctx,
                    seedCtx,
                    graph.ID,
                    {
                        Name: `W2E3 Legacy Revenue ${suffix}`,
                        Synonyms: [sharedSynonym],
                        Description: '2024 GAAP recognition rule',
                        EffectiveFrom: new Date('2024-01-01T00:00:00.000Z'),
                        EffectiveTo: new Date('2024-12-31T23:59:59.999Z'),
                    },
                    cleanups,
                );
                const current = await createEffectiveConcept(
                    ctx,
                    seedCtx,
                    graph.ID,
                    {
                        Name: `W2E3 Current Revenue ${suffix}`,
                        Synonyms: [sharedSynonym],
                        Description: '2025+ updated recognition rule',
                        EffectiveFrom: new Date('2025-01-01T00:00:00.000Z'),
                        EffectiveTo: null,
                    },
                    cleanups,
                );

                // Findings 247 & 316: off-UTC-midnight stored bounds tested end-to-end through Get Graph Context action
                const intradayName = `W2E3IntradayRule_${suffix}`;
                const intraday = await createEffectiveConcept(
                    ctx,
                    seedCtx,
                    graph.ID,
                    {
                        Name: intradayName,
                        Description: 'Off-UTC-midnight effective rule',
                        EffectiveFrom: new Date('2024-06-15T14:00:00.000Z'),
                        EffectiveTo: new Date('2024-06-20T09:30:00.000Z'),
                    },
                    cleanups,
                );

                // Today (no AsOfDate): returns current concept cleanly
                const todayAction = await runGetGraphContextAction(
                    [
                        { Name: 'GraphName', Value: graph.Name },
                        { Name: 'Question', Value: sharedSynonym },
                    ],
                    ctx.User,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(todayAction.Result?.ResultCode, 'SUCCESS', 'Get Graph Context(today) must return SUCCESS');
                Assert(
                    todayAction.Result?.ResultCode !== 'AMBIGUOUS_CONCEPT',
                    'Get Graph Context(today) must not return false AMBIGUOUS_CONCEPT (Finding 256)',
                );
                const todaySubgraph = todayAction.Params?.find((p) => p.Name === 'Subgraph' && p.Type === 'Output')?.Value as GraphSubgraph | undefined;
                Assert(
                    todaySubgraph?.Nodes.some((n) => UUIDsEqual(n.RecordID, current.ID)) === true,
                    'Get Graph Context(today) must include current concept',
                );
                Assert(
                    todaySubgraph?.Nodes.some((n) => UUIDsEqual(n.RecordID, legacy.ID)) === false,
                    'Get Graph Context(today) must exclude expired concept',
                );

                // Past AsOfDate: returns legacy concept cleanly (not AMBIGUOUS_CONCEPT)
                const pastAction = await runGetGraphContextAction(
                    [
                        { Name: 'GraphName', Value: graph.Name },
                        { Name: 'Question', Value: sharedSynonym },
                        { Name: 'AsOfDate', Value: '2024-06-15' },
                    ],
                    ctx.User,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(pastAction.Result?.ResultCode, 'SUCCESS', 'Get Graph Context(2024-06-15) must return SUCCESS');
                Assert(
                    pastAction.Result?.ResultCode !== 'AMBIGUOUS_CONCEPT',
                    'Get Graph Context(2024-06-15) must not return false AMBIGUOUS_CONCEPT (Finding 256)',
                );
                const pastSubgraph = pastAction.Params?.find((p) => p.Name === 'Subgraph' && p.Type === 'Output')?.Value as GraphSubgraph | undefined;
                Assert(
                    pastSubgraph?.Nodes.some((n) => UUIDsEqual(n.RecordID, legacy.ID)) === true,
                    'Get Graph Context(2024-06-15) must include legacy concept',
                );
                Assert(
                    pastSubgraph?.Nodes.some((n) => UUIDsEqual(n.RecordID, current.ID)) === false,
                    'Get Graph Context(2024-06-15) must exclude 2025+ concept',
                );

                // Finding 256: out-of-range AsOfDate returns NO_MATCH
                const outOfRangeAction = await runGetGraphContextAction(
                    [
                        { Name: 'GraphName', Value: graph.Name },
                        { Name: 'Question', Value: sharedSynonym },
                        { Name: 'AsOfDate', Value: '2023-06-01' },
                    ],
                    ctx.User,
                    ctx.Provider,
                    trackedExecutionLogIds,
                );
                AssertEqual(
                    outOfRangeAction.Result?.ResultCode,
                    'NO_MATCH',
                    'Get Graph Context(out-of-range AsOfDate 2023-06-01) must return NO_MATCH (Finding 256)',
                );

                // Finding 252: Invalid AsOfDate fails closed with INVALID_PARAMETER
                for (const badDate of ['not-a-date', '1', '2024-06-15T12:00:00']) {
                    const invalidAction = await runGetGraphContextAction(
                        [
                            { Name: 'GraphName', Value: graph.Name },
                            { Name: 'Question', Value: sharedSynonym },
                            { Name: 'AsOfDate', Value: badDate },
                        ],
                        ctx.User,
                        ctx.Provider,
                        trackedExecutionLogIds,
                    );
                    AssertEqual(invalidAction.Success, false, `Get Graph Context(invalid AsOfDate='${badDate}') must fail closed`);
                    AssertEqual(
                        invalidAction.Result?.ResultCode,
                        'INVALID_PARAMETER',
                        `Get Graph Context(invalid AsOfDate='${badDate}') must return INVALID_PARAMETER (Finding 252)`,
                    );
                }

                // Findings 247 & 316: verify Get Graph Context action preserves date-only overlap vs exact-instant bounds
                for (const [asOf, expectedCode] of [
                    ['2024-06-14', 'NO_MATCH'],
                    ['2024-06-15', 'SUCCESS'],
                    ['2024-06-15T13:59:59Z', 'NO_MATCH'],
                    ['2024-06-15T14:00:00Z', 'SUCCESS'],
                    ['2024-06-20T09:30:00Z', 'SUCCESS'],
                    ['2024-06-20T09:30:01Z', 'NO_MATCH'],
                ] as const) {
                    const intradayAction = await runGetGraphContextAction(
                        [
                            { Name: 'GraphName', Value: graph.Name },
                            { Name: 'Question', Value: intradayName },
                            { Name: 'AsOfDate', Value: asOf },
                        ],
                        ctx.User,
                        ctx.Provider,
                        trackedExecutionLogIds,
                    );
                    AssertEqual(
                        intradayAction.Result?.ResultCode,
                        expectedCode,
                        `Get Graph Context(intraday AsOfDate='${asOf}') expected ${expectedCode} (Findings 247 & 316)`,
                    );
                    if (expectedCode === 'SUCCESS') {
                        const sub = intradayAction.Params?.find((p) => p.Name === 'Subgraph' && p.Type === 'Output')?.Value as
                            | GraphSubgraph
                            | undefined;
                        const subNodeIds = new UUIDSet((sub?.Nodes ?? []).map((n) => n.RecordID));
                        Assert(
                            subNodeIds.Has(intraday.ID),
                            `Get Graph Context(intraday AsOfDate='${asOf}') must include intraday concept`,
                        );
                    }
                }
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await deleteTrackedActionExecutionLogs(ctx, trackedExecutionLogIds);
                await runCleanups(cleanups, failed);
            }
        },
    },
];

for (const check of CanonWave2EffectiveDatesChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
