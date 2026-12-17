/**
 * canon-wave1-push.checks.ts — the 'canon-wave1-push' bundle (IT198), deterministic tier.
 *
 * The D55 ruling of 2026-11-30: a metadata push delivers seeded content, so content it writes is not
 * an edit. An `Approved` query with no fingerprint that a push changes stays approved and unrecorded,
 * and the server records the pushed definition at its first evaluation. The pre-edit recording of
 * finding 62 still applies to every write made for a user. The push is told apart by the explicit
 * server operation `PushService` opens around its saves, not by the user.
 *
 *  - CWP1, against a real database, on four `Approved` queries linked to one concept:
 *    - A, no fingerprint: a real `mj sync push` (`PushService`) flips its parameter's `IsRequired`.
 *      It stays unrecorded, stays in `CanonContext`, and after the evaluation its marked fingerprint
 *      matches the pushed definition.
 *    - B, no fingerprint: the same change through the client CRUD boundary. Its stored definition is
 *      recorded first, so it is `Stale` and leaves `CanonContext`.
 *    - C, no fingerprint: the same change by an agent's generic update (`Update Record`, run as
 *      server work started inside a client request). Treated as the client's: recorded, `Stale`.
 *    - D, already fingerprinted: the same push leaves it `Stale`. The ruling does not touch it.
 *  - CWP2 (Finding 74), against a real database: the D55 recording write is conditional. An
 *    evaluation that read "no fingerprint" and then computes while a client's child edit records the
 *    pre-edit fingerprint (interleaved deterministically inside the computation) has its write refused
 *    by the provider's locked concurrency check; the recorded pre-edit fingerprint stays. Positive
 *    control: with nothing recorded meanwhile, the same write goes through.
 *  - CWP3 (Finding 76), against a real database: a recording triggered while a transaction is open on
 *    the caller's provider runs on its own provider instance. The caller's transaction depth is
 *    unchanged, the recording survives the caller's rollback, and the rollback still discards the
 *    caller's own write.
 *  - CWP4 (Finding 77), against a real database: when the caller's own open transaction holds the
 *    query's row, the run gate's awaited recording cannot finish; the gate stops waiting after the
 *    configured `limits.Tuning.QueryApprovalRecordingWaitMs` (Finding 79) and refuses with its own reason instead of hanging, and the recording
 *    completes once the caller's transaction ends.
 *
 * Every row is a throwaway fixture tagged `(mj-integration-test — safe to delete)` and deleted in
 * reverse order, with the record-change rows of the queries, edges, concept and the parameter rows
 * it edited; the scratch push tree is removed.
 */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { BaseEntity, CompositeKey, LimitsConfigResolver, RunView, ServerOperationScopeManager } from '@memberjunction/core';
