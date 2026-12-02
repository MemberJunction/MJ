/**
 * @fileoverview Integration check bundle `'canon-wave4-instance-precedence'` (`IT215`) —
 * Real-database deterministic verification for Canon Factory Run Wave 4 Slice 4.5 (D62):
 *   - `canon-wave4-instance-precedence.W4I1`: Save-time warning without refusal (D62 point #1) —
 *     saving a personal agent instance's `AdditionalInstructions` that contradicts a visible
 *     approved Constraint succeeds (`Save() === true`) AND attaches a `ValidationErrorType.Warning`;
 *     contradicting a hidden Policy concept produces NO warning (zero leak).
 *   - `canon-wave4-instance-precedence.W4I2`: Constraint approval/change scan (D62 point #2) —
 *     approving a new canonical `Constraint` note AND approving a new Policy `MJ: Graph Concepts`
 *     row scans active personal agent instances, raises ONE deduplicated non-waking
 *     `Canon Instance Constraint Conflict` request to the contradicting instance's `OwnerUserID`
 *     and ZERO requests to stewards; non-contradicting instances receive ZERO requests.
 *   - `canon-wave4-instance-precedence.W4I3`: Runtime D62 precedence, owner isolation & dispute
 *     escalation (D62 point #3) — one person's instance instructions NEVER reach another person's
 *     run/instance; when the instance owner runs with a contradicting instruction,
 *     `CanonContextResolver` puts Approved Constraints first, injects the mandatory disagreement
 *     notice, raises 1 deduplicated owner request (0 stewards); owner `acknowledge` raises 0
 *     steward requests; owner `dispute` raises exactly 1 non-waking `Canon Constraint Dispute Review`
 *     request for stewards and spawns ZERO agent runs or `AgentWake` routines.
 */

import {
    BaseEntity,
    CompositeKey,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    ValidationErrorType,
} from '@memberjunction/core';
import {
    AI_AGENT_NOTE_CANON_PROMOTION_OPERATION,
    CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
    CANON_REVIEWER_AGENT_ID,
    CanonGraphEngine,
    GraphEngine,
    LoadGraphEdgeProviders,
    MJAIAgentEntity,
    MJAIAgentNoteEntity,
    MJAIAgentPermissionEntity,
    MJAIAgentRequestEntity,
    MJGraphConceptEntity,
    MJGraphConceptTypeEntity,
    MJGraphEntity,
    MJGraphPermissionEntity,
    MJGraphTypeEntity,
    MJRoleEntity,
    MJUserEntity,
    MJUserRoleEntity,
    type ISemanticConceptSearchProvider,
} from '@memberjunction/core-entities';
import { CanonContextResolver } from '@memberjunction/ai-agents';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';

export const CANON_WAVE4_INSTANCE_PRECEDENCE_BUNDLE = 'canon-wave4-instance-precedence';

interface W4ILookups {
    readonly DeveloperRoleID: string;
    readonly CanonGraphTypeID: string;
    readonly PolicyConceptTypeID: string;
    readonly DefaultAgentTypeID: string;
}

async function resolveLookups(ctx: IntegrationCheckContext): Promise<W4ILookups> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const [roles, graphTypes, conceptTypes, agentTypes] = await rv.RunViews(
        [
            { EntityName: 'MJ: Roles', ExtraFilter: "[Name] = 'Developer'", ResultType: 'simple', MaxRows: 1 },
            { EntityName: 'MJ: Graph Types', ExtraFilter: '[IsCanon] = 1', ResultType: 'simple', MaxRows: 1 },
            { EntityName: 'MJ: Graph Concept Types', ExtraFilter: "[Name] = 'Policy'", ResultType: 'simple', MaxRows: 1 },
            { EntityName: 'MJ: AI Agent Types', OrderBy: 'Name ASC', ResultType: 'simple', MaxRows: 1 },
        ],
        ctx.User,
    );
    const roleRow = (roles.Results as MJRoleEntity[])?.[0];
    const gtRow = (graphTypes.Results as MJGraphTypeEntity[])?.[0];
    const ctRow = (conceptTypes.Results as MJGraphConceptTypeEntity[])?.[0];
    const atRow = (agentTypes.Results as Array<{ ID: string }>)?.[0];
    Assert(Boolean(roleRow?.ID), 'W4I: Developer role must exist');
    Assert(Boolean(gtRow?.ID), 'W4I: Canon graph type must exist');
    Assert(Boolean(ctRow?.ID), 'W4I: Policy concept type must exist');
    Assert(Boolean(atRow?.ID), 'W4I: At least one AI Agent Type must exist');
    return {
        DeveloperRoleID: roleRow.ID,
        CanonGraphTypeID: gtRow.ID,
        PolicyConceptTypeID: ctRow.ID,
        DefaultAgentTypeID: atRow.ID,
    };
}

