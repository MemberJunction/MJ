/**
 * @fileoverview Canon Wave 2 Slice 2.5 integration checks (D70 `MJ: Graph Links`, Findings 264, 265, 293, 294).
 *
 * Bundle: `'canon-wave2-graph-links'` (`IT210`), deterministic, SQL Server & PostgreSQL:
 * - W2L1: Polymorphic FK metadata (`EntityIDFieldName === 'EntityID'`), bidirectional lookup from
 *   graph side and record side, unique key enforcement (asserting unique-constraint error), and
 *   `Graph` deletion cascading its links.
 * - W2L2: D70 read isolation — restricted UI user without Read on a graph sees zero links even
 *   when querying by `(EntityID, RecordID)` of a record they CAN read; granting Read reveals the
 *   link; user-direct `'None'` hides it again; a user holding BOTH `UI` and `Developer` roles CAN
 *   read links (pinning the Review 7 delegation ruling until Wave 3).
 * - W2L3: D70 write gate & target-record readability (Finding 294) — no grant or `'Read'`-only
 *   refused on create/update/delete; `'Use'` permits lifecycle; moving a link across graphs via
 *   `Save()` requires `'Use'` on BOTH source and target graphs; role-level `'Use'` + user-direct
 *   `'None'` refuses create, update, AND delete; `'Use'` grantee cannot link to a nonexistent
 *   `RecordID` or an unreadable record (Read RLS or entity permission), refused with the same
 *   neutral `GRAPH_LINK_ACCESS_DENIED_MESSAGE`.
 * - W2L4: D70 zero-side-effect parity on a dedicated temporary Canon-typed graph (never writing to
 *   shared `MJ Canon`) — subgraph, node/graph visibility, concept resolution, authority ranking
 *   over real `MJ: Content Sources` rows, and one deterministic `GraphStage` extraction pass
 *   produce identical results with `MJ: Graph Links` absent vs present (linking actual nodes in
 *   the subgraph across all 5 `LinkType` values), verified as BOTH Owner and a restricted reader.
 */
import { randomUUID } from 'node:crypto';
import { CompositeKey, RunView, UserInfo, UserRoleInfo } from '@memberjunction/core';
import {
    AUTHORITATIVE_FOR_EDGE_TYPE,
    CanonGraphEngine,
    GraphEngine,
    MJEntityPermissionEntity,
    MJGraphAuthorityTierEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEntity,
    MJGraphLinkEntity,
    MJGraphPermissionEntity,
    MJUserEntity,
    MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { GRAPH_LINK_ACCESS_DENIED_MESSAGE } from '@memberjunction/core-entities-server';
import {
    CreateRestrictedRoleAndUser,
    DeleteRecordChangesForEntityRecord,
} from './canon-wave2-security.fixtures';
import {
    BasePipelineStage,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    IGraphModelExtractor,
} from '@memberjunction/content-pipeline-base';
import { GRAPH_STAGE, GraphStage } from '@memberjunction/content-pipeline';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    BuildLiveStageContext,
    BuildWorkingRecord,
    type CleanupFn,
    CreateDbFixture,
    CreateFixtureGraph,
    DeleteEntitiesByFilter,
    ReadGraphConcepts,
    ReadGraphEdges,
    RunCleanups,
    SeedConcept,
} from './canon-wave1b-extraction.fixtures';

const BUNDLE = 'canon-wave2-graph-links';

interface SqlExecProvider {
    Dialect?: {
        QuoteIdentifier(name: string): string;
        QuoteSchema(schema: string, object: string): string;
    };
    ExecuteSQL?<T>(query: string): Promise<T[]>;
}

function requireDefined<T>(value: T | null | undefined, message: string): T {
    Assert(value != null, message);
    if (value == null) {
        throw new Error(message);
    }
    return value;
}

async function deleteRecordChangesByUserId(ctx: IntegrationCheckContext, userId: string): Promise<void> {
    const p = ctx.Provider as IntegrationCheckContext['Provider'] & SqlExecProvider;
    if (typeof p.ExecuteSQL !== 'function' || !p.Dialect) {
        return;
    }
    const schema = ctx.Schema || '__mj';
    const rcTable = p.Dialect.QuoteSchema(schema, 'RecordChange');
    const userCol = p.Dialect.QuoteIdentifier('UserID');
    await p.ExecuteSQL(`DELETE FROM ${rcTable} WHERE ${userCol} = '${EscapeSQLString(userId)}'`);
}