import {
    CANON_RECORD_APPROVED_FINGERPRINT_OPERATION,
    CanonFingerprintRecording,
    CanonGraphEngine,
    GetQueryApprovalStateAsync,
    GraphEngine,
    IsFingerprintRecordedAfterApproval,
    MarkFingerprintRecordedAfterApproval,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJQueryCategoryEntity,
    MJQueryEntity,
    MJQueryParameterEntity,
    QueryEngine,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { RecordMissingApprovedFingerprintAsync } from '@memberjunction/core-entities-server';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { ActionEngineServer } from '@memberjunction/actions';
import { RunActionParams } from '@memberjunction/actions-base';
import type { ActionParam } from '@memberjunction/actions-base';
import { PushService, SyncEngine } from '@memberjunction/metadata-sync';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import { FixtureQuerySaveOptions } from './query-fixture-save-options';

const BUNDLE = 'canon-wave1-push';
const FIXTURE_TAG = '(mj-integration-test — safe to delete)';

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
            errors.push(`cleanup[${i}]: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    if (errors.length > 0 && !primaryFailed) {
        throw new Error(`${BUNDLE} teardown encountered ${errors.length} error(s): ${errors.join('; ')}`);
    }
}

function sqlProvider(ctx: IntegrationCheckContext): SqlExecProvider & { ExecuteSQL<T>(query: string): Promise<T[]> } {
    const p = ctx.Provider as IntegrationCheckContext['Provider'] & SqlExecProvider;
    if (typeof p.ExecuteSQL !== 'function') {
        throw new Error(`${BUNDLE}: the fixture needs a SQL-capable provider`);
    }
    return p as IntegrationCheckContext['Provider'] & SqlExecProvider & { ExecuteSQL<T>(query: string): Promise<T[]> };
}

function quoteIdent(ctx: IntegrationCheckContext, name: string): string {
    return sqlProvider(ctx).PlatformKey === 'postgresql' ? `"${name}"` : `[${name}]`;
}

function tableName(ctx: IntegrationCheckContext, table: string): string {
    return `${quoteIdent(ctx, ctx.Schema || '__mj')}.${quoteIdent(ctx, table)}`;
}

async function deleteRecordChangesForRecord(ctx: IntegrationCheckContext, entityName: string, recordId: string): Promise<void> {
    const entity = ctx.Provider.EntityByName(entityName);
    if (!entity) {
        return;
    }
    const safeId = EscapeSQLString(recordId.toLowerCase());
    await sqlProvider(ctx).ExecuteSQL(
        `DELETE FROM ${tableName(ctx, 'RecordChange')} WHERE ${quoteIdent(ctx, 'EntityID')} = '${entity.ID}' AND LOWER(${quoteIdent(ctx, 'RecordID')}) IN ('${safeId}', 'id|${safeId}')`,
    );
}

async function clearApprovedFingerprint(ctx: IntegrationCheckContext, queryId: string): Promise<void> {
    await sqlProvider(ctx).ExecuteSQL(
        `UPDATE ${tableName(ctx, 'Query')} SET ${quoteIdent(ctx, 'ApprovedFingerprint')} = NULL WHERE ${quoteIdent(ctx, 'ID')} = '${EscapeSQLString(queryId)}'`,
    );
}

async function loadStoredQuery(ctx: IntegrationCheckContext, queryId: string): Promise<MJQueryEntity> {
    const q = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
    Assert(await q.InnerLoad(CompositeKey.FromID(queryId)), `${BUNDLE}: failed loading query ${queryId}`); // first-pk-ok: MJ: Queries has the single ID key
    return q;
}

async function resolveQueryCategoryId(ctx: IntegrationCheckContext, suffix: string, cleanups: CleanupFn[]): Promise<string> {
    const existing = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string }>(
        { EntityName: 'MJ: Query Categories', MaxRows: 1, Fields: ['ID'], ResultType: 'simple' },
        ctx.User,
    );
    if (existing.Success && existing.Results.length > 0) {
        return existing.Results[0].ID;
    }
    const category = await ctx.Provider.GetEntityObject<MJQueryCategoryEntity>('MJ: Query Categories', ctx.User);
    category.NewRecord();
    category.Name = `CWP ${suffix} (mj-integration-test)`; // Name is limited to 50 characters
    category.UserID = ctx.User.ID;
    Assert(await category.Save(), `Failed creating a throwaway Query Category: ${category.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await category.Delete();
        await deleteRecordChangesForRecord(ctx, 'MJ: Query Categories', category.ID);
    });
    return category.ID;
}

/** One query parameter row as a metadata file writes it. */
interface ParameterFileRecord {
    primaryKey: { ID: string };
    fields: { QueryID: string; Name: string; IsRequired: boolean };
}