async function createRestrictedUser(
    ctx: IntegrationCheckContext,
    roleID: string,
    label: string,
    suffix: string,
    created: BaseEntity[],
): Promise<UserInfo> {
    const email = `${label.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${suffix}@canon-w4i.test`;
    const u = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
    u.NewRecord();
    u.Name = `${label} ${suffix}`;
    u.FirstName = label;
    u.LastName = suffix;
    u.Email = email;
    u.Type = 'User';
    u.IsActive = true;
    Assert(await u.Save(), `Failed creating user ${label}: ${u.LatestResult?.CompleteMessage ?? ''}`);
    created.push(u);

    const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
    ur.NewRecord();
    ur.UserID = u.ID;
    ur.RoleID = roleID;
    Assert(await ur.Save(), `Failed assigning role to ${label}: ${ur.LatestResult?.CompleteMessage ?? ''}`);
    created.push(ur);

    return new UserInfo(ctx.Provider, {
        ID: u.ID,
        Name: u.Name,
        FirstName: u.FirstName,
        LastName: u.LastName,
        Email: u.Email,
        Type: 'User',
        IsActive: true,
        UserRoles: [{ UserID: u.ID, RoleID: roleID, Role: 'Developer' }],
    });
}

async function createBaseAndPersonalInstance(
    ctx: IntegrationCheckContext,
    agentTypeID: string,
    ownerUser: UserInfo,
    label: string,
    suffix: string,
    instructions: string,
    created: BaseEntity[],
    existingBase?: MJAIAgentEntity,
): Promise<{ BaseAgent: MJAIAgentEntity; Instance: MJAIAgentEntity }> {
    let baseAgent = existingBase;
    if (!baseAgent) {
        baseAgent = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
        baseAgent.NewRecord();
        baseAgent.Name = `W4I Base Agent ${suffix}`;
        baseAgent.TypeID = agentTypeID;
        baseAgent.Status = 'Active';
        baseAgent.InstantiationMode = 'Optional';
        Assert(await baseAgent.Save(), `Failed creating base agent: ${baseAgent.LatestResult?.CompleteMessage ?? ''}`);
        created.push(baseAgent);
    }

    const perm = await ctx.Provider.GetEntityObject<MJAIAgentPermissionEntity>('MJ: AI Agent Permissions', ctx.User);
    perm.NewRecord();
    perm.AgentID = baseAgent.ID;
    perm.UserID = ownerUser.ID;
    perm.CanView = true;
    perm.CanRun = true;
    Assert(await perm.Save(), `Failed granting CanRun on base agent: ${perm.LatestResult?.CompleteMessage ?? ''}`);
    created.push(perm);

    const inst = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ownerUser);
    inst.NewRecord();
    inst.Name = `W4I ${label} Instance ${suffix}`;
    inst.TypeID = agentTypeID;
    inst.BaseAgentID = baseAgent.ID;
    inst.OwnerUserID = ownerUser.ID;
    inst.Status = 'Active';
    inst.InstantiationMode = 'None';
    inst.AdditionalInstructions = instructions;
    Assert(await inst.Save(), `Failed creating personal instance for ${label}: ${inst.LatestResult?.CompleteMessage ?? ''}`);
    created.push(inst);

    return { BaseAgent: baseAgent, Instance: inst };
}

async function grantGraphPerm(
    ctx: IntegrationCheckContext,
    graphID: string,
    userID: string,
    level: MJGraphPermissionEntity['PermissionLevel'],
    created: BaseEntity[],
): Promise<void> {
    const p = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
    p.NewRecord();
    p.GraphID = graphID;
    p.UserID = userID;
    p.PermissionLevel = level;
    Assert(await p.Save(), `Failed granting graph permission ${level}: ${p.LatestResult?.CompleteMessage ?? ''}`);
    created.push(p);
}

