/**
 * @fileoverview Canon Wave 2 Slice 2.5 integration checks (D70 `MJ: Graph Links`, Findings 264 & 265).
 *
 * Bundle: `'canon-wave2-graph-links'` (`IT210`), deterministic, SQL Server & PostgreSQL:
 * - W2L1: Polymorphic FK metadata (`EntityIDFieldName === 'EntityID'`), bidirectional lookup from
 *   graph side and record side, unique key enforcement, and `Graph` deletion cascading its links.
 * - W2L2: D70 read isolation — a restricted UI user without Read on a graph sees zero links even
 *   when querying by `(EntityID, RecordID)` of a record they CAN read; granting Read reveals the
 *   link; an explicit user-direct `'None'` deny hides it again.
 * - W2L3: D70 write gate — a restricted UI user with no grant or `'Read'`-only on a graph cannot
 *   create, update, or delete a link (neutral refusal); granting `'Use'` allows create, update,
 *   and delete.
 * - W2L4: D70 zero-side-effect parity — subgraph visibility, concept resolution/matching, and
 *   authority ranking produce identical results with `MJ: Graph Links` absent vs present across all
 *   five `LinkType` values.
 */
import { randomUUID } from 'node:crypto';
import { CompositeKey, RunView, UserInfo, UserRoleInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    GraphEngine,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEntity,
    MJGraphLinkEntity,
    MJGraphPermissionEntity,
    MJUserEntity,
    MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';

const BUNDLE = 'canon-wave2-graph-links';

type CleanupFn = () => Promise<void>;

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

async function runCleanups(cleanups: CleanupFn[]): Promise<void> {
    const errors: string[] = [];
    for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
            await cleanups[i]();
        } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
        }
    }
    if (errors.length > 0) {
        throw new Error(`Teardown failed (${errors.length} error(s)): ${errors.join(' | ')}`);
    }
}

