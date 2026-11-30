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
 *   - Real-DB D53 action approval: a code-bearing action stays `Pending` through a Type flip to
 *     `Custom` and never reads as Approved Canon; hand-written `Custom` actions are Approved when Active
 *   - Real-DB D55: an approved query with no fingerprint on record stays in `CanonContext`, gets its
 *     fingerprint from the server without a new approval, then leaves when edited and returns when re-approved
 */

import { randomUUID } from 'node:crypto';
import { CompositeKey, RunQuery, RunView, UserInfo, UserRoleInfo, type IRunQueryProvider } from '@memberjunction/core';
import {
    BaseCanonMemberAdapter,
    CanonFingerprintRecording,
    CanonGraphEngine,
    CanonMemberAdapterRegistry,
    CORE_CANON_MEMBER_ADAPTERS,
    GetQueryApprovalStateAsync,
    GraphEngine,
    IsFingerprintRecordedAfterApproval,
    LoadCoreCanonMemberAdapters,
    MJActionEntity,
    MJComponentEntity,
    MJDashboardEntity,
    MJEntityPermissionEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEntity,
    MJQueryCategoryEntity,
    MJQueryEntity,
    MJQueryParameterEntity,
    MJRoleEntity,
    MJUserViewEntity,
    QueryEngine,
    UserCanApproveQueries,
    type CanonMemberEvaluation,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDMap, UUIDsEqual } from '@memberjunction/global';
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

function isRunQueryProvider(provider: object): provider is IRunQueryProvider {
    return typeof Reflect.get(provider, 'RunQuery') === 'function';
}

/** The entities the ordinary editor edits: the query row (Finding 62) and its parameter rows (Finding 70). */
const ORDINARY_EDITOR_ENTITIES = ['MJ: Queries', 'MJ: Query Parameters'];

/**
 * A user who may update queries and their parameter rows but does not hold `Queries: Approve`: an
 * existing role when one qualifies, else a throwaway role granting exactly that.
 */