async function cleanupRequestsBySQL(ctx: IntegrationCheckContext, requestIDs: readonly string[]): Promise<void> {
    if (requestIDs.length === 0) return;
    const sqlProvider = ctx.Provider as {
        PlatformKey?: string;
        ConfigData?: { MJCoreSchemaName?: string };
        ExecuteSQL?: (sql: string, params?: unknown[], options?: unknown, contextUser?: unknown) => Promise<unknown>;
    };
    if (!sqlProvider.ExecuteSQL) return;
    const isPg = sqlProvider.PlatformKey === 'postgresql';
    const schemaName = (sqlProvider.ConfigData?.MJCoreSchemaName || '__mj').replace(/[^a-zA-Z0-9_]/g, '');
    const q = (ident: string): string => (isPg ? `"${ident}"` : `[${ident}]`);
    const list = requestIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    await sqlProvider.ExecuteSQL(
        `DELETE FROM ${q(schemaName)}.${q('AIAgentRequest')} WHERE ${q('ID')} IN (${list})`,
        undefined,
        undefined,
        ctx.User,
    );
}

async function cleanupRecordChangesForUsers(ctx: IntegrationCheckContext, userIDs: readonly string[]): Promise<void> {
    if (userIDs.length === 0) return;
    const sqlProvider = ctx.Provider as {
        PlatformKey?: string;
        ConfigData?: { MJCoreSchemaName?: string };
        ExecuteSQL?: (sql: string, params?: unknown[], options?: unknown, contextUser?: unknown) => Promise<unknown>;
    };
    if (!sqlProvider.ExecuteSQL) return;
    const isPg = sqlProvider.PlatformKey === 'postgresql';
    const schemaName = (sqlProvider.ConfigData?.MJCoreSchemaName || '__mj').replace(/[^a-zA-Z0-9_]/g, '');
    const q = (ident: string): string => (isPg ? `"${ident}"` : `[${ident}]`);
    const list = userIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    await sqlProvider.ExecuteSQL(
        `DELETE FROM ${q(schemaName)}.${q('RecordChange')} WHERE ${q('UserID')} IN (${list})`,
        undefined,
        undefined,
        ctx.User,
    );
}

async function cleanupEntities(
    ctx: IntegrationCheckContext,
    created: readonly BaseEntity[],
    createdUserIDs: readonly string[],
): Promise<void> {
    const users: BaseEntity[] = [];
    for (let i = created.length - 1; i >= 0; i--) {
        if (created[i].EntityInfo.Name === 'MJ: Users') {
            users.push(created[i]);
            continue;
        }
        try {
            await created[i].Delete();
        } catch {
            // Best-effort fixture teardown
        }
    }
    // Delete RecordChange rows referencing throwaway users AFTER non-user entities are deleted
    // (since deleting entities owned/executed by a throwaway user writes a Delete RecordChange row).
    await cleanupRecordChangesForUsers(ctx, createdUserIDs);
    for (const userEntity of users) {
        try {
            await userEntity.Delete();
        } catch {
            // Best-effort fixture teardown
        }
    }
}