/** Writes a one-folder `MJ: Query Parameters` push tree and pushes it through the real `PushService`. */
async function pushParameters(ctx: IntegrationCheckContext, root: string, name: string, records: ParameterFileRecord[]): Promise<void> {
    const dir = path.join(root, name);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, 'params'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.mj-sync.json'), JSON.stringify({ version: '1.0.0', directoryOrder: ['params'] }, null, 2));
    fs.writeFileSync(path.join(dir, 'params', '.mj-sync.json'), JSON.stringify({ entity: 'MJ: Query Parameters', filePattern: '**/.*.json' }, null, 2));
    fs.writeFileSync(path.join(dir, 'params', '.params.json'), JSON.stringify(records, null, 2));
    const engine = new SyncEngine(ctx.User);
    await engine.initialize();
    const result = await new PushService(engine, ctx.User).Push({ dir }, {});
    Assert(result.errors === 0, `${BUNDLE}: the push of ${name} reported ${result.errors} error(s)`);
    Assert(result.updated >= records.length, `${BUNDLE}: the push of ${name} must update ${records.length} parameter row(s) (updated ${result.updated})`);
}

export const CanonWave1PushChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.CWP1`,
        Name: 'CWP1: D55 metadata push — a pushed change to an unrecorded approved query stays approved and unrecorded until evaluated; the same change through the client boundary or an agent\'s generic update is recorded first and leaves CanonContext; an already fingerprinted query pushed is Stale',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const suffix = randomUUID().slice(0, 8);
            const conceptToken = `CanonPushTerm_${suffix}`;
            const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-cwp-'));
            cleanups.push(async () => fs.rmSync(scratchRoot, { recursive: true, force: true }));
            let failed = false;
            try {
                const canonGraphName = CanonGraphEngine.Instance.ResolvePrimaryCanonGraphName();
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
                const primaryGraph = GraphEngine.Instance.GetGraph(canonGraphName);
                Assert(primaryGraph != null && primaryGraph.StaleMemberPolicy === 'Hide', `Primary Canon graph '${canonGraphName}' must exist with StaleMemberPolicy='Hide'`);
                const [conceptTypesRes, edgeTypesRes] = await rv.RunViews<{ ID: string }>([
                    { EntityName: 'MJ: Graph Concept Types', ExtraFilter: `Name = 'Term'`, Fields: ['ID'], ResultType: 'simple' },
                    { EntityName: 'MJ: Graph Edge Types', ExtraFilter: `Name = 'Measures'`, Fields: ['ID'], ResultType: 'simple' },
                ], ctx.User);
                Assert(conceptTypesRes.Success && conceptTypesRes.Results.length > 0, 'Seeded Term ConceptType required');
                Assert(edgeTypesRes.Success && edgeTypesRes.Results.length > 0, 'Seeded Measures EdgeType required');
                const queryEntityInfo = ctx.Provider.EntityByName('MJ: Queries');
                const conceptEntityInfo = ctx.Provider.EntityByName('MJ: Graph Concepts');
                Assert(queryEntityInfo != null && conceptEntityInfo != null, 'Queries and Graph Concepts metadata required');
                const categoryId = await resolveQueryCategoryId(ctx, suffix, cleanups);

                const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                concept.NewRecord();
                concept.GraphID = primaryGraph!.ID;
                concept.ConceptTypeID = conceptTypesRes.Results[0].ID;
                concept.Name = conceptToken;
                concept.Description = `Canon metadata-push test concept ${suffix}`;
                concept.Status = 'Approved';
                concept.Origin = 'Declared';
                Assert(await concept.Save(), `Failed saving the concept: ${concept.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await concept.Delete();
                    await deleteRecordChangesForRecord(ctx, 'MJ: Graph Concepts', concept.ID);
                });

                /** An Approved query with a `Region` parameter, linked to the concept, its fingerprint cleared unless `keepFingerprint`. */
                const createApprovedQuery = async (label: string, keepFingerprint: boolean): Promise<{ Query: MJQueryEntity; ParameterID: string; IsRequired: boolean }> => {
                    // Registered first so it runs last: deleting the query deletes its parameter rows,
                    // which writes their own record-change rows.
                    let parameterID: string | null = null;
                    cleanups.push(async () => {
                        if (parameterID) await deleteRecordChangesForRecord(ctx, 'MJ: Query Parameters', parameterID);
                    });
                    const q = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                    q.NewRecord();
                    q.Name = `CWP ${label} Query ${suffix} ${FIXTURE_TAG}`;
                    q.CategoryID = categoryId;
                    q.SQL = `SELECT {{ Region | sqlString }} AS RegionVal -- cwp-${label.toLowerCase()}-${suffix}`;
                    q.Status = 'Approved';
                    Assert(await q.Save(FixtureQuerySaveOptions()), `${label} approved query save failed: ${q.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await q.Delete(FixtureQuerySaveOptions());
                        await deleteRecordChangesForRecord(ctx, 'MJ: Queries', q.ID);
                    });
                    if (!keepFingerprint) {
                        await clearApprovedFingerprint(ctx, q.ID);
                    }
                    const e = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                    e.NewRecord();
                    e.GraphID = primaryGraph!.ID;
                    e.EdgeTypeID = edgeTypesRes.Results[0].ID;
                    e.SourceEntityID = queryEntityInfo!.ID;
                    e.SourceRecordID = q.ID;
                    e.TargetEntityID = conceptEntityInfo!.ID;
                    e.TargetRecordID = concept.ID;
                    e.Status = 'Approved';
                    e.Origin = 'Declared';
                    e.Weight = 0.95;
                    Assert(await e.Save(), `Failed saving the ${label} edge: ${e.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await e.Delete();
                        await deleteRecordChangesForRecord(ctx, 'MJ: Graph Edges', e.ID);
                    });
                    const params = await rv.RunView<{ ID: string; IsRequired: boolean }>({
                        EntityName: 'MJ: Query Parameters',
                        ExtraFilter: `QueryID = '${EscapeSQLString(q.ID)}' AND Name = 'Region'`,
                        Fields: ['ID', 'IsRequired'],
                        ResultType: 'simple',
                    }, ctx.User);
                    Assert(params.Success && params.Results.length === 1, `${label} fixture: extraction must create the Region parameter row (${params.ErrorMessage})`);
                    parameterID = params.Results[0].ID;
                    const stored = await loadStoredQuery(ctx, q.ID);
                    Assert(stored.Status === 'Approved', `${label} fixture: the query must be Approved`);
                    Assert(keepFingerprint ? stored.ApprovedFingerprint != null : stored.ApprovedFingerprint == null, `${label} fixture: fingerprint on record must be ${keepFingerprint ? 'present' : 'absent'}`);
                    return { Query: q, ParameterID: params.Results[0].ID, IsRequired: params.Results[0].IsRequired === true };
                };

                const pushed = await createApprovedQuery('A', false);
                const client = await createApprovedQuery('B', false);
                const agent = await createApprovedQuery('C', false);
                const fingerprinted = await createApprovedQuery('D', true);
                const storedD = await loadStoredQuery(ctx, fingerprinted.Query.ID);
                const fingerprintBeforeD = storedD.ApprovedFingerprint;
                AssertEqual(await GetQueryApprovalStateAsync(storedD), 'Current', 'Fixture: D must be current (its fingerprint matches) before the push');

                // No Canon evaluation happens before the edits: evaluating records an unrecorded fingerprint (D55).
                // A and D: a real metadata push flips the parameter's IsRequired.
                await pushParameters(ctx, scratchRoot, 'push-a-d', [
                    { primaryKey: { ID: pushed.ParameterID }, fields: { QueryID: pushed.Query.ID, Name: 'Region', IsRequired: !pushed.IsRequired } },
                    { primaryKey: { ID: fingerprinted.ParameterID }, fields: { QueryID: fingerprinted.Query.ID, Name: 'Region', IsRequired: !fingerprinted.IsRequired } },
                ]);
                const afterPushA = await loadStoredQuery(ctx, pushed.Query.ID);
                AssertEqual(afterPushA.ApprovedFingerprint ?? null, null, 'D55 push: content written by a metadata push is seeded, so the query must stay unrecorded');
                AssertEqual(afterPushA.Status, 'Approved', 'D55 push: the pushed query must stay Approved');
                AssertEqual((await loadStoredQuery(ctx, fingerprinted.Query.ID)).ApprovedFingerprint, fingerprintBeforeD, 'D55 push: an already fingerprinted query keeps its approved fingerprint');

                // B: the same change through the client CRUD boundary.
                const clientParam = await ctx.Provider.GetEntityObject<MJQueryParameterEntity>('MJ: Query Parameters', ctx.User);
                Assert(await clientParam.InnerLoad(CompositeKey.FromID(client.ParameterID)), 'Failed loading the B parameter'); // first-pk-ok: MJ: Query Parameters has the single ID key
                clientParam.IsRequired = !client.IsRequired;
                const clientSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => clientParam.Save());
                Assert(clientSaved, `Client-boundary parameter edit failed: ${clientParam.LatestResult?.CompleteMessage}`);
                Assert(
                    IsFingerprintRecordedAfterApproval((await loadStoredQuery(ctx, client.Query.ID)).ApprovedFingerprint),
                    'Finding 62: a parameter edit through the client boundary must record the parent\'s pre-edit fingerprint first',
                );

                // C: the same change by an agent's generic update, run as server work started inside a client request.
                const actions = ActionEngineServer.Instance;
                await actions.Config(false, ctx.User);
                const updateRecord = actions.Actions.find((a) => a.Name === 'Update Record' && a.Status === 'Active');
                Assert(updateRecord != null, "The core 'Update Record' action (Active) is required");
                const runParams = new RunActionParams();
                runParams.Action = updateRecord!;
                runParams.ContextUser = ctx.User;
                runParams.Filters = [];
                runParams.SkipActionLog = true;
                const actionParams: ActionParam[] = [
                    { Name: 'EntityName', Type: 'Input', Value: 'MJ: Query Parameters' },
                    { Name: 'PrimaryKey', Type: 'Input', Value: { ID: agent.ParameterID } },
                    { Name: 'Fields', Type: 'Input', Value: { IsRequired: !agent.IsRequired } },
                ];
                runParams.Params = actionParams;
                const scopes = ServerOperationScopeManager.Instance;
                const actionResult = await scopes.RunInClientCrudBoundary(() => scopes.RunAsServerWork(() => actions.RunAction(runParams)));
                Assert(actionResult.Success, `The agent's generic update failed: ${actionResult.Message}`);
                Assert(
                    IsFingerprintRecordedAfterApproval((await loadStoredQuery(ctx, agent.Query.ID)).ApprovedFingerprint),
                    'Finding 62: an agent\'s generic update is treated as the client\'s and must record the parent\'s pre-edit fingerprint first',
                );

                // Evaluate once: A is in CanonContext as Approved; B, C and D are Stale and hidden under 'Hide'.
                CanonFingerprintRecording.Instance.Reset();
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
                const context = await CanonGraphEngine.Instance.CanonContext(conceptToken, { GraphName: canonGraphName, Depth: 2 }, ctx.User, ctx.Provider);
                const stateOf = (queryId: string): string | null => {
                    const node = context.Nodes.find((n) => n.EntityName === 'MJ: Queries' && UUIDsEqual(n.RecordID, queryId));
                    return node ? node.CanonState ?? 'Approved' : null;
                };
                AssertEqual(stateOf(pushed.Query.ID), 'Approved', 'D55 push: the pushed, unrecorded approved query must stay in CanonContext as Approved');
                AssertEqual(stateOf(client.Query.ID), null, 'Finding 62: the client-boundary edit must leave CanonContext');
                AssertEqual(stateOf(agent.Query.ID), null, 'Finding 62: the agent\'s generic update must leave CanonContext');
                AssertEqual(stateOf(fingerprinted.Query.ID), null, 'D55 push: a push that changes an already fingerprinted query leaves it Stale');

                // The evaluation records the pushed definition (marked), and it matches.
                await CanonFingerprintRecording.Instance.WhenIdle();
                const recordedA = await loadStoredQuery(ctx, pushed.Query.ID);
                Assert(IsFingerprintRecordedAfterApproval(recordedA.ApprovedFingerprint), `D55 push: the first evaluation must record the fingerprint, marked (got ${recordedA.ApprovedFingerprint})`);
                AssertEqual(await GetQueryApprovalStateAsync(recordedA), 'Current', 'D55 push: the recorded fingerprint must match the pushed definition');
                AssertEqual(await GetQueryApprovalStateAsync(await loadStoredQuery(ctx, client.Query.ID)), 'Stale', 'Finding 62: the client-boundary edit must evaluate Stale');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await CanonFingerprintRecording.Instance.WhenIdle();
                await runCleanups(cleanups, failed);
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
            }
        },
    },
    {
        Id: `${BUNDLE}.CWP2`,
        Name: 'CWP2: Finding 74 — the D55 recording write never replaces a fingerprint recorded after the evaluation read the row (locked concurrency check on the database), with a positive control',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);
            let failed = false;
            try {
                const categoryId = await resolveQueryCategoryId(ctx, suffix, cleanups);
                const q = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                q.NewRecord();
                q.Name = `CWP2 Query ${suffix} ${FIXTURE_TAG}`;
                q.CategoryID = categoryId;
                q.SQL = `SELECT 1 AS HealthCheck -- cwp2-${suffix}`;
                q.Status = 'Approved';
                Assert(await q.Save(FixtureQuerySaveOptions()), `CWP2 approved query save failed: ${q.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await q.Delete(FixtureQuerySaveOptions());
                    await deleteRecordChangesForRecord(ctx, 'MJ: Queries', q.ID);
                });
                const setStoredFingerprint = async (value: string | null): Promise<void> => {
                    const literal = value === null ? 'NULL' : `'${EscapeSQLString(value)}'`;
                    await sqlProvider(ctx).ExecuteSQL(
                        `UPDATE ${tableName(ctx, 'Query')} SET ${quoteIdent(ctx, 'ApprovedFingerprint')} = ${literal} WHERE ${quoteIdent(ctx, 'ID')} = '${EscapeSQLString(q.ID)}'`,
                    );
                };
                /** Runs the real D55 recording on a freshly loaded row; `duringCompute` runs after its read, inside the computation. */
                const record = async (duringCompute: () => Promise<void>): Promise<boolean> => {
                    const loaded = await loadStoredQuery(ctx, q.ID);
                    Assert(loaded.ApprovedFingerprint == null && loaded.Status === 'Approved', 'CWP2 fixture: the query must be Approved with no fingerprint on record');
                    return ServerOperationScopeManager.Instance.RunWithAuthority(
                        { operationKey: CANON_RECORD_APPROVED_FINGERPRINT_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Queries'], userId: ctx.User.ID },
                        () => RecordMissingApprovedFingerprintAsync(
                            loaded,
                            'Status',
                            async () => {
                                await duringCompute();
                                return 'cwp2-definition';
                            },
                            // The row write the server class makes (its base save), with the options the recording passes.
                            (writeOptions) => BaseEntity.prototype.Save.call(loaded, writeOptions),
                        ),
                    );
                };

                // 1. Interleaved: after the evaluation read "no fingerprint", a child edit records the pre-edit one.
                await setStoredFingerprint(null);
                const childRecorded = MarkFingerprintRecordedAfterApproval(`cwp2-pre-edit-${suffix}`);
                const wroteOver = await record(() => setStoredFingerprint(childRecorded));
                AssertEqual(wroteOver, false, 'Finding 74: the recording write must be refused when a fingerprint was recorded after its read');
                AssertEqual((await loadStoredQuery(ctx, q.ID)).ApprovedFingerprint, childRecorded, 'Finding 74: the fingerprint the child edit recorded must stay on record');

                // 2. Positive control: nothing recorded meanwhile, the same write goes through.
                await setStoredFingerprint(null);
                const wrote = await record(async () => undefined);
                AssertEqual(wrote, true, 'CWP2 positive control: with nothing recorded meanwhile, the recording write must succeed');
                AssertEqual(
                    (await loadStoredQuery(ctx, q.ID)).ApprovedFingerprint,
                    MarkFingerprintRecordedAfterApproval('cwp2-definition'),
                    'CWP2 positive control: the recorded fingerprint must be the one computed',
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
        Id: `${BUNDLE}.CWP3`,
        Name: "CWP3: Finding 76 — a recording triggered while a transaction is open on the caller's provider leaves that transaction's depth unchanged, survives the caller's rollback, and the rollback still discards the caller's own write",
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);
            let failed = false;
            const db = ctx.Provider;
            if (!(db instanceof GenericDatabaseProvider)) {
                throw new Error(`${BUNDLE}: CWP3 needs a database provider (server transport)`);
            }
            let openedTransaction = false;
            try {
                const categoryId = await resolveQueryCategoryId(ctx, suffix, cleanups);
                const q = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                q.NewRecord();
                q.Name = `CWP3 Query ${suffix} ${FIXTURE_TAG}`;
                q.CategoryID = categoryId;
                q.SQL = `SELECT 1 AS HealthCheck -- cwp3-${suffix}`;
                q.Status = 'Approved';
                Assert(await q.Save(FixtureQuerySaveOptions()), `CWP3 approved query save failed: ${q.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await q.Delete(FixtureQuerySaveOptions());
                    await deleteRecordChangesForRecord(ctx, 'MJ: Queries', q.ID);
                });
                await clearApprovedFingerprint(ctx, q.ID);

                // The caller's unit of work: a transaction on its provider, with a write of its own.
                const depthBefore = db.TransactionDepth;
                await db.BeginTransaction();
                openedTransaction = true;
                const callerRow = await ctx.Provider.GetEntityObject<MJQueryCategoryEntity>('MJ: Query Categories', ctx.User);
                callerRow.NewRecord();
                callerRow.Name = `CWP3 caller ${suffix} (mj-it, rolled back)`; // Name is limited to 50 characters
                callerRow.UserID = ctx.User.ID;
                Assert(await callerRow.Save(), `CWP3: the caller's own write failed: ${callerRow.LatestResult?.CompleteMessage}`);
                const callerRowId = callerRow.ID;

                // An evaluation inside that unit of work triggers the D55 recording (the run gate's awaited path).
                CanonFingerprintRecording.Instance.Reset();
                const recorded = await CanonFingerprintRecording.Instance.RecordMissingFingerprintAsync('MJ: Queries', q.ID, ctx.Provider);
                AssertEqual(recorded, true, 'CWP3: the recording must succeed while the caller has a transaction open');
                AssertEqual(db.TransactionDepth, depthBefore + 1, "Finding 76: the recording must not change the caller's transaction depth");

                await db.RollbackTransaction();
                openedTransaction = false;
                AssertEqual(db.TransactionDepth, depthBefore, "CWP3: the caller's rollback must close its transaction");

                // Both units of work intact: the recording was committed on its own instance; the caller's write was rolled back.
                Assert(
                    IsFingerprintRecordedAfterApproval((await loadStoredQuery(ctx, q.ID)).ApprovedFingerprint),
                    "Finding 76: the recorded fingerprint must survive the caller's rollback (it never joined the caller's transaction)",
                );
                const callerRead = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string }>({
                    EntityName: 'MJ: Query Categories',
                    ExtraFilter: `ID = '${EscapeSQLString(callerRowId)}'`,
                    Fields: ['ID'],
                    ResultType: 'simple',
                    BypassCache: true,
                }, ctx.User);
                Assert(callerRead.Success, `CWP3: reading the caller's row failed: ${callerRead.ErrorMessage}`);
                AssertEqual(callerRead.Results.length, 0, "CWP3: the caller's rollback must still discard the caller's own write");
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                if (openedTransaction) {
                    await db.RollbackTransaction();
                }
                await CanonFingerprintRecording.Instance.WhenIdle();
                await runCleanups(cleanups, failed);
            }
        },
    },
    {
        Id: `${BUNDLE}.CWP4`,
        Name: "CWP4: Finding 77 — with the query's row locked by the caller's own open transaction, the run gate stops waiting for the recording after the configured recording wait and refuses with its own reason; the recording completes after the caller's transaction ends",
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);
            let failed = false;
            const db = ctx.Provider;
            if (!(db instanceof GenericDatabaseProvider)) {
                throw new Error(`${BUNDLE}: CWP4 needs a database provider (server transport)`);
            }
            let openedTransaction = false;
            try {
                const categoryId = await resolveQueryCategoryId(ctx, suffix, cleanups);
                const q = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                q.NewRecord();
                q.Name = `CWP4 Query ${suffix} ${FIXTURE_TAG}`;
                q.CategoryID = categoryId;
                q.SQL = `SELECT 1 AS HealthCheck -- cwp4-${suffix}`;
                q.Status = 'Approved';
                Assert(await q.Save(FixtureQuerySaveOptions()), `CWP4 approved query save failed: ${q.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await q.Delete(FixtureQuerySaveOptions());
                    await deleteRecordChangesForRecord(ctx, 'MJ: Queries', q.ID);
                });
                await clearApprovedFingerprint(ctx, q.ID);

                // The caller's transaction writes the query's row (not its definition), so it holds the row's lock.
                await db.BeginTransaction();
                openedTransaction = true;
                const inCaller = await loadStoredQuery(ctx, q.ID);
                inCaller.Description = `CWP4 locked by the caller ${suffix}`;
                Assert(await inCaller.Save(FixtureQuerySaveOptions()), `CWP4: the caller's write to the query row failed: ${inCaller.LatestResult?.CompleteMessage}`);
                Assert(inCaller.ApprovedFingerprint == null, 'CWP4 fixture: a non-definition edit must not record a fingerprint');

                // The run gate, inside that transaction: the recording (on its own instance) waits for the lock.
                CanonFingerprintRecording.Instance.Reset();
                // Finding 79: the wait the host configured, which is what the gate uses when none is passed.
                const waitMs = LimitsConfigResolver.Resolve().Limits.Tuning.QueryApprovalRecordingWaitMs;
                const started = Date.now();
                let refusal = '';
                try {
                    await GetQueryApprovalStateAsync(inCaller, { SQLs: [], Parameters: [] }, { Provider: ctx.Provider, RecordMissingFingerprint: true, ContextUser: ctx.User });
                } catch (e) {
                    refusal = e instanceof Error ? e.message : String(e);
                }
                const elapsed = Date.now() - started;
                Assert(
                    refusal.includes(`did not finish within ${waitMs} ms`),
                    `Finding 77: the gate must refuse with its own reason when the recording cannot finish (got: ${refusal || 'no refusal'})`,
                );
                Assert(elapsed < waitMs + 10_000, `Finding 77: the gate must return promptly (took ${elapsed} ms)`);

                // The caller's transaction ends; the recording, no longer blocked, completes.
                await db.RollbackTransaction();
                openedTransaction = false;
                await CanonFingerprintRecording.Instance.WhenIdle();
                Assert(
                    IsFingerprintRecordedAfterApproval((await loadStoredQuery(ctx, q.ID)).ApprovedFingerprint),
                    'CWP4: once the lock is released the recording must complete and record the fingerprint',
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                if (openedTransaction) {
                    await db.RollbackTransaction();
                }
                await CanonFingerprintRecording.Instance.WhenIdle();
                await runCleanups(cleanups, failed);
            }
        },
    },
];

for (const check of CanonWave1PushChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