async function createTempUserWithRoles(
    ctx: IntegrationCheckContext,
    tag: string,
    roleNames: readonly string[],
    cleanups: CleanupFn[],
): Promise<{ User: UserInfo; Entity: MJUserEntity; RoleIdsByName: Map<string, string> }> {
    const roleIdsByName = new Map<string, string>();
    const roles = roleNames.map((roleName) => {
        const found = requireDefined(
            ctx.Provider.Roles.find((r) => r.Name === roleName),
            `Expected role '${roleName}' to exist in metadata`,
        );
        roleIdsByName.set(roleName, found.ID);
        return found;
    });

    const userEntity = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
    userEntity.NewRecord();
    userEntity.Name = `W2L_User_${tag}`;
    userEntity.FirstName = 'W2L';
    userEntity.LastName = tag;
    userEntity.Email = `w2l-${tag}@integration-test.local`;
    userEntity.Type = 'User';
    userEntity.IsActive = true;
    Assert(await userEntity.Save(), `Failed saving temp user: ${userEntity.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesByUserId(ctx, userEntity.ID);
        const del = await userEntity.Delete();
        if (!del) {
            throw new Error(`Failed deleting temp user ${userEntity.ID}: ${userEntity.LatestResult?.CompleteMessage}`);
        }
    });

    const userRoleInfos: UserRoleInfo[] = [];
    for (const role of roles) {
        const userRole = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
        userRole.NewRecord();
        userRole.UserID = userEntity.ID;
        userRole.RoleID = role.ID;
        Assert(await userRole.Save(), `Failed assigning role '${role.Name}': ${userRole.LatestResult?.CompleteMessage}`);
        cleanups.push(async () => {
            const del = await userRole.Delete();
            if (!del) {
                throw new Error(`Failed deleting temp user role ${userRole.ID}: ${userRole.LatestResult?.CompleteMessage}`);
            }
        });
        userRoleInfos.push(
            new UserRoleInfo({
                UserID: userEntity.ID,
                RoleID: role.ID,
                Role: role.Name,
            }),
        );
    }

    const userInfo = new UserInfo(ctx.Provider, {
        ID: userEntity.ID,
        Name: userEntity.Name,
        FirstName: userEntity.FirstName,
        LastName: userEntity.LastName,
        Email: userEntity.Email,
        Type: 'User',
        IsActive: true,
        UserRoles: userRoleInfos,
    });
    return { User: userInfo, Entity: userEntity, RoleIdsByName: roleIdsByName };
}

async function createTempGraph(
    ctx: IntegrationCheckContext,
    name: string,
    cleanups: CleanupFn[],
): Promise<MJGraphEntity> {
    await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
    const graphType = requireDefined(
        GraphEngine.Instance.GraphTypes.find((t) => !t.IsCanon) ?? GraphEngine.Instance.GraphTypes[0],
        'Expected at least one MJ: Graph Types row',
    );
    const g = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
    g.NewRecord();
    g.Name = name;
    g.Description = 'Temporary Slice 2.5 Graph Links test graph';
    g.GraphTypeID = graphType.ID;
    g.Status = 'Active';
    Assert(await g.Save(), `Failed creating temp graph: ${g.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        if (g.IsSaved) {
            await DeleteEntitiesByFilter(ctx, 'MJ: Graph Permissions', `GraphID='${EscapeSQLString(g.ID)}'`);
            const del = await g.Delete();
            if (!del) {
                throw new Error(`Failed deleting temp graph ${g.ID}: ${g.LatestResult?.CompleteMessage}`);
            }
        }
    });
    return g;
}