async function resolveOrdinaryQueryEditorAsync(
    ctx: IntegrationCheckContext,
    suffix: string,
    cleanups: CleanupFn[],
): Promise<UserInfo> {
    const editorEntityInfos = ORDINARY_EDITOR_ENTITIES.map((name) => {
        const info = ctx.Provider.EntityByName(name);
        Assert(info != null, `${name} entity metadata required`);
        return info!;
    });
    const canEditAll = (candidate: UserInfo): boolean =>
        ORDINARY_EDITOR_ENTITIES.every((name) => ctx.Provider.EntityByName(name)?.GetUserPermisions(candidate)?.CanUpdate === true);
    const buildCandidate = (roleId: string): UserInfo =>
        new UserInfo(ctx.Provider, {
            ID: ctx.User.ID,
            Name: ctx.User.Name,
            Email: ctx.User.Email,
            Type: 'User',
            IsActive: true,
            UserRoles: [new UserRoleInfo({ UserID: ctx.User.ID, RoleID: roleId })],
        });

    const roles = [...ctx.Provider.Roles].sort((a, b) => {
        const aIsUi = a.Name?.trim().toLowerCase() === 'ui' ? 0 : 1;
        const bIsUi = b.Name?.trim().toLowerCase() === 'ui' ? 0 : 1;
        return aIsUi - bIsUi;
    });
    for (const role of roles) {
        const candidate = buildCandidate(role.ID);
        if (canEditAll(candidate) && !UserCanApproveQueries(candidate, ctx.Provider)) {
            return candidate;
        }
    }

    const tempRole = await ctx.Provider.GetEntityObject<MJRoleEntity>('MJ: Roles', ctx.User);
    tempRole.NewRecord();
    tempRole.Name = `CW1 U1 QueryEditor ${suffix}`;
    tempRole.Description = `Temporary non-approver editor role for U1.5 ${FIXTURE_TAG}`;
    Assert(await tempRole.Save(), `Failed creating throwaway ordinary editor role: ${tempRole.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesForRecord(ctx, 'MJ: Roles', tempRole.ID);
        await tempRole.Delete();
        await ctx.Provider.Refresh();
    });

    for (const entityInfo of editorEntityInfos) {
        const tempPerm = await ctx.Provider.GetEntityObject<MJEntityPermissionEntity>('MJ: Entity Permissions', ctx.User);
        tempPerm.NewRecord();
        tempPerm.EntityID = entityInfo.ID;
        tempPerm.RoleID = tempRole.ID;
        tempPerm.CanCreate = false;
        tempPerm.CanRead = true;
        tempPerm.CanUpdate = true;
        tempPerm.CanDelete = false;
        tempPerm.Type = 'Allow';
        Assert(await tempPerm.Save(), `Failed creating throwaway ${entityInfo.Name} Update permission: ${tempPerm.LatestResult?.CompleteMessage}`);
        cleanups.push(async () => {
            await deleteRecordChangesForRecord(ctx, 'MJ: Entity Permissions', tempPerm.ID);
            await tempPerm.Delete();
            await ctx.Provider.Refresh();
        });
    }

    await ctx.Provider.Refresh();
    const candidate = buildCandidate(tempRole.ID);
    Assert(
        canEditAll(candidate) && !UserCanApproveQueries(candidate, ctx.Provider),
        'Temporary ordinary role must grant Update on MJ: Queries and MJ: Query Parameters without Queries: Approve',
    );
    return candidate;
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

                const [conceptTypesRes, edgeTypesRes, relatedEdgeTypesRes, graphTypesRes] = await rv.RunViews<{ ID: string; Name: string }>([
                    { EntityName: 'MJ: Graph Concept Types', ExtraFilter: `Name = 'Term'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
                    { EntityName: 'MJ: Graph Edge Types', ExtraFilter: `Name = 'Measures'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
                    { EntityName: 'MJ: Graph Edge Types', ExtraFilter: `Name = 'RelatedTo'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
                    { EntityName: 'MJ: Graph Types', ExtraFilter: `Name = 'Canon'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
                ], ctx.User);
                Assert(conceptTypesRes.Success && conceptTypesRes.Results.length > 0, 'Seeded Term ConceptType required');
                Assert(edgeTypesRes.Success && edgeTypesRes.Results.length > 0, 'Seeded Measures EdgeType required');
                Assert(relatedEdgeTypesRes.Success && relatedEdgeTypesRes.Results.length > 0, 'Seeded RelatedTo EdgeType required');
                Assert(graphTypesRes.Success && graphTypesRes.Results.length > 0, 'Seeded Canon GraphType required');

                const conceptTypeId = conceptTypesRes.Results[0].ID;
                const measuresEdgeTypeId = edgeTypesRes.Results[0].ID;
                const relatedEdgeTypeId = relatedEdgeTypesRes.Results[0].ID;
                const canonGraphTypeId = graphTypesRes.Results[0].ID;
                const queryEntityInfo = ctx.Provider.EntityByName('MJ: Queries');
                const componentEntityInfo = ctx.Provider.EntityByName('MJ: Components');
                const userViewEntityInfo = ctx.Provider.EntityByName('MJ: User Views');
                const dashboardEntityInfo = ctx.Provider.EntityByName('MJ: Dashboards');
                const conceptEntityInfo = ctx.Provider.EntityByName('MJ: Graph Concepts');
                const usersEntityInfo = ctx.Provider.EntityByName('MJ: Users');
                Assert(
                    queryEntityInfo != null &&
                        componentEntityInfo != null &&
                        userViewEntityInfo != null &&
                        dashboardEntityInfo != null &&
                        conceptEntityInfo != null &&
                        usersEntityInfo != null,
                    'Queries, Components, User Views, Dashboards, Users, and Graph Concepts metadata required',
                );

                // 1. Create and approve throwaway fixtures for ALL 4 fingerprinted kinds in real DB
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

                const compSpecV1 = JSON.stringify({ name: `CW1U1Comp_${suffix}`, version: '1.0.0', template: '<div>v1</div>' });
                const compSpecV2 = JSON.stringify({ name: `CW1U1Comp_${suffix}`, version: '1.0.0', template: '<div>v2</div>' });
                const component = await ctx.Provider.GetEntityObject<MJComponentEntity>('MJ: Components', ctx.User);
                component.NewRecord();
                component.Name = `CW1U1Comp_${suffix}`;
                component.Title = `CW1 U1 Component ${suffix} ${FIXTURE_TAG}`;
                component.Version = '1.0.0';
                component.Status = 'Published';
                component.Specification = compSpecV1;
                component.ApprovalStatus = 'Approved';
                Assert(await component.Save(), `Initial approved component save failed: ${component.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Components', component.ID);
                    await component.Delete();
                });
                const reloadedComponent = await ctx.Provider.GetEntityObject<MJComponentEntity>('MJ: Components', ctx.User);
                Assert(await reloadedComponent.InnerLoad(CompositeKey.FromID(component.ID)), 'Failed reloading approved component');
                Assert(Boolean(reloadedComponent.ApprovedFingerprint), 'Approved component save must stamp ApprovedFingerprint on server');

                const userView = await ctx.Provider.GetEntityObject<MJUserViewEntity>('MJ: User Views', ctx.User);
                userView.NewRecord();
                userView.Name = `CW1 U1 View ${suffix} ${FIXTURE_TAG}`;
                userView.UserID = ctx.User.ID;
                userView.EntityID = usersEntityInfo!.ID;
                userView.IsShared = true;
                userView.WhereClause = 'IsActive = 1';
                userView.ApprovalStatus = 'Approved';
                Assert(await userView.Save(), `Initial approved user view save failed: ${userView.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: User Views', userView.ID);
                    await userView.Delete();
                });
                const reloadedUserView = await ctx.Provider.GetEntityObject<MJUserViewEntity>('MJ: User Views', ctx.User);
                Assert(await reloadedUserView.InnerLoad(CompositeKey.FromID(userView.ID)), 'Failed reloading approved user view');
                Assert(Boolean(reloadedUserView.ApprovedFingerprint), 'Approved user view save must stamp ApprovedFingerprint on server');

                const dashUiV1 = JSON.stringify({ layout: 'grid', widgets: ['u1-v1'] });
                const dashUiV2 = JSON.stringify({ layout: 'grid', widgets: ['u1-v2'] });
                const dashboard = await ctx.Provider.GetEntityObject<MJDashboardEntity>('MJ: Dashboards', ctx.User);
                dashboard.NewRecord();
                dashboard.Name = `CW1 U1 Dashboard ${suffix} ${FIXTURE_TAG}`;
                dashboard.UserID = ctx.User.ID;
                dashboard.Type = 'Config';
                dashboard.Scope = 'Global';
                dashboard.UIConfigDetails = dashUiV1;
                dashboard.ApprovalStatus = 'Approved';
                Assert(await dashboard.Save(), `Initial approved dashboard save failed: ${dashboard.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Dashboards', dashboard.ID);
                    await dashboard.Delete();
                });
                const reloadedDashboard = await ctx.Provider.GetEntityObject<MJDashboardEntity>('MJ: Dashboards', ctx.User);
                Assert(await reloadedDashboard.InnerLoad(CompositeKey.FromID(dashboard.ID)), 'Failed reloading approved dashboard');
                Assert(Boolean(reloadedDashboard.ApprovedFingerprint), 'Approved dashboard save must stamp ApprovedFingerprint on server');

                // 2. Create throwaway Approved Concept + Edges on primary 'MJ Canon' graph (StaleMemberPolicy='Hide')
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

                const createPrimaryEdge = async (edgeTypeId: string, sourceEntityId: string, sourceRecordId: string): Promise<void> => {
                    const e = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                    e.NewRecord();
                    e.GraphID = primaryGraph!.ID;
                    e.EdgeTypeID = edgeTypeId;
                    e.SourceEntityID = sourceEntityId;
                    e.SourceRecordID = sourceRecordId;
                    e.TargetEntityID = conceptEntityInfo!.ID;
                    e.TargetRecordID = concept.ID;
                    e.Status = 'Approved';
                    e.Origin = 'Declared';
                    e.Weight = 0.95;
                    Assert(await e.Save(), `Failed saving throwaway edge (${sourceEntityId}): ${e.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await deleteRecordChangesForRecord(ctx, 'MJ: Graph Edges', e.ID);
                        await e.Delete();
                    });
                };

                await createPrimaryEdge(measuresEdgeTypeId, queryEntityInfo!.ID, query.ID);
                await createPrimaryEdge(relatedEdgeTypeId, componentEntityInfo!.ID, component.ID);
                await createPrimaryEdge(relatedEdgeTypeId, userViewEntityInfo!.ID, userView.ID);
                await createPrimaryEdge(relatedEdgeTypeId, dashboardEntityInfo!.ID, dashboard.ID);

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

                const fingerprintedFixtures: ReadonlyArray<{ EntityName: string; RecordID: string }> = [
                    { EntityName: 'MJ: Queries', RecordID: query.ID },
                    { EntityName: 'MJ: Components', RecordID: component.ID },
                    { EntityName: 'MJ: User Views', RecordID: userView.ID },
                    { EntityName: 'MJ: Dashboards', RecordID: dashboard.ID },
                ];

                const indexNodesByRecordId = <T extends { EntityName: string; RecordID: string }>(
                    nodes: readonly T[],
                ): UUIDMap<T[]> => {
                    const map = new UUIDMap<T[]>();
                    for (const n of nodes) {
                        const list = map.Get(n.RecordID) ?? [];
                        list.push(n);
                        map.Set(n.RecordID, list);
                    }
                    return map;
                };

                // 3. Before edit: all 4 fingerprinted kinds appear in CanonContext with CanonState === 'Approved'
                //    and RenderCanonDocument includes the approved query under Governed Ground-Truth Queries.
                const initialContext = await CanonGraphEngine.Instance.CanonContext(
                    conceptToken,
                    { GraphName: canonGraphName, Depth: 2 },
                    ctx.User,
                    ctx.Provider,
                );
                const initialNodesById = indexNodesByRecordId(initialContext.Nodes);
                for (const item of fingerprintedFixtures) {
                    const found = (initialNodesById.Get(item.RecordID) ?? []).find((n) => n.EntityName === item.EntityName);
                    Assert(found != null, `Approved ${item.EntityName} must appear in CanonContext before definition edit`);
                    AssertEqual(found!.CanonState, 'Approved', `Initial ${item.EntityName} node CanonState must be Approved`);
                }
                const initialDoc = await CanonGraphEngine.Instance.RenderCanonDocument(ctx.User, {
                    GraphName: canonGraphName,
                    Question: conceptToken,
                    Provider: ctx.Provider,
                });
                Assert(initialDoc.includes(query.Name), 'RenderCanonDocument must include approved query before edit');

                // 4. Unratified definition edits after approval (keep Status/ApprovalStatus='Approved'): Approved -> Stale
                reloadedApprovedQuery.SQL = editedSql;
                Assert(
                    await reloadedApprovedQuery.Save(FixtureQuerySaveOptions()),
                    `Post-approval query edit save failed: ${reloadedApprovedQuery.LatestResult?.CompleteMessage}`,
                );
                reloadedComponent.Specification = compSpecV2;
                Assert(
                    await reloadedComponent.Save(),
                    `Post-approval component edit save failed: ${reloadedComponent.LatestResult?.CompleteMessage}`,
                );
                reloadedUserView.WhereClause = 'IsActive = 0';
                Assert(
                    await reloadedUserView.Save(),
                    `Post-approval user view edit save failed: ${reloadedUserView.LatestResult?.CompleteMessage}`,
                );
                reloadedDashboard.UIConfigDetails = dashUiV2;
                Assert(
                    await reloadedDashboard.Save(),
                    `Post-approval dashboard edit save failed: ${reloadedDashboard.LatestResult?.CompleteMessage}`,
                );
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const queryAdapter = CanonMemberAdapterRegistry.Instance.GetAdapter('MJ: Queries')!;
                const cachedEditedQuery = QueryEngine.Instance.FindQueryByID(query.ID)!;
                const staleEval = await queryAdapter.Evaluate(cachedEditedQuery, { Provider: ctx.Provider });
                AssertEqual(staleEval.State, 'Stale', 'Edited query must evaluate to Stale without re-approval');

                // All 4 stale kinds must disappear from CanonContext (primary graph ceiling is 'Hide') even if caller passes 'Show With Warning',
                // and RenderCanonDocument must omit the stale query from Governed Ground-Truth Queries (Finding 46).
                const staleHiddenContext = await CanonGraphEngine.Instance.CanonContext(
                    conceptToken,
                    { GraphName: canonGraphName, Depth: 2 },
                    ctx.User,
                    ctx.Provider,
                );
                const blockedCallerOverrideContext = await CanonGraphEngine.Instance.CanonContext(
                    conceptToken,
                    { GraphName: canonGraphName, Depth: 2, StaleMemberPolicy: 'Show With Warning' },
                    ctx.User,
                    ctx.Provider,
                );
                const staleHiddenById = indexNodesByRecordId(staleHiddenContext.Nodes);
                const blockedCallerById = indexNodesByRecordId(blockedCallerOverrideContext.Nodes);
                for (const item of fingerprintedFixtures) {
                    Assert(
                        !(staleHiddenById.Get(item.RecordID) ?? []).some((n) => n.EntityName === item.EntityName),
                        `Stale ${item.EntityName} must disappear from CanonContext after unratified edit`,
                    );
                    Assert(
                        !(blockedCallerById.Get(item.RecordID) ?? []).some((n) => n.EntityName === item.EntityName),
                        `D20 graph ceiling Hide must block caller Show With Warning for stale ${item.EntityName}`,
                    );
                }
                const staleDoc = await CanonGraphEngine.Instance.RenderCanonDocument(ctx.User, {
                    GraphName: canonGraphName,
                    Question: conceptToken,
                    Provider: ctx.Provider,
                });
                Assert(!staleDoc.includes(query.Name), 'RenderCanonDocument must hide stale edited query under default Hide policy (Finding 46)');

                // D20 'Show With Warning' on warnGraph surfaces CanonState='Stale', StaleWarning, and pre-edit Record Changes snapshot
                const warnSubgraph = await GraphEngine.Instance.Subgraph(
                    warnGraph.Name,
                    [{ EntityName: 'MJ: Graph Concepts', RecordID: warnConcept.ID }],
                    { Depth: 1 },
                    ctx.User,
                    ctx.Provider,
                );
                const staleWarnNode = warnSubgraph.Nodes.find((n) => n.EntityName === 'MJ: Queries' && UUIDsEqual(n.RecordID, query.ID));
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
                    !callerTightenedSubgraph.Nodes.some((n) => n.EntityName === 'MJ: Queries' && UUIDsEqual(n.RecordID, query.ID)),
                    'D20 Show With Warning graph must honor caller StaleMemberPolicy=Hide',
                );

                // 5. Re-approve all 4 edited kinds (Pending -> Approved stamps new ApprovedFingerprint) -> all 4 reappear in CanonContext
                reloadedApprovedQuery.Status = 'Pending';
                Assert(
                    await reloadedApprovedQuery.Save(FixtureQuerySaveOptions()),
                    `Re-approval query Pending save failed: ${reloadedApprovedQuery.LatestResult?.CompleteMessage}`,
                );
                reloadedApprovedQuery.Status = 'Approved';
                Assert(
                    await reloadedApprovedQuery.Save(FixtureQuerySaveOptions()),
                    `Re-approval query Approved save failed: ${reloadedApprovedQuery.LatestResult?.CompleteMessage}`,
                );
                reloadedComponent.ApprovalStatus = 'Pending';
                Assert(await reloadedComponent.Save(), `Re-approval component Pending save failed: ${reloadedComponent.LatestResult?.CompleteMessage}`);
                reloadedComponent.ApprovalStatus = 'Approved';
                Assert(await reloadedComponent.Save(), `Re-approval component Approved save failed: ${reloadedComponent.LatestResult?.CompleteMessage}`);
                reloadedUserView.ApprovalStatus = 'Pending';
                Assert(await reloadedUserView.Save(), `Re-approval user view Pending save failed: ${reloadedUserView.LatestResult?.CompleteMessage}`);
                reloadedUserView.ApprovalStatus = 'Approved';
                Assert(await reloadedUserView.Save(), `Re-approval user view Approved save failed: ${reloadedUserView.LatestResult?.CompleteMessage}`);
                reloadedDashboard.ApprovalStatus = 'Pending';
                Assert(await reloadedDashboard.Save(), `Re-approval dashboard Pending save failed: ${reloadedDashboard.LatestResult?.CompleteMessage}`);
                reloadedDashboard.ApprovalStatus = 'Approved';
                Assert(await reloadedDashboard.Save(), `Re-approval dashboard Approved save failed: ${reloadedDashboard.LatestResult?.CompleteMessage}`);
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const reapprovedContext = await CanonGraphEngine.Instance.CanonContext(
                    conceptToken,
                    { GraphName: canonGraphName, Depth: 2 },
                    ctx.User,
                    ctx.Provider,
                );
                const reapprovedById = indexNodesByRecordId(reapprovedContext.Nodes);
                for (const item of fingerprintedFixtures) {
                    const reapprovedNode = (reapprovedById.Get(item.RecordID) ?? []).find((n) => n.EntityName === item.EntityName);
                    Assert(reapprovedNode != null, `Re-approved ${item.EntityName} must reappear in CanonContext`);
                    AssertEqual(reapprovedNode!.CanonState, 'Approved', `Re-approved ${item.EntityName} must report CanonState=Approved`);
                    Assert(reapprovedNode!.StaleWarning === undefined, `Re-approved ${item.EntityName} must not carry StaleWarning`);
                }
                const reapprovedDoc = await CanonGraphEngine.Instance.RenderCanonDocument(ctx.User, {
                    GraphName: canonGraphName,
                    Question: conceptToken,
                    Provider: ctx.Provider,
                });
                Assert(reapprovedDoc.includes(query.Name), 'RenderCanonDocument must restore re-approved query under Governed Ground-Truth Queries');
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
        Id: `${BUNDLE}.U1_3`,
        Name: 'U1.3: D53 — code-bearing actions stay Pending through a Type flip to Custom and never read as Approved Canon; hand-written Custom actions are Approved when Active',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);
            let failed = false;
            try {
                LoadCoreCanonMemberAdapters();
                const adapter = CanonMemberAdapterRegistry.Instance.GetAdapter('MJ: Actions');
                Assert(adapter != null, 'Registry must resolve the core MJ: Actions adapter');

                const createAction = async (label: string, type: MJActionEntity['Type'], code: string | null): Promise<MJActionEntity> => {
                    const action = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', ctx.User);
                    action.NewRecord();
                    action.Name = `CW1 U1 ${label} ${suffix} ${FIXTURE_TAG}`;
                    action.Type = type;
                    action.Status = 'Active';
                    action.Code = code;
                    // CodeLocked keeps the server from generating code for the Generated fixture.
                    action.CodeLocked = code !== null;
                    action.CodeApprovalStatus = 'Approved';
                    Assert(await action.Save(), `Failed creating ${label} action: ${action.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await deleteRecordChangesForRecord(ctx, 'MJ: Actions', action.ID);
                        await action.Delete();
                    });
                    return action;
                };

                // A new Generated action enters Pending even when the caller asks for Approved.
                const generated = await createAction('Generated', 'Generated', `return { Success: true, Marker: '${suffix}' };`);
                AssertEqual(generated.CodeApprovalStatus, 'Pending', 'D53: a new Generated action must be forced to Pending by the server');

                // Flipping Type to Custom (and editing Code) must not lift the approval gate (Finding 51).
                generated.Type = 'Custom';
                generated.Code = `return { Success: true, Marker: '${suffix}-edited' };`;
                generated.CodeApprovalStatus = 'Approved';
                Assert(await generated.Save(), `Failed saving the Type flip: ${generated.LatestResult?.CompleteMessage}`);
                AssertEqual(generated.CodeApprovalStatus, 'Pending', 'Finding 51: Generated -> Custom with a Code edit must stay Pending');
                Assert(generated.CodeApprovedByUserID == null, 'Finding 51: the Type flip must clear CodeApprovedByUserID');
                const flippedEvaluation = await adapter!.Evaluate(generated);
                Assert(flippedEvaluation.State !== 'Approved', `D53: a Custom action carrying unapproved code must not be Approved Canon (got ${flippedEvaluation.State})`);

                // A hand-written Custom action (no stored code, no runtime configuration) is Approved when Active.
                const handWritten = await createAction('HandWritten', 'Custom', null);
                const handWrittenEvaluation = await adapter!.Evaluate(handWritten);
                AssertEqual(handWrittenEvaluation.State, 'Approved', 'D53: an Active hand-written Custom action must be Approved Canon');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
            }
        },
    },
    {
        Id: `${BUNDLE}.U1_4`,
        Name: 'U1.4: D55 — an approved query with no fingerprint stays in CanonContext, gets its fingerprint from the server without a new approval, then leaves when edited and returns when re-approved',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const suffix = randomUUID().slice(0, 8);
            const conceptToken = `CanonU1D55Term_${suffix}`;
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

                // 1. An approved query, then its fingerprint cleared the way a migration-seeded approval has none.
                const categoryId = await resolveQueryCategoryId(ctx, suffix, cleanups);
                const query = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                query.NewRecord();
                query.Name = `CW1 U1 D55 Query ${suffix} ${FIXTURE_TAG}`;
                query.CategoryID = categoryId;
                query.SQL = `SELECT 1 AS HealthCheck -- u1-d55-${suffix}-v1`;
                query.Status = 'Approved';
                Assert(await query.Save(FixtureQuerySaveOptions()), `Approved query save failed: ${query.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Queries', query.ID);
                    await query.Delete(FixtureQuerySaveOptions());
                });
                const p = ctx.Provider as IntegrationCheckContext['Provider'] & SqlExecProvider;
                Assert(typeof p.ExecuteSQL === 'function', 'D55 fixture needs a SQL-capable provider');
                const isPg = p.PlatformKey === 'postgresql';
                const schema = ctx.Schema || '__mj';
                const queryTable = isPg ? `"${schema}"."Query"` : `[${schema}].[Query]`;
                const fpColumn = isPg ? '"ApprovedFingerprint"' : '[ApprovedFingerprint]';
                const idColumn = isPg ? '"ID"' : '[ID]';
                await p.ExecuteSQL!(`UPDATE ${queryTable} SET ${fpColumn} = NULL WHERE ${idColumn} = '${EscapeSQLString(query.ID)}'`);
                const seeded = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                Assert(await seeded.InnerLoad(CompositeKey.FromID(query.ID)), 'Failed reloading the seeded query');
                Assert(seeded.ApprovedFingerprint == null && seeded.Status === 'Approved', 'Fixture: the query must be Approved with no fingerprint on record');
                const approvedBy = seeded.ApprovedByUserID;
                const approvedAt = seeded.ApprovedAt?.getTime() ?? null;
                Assert(approvedBy != null && approvedAt != null, 'Fixture: the approval must name an approver and a time');

                const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                concept.NewRecord();
                concept.GraphID = primaryGraph!.ID;
                concept.ConceptTypeID = conceptTypesRes.Results[0].ID;
                concept.Name = conceptToken;
                concept.Description = `Wave 1 D55 test concept ${suffix}`;
                concept.Status = 'Approved';
                concept.Origin = 'Declared';
                Assert(await concept.Save(), `Failed saving the D55 concept: ${concept.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Graph Concepts', concept.ID);
                    await concept.Delete();
                });
                const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                edge.NewRecord();
                edge.GraphID = primaryGraph!.ID;
                edge.EdgeTypeID = edgeTypesRes.Results[0].ID;
                edge.SourceEntityID = queryEntityInfo!.ID;
                edge.SourceRecordID = query.ID;
                edge.TargetEntityID = conceptEntityInfo!.ID;
                edge.TargetRecordID = concept.ID;
                edge.Status = 'Approved';
                edge.Origin = 'Declared';
                edge.Weight = 0.95;
                Assert(await edge.Save(), `Failed saving the D55 Measures edge: ${edge.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Graph Edges', edge.ID);
                    await edge.Delete();
                });

                const queryStateInContext = async (): Promise<string | null> => {
                    const context = await CanonGraphEngine.Instance.CanonContext(conceptToken, { GraphName: canonGraphName, Depth: 2 }, ctx.User, ctx.Provider);
                    const node = context.Nodes.find((n) => n.EntityName === 'MJ: Queries' && UUIDsEqual(n.RecordID, query.ID));
                    return node ? node.CanonState ?? 'Approved' : null;
                };

                // 2. No fingerprint on record: still in CanonContext as Approved, and the server records the fingerprint.
                CanonFingerprintRecording.Instance.Reset();
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
                AssertEqual(await queryStateInContext(), 'Approved', 'D55: an approved query with no fingerprint must stay in CanonContext as Approved');
                await CanonFingerprintRecording.Instance.WhenIdle();

                const recorded = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                Assert(await recorded.InnerLoad(CompositeKey.FromID(query.ID)), 'Failed reloading the recorded query');
                Assert(IsFingerprintRecordedAfterApproval(recorded.ApprovedFingerprint), `D55: the server must record the fingerprint, marked as recorded after the approval (got ${recorded.ApprovedFingerprint})`);
                AssertEqual(await GetQueryApprovalStateAsync(recorded), 'Current', 'D55: the recorded fingerprint must match the definition as it stood');
                Assert(UUIDsEqual(recorded.ApprovedByUserID, approvedBy), 'D55: recording must not change the approver');
                AssertEqual(recorded.ApprovedAt?.getTime() ?? null, approvedAt, 'D55: recording must not change the approval time');
                AssertEqual(recorded.Status, 'Approved', 'D55: recording must not change the status');
                const history = await rv.RunView<{ ChangesJSON: string | null }>({
                    EntityName: 'MJ: Record Changes',
                    ExtraFilter: `EntityID = '${queryEntityInfo!.ID}' AND LOWER(RecordID) IN ('${EscapeSQLString(query.ID.toLowerCase())}', 'id|${EscapeSQLString(query.ID.toLowerCase())}')`,
                    OrderBy: 'ChangedAt DESC',
                    MaxRows: 1,
                    Fields: ['ChangesJSON'],
                    ResultType: 'simple',
                }, ctx.User);
                Assert(history.Success, `D55: reading MJ: Record Changes failed: ${history.ErrorMessage}`);
                Assert(history.Results.length > 0, 'D55: fingerprint recording must produce an MJ: Record Changes row');
                const rawChanges = history.Results[0].ChangesJSON;
                Assert(typeof rawChanges === 'string' && rawChanges.trim().length > 0, 'D55: latest MJ: Record Changes row must carry ChangesJSON');
                interface RecordChangeFieldEntry {
                    oldValue?: string | number | boolean | null;
                    newValue?: string | number | boolean | null;
                }
                const changes = JSON.parse(rawChanges!) as Record<string, RecordChangeFieldEntry>;
                Assert('ApprovedFingerprint' in changes, 'D55: the latest history entry must record ApprovedFingerprint');
                Assert(
                    !('ApprovedAt' in changes) && !('ApprovedByUserID' in changes) && !('Status' in changes),
                    'D55: the fingerprint write must not appear in the history as a new approval',
                );

                // 3. From now on an edit makes it stale (hidden under 'Hide'), and re-approval returns it.
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                AssertEqual(await queryStateInContext(), 'Approved', 'D55: after recording, the query must stay Approved');
                recorded.SQL = `SELECT 2 AS HealthCheck -- u1-d55-${suffix}-v2`;
                Assert(await recorded.Save(FixtureQuerySaveOptions()), `Post-recording edit failed: ${recorded.LatestResult?.CompleteMessage}`);
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                AssertEqual(await queryStateInContext(), null, 'D55: an edit after the fingerprint was recorded must remove the query from CanonContext');

                recorded.Status = 'Pending';
                Assert(await recorded.Save(FixtureQuerySaveOptions()), `Re-approval Pending save failed: ${recorded.LatestResult?.CompleteMessage}`);
                recorded.Status = 'Approved';
                Assert(await recorded.Save(FixtureQuerySaveOptions()), `Re-approval save failed: ${recorded.LatestResult?.CompleteMessage}`);
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                AssertEqual(await queryStateInContext(), 'Approved', 'D55: re-approval must return the query to CanonContext');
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
        Id: `${BUNDLE}.U1_5`,
        Name: 'U1.5: Findings 62, 63 & 70 — pre-edit fingerprint recording on an ordinary-user query or parameter edit before evaluation (with an unedited sibling as positive control), and approved-query run gate recording',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const suffix = randomUUID().slice(0, 8);
            const conceptToken = `CanonU1F62Term_${suffix}`;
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
                const runQueryProvider = ctx.Provider;
                if (!isRunQueryProvider(runQueryProvider)) {
                    throw new Error('ctx.Provider must implement RunQuery');
                }
                const rq = new RunQuery(runQueryProvider);

                const p = ctx.Provider as IntegrationCheckContext['Provider'] & SqlExecProvider;
                Assert(typeof p.ExecuteSQL === 'function', 'Finding 62/63 fixture needs a SQL-capable provider');
                const isPg = p.PlatformKey === 'postgresql';
                const schema = ctx.Schema || '__mj';
                const queryTable = isPg ? `"${schema}"."Query"` : `[${schema}].[Query]`;
                const fpColumn = isPg ? '"ApprovedFingerprint"' : '[ApprovedFingerprint]';
                const idColumn = isPg ? '"ID"' : '[ID]';

                const categoryId = await resolveQueryCategoryId(ctx, suffix, cleanups);
                const ordinaryUser = await resolveOrdinaryQueryEditorAsync(ctx, suffix, cleanups);

                // Finding 62: Approved query with no fingerprint edited by an ordinary user BEFORE any Canon evaluation -> leaves CanonContext.
                const q62 = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                q62.NewRecord();
                q62.Name = `CW1 U1 F62 Query ${suffix} ${FIXTURE_TAG}`;
                q62.CategoryID = categoryId;
                q62.SQL = `SELECT 1 AS HealthCheck -- u1-f62-${suffix}-v1`;
                q62.Status = 'Approved';
                Assert(await q62.Save(FixtureQuerySaveOptions()), `F62 approved query save failed: ${q62.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Queries', q62.ID);
                    await q62.Delete(FixtureQuerySaveOptions());
                });
                await p.ExecuteSQL!(`UPDATE ${queryTable} SET ${fpColumn} = NULL WHERE ${idColumn} = '${EscapeSQLString(q62.ID)}'`);

                const concept62 = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                concept62.NewRecord();
                concept62.GraphID = primaryGraph!.ID;
                concept62.ConceptTypeID = conceptTypesRes.Results[0].ID;
                concept62.Name = conceptToken;
                concept62.Description = `Wave 1 Finding 62 test concept ${suffix}`;
                concept62.Status = 'Approved';
                concept62.Origin = 'Declared';
                Assert(await concept62.Save(), `Failed saving F62 concept: ${concept62.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Graph Concepts', concept62.ID);
                    await concept62.Delete();
                });

                const edge62 = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                edge62.NewRecord();
                edge62.GraphID = primaryGraph!.ID;
                edge62.EdgeTypeID = edgeTypesRes.Results[0].ID;
                edge62.SourceEntityID = queryEntityInfo!.ID;
                edge62.SourceRecordID = q62.ID;
                edge62.TargetEntityID = conceptEntityInfo!.ID;
                edge62.TargetRecordID = concept62.ID;
                edge62.Status = 'Approved';
                edge62.Origin = 'Declared';
                edge62.Weight = 0.95;
                Assert(await edge62.Save(), `Failed saving F62 edge: ${edge62.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Graph Edges', edge62.ID);
                    await edge62.Delete();
                });

                /** An Approved query with its fingerprint cleared, linked to concept62 by an approved Measures edge. */
                const createSeededApprovedQueryAsync = async (label: string, sql: string): Promise<MJQueryEntity> => {
                    const q = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                    q.NewRecord();
                    q.Name = `CW1 U1 ${label} Query ${suffix} ${FIXTURE_TAG}`;
                    q.CategoryID = categoryId;
                    q.SQL = sql;
                    q.Status = 'Approved';
                    Assert(await q.Save(FixtureQuerySaveOptions()), `${label} approved query save failed: ${q.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await deleteRecordChangesForRecord(ctx, 'MJ: Queries', q.ID);
                        await q.Delete(FixtureQuerySaveOptions());
                    });
                    await p.ExecuteSQL!(`UPDATE ${queryTable} SET ${fpColumn} = NULL WHERE ${idColumn} = '${EscapeSQLString(q.ID)}'`);
                    const e = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                    e.NewRecord();
                    e.GraphID = primaryGraph!.ID;
                    e.EdgeTypeID = edgeTypesRes.Results[0].ID;
                    e.SourceEntityID = queryEntityInfo!.ID;
                    e.SourceRecordID = q.ID;
                    e.TargetEntityID = conceptEntityInfo!.ID;
                    e.TargetRecordID = concept62.ID;
                    e.Status = 'Approved';
                    e.Origin = 'Declared';
                    e.Weight = 0.95;
                    Assert(await e.Save(), `Failed saving ${label} edge: ${e.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await deleteRecordChangesForRecord(ctx, 'MJ: Graph Edges', e.ID);
                        await e.Delete();
                    });
                    return q;
                };
                // Finding 73: the positive control — same concept, same edge, same cleared fingerprint, never edited.
                const sibling = await createSeededApprovedQueryAsync('F62 Sibling', `SELECT 3 AS HealthCheck -- u1-f62-sibling-${suffix}`);
                // Finding 70: a query with a parameter row, for the parameter edit below.
                const q70 = await createSeededApprovedQueryAsync('F70 Param', `SELECT {{ Region | sqlString }} AS RegionVal -- u1-f70-${suffix}`);

                CanonFingerprintRecording.Instance.Reset();
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                // Edit as an ordinary user BEFORE any CanonContext evaluation runs.
                const q62AsOrdinary = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ordinaryUser);
                Assert(await q62AsOrdinary.InnerLoad(CompositeKey.FromID(q62.ID)), 'Failed loading F62 query as ordinary user');
                Assert(q62AsOrdinary.ApprovedFingerprint == null, 'Fixture: F62 query must start with no ApprovedFingerprint');
                q62AsOrdinary.SQL = `SELECT 2 AS HealthCheck -- u1-f62-${suffix}-v2`;
                Assert(await q62AsOrdinary.Save(FixtureQuerySaveOptions()), `F62 ordinary-user edit failed: ${q62AsOrdinary.LatestResult?.CompleteMessage}`);
                Assert(
                    IsFingerprintRecordedAfterApproval(q62AsOrdinary.ApprovedFingerprint),
                    `Finding 62: ordinary-user edit must record pre-edit stored fingerprint before saving (got ${q62AsOrdinary.ApprovedFingerprint})`,
                );

                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                const contextAfterOrdinaryEdit = await CanonGraphEngine.Instance.CanonContext(
                    conceptToken,
                    { GraphName: canonGraphName, Depth: 2 },
                    ctx.User,
                    ctx.Provider,
                );
                const queryInContext = (nodes: typeof contextAfterOrdinaryEdit.Nodes, id: string): boolean =>
                    nodes.some((n) => n.EntityName === 'MJ: Queries' && UUIDsEqual(n.RecordID, id));
                Assert(
                    queryInContext(contextAfterOrdinaryEdit.Nodes, sibling.ID),
                    'Finding 73 positive control: the unedited sibling query on the same concept, edge and depth must be in CanonContext',
                );
                Assert(
                    !queryInContext(contextAfterOrdinaryEdit.Nodes, q62.ID),
                    'Finding 62: pre-evaluation ordinary-user edit on unrecorded Approved query must make it Stale and leave CanonContext',
                );
                // Finding 75: that evaluation started recording q70's fingerprint in the background (D55).
                // Wait for it to finish, then clear q70's fingerprint again, so the parameter edit below
                // starts from "none on record" whatever the timing.
                await CanonFingerprintRecording.Instance.WhenIdle();
                await p.ExecuteSQL!(`UPDATE ${queryTable} SET ${fpColumn} = NULL WHERE ${idColumn} = '${EscapeSQLString(q70.ID)}'`);

                // Finding 70: with the fingerprint cleared, an ordinary user changes a parameter's IsRequired.
                // The parent's stored definition is recorded (marked) before the parameter row is written, so
                // the query leaves CanonContext; the unedited sibling stays.
                const paramRows = await rv.RunView<{ ID: string }>({
                    EntityName: 'MJ: Query Parameters',
                    ExtraFilter: `QueryID = '${EscapeSQLString(q70.ID)}' AND Name = 'Region'`,
                    Fields: ['ID'],
                    ResultType: 'simple',
                }, ctx.User);
                Assert(paramRows.Success && paramRows.Results.length === 1, `Finding 70 fixture: extraction must create the Region parameter row (${paramRows.ErrorMessage})`);
                const storedQ70 = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                Assert(await storedQ70.InnerLoad(CompositeKey.FromID(q70.ID)), 'Failed loading the F70 query');
                Assert(storedQ70.Status === 'Approved' && storedQ70.ApprovedFingerprint == null, 'Fixture: the F70 query must be Approved with no fingerprint on record');
                const paramAsOrdinary = await ctx.Provider.GetEntityObject<MJQueryParameterEntity>('MJ: Query Parameters', ordinaryUser);
                Assert(await paramAsOrdinary.InnerLoad(CompositeKey.FromID(paramRows.Results[0].ID)), 'Failed loading the F70 parameter as the ordinary user');
                paramAsOrdinary.IsRequired = !paramAsOrdinary.IsRequired;
                Assert(await paramAsOrdinary.Save(), `Finding 70: the ordinary-user parameter edit failed: ${paramAsOrdinary.LatestResult?.CompleteMessage}`);
                const recordedQ70 = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                Assert(await recordedQ70.InnerLoad(CompositeKey.FromID(q70.ID)), 'Failed reloading the F70 query');
                Assert(
                    IsFingerprintRecordedAfterApproval(recordedQ70.ApprovedFingerprint),
                    `Finding 70: the parameter edit must record the parent's pre-edit fingerprint, marked (got ${recordedQ70.ApprovedFingerprint})`,
                );
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
                const contextAfterParamEdit = await CanonGraphEngine.Instance.CanonContext(
                    conceptToken,
                    { GraphName: canonGraphName, Depth: 2 },
                    ctx.User,
                    ctx.Provider,
                );
                Assert(
                    queryInContext(contextAfterParamEdit.Nodes, sibling.ID),
                    'Finding 73 positive control: the unedited sibling query must still be in CanonContext after the parameter edit',
                );
                Assert(
                    !queryInContext(contextAfterParamEdit.Nodes, q70.ID),
                    'Finding 70: a parameter edit on an unrecorded Approved query must make it Stale and leave CanonContext',
                );

                // Finding 63: Approved query with no fingerprint runs under RequireApproved (server records & awaits), then is refused after edit.
                const q63 = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                q63.NewRecord();
                q63.Name = `CW1 U1 F63 Query ${suffix} ${FIXTURE_TAG}`;
                q63.CategoryID = categoryId;
                q63.SQL = `SELECT 1 AS ProbeVal -- u1-f63-${suffix}-v1`;
                q63.Status = 'Approved';
                Assert(await q63.Save(FixtureQuerySaveOptions()), `F63 approved query save failed: ${q63.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: Queries', q63.ID);
                    await q63.Delete(FixtureQuerySaveOptions());
                });
                await p.ExecuteSQL!(`UPDATE ${queryTable} SET ${fpColumn} = NULL WHERE ${idColumn} = '${EscapeSQLString(q63.ID)}'`);

                CanonFingerprintRecording.Instance.Reset();
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const uneditedRun = await rq.RunQuery({ QueryID: q63.ID, RequireApproved: true }, ctx.User);
                Assert(uneditedRun.Success, `Finding 63: unedited seeded approved query with no fingerprint must run under RequireApproved: ${uneditedRun.ErrorMessage}`);

                const reloaded63 = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                Assert(await reloaded63.InnerLoad(CompositeKey.FromID(q63.ID)), 'Failed reloading F63 query after run');
                Assert(
                    IsFingerprintRecordedAfterApproval(reloaded63.ApprovedFingerprint),
                    `Finding 63: run gate must record marked fingerprint on server (got ${reloaded63.ApprovedFingerprint})`,
                );

                reloaded63.SQL = `SELECT 2 AS ProbeVal -- u1-f63-${suffix}-v2`;
                Assert(await reloaded63.Save(FixtureQuerySaveOptions()), `F63 post-run edit failed: ${reloaded63.LatestResult?.CompleteMessage}`);
                await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const postEditRun = await rq.RunQuery({ QueryID: q63.ID, RequireApproved: true }, ctx.User);
                AssertEqual(postEditRun.Success, false, 'Finding 63: edited query must be refused under RequireApproved');
                Assert(
                    postEditRun.ErrorMessage.includes('not approved in its current form'),
                    `Finding 63: expected stale approval refusal — got: ${postEditRun.ErrorMessage}`,
                );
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
];

for (const check of CanonWave1U1Checks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
