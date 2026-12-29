/**
 * @fileoverview Integration check bundle `'canon-wave0'` (`IT196`) — Real-database deterministic
 * checks for Canon Wave 0 (`CW1`–`CW8`) running in CI on BOTH SQL Server and PostgreSQL.
 *
 * Registered check IDs:
 *   - `canon-wave0.CW1` — Slice 0.1 schema & physical constraints: all 7 new Canon tables queryable
 *     (including D41 `MJ: Graph Decision Classes`), off-by-default `StaleMemberPolicy='Hide'` and
 *     `PublishNonHumanApprovals=false`, D41 `UQ_GraphDecisionClass_Graph_Class` & `CK_GraphDecisionClass_Mode`,
 *     nullable `LearningCycleID`, D43 `'Source Retraction'` proposer value, `'Approved Canon'` trust tier,
 *     D33 `CK_AIAgentProposal_DistinctReviewerModel`, exclusive-arc CHECKs on `AIAgentLearningCycleProposalSource`
 *     (`CK_ProposalSource_OneTarget`) and `AIAgentContextItem` (`CK_AIAgentContextItem_HasAnchor`,
 *     `CK_AIAgentContextItem_OneTarget`), and unique/principal constraints on `GraphPermission`,
 *     `SearchScopeGraph`, and `AIAgentNoteSource`.
 *   - `canon-wave0.CW2` — Slice 0.2 metadata, D41 settings, Finding #7 UI read regression guard,
 *     `AuthoritativeFor` edge type & endpoints, `Graph Permissions` `SupportsDeny = true`, and live
 *     `GraphPermissionProvider` user-direct `None` overriding role `Read`.
 *   - `canon-wave0.CW3` — Slice 0.3 governance inversion (contributor refused vs steward allowed on
 *     `Approved` concept edit), D42 server-governed approval stamps (`ApprovalMode`, `ApprovedByUserID`,
 *     `ApprovedAt`) set/cleared/client-refused on both `MJ: Graph Concepts` and `MJ: Graph Edges`,
 *     and `GraphEvidenceRetractor.RetractChunks` removing single-source `Approved` and `Provisional`
 *     `Inferred` concepts in Knowledge while keeping `Declared` and `Approved` Canon concepts (D43).
 *   - `canon-wave0.CW4` — Slice 0.4 action approval hardening: `MJActionEntityServer` refuses
 *     self-approval by the latest code author (even after a second user makes a trivial `Description`
 *     edit — Finding #27) and resets `CodeApprovalStatus` to `'Pending'` when toggling
 *     `limits.networkAccess` (`false` -> `true`) on an approved Runtime action.
 *   - `canon-wave0.CW5` — Slice 0.5 Gold-Set historical baseline (`wave0-real-pipeline-baseline.json`,
 *     pinned & re-scored deterministically after D56/D59 retired the live rule-based comparison),
 *     D58 unconfigured `GraphStage` skip over `REAL_DOCS_GOLD_CORPUS`, gold-derived stub determinism, and
 *     one-to-one `Same As` anti-cheat bounds.
 *   - `canon-wave0.CW6` — Slice 0.4 Memory DB isolation, cache preload/lifecycle (`AIEngine._agentNotes`
 *     across `Pending -> Active -> Archived`), omitted-dimension and cross-tenant isolation
 *     (`composeNoteFilters` & `fallbackGetNotesFromCache`), expired `Pending` note DB lookup
 *     (`LoadExpiredPendingNotes`), `BaseFindActionsAction.IsExecutableAction`, and
 *     `ValidateSandboxFetchUrl` SSRF guard.
 *   - `canon-wave0.CW7` — Slice 0.7 Gap Alerts via real `Get Graph Context` action: verifies
 *     `NO_MATCH`, `AMBIGUOUS_CONCEPT`, `SUCCESS`, and `ACCESS_DENIED`, asserts the ambiguous row has
 *     non-empty `candidates` with ONLY `RecordID,Score` keys, and verifies zero concept text leaks.
 *   - `canon-wave0.CW8` — Slice 0.8 Canon guide accuracy and seeded edge types coherence.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CompositeKey, RunView, ServerOperationScopeManager, UserInfo, UserRoleInfo } from '@memberjunction/core';
import {
    GraphEngine,
    GraphPermissionProvider,
    MJActionEntity,
    MJAIAgentEntity,
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentNoteEntity,
    MJAIAgentNoteSourceEntity,
    MJApplicationSettingEntity,
    MJAuditLogEntity,
    MJAuditLogTypeEntity,
    MJCompanyEntity,
    MJEntityPermissionEntity,
    MJGraphConceptEntity,
    MJGraphDecisionClassEntity,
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
import { GRAPH_APPROVE_EDGES_AUTHORIZATION } from '@memberjunction/core-entities-server';
import {
    GraphEvidenceRetractor,
    REAL_DOCS_GOLD_CORPUS,
    REAL_DOCS_GOLD_CORPUS_WAVE0_V1_1,
    RunRealPipelineExtraction,
    ScoreGoldSetExtraction,
    type CandidateExtractionSet,
    type Wave0BaselineSnapshot,
} from '@memberjunction/content-pipeline';
import type { IGraphModelExtractor } from '@memberjunction/content-pipeline-base';
import { AIEngine } from '@memberjunction/aiengine';
import { LoadExpiredPendingNotes } from '@memberjunction/ai-agents';
import { ValidateSandboxFetchUrl } from '@memberjunction/code-execution';
import { BaseFindActionsAction } from '@memberjunction/core-actions';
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

async function runCleanups(cleanups: CleanupFn[], primaryFailed: boolean): Promise<void> {
    const errors: string[] = [];
    for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
            await cleanups[i]();
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`cleanup[${i}]: ${msg}`);
            console.error(`[canon-wave0] Cleanup step ${i} failed: ${msg}`);
        }
    }
    if (errors.length > 0 && !primaryFailed) {
        throw new Error(`canon-wave0 teardown encountered ${errors.length} error(s): ${errors.join('; ')}`);
    }
}

function getSqlExecProvider(ctx: IntegrationCheckContext): SqlExecProvider {
    return ctx.Provider as IntegrationCheckContext['Provider'] & SqlExecProvider;
}

function isPostgres(ctx: IntegrationCheckContext): boolean {
    return getSqlExecProvider(ctx).PlatformKey === 'postgresql';
}

function qIdent(ctx: IntegrationCheckContext, name: string): string {
    return isPostgres(ctx) ? `"${name}"` : `[${name}]`;
}

function qTable(ctx: IntegrationCheckContext, table: string): string {
    const schema = ctx.Schema || '__mj';
    return isPostgres(ctx) ? `"${schema}"."${table}"` : `[${schema}].[${table}]`;
}

function boolLit(ctx: IntegrationCheckContext, val: boolean): string {
    return isPostgres(ctx) ? (val ? 'TRUE' : 'FALSE') : val ? '1' : '0';
}

async function execSql<T = Record<string, unknown>>(ctx: IntegrationCheckContext, sql: string): Promise<T[]> {
    const p = getSqlExecProvider(ctx);
    Assert(typeof p.ExecuteSQL === 'function', 'Integration provider must support ExecuteSQL');
    return p.ExecuteSQL!<T>(sql);
}

async function deleteRecordChangesForRecord(
    ctx: IntegrationCheckContext,
    entityName: string,
    recordId: string,
): Promise<void> {
    const entity = ctx.Provider.EntityByName(entityName);
    if (!entity) return;
    const rcTable = qTable(ctx, 'RecordChange');
    const safeId = EscapeSQLString(recordId.toLowerCase());
    await execSql(
        ctx,
        `DELETE FROM ${rcTable} WHERE ${qIdent(ctx, 'EntityID')} = '${entity.ID}' AND LOWER(${qIdent(ctx, 'RecordID')}) IN ('${safeId}', 'id|${safeId}')`,
    );
}

async function deleteRecordChangesForUser(
    ctx: IntegrationCheckContext,
    userId: string,
): Promise<void> {
    const rcTable = qTable(ctx, 'RecordChange');
    const safeId = EscapeSQLString(userId);
    await execSql(
        ctx,
        `DELETE FROM ${rcTable} WHERE ${qIdent(ctx, 'UserID')} = '${safeId}'`,
    );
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

function roleScopedUser(ctx: IntegrationCheckContext, roleName: string, prefix: string): UserInfo {
    const role = ctx.Provider.Roles.find((r) => r.Name === roleName);
    Assert(role != null, `${roleName} role must exist in metadata`);
    const id = randomUUID().toUpperCase();
    return new UserInfo(ctx.Provider, {
        ID: id,
        Name: `${prefix}-${id.slice(-6)}`,
        Email: `${prefix}-${id.slice(-6)}@integration.test`,
        FirstName: 'Canon',
        LastName: roleName,
        IsActive: true,
        Type: 'User',
        UserRoles: [
            new UserRoleInfo({
                UserID: id,
                RoleID: role!.ID,
                RoleName: role!.Name,
            }),
        ],
    });
}

async function createPersistedRoleUser(
    ctx: IntegrationCheckContext,
    roleName: string,
    prefix: string,
    cleanups: CleanupFn[],
): Promise<UserInfo> {
    const role = ctx.Provider.Roles.find((r) => r.Name === roleName);
    Assert(role != null, `${roleName} role must exist in metadata`);

    const tag = randomUUID().slice(0, 8);
    const userEntity = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
    userEntity.NewRecord();
    userEntity.Name = `${prefix}-${tag}`;
    userEntity.FirstName = 'Canon';
    userEntity.LastName = `${roleName}-${tag}`;
    userEntity.Email = `${prefix}-${tag}@integration.test`;
    userEntity.Type = 'User';
    userEntity.IsActive = true;
    Assert(await userEntity.Save(), `Failed saving persisted ${roleName} user: ${userEntity.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesForUser(ctx, userEntity.ID);
        await deleteRecordChangesForRecord(ctx, 'MJ: Users', userEntity.ID);
        await userEntity.Delete();
    });

    const userRole = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
    userRole.NewRecord();
    userRole.UserID = userEntity.ID;
    userRole.RoleID = role!.ID;
    Assert(await userRole.Save(), `Failed assigning ${roleName} role: ${userRole.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesForRecord(ctx, 'MJ: User Roles', userRole.ID);
        await userRole.Delete();
    });

    return new UserInfo(ctx.Provider, {
        ID: userEntity.ID,
        Name: userEntity.Name,
        Email: userEntity.Email,
        FirstName: userEntity.FirstName,
        LastName: userEntity.LastName,
        IsActive: true,
        Type: 'User',
        UserRoles: [
            new UserRoleInfo({
                UserID: userEntity.ID,
                RoleID: role!.ID,
                Role: role!.Name,
                RoleName: role!.Name,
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
        const gpTable = qTable(ctx, 'GraphPermission');
        await execSql(ctx, `DELETE FROM ${gpTable} WHERE ${qIdent(ctx, 'GraphID')} = '${EscapeSQLString(graph.ID)}'`);
        await deleteRecordChangesForRecord(ctx, 'MJ: Graphs', graph.ID);
        await graph.Delete();
    });
    return graph;
}

export const CanonWave0Checks: NamedCheck[] = [
    // =========================================================================
    // CW1: Slice 0.1 Schema, Off-by-Default Settings, D41/D43, Exclusive Arcs
    // =========================================================================
    {
        Id: `${BUNDLE}.CW1`,
        Name: 'CW1: Slice 0.1 schema tables (incl. D41 GraphDecisionClass), off-by-default Graph columns, D33/D43 CHECKs, exclusive-arc CHECKs, and uniqueness constraints',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const suffix = randomUUID().slice(0, 8);
            let failed = false;

            try {
                // 1. All 7 new Canon entities exist in metadata and respond to RunView count_only
                const newEntities = [
                    'MJ: Graph Permissions',
                    'MJ: Search Scope Graphs',
                    'MJ: Graph Decision Classes',
                    'MJ: AI Agent Note Sources',
                    'MJ: AI Agent Learning Cycle Proposals',
                    'MJ: AI Agent Learning Cycle Proposal Sources',
                    'MJ: AI Agent Context Items',
                ];
                for (const entityName of newEntities) {
                    const res = await rv.RunView({ EntityName: entityName, ResultType: 'count_only' }, ctx.User);
                    Assert(res.Success, `RunView count_only failed on '${entityName}': ${res.ErrorMessage}`);
                }

                // 2. Fresh MJ: Graphs row defaults: StaleMemberPolicy = 'Hide', PublishNonHumanApprovals = false
                const graph = await createThrowawayGraph(ctx, 'Canon', `cw1-${suffix}`, cleanups);
                const reloadedGraph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
                Assert(await reloadedGraph.InnerLoad(CompositeKey.FromID(graph.ID)), 'Failed reloading throwaway graph');
                AssertEqual(reloadedGraph.StaleMemberPolicy, 'Hide', 'Graph.StaleMemberPolicy must default to Hide');
                AssertEqual(
                    reloadedGraph.PublishNonHumanApprovals,
                    false,
                    'Graph.PublishNonHumanApprovals must default to false (off)',
                );

                // 3. D41 MJ: Graph Decision Classes: valid insert + unique + mode CHECK
                // Finding 621 / Frozen Test #12: LastChangedByUserID & LastChangedAt are server-stamped
                // on direct human client CRUD saves (client-supplied audit stamps are refused).
                const gdc = await ctx.Provider.GetEntityObject<MJGraphDecisionClassEntity>('MJ: Graph Decision Classes', ctx.User);
                gdc.NewRecord();
                gdc.GraphID = graph.ID;
                gdc.DecisionClass = `concept.Policy.${suffix}`;
                gdc.Mode = 'Review';
                const gdcSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => gdc.Save());
                Assert(gdcSaved, `Failed saving GraphDecisionClass: ${gdc.LatestResult?.CompleteMessage}`);
                const reloadedGdc = await ctx.Provider.GetEntityObject<MJGraphDecisionClassEntity>('MJ: Graph Decision Classes', ctx.User);
                Assert(await reloadedGdc.InnerLoad(CompositeKey.FromID(gdc.ID)), 'Failed reloading GraphDecisionClass after save');
                Assert(
                    UUIDsEqual(reloadedGdc.LastChangedByUserID, ctx.User.ID),
                    `GraphDecisionClass server must persist LastChangedByUserID = acting user (got '${reloadedGdc.LastChangedByUserID}')`,
                );
                Assert(reloadedGdc.LastChangedAt != null, 'GraphDecisionClass server must persist LastChangedAt');
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Graph Decision Classes', gdc.ID);
                    await gdc.Delete();
                });

                const gdcTable = qTable(ctx, 'GraphDecisionClass');
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${gdcTable} (${qIdent(ctx, 'GraphID')}, ${qIdent(ctx, 'DecisionClass')}, ${qIdent(ctx, 'Mode')})
                     VALUES ('${graph.ID}', 'concept.Policy.${suffix}', 'Auto')`,
                    /UQ_GraphDecisionClass_Graph_Class/i,
                    'Duplicate GraphDecisionClass (GraphID, DecisionClass)',
                );
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${gdcTable} (${qIdent(ctx, 'GraphID')}, ${qIdent(ctx, 'DecisionClass')}, ${qIdent(ctx, 'Mode')})
                     VALUES ('${graph.ID}', 'concept.Invalid.${suffix}', 'Unreviewed')`,
                    /CK_GraphDecisionClass_Mode/i,
                    'Invalid GraphDecisionClass.Mode',
                );

                // 4. Role + User fixtures for GraphPermission constraints
                const role = await ctx.Provider.GetEntityObject<MJRoleEntity>('MJ: Roles', ctx.User);
                role.NewRecord();
                role.Name = `CW1 Role ${suffix}`;
                role.Description = FIXTURE_TAG;
                Assert(await role.Save(), `Failed to save throwaway role: ${role.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Roles', role.ID);
                    await role.Delete();
                });

                const user = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
                user.NewRecord();
                user.Name = `cw1-user-${suffix}`;
                user.FirstName = 'CW1';
                user.LastName = suffix;
                user.Email = `cw1-${suffix}@integration.test`;
                user.Type = 'User';
                user.IsActive = true;
                Assert(await user.Save(), `Failed to save throwaway user: ${user.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForUser(ctx, user.ID);
                    await deleteRecordChangesForRecord(ctx, 'MJ: Users', user.ID);
                    await user.Delete();
                });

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
                Assert(await gpUser.Save(), `Failed saving user GraphPermission: ${gpUser.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => gpUser.Delete());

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
                Assert(await gpRole.Save(), `Failed saving role GraphPermission: ${gpRole.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => gpRole.Delete());

                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${gpTable} (${qIdent(ctx, 'GraphID')}, ${qIdent(ctx, 'RoleID')}, ${qIdent(ctx, 'PermissionLevel')})
                     VALUES ('${graph.ID}', '${role.ID}', 'Approve')`,
                    /UX_GraphPermission_Graph_Role/i,
                    'Duplicate GraphPermission (GraphID, RoleID)',
                );

                // 5. SearchScopeGraph unique constraint
                const scope = await ctx.Provider.GetEntityObject<MJSearchScopeEntity>('MJ: Search Scopes', ctx.User);
                scope.NewRecord();
                scope.Name = `CW1 Scope ${suffix} ${FIXTURE_TAG}`;
                scope.Description = FIXTURE_TAG;
                Assert(await scope.Save(), `Failed saving SearchScope: ${scope.LatestResult?.CompleteMessage}`);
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
                Assert(await ssg.Save(), `Failed saving SearchScopeGraph: ${ssg.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => ssg.Delete());

                const ssgTable = qTable(ctx, 'SearchScopeGraph');
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${ssgTable} (${qIdent(ctx, 'SearchScopeID')}, ${qIdent(ctx, 'GraphID')}, ${qIdent(ctx, 'Priority')})
                     VALUES ('${scope.ID}', '${graph.ID}', 200)`,
                    /UQ_SearchScopeGraph_Scope_Graph/i,
                    'Duplicate SearchScopeGraph (SearchScopeID, GraphID)',
                );

                // 6. AIAgentLearningCycleProposal: nullable LearningCycleID, D43 'Source Retraction', Approved Canon, D33
                const modelsRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: AI Models', MaxRows: 2, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(modelsRes.Success && modelsRes.Results.length >= 2, 'At least 2 seeded AI Models required');
                const modelA = modelsRes.Results[0].ID;
                const modelB = modelsRes.Results[1].ID;

                const proposal = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                    'MJ: AI Agent Learning Cycle Proposals',
                    ctx.User,
                );
                proposal.NewRecord();
                proposal.LearningCycleID = null;
                proposal.ProposalType = 'Create Canon Concept';
                proposal.SamplerStrategy = 'Source Retraction'; // D43 proposer value
                proposal.Title = `CW1 Proposal ${suffix} ${FIXTURE_TAG}`;
                proposal.Claim = `CW1 test claim ${suffix}`;
                proposal.ProposedPayload = JSON.stringify({ test: suffix });
                proposal.ClaimHash = `cw1-hash-${suffix}`;
                proposal.ProblemKey = `cw1-problem-${suffix}`;
                proposal.Rationale = `CW1 test rationale ${suffix}`;
                Assert(await proposal.Save(), `Valid D43 proposal failed: ${proposal.LatestResult?.CompleteMessage}`);
                Assert(proposal.ImpactLevel != null && proposal.ConfidenceScore != null, 'CW1: entity server must auto-stamp ImpactLevel and ConfidenceScore on direct create (Finding 622)');
                const propTable = qTable(ctx, 'AIAgentLearningCycleProposal');
                // Finding 451: MJAIAgentLearningCycleProposalEntityServer unconditionally refuses Delete()
                // on the immutable audit ledger, so test fixture teardown removes this throwaway row via SQL.
                cleanups.push(async () => {
                    await execSql(ctx, `DELETE FROM ${propTable} WHERE ${qIdent(ctx, 'ID')} = '${EscapeSQLString(proposal.ID)}'`);
                });
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${propTable} (${qIdent(ctx, 'ProposalType')}, ${qIdent(ctx, 'SamplerStrategy')}, ${qIdent(ctx, 'Title')}, ${qIdent(ctx, 'Claim')}, ${qIdent(ctx, 'ProposedPayload')}, ${qIdent(ctx, 'ClaimHash')}, ${qIdent(ctx, 'ProblemKey')}, ${qIdent(ctx, 'Rationale')}, ${qIdent(ctx, 'ProposingModelID')}, ${qIdent(ctx, 'AIReviewerModelID')})
                     VALUES ('Revise Concept', 'Document Extraction', 'D33 Same Model ${suffix}', 'c', '{}', 'h1-${suffix}', 'p1-${suffix}', 'r', '${modelA}', '${modelA}')`,
                    /CK_AIAgentProposal_DistinctReviewerModel/i,
                    'D33 same ProposingModelID and AIReviewerModelID',
                );
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${propTable} (${qIdent(ctx, 'ProposalType')}, ${qIdent(ctx, 'SamplerStrategy')}, ${qIdent(ctx, 'Title')}, ${qIdent(ctx, 'Claim')}, ${qIdent(ctx, 'ProposedPayload')}, ${qIdent(ctx, 'ClaimHash')}, ${qIdent(ctx, 'ProblemKey')}, ${qIdent(ctx, 'Rationale')}, ${qIdent(ctx, 'SourceTrustCeiling')})
                     VALUES ('Revise Concept', 'Document Extraction', 'Old Tier ${suffix}', 'c', '{}', 'h2-${suffix}', 'p2-${suffix}', 'r', 'Canonical')`,
                    /CK_AIAgentProposal_TrustCeiling/i,
                    'Legacy Canonical SourceTrustCeiling',
                );

                // 7. AIAgentNoteSource + Restored Exclusive-Arc CHECKs on ProposalSource and ContextItem (Finding #26)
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
                Assert(await noteSource.Save(), `Failed saving AIAgentNoteSource: ${noteSource.LatestResult?.CompleteMessage}`);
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

                // Exclusive-arc CHECK on AIAgentLearningCycleProposalSource (0 targets and 2 targets rejected)
                const psTable = qTable(ctx, 'AIAgentLearningCycleProposalSource');
                const graphsEntity = ctx.Provider.EntityByName('MJ: Graphs')!;
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${psTable} (${qIdent(ctx, 'ProposalID')}, ${qIdent(ctx, 'Role')}, ${qIdent(ctx, 'TrustTierAtSnapshot')})
                     VALUES ('${proposal.ID}', 'Supporting Note', 'Verified Active')`,
                    /CK_ProposalSource_OneTarget/i,
                    'ProposalSource zero targets',
                );
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${psTable} (${qIdent(ctx, 'ProposalID')}, ${qIdent(ctx, 'Role')}, ${qIdent(ctx, 'TrustTierAtSnapshot')}, ${qIdent(ctx, 'SourceNoteID')}, ${qIdent(ctx, 'SourceEntityID')}, ${qIdent(ctx, 'SourceRecordID')})
                     VALUES ('${proposal.ID}', 'Supporting Note', 'Verified Active', '${srcNoteID}', '${graphsEntity.ID}', '${graph.ID}')`,
                    /CK_ProposalSource_OneTarget/i,
                    'ProposalSource two simultaneous targets',
                );

                // Exclusive-arc & anchor CHECKs on AIAgentContextItem
                const ciTable = qTable(ctx, 'AIAgentContextItem');
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${ciTable} (${qIdent(ctx, 'EventType')}, ${qIdent(ctx, 'ItemType')}, ${qIdent(ctx, 'AgentNoteID')})
                     VALUES ('Retrieved', 'Note', '${srcNoteID}')`,
                    /CK_AIAgentContextItem_HasAnchor/i,
                    'ContextItem missing both AgentRunID and AgentSessionID',
                );

                const fakeRunId = randomUUID().toUpperCase();
                const fakeAgentRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: AI Agents', MaxRows: 1, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(fakeAgentRes.Success && fakeAgentRes.Results.length > 0, 'At least 1 seeded AI Agent required');
                const runTable = qTable(ctx, 'AIAgentRun');
                await execSql(
                    ctx,
                    `INSERT INTO ${runTable} (${qIdent(ctx, 'ID')}, ${qIdent(ctx, 'AgentID')}, ${qIdent(ctx, 'Status')}, ${qIdent(ctx, 'StartedAt')})
                     VALUES ('${fakeRunId}', '${fakeAgentRes.Results[0].ID}', 'Completed', '${new Date().toISOString()}')`,
                );
                cleanups.push(async () => {
                    await execSql(ctx, `DELETE FROM ${runTable} WHERE ${qIdent(ctx, 'ID')} = '${fakeRunId}'`);
                });

                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${ciTable} (${qIdent(ctx, 'AgentRunID')}, ${qIdent(ctx, 'EventType')}, ${qIdent(ctx, 'ItemType')})
                     VALUES ('${fakeRunId}', 'Retrieved', 'Note')`,
                    /CK_AIAgentContextItem_OneTarget/i,
                    'ContextItem zero targets',
                );
                await expectSqlReject(
                    ctx,
                    `INSERT INTO ${ciTable} (${qIdent(ctx, 'AgentRunID')}, ${qIdent(ctx, 'EventType')}, ${qIdent(ctx, 'ItemType')}, ${qIdent(ctx, 'AgentNoteID')}, ${qIdent(ctx, 'ItemEntityID')}, ${qIdent(ctx, 'ItemRecordID')})
                     VALUES ('${fakeRunId}', 'Retrieved', 'Note', '${srcNoteID}', '${graphsEntity.ID}', '${graph.ID}')`,
                    /CK_AIAgentContextItem_OneTarget/i,
                    'ContextItem two simultaneous targets',
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
            }
        },
    },

    // =========================================================================
    // CW2: Slice 0.2 Metadata, AuthoritativeFor, UI RunView Guard, D41, Deny
    // =========================================================================
    {
        Id: `${BUNDLE}.CW2`,
        Name: 'CW2: Slice 0.2 + Wave 3 metadata invariants (MJ: Graphs UI RLS bound + UI-only RunView reads MJ Canon and hides ungranted graphs, AuthoritativeFor endpoints, D41 settings, GraphPermissionProvider None deny)',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const suffix = randomUUID().slice(0, 8);
            let failed = false;

            try {
                // 1. MJ: Graphs UI role EntityPermission MUST have ReadRLSFilterID bound to UI: Accessible Graphs (Wave 3 / D4)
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
                    permRes.Results[0].ReadRLSFilterID != null,
                    'MJ: Graphs UI ReadRLSFilterID must be bound in Wave 3 (D4)',
                );

                // 2. D4 / A27 (Finding 363) regression guard:
                // Persisted UI-only and Developer users read all 3 shipped graphs (MJ Canon, Library Knowledge,
                // MJ Schema) via plain RunView and NEVER see an ungranted new throwaway graph.
                const privateGraph = await createThrowawayGraph(ctx, 'Canon', `cw2-private-${suffix}`, cleanups);
                const uiOnlyUser = await createPersistedRoleUser(ctx, 'UI', `cw2-ui-${suffix}`, cleanups);
                const uiGraphsRes = await rv.RunView<{ ID: string; Name: string }>(
                    {
                        EntityName: 'MJ: Graphs',
                        Fields: ['ID', 'Name'],
                        ResultType: 'simple',
                    },
                    uiOnlyUser,
                );
                Assert(uiGraphsRes.Success, `UI-only RunView of MJ: Graphs failed: ${uiGraphsRes.ErrorMessage}`);
                const visibleGraphNames = new Set(uiGraphsRes.Results.map((g) => g.Name));
                Assert(visibleGraphNames.has('MJ Canon'), 'UI-only user must read MJ Canon via plain RunView');
                Assert(visibleGraphNames.has('Library Knowledge'), 'UI-only user must read Library Knowledge via plain RunView (A27 / Finding 363)');
                Assert(visibleGraphNames.has('MJ Schema'), 'UI-only user must read MJ Schema via plain RunView (A27 / Finding 363)');
                Assert(!visibleGraphNames.has(privateGraph.Name), 'UI-only user must NOT read an ungranted graph via plain RunView (D4)');

                const devUser = await createPersistedRoleUser(ctx, 'Developer', `cw2-dev-${suffix}`, cleanups);
                const devGraphsRes = await rv.RunView<{ ID: string; Name: string }>(
                    {
                        EntityName: 'MJ: Graphs',
                        Fields: ['ID', 'Name'],
                        ResultType: 'simple',
                    },
                    devUser,
                );
                Assert(devGraphsRes.Success, `Developer RunView of MJ: Graphs failed: ${devGraphsRes.ErrorMessage}`);
                const devGraphNames = new Set(devGraphsRes.Results.map((g) => g.Name));
                Assert(devGraphNames.has('MJ Canon'), 'Developer user must read MJ Canon via plain RunView (A27)');
                Assert(devGraphNames.has('Library Knowledge'), 'Developer user must read Library Knowledge via plain RunView (A27)');
                Assert(devGraphNames.has('MJ Schema'), 'Developer user must read MJ Schema via plain RunView (A27)');
                Assert(!devGraphNames.has(privateGraph.Name), 'Developer user must NOT read an ungranted new graph via plain RunView (A27)');

                // 3. Restored (Finding #26): AuthoritativeFor edge type + its seeded endpoint rows
                const authEdgeRes = await rv.RunView<{ ID: string; Name: string; AllowStored: boolean }>(
                    {
                        EntityName: 'MJ: Graph Edge Types',
                        ExtraFilter: `Name = 'AuthoritativeFor'`,
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(authEdgeRes.Success && authEdgeRes.Results.length === 1, 'Seeded AuthoritativeFor edge type must exist');
                AssertEqual(Boolean(authEdgeRes.Results[0].AllowStored), true, 'AuthoritativeFor must have AllowStored = true');

                const epRes = await rv.RunView<{ Side: string; EntityID: string }>(
                    {
                        EntityName: 'MJ: Graph Edge Type Endpoints',
                        ExtraFilter: `EdgeTypeID = '${authEdgeRes.Results[0].ID}'`,
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(epRes.Success && epRes.Results.length >= 3, `Expected >= 3 AuthoritativeFor endpoint rows, got ${epRes.Results.length}`);
                const contentSourcesId = ctx.Provider.EntityByName('MJ: Content Sources')!.ID;
                const contentItemsId = ctx.Provider.EntityByName('MJ: Content Items')!.ID;
                const graphConceptsId = ctx.Provider.EntityByName('MJ: Graph Concepts')!.ID;
                Assert(
                    epRes.Results.some((e) => e.Side === 'Source' && UUIDsEqual(e.EntityID, contentSourcesId)),
                    'AuthoritativeFor must allow MJ: Content Sources as Source',
                );
                Assert(
                    epRes.Results.some((e) => e.Side === 'Source' && UUIDsEqual(e.EntityID, contentItemsId)),
                    'AuthoritativeFor must allow MJ: Content Items as Source',
                );
                Assert(
                    epRes.Results.some((e) => e.Side === 'Target' && UUIDsEqual(e.EntityID, graphConceptsId)),
                    'AuthoritativeFor must allow MJ: Graph Concepts as Target',
                );

                // 4. Permission Domain 'Graph Permissions' MUST have SupportsDeny = true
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

                // 5. D41, #15 & Slice 1 Q2 Application Settings: no canon.autonomy.* keys remain; active runtime switches are seeded and ship 'false'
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

                Assert(!byName.has('canon.autonomy.defaultMode'), 'D41 removes canon.autonomy.defaultMode from Application Settings');
                Assert(!byName.has('canon.autonomy.classes'), 'Deprecated canon.autonomy.classes must not exist');
                Assert(!byName.has('canon.autonomy.publishNonHumanApprovals'), 'Deprecated canon.autonomy.publishNonHumanApprovals must not exist');
                Assert(!byName.has('canon.memory.pendingNoteRoutingEnabled'), 'Finding #15 removes canon.memory.pendingNoteRoutingEnabled');
                for (const key of byName.keys()) {
                    Assert(!key.startsWith('canon.autonomy.'), `Q2/D41 forbids ${key} in Application Settings`);
                }
                for (const sw of [
                    'canon.action.governingPoliciesEnabled',
                    'canon.learning.harnessRefinerEnabled',
                    'canon.contextResolver.enabled',
                    'canon.randomHoldout.enabled',
                    'canon.retrospective.enabled',
                ]) {
                    AssertEqual(byName.get(sw), 'false', `Switched-off runtime capability '${sw}' must be seeded as 'false'`);
                }
                AssertEqual(
                    byName.get('canon.learning.dreamingEnabled'),
                    'true',
                    "Smart-ON runtime capability 'canon.learning.dreamingEnabled' must be seeded as 'true' (bounded by $0 no-op guards and maxDreamCycleCostUSD)",
                );
                for (const seededKey of [
                    'canon.contextResolver.maxDepth',
                    'canon.contextResolver.maxNodes',
                    'canon.contextResolver.maxNotes',
                    'canon.contextResolver.maxExamples',
                    'canon.contextResolver.maxConversationMessages',
                    'canon.contextResolver.maxTerms',
                    'canon.contextResolver.pipelineDefaultMaxNodes',
                    'canon.contextResolver.maxTotalItems',
                    'canon.contextResolver.maxTotalChars',
                    'canon.contextResolver.maxEntityMatchQuestionLength',
                    'canon.contextResolver.includeSynonymsInPrompt',
                    'canon.randomHoldout.rate',
                    'canon.learning.maxDreamCycleCostUSD',
                    'canon.learning.maxDreamSampleScanRows',
                    'canon.memoryTools.maxCallsPerTurn',
                    'canon.reviewQueue.clusterEpsilon',
                    'canon.reviewQueue.clusterMinPoints',
                    'canon.reviewQueue.maxBatchSettleSize',
                    'canon.nearDuplicate.maxDirectDbscanConcepts',
                    'canon.nearDuplicate.maxSharedTokenFrequencyRatio',
                ]) {
                    Assert(byName.has(seededKey), `Slice 1 runtime setting '${seededKey}' must be seeded in MJ: Application Settings`);
                }

                // 6. Live GraphPermissionProvider: user-direct None overrides role Read
                const graph = await createThrowawayGraph(ctx, 'Canon', `cw2-${suffix}`, cleanups);

                const role = await ctx.Provider.GetEntityObject<MJRoleEntity>('MJ: Roles', ctx.User);
                role.NewRecord();
                role.Name = `CW2 Reader Role ${suffix}`;
                role.Description = FIXTURE_TAG;
                Assert(await role.Save(), `Failed saving role: ${role.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Roles', role.ID);
                    await role.Delete();
                });

                const userEntity = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
                userEntity.NewRecord();
                userEntity.Name = `cw2-user-${suffix}`;
                userEntity.FirstName = 'CW2';
                userEntity.LastName = suffix;
                userEntity.Email = `cw2-${suffix}@integration.test`;
                userEntity.Type = 'User';
                userEntity.IsActive = true;
                Assert(await userEntity.Save(), `Failed saving user: ${userEntity.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForUser(ctx, userEntity.ID);
                    await deleteRecordChangesForRecord(ctx, 'MJ: Users', userEntity.ID);
                    await userEntity.Delete();
                });

                const userRole = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
                userRole.NewRecord();
                userRole.UserID = userEntity.ID;
                userRole.RoleID = role.ID;
                Assert(await userRole.Save(), `Failed saving user role: ${userRole.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: User Roles', userRole.ID);
                    await userRole.Delete();
                });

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

                const allowedBefore = await providerImpl.CheckPermission(actingUser, 'Graphs', graph.ID, 'Read', ctx.Provider);
                AssertEqual(allowedBefore.Allowed, true, 'Role Read grant must allow Read before user-direct None');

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
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
            }
        },
    },

    // =========================================================================
    // CW3: Slice 0.3 Governance Inversion, D42 Approval Stamps, & Retraction
    // =========================================================================
    {
        Id: `${BUNDLE}.CW3`,
        Name: 'CW3: Slice 0.3 contributor vs steward governance, D42 approval stamps on concepts & edges, and GraphEvidenceRetractor (Approved + Provisional in Knowledge, Approved kept in Canon per D43)',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const suffix = randomUUID().slice(0, 8);
            let failed = false;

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

                // 1. Governance inversion: non-steward writer (with per-graph Use on canonGraph) cannot create Provisional concept
                const contributor = await createPersistedRoleUser(ctx, 'Integration', `cw3-contrib-${suffix}`, cleanups);
                const contribUseGrant = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
                contribUseGrant.NewRecord();
                contribUseGrant.GraphID = canonGraph.ID;
                contribUseGrant.UserID = contributor.ID;
                contribUseGrant.RoleID = null;
                contribUseGrant.PermissionLevel = 'Use';
                Assert(await contribUseGrant.Save(), `Failed granting contributor Use on canonGraph: ${contribUseGrant.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => contribUseGrant.Delete());
                const unapprovedProvisional = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', contributor);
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

                // 2. D42 client-spoof refusal on concept create
                const spoofedConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                spoofedConcept.NewRecord();
                spoofedConcept.GraphID = canonGraph.ID;
                spoofedConcept.ConceptTypeID = policyConceptTypeID;
                spoofedConcept.Name = `CW3 Spoofed Stamp ${suffix}`;
                spoofedConcept.Description = `Spoof test ${suffix}`;
                spoofedConcept.Status = 'Draft';
                spoofedConcept.ApprovalMode = 'Person';
                const spoofSaved = await spoofedConcept.Save();
                if (spoofSaved) cleanups.push(async () => spoofedConcept.Delete());
                Assert(!spoofSaved, 'D42: client-supplied ApprovalMode must be refused even for a steward');

                // 3. Seed throwaway ContentSource -> ContentItem -> ContentItemChunk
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
                        await deleteRecordChangesForRecord(ctx, 'MJ: Graph Concepts', c.ID);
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
                        await deleteRecordChangesForRecord(ctx, 'MJ: Graph Edges', e.ID);
                        const fresh = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                        if (await fresh.InnerLoad(CompositeKey.FromID(e.ID))) {
                            await fresh.Delete();
                        }
                    });
                    return e;
                };

                // 4. Create Approved & Provisional concepts + verify D42 Person stamp on concepts and edges
                const kSingle = await createConcept(knowledgeGraph.ID, 'CW3 Knowledge Single', 'Inferred', 'Approved');
                const kProvisional = await createConcept(knowledgeGraph.ID, 'CW3 Knowledge Provisional', 'Inferred', 'Provisional');
                const kDeclared = await createConcept(knowledgeGraph.ID, 'CW3 Knowledge Declared', 'Declared', 'Approved');
                const cSingle = await createConcept(canonGraph.ID, 'CW3 Canon Single', 'Inferred', 'Approved');

                // D42 check: steward-created Approved concept carries Person stamp
                AssertEqual(cSingle.ApprovalMode, 'Person', 'D42: Approved concept must be stamped ApprovalMode = Person');
                Assert(
                    cSingle.ApprovedByUserID != null && UUIDsEqual(cSingle.ApprovedByUserID, ctx.User.ID),
                    'D42: Approved concept must stamp ApprovedByUserID = steward ID',
                );
                Assert(cSingle.ApprovedAt != null, 'D42: Approved concept must stamp ApprovedAt');

                // Restored (Finding #26): Contributor REFUSED vs Steward ALLOWED editing Approved concept
                const contribEdit = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', contributor);
                Assert(await contribEdit.InnerLoad(CompositeKey.FromID(cSingle.ID)), 'Contributor failed loading Approved concept');
                contribEdit.Description = `Unauthorized edit by contributor ${suffix}`;
                Assert(!(await contribEdit.Save()), 'Contributor MUST be refused editing Description on an Approved concept');
                Assert(
                    (contribEdit.LatestResult?.CompleteMessage ?? '').includes(GRAPH_APPROVE_EDGES_AUTHORIZATION),
                    `Contributor edit refusal must cite '${GRAPH_APPROVE_EDGES_AUTHORIZATION}', got: ${contribEdit.LatestResult?.CompleteMessage}`,
                );

                const stewardEdit = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await stewardEdit.InnerLoad(CompositeKey.FromID(cSingle.ID)), 'Steward failed loading Approved concept');
                stewardEdit.Description = `Authorized edit by steward ${suffix}`;
                Assert(await stewardEdit.Save(), `Steward MUST be allowed editing Description on an Approved concept: ${stewardEdit.LatestResult?.CompleteMessage}`);

                // D42 clear-on-leave check on a scratch concept (Approved -> Proposed clears all 3 stamp columns)
                const stampProbe = await createConcept(canonGraph.ID, 'CW3 Stamp Probe', 'Declared', 'Approved');
                AssertEqual(stampProbe.ApprovalMode, 'Person', 'D42 probe starts stamped Person');
                stampProbe.Status = 'Proposed';
                Assert(await stampProbe.Save(), `D42 probe transition Approved -> Proposed failed: ${stampProbe.LatestResult?.CompleteMessage}`);
                AssertEqual(stampProbe.ApprovalMode, null, 'D42: leaving Approved must clear ApprovalMode');
                AssertEqual(stampProbe.ApprovedByUserID, null, 'D42: leaving Approved must clear ApprovedByUserID');
                AssertEqual(stampProbe.ApprovedAt, null, 'D42: leaving Approved must clear ApprovedAt');

                const e1 = await createSourcedFrom(knowledgeGraph.ID, kSingle.ID, chunkA);
                AssertEqual(e1.ApprovalMode, 'Person', 'D42: steward-approved edge must stamp ApprovalMode = Person');
                Assert(
                    e1.ApprovedByUserID != null && UUIDsEqual(e1.ApprovedByUserID, ctx.User.ID),
                    'D42: steward-approved edge must stamp ApprovedByUserID = steward ID',
                );
                Assert(e1.ApprovedAt != null, 'D42: steward-approved edge must stamp ApprovedAt');

                await createSourcedFrom(knowledgeGraph.ID, kProvisional.ID, chunkA);
                await createSourcedFrom(knowledgeGraph.ID, kDeclared.ID, chunkA);
                await createSourcedFrom(canonGraph.ID, cSingle.ID, chunkA);

                // 5. Retract chunkA across BOTH graphs
                const retractor = new GraphEvidenceRetractor(ctx.Provider, ctx.User);
                const summary = await retractor.RetractChunks([chunkA]);
                Assert(summary.EdgesRemoved >= 4, `Expected >= 4 edges removed, got ${summary.EdgesRemoved}`);
                Assert(summary.ConceptsRemoved >= 2, `Expected >= 2 Knowledge orphan concepts (Approved + Provisional) removed, got ${summary.ConceptsRemoved}`);

                // Verify single-source Provisional concept in Knowledge was removed (Finding #26)
                const provCheck = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                const provStillExists = await provCheck.InnerLoad(CompositeKey.FromID(kProvisional.ID));
                Assert(!provStillExists, 'Single-source Inferred Provisional concept in Knowledge graph MUST be removed on retraction');

                // Edgeless-Approved audit across Knowledge + Canon graphs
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

                const knowledgeInferredEdgeless = edgelessRows.filter(
                    (r) => UUIDsEqual(r.GraphID, knowledgeGraph.ID) && r.Origin === 'Inferred',
                );
                AssertEqual(
                    knowledgeInferredEdgeless.length,
                    0,
                    'Knowledge graph must have 0 edgeless Inferred Approved concepts after retraction',
                );
                Assert(
                    edgelessRows.some((r) => UUIDsEqual(r.ID, kDeclared.ID)),
                    'Declared Approved concept in Knowledge graph must survive evidence retraction',
                );
                Assert(
                    edgelessRows.some((r) => UUIDsEqual(r.ID, cSingle.ID)),
                    'Approved Canon concept must be kept on source retraction per D43',
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
            }
        },
    },

    // =========================================================================
    // CW4: Slice 0.4 Action Approval Reset (networkAccess) & Self-Approval (#27)
    // =========================================================================
    {
        Id: `${BUNDLE}.CW4`,
        Name: 'CW4: Slice 0.4 MJActionEntityServer refuses self-approval even after trivial Description edit by another user (#27) and resets approval on limits.networkAccess toggle (#26)',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);
            let failed = false;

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
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Actions', action.ID);
                    await action.Delete();
                    await deleteRecordChangesForRecord(ctx, 'MJ: Actions', action.ID);
                });

                // 1. Finding #27: A second user makes a trivial Description-only edit —
                //    the original code author (ctx.User) MUST STILL be refused self-approval!
                const otherUser = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
                otherUser.NewRecord();
                otherUser.Name = `cw4-editor-${suffix}`;
                otherUser.FirstName = 'CW4';
                otherUser.LastName = suffix;
                otherUser.Email = `cw4-${suffix}@integration.test`;
                otherUser.Type = 'Owner';
                otherUser.IsActive = true;
                Assert(await otherUser.Save(), `Failed saving second user: ${otherUser.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForUser(ctx, otherUser.ID);
                    await otherUser.Delete();
                });

                const otherUserInfo = new UserInfo(ctx.Provider, {
                    ID: otherUser.ID,
                    Name: otherUser.Name,
                    Email: otherUser.Email,
                    FirstName: otherUser.FirstName,
                    LastName: otherUser.LastName,
                    IsActive: true,
                    Type: 'Owner',
                    UserRoles: ctx.User.UserRoles,
                });

                const trivialEdit = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', otherUserInfo);
                Assert(await trivialEdit.InnerLoad(CompositeKey.FromID(action.ID)), 'Failed loading action for trivial edit');
                trivialEdit.Description = `Trivial cosmetic description tweak ${suffix}`;
                Assert(await trivialEdit.Save(), `Failed saving trivial Description edit: ${trivialEdit.LatestResult?.CompleteMessage}`);

                const selfAttempt = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', ctx.User);
                Assert(await selfAttempt.InnerLoad(CompositeKey.FromID(action.ID)), 'Failed reloading action');
                selfAttempt.CodeApprovalStatus = 'Approved';
                let selfApproved = false;
                let refusalMsg = '';
                try {
                    selfApproved = await selfAttempt.Save();
                    refusalMsg = selfAttempt.LatestResult?.CompleteMessage ?? '';
                } catch (err) {
                    refusalMsg = err instanceof Error ? err.message : String(err);
                }
                Assert(!selfApproved, 'Self-approval by code author MUST remain refused after another user edits Description only');
                Assert(
                    /different user|self-approv|author/i.test(refusalMsg),
                    `Expected self-approval error, got: ${refusalMsg}`,
                );

                // 2. Second user (who did NOT author Code/RuntimeActionConfiguration) approves it
                const secondUserApprove = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', otherUserInfo);
                Assert(await secondUserApprove.InnerLoad(CompositeKey.FromID(action.ID)), 'Failed reloading for peer approval');
                secondUserApprove.CodeApprovalStatus = 'Approved';
                Assert(await secondUserApprove.Save(), `Peer approval by second user should succeed: ${secondUserApprove.LatestResult?.CompleteMessage}`);
                AssertEqual(secondUserApprove.CodeApprovalStatus, 'Approved', 'Precondition: action is Approved');

                // 3. Finding #26: Toggle limits.networkAccess (false -> true) on Approved action -> MUST reset to Pending
                const toggleNet = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', ctx.User);
                Assert(await toggleNet.InnerLoad(CompositeKey.FromID(action.ID)), 'Failed reloading approved action');
                toggleNet.RuntimeActionConfiguration = JSON.stringify({
                    version: 1,
                    steps: [],
                    limits: { networkAccess: true },
                });
                Assert(await toggleNet.Save(), `Failed saving networkAccess toggle: ${toggleNet.LatestResult?.CompleteMessage}`);
                AssertEqual(
                    toggleNet.CodeApprovalStatus,
                    'Pending',
                    'Toggling limits.networkAccess (false -> true) MUST reset CodeApprovalStatus to Pending',
                );
                AssertEqual(
                    toggleNet.CodeApprovedByUserID,
                    null,
                    'Toggling limits.networkAccess MUST clear CodeApprovedByUserID',
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
            }
        },
    },

    // =========================================================================
    // CW5: Slice 0.5 Historical Baseline (Pinned + Re-Scored), D58 Skip, & Anti-Cheat
    // =========================================================================
    {
        Id: `${BUNDLE}.CW5`,
        Name: 'CW5: Historical wave0-real-pipeline-baseline.json pinned & re-scored exactly (live rule-based comparison retired per D56/D59), D58 unconfigured skip, gold-derived stub determinism, and Same As-all anti-cheat',
        Fn: async (ctx: IntegrationCheckContext) => {
            const repoRoot = locateRepoRoot();

            // 1. Unconfigured run skips GraphStage cleanly with zero synthesized concepts or edges (D58). "No model"
            //    is forced (finding 95): the run names an AI configuration that does not exist, so it skips for that
            //    reason whatever models this database has, and the reason is asserted, not just the status.
            const missingConfigurationID = randomUUID();
            const unconfigured = await RunRealPipelineExtraction(REAL_DOCS_GOLD_CORPUS, {
                RepoRoot: repoRoot,
                Provider: ctx.Provider,
                ContextUser: ctx.User,
                AIConfigurationID: missingConfigurationID,
                PersistEvaluationRun: false,
            });
            AssertEqual(unconfigured.Documents.length, 10, 'Expected 10 real repository documents processed');
            for (const doc of unconfigured.Documents) {
                AssertEqual(
                    doc.GraphStageStatus,
                    'Skipped',
                    `${doc.DocumentID}: unconfigured GraphStage must report Outcome.Skipped`,
                );
                Assert(
                    (doc.GraphStageMessage ?? '').includes(missingConfigurationID),
                    `${doc.DocumentID}: GraphStage must skip because AI configuration '${missingConfigurationID}' does not resolve, got '${doc.GraphStageMessage ?? ''}'`,
                );
                AssertEqual(doc.Concepts.length, 0, `${doc.DocumentID}: unconfigured GraphStage must write 0 concepts`);
                AssertEqual(doc.Edges.length, 0, `${doc.DocumentID}: unconfigured GraphStage must write 0 edges`);
            }

            // 2. Gold-derived stub ModelExtractor run: it returns the gold labels (not recorded model output, so not a
            //    D59 replay) and verifies that model-only scoring is repeatable
            const goldDerivedStubExtractor: IGraphModelExtractor = {
                CanResolveModel: async () => ({ Resolved: true }),
                ExtractSection: async (req) => {
                    if (req.Section.Sequence > 0) {
                        return { Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0.001 };
                    }
                    const goldDoc = REAL_DOCS_GOLD_CORPUS.Documents.find((d) => d.DocumentID === req.Section.ContentItemID);
                    const c0 = goldDoc?.Concepts[0];
                    return {
                        Concepts: c0
                            ? [
                                  {
                                      Name: c0.CanonicalName,
                                      ConceptType: c0.ConceptType,
                                      Description: `Gold-derived stub ${c0.CanonicalName}`,
                                      Specification: 'Gold-derived stub specification',
                                      Synonyms: [...c0.Synonyms],
                                      AuthorityTier: goldDoc?.AuthorityTier ?? null,
                                      Confidence: 0.9,
                                      Citations: [],
                                  },
                              ]
                            : [],
                        Edges: [],
                        ModelResolved: true,
                        CostUSD: 0.001,
                    };
                },
            };

            const extracted1 = await RunRealPipelineExtraction(REAL_DOCS_GOLD_CORPUS, {
                RepoRoot: repoRoot,
                Provider: ctx.Provider,
                ContextUser: ctx.User,
                ModelExtractor: goldDerivedStubExtractor,
            });
            const extracted2 = await RunRealPipelineExtraction(REAL_DOCS_GOLD_CORPUS, {
                RepoRoot: repoRoot,
                Provider: ctx.Provider,
                ContextUser: ctx.User,
                ModelExtractor: goldDerivedStubExtractor,
            });

            const report1 = ScoreGoldSetExtraction(REAL_DOCS_GOLD_CORPUS, extracted1, {
                ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
            });
            const report2 = ScoreGoldSetExtraction(REAL_DOCS_GOLD_CORPUS, extracted2, {
                ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
            });
            AssertEqual(report1.DocumentCount, 10, 'Report must cover all 10 real guides');
            AssertEqual(
                JSON.stringify(report1.MicroConceptMetrics),
                JSON.stringify(report2.MicroConceptMetrics),
                'Gold-derived stub extraction metrics must be deterministic across repeated runs',
            );

            // Verify historical wave0-real-pipeline-baseline.json remains intact on disk with pinned Wave 0 numbers
            // and that re-scoring its stored predictions reproduces every metric exactly (D59 / Finding #20).
            const baselinePath = join(
                repoRoot,
                'packages',
                'ContentPipeline',
                'engine',
                'src',
                'evaluation',
                'gold-set',
                'wave0-real-pipeline-baseline.json',
            );
            const savedBaseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Wave0BaselineSnapshot;
            const pinnedMicroConcept = {
                TruePositives: 1,
                FalsePositives: 194,
                FalseNegatives: 32,
                GoldCount: 33,
                PredictedCount: 195,
                Precision: 0.0051,
                Recall: 0.0303,
                F1: 0.0088,
            };
            const pinnedMacroConcept = { DocumentCount: 10, Precision: 0.025, Recall: 0.0333, F1: 0.0286 };
            const pinnedMicroEdge = {
                TruePositives: 0,
                FalsePositives: 150,
                FalseNegatives: 23,
                GoldCount: 23,
                PredictedCount: 150,
                Precision: 0,
                Recall: 0,
                F1: 0,
            };
            const pinnedMacroEdge = { DocumentCount: 10, Precision: 0, Recall: 0, F1: 0 };

            AssertEqual(savedBaseline.ExtractorName, 'Wave0-RealPipeline-Segment-Tag-Graph', 'Saved Wave 0 ExtractorName');
            AssertEqual(savedBaseline.DocumentCount, 10, 'Saved Wave 0 baseline must cover 10 documents');
            AssertEqual(savedBaseline.CollisionCount, 0, 'Saved Wave 0 CollisionCount');
            AssertEqual(
                JSON.stringify(savedBaseline.MicroConceptMetrics),
                JSON.stringify(pinnedMicroConcept),
                'Saved Wave 0 MicroConceptMetrics must match pinned history',
            );
            AssertEqual(
                JSON.stringify(savedBaseline.MacroConceptMetrics),
                JSON.stringify(pinnedMacroConcept),
                'Saved Wave 0 MacroConceptMetrics must match pinned history',
            );
            AssertEqual(
                JSON.stringify(savedBaseline.MicroEdgeMetrics),
                JSON.stringify(pinnedMicroEdge),
                'Saved Wave 0 MicroEdgeMetrics must match pinned history',
            );
            AssertEqual(
                JSON.stringify(savedBaseline.MacroEdgeMetrics),
                JSON.stringify(pinnedMacroEdge),
                'Saved Wave 0 MacroEdgeMetrics must match pinned history',
            );

            const storedCandidate: CandidateExtractionSet = {
                ExtractorName: savedBaseline.ExtractorName,
                Documents: savedBaseline.PerDocumentSummary.map((d) => ({
                    DocumentID: d.DocumentID,
                    Concepts: d.PredictedConcepts,
                    Edges: d.PredictedEdges,
                })),
            };
            // Re-score the frozen historical Wave 0 baseline predictions against the matching v1.1.0 snapshot.
            const rescored = ScoreGoldSetExtraction(REAL_DOCS_GOLD_CORPUS_WAVE0_V1_1, storedCandidate, {
                ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
            });
            AssertEqual(
                JSON.stringify(rescored.MicroConceptMetrics),
                JSON.stringify(savedBaseline.MicroConceptMetrics),
                'Re-scored stored MicroConceptMetrics drifted from wave0-real-pipeline-baseline.json',
            );
            AssertEqual(
                JSON.stringify(rescored.MacroConceptMetrics),
                JSON.stringify(savedBaseline.MacroConceptMetrics),
                'Re-scored stored MacroConceptMetrics drifted from wave0-real-pipeline-baseline.json',
            );
            AssertEqual(
                JSON.stringify(rescored.MicroEdgeMetrics),
                JSON.stringify(savedBaseline.MicroEdgeMetrics),
                'Re-scored stored MicroEdgeMetrics drifted from wave0-real-pipeline-baseline.json',
            );
            AssertEqual(
                JSON.stringify(rescored.MacroEdgeMetrics),
                JSON.stringify(savedBaseline.MacroEdgeMetrics),
                'Re-scored stored MacroEdgeMetrics drifted from wave0-real-pipeline-baseline.json',
            );
            AssertEqual(
                rescored.EquivalenceCollisions.length,
                savedBaseline.CollisionCount,
                'Re-scored stored EquivalenceCollisions count drifted from wave0-real-pipeline-baseline.json',
            );

            // One-to-one anti-cheat: 1 predicted concept + Same As to all gold concepts records collisions and can match at most 1 gold concept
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
            const advReport = ScoreGoldSetExtraction({ ...REAL_DOCS_GOLD_CORPUS, Documents: [doc0] }, adversarial);
            Assert(advReport.EquivalenceCollisions.length > 0, 'Adversarial Same As-all must trigger EquivalenceCollision');
            AssertEqual(advReport.MicroConceptMetrics.TruePositives, 1, 'One-to-one matching caps 1 predicted concept at TP=1');
            Assert(advReport.MicroConceptMetrics.Recall < 0.5, 'Adversarial Same As-all must not inflate recall to 1.0');
        },
    },

    // =========================================================================
    // CW6: RESTORED Slice 0.4 Memory DB Isolation, Cache Preload, Actions & Fetch
    // =========================================================================
    {
        Id: `${BUNDLE}.CW6`,
        Name: 'CW6: Slice 0.4 Memory DB isolation across companies/users (incl. omitted dimensions), AIEngine._agentNotes preload/lifecycle, expired Pending DB archival, BaseFindActionsAction approved-only lookup, and SSRF fetch guard',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const suffix = randomUUID().slice(0, 8);
            let failed = false;

            try {
                // 1. Seed 2 companies, 2 users, 1 agent
                const createCompany = async (label: string): Promise<MJCompanyEntity> => {
                    const c = await ctx.Provider.GetEntityObject<MJCompanyEntity>('MJ: Companies', ctx.User);
                    c.NewRecord();
                    c.Name = `CW6 ${label} ${suffix}`;
                    c.Description = `Canon Wave 0 memory isolation fixture ${FIXTURE_TAG}`;
                    Assert(await c.Save(), `Failed saving company ${label}: ${c.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => c.Delete());
                    return c;
                };
                const acme = await createCompany('Acme');
                const beta = await createCompany('Beta');

                const createUser = async (label: string): Promise<MJUserEntity> => {
                    const u = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
                    u.NewRecord();
                    u.Name = `cw6-${label}-${suffix}`;
                    u.FirstName = 'CW6';
                    u.LastName = `${label}-${suffix}`;
                    u.Email = `cw6-${label}-${suffix}@integration.test`;
                    u.Type = 'User';
                    u.IsActive = true;
                    Assert(await u.Save(), `Failed saving user ${label}: ${u.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await deleteRecordChangesForUser(ctx, u.ID);
                        await deleteRecordChangesForRecord(ctx, 'MJ: Users', u.ID);
                        await u.Delete();
                    });
                    return u;
                };
                const alice = await createUser('alice');
                const bob = await createUser('bob');

                const agent = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
                agent.NewRecord();
                agent.Name = `CW6 Memory Agent ${suffix} ${FIXTURE_TAG}`;
                agent.Status = 'Active';
                agent.InjectNotes = true;
                Assert(await agent.Save(), `Failed saving agent: ${agent.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: AI Agents', agent.ID);
                    await agent.Delete();
                });

                const noteTypeRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: AI Agent Note Types', ExtraFilter: `Name = 'AI'`, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(noteTypeRes.Success && noteTypeRes.Results.length === 1, 'Seeded AI AgentNoteType required');
                const aiNoteTypeId = noteTypeRes.Results[0].ID;

                const noteTable = qTable(ctx, 'AIAgentNote');
                const ids = {
                    globalActive: randomUUID().toUpperCase(),
                    aliceAcmeActive: randomUUID().toUpperCase(),
                    aliceAcmeProvisional: randomUUID().toUpperCase(),
                    bobAcmeActive: randomUUID().toUpperCase(),
                    aliceBetaActive: randomUUID().toUpperCase(),
                    pendingExpired: randomUUID().toUpperCase(),
                };
                const noteRows = [
                    { id: ids.globalActive, agentId: null, userId: null, companyId: null, status: 'Active', expiresAt: null, text: `CW6 Global Active ${suffix}` },
                    { id: ids.aliceAcmeActive, agentId: agent.ID, userId: alice.ID, companyId: acme.ID, status: 'Active', expiresAt: null, text: `CW6 Alice Acme Active ${suffix}` },
                    { id: ids.aliceAcmeProvisional, agentId: agent.ID, userId: alice.ID, companyId: acme.ID, status: 'Provisional', expiresAt: null, text: `CW6 Alice Acme Provisional ${suffix}` },
                    { id: ids.bobAcmeActive, agentId: agent.ID, userId: bob.ID, companyId: acme.ID, status: 'Active', expiresAt: null, text: `CW6 Bob Acme Active ${suffix}` },
                    { id: ids.aliceBetaActive, agentId: agent.ID, userId: alice.ID, companyId: beta.ID, status: 'Active', expiresAt: null, text: `CW6 Alice Beta Active ${suffix}` },
                    { id: ids.pendingExpired, agentId: agent.ID, userId: alice.ID, companyId: acme.ID, status: 'Pending', expiresAt: new Date(Date.now() - 3600 * 1000).toISOString(), text: `CW6 Expired Pending ${suffix}` },
                ];
                // Generate a real local embedding vector (when available) so RefreshNoteEmbeddings indexes
                // our throwaway notes into AIEngine._noteVectorService and FindSimilarAgentNotes exercises
                // the live vector + scope filter path (falling back cleanly to cache when no local model exists).
                await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
                const sampleEmbed = await AIEngine.Instance.EmbedTextLocal(`CW6 ${suffix}`);
                const embedVectorJson = sampleEmbed?.result?.vector?.length
                    ? JSON.stringify(sampleEmbed.result.vector)
                    : '[1,0,0,0]';
                const embedModelId = sampleEmbed?.model?.ID ?? null;

                for (const n of noteRows) {
                    const sqlLit = (v: string | null) => (v === null ? 'NULL' : `'${EscapeSQLString(v)}'`);
                    await execSql(
                        ctx,
                        `INSERT INTO ${noteTable} (${qIdent(ctx, 'ID')}, ${qIdent(ctx, 'AgentID')}, ${qIdent(ctx, 'UserID')}, ${qIdent(ctx, 'CompanyID')}, ${qIdent(ctx, 'AgentNoteTypeID')}, ${qIdent(ctx, 'Type')}, ${qIdent(ctx, 'Note')}, ${qIdent(ctx, 'Status')}, ${qIdent(ctx, 'ProtectionTier')}, ${qIdent(ctx, 'IsAutoGenerated')}, ${qIdent(ctx, 'ExpiresAt')}, ${qIdent(ctx, 'EmbeddingVector')}, ${qIdent(ctx, 'EmbeddingModelID')})
                         VALUES (${sqlLit(n.id)}, ${sqlLit(n.agentId)}, ${sqlLit(n.userId)}, ${sqlLit(n.companyId)}, '${aiNoteTypeId}', 'Preference', ${sqlLit(n.text)}, '${n.status}', 'Standard', ${boolLit(ctx, true)}, ${sqlLit(n.expiresAt)}, ${sqlLit(embedVectorJson)}, ${sqlLit(embedModelId)})`,
                    );
                }
                cleanups.push(async () => {
                    const idList = Object.values(ids).map((id) => `'${id}'`).join(',');
                    await execSql(ctx, `DELETE FROM ${noteTable} WHERE ${qIdent(ctx, 'ID')} IN (${idList})`);
                    await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
                });

                // 2. AIEngine._agentNotes preload excludes Pending and includes Active & Provisional
                await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await AIEngine.Instance.RefreshNoteEmbeddings(ctx.User);
                const cachedIds = new Set(AIEngine.Instance.AgentNotes.map((n) => n.ID.toUpperCase()));
                Assert(cachedIds.has(ids.aliceAcmeActive), 'AIEngine._agentNotes must preload Active notes');
                Assert(cachedIds.has(ids.aliceAcmeProvisional), 'AIEngine._agentNotes must preload Provisional notes');
                Assert(!cachedIds.has(ids.pendingExpired), 'AIEngine._agentNotes must exclude Pending notes');

                // Lifecycle mutation: Pending -> Active -> Archived updates AIEngine preload & note vector service
                const lifecycle = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', ctx.User);
                lifecycle.NewRecord();
                lifecycle.AgentID = agent.ID;
                lifecycle.UserID = alice.ID;
                lifecycle.CompanyID = acme.ID;
                lifecycle.AgentNoteTypeID = aiNoteTypeId;
                lifecycle.Type = 'Preference';
                lifecycle.Note = `CW6 Lifecycle Note ${suffix}`;
                lifecycle.Status = 'Pending';
                Assert(await lifecycle.Save(), `Failed saving lifecycle Pending note: ${lifecycle.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: AI Agent Notes', lifecycle.ID);
                    await lifecycle.Delete();
                });
                await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await AIEngine.Instance.RefreshNoteEmbeddings(ctx.User);
                Assert(!AIEngine.Instance.AgentNotes.some((n) => UUIDsEqual(n.ID, lifecycle.ID)), 'Newly created Pending note must stay out of cache');

                lifecycle.Status = 'Active';
                Assert(await lifecycle.Save(), `Failed transitioning lifecycle note to Active: ${lifecycle.LatestResult?.CompleteMessage}`);
                await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await AIEngine.Instance.RefreshNoteEmbeddings(ctx.User);
                Assert(AIEngine.Instance.AgentNotes.some((n) => UUIDsEqual(n.ID, lifecycle.ID)), 'Active note must enter cache');

                lifecycle.Status = 'Archived';
                Assert(await lifecycle.Save(), `Failed transitioning lifecycle note to Archived: ${lifecycle.LatestResult?.CompleteMessage}`);
                await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
                Assert(!AIEngine.Instance.AgentNotes.some((n) => UUIDsEqual(n.ID, lifecycle.ID)), 'Archived note must be evicted from cache');

                // 3. Isolation across companies and users WITH EACH DIMENSION MISSING via public AIEngine.FindSimilarAgentNotes
                const aliceAcmeMatches = await AIEngine.Instance.FindSimilarAgentNotes(
                    `CW6 Alice Acme ${suffix}`,
                    agent.ID,
                    alice.ID,
                    acme.ID,
                    100,
                    0,
                );
                const aliceAcmeSet = new Set(aliceAcmeMatches.map((m) => m.note.ID.toUpperCase()));
                Assert(aliceAcmeSet.has(ids.aliceAcmeActive), 'Alice+Acme Active note must be visible');
                Assert(aliceAcmeSet.has(ids.aliceAcmeProvisional), 'Alice+Acme Provisional note must be visible');
                Assert(!aliceAcmeSet.has(ids.bobAcmeActive), 'Bob+Acme note must NEVER leak to Alice');
                Assert(!aliceAcmeSet.has(ids.aliceBetaActive), 'Alice+Beta note must NEVER leak to Acme');
                Assert(!aliceAcmeSet.has(ids.pendingExpired), 'Pending note must NEVER appear in FindSimilarAgentNotes');

                // Omitted companyId MUST NOT match company-scoped notes (still admits global note)
                const noCompanyMatches = await AIEngine.Instance.FindSimilarAgentNotes(
                    `CW6 ${suffix}`,
                    agent.ID,
                    alice.ID,
                    undefined,
                    100,
                    0,
                );
                const noCompanySet = new Set(noCompanyMatches.map((m) => m.note.ID.toUpperCase()));
                Assert(!noCompanySet.has(ids.aliceAcmeActive), 'Omitted companyId must reject Acme-scoped note');
                Assert(!noCompanySet.has(ids.aliceBetaActive), 'Omitted companyId must reject Beta-scoped note');
                Assert(noCompanySet.has(ids.globalActive), 'Omitted companyId still admits global note');

                // Omitted userId MUST NOT match user-scoped notes
                const noUserMatches = await AIEngine.Instance.FindSimilarAgentNotes(
                    `CW6 ${suffix}`,
                    agent.ID,
                    undefined,
                    acme.ID,
                    100,
                    0,
                );
                const noUserSet = new Set(noUserMatches.map((m) => m.note.ID.toUpperCase()));
                Assert(!noUserSet.has(ids.aliceAcmeActive), 'Omitted userId must reject user-scoped note');

                // Omitted agentId MUST NOT match agent-scoped notes
                const noAgentMatches = await AIEngine.Instance.FindSimilarAgentNotes(
                    `CW6 ${suffix}`,
                    undefined,
                    alice.ID,
                    acme.ID,
                    100,
                    0,
                );
                const noAgentSet = new Set(noAgentMatches.map((m) => m.note.ID.toUpperCase()));
                Assert(!noAgentSet.has(ids.aliceAcmeActive), 'Omitted agentId must reject agent-scoped note');

                // 4. Expired Pending note lookup from DB (LoadExpiredPendingNotes)
                const expiredRows = await LoadExpiredPendingNotes(new Date().toISOString(), ctx.User);
                Assert(
                    expiredRows.some((r) => UUIDsEqual(r.ID, ids.pendingExpired)),
                    'LoadExpiredPendingNotes must return expired Pending note from live DB',
                );

                // 5. Approved-actions-only lookup query & BaseFindActionsAction.IsExecutableAction against real DB action rows
                const probeAction = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', ctx.User);
                probeAction.NewRecord();
                probeAction.Name = `CW6 Executable Probe ${suffix} ${FIXTURE_TAG}`;
                probeAction.Type = 'Runtime';
                probeAction.Status = 'Active';
                probeAction.CodeApprovalStatus = 'Pending';
                probeAction.RuntimeActionConfiguration = JSON.stringify({ version: 1, steps: [], limits: { networkAccess: false } });
                Assert(await probeAction.Save(), `Failed saving CW6 probe action: ${probeAction.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Actions', probeAction.ID);
                    await probeAction.Delete();
                });
                AssertEqual(BaseFindActionsAction.IsExecutableAction(probeAction), false, 'Pending Runtime action must NOT be executable');

                const approvedOnlyFilter = `ID = '${probeAction.ID}' AND Status = 'Active' AND (Type NOT IN ('Generated', 'Runtime') OR CodeApprovalStatus = 'Approved')`;
                const pendingLookupRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Actions', ExtraFilter: approvedOnlyFilter, ResultType: 'simple', BypassCache: true },
                    ctx.User,
                );
                Assert(pendingLookupRes.Success, `Approved-only lookup query failed: ${pendingLookupRes.ErrorMessage}`);
                AssertEqual(pendingLookupRes.Results.length, 0, 'Approved-only lookup query must exclude Pending Runtime action');

                const actionTable = qTable(ctx, 'Action');
                await execSql(
                    ctx,
                    `UPDATE ${actionTable} SET ${qIdent(ctx, 'CodeApprovalStatus')} = 'Approved' WHERE ${qIdent(ctx, 'ID')} = '${probeAction.ID}'`,
                );
                const approvedProbe = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', ctx.User);
                Assert(await approvedProbe.InnerLoad(CompositeKey.FromID(probeAction.ID)), 'Failed reloading approved probe action');
                AssertEqual(BaseFindActionsAction.IsExecutableAction(approvedProbe), true, 'Approved Runtime action must be executable');

                const approvedLookupRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Actions', ExtraFilter: approvedOnlyFilter, ResultType: 'simple', BypassCache: true },
                    ctx.User,
                );
                Assert(approvedLookupRes.Success, `Approved-only lookup query failed after approval: ${approvedLookupRes.ErrorMessage}`);
                AssertEqual(approvedLookupRes.Results.length, 1, 'Approved-only lookup query must return Approved Runtime action');

                // 6. Sandbox fetch SSRF guard (ValidateSandboxFetchUrl)
                for (const blockedUrl of ['http://169.254.169.254/latest/meta-data/', 'http://127.0.0.1:4000/graphql']) {
                    let blocked = false;
                    try {
                        await ValidateSandboxFetchUrl(blockedUrl);
                    } catch (err) {
                        blocked = /Security Error/i.test(err instanceof Error ? err.message : String(err));
                    }
                    Assert(blocked, `ValidateSandboxFetchUrl must block SSRF target '${blockedUrl}'`);
                }
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
            }
        },
    },

    // =========================================================================
    // CW7: Slice 0.7 Gap Alerts via Real `Get Graph Context` Action
    // =========================================================================
    {
        Id: `${BUNDLE}.CW7`,
        Name: 'CW7: Slice 0.7 Get Graph Context emits Canon Gap Alert on NO_MATCH & AMBIGUOUS_CONCEPT (0 on SUCCESS / ACCESS_DENIED) with non-empty RecordID,Score-only candidates',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const suffix = randomUUID().slice(0, 8);
            const nonce = `cw7nonce${suffix}`;
            const startedAtIso = new Date().toISOString();
            let failed = false;

            try {
                await ActionEngineServer.Instance.Config(false, ctx.User);
                const action = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Get Graph Context');
                Assert(action != null, 'Seeded Get Graph Context action must exist');

                // Clean up ActionExecutionLog rows created during CW7 (both ctx.User and rolelessEntity)
                cleanups.push(async () => {
                    const aelTable = qTable(ctx, 'ActionExecutionLog');
                    await execSql(
                        ctx,
                        `DELETE FROM ${aelTable} WHERE ${qIdent(ctx, 'ActionID')} = '${action!.ID}' AND ${qIdent(ctx, 'StartedAt')} >= '${startedAtIso}'`,
                    );
                });

                const graph = await createThrowawayGraph(ctx, 'Canon', `cw7-${suffix}`, cleanups);

                const ctRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Graph Concept Types', ExtraFilter: `Name = 'Term'`, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(ctRes.Success && ctRes.Results.length > 0, 'Seeded Term GraphConceptType required');
                const termTypeID = ctRes.Results[0].ID;

                const makeConcept = async (name: string, desc: string): Promise<MJGraphConceptEntity> => {
                    const c = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                    c.NewRecord();
                    c.GraphID = graph.ID;
                    c.ConceptTypeID = termTypeID;
                    c.Name = name;
                    c.Description = desc;
                    c.Status = 'Approved';
                    c.Origin = 'Declared';
                    Assert(await c.Save(), `Failed saving concept ${name}: ${c.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await deleteRecordChangesForRecord(ctx, 'MJ: Graph Concepts', c.ID);
                        await c.Delete();
                    });
                    return c;
                };

                await makeConcept(`UniqueZebra${suffix}`, `SECRET_CONCEPT_DESCRIPTION_DO_NOT_LEAK_${suffix}`);
                await makeConcept(`AmbigToken${suffix} Alpha`, `SECRET_AMB1_DESC_${suffix}`);
                await makeConcept(`AmbigToken${suffix} Beta`, `SECRET_AMB2_DESC_${suffix}`);

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const runGraphContext = async (question: string, caller: UserInfo) => {
                    const params = new RunActionParams();
                    params.Action = action!;
                    params.ContextUser = caller;
                    params.Params = [
                        { Name: 'GraphName', Value: graph.Name, Type: 'Input' },
                        { Name: 'Question', Value: question, Type: 'Input' },
                        { Name: 'Depth', Value: 1, Type: 'Input' },
                        // CW7 exercises Wave 0 lexical gap alerts without a semantic search provider;
                        // explicitly opt out of CanonContextResolver (D64 semantic-only) so CW7 remains
                        // deterministic even when the host flag MJ_CANON_CONTEXT_RESOLVER_ENABLED=true.
                        { Name: 'UseCanonContextResolver', Value: false, Type: 'Input' },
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

                // Inspect seeded Graph Context No Match & Graph Context Ambiguous Concept audit rows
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
                    `Expected exactly 2 Canon Gap Alert rows (NO_MATCH + AMBIGUOUS_CONCEPT), got ${logsRes.Results.length}`,
                );

                // Verify Finding #22 & #26: ZERO concept names/descriptions leaked AND ambiguous row has non-empty candidates
                let sawAmbiguousRowWithCandidates = false;
                for (const log of logsRes.Results) {
                    const raw = log.Details ?? '';
                    Assert(!raw.includes(`AmbigToken${suffix} Alpha`), 'AuditLog Details must NOT leak concept name Alpha');
                    Assert(!raw.includes(`AmbigToken${suffix} Beta`), 'AuditLog Details must NOT leak concept name Beta');
                    Assert(!raw.includes(`SECRET_AMB1_DESC_${suffix}`), 'AuditLog Details must NOT leak concept description');
                    Assert(!raw.includes(`SECRET_CONCEPT_DESCRIPTION`), 'AuditLog Details must NOT leak unique concept description');
                    Assert(!raw.includes(deniedQ), 'ACCESS_DENIED must not emit an audit alert');

                    const parsed = JSON.parse(raw) as {
                        resolution?: string;
                        candidates?: Array<Record<string, unknown>>;
                    };
                    if (parsed.resolution === 'AMBIGUOUS_CONCEPT') {
                        Assert(
                            Array.isArray(parsed.candidates) && parsed.candidates.length >= 2,
                            `AMBIGUOUS_CONCEPT audit row must contain >= 2 candidates, got: ${raw}`,
                        );
                        sawAmbiguousRowWithCandidates = true;
                        for (const cand of parsed.candidates!) {
                            const keys = Object.keys(cand).sort();
                            AssertEqual(
                                keys.join(','),
                                'RecordID,Score',
                                `Gap alert candidate must contain ONLY RecordID and Score, got keys: ${keys.join(',')}`,
                            );
                        }
                    }
                }
                Assert(
                    sawAmbiguousRowWithCandidates,
                    'Expected to inspect an AMBIGUOUS_CONCEPT audit row with non-empty candidates array',
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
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
            Assert(guide.includes('GraphPermissionProvider'), 'Guide must document GraphPermissionProvider');
            Assert(guide.includes('ResolveVisibility'), 'Guide must document ResolveVisibility');
            Assert(guide.includes('integration-test-suite'), 'Guide must point to packages/TestingFramework/integration-test-suite');

            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const edgeTypesRes = await rv.RunView<{ Name: string }>(
                { EntityName: 'MJ: Graph Edge Types', ResultType: 'simple' },
                ctx.User,
            );
            Assert(edgeTypesRes.Success, `Failed querying Graph Edge Types: ${edgeTypesRes.ErrorMessage}`);
            const names = new Set(edgeTypesRes.Results.map((r) => r.Name));
            for (const req of ['Same As', 'Supersedes', 'Contradicts', 'SourcedFrom', 'Mentions', 'AuthoritativeFor']) {
                Assert(names.has(req), `Required Graph Edge Type '${req}' must be seeded`);
            }
        },
    },
];

for (const check of CanonWave0Checks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