async function saveGraphPermission(
    ctx: IntegrationCheckContext,
    graphId: string,
    principal: { UserID: string } | { RoleID: string },
    level: MJGraphPermissionEntity['PermissionLevel'],
    cleanups: CleanupFn[],
): Promise<MJGraphPermissionEntity> {
    const perm = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
    perm.NewRecord();
    perm.GraphID = graphId;
    perm.UserID = 'UserID' in principal ? principal.UserID : null;
    perm.RoleID = 'RoleID' in principal ? principal.RoleID : null;
    perm.PermissionLevel = level;
    Assert(await perm.Save(), `Failed saving GraphPermission (${level}): ${perm.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        if (perm.IsSaved) {
            const del = await perm.Delete();
            if (!del) {
                throw new Error(`Failed deleting GraphPermission ${perm.ID}: ${perm.LatestResult?.CompleteMessage}`);
            }
        }
    });
    return perm;
}

function assertNeutralDenial(entity: MJGraphLinkEntity, contextLabel: string): void {
    const msg = entity.LatestResult?.CompleteMessage ?? '';
    Assert(
        msg.includes(GRAPH_LINK_ACCESS_DENIED_MESSAGE),
        `${contextLabel}: expected neutral refusal "${GRAPH_LINK_ACCESS_DENIED_MESSAGE}", got "${msg}"`,
    );
}

export const CanonWave2GraphLinksChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.W2L1`,
        Name: 'Polymorphic FK metadata, bidirectional lookup (graph & record side), uniqueness, and Graph delete cascade',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const glMeta = requireDefined(
                ctx.Provider.EntityByName('MJ: Graph Links'),
                'MJ: Graph Links entity metadata not found',
            );
            const recordIdField = requireDefined(
                glMeta.Fields.find((f) => f.Name === 'RecordID'),
                'MJ: Graph Links.RecordID field not found',
            );
            AssertEqual(
                recordIdField.EntityIDFieldName,
                'EntityID',
                'MJ: Graph Links.RecordID must declare EntityIDFieldName = "EntityID" (Rule 2e / Finding 264)',
            );

            const rolesMeta = requireDefined(ctx.Provider.EntityByName('MJ: Roles'), 'MJ: Roles entity not found');
            const uiRole = requireDefined(ctx.Provider.Roles.find((r) => r.Name === 'UI'), 'UI role not found');
            const tag = randomUUID().slice(0, 8);
            const cleanups: CleanupFn[] = [];
            let failed = false;

            try {
                const graph = await createTempGraph(ctx, `W2L1_Graph_${tag}`, cleanups);

                const link = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', ctx.User);
                link.NewRecord();
                link.GraphID = graph.ID;
                link.EntityID = rolesMeta.ID;
                link.RecordID = uiRole.ID;
                link.LinkType = 'References';
                link.Description = `W2L1 link ${tag}`;
                link.Sequence = 1;
                link.Metadata = JSON.stringify({ check: 'W2L1' });
                Assert(await link.Save(), `Failed saving GraphLink: ${link.LatestResult?.CompleteMessage}`);

                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const byGraph = await rv.RunView<{ ID: string; EntityID: string; RecordID: string; LinkType: string }>(
                    {
                        EntityName: 'MJ: Graph Links',
                        ExtraFilter: `GraphID='${EscapeSQLString(graph.ID)}'`,
                        Fields: ['ID', 'EntityID', 'RecordID', 'LinkType'],
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(byGraph.Success && byGraph.Results.length === 1, 'Expected 1 link found from graph side');
                Assert(UUIDsEqual(byGraph.Results[0].ID, link.ID), 'Graph-side lookup returned wrong link ID');

                const byRecord = await rv.RunView<{ ID: string; GraphID: string }>(
                    {
                        EntityName: 'MJ: Graph Links',
                        ExtraFilter: `EntityID='${EscapeSQLString(rolesMeta.ID)}' AND RecordID='${EscapeSQLString(uiRole.ID)}' AND GraphID='${EscapeSQLString(graph.ID)}'`,
                        Fields: ['ID', 'GraphID'],
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(byRecord.Success && byRecord.Results.length === 1, 'Expected 1 link found from record side');
                Assert(UUIDsEqual(byRecord.Results[0].GraphID, graph.ID), 'Record-side lookup returned wrong GraphID');

                // Duplicate (GraphID, EntityID, RecordID, LinkType) must fail unique constraint (Finding 293)
                const dup = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', ctx.User);
                dup.NewRecord();
                dup.GraphID = graph.ID;
                dup.EntityID = rolesMeta.ID;
                dup.RecordID = uiRole.ID;
                dup.LinkType = 'References';
                const dupSaved = await dup.Save();
                Assert(!dupSaved, 'Expected duplicate (GraphID, EntityID, RecordID, LinkType) to be rejected');
                const dupMsg = dup.LatestResult?.CompleteMessage ?? '';
                Assert(
                    /UQ_GraphLink_Graph_Entity_Record_Type|duplicate|unique|already exists/i.test(dupMsg),
                    `Expected unique key violation message for duplicate GraphLink, got: "${dupMsg}"`,
                );

                // Deleting the Graph cleanly cascades its GraphLink rows (Finding 265)
                const graphDeleted = await graph.Delete();
                Assert(graphDeleted, `Deleting Graph with GraphLinks failed: ${graph.LatestResult?.CompleteMessage}`);

                const afterDelete = await rv.RunView<{ ID: string }>(
                    {
                        EntityName: 'MJ: Graph Links',
                        ExtraFilter: `ID='${EscapeSQLString(link.ID)}'`,
                        Fields: ['ID'],
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(
                    afterDelete.Success && afterDelete.Results.length === 0,
                    'Expected FK_GraphLink_Graph ON DELETE CASCADE to delete GraphLink when Graph is deleted',
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },
    {
        Id: `${BUNDLE}.W2L2`,
        Name: 'D70 read isolation: UI and UI+Developer without Read on a new graph see zero links; Read reveals; user-direct None denies (A27 / Wave 3)',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const rolesMeta = requireDefined(ctx.Provider.EntityByName('MJ: Roles'), 'MJ: Roles entity not found');
            const tag = randomUUID().slice(0, 8);
            const cleanups: CleanupFn[] = [];
            let failed = false;

            try {
                const { User: restrictedUser, RoleIdsByName } = await createTempUserWithRoles(
                    ctx,
                    `${tag}_ui`,
                    ['UI'],
                    cleanups,
                );
                const uiRoleId = requireDefined(RoleIdsByName.get('UI'), 'UI role ID missing');
                const { User: uiDevUser } = await createTempUserWithRoles(
                    ctx,
                    `${tag}_uidev`,
                    ['UI', 'Developer'],
                    cleanups,
                );
                const graph = await createTempGraph(ctx, `W2L2_SecretGraph_${tag}`, cleanups);

                // Owner links the UI role (which restrictedUser CAN read) to the secret graph
                const link = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', ctx.User);
                link.NewRecord();
                link.GraphID = graph.ID;
                link.EntityID = rolesMeta.ID;
                link.RecordID = uiRoleId;
                link.LinkType = 'Scope';
                link.Description = 'Hidden graph link';
                Assert(await link.Save(), `Failed saving link as Owner: ${link.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    if (link.IsSaved) {
                        const del = await link.Delete();
                        if (!del) {
                            throw new Error(`Failed deleting W2L2 link: ${link.LatestResult?.CompleteMessage}`);
                        }
                    }
                });

                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const recordFilter = `EntityID='${EscapeSQLString(rolesMeta.ID)}' AND RecordID='${EscapeSQLString(uiRoleId)}' AND GraphID='${EscapeSQLString(graph.ID)}'`;

                // 1. No graph grant -> restricted UI user sees NOTHING from the linked record
                const noGrantRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Graph Links', ExtraFilter: recordFilter, Fields: ['ID'], ResultType: 'simple' },
                    restrictedUser,
                );
                Assert(noGrantRes.Success, `RunView as restricted user failed: ${noGrantRes.ErrorMessage}`);
                AssertEqual(
                    noGrantRes.Results.length,
                    0,
                    'D70 violation: user without Read on graph saw a GraphLink from a readable linked record',
                );

                // 2. Wave 3 / A27 (Finding 363): Developer is now row-filtered per graph on MJ: Graph Links.
                // A brand-new throwaway graph grants nothing to other users until explicitly granted, so
                // UI + Developer sees 0 rows before a grant and sees the link after a Read grant.
                const uiDevBeforeRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Graph Links', ExtraFilter: recordFilter, Fields: ['ID'], ResultType: 'simple' },
                    uiDevUser,
                );
                Assert(uiDevBeforeRes.Success, `RunView as UI+Developer before grant failed: ${uiDevBeforeRes.ErrorMessage}`);
                AssertEqual(
                    uiDevBeforeRes.Results.length,
                    0,
                    'Wave 3 / A27: UI+Developer user without a grant on a new graph must see 0 GraphLink rows',
                );

                // 3. Grant Role-level Read to UI role -> both restricted UI user and UI+Developer now see the link
                await saveGraphPermission(ctx, graph.ID, { RoleID: uiRoleId }, 'Read', cleanups);

                const withReadRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Graph Links', ExtraFilter: recordFilter, Fields: ['ID'], ResultType: 'simple' },
                    restrictedUser,
                );
                Assert(
                    withReadRes.Success && withReadRes.Results.length === 1,
                    `Expected user with Read on graph to see GraphLink (success=${withReadRes.Success}, count=${withReadRes.Results.length}, err=${withReadRes.ErrorMessage ?? 'none'})`,
                );
                const uiDevAfterRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Graph Links', ExtraFilter: recordFilter, Fields: ['ID'], ResultType: 'simple' },
                    uiDevUser,
                );
                Assert(
                    uiDevAfterRes.Success && uiDevAfterRes.Results.length === 1,
                    `Expected UI+Developer user with Read grant on new graph to see GraphLink (success=${uiDevAfterRes.Success}, count=${uiDevAfterRes.Results.length}, err=${uiDevAfterRes.ErrorMessage ?? 'none'})`,
                );

                // 4. Explicit user-direct 'None' deny overrides role grant -> returns 0 rows again
                await saveGraphPermission(ctx, graph.ID, { UserID: restrictedUser.ID }, 'None', cleanups);

                const withDenyRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Graph Links', ExtraFilter: recordFilter, Fields: ['ID'], ResultType: 'simple' },
                    restrictedUser,
                );
                Assert(withDenyRes.Success, `RunView with None deny failed: ${withDenyRes.ErrorMessage}`);
                AssertEqual(
                    withDenyRes.Results.length,
                    0,
                    'D70 violation: explicit user-direct None deny must hide GraphLink despite UI role Read grant',
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },
    {
        Id: `${BUNDLE}.W2L3`,
        Name: 'D70 write gate & target readability: Use lifecycle, cross-graph move via Save(), user-direct None deny on writes, and missing/unreadable target refusal',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const rolesMeta = requireDefined(ctx.Provider.EntityByName('MJ: Roles'), 'MJ: Roles entity not found');
            const graphLinksMeta = requireDefined(
                ctx.Provider.EntityByName('MJ: Graph Links'),
                'MJ: Graph Links entity not found',
            );
            const tag = randomUUID().slice(0, 8);
            const cleanups: CleanupFn[] = [];
            let failed = false;

            try {
                const { User: restrictedUser, RoleIdsByName } = await createTempUserWithRoles(
                    ctx,
                    tag,
                    ['UI'],
                    cleanups,
                );
                const uiRoleId = requireDefined(RoleIdsByName.get('UI'), 'UI role ID missing');
                const graphA = await createTempGraph(ctx, `W2L3_GraphA_${tag}`, cleanups);
                const graphB = await createTempGraph(ctx, `W2L3_GraphB_${tag}`, cleanups);
                const secretGraph = await createTempGraph(ctx, `W2L3_SecretGraph_${tag}`, cleanups);

                // 1. No grant -> create refused with neutral message
                const attemptNoGrant = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', restrictedUser);
                attemptNoGrant.NewRecord();
                attemptNoGrant.GraphID = graphA.ID;
                attemptNoGrant.EntityID = rolesMeta.ID;
                attemptNoGrant.RecordID = uiRoleId;
                attemptNoGrant.LinkType = 'References';
                Assert(!(await attemptNoGrant.Save()), 'Expected GraphLink create without graph grant to be refused');
                assertNeutralDenial(attemptNoGrant, 'No-grant create');

                // Owner seeds one link on graphA + one hidden link on secretGraph (for Finding 294 RLS-denied target test)
                const ownerLink = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', ctx.User);
                ownerLink.NewRecord();
                ownerLink.GraphID = graphA.ID;
                ownerLink.EntityID = rolesMeta.ID;
                ownerLink.RecordID = uiRoleId;
                ownerLink.LinkType = 'Owns';
                Assert(await ownerLink.Save(), `Failed saving Owner link: ${ownerLink.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { if (ownerLink.IsSaved && !(await ownerLink.Delete())) throw new Error(`Failed deleting W2L3 ownerLink: ${ownerLink.LatestResult?.CompleteMessage}`); });

                const secretLink = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', ctx.User);
                secretLink.NewRecord();
                secretLink.GraphID = secretGraph.ID;
                secretLink.EntityID = rolesMeta.ID;
                secretLink.RecordID = uiRoleId;
                secretLink.LinkType = 'Scope';
                Assert(await secretLink.Save(), `Failed saving secret link: ${secretLink.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { if (secretLink.IsSaved && !(await secretLink.Delete())) throw new Error(`Failed deleting W2L3 secretLink: ${secretLink.LatestResult?.CompleteMessage}`); });

                const permA = await saveGraphPermission(ctx, graphA.ID, { UserID: restrictedUser.ID }, 'Read', cleanups);

                // 2. Read-only on graphA -> create, update, and delete ALL refused
                const readOnlyCreate = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', restrictedUser);
                readOnlyCreate.NewRecord();
                readOnlyCreate.GraphID = graphA.ID;
                readOnlyCreate.EntityID = rolesMeta.ID;
                readOnlyCreate.RecordID = uiRoleId;
                readOnlyCreate.LinkType = 'Other';
                Assert(!(await readOnlyCreate.Save()), 'Read-only user must NOT create a GraphLink');
                assertNeutralDenial(readOnlyCreate, 'Read-only create');

                const loadedReadOnly = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', CompositeKey.FromID(ownerLink.ID), restrictedUser);
                loadedReadOnly.Description = 'Unauthorized edit attempt';
                Assert(!(await loadedReadOnly.Save()), 'Read-only user must NOT update a GraphLink');
                assertNeutralDenial(loadedReadOnly, 'Read-only update');
                Assert(!(await loadedReadOnly.Delete()), 'Read-only user must NOT delete a GraphLink');
                assertNeutralDenial(loadedReadOnly, 'Read-only delete');

                // 3. Move via Save(): Read on graphA + Use on graphB -> REFUSED (lacks Use on old graphA)
                const permB = await saveGraphPermission(ctx, graphB.ID, { UserID: restrictedUser.ID }, 'Use', cleanups);
                const moveNoOldUse = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', CompositeKey.FromID(ownerLink.ID), restrictedUser);
                moveNoOldUse.GraphID = graphB.ID;
                Assert(!(await moveNoOldUse.Save()), 'Moving link from graphA (Read) to graphB (Use) must be refused');
                assertNeutralDenial(moveNoOldUse, 'Move without Use on old graph');

                // 4. Upgrade graphA to Use + downgrade graphB to Read -> move REFUSED (lacks Use on new graphB)
                permA.PermissionLevel = 'Use';
                Assert(await permA.Save(), `Failed upgrading permA to Use: ${permA.LatestResult?.CompleteMessage}`);
                permB.PermissionLevel = 'Read';
                Assert(await permB.Save(), `Failed downgrading permB to Read: ${permB.LatestResult?.CompleteMessage}`);

                const moveNoNewUse = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', CompositeKey.FromID(ownerLink.ID), restrictedUser);
                moveNoNewUse.GraphID = graphB.ID;
                Assert(!(await moveNoNewUse.Save()), 'Moving link from graphA (Use) to graphB (Read) must be refused');
                assertNeutralDenial(moveNoNewUse, 'Move without Use on new graph');

                // 5. Use on BOTH graphA and graphB -> move SUCCEEDS + full create/update/delete lifecycle works
                permB.PermissionLevel = 'Use';
                Assert(await permB.Save(), `Failed upgrading permB to Use: ${permB.LatestResult?.CompleteMessage}`);

                const moveAllowed = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', CompositeKey.FromID(ownerLink.ID), restrictedUser);
                moveAllowed.GraphID = graphB.ID;
                Assert(await moveAllowed.Save(), `Move with Use on both graphs failed: ${moveAllowed.LatestResult?.CompleteMessage}`);

                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const movedCheck = await rv.RunView<{ ID: string; GraphID: string }>(
                    {
                        EntityName: 'MJ: Graph Links',
                        ExtraFilter: `ID='${EscapeSQLString(ownerLink.ID)}'`,
                        Fields: ['ID', 'GraphID'],
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(
                    movedCheck.Success && movedCheck.Results.length === 1 && UUIDsEqual(movedCheck.Results[0].GraphID, graphB.ID),
                    'Expected moved GraphLink to persist under graphB',
                );

                // Move back to graphA for remaining checks
                moveAllowed.GraphID = graphA.ID;
                Assert(await moveAllowed.Save(), `Move back to graphA failed: ${moveAllowed.LatestResult?.CompleteMessage}`);

                // Standard Use lifecycle (create, update, delete)
                const useLink = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', restrictedUser);
                useLink.NewRecord();
                useLink.GraphID = graphA.ID;
                useLink.EntityID = rolesMeta.ID;
                useLink.RecordID = uiRoleId;
                useLink.LinkType = 'Source';
                useLink.Description = 'Created by Use grantee';
                Assert(await useLink.Save(), `Use grantee create failed: ${useLink.LatestResult?.CompleteMessage}`);

                useLink.Description = 'Updated by Use grantee';
                Assert(await useLink.Save(), `Use grantee update failed: ${useLink.LatestResult?.CompleteMessage}`);
                Assert(await useLink.Delete(), `Use grantee delete failed: ${useLink.LatestResult?.CompleteMessage}`);

                // 6. Finding 294: user with Use on graphA CANNOT link to nonexistent RecordID or unreadable record
                const nonexistentTarget = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>(
                    'MJ: Graph Links',
                    restrictedUser,
                );
                nonexistentTarget.NewRecord();
                nonexistentTarget.GraphID = graphA.ID;
                nonexistentTarget.EntityID = rolesMeta.ID;
                nonexistentTarget.RecordID = randomUUID();
                nonexistentTarget.LinkType = 'References';
                Assert(
                    !(await nonexistentTarget.Save()),
                    'Expected link to nonexistent RecordID to be refused (Finding 294)',
                );
                assertNeutralDenial(nonexistentTarget, 'Nonexistent target record');

                // Real record hidden from restrictedUser by Read RLS (secretLink on secretGraph)
                const rlsDeniedTarget = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>(
                    'MJ: Graph Links',
                    restrictedUser,
                );
                rlsDeniedTarget.NewRecord();
                rlsDeniedTarget.GraphID = graphA.ID;
                rlsDeniedTarget.EntityID = graphLinksMeta.ID;
                rlsDeniedTarget.RecordID = secretLink.ID;
                rlsDeniedTarget.LinkType = 'References';
                Assert(
                    !(await rlsDeniedTarget.Save()),
                    'Expected link to RLS-unreadable record to be refused (Finding 294)',
                );
                assertNeutralDenial(rlsDeniedTarget, 'RLS-unreadable target record');

                // Real record from an entity where caller genuinely lacks CanRead (Finding 331a: unconditional)
                const noRoleReadActor = await CreateRestrictedRoleAndUser(ctx, cleanups, {
                    Tag: `w2l3_entdeny_${tag}`,
                    ReadEntities: ['MJ: Graphs'],
                });
                const glPerm = await ctx.Provider.GetEntityObject<MJEntityPermissionEntity>('MJ: Entity Permissions', ctx.User);
                glPerm.NewRecord();
                glPerm.EntityID = graphLinksMeta.ID;
                glPerm.RoleID = noRoleReadActor.RoleID;
                glPerm.CanRead = true;
                glPerm.CanCreate = true;
                glPerm.CanUpdate = true;
                glPerm.CanDelete = true;
                Assert(await glPerm.Save(), `Failed granting Graph Links perm to restricted role: ${glPerm.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Entity Permissions', glPerm.ID);
                    Assert(await glPerm.Delete(), `Failed deleting temp Graph Links perm: ${glPerm.LatestResult?.CompleteMessage}`);
                });
                await ctx.Provider.Refresh();
                await saveGraphPermission(ctx, graphA.ID, { UserID: noRoleReadActor.User.ID }, 'Use', cleanups);
                const refreshedRolesMeta = requireDefined(ctx.Provider.EntityByName('MJ: Roles'), 'MJ: Roles not found');
                Assert(
                    !refreshedRolesMeta.GetUserPermisions(noRoleReadActor.User).CanRead,
                    'Expected restricted role to genuinely lack Read on MJ: Roles (Finding 331a)',
                );
                const entityDeniedTarget = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>(
                    'MJ: Graph Links',
                    noRoleReadActor.User,
                );
                entityDeniedTarget.NewRecord();
                entityDeniedTarget.GraphID = graphA.ID;
                entityDeniedTarget.EntityID = refreshedRolesMeta.ID;
                entityDeniedTarget.RecordID = uiRoleId;
                entityDeniedTarget.LinkType = 'References';
                Assert(
                    !(await entityDeniedTarget.Save()),
                    'Expected link to entity-Read-denied MJ: Roles record to be refused (Findings 294, 331a)',
                );
                assertNeutralDenial(entityDeniedTarget, 'Entity-denied target record');

                // 7. Role-level 'Use' alone allows writes, then user-direct 'None' overrides it (Findings 293, 331c)
                const loadedWhileAllowed = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>(
                    'MJ: Graph Links',
                    CompositeKey.FromID(ownerLink.ID),
                    restrictedUser,
                );
                Assert(await permA.Delete(), `Failed deleting user permA before role+deny check: ${permA.LatestResult?.CompleteMessage}`);
                await saveGraphPermission(ctx, graphA.ID, { RoleID: uiRoleId }, 'Use', cleanups);

                const roleUseProbe = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', restrictedUser);
                roleUseProbe.NewRecord();
                roleUseProbe.GraphID = graphA.ID;
                roleUseProbe.EntityID = rolesMeta.ID;
                roleUseProbe.RecordID = uiRoleId;
                roleUseProbe.LinkType = 'Scope';
                Assert(await roleUseProbe.Save(), `Role-level Use alone must allow create before None deny: ${roleUseProbe.LatestResult?.CompleteMessage}`);
                Assert(await roleUseProbe.Delete(), `Role-level Use alone must allow delete before None deny: ${roleUseProbe.LatestResult?.CompleteMessage}`);

                await saveGraphPermission(ctx, graphA.ID, { UserID: restrictedUser.ID }, 'None', cleanups);

                const deniedCreate = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>(
                    'MJ: Graph Links',
                    restrictedUser,
                );
                deniedCreate.NewRecord();
                deniedCreate.GraphID = graphA.ID;
                deniedCreate.EntityID = rolesMeta.ID;
                deniedCreate.RecordID = uiRoleId;
                deniedCreate.LinkType = 'Other';
                Assert(!(await deniedCreate.Save()), 'Role Use + user-direct None must refuse create');
                assertNeutralDenial(deniedCreate, 'User-direct None create');

                loadedWhileAllowed.Description = 'Update after None deny';
                Assert(!(await loadedWhileAllowed.Save()), 'Role Use + user-direct None must refuse update');
                assertNeutralDenial(loadedWhileAllowed, 'User-direct None update');

                Assert(!(await loadedWhileAllowed.Delete()), 'Role Use + user-direct None must refuse delete');
                assertNeutralDenial(loadedWhileAllowed, 'User-direct None delete');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },
    {
        Id: `${BUNDLE}.W2L4`,
        Name: 'D70 parity on dedicated temp Canon graph: subgraph, visibility, concept resolution, real-source authority ranking, and deterministic GraphStage extraction match with GraphLinks absent vs present (Owner + restricted reader)',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
            await CanonGraphEngine.Instance.EnsureConfigured(ctx.User, ctx.Provider);

            const conceptType = requireDefined(
                GraphEngine.Instance.ConceptTypes.find((t) => t.Name === 'Policy') ?? GraphEngine.Instance.ConceptTypes[0],
                'Expected at least one ConceptType',
            );
            const describesType = requireDefined(
                GraphEngine.Instance.EdgeTypes.find((t) => t.Name === 'Describes'),
                'Expected Describes edge type',
            );
            const authForType = requireDefined(
                GraphEngine.Instance.EdgeTypes.find((t) => t.Name === AUTHORITATIVE_FOR_EDGE_TYPE),
                'Expected AuthoritativeFor edge type',
            );
            const entitiesMeta = requireDefined(ctx.Provider.EntityByName('MJ: Entities'), 'MJ: Entities not found');
            const conceptsMeta = requireDefined(
                ctx.Provider.EntityByName('MJ: Graph Concepts'),
                'MJ: Graph Concepts not found',
            );
            const contentSourcesMeta = requireDefined(
                ctx.Provider.EntityByName('MJ: Content Sources'),
                'MJ: Content Sources not found',
            );
            const contentItemsMeta = requireDefined(
                ctx.Provider.EntityByName('MJ: Content Items'),
                'MJ: Content Items not found',
            );
            const rolesMeta = requireDefined(ctx.Provider.EntityByName('MJ: Roles'), 'MJ: Roles not found');

            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const tierRes = await rv.RunView<MJGraphAuthorityTierEntity>(
                { EntityName: 'MJ: Graph Authority Tiers', ExtraFilter: `Name='Bylaws'`, ResultType: 'simple', MaxRows: 1 },
                ctx.User,
            );
            Assert(tierRes.Success && tierRes.Results.length === 1, 'Expected seeded Bylaws authority tier');
            const bylawsTier = tierRes.Results[0];

            const tag = randomUUID().slice(0, 8);
            const cleanups: CleanupFn[] = [];
            let failed = false;

            try {
                // Dedicated temporary Canon-typed graph (never writes links into shared MJ Canon)
                const tempCanonGraph = await CreateFixtureGraph(ctx, cleanups, `w2l4-${tag}`, 'Canon');

                // Restricted UI reader with Read permission on tempCanonGraph
                const { User: restrictedReader } = await createTempUserWithRoles(
                    ctx,
                    `${tag}_reader`,
                    ['UI'],
                    cleanups,
                );
                await saveGraphPermission(
                    ctx,
                    tempCanonGraph.ID,
                    { UserID: restrictedReader.ID },
                    'Read',
                    cleanups,
                );

                // Two real MJ: Content Sources fixtures attached to tempCanonGraph
                const fixtureA = await CreateDbFixture(ctx, cleanups, {
                    suffix: `w2l4-srcA-${tag}`,
                    graph: tempCanonGraph,
                    chunkTexts: [`Official bylaws define W2L4 Parity Policy ${tag}.`],
                    sourceConfiguration: { GraphOverlay: { Enabled: false, DefaultAuthorityTier: 'Reference' } },
                });
                const fixtureB = await CreateDbFixture(ctx, cleanups, {
                    suffix: `w2l4-srcB-${tag}`,
                    graph: tempCanonGraph,
                    chunkTexts: [`Reference desk note discussing W2L4 Parity Policy ${tag}.`],
                    sourceConfiguration: { GraphOverlay: { Enabled: false, DefaultAuthorityTier: 'Reference' } },
                });

                const concept = await SeedConcept(ctx, tempCanonGraph, {
                    Name: `W2L4 Parity Policy ${tag}`,
                    Status: 'Approved',
                    Origin: 'Declared',
                    Description: 'D70 zero-side-effect parity fixture concept',
                    ConceptTypeID: conceptType.ID,
                });

                const describesEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                describesEdge.NewRecord();
                describesEdge.GraphID = tempCanonGraph.ID;
                describesEdge.EdgeTypeID = describesType.ID;
                describesEdge.SourceEntityID = entitiesMeta.ID;
                describesEdge.SourceRecordID = rolesMeta.ID;
                describesEdge.TargetEntityID = conceptsMeta.ID;
                describesEdge.TargetRecordID = concept.ID;
                describesEdge.Weight = 0.9;
                describesEdge.Origin = 'Declared';
                describesEdge.Status = 'Approved';
                Assert(await describesEdge.Save(), `Failed saving parity Describes edge: ${describesEdge.LatestResult?.CompleteMessage}`);

                const authEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                authEdge.NewRecord();
                authEdge.GraphID = tempCanonGraph.ID;
                authEdge.EdgeTypeID = authForType.ID;
                authEdge.SourceEntityID = contentSourcesMeta.ID;
                authEdge.SourceRecordID = fixtureA.Source.ID;
                authEdge.TargetEntityID = conceptsMeta.ID;
                authEdge.TargetRecordID = concept.ID;
                authEdge.AuthorityTierID = bylawsTier.ID;
                authEdge.Weight = 1.0;
                authEdge.Origin = 'Declared';
                authEdge.Status = 'Approved';
                Assert(await authEdge.Save(), `Failed saving parity AuthoritativeFor edge: ${authEdge.LatestResult?.CompleteMessage}`);

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const visibilityRefs = [
                    { EntityName: 'MJ: Graph Concepts', RecordID: concept.ID },
                    { EntityName: 'MJ: Entities', RecordID: rolesMeta.ID },
                    { EntityName: 'MJ: Content Sources', RecordID: fixtureA.Source.ID },
                    { EntityName: 'MJ: Content Sources', RecordID: fixtureB.Source.ID },
                ];

                const captureForUser = async (user: UserInfo) => {
                    const sub = await GraphEngine.Instance.Subgraph(
                        tempCanonGraph.Name,
                        [{ EntityName: 'MJ: Graph Concepts', RecordID: concept.ID }],
                        { Depth: 1, Direction: 'Both' },
                        user,
                        ctx.Provider,
                    );
                    const visibleMap = await GraphEngine.Instance.FilterNodesForUser(visibilityRefs, user, undefined, {
                        Provider: ctx.Provider,
                    });
                    const readableGraphs = await CanonGraphEngine.Instance.ResolveReadableActiveGraphs(
                        [tempCanonGraph.Name],
                        user,
                        { Provider: ctx.Provider },
                    );
                    const resolved = await CanonGraphEngine.Instance.ResolveConcepts(concept.Name, user, {
                        GraphName: tempCanonGraph.Name,
                        Provider: ctx.Provider,
                    });
                    const rankings = await CanonGraphEngine.Instance.RankSourcesForConcepts(
                        {
                            ConceptIDs: [concept.ID],
                            Sources: [
                                { ContentSourceID: fixtureA.Source.ID, Label: 'Source A' },
                                { ContentSourceID: fixtureB.Source.ID, Label: 'Source B' },
                            ],
                            GraphNameOrID: tempCanonGraph.ID,
                            Provider: ctx.Provider,
                        },
                        user,
                        ctx.Provider,
                    );
                    return {
                        nodeKeys: sub.Nodes.map((n) => n.Key).sort(),
                        edgeIds: sub.Edges.map((e) => e.ID).sort(),
                        visibleNodes: Array.from(visibleMap.entries())
                            .map(([k, v]) => `${k}:${v.Label}`)
                            .sort(),
                        tempGraphReadable: readableGraphs.some((g) => UUIDsEqual(g.ID, tempCanonGraph.ID)),
                        resolvedIds: resolved.Matches.map((m) => `${m.Node.RecordID}:${m.Score.toFixed(4)}`),
                        rankedIds: rankings.flatMap((r) =>
                            r.RankedSources.map((s) => `${s.ContentSourceID}:${s.Rank ?? 'none'}`),
                        ),
                    };
                };

                // Deterministic GraphStage extraction helper (no live LLM; same concept name in both passes, Finding 338)
                const runDeterministicExtractionPass = async (passTag: string) => {
                    const extractFixture = await CreateDbFixture(ctx, cleanups, {
                        suffix: `w2l4-ext-${passTag}-${tag}`,
                        graph: tempCanonGraph,
                        chunkTexts: [`Deterministic parity extraction check for ${tag}.`],
                    });
                    const extractedName = `W2L4 Extracted Concept ${tag}`;
                    const stubExtractor: IGraphModelExtractor = {
                        CanResolveModel: async () => ({ Resolved: true }),
                        ExtractSection: async (req: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> => ({
                            Concepts: [
                                {
                                    Name: extractedName,
                                    ConceptType: 'Policy',
                                    Description: 'Deterministic parity concept',
                                    Specification: 'Deterministic parity specification',
                                    Synonyms: ['ParitySyn'],
                                    AuthorityTier: req.OverlayConfig.AuthorityTier,
                                    Confidence: 0.9,
                                    Citations: [],
                                },
                            ],
                            Edges: [],
                            ModelResolved: true,
                            CostUSD: 0.001,
                        }),
                    };
                    const stage = BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage;
                    const rec = BuildWorkingRecord(extractFixture, []);
                    const outcome = await stage.Run(
                        rec,
                        BuildLiveStageContext(
                            ctx,
                            { Enabled: true, GraphID: tempCanonGraph.ID },
                            { ModelExtractor: stubExtractor },
                        ),
                    );
                    AssertEqual(outcome.Status, 'Complete', `Deterministic GraphStage pass (${passTag}) must complete`);
                    const concepts = await ReadGraphConcepts(ctx, tempCanonGraph.ID);
                    const extracted = concepts.filter((c) => c.Name === extractedName);
                    const extractedIds = new UUIDSet(extracted.map((c) => c.ID));
                    const edges = await ReadGraphEdges(ctx, tempCanonGraph.ID);
                    const extractedEdges = edges.filter(
                        (e) => extractedIds.Has(e.SourceRecordID) || extractedIds.Has(e.TargetRecordID),
                    );
                    // Clean up the pass-specific extracted concept/edges so the second pass runs on identical graph state
                    for (const e of extractedEdges) {
                        await DeleteEntitiesByFilter(ctx, 'MJ: Graph Edges', `ID='${EscapeSQLString(e.ID)}'`);
                    }
                    for (const c of extracted) {
                        await DeleteEntitiesByFilter(ctx, 'MJ: Graph Concepts', `ID='${EscapeSQLString(c.ID)}'`);
                    }
                    return {
                        status: outcome.Status,
                        extractedCount: extracted.length,
                        extractedStatuses: extracted.map((c) => c.Status).sort(),
                        extractedEdgeCount: extractedEdges.length,
                    };
                };

                const beforeOwner = await captureForUser(ctx.User);
                const beforeReader = await captureForUser(restrictedReader);
                const beforeExtraction = await runDeterministicExtractionPass('before');

                Assert(beforeOwner.nodeKeys.length >= 2, 'Expected baseline Owner subgraph to include concept and linked nodes');
                Assert(beforeOwner.resolvedIds.length >= 1, 'Expected baseline concept resolution to match parity concept');
                Assert(
                    beforeOwner.rankedIds[0] === `${fixtureA.Source.ID}:${bylawsTier.Rank}`,
                    `Expected real ContentSource A to rank first at Bylaws (${bylawsTier.Rank}), got ${JSON.stringify(beforeOwner.rankedIds)}`,
                );
                AssertEqual(beforeExtraction.extractedCount, 1, 'Expected deterministic extraction pass to produce 1 concept');
                // Finding 331b: prove restricted reader baseline is non-empty before asserting parity
                Assert(beforeReader.tempGraphReadable, 'Expected restricted reader to see tempCanonGraph before links exist');
                Assert(beforeReader.visibleNodes.length >= 1, 'Expected restricted reader to see >=1 visible node before links exist');
                Assert(beforeReader.resolvedIds.length >= 1, 'Expected restricted reader to resolve parity concept before links exist');

                // Add GraphLink rows across all 5 LinkTypes pointing to ACTUAL nodes in the subgraph under test
                const linkTargets: Array<{
                    EntityID: string;
                    RecordID: string;
                    LinkType: MJGraphLinkEntity['LinkType'];
                }> = [
                    { EntityID: conceptsMeta.ID, RecordID: concept.ID, LinkType: 'Owns' },
                    { EntityID: entitiesMeta.ID, RecordID: rolesMeta.ID, LinkType: 'Scope' },
                    { EntityID: contentSourcesMeta.ID, RecordID: fixtureA.Source.ID, LinkType: 'Source' },
                    { EntityID: contentSourcesMeta.ID, RecordID: fixtureB.Source.ID, LinkType: 'References' },
                    { EntityID: contentItemsMeta.ID, RecordID: fixtureA.Item.ID, LinkType: 'Other' },
                ];
                for (const target of linkTargets) {
                    const gl = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', ctx.User);
                    gl.NewRecord();
                    gl.GraphID = tempCanonGraph.ID;
                    gl.EntityID = target.EntityID;
                    gl.RecordID = target.RecordID;
                    gl.LinkType = target.LinkType;
                    gl.Description = `W2L4 parity link (${target.LinkType})`;
                    Assert(await gl.Save(), `Failed saving parity GraphLink (${target.LinkType}): ${gl.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        if (gl.IsSaved) {
                            const del = await gl.Delete();
                            if (!del) {
                                throw new Error(`Failed deleting W2L4 parity link (${target.LinkType}): ${gl.LatestResult?.CompleteMessage}`);
                            }
                        }
                    });
                }

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
                const afterOwner = await captureForUser(ctx.User);
                const afterReader = await captureForUser(restrictedReader);
                const afterExtraction = await runDeterministicExtractionPass('after');

                AssertEqual(
                    JSON.stringify(afterOwner),
                    JSON.stringify(beforeOwner),
                    'D70 parity violation (Owner): subgraph, visibility, resolution, or authority ranking changed when MJ: Graph Links rows were added',
                );
                AssertEqual(
                    JSON.stringify(afterReader),
                    JSON.stringify(beforeReader),
                    'D70 parity violation (restricted reader): subgraph, visibility, resolution, or authority ranking changed when MJ: Graph Links rows were added',
                );
                AssertEqual(
                    JSON.stringify(afterExtraction),
                    JSON.stringify(beforeExtraction),
                    'D70 parity violation (extraction): deterministic GraphStage pass changed when MJ: Graph Links rows were added',
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },
];

for (const check of CanonWave2GraphLinksChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