async function createRestrictedUiUser(
    ctx: IntegrationCheckContext,
    tag: string,
    cleanups: CleanupFn[],
): Promise<{ User: UserInfo; Entity: MJUserEntity; UiRoleId: string }> {
    const uiRole = requireDefined(
        ctx.Provider.Roles.find((r) => r.Name === 'UI'),
        'Expected UI role to exist in metadata',
    );
    const userEntity = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
    userEntity.NewRecord();
    userEntity.Name = `W2L_UI_${tag}`;
    userEntity.FirstName = 'W2L';
    userEntity.LastName = tag;
    userEntity.Email = `w2l-${tag}@integration-test.local`;
    userEntity.Type = 'User';
    userEntity.IsActive = true;
    Assert(await userEntity.Save(), `Failed saving temp UI user: ${userEntity.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesByUserId(ctx, userEntity.ID);
        const del = await userEntity.Delete();
        if (!del) {
            throw new Error(`Failed deleting temp UI user ${userEntity.ID}: ${userEntity.LatestResult?.CompleteMessage}`);
        }
    });

    const userRole = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
    userRole.NewRecord();
    userRole.UserID = userEntity.ID;
    userRole.RoleID = uiRole.ID;
    Assert(await userRole.Save(), `Failed assigning UI role: ${userRole.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        const del = await userRole.Delete();
        if (!del) {
            throw new Error(`Failed deleting temp user role ${userRole.ID}: ${userRole.LatestResult?.CompleteMessage}`);
        }
    });

    const userInfo = new UserInfo(ctx.Provider, {
        ID: userEntity.ID,
        Name: userEntity.Name,
        FirstName: userEntity.FirstName,
        LastName: userEntity.LastName,
        Email: userEntity.Email,
        Type: 'User',
        IsActive: true,
        UserRoles: [
            new UserRoleInfo({
                UserID: userEntity.ID,
                RoleID: uiRole.ID,
                Role: uiRole.Name,
            }),
        ],
    });
    return { User: userInfo, Entity: userEntity, UiRoleId: uiRole.ID };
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
            const del = await g.Delete();
            if (!del) {
                throw new Error(`Failed deleting temp graph ${g.ID}: ${g.LatestResult?.CompleteMessage}`);
            }
        }
    });
    return g;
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
                // Lookup from graph side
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

                // Lookup from record side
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

                // Duplicate (GraphID, EntityID, RecordID, LinkType) must fail unique constraint
                const dup = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', ctx.User);
                dup.NewRecord();
                dup.GraphID = graph.ID;
                dup.EntityID = rolesMeta.ID;
                dup.RecordID = uiRole.ID;
                dup.LinkType = 'References';
                const dupSaved = await dup.Save();
                Assert(!dupSaved, 'Expected duplicate (GraphID, EntityID, RecordID, LinkType) to be rejected');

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
            } finally {
                await runCleanups(cleanups);
            }
        },
    },
    {
        Id: `${BUNDLE}.W2L2`,
        Name: 'D70 read isolation: user without Read on a graph sees zero links even from a readable linked record; Read reveals; user-direct None denies',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const rolesMeta = requireDefined(ctx.Provider.EntityByName('MJ: Roles'), 'MJ: Roles entity not found');
            const tag = randomUUID().slice(0, 8);
            const cleanups: CleanupFn[] = [];

            try {
                const { User: restrictedUser, UiRoleId } = await createRestrictedUiUser(ctx, tag, cleanups);
                const graph = await createTempGraph(ctx, `W2L2_SecretGraph_${tag}`, cleanups);

                // Owner links the UI role (which restrictedUser CAN read) to the secret graph
                const link = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', ctx.User);
                link.NewRecord();
                link.GraphID = graph.ID;
                link.EntityID = rolesMeta.ID;
                link.RecordID = UiRoleId;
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
                const recordFilter = `EntityID='${EscapeSQLString(rolesMeta.ID)}' AND RecordID='${EscapeSQLString(UiRoleId)}' AND GraphID='${EscapeSQLString(graph.ID)}'`;

                // 1. No graph grant -> restricted user sees NOTHING from the linked record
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

                // 2. Grant Role-level Read to UI role -> restricted user now sees the link
                const roleGrant = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
                roleGrant.NewRecord();
                roleGrant.GraphID = graph.ID;
                roleGrant.RoleID = UiRoleId;
                roleGrant.PermissionLevel = 'Read';
                Assert(await roleGrant.Save(), `Failed saving Read role grant: ${roleGrant.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    if (roleGrant.IsSaved) {
                        const del = await roleGrant.Delete();
                        if (!del) {
                            throw new Error(`Failed deleting W2L2 roleGrant: ${roleGrant.LatestResult?.CompleteMessage}`);
                        }
                    }
                });

                const withReadRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Graph Links', ExtraFilter: recordFilter, Fields: ['ID'], ResultType: 'simple' },
                    restrictedUser,
                );
                Assert(
                    withReadRes.Success && withReadRes.Results.length === 1,
                    `Expected user with Read on graph to see GraphLink (success=${withReadRes.Success}, count=${withReadRes.Results.length}, err=${withReadRes.ErrorMessage ?? 'none'})`,
                );

                // 3. Explicit user-direct 'None' deny overrides role grant -> returns 0 rows again
                const userDeny = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
                userDeny.NewRecord();
                userDeny.GraphID = graph.ID;
                userDeny.UserID = restrictedUser.ID;
                userDeny.PermissionLevel = 'None';
                Assert(await userDeny.Save(), `Failed saving user None deny: ${userDeny.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    if (userDeny.IsSaved) {
                        const del = await userDeny.Delete();
                        if (!del) {
                            throw new Error(`Failed deleting W2L2 userDeny: ${userDeny.LatestResult?.CompleteMessage}`);
                        }
                    }
                });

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
            } finally {
                await runCleanups(cleanups);
            }
        },
    },
    {
        Id: `${BUNDLE}.W2L3`,
        Name: 'D70 write gate: user with no grant or Read-only cannot create, update, or delete GraphLinks; Use grant permits full lifecycle',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const rolesMeta = requireDefined(ctx.Provider.EntityByName('MJ: Roles'), 'MJ: Roles entity not found');
            const tag = randomUUID().slice(0, 8);
            const cleanups: CleanupFn[] = [];

            try {
                const { User: restrictedUser, UiRoleId } = await createRestrictedUiUser(ctx, tag, cleanups);
                const graph = await createTempGraph(ctx, `W2L3_WriteGraph_${tag}`, cleanups);

                // 1. No grant -> create refused with neutral message
                const attemptNoGrant = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', restrictedUser);
                attemptNoGrant.NewRecord();
                attemptNoGrant.GraphID = graph.ID;
                attemptNoGrant.EntityID = rolesMeta.ID;
                attemptNoGrant.RecordID = UiRoleId;
                attemptNoGrant.LinkType = 'References';
                const savedNoGrant = await attemptNoGrant.Save();
                Assert(!savedNoGrant, 'Expected GraphLink create without graph grant to be refused');
                Assert(
                    (attemptNoGrant.LatestResult?.CompleteMessage ?? '').toLowerCase().includes('permission'),
                    `Expected clear permission refusal message, got: ${attemptNoGrant.LatestResult?.CompleteMessage}`,
                );

                // Owner seeds one link + grants Read-only to restrictedUser
                const ownerLink = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', ctx.User);
                ownerLink.NewRecord();
                ownerLink.GraphID = graph.ID;
                ownerLink.EntityID = rolesMeta.ID;
                ownerLink.RecordID = UiRoleId;
                ownerLink.LinkType = 'Owns';
                Assert(await ownerLink.Save(), `Failed saving Owner link: ${ownerLink.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    if (ownerLink.IsSaved) {
                        const del = await ownerLink.Delete();
                        if (!del) {
                            throw new Error(`Failed deleting W2L3 ownerLink: ${ownerLink.LatestResult?.CompleteMessage}`);
                        }
                    }
                });

                const perm = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
                perm.NewRecord();
                perm.GraphID = graph.ID;
                perm.UserID = restrictedUser.ID;
                perm.PermissionLevel = 'Read';
                Assert(await perm.Save(), `Failed saving Read permission: ${perm.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    if (perm.IsSaved) {
                        const del = await perm.Delete();
                        if (!del) {
                            throw new Error(`Failed deleting W2L3 perm: ${perm.LatestResult?.CompleteMessage}`);
                        }
                    }
                });

                // 2. Read-only -> create, update, and delete ALL refused
                const readOnlyCreate = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', restrictedUser);
                readOnlyCreate.NewRecord();
                readOnlyCreate.GraphID = graph.ID;
                readOnlyCreate.EntityID = rolesMeta.ID;
                readOnlyCreate.RecordID = UiRoleId;
                readOnlyCreate.LinkType = 'Other';
                Assert(!(await readOnlyCreate.Save()), 'Read-only user must NOT create a GraphLink');

                const loadedReadOnly = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>(
                    'MJ: Graph Links',
                    CompositeKey.FromID(ownerLink.ID),
                    restrictedUser,
                );
                loadedReadOnly.Description = 'Unauthorized edit attempt';
                Assert(!(await loadedReadOnly.Save()), 'Read-only user must NOT update a GraphLink');
                Assert(!(await loadedReadOnly.Delete()), 'Read-only user must NOT delete a GraphLink');

                // 3. Upgrade to Use -> create, update, and delete ALL succeed
                perm.PermissionLevel = 'Use';
                Assert(await perm.Save(), `Failed upgrading grant to Use: ${perm.LatestResult?.CompleteMessage}`);

                const useLink = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', restrictedUser);
                useLink.NewRecord();
                useLink.GraphID = graph.ID;
                useLink.EntityID = rolesMeta.ID;
                useLink.RecordID = UiRoleId;
                useLink.LinkType = 'Source';
                useLink.Description = 'Created by Use grantee';
                Assert(await useLink.Save(), `Use grantee create failed: ${useLink.LatestResult?.CompleteMessage}`);

                useLink.Description = 'Updated by Use grantee';
                Assert(await useLink.Save(), `Use grantee update failed: ${useLink.LatestResult?.CompleteMessage}`);

                Assert(await useLink.Delete(), `Use grantee delete failed: ${useLink.LatestResult?.CompleteMessage}`);
            } finally {
                await runCleanups(cleanups);
            }
        },
    },
    {
        Id: `${BUNDLE}.W2L4`,
        Name: 'D70 parity: subgraph visibility, concept resolution, and authority ranking produce identical outputs with GraphLinks absent vs present',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
            await CanonGraphEngine.Instance.EnsureConfigured(ctx.User, ctx.Provider);

            const canon = requireDefined(GraphEngine.Instance.GetGraph('MJ Canon'), 'Expected MJ Canon graph');
            const conceptType = requireDefined(
                GraphEngine.Instance.ConceptTypes.find((t) => t.Name === 'Business Term') ?? GraphEngine.Instance.ConceptTypes[0],
                'Expected at least one ConceptType',
            );
            const describesType = requireDefined(
                GraphEngine.Instance.EdgeTypes.find((t) => t.Name === 'Describes'),
                'Expected Describes edge type',
            );
            const entitiesMeta = requireDefined(ctx.Provider.EntityByName('MJ: Entities'), 'MJ: Entities not found');
            const conceptsMeta = requireDefined(ctx.Provider.EntityByName('MJ: Graph Concepts'), 'MJ: Graph Concepts not found');
            const rolesMeta = requireDefined(ctx.Provider.EntityByName('MJ: Roles'), 'MJ: Roles not found');
            const uiRole = requireDefined(ctx.Provider.Roles.find((r) => r.Name === 'UI'), 'UI role not found');
            const tag = randomUUID().slice(0, 8);
            const cleanups: CleanupFn[] = [];

            try {
                const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                concept.NewRecord();
                concept.GraphID = canon.ID;
                concept.ConceptTypeID = conceptType.ID;
                concept.Name = `W2L4 Parity Term ${tag}`;
                concept.Description = 'D70 zero-side-effect parity fixture';
                concept.Status = 'Approved';
                Assert(await concept.Save(), `Failed saving parity concept: ${concept.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    const del = await concept.Delete();
                    if (!del) {
                        throw new Error(`Failed deleting W2L4 concept: ${concept.LatestResult?.CompleteMessage}`);
                    }
                });

                const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                edge.NewRecord();
                edge.GraphID = canon.ID;
                edge.EdgeTypeID = describesType.ID;
                edge.SourceEntityID = entitiesMeta.ID;
                edge.SourceRecordID = rolesMeta.ID;
                edge.TargetEntityID = conceptsMeta.ID;
                edge.TargetRecordID = concept.ID;
                edge.Weight = 0.9;
                edge.Origin = 'Declared';
                edge.Status = 'Approved';
                Assert(await edge.Save(), `Failed saving parity Describes edge: ${edge.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    const del = await edge.Delete();
                    if (!del) {
                        throw new Error(`Failed deleting W2L4 edge: ${edge.LatestResult?.CompleteMessage}`);
                    }
                });

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const captureSnapshot = async () => {
                    const sub = await GraphEngine.Instance.Subgraph(
                        'MJ Canon',
                        [{ EntityName: 'MJ: Graph Concepts', RecordID: concept.ID }],
                        { Depth: 1, Direction: 'Both' },
                        ctx.User,
                        ctx.Provider,
                    );
                    const resolved = await CanonGraphEngine.Instance.ResolveConcepts(
                        concept.Name,
                        ctx.User,
                        { GraphName: 'MJ Canon', Provider: ctx.Provider },
                    );
                    const rankings = await CanonGraphEngine.Instance.RankSourcesForConcepts(
                        {
                            ConceptIDs: [concept.ID],
                            Sources: [
                                { ContentSourceID: '00000000-0000-4000-8000-000000000001', Label: 'Source A' },
                                { ContentSourceID: '00000000-0000-4000-8000-000000000002', Label: 'Source B' },
                            ],
                            GraphNameOrID: canon.ID,
                            Provider: ctx.Provider,
                        },
                        ctx.User,
                        ctx.Provider,
                    );
                    return {
                        nodeKeys: sub.Nodes.map((n) => n.Key).sort(),
                        edgeIds: sub.Edges.map((e) => e.ID).sort(),
                        resolvedIds: resolved.Matches.map((m) => `${m.Node.RecordID}:${m.Score.toFixed(4)}`),
                        rankedIds: rankings.flatMap((r) =>
                            r.RankedSources.map((s) => `${s.ContentSourceID}:${s.Rank ?? 'none'}`),
                        ),
                    };
                };

                const before = await captureSnapshot();
                Assert(before.nodeKeys.length >= 2, 'Expected baseline subgraph to include concept and MJ: Roles entity');
                Assert(before.resolvedIds.length >= 1, 'Expected baseline concept resolution to match parity concept');

                // Add GraphLink rows across all 5 LinkTypes pointing to MJ Canon
                const linkTypes: Array<MJGraphLinkEntity['LinkType']> = ['Owns', 'Scope', 'References', 'Source', 'Other'];
                for (const lt of linkTypes) {
                    const gl = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', ctx.User);
                    gl.NewRecord();
                    gl.GraphID = canon.ID;
                    gl.EntityID = rolesMeta.ID;
                    gl.RecordID = uiRole.ID;
                    gl.LinkType = lt;
                    gl.Description = `W2L4 parity link (${lt})`;
                    Assert(await gl.Save(), `Failed saving parity GraphLink (${lt}): ${gl.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        const del = await gl.Delete();
                        if (!del) {
                            throw new Error(`Failed deleting W2L4 parity link (${lt}): ${gl.LatestResult?.CompleteMessage}`);
                        }
                    });
                }

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
                const after = await captureSnapshot();

                AssertEqual(
                    JSON.stringify(after),
                    JSON.stringify(before),
                    'D70 parity violation: Canon subgraph, resolution, or authority ranking changed when MJ: Graph Links rows were added',
                );
            } finally {
                await runCleanups(cleanups);
            }
        },
    },
];

for (const check of CanonWave2GraphLinksChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