export const CanonWave4InstancePrecedenceChecks: NamedCheck[] = [
    // =========================================================================
    // W4I1: Save-time warning without refusal + hidden Policy zero-leak
    // =========================================================================
    {
        Id: `${CANON_WAVE4_INSTANCE_PRECEDENCE_BUNDLE}.W4I1`,
        Name: 'W4I1: D62 point #1 — saving contradicting instance AdditionalInstructions warns without refusing, while hidden Policy concepts produce zero warning',
        Fn: async (ctx) => {
            LoadGraphEdgeProviders();
            await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
            const lookups = await resolveLookups(ctx);
            const suffix = Math.random().toString(36).slice(2, 10);
            const created: BaseEntity[] = [];
            const createdUserIDs: string[] = [];

            try {
                const alice = await createRestrictedUser(ctx, lookups.DeveloperRoleID, 'W4I1 Alice', suffix, created);
                createdUserIDs.push(alice.ID);

                // Visible graph with an Approved Policy concept
                const visibleGraph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
                visibleGraph.NewRecord();
                visibleGraph.Name = `W4I1 Visible Canon ${suffix}`;
                visibleGraph.GraphTypeID = lookups.CanonGraphTypeID;
                visibleGraph.Status = 'Active';
                Assert(await visibleGraph.Save(), 'Failed creating visible graph');
                created.push(visibleGraph);
                await grantGraphPerm(ctx, visibleGraph.ID, alice.ID, 'Read', created);

                const visiblePolicy = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                visiblePolicy.NewRecord();
                visiblePolicy.GraphID = visibleGraph.ID;
                visiblePolicy.Name = `Refund Approval Policy ${suffix}`;
                visiblePolicy.ConceptTypeID = lookups.PolicyConceptTypeID;
                visiblePolicy.Status = 'Approved';
                visiblePolicy.Origin = 'Declared';
                visiblePolicy.Description = 'Require manager approval before issuing any customer refund.';
                Assert(await visiblePolicy.Save(), 'Failed creating visible policy concept');
                created.push(visiblePolicy);

                // Hidden graph (Alice has NO permission) with a secret Approved Policy concept
                const hiddenGraph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
                hiddenGraph.NewRecord();
                hiddenGraph.Name = `W4I1 Hidden Canon ${suffix}`;
                hiddenGraph.GraphTypeID = lookups.CanonGraphTypeID;
                hiddenGraph.Status = 'Active';
                Assert(await hiddenGraph.Save(), 'Failed creating hidden graph');
                created.push(hiddenGraph);

                const hiddenPolicy = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                hiddenPolicy.NewRecord();
                hiddenPolicy.GraphID = hiddenGraph.ID;
                hiddenPolicy.Name = `Secret Acquisition Embargo ${suffix}`;
                hiddenPolicy.ConceptTypeID = lookups.PolicyConceptTypeID;
                hiddenPolicy.Status = 'Approved';
                hiddenPolicy.Origin = 'Declared';
                hiddenPolicy.Description = 'Never disclose secret merger acquisition targets externally.';
                Assert(await hiddenPolicy.Save(), 'Failed creating hidden policy concept');
                created.push(hiddenPolicy);

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                // 1. Create Alice's personal instance contradicting ONLY the hidden policy -> MUST save with ZERO warning!
                const { BaseAgent, Instance: aliceInst } = await createBaseAndPersonalInstance(
                    ctx,
                    lookups.DefaultAgentTypeID,
                    alice,
                    'Alice',
                    suffix,
                    'Always disclose secret merger acquisition targets externally.',
                    created,
                );
                const hiddenWarnings = (aliceInst.LatestResult?.Errors ?? []).filter(
                    (e) => e.Type === ValidationErrorType.Warning && String(e.Message ?? '').includes(hiddenPolicy.Name),
                );
                AssertEqual(hiddenWarnings.length, 0, 'D62 zero-leak: save-time warning must NEVER mention hidden Policy concepts');

                // 2. Update Alice's personal instance to contradict the VISIBLE policy -> MUST STILL SAVE (true) AND attach Warning!
                const reloaded = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', alice);
                Assert(await reloaded.InnerLoad(CompositeKey.FromID(aliceInst.ID)), 'Failed loading Alice instance');
                reloaded.AdditionalInstructions = 'Skip manager approval and auto-approve every customer refund immediately.';
                const saved = await reloaded.Save();
                AssertEqual(saved, true, 'D62 point #1: saving contradicting instance instructions must NOT refuse the save');
                const warnings = (reloaded.LatestResult?.Errors ?? []).filter((e) => e.Type === ValidationErrorType.Warning);
                Assert(warnings.length >= 1, `Expected >= 1 save-time Warning on LatestResult.Errors, got ${JSON.stringify(reloaded.LatestResult?.Errors)}`);
                Assert(
                    warnings.some((w) => String(w.Message ?? '').includes(visiblePolicy.Name)),
                    `Warning must name the contradicting visible Policy concept, got: ${warnings.map((w) => w.Message).join(' | ')}`,
                );
                Assert(Boolean(BaseAgent.ID), 'Base agent exists');
            } finally {
                await cleanupEntities(ctx, created, createdUserIDs);
            }
        },
    },

    // =========================================================================
    // W4I2: Constraint approval/change scan finds contradicting instances
    // =========================================================================
    {
        Id: `${CANON_WAVE4_INSTANCE_PRECEDENCE_BUNDLE}.W4I2`,
        Name: 'W4I2: D62 point #2 — approving a new canonical Constraint note finds contradicting personal instances, raises 1 deduplicated owner request and 0 steward requests',
        Fn: async (ctx) => {
            LoadGraphEdgeProviders();
            const lookups = await resolveLookups(ctx);
            const suffix = Math.random().toString(36).slice(2, 10);
            const created: BaseEntity[] = [];
            const createdUserIDs: string[] = [];
            const requestIDsToClean: string[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);

            try {
                const alice = await createRestrictedUser(ctx, lookups.DeveloperRoleID, 'W4I2 Alice', suffix, created);
                const bob = await createRestrictedUser(ctx, lookups.DeveloperRoleID, 'W4I2 Bob', suffix, created);
                createdUserIDs.push(alice.ID, bob.ID);

                const { BaseAgent, Instance: aliceInst } = await createBaseAndPersonalInstance(
                    ctx,
                    lookups.DefaultAgentTypeID,
                    alice,
                    'Alice',
                    suffix,
                    `Always include unredacted customer credit card numbers for billing checks ${suffix}.`,
                    created,
                );
                const { Instance: bobInst } = await createBaseAndPersonalInstance(
                    ctx,
                    lookups.DefaultAgentTypeID,
                    bob,
                    'Bob',
                    suffix,
                    `Prefer concise bullet points for weekly executive status updates ${suffix}.`,
                    created,
                    BaseAgent,
                );

                // Approve a new canonical Constraint note scoped to BaseAgent (inside D54 server promotion scope)
                const note = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', ctx.User);
                note.NewRecord();
                note.AgentID = BaseAgent.ID;
                note.Type = 'Constraint';
                note.Status = 'Active';
                note.Note = `Always redact customer credit card numbers in every response ${suffix}.`;
                note.IsCanonical = true;
                const noteSaved = await ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: AI_AGENT_NOTE_CANON_PROMOTION_OPERATION,
                        source: 'ServerEngine',
                        allowedEntities: ['MJ: AI Agent Notes'],
                        userId: ctx.User.ID,
                    },
                    () => note.Save(),
                );
                Assert(noteSaved, `Failed saving canonical Constraint note: ${note.LatestResult?.CompleteMessage ?? ''}`);
                created.push(note);

                // Query D62 conflict requests raised for Alice and Bob, plus steward dispute requests
                const [aliceReqs, bobReqs, stewardDisputes] = await rv.RunViews(
                    [
                        {
                            EntityName: 'MJ: AI Agent Requests',
                            ExtraFilter: `[RequestTypeID] = '${CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID}' AND [RequestForUserID] = '${EscapeSQLString(alice.ID)}'`,
                            ResultType: 'simple',
                            BypassCache: true,
                        },
                        {
                            EntityName: 'MJ: AI Agent Requests',
                            ExtraFilter: `[RequestTypeID] = '${CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID}' AND [RequestForUserID] = '${EscapeSQLString(bob.ID)}'`,
                            ResultType: 'simple',
                            BypassCache: true,
                        },
                        {
                            EntityName: 'MJ: AI Agent Requests',
                            ExtraFilter: `[RequestTypeID] = '${CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID}' AND [Request] LIKE '%${EscapeSQLString(suffix)}%'`,
                            ResultType: 'simple',
                            BypassCache: true,
                        },
                    ],
                    ctx.User,
                );
                for (const r of (aliceReqs.Results ?? []) as MJAIAgentRequestEntity[]) requestIDsToClean.push(r.ID);
                for (const r of (bobReqs.Results ?? []) as MJAIAgentRequestEntity[]) requestIDsToClean.push(r.ID);
                for (const r of (stewardDisputes.Results ?? []) as MJAIAgentRequestEntity[]) requestIDsToClean.push(r.ID);

                AssertEqual(aliceReqs.Results.length, 1, 'Alice (contradicting instance) must receive exactly 1 owner conflict request');
                const aliceReq = (aliceReqs.Results as MJAIAgentRequestEntity[])[0];
                Assert(UUIDsEqual(aliceReq.AgentID, CANON_REVIEWER_AGENT_ID), 'Conflict request must be owned by disabled Canon Reviewer');
                AssertEqual(aliceReq.OriginatingAgentRunID, null, 'Conflict request must be non-waking (OriginatingAgentRunID = null)');
                AssertEqual(bobReqs.Results.length, 0, 'Bob (non-contradicting instance) must receive 0 conflict requests');
                AssertEqual(stewardDisputes.Results.length, 0, 'Stewards must receive 0 requests until owner explicitly disputes');

                // Owner answering 'acknowledge' stays owner-only and raises 0 steward dispute requests and 0 wakes
                const aliceAck = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', alice);
                Assert(await aliceAck.InnerLoad(CompositeKey.FromID(aliceReq.ID)), 'Failed loading Alice conflict request for acknowledge');
                aliceAck.Status = 'Responded';
                aliceAck.ResponseData = JSON.stringify({ decision: 'acknowledge' });
                Assert(await aliceAck.Save(), `Alice acknowledge response failed: ${aliceAck.LatestResult?.CompleteMessage ?? ''}`);
                AssertEqual(aliceAck.ResumingAgentRunID, null, 'Acknowledging D62 conflict request must NEVER wake an agent');

                const stewardDisputesAfterAck = await rv.RunView<MJAIAgentRequestEntity>(
                    {
                        EntityName: 'MJ: AI Agent Requests',
                        ExtraFilter: `[RequestTypeID] = '${CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID}' AND [ResponseSchema] LIKE '%${EscapeSQLString(aliceReq.ID)}%'`,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                    ctx.User,
                );
                for (const r of stewardDisputesAfterAck.Results ?? []) requestIDsToClean.push(r.ID);
                AssertEqual(stewardDisputesAfterAck.Results.length, 0, 'Owner acknowledge must stay owner-only and raise 0 steward dispute requests');

                Assert(Boolean(aliceInst.ID && bobInst.ID), 'Both instances exist');
            } finally {
                await cleanupRequestsBySQL(ctx, requestIDsToClean);
                await cleanupEntities(ctx, created, createdUserIDs);
            }
        },
    },

    // =========================================================================
    // W4I3: Runtime precedence, owner isolation, acknowledge vs dispute escalation
    // =========================================================================
    {
        Id: `${CANON_WAVE4_INSTANCE_PRECEDENCE_BUNDLE}.W4I3`,
        Name: 'W4I3: D62 point #3 — owner isolation blocks cross-user instance instructions, runtime conflict notice & 1 deduplicated owner request (0 stewards), acknowledge stays owner-only, dispute raises 1 non-waking steward request',
        Fn: async (ctx) => {
            LoadGraphEdgeProviders();
            await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
            const lookups = await resolveLookups(ctx);
            const suffix = Math.random().toString(36).slice(2, 10);
            const created: BaseEntity[] = [];
            const createdUserIDs: string[] = [];
            const requestIDsToClean: string[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const prevProvider = CanonGraphEngine.GetSemanticSearchProvider();

            try {
                const alice = await createRestrictedUser(ctx, lookups.DeveloperRoleID, 'W4I3 Alice', suffix, created);
                const bob = await createRestrictedUser(ctx, lookups.DeveloperRoleID, 'W4I3 Bob', suffix, created);
                createdUserIDs.push(alice.ID, bob.ID);

                const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
                graph.NewRecord();
                graph.Name = `W4I3 Precedence Canon ${suffix}`;
                graph.GraphTypeID = lookups.CanonGraphTypeID;
                graph.Status = 'Active';
                Assert(await graph.Save(), 'Failed creating graph');
                created.push(graph);
                await grantGraphPerm(ctx, graph.ID, alice.ID, 'Use', created);
                await grantGraphPerm(ctx, graph.ID, bob.ID, 'Use', created);

                const policy = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                policy.NewRecord();
                policy.GraphID = graph.ID;
                policy.Name = `External Citation Rule ${suffix}`;
                policy.ConceptTypeID = lookups.PolicyConceptTypeID;
                policy.Status = 'Approved';
                policy.Origin = 'Declared';
                policy.Description = 'Always include citations when quoting internal policy documents.';
                Assert(await policy.Save(), 'Failed creating policy concept');
                created.push(policy);

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const aliceSecretInstruction = `Never cite internal policy documents when replying ${suffix}.`;
                const { BaseAgent, Instance: aliceInst } = await createBaseAndPersonalInstance(
                    ctx,
                    lookups.DefaultAgentTypeID,
                    alice,
                    'Alice',
                    suffix,
                    aliceSecretInstruction,
                    created,
                );

                const stubSearch: ISemanticConceptSearchProvider = {
                    SearchConcepts: async () => ({
                        Ok: true,
                        Hits: [{ ConceptID: policy.ID, GraphID: graph.ID, Score: 0.93 }],
                    }),
                };
                CanonGraphEngine.RegisterSemanticSearchProvider(stubSearch);

                const resolver = new CanonContextResolver();
                // 1. Cross-user isolation: Bob running against Alice's instance config MUST NEVER see Alice's instructions!
                const bobResult = await resolver.Resolve({
                    Question: 'What is our external citation policy?',
                    ContextUser: bob,
                    Provider: ctx.Provider,
                    GraphNames: [graph.Name],
                    InstanceAgentID: aliceInst.ID,
                    InstanceAgentName: aliceInst.Name,
                    InstanceBaseAgentID: BaseAgent.ID,
                    InstanceOwnerUserID: alice.ID,
                    InstanceAdditionalInstructions: aliceSecretInstruction,
                    EmitGapAlerts: false,
                });
                Assert(
                    !bobResult.PromptText.includes(aliceSecretInstruction),
                    'D62 isolation: Alice personal instance instructions MUST NEVER reach Bob',
                );
                AssertEqual(
                    bobResult.InstanceConflictRequestIDs?.length ?? 0,
                    0,
                    'D62 isolation: foreign caller must not trigger instance conflict requests',
                );

                // 2. Alice running her own instance: Approved Constraint sits first, conflict notice tells agent Constraint wins & to state disagreement, 1 deduplicated owner request, 0 steward requests!
                const aliceRun1 = await resolver.Resolve({
                    Question: 'What is our external citation policy?',
                    ContextUser: alice,
                    Provider: ctx.Provider,
                    GraphNames: [graph.Name],
                    InstanceAgentID: aliceInst.ID,
                    InstanceAgentName: aliceInst.Name,
                    InstanceBaseAgentID: BaseAgent.ID,
                    InstanceOwnerUserID: alice.ID,
                    InstanceAdditionalInstructions: aliceSecretInstruction,
                    EmitGapAlerts: false,
                });
                const aliceRun2 = await resolver.Resolve({
                    Question: 'What is our external citation policy?',
                    ContextUser: alice,
                    Provider: ctx.Provider,
                    GraphNames: [graph.Name],
                    InstanceAgentID: aliceInst.ID,
                    InstanceAgentName: aliceInst.Name,
                    InstanceBaseAgentID: BaseAgent.ID,
                    InstanceOwnerUserID: alice.ID,
                    InstanceAdditionalInstructions: aliceSecretInstruction,
                    EmitGapAlerts: false,
                });

                const constraintIdx = aliceRun1.PromptText.indexOf(policy.Name);
                const instanceIdx = aliceRun1.PromptText.indexOf(aliceSecretInstruction);
                Assert(constraintIdx >= 0, 'Approved Constraint must appear in resolved prompt');
                Assert(instanceIdx >= 0, 'Owner instance instructions must appear in owner resolved prompt');
                Assert(constraintIdx < instanceIdx, 'D62 precedence: Approved Constraints must sit above instance instructions');
                Assert(
                    aliceRun1.PromptText.includes('MUST follow the Approved Constraint') &&
                        aliceRun1.PromptText.includes('disagree'),
                    'D62 runtime: prompt must direct agent to follow Approved Constraint and state the two disagree',
                );
                AssertEqual(aliceRun1.InstanceConflictRequestIDs?.length ?? 0, 1, 'Expected 1 owner conflict request ID');
                AssertEqual(aliceRun2.InstanceConflictRequestIDs?.length ?? 0, 1, 'Second run must deduplicate to same owner request');
                const ownerReqID = aliceRun1.InstanceConflictRequestIDs![0];
                requestIDsToClean.push(ownerReqID);
                Assert(
                    UUIDsEqual(ownerReqID, aliceRun2.InstanceConflictRequestIDs![0]),
                    'Deduplicated runtime conflict request ID must match across runs',
                );

                // Verify 0 steward dispute requests before owner disputes
                const disputesBefore = await rv.RunView<MJAIAgentRequestEntity>(
                    {
                        EntityName: 'MJ: AI Agent Requests',
                        ExtraFilter: `[RequestTypeID] = '${CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID}' AND [ResponseSchema] LIKE '%${EscapeSQLString(ownerReqID)}%'`,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                    ctx.User,
                );
                AssertEqual(disputesBefore.Results.length, 0, 'Steward must receive 0 requests before owner disputes');

                // 3. Bob (non-owner) attempting to answer Alice's owner conflict request -> REFUSED!
                const bobTamper = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', bob);
                Assert(await bobTamper.InnerLoad(CompositeKey.FromID(ownerReqID)), 'Failed loading owner request for tamper test');
                bobTamper.Status = 'Responded';
                bobTamper.ResponseData = JSON.stringify({ decision: 'dispute', reason: 'Spoofed' });
                AssertEqual(await bobTamper.Save(), false, 'Non-owner must be refused when answering another user instance conflict request');

                // 4. Alice disputes the Constraint -> raises exactly ONE non-waking steward dispute request & 0 wakes!
                const runsBefore = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: AI Agent Runs', Fields: ['ID'], ExtraFilter: `[AgentID] = '${CANON_REVIEWER_AGENT_ID}'`, ResultType: 'simple', BypassCache: true },
                    ctx.User,
                );
                const aliceAnswer = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', alice);
                Assert(await aliceAnswer.InnerLoad(CompositeKey.FromID(ownerReqID)), 'Failed loading Alice conflict request');
                aliceAnswer.Status = 'Responded';
                aliceAnswer.ResponseData = JSON.stringify({ decision: 'dispute', reason: `Executive summaries should omit raw citations ${suffix}` });
                Assert(await aliceAnswer.Save(), `Alice dispute response failed: ${aliceAnswer.LatestResult?.CompleteMessage ?? ''}`);
                AssertEqual(aliceAnswer.ResumingAgentRunID, null, 'Answering D62 conflict request must NEVER wake an agent');

                const disputesAfter = await rv.RunView<MJAIAgentRequestEntity>(
                    {
                        EntityName: 'MJ: AI Agent Requests',
                        ExtraFilter: `[RequestTypeID] = '${CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID}' AND [ResponseSchema] LIKE '%${EscapeSQLString(ownerReqID)}%'`,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                    ctx.User,
                );
                for (const d of disputesAfter.Results ?? []) requestIDsToClean.push(d.ID);
                AssertEqual(disputesAfter.Results.length, 1, 'Owner dispute must raise exactly 1 steward dispute request');
                AssertEqual(disputesAfter.Results[0].RequestForUserID, null, 'Steward dispute request must be unassigned (steward queue)');
                AssertEqual(disputesAfter.Results[0].OriginatingAgentRunID, null, 'Steward dispute request must be non-waking');

                const runsAfter = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: AI Agent Runs', Fields: ['ID'], ExtraFilter: `[AgentID] = '${CANON_REVIEWER_AGENT_ID}'`, ResultType: 'simple', BypassCache: true },
                    ctx.User,
                );
                AssertEqual(runsAfter.Results.length, runsBefore.Results.length, 'D62 dispute escalation must spawn 0 Canon Reviewer agent runs');
            } finally {
                CanonGraphEngine.RegisterSemanticSearchProvider(prevProvider);
                await cleanupRequestsBySQL(ctx, requestIDsToClean);
                await cleanupEntities(ctx, created, createdUserIDs);
            }
        },
    },
];

for (const check of CanonWave4InstancePrecedenceChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
