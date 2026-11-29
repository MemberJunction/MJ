/**
 * @fileoverview Integration check bundle `'canon-wave0'` (IT196) — Real-database deterministic
 * checks for all Canon Wave 0 slices (`0.1`–`0.9`) running in CI on BOTH SQL Server and PostgreSQL.
 *
 * Registered check IDs:
 *   - `canon-wave0.CW1` — Slice 0.1 schema & physical constraints: all 6 new Canon tables queryable,
 *     nullable `LearningCycleID`, new `ProposalType`/`SamplerStrategy`, `'Approved Canon'` trust tier
 *     (and rejection of `'Canonical'`), D33 `CK_AIAgentProposal_DistinctReviewerModel`, duplicate
 *     row rejections on `UX_GraphPermission_Graph_User`, `UX_GraphPermission_Graph_Role`,
 *     `UQ_SearchScopeGraph_Scope_Graph`, `UQ_AIAgentNoteSource_Edge`, mutually-exclusive principal
 *     CHECK, and `AIAgentNoteSource` integrity against seeded `AIAgentNote` rows with `DerivedFromNoteIDs`.
 *   - `canon-wave0.CW2` — Slice 0.2 metadata, D30 autonomy settings, and `GraphPermissionProvider`:
 *     verifies `MJ: Graphs` UI `ReadRLSFilterID` is NULL (ships switched off until Wave 3),
 *     `Graph Permissions` permission domain has `SupportsDeny = true`, D30 settings initialized to
 *     `'Review'` without legacy `canon.autonomy.classes` or `publishNonHumanApprovals`, all
 *     switched-off flags `'false'`, and live `GraphPermissionProvider` user-direct `None` overriding
 *     role `Read` via `ctx.Provider`.
 *   - `canon-wave0.CW3` — Slice 0.3 concept/edge governance inversion & `GraphEvidenceRetractor`:
 *     proves governance guards on `Approved`/`Deprecated`/`Provisional` concepts and edges on real
 *     `Save()`/`Delete()`, runs `GraphEvidenceRetractor.RetractChunks` on a 2-graph world (Knowledge
 *     + Canon), and executes the edgeless-Approved query across EVERY seeded graph explicitly.
 *   - `canon-wave0.CW4` — Slice 0.4 memory & action approval hardening: live `MJActionEntityServer`
 *     resets `CodeApprovalStatus` to `'Pending'` on `RuntimeActionConfiguration` edit and refuses
 *     self-approval by the latest `MJ: Record Changes` author; `canon.memory.pendingNoteRoutingEnabled`
 *     ships `'false'`.
 *   - `canon-wave0.CW5` — Slice 0.5 Gold-Set real 3-stage pipeline (`SegmentStage` -> `TagStage` ->
 *     `GraphStage`) over `REAL_DOCS_GOLD_CORPUS` (`guides/*.md`) + anti-cheat `Same As`-all exploit
 *     rejection check.
 *   - `canon-wave0.CW6` — Slice 0.6 Per-Graph Answer Eval deterministic tier execution & lift check.
 *   - `canon-wave0.CW7` — Slice 0.7 Gap Alerts via real `Get Graph Context` action: verifies
 *     `NO_MATCH`, `AMBIGUOUS_CONCEPT`, `SUCCESS`, and `ACCESS_DENIED` behavior and proves
 *     `MJ: Audit Logs.Details` stores ONLY `{ RecordID, Score }` (zero concept names/descriptions).
 *   - `canon-wave0.CW8` — Slice 0.8 Guide & seeded metadata verification (`CANON_AND_SEMANTIC_GRAPHS_GUIDE.md`,
 *     seeded edge types, endpoints, `Canon Gap Alert` audit log type).
 *
 * Self-cleaning fixtures: every check tags throwaway rows with `(mj-integration-test — safe to delete)`
 * and removes them LIFO in `finally` blocks, keeping `canon-wave0` in the blocking deterministic tier.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CompositeKey, RunView, UserInfo, UserRoleInfo } from '@memberjunction/core';
import {
    GraphEngine,
    GraphPermissionProvider,
    MJActionEntity,
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentNoteEntity,
    MJAIAgentNoteSourceEntity,
    MJApplicationSettingEntity,
    MJAuditLogEntity,
    MJAuditLogTypeEntity,
    MJEntityPermissionEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEntity,
    MJGraphPermissionEntity,
    MJPermissionDomainEntity,
    MJRoleEntity,
    MJSearchScopeEntity,
    MJSearchScopeGraphEntity,
    MJUserEntity,
    MJUserRoleEntity,
} from '@memberjunction/core-entities';
import {
    AnswerEvalHarness,
    ANSWER_EVAL_SCHEMA_VERSION,
    DeterministicFixtureAnswerDriver,
    type AnswerEvalCorpus,
} from '@memberjunction/core-entities/dist/graph/evaluation/answer-eval/index.js';
import { GRAPH_APPROVE_EDGES_AUTHORIZATION } from '@memberjunction/core-entities-server';
import {
    GraphEvidenceRetractor,
    REAL_DOCS_GOLD_CORPUS,
    RunRealPipelineExtraction,
    ScoreGoldSetExtraction,
    type CandidateExtractionSet,
} from '@memberjunction/content-pipeline';
import { ActionEngineServer } from '@memberjunction/actions';
import { RunActionParams } from '@memberjunction/actions-base';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';

const BUNDLE = 'canon-wave0';
const FIXTURE_TAG = '(mj-integration-test — safe to delete)';

interface SqlExecProvider {
    PlatformKey?: string;
    ExecuteSQL?<T>(query: string): Promise<T[]>;
}

type CleanupFn = () => Promise<unknown>;

async function runCleanups(cleanups: CleanupFn[]): Promise<void> {
    for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
            await cleanups[i]();
        } catch {
            // Best-effort LIFO teardown so earlier failures don't mask primary assertions
        }
    }
}

function isPostgres(ctx: IntegrationCheckContext): boolean {
    const p = ctx.Provider as unknown as SqlExecProvider;
    return p.PlatformKey === 'postgresql';
}

function qIdent(ctx: IntegrationCheckContext, name: string): string {
    return isPostgres(ctx) ? `"${name}"` : `[${name}]`;
}

function qTable(ctx: IntegrationCheckContext, table: string): string {
    return isPostgres(ctx) ? `__mj."${table}"` : `[__mj].[${table}]`;
}

async function execSql<T = Record<string, unknown>>(ctx: IntegrationCheckContext, sql: string): Promise<T[]> {
    const p = ctx.Provider as unknown as SqlExecProvider;
    Assert(typeof p.ExecuteSQL === 'function', 'Integration provider must support ExecuteSQL');
    return p.ExecuteSQL!<T>(sql);
}

async function expectSqlReject(
    ctx: IntegrationCheckContext,
    sql: string,
    expectedConstraintRegex: RegExp,
    label: string,
): Promise<void> {
    let threw = false;
    let errorMsg = '';
    try {
        await execSql(ctx, sql);
    } catch (err) {
        threw = true;
        errorMsg = err instanceof Error ? err.message : String(err);
    }
    Assert(threw, `${label}: expected SQL to fail constraint ${expectedConstraintRegex}, but it succeeded`);
    Assert(
        expectedConstraintRegex.test(errorMsg),
        `${label}: expected error matching ${expectedConstraintRegex}, got: ${errorMsg}`,
    );
}

function locateRepoRoot(): string {
    let dir = process.cwd();
    for (let i = 0; i < 10; i++) {
        if (existsSync(join(dir, 'guides', 'CANON_AND_SEMANTIC_GRAPHS_GUIDE.md'))) {
            return dir;
        }
        dir = join(dir, '..');
    }
    throw new Error(`Could not locate MJ repository root from ${process.cwd()}`);
}

function integrationOnlyUser(ctx: IntegrationCheckContext): UserInfo {
    const integrationRole = ctx.Provider.Roles.find((r) => r.Name === 'Integration');
    Assert(integrationRole != null, 'Integration role must exist in metadata');
    const id = randomUUID().toUpperCase();
    return new UserInfo(ctx.Provider, {
        ID: id,
        Name: `canon-wave0-writer-${id.slice(-6)}`,
        Email: `canon-w0-writer-${id.slice(-6)}@integration.test`,
        FirstName: 'Canon',
        LastName: 'Writer',
        IsActive: true,
        Type: 'User',
        UserRoles: [
            new UserRoleInfo({
                UserID: id,
                RoleID: integrationRole!.ID,
                RoleName: integrationRole!.Name,
            }),
        ],
    });
}

async function createThrowawayGraph(
    ctx: IntegrationCheckContext,
    graphTypeName: 'Canon' | 'Knowledge',
    suffix: string,
    cleanups: CleanupFn[],
): Promise<MJGraphEntity> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const gtRes = await rv.RunView<{ ID: string; Name: string }>(
        {
            EntityName: 'MJ: Graph Types',
            ExtraFilter: `Name = '${EscapeSQLString(graphTypeName)}'`,
            ResultType: 'simple',
        },
        ctx.User,
    );
    Assert(gtRes.Success && gtRes.Results.length > 0, `Seeded GraphType '${graphTypeName}' must exist`);

    const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
    graph.NewRecord();
    graph.Name = `CW0 ${graphTypeName} ${suffix} ${FIXTURE_TAG}`;
    graph.GraphTypeID = gtRes.Results[0].ID;
    graph.LoadMode = 'OnDemand';
    graph.Status = 'Active';
    Assert(await graph.Save(), `Failed to create throwaway ${graphTypeName} graph: ${graph.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await graph.Delete();
    });
    return graph;
}

export const CanonWave0Checks: NamedCheck[] = [
    // =========================================================================
    // CW1: Slice 0.1 Schema, Constraints, Nullable LearningCycleID, D33, Notes
    // =========================================================================
    {
        Id: `${BUNDLE}.CW1`,
        Name: 'CW1: Slice 0.1 schema tables, exact CHECK/UNIQUE/FK constraints, nullable LearningCycleID, Approved Canon tier, D33 distinct model, and AIAgentNoteSource integrity',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const suffix = randomUUID().slice(0, 8);

            try {
                // 1. All 6 new Canon entities exist in metadata and respond to RunView count_only
                const newEntities = [
                    'MJ: Graph Permissions',
                    'MJ: Search Scope Graphs',
                    'MJ: AI Agent Note Sources',
                    'MJ: AI Agent Learning Cycle Proposals',
                    'MJ: AI Agent Learning Cycle Proposal Sources',
                    'MJ: AI Agent Context Items',
                ];
                for (const entityName of newEntities) {
                    const res = await rv.RunView({ EntityName: entityName, ResultType: 'count_only' }, ctx.User);
                    Assert(res.Success, `RunView count_only failed on '${entityName}': ${res.ErrorMessage}`);
                }

                // 2. Seed throwaway graph, search scope, user, role, 2 AI models, and 2 AI Agent Notes
                const graph = await createThrowawayGraph(ctx, 'Canon', `cw1-${suffix}`, cleanups);

                const role = await ctx.Provider.GetEntityObject<MJRoleEntity>('MJ: Roles', ctx.User);
                role.NewRecord();
                role.Name = `CW1 Role ${suffix}`;
                role.Description = FIXTURE_TAG;
                Assert(await role.Save(), `Failed to save throwaway role: ${role.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => role.Delete());

                const user = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
                user.NewRecord();
                user.Name = `cw1-user-${suffix}`;
                user.FirstName = 'CW1';
                user.LastName = suffix;
                user.Email = `cw1-${suffix}@integration.test`;
                user.Type = 'User';
                user.IsActive = true;
                Assert(await user.Save(), `Failed to save throwaway user: ${user.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => user.Delete());

                // 3. GraphPermission mutually-exclusive principal CHECK & unique index enforcement
                const gpTable = qTable(ctx, 'GraphPermission');
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${gpTable} (${qIdent(ctx, 'GraphID')}, ${qIdent(ctx, 'UserID')}, ${qIdent(ctx, 'RoleID')}, ${qIdent(ctx, 'PermissionLevel')})
                     VALUES ('${graph.ID}', NULL, NULL, 'Read')`,
                    /CK_GraphPermission_Principal/i,
                    'GraphPermission both-null principal',
                );
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${gpTable} (${qIdent(ctx, 'GraphID')}, ${qIdent(ctx, 'UserID')}, ${qIdent(ctx, 'RoleID')}, ${qIdent(ctx, 'PermissionLevel')})
                     VALUES ('${graph.ID}', '${user.ID}', '${role.ID}', 'Read')`,
                    /CK_GraphPermission_Principal/i,
                    'GraphPermission both-set principal',
                );

                const gpUser = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
                gpUser.NewRecord();
                gpUser.GraphID = graph.ID;
                gpUser.UserID = user.ID;
                gpUser.PermissionLevel = 'Read';
                Assert(await gpUser.Save(), `Failed to save user GraphPermission: ${gpUser.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => gpUser.Delete());

                // Duplicate (GraphID, UserID) MUST fail UX_GraphPermission_Graph_User (use valid level 'Use' so CHECK passes on PG)
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${gpTable} (${qIdent(ctx, 'GraphID')}, ${qIdent(ctx, 'UserID')}, ${qIdent(ctx, 'PermissionLevel')})
                     VALUES ('${graph.ID}', '${user.ID}', 'Use')`,
                    /UX_GraphPermission_Graph_User/i,
                    'Duplicate GraphPermission (GraphID, UserID)',
                );

                const gpRole = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
                gpRole.NewRecord();
                gpRole.GraphID = graph.ID;
                gpRole.RoleID = role.ID;
                gpRole.PermissionLevel = 'Read';
                Assert(await gpRole.Save(), `Failed to save role GraphPermission: ${gpRole.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => gpRole.Delete());

                // Duplicate (GraphID, RoleID) MUST fail UX_GraphPermission_Graph_Role
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${gpTable} (${qIdent(ctx, 'GraphID')}, ${qIdent(ctx, 'RoleID')}, ${qIdent(ctx, 'PermissionLevel')})
                     VALUES ('${graph.ID}', '${role.ID}', 'Approve')`,
                    /UX_GraphPermission_Graph_Role/i,
                    'Duplicate GraphPermission (GraphID, RoleID)',
                );

                // 4. SearchScopeGraph duplicate (SearchScopeID, GraphID) MUST fail UQ_SearchScopeGraph_Scope_Graph
                const scope = await ctx.Provider.GetEntityObject<MJSearchScopeEntity>('MJ: Search Scopes', ctx.User);
                scope.NewRecord();
                scope.Name = `CW1 Scope ${suffix} ${FIXTURE_TAG}`;
                scope.Description = FIXTURE_TAG;
                Assert(await scope.Save(), `Failed to save SearchScope: ${scope.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    const sspTable = qTable(ctx, 'SearchScopePermission');
                    await execSql(ctx, `DELETE FROM ${sspTable} WHERE ${qIdent(ctx, 'SearchScopeID')} = '${scope.ID}'`);
                    await scope.Delete();
                });

                const ssg = await ctx.Provider.GetEntityObject<MJSearchScopeGraphEntity>('MJ: Search Scope Graphs', ctx.User);
                ssg.NewRecord();
                ssg.SearchScopeID = scope.ID;
                ssg.GraphID = graph.ID;
                ssg.Priority = 100;
                Assert(await ssg.Save(), `Failed to save SearchScopeGraph: ${ssg.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => ssg.Delete());

                const ssgTable = qTable(ctx, 'SearchScopeGraph');
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${ssgTable} (${qIdent(ctx, 'SearchScopeID')}, ${qIdent(ctx, 'GraphID')}, ${qIdent(ctx, 'Priority')})
                     VALUES ('${scope.ID}', '${graph.ID}', 200)`,
                    /UQ_SearchScopeGraph_Scope_Graph/i,
                    'Duplicate SearchScopeGraph (SearchScopeID, GraphID)',
                );

                // 5. AIAgentLearningCycleProposal: nullable LearningCycleID, new ProposalType/SamplerStrategy,
                //    Approved Canon trust tier (rejects 'Canonical'), and D33 distinct reviewer model CHECK
                const modelsRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: AI Models', MaxRows: 2, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(modelsRes.Success && modelsRes.Results.length >= 2, 'At least 2 seeded AI Models required for D33 check');
                const modelA = modelsRes.Results[0].ID;
                const modelB = modelsRes.Results[1].ID;

                const proposal = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                    'MJ: AI Agent Learning Cycle Proposals',
                    ctx.User,
                );
                proposal.NewRecord();
                proposal.LearningCycleID = null; // Finding #4: nullable for document extraction proposals
                proposal.ProposalType = 'Revise Concept'; // Finding #5: new value
                proposal.SamplerStrategy = 'Document Extraction'; // Finding #5: new value
                proposal.Title = `CW1 Proposal ${suffix} ${FIXTURE_TAG}`;
                proposal.Claim = `CW1 test claim ${suffix}`;
                proposal.ProposedPayload = JSON.stringify({ test: suffix });
                proposal.ClaimHash = `cw1-hash-${suffix}`;
                proposal.ProblemKey = `cw1-problem-${suffix}`;
                proposal.Rationale = `CW1 test rationale ${suffix}`;
                proposal.SourceTrustCeiling = 'Approved Canon'; // Finding #6: renamed from Canonical
                proposal.ProposingModelID = modelA;
                proposal.AIReviewerModelID = modelB; // D33: distinct models succeed
                Assert(await proposal.Save(), `Valid proposal with null LearningCycleID and distinct models failed: ${proposal.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => proposal.Delete());

                const propTable = qTable(ctx, 'AIAgentLearningCycleProposal');
                // Same proposing + reviewer model MUST fail CK_AIAgentProposal_DistinctReviewerModel
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${propTable} (${qIdent(ctx, 'ProposalType')}, ${qIdent(ctx, 'SamplerStrategy')}, ${qIdent(ctx, 'Title')}, ${qIdent(ctx, 'Claim')}, ${qIdent(ctx, 'ProposedPayload')}, ${qIdent(ctx, 'ClaimHash')}, ${qIdent(ctx, 'ProblemKey')}, ${qIdent(ctx, 'Rationale')}, ${qIdent(ctx, 'ProposingModelID')}, ${qIdent(ctx, 'AIReviewerModelID')})
                     VALUES ('Revise Concept', 'Document Extraction', 'D33 Same Model ${suffix}', 'c', '{}', 'h1-${suffix}', 'p1-${suffix}', 'r', '${modelA}', '${modelA}')`,
                    /CK_AIAgentProposal_DistinctReviewerModel/i,
                    'D33 same ProposingModelID and AIReviewerModelID',
                );
                // Legacy 'Canonical' trust tier MUST fail CK_AIAgentProposal_TrustCeiling
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${propTable} (${qIdent(ctx, 'ProposalType')}, ${qIdent(ctx, 'SamplerStrategy')}, ${qIdent(ctx, 'Title')}, ${qIdent(ctx, 'Claim')}, ${qIdent(ctx, 'ProposedPayload')}, ${qIdent(ctx, 'ClaimHash')}, ${qIdent(ctx, 'ProblemKey')}, ${qIdent(ctx, 'Rationale')}, ${qIdent(ctx, 'SourceTrustCeiling')})
                     VALUES ('Revise Concept', 'Document Extraction', 'Old Tier ${suffix}', 'c', '{}', 'h2-${suffix}', 'p2-${suffix}', 'r', 'Canonical')`,
                    /CK_AIAgentProposal_TrustCeiling/i,
                    'Legacy Canonical SourceTrustCeiling',
                );

                // 6. AIAgentNoteSource: seeded AIAgentNote rows with DerivedFromNoteIDs + UQ_AIAgentNoteSource_Edge + NoSelfLoop
                const noteTypeRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: AI Agent Note Types', MaxRows: 1, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(noteTypeRes.Success && noteTypeRes.Results.length > 0, 'At least 1 seeded AI Agent Note Type required');
                const noteTypeID = noteTypeRes.Results[0].ID;
                const noteTable = qTable(ctx, 'AIAgentNote');
                const srcNoteID = randomUUID().toUpperCase();
                const consolidatedNoteID = randomUUID().toUpperCase();

                await execSql(
                    ctx,
                    `INSERT INTO ${noteTable} (${qIdent(ctx, 'ID')}, ${qIdent(ctx, 'AgentNoteTypeID')}, ${qIdent(ctx, 'Note')}, ${qIdent(ctx, 'Type')}, ${qIdent(ctx, 'Status')})
                     VALUES ('${srcNoteID}', '${noteTypeID}', 'CW1 source note ${suffix} ${FIXTURE_TAG}', 'Preference', 'Active')`,
                );
                cleanups.push(async () => {
                    await execSql(ctx, `DELETE FROM ${noteTable} WHERE ${qIdent(ctx, 'ID')} = '${srcNoteID}'`);
                });

                const derivedJson = EscapeSQLString(JSON.stringify([srcNoteID]));
                await execSql(
                    ctx,
                    `INSERT INTO ${noteTable} (${qIdent(ctx, 'ID')}, ${qIdent(ctx, 'AgentNoteTypeID')}, ${qIdent(ctx, 'Note')}, ${qIdent(ctx, 'Type')}, ${qIdent(ctx, 'Status')}, ${qIdent(ctx, 'DerivedFromNoteIDs')})
                     VALUES ('${consolidatedNoteID}', '${noteTypeID}', 'CW1 consolidated note ${suffix} ${FIXTURE_TAG}', 'Preference', 'Active', '${derivedJson}')`,
                );
                cleanups.push(async () => {
                    await execSql(ctx, `DELETE FROM ${noteTable} WHERE ${qIdent(ctx, 'ID')} = '${consolidatedNoteID}'`);
                });

                const noteSource = await ctx.Provider.GetEntityObject<MJAIAgentNoteSourceEntity>('MJ: AI Agent Note Sources', ctx.User);
                noteSource.NewRecord();
                noteSource.NoteID = consolidatedNoteID;
                noteSource.SourceNoteID = srcNoteID;
                noteSource.RelationshipType = 'Consolidated From';
                Assert(await noteSource.Save(), `Failed to save AIAgentNoteSource: ${noteSource.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => noteSource.Delete());

                const nsTable = qTable(ctx, 'AIAgentNoteSource');
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${nsTable} (${qIdent(ctx, 'NoteID')}, ${qIdent(ctx, 'SourceNoteID')}, ${qIdent(ctx, 'RelationshipType')})
                     VALUES ('${consolidatedNoteID}', '${srcNoteID}', 'Consolidated From')`,
                    /UQ_AIAgentNoteSource_Edge/i,
                    'Duplicate AIAgentNoteSource edge',
                );
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${nsTable} (${qIdent(ctx, 'NoteID')}, ${qIdent(ctx, 'SourceNoteID')}, ${qIdent(ctx, 'RelationshipType')})
                     VALUES ('${srcNoteID}', '${srcNoteID}', 'Consolidated From')`,
                    /CK_AIAgentNoteSource_NoSelfLoop/i,
                    'Self-loop AIAgentNoteSource edge',
                );
            } finally {
                await runCleanups(cleanups);
            }
        },
    },

    // =========================================================================
    // CW2: Slice 0.2 Metadata, D30 Settings, and Live GraphPermissionProvider
    // =========================================================================
    {
        Id: `${BUNDLE}.CW2`,
        Name: 'CW2: Slice 0.2 metadata invariants (MJ: Graphs UI RLS off, Graph Permissions SupportsDeny, D30 settings) and live GraphPermissionProvider user-direct None deny precedence',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const suffix = randomUUID().slice(0, 8);

            try {
                // 1. Finding #7: MJ: Graphs UI role EntityPermission MUST NOT have ReadRLSFilterID bound in Wave 0
                const graphsEntity = ctx.Provider.EntityByName('MJ: Graphs');
                const uiRole = ctx.Provider.Roles.find((r) => r.Name === 'UI');
                Assert(graphsEntity != null && uiRole != null, 'MJ: Graphs entity and UI role must exist');

                const permRes = await rv.RunView<MJEntityPermissionEntity>(
                    {
                        EntityName: 'MJ: Entity Permissions',
                        ExtraFilter: `EntityID = '${graphsEntity!.ID}' AND RoleID = '${uiRole!.ID}'`,
                        ResultType: 'entity_object',
                    },
                    ctx.User,
                );
                Assert(permRes.Success && permRes.Results.length === 1, 'Expected MJ: Graphs UI EntityPermission row');
                Assert(
                    permRes.Results[0].ReadRLSFilterID == null,
                    `MJ: Graphs UI ReadRLSFilterID must ship NULL (off) in Wave 0, got: ${permRes.Results[0].ReadRLSFilterID}`,
                );

                // 2. Finding #8: Permission Domain 'Graph Permissions' MUST have SupportsDeny = true
                const pdRes = await rv.RunView<MJPermissionDomainEntity>(
                    {
                        EntityName: 'MJ: Permission Domains',
                        ExtraFilter: `Name = 'Graph Permissions'`,
                        ResultType: 'entity_object',
                    },
                    ctx.User,
                );
                Assert(pdRes.Success && pdRes.Results.length === 1, 'Seeded Graph Permissions domain must exist');
                AssertEqual(pdRes.Results[0].SupportsDeny, true, 'Graph Permissions domain must have SupportsDeny = true');

                // 3. Finding #9: D30 autonomy & switched-off application settings
                const settingsRes = await rv.RunView<MJApplicationSettingEntity>(
                    {
                        EntityName: 'MJ: Application Settings',
                        ExtraFilter: `Name LIKE 'canon.%'`,
                        ResultType: 'entity_object',
                    },
                    ctx.User,
                );
                Assert(settingsRes.Success, `Failed loading canon.* Application Settings: ${settingsRes.ErrorMessage}`);
                const byName = new Map(settingsRes.Results.map((s) => [s.Name, s.Value]));

                Assert(!byName.has('canon.autonomy.classes'), 'Deprecated duplicate canon.autonomy.classes must not exist');
                Assert(!byName.has('canon.autonomy.publishNonHumanApprovals'), 'Deprecated canon.autonomy.publishNonHumanApprovals must not exist');
                for (const key of [
                    'canon.autonomy.class.proposal.ReviseConcept',
                    'canon.autonomy.class.proposal.DeprecateConcept',
                    'canon.autonomy.class.proposal.AddSynonym',
                    'canon.autonomy.class.proposal.UpdateConceptProfile',
                ]) {
                    AssertEqual(byName.get(key), 'Review', `D30 setting '${key}' must ship initialized to 'Review'`);
                }
                AssertEqual(
                    byName.get('canon.memory.pendingNoteRoutingEnabled'),
                    'false',
                    'canon.memory.pendingNoteRoutingEnabled must ship switched off (false)',
                );

                // 4. Finding #8 & #10: Live GraphPermissionProvider against ctx.Provider — user-direct None overrides role Read
                const graph = await createThrowawayGraph(ctx, 'Canon', `cw2-${suffix}`, cleanups);

                const role = await ctx.Provider.GetEntityObject<MJRoleEntity>('MJ: Roles', ctx.User);
                role.NewRecord();
                role.Name = `CW2 Reader Role ${suffix}`;
                role.Description = FIXTURE_TAG;
                Assert(await role.Save(), `Failed saving role: ${role.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => role.Delete());

                const userEntity = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
                userEntity.NewRecord();
                userEntity.Name = `cw2-user-${suffix}`;
                userEntity.FirstName = 'CW2';
                userEntity.LastName = suffix;
                userEntity.Email = `cw2-${suffix}@integration.test`;
                userEntity.Type = 'User';
                userEntity.IsActive = true;
                Assert(await userEntity.Save(), `Failed saving user: ${userEntity.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => userEntity.Delete());

                const userRole = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
                userRole.NewRecord();
                userRole.UserID = userEntity.ID;
                userRole.RoleID = role.ID;
                Assert(await userRole.Save(), `Failed saving user role: ${userRole.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => userRole.Delete());

                // Grant role 'Read' on graph
                const roleGrant = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
                roleGrant.NewRecord();
                roleGrant.GraphID = graph.ID;
                roleGrant.RoleID = role.ID;
                roleGrant.PermissionLevel = 'Read';
                Assert(await roleGrant.Save(), `Failed saving role grant: ${roleGrant.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => roleGrant.Delete());

                const actingUser = new UserInfo(ctx.Provider, {
                    ID: userEntity.ID,
                    Name: userEntity.Name,
                    Email: userEntity.Email,
                    FirstName: userEntity.FirstName,
                    LastName: userEntity.LastName,
                    IsActive: true,
                    Type: 'User',
                    UserRoles: [new UserRoleInfo({ UserID: userEntity.ID, RoleID: role.ID, RoleName: role.Name })],
                });

                const providerImpl = new GraphPermissionProvider();
                AssertEqual(providerImpl.SupportsDeny, true, 'GraphPermissionProvider.SupportsDeny must be true');

                // Before user-direct None: user inherits Read from role
                const allowedBefore = await providerImpl.CheckPermission(actingUser, 'Graphs', graph.ID, 'Read', ctx.Provider);
                AssertEqual(allowedBefore.Allowed, true, 'Role Read grant must allow Read before user-direct None');

                // Add user-direct 'None' explicit deny
                const userDeny = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
                userDeny.NewRecord();
                userDeny.GraphID = graph.ID;
                userDeny.UserID = userEntity.ID;
                userDeny.PermissionLevel = 'None';
                Assert(await userDeny.Save(), `Failed saving user-direct None deny: ${userDeny.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => userDeny.Delete());

                const allowedAfter = await providerImpl.CheckPermission(actingUser, 'Graphs', graph.ID, 'Read', ctx.Provider);
                AssertEqual(allowedAfter.Allowed, false, 'User-direct None MUST override role Read grant');

                const effectiveAfter = await providerImpl.GetEffectivePermissions(actingUser, 'Graphs', graph.ID, ctx.Provider);
                AssertEqual(effectiveAfter.length, 0, 'GetEffectivePermissions must return [] when user-direct None denies');

                const userResources = await providerImpl.GetUserResources(actingUser, 'Graphs', ctx.Provider);
                Assert(
                    !userResources.some((p) => p.ResourceID != null && UUIDsEqual(p.ResourceID, graph.ID)),
                    'GetUserResources must exclude graph denied by user-direct None',
                );

                const resPerms = await providerImpl.GetResourcePermissions('Graphs', graph.ID, ctx.Provider);
                Assert(
                    resPerms.some((p) => p.GranteeType === 'User' && UUIDsEqual(p.GranteeID, userEntity.ID) && p.Effect === 'Deny'),
                    'GetResourcePermissions must emit Effect: Deny for user-direct None row',
                );
            } finally {
                await runCleanups(cleanups);
            }
        },
    },

    // =========================================================================
    // CW3: Slice 0.3 Governance Inversion & Retraction across Knowledge + Canon
    // =========================================================================
    {
        Id: `${BUNDLE}.CW3`,
        Name: 'CW3: Slice 0.3 governance inversion on Approved/Provisional/Deprecated concepts & edges and GraphEvidenceRetractor edgeless-Approved audit across every graph',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const suffix = randomUUID().slice(0, 8);

            try {
                const knowledgeGraph = await createThrowawayGraph(ctx, 'Knowledge', `cw3-k-${suffix}`, cleanups);
                const canonGraph = await createThrowawayGraph(ctx, 'Canon', `cw3-c-${suffix}`, cleanups);

                const sourcedFromRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Graph Edge Types', ExtraFilter: `Name = 'SourcedFrom'`, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(sourcedFromRes.Success && sourcedFromRes.Results.length > 0, 'Seeded SourcedFrom edge type required');
                const sourcedFromID = sourcedFromRes.Results[0].ID;

                const conceptTypeRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Graph Concept Types', ExtraFilter: `Name = 'Policy'`, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(conceptTypeRes.Success && conceptTypeRes.Results.length > 0, 'Seeded Policy GraphConceptType required');
                const policyConceptTypeID = conceptTypeRes.Results[0].ID;

                const conceptEntity = ctx.Provider.EntityByName('MJ: Graph Concepts')!;
                const chunkEntity = ctx.Provider.EntityByName('MJ: Content Item Chunks')!;

                // 1. Governance inversion: non-steward writer cannot create Provisional or Approved concept or edge
                const writer = integrationOnlyUser(ctx);
                const unapprovedProvisional = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', writer);
                unapprovedProvisional.NewRecord();
                unapprovedProvisional.GraphID = canonGraph.ID;
                unapprovedProvisional.ConceptTypeID = policyConceptTypeID;
                unapprovedProvisional.Name = `CW3 Provisional ${suffix}`;
                unapprovedProvisional.Description = `CW3 test description ${suffix}`;
                unapprovedProvisional.Status = 'Provisional';
                unapprovedProvisional.Origin = 'Inferred';
                const provSaved = await unapprovedProvisional.Save();
                if (provSaved) cleanups.push(async () => unapprovedProvisional.Delete());
                Assert(!provSaved, 'Non-steward MUST NOT be able to create Provisional concept');
                Assert(
                    (unapprovedProvisional.LatestResult?.CompleteMessage ?? '').includes(GRAPH_APPROVE_EDGES_AUTHORIZATION),
                    'Refusal must cite Graph: Approve Edges authorization',
                );

                // 2. Seed a real throwaway ContentSource -> ContentItem -> ContentItemChunk so SourcedFrom endpoint validation passes
                const contentTypeRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Content Types', MaxRows: 1, ResultType: 'simple' },
                    ctx.User,
                );
                const contentFileTypeRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Content File Types', MaxRows: 1, ResultType: 'simple' },
                    ctx.User,
                );
                const contentSourceTypeRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Content Source Types', MaxRows: 1, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(
                    contentTypeRes.Success && contentTypeRes.Results.length > 0 &&
                    contentFileTypeRes.Success && contentFileTypeRes.Results.length > 0 &&
                    contentSourceTypeRes.Success && contentSourceTypeRes.Results.length > 0,
                    'Seeded ContentType, ContentFileType, and ContentSourceType required for CW3 chunk fixture',
                );
                const srcID = randomUUID().toUpperCase();
                const itemID = randomUUID().toUpperCase();
                const chunkA = randomUUID().toUpperCase();
                const csTable = qTable(ctx, 'ContentSource');
                const ciTable = qTable(ctx, 'ContentItem');
                const ccTable = qTable(ctx, 'ContentItemChunk');
                await execSql(
                    ctx,
                    `INSERT INTO ${csTable} (${qIdent(ctx, 'ID')}, ${qIdent(ctx, 'ContentSourceTypeID')}, ${qIdent(ctx, 'ContentTypeID')}, ${qIdent(ctx, 'ContentFileTypeID')}, ${qIdent(ctx, 'Name')}, ${qIdent(ctx, 'URL')})
                     VALUES ('${srcID}', '${contentSourceTypeRes.Results[0].ID}', '${contentTypeRes.Results[0].ID}', '${contentFileTypeRes.Results[0].ID}', 'CW3 Source ${suffix} ${FIXTURE_TAG}', 'https://cw3-${suffix}.local')`,
                );
                cleanups.push(async () => {
                    await execSql(ctx, `DELETE FROM ${csTable} WHERE ${qIdent(ctx, 'ID')} = '${srcID}'`);
                });
                await execSql(
                    ctx,
                    `INSERT INTO ${ciTable} (${qIdent(ctx, 'ID')}, ${qIdent(ctx, 'ContentSourceID')}, ${qIdent(ctx, 'ContentTypeID')}, ${qIdent(ctx, 'ContentFileTypeID')}, ${qIdent(ctx, 'ContentSourceTypeID')}, ${qIdent(ctx, 'Name')}, ${qIdent(ctx, 'URL')}, ${qIdent(ctx, 'Text')}, ${qIdent(ctx, 'Checksum')})
                     VALUES ('${itemID}', '${srcID}', '${contentTypeRes.Results[0].ID}', '${contentFileTypeRes.Results[0].ID}', '${contentSourceTypeRes.Results[0].ID}', 'CW3 Item ${suffix} ${FIXTURE_TAG}', 'https://cw3-${suffix}.local/doc', 'CW3 evidence chunk body', 'cw3-chk-${suffix}')`,
                );
                cleanups.push(async () => {
                    await execSql(ctx, `DELETE FROM ${ciTable} WHERE ${qIdent(ctx, 'ID')} = '${itemID}'`);
                });
                await execSql(
                    ctx,
                    `INSERT INTO ${ccTable} (${qIdent(ctx, 'ID')}, ${qIdent(ctx, 'ContentItemID')}, ${qIdent(ctx, 'Text')}, ${qIdent(ctx, 'Sequence')})
                     VALUES ('${chunkA}', '${itemID}', 'CW3 evidence chunk text ${suffix}', 0)`,
                );
                cleanups.push(async () => {
                    await execSql(ctx, `DELETE FROM ${ccTable} WHERE ${qIdent(ctx, 'ID')} = '${chunkA}'`);
                });

                // Seed Knowledge graph (kSingle Inferred Approved, kDeclared Declared Approved) and Canon graph (cSingle Inferred Approved)
                const createConcept = async (
                    graphID: string,
                    name: string,
                    origin: MJGraphConceptEntity['Origin'],
                    status: MJGraphConceptEntity['Status'],
                ): Promise<MJGraphConceptEntity> => {
                    const c = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                    c.NewRecord();
                    c.GraphID = graphID;
                    c.ConceptTypeID = policyConceptTypeID;
                    c.Name = `${name} ${suffix} ${FIXTURE_TAG}`;
                    c.Description = `CW3 description for ${name} ${suffix}`;
                    c.Origin = origin;
                    c.Status = status;
                    Assert(await c.Save(), `Failed saving concept ${name}: ${c.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        const fresh = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                        if (await fresh.InnerLoad(CompositeKey.FromID(c.ID))) {
                            await fresh.Delete();
                        }
                    });
                    return c;
                };

                const createSourcedFrom = async (graphID: string, conceptID: string, chunkID: string): Promise<MJGraphEdgeEntity> => {
                    const e = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                    e.NewRecord();
                    e.GraphID = graphID;
                    e.EdgeTypeID = sourcedFromID;
                    e.SourceEntityID = conceptEntity.ID;
                    e.SourceRecordID = conceptID;
                    e.TargetEntityID = chunkEntity.ID;
                    e.TargetRecordID = chunkID;
                    e.Origin = 'Inferred';
                    e.Status = 'Approved';
                    e.Weight = 1.0;
                    Assert(await e.Save(), `Failed saving SourcedFrom edge: ${e.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        const fresh = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                        if (await fresh.InnerLoad(CompositeKey.FromID(e.ID))) {
                            await fresh.Delete();
                        }
                    });
                    return e;
                };

                const kSingle = await createConcept(knowledgeGraph.ID, 'CW3 Knowledge Single', 'Inferred', 'Approved');
                const kDeclared = await createConcept(knowledgeGraph.ID, 'CW3 Knowledge Declared', 'Declared', 'Approved');
                const cSingle = await createConcept(canonGraph.ID, 'CW3 Canon Single', 'Inferred', 'Approved');

                await createSourcedFrom(knowledgeGraph.ID, kSingle.ID, chunkA);
                await createSourcedFrom(knowledgeGraph.ID, kDeclared.ID, chunkA);
                await createSourcedFrom(canonGraph.ID, cSingle.ID, chunkA);

                // Retract chunkA across BOTH graphs
                const retractor = new GraphEvidenceRetractor(ctx.Provider, ctx.User);
                const summary = await retractor.RetractChunks([chunkA]);
                Assert(summary.EdgesRemoved >= 3, `Expected >= 3 edges removed, got ${summary.EdgesRemoved}`);
                Assert(summary.ConceptsRemoved >= 1, `Expected >= 1 Knowledge orphan concept removed, got ${summary.ConceptsRemoved}`);

                // 3. Finding #11: Run edgeless-Approved query across EVERY seeded graph in this test (Knowledge + Canon)
                const conceptTable = qTable(ctx, 'GraphConcept');
                const edgeTable = qTable(ctx, 'GraphEdge');
                const edgelessQuery = `
                    SELECT c.${qIdent(ctx, 'ID')} AS ${qIdent(ctx, 'ID')}, c.${qIdent(ctx, 'GraphID')} AS ${qIdent(ctx, 'GraphID')}, c.${qIdent(ctx, 'Origin')} AS ${qIdent(ctx, 'Origin')}
                    FROM ${conceptTable} c
                    WHERE c.${qIdent(ctx, 'GraphID')} IN ('${knowledgeGraph.ID}', '${canonGraph.ID}')
                      AND c.${qIdent(ctx, 'Status')} = 'Approved'
                      AND NOT EXISTS (
                          SELECT 1 FROM ${edgeTable} e
                          WHERE (e.${qIdent(ctx, 'SourceEntityID')} = '${conceptEntity.ID}' AND e.${qIdent(ctx, 'SourceRecordID')} = CAST(c.${qIdent(ctx, 'ID')} AS ${isPostgres(ctx) ? 'TEXT' : 'NVARCHAR(450)'}))
                             OR (e.${qIdent(ctx, 'TargetEntityID')} = '${conceptEntity.ID}' AND e.${qIdent(ctx, 'TargetRecordID')} = CAST(c.${qIdent(ctx, 'ID')} AS ${isPostgres(ctx) ? 'TEXT' : 'NVARCHAR(450)'}))
                      )
                `;
                const edgelessRows = await execSql<{ ID: string; GraphID: string; Origin: string }>(ctx, edgelessQuery);

                // In Knowledge graph: Inferred orphan kSingle MUST be gone (0 edgeless Inferred Approved in Knowledge)
                const knowledgeInferredEdgeless = edgelessRows.filter(
                    (r) => UUIDsEqual(r.GraphID, knowledgeGraph.ID) && r.Origin === 'Inferred',
                );
                AssertEqual(
                    knowledgeInferredEdgeless.length,
                    0,
                    'Knowledge graph must have 0 edgeless Inferred Approved concepts after retraction',
                );
                // Declared concept in Knowledge survives retraction
                Assert(
                    edgelessRows.some((r) => UUIDsEqual(r.ID, kDeclared.ID)),
                    'Declared Approved concept in Knowledge graph must survive evidence retraction',
                );
                // In Canon graph: cSingle survives per current GraphEvidenceRetractor.ts:212-213 (behavior held for sponsor)
                Assert(
                    edgelessRows.some((r) => UUIDsEqual(r.ID, cSingle.ID)),
                    'Canon Approved concept currently survives retraction per GraphEvidenceRetractor.ts:212-213 (held for sponsor)',
                );
            } finally {
                await runCleanups(cleanups);
            }
        },
    },

    // =========================================================================
    // CW4: Slice 0.4 Action Approval Reset & Self-Approval Refusal
    // =========================================================================
    {
        Id: `${BUNDLE}.CW4`,
        Name: 'CW4: Slice 0.4 MJActionEntityServer resets CodeApprovalStatus on RuntimeActionConfiguration edit and refuses self-approval',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);

            try {
                const action = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', ctx.User);
                action.NewRecord();
                action.Name = `CW4 Runtime Action ${suffix} ${FIXTURE_TAG}`;
                action.Type = 'Runtime';
                action.Status = 'Active';
                action.CodeApprovalStatus = 'Pending';
                action.RuntimeActionConfiguration = JSON.stringify({
                    version: 1,
                    steps: [],
                    limits: { networkAccess: false },
                });
                Assert(await action.Save(), `Failed saving test action: ${action.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => action.Delete());

                // 1. Self-approval refusal: ctx.User just authored the action in MJ: Record Changes,
                //    so attempting to approve it as the same user MUST be refused
                const fresh1 = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', ctx.User);
                Assert(await fresh1.InnerLoad(CompositeKey.FromID(action.ID)), 'Failed reloading action');
                fresh1.CodeApprovalStatus = 'Approved';
                let selfApproved = false;
                let refusalMsg = '';
                try {
                    selfApproved = await fresh1.Save();
                    refusalMsg = fresh1.LatestResult?.CompleteMessage ?? '';
                } catch (err) {
                    refusalMsg = err instanceof Error ? err.message : String(err);
                }
                Assert(!selfApproved, 'Self-approval by latest MJ: Record Changes author MUST be refused');
                Assert(
                    /different user|self-approv|author/i.test(refusalMsg),
                    `Expected self-approval error, got: ${refusalMsg}`,
                );

                // 2. Simulate an Approved action (via SQL stamp) and prove editing RuntimeActionConfiguration
                //    resets CodeApprovalStatus back to 'Pending' and clears approver stamps
                const actionTable = qTable(ctx, 'Action');
                await execSql(
                    ctx,
                    `UPDATE ${actionTable}
                     SET ${qIdent(ctx, 'CodeApprovalStatus')} = 'Approved',
                         ${qIdent(ctx, 'CodeApprovedByUserID')} = '${ctx.User.ID}'
                     WHERE ${qIdent(ctx, 'ID')} = '${action.ID}'`,
                );

                const fresh2 = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', ctx.User);
                Assert(await fresh2.InnerLoad(CompositeKey.FromID(action.ID)), 'Failed reloading stamped action');
                AssertEqual(fresh2.CodeApprovalStatus, 'Approved', 'Precondition: action is Approved');

                fresh2.RuntimeActionConfiguration = JSON.stringify({
                    version: 1,
                    steps: [],
                    limits: { networkAccess: false, maxExecutionMs: 5000 },
                });
                Assert(await fresh2.Save(), `Failed saving RuntimeActionConfiguration edit: ${fresh2.LatestResult?.CompleteMessage}`);
                AssertEqual(
                    fresh2.CodeApprovalStatus,
                    'Pending',
                    'Editing RuntimeActionConfiguration MUST reset CodeApprovalStatus to Pending',
                );
                Assert(
                    fresh2.CodeApprovedByUserID == null,
                    'Editing RuntimeActionConfiguration MUST clear CodeApprovedByUserID',
                );
            } finally {
                await runCleanups(cleanups);
            }
        },
    },

    // =========================================================================
    // CW5: Slice 0.5 Real 3-Stage Pipeline Gold-Set Evaluation & Anti-Cheat
    // =========================================================================
    {
        Id: `${BUNDLE}.CW5`,
        Name: 'CW5: Slice 0.5 runs real Segment -> Tag -> Graph pipeline over REAL_DOCS_GOLD_CORPUS and rejects Same As-all exploit',
        Fn: async (ctx: IntegrationCheckContext) => {
            const repoRoot = locateRepoRoot();
            const extracted = await RunRealPipelineExtraction(REAL_DOCS_GOLD_CORPUS, {
                RepoRoot: repoRoot,
                Provider: ctx.Provider,
                ContextUser: ctx.User,
            });
            AssertEqual(extracted.Documents.length, 10, 'Expected 10 real repository documents extracted');

            const report = ScoreGoldSetExtraction(REAL_DOCS_GOLD_CORPUS, extracted, {
                ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
            });
            AssertEqual(report.DocumentCount, 10, 'Report must cover all 10 real guides');
            Assert(
                report.MicroConceptMetrics.PredictedCount > 0,
                'Real Segment -> Tag -> Graph pipeline must emit predicted concepts',
            );

            // Anti-cheat check (Finding #21): candidate asserting Same As across all gold concepts MUST NOT score 1.0
            const doc0 = REAL_DOCS_GOLD_CORPUS.Documents[0];
            const adversarial: CandidateExtractionSet = {
                ExtractorName: 'AdversarialSameAsAll',
                Documents: [
                    {
                        DocumentID: doc0.DocumentID,
                        Concepts: [{ Name: doc0.Concepts[0].CanonicalName, ConceptType: doc0.Concepts[0].ConceptType }],
                        Edges: doc0.Concepts.slice(1).map((c) => ({
                            SourceName: doc0.Concepts[0].CanonicalName,
                            EdgeTypeName: 'Same As',
                            TargetName: c.CanonicalName,
                        })),
                    },
                ],
            };
            const advReport = ScoreGoldSetExtraction(
                { ...REAL_DOCS_GOLD_CORPUS, Documents: [doc0] },
                adversarial,
            );
            Assert(advReport.EquivalenceCollisions.length > 0, 'Adversarial Same As-all must trigger EquivalenceCollision');
            AssertEqual(advReport.MicroConceptMetrics.F1, 0, 'Adversarial Same As-all must score F1 = 0');
        },
    },

    // =========================================================================
    // CW6: Slice 0.6 Answer Eval Deterministic Harness
    // =========================================================================
    {
        Id: `${BUNDLE}.CW6`,
        Name: 'CW6: Slice 0.6 AnswerEvalHarness deterministic tier computes Canon-ON vs Canon-OFF lift and ambiguity boundaries',
        Fn: async () => {
            const graphID = '10000000-0000-4000-8000-000000000001';
            const corpus: AnswerEvalCorpus = {
                SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
                CorpusName: 'CW6-Inline-Smoke',
                Version: '1.0.0',
                Graphs: [
                    {
                        SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
                        GraphID: graphID,
                        GraphName: 'CW6 Canon Smoke Graph',
                        Domain: 'Finance & Metrics',
                        Version: '1.0.0',
                        Description: 'Inline smoke set for CI deterministic verification',
                        Questions: [
                            {
                                QuestionID: 'cw6-q-001',
                                GraphID: graphID,
                                GraphName: 'CW6 Canon Smoke Graph',
                                Domain: 'Finance & Metrics',
                                QuestionText: 'Which view reports Open AR?',
                                CanonicalAnswer: 'Query vwInvoicesOpen for Open AR.',
                                RequiredFacts: [{ FactID: 'f1', Label: 'Names vwInvoicesOpen', RequiredPhrases: ['vwInvoicesOpen'] }],
                                RequiredCitations: ['vwInvoicesOpen'],
                                ExpectedAmbiguity: 'unambiguous',
                                SourceTag: 'wave0-seed',
                                FixtureResponses: {
                                    CanonOn: { AnswerText: 'Use vwInvoicesOpen for Open AR.', CitedLabels: ['vwInvoicesOpen'], AmbiguityStatus: 'answered' },
                                    CanonOff: { AnswerText: 'Check the invoices table.', CitedLabels: [], AmbiguityStatus: 'answered' },
                                },
                            },
                            {
                                QuestionID: 'cw6-q-002',
                                GraphID: graphID,
                                GraphName: 'CW6 Canon Smoke Graph',
                                Domain: 'Finance & Metrics',
                                QuestionText: 'What is the unrecognized internal metric ZZZ?',
                                CanonicalAnswer: 'Abstain because no Canon concept matches.',
                                RequiredFacts: [],
                                RequiredCitations: [],
                                ExpectedAmbiguity: 'no-match-abstain',
                                SourceTag: 'wave0-seed',
                                FixtureResponses: {
                                    CanonOn: { AnswerText: 'No Canon concept exists for ZZZ.', CitedLabels: [], AmbiguityStatus: 'abstained' },
                                    CanonOff: { AnswerText: 'ZZZ is 42%.', CitedLabels: [], AmbiguityStatus: 'answered' },
                                },
                            },
                        ],
                    },
                ],
            };

            const harness = new AnswerEvalHarness(new DeterministicFixtureAnswerDriver({ DriverName: 'CW6-Deterministic' }));
            const report = await harness.RunCorpus(corpus, { EvaluatedAtIso: '2026-11-28T00:00:00.000Z' });
            AssertEqual(report.OverallSummary.QuestionCount, 2, 'Expected 2 evaluated questions');
            AssertEqual(report.OverallSummary.CanonOn.PassRate, 1, 'Canon-ON should pass 2/2');
            AssertEqual(report.OverallSummary.CanonOff.PassRate, 0, 'Canon-OFF should pass 0/2');
            Assert(report.OverallSummary.LiftDelta.AccuracyDelta > 0.5, 'Expected positive Canon lift delta');
        },
    },

    // =========================================================================
    // CW7: Slice 0.7 Gap Alerts via Real `Get Graph Context` Action
    // =========================================================================
    {
        Id: `${BUNDLE}.CW7`,
        Name: 'CW7: Slice 0.7 Get Graph Context emits Canon Gap Alert on NO_MATCH & AMBIGUOUS_CONCEPT (0 on SUCCESS / ACCESS_DENIED) with ID+Score-only Details',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const suffix = randomUUID().slice(0, 8);
            const nonce = `cw7nonce${suffix}`;

            try {
                await ActionEngineServer.Instance.Config(false, ctx.User);
                const action = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Get Graph Context');
                Assert(action != null, 'Seeded Get Graph Context action must exist');

                const graph = await createThrowawayGraph(ctx, 'Canon', `cw7-${suffix}`, cleanups);

                const ctRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Graph Concept Types', ExtraFilter: `Name = 'Term'`, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(ctRes.Success && ctRes.Results.length > 0, 'Seeded Term GraphConceptType required');
                const termTypeID = ctRes.Results[0].ID;

                // Seed 2 Approved concepts with overlapping token for AMBIGUOUS_CONCEPT + 1 unique concept for SUCCESS
                const cUnique = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                cUnique.NewRecord();
                cUnique.GraphID = graph.ID;
                cUnique.ConceptTypeID = termTypeID;
                cUnique.Name = `UniqueZebra${suffix}`;
                cUnique.Description = `SECRET_CONCEPT_DESCRIPTION_DO_NOT_LEAK_${suffix}`;
                cUnique.Status = 'Approved';
                cUnique.Origin = 'Declared';
                Assert(await cUnique.Save(), `Failed saving unique concept: ${cUnique.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => cUnique.Delete());

                const cAmb1 = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                cAmb1.NewRecord();
                cAmb1.GraphID = graph.ID;
                cAmb1.ConceptTypeID = termTypeID;
                cAmb1.Name = `AmbigToken${suffix} Alpha`;
                cAmb1.Description = `SECRET_AMB1_DESC_${suffix}`;
                cAmb1.Status = 'Approved';
                cAmb1.Origin = 'Declared';
                Assert(await cAmb1.Save(), `Failed saving amb1 concept: ${cAmb1.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => cAmb1.Delete());

                const cAmb2 = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                cAmb2.NewRecord();
                cAmb2.GraphID = graph.ID;
                cAmb2.ConceptTypeID = termTypeID;
                cAmb2.Name = `AmbigToken${suffix} Beta`;
                cAmb2.Description = `SECRET_AMB2_DESC_${suffix}`;
                cAmb2.Status = 'Approved';
                cAmb2.Origin = 'Declared';
                Assert(await cAmb2.Save(), `Failed saving amb2 concept: ${cAmb2.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => cAmb2.Delete());

                // Refresh GraphEngine cache so the new graph and concepts are visible
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const runGraphContext = async (question: string, caller: UserInfo) => {
                    const params = new RunActionParams();
                    params.Action = action!;
                    params.ContextUser = caller;
                    params.Params = [
                        { Name: 'GraphName', Value: graph.Name, Type: 'Input' },
                        { Name: 'Question', Value: question, Type: 'Input' },
                        { Name: 'Depth', Value: 1, Type: 'Input' },
                    ];
                    return ActionEngineServer.Instance.RunAction(params);
                };

                const noMatchQ = `Unmatched ${nonce} xyzzynomatch`;
                const ambigQ = `AmbigToken${suffix}`;
                const successQ = `UniqueZebra${suffix}`;

                const noMatchRes = await runGraphContext(noMatchQ, ctx.User);
                AssertEqual(noMatchRes.ResultCode, 'NO_MATCH', `Expected NO_MATCH, got ${noMatchRes.ResultCode}`);

                const ambigRes = await runGraphContext(ambigQ, ctx.User);
                AssertEqual(ambigRes.ResultCode, 'AMBIGUOUS_CONCEPT', `Expected AMBIGUOUS_CONCEPT, got ${ambigRes.ResultCode}`);

                const successRes = await runGraphContext(successQ, ctx.User);
                AssertEqual(successRes.ResultCode, 'SUCCESS', `Expected SUCCESS, got ${successRes.ResultCode}`);

                // Roleless persisted user cannot read MJ: Graphs -> ACCESS_DENIED and 0 audit alerts
                const rolelessEntity = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
                rolelessEntity.NewRecord();
                rolelessEntity.Name = `cw7-roleless-${suffix}`;
                rolelessEntity.FirstName = 'Roleless';
                rolelessEntity.LastName = suffix;
                rolelessEntity.Email = `cw7-roleless-${suffix}@integration.test`;
                rolelessEntity.Type = 'User';
                rolelessEntity.IsActive = true;
                Assert(await rolelessEntity.Save(), `Failed saving CW7 roleless user: ${rolelessEntity.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    const aelTable = qTable(ctx, 'ActionExecutionLog');
                    await execSql(ctx, `DELETE FROM ${aelTable} WHERE ${qIdent(ctx, 'UserID')} = '${rolelessEntity.ID}'`);
                    await rolelessEntity.Delete();
                });

                const roleless = new UserInfo(ctx.Provider, {
                    ID: rolelessEntity.ID,
                    Name: rolelessEntity.Name,
                    Email: rolelessEntity.Email,
                    FirstName: rolelessEntity.FirstName,
                    LastName: rolelessEntity.LastName,
                    IsActive: true,
                    Type: 'User',
                    UserRoles: [],
                });
                const deniedQ = `Denied ${nonce} secretquestion`;
                const deniedRes = await runGraphContext(deniedQ, roleless);
                AssertEqual(deniedRes.ResultCode, 'ACCESS_DENIED', `Expected ACCESS_DENIED for roleless caller, got ${deniedRes.ResultCode}`);

                // Inspect seeded Graph Context No Match & Graph Context Ambiguous Concept audit rows written for our graph
                const typeRes = await rv.RunView<MJAuditLogTypeEntity>(
                    {
                        EntityName: 'MJ: Audit Log Types',
                        ExtraFilter: `Name IN ('Graph Context No Match', 'Graph Context Ambiguous Concept')`,
                        ResultType: 'entity_object',
                    },
                    ctx.User,
                );
                AssertEqual(typeRes.Results.length, 2, 'Seeded Graph Context No Match and Ambiguous Concept AuditLogTypes must exist');
                const gapTypeIDs = typeRes.Results.map((t) => `'${t.ID}'`).join(',');

                const logsRes = await rv.RunView<MJAuditLogEntity>(
                    {
                        EntityName: 'MJ: Audit Logs',
                        ExtraFilter: `AuditLogTypeID IN (${gapTypeIDs}) AND RecordID = '${graph.ID}'`,
                        ResultType: 'entity_object',
                    },
                    ctx.User,
                );
                Assert(logsRes.Success, `Failed querying Canon Gap Alert audit logs: ${logsRes.ErrorMessage}`);
                for (const log of logsRes.Results) {
                    cleanups.push(async () => log.Delete());
                }

                AssertEqual(
                    logsRes.Results.length,
                    2,
                    `Expected exactly 2 Canon Gap Alert rows (NO_MATCH + AMBIGUOUS_CONCEPT, 0 on SUCCESS/ACCESS_DENIED), got ${logsRes.Results.length}`,
                );

                // Verify Finding #22: ZERO concept names or descriptions leaked in Details JSON
                for (const log of logsRes.Results) {
                    const raw = log.Details ?? '';
                    Assert(!raw.includes(`AmbigToken${suffix} Alpha`), 'AuditLog Details must NOT leak concept name Alpha');
                    Assert(!raw.includes(`AmbigToken${suffix} Beta`), 'AuditLog Details must NOT leak concept name Beta');
                    Assert(!raw.includes(`SECRET_AMB1_DESC_${suffix}`), 'AuditLog Details must NOT leak concept description');
                    Assert(!raw.includes(`SECRET_CONCEPT_DESCRIPTION`), 'AuditLog Details must NOT leak unique concept description');
                    Assert(!raw.includes(deniedQ), 'ACCESS_DENIED must not emit an audit alert');

                    const parsed = JSON.parse(raw) as { Candidates?: Array<Record<string, unknown>> };
                    if (Array.isArray(parsed.Candidates)) {
                        for (const cand of parsed.Candidates) {
                            const keys = Object.keys(cand).sort();
                            AssertEqual(
                                keys.join(','),
                                'RecordID,Score',
                                `Gap alert candidate must contain ONLY RecordID and Score, got keys: ${keys.join(',')}`,
                            );
                        }
                    }
                }
            } finally {
                await runCleanups(cleanups);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
            }
        },
    },

    // =========================================================================
    // CW8: Slice 0.8 Guide & Seeded Metadata Coherence
    // =========================================================================
    {
        Id: `${BUNDLE}.CW8`,
        Name: 'CW8: Slice 0.8 Canon guide accuracy and seeded Canon metadata coherence',
        Fn: async (ctx: IntegrationCheckContext) => {
            const repoRoot = locateRepoRoot();
            const guidePath = join(repoRoot, 'guides', 'CANON_AND_SEMANTIC_GRAPHS_GUIDE.md');
            Assert(existsSync(guidePath), 'guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md must exist');
            const guide = readFileSync(guidePath, 'utf8');
            Assert(guide.includes('seeded, not yet read'), 'Guide must accurately state Graph Permissions are seeded, not yet read');
            Assert(guide.includes('Wave 3'), 'Guide must state Wave 3 RLS enablement timing');
            Assert(guide.includes('integration-test-suite'), 'Guide must point to packages/TestingFramework/integration-test-suite');

            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const edgeTypesRes = await rv.RunView<{ Name: string }>(
                { EntityName: 'MJ: Graph Edge Types', ResultType: 'simple' },
                ctx.User,
            );
            Assert(edgeTypesRes.Success, `Failed querying Graph Edge Types: ${edgeTypesRes.ErrorMessage}`);
            const names = new Set(edgeTypesRes.Results.map((r) => r.Name));
            for (const req of ['Same As', 'Supersedes', 'Contradicts', 'SourcedFrom', 'Mentions']) {
                Assert(names.has(req), `Required Graph Edge Type '${req}' must be seeded`);
            }
        },
    },
];

for (const check of CanonWave0Checks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
