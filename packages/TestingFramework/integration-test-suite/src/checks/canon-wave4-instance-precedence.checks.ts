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
    LogError,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    ValidationErrorType,
} from '@memberjunction/core';
import type { ChatMessage } from '@memberjunction/ai';
import type { BaseAgentNextStep, ExecuteAgentParams, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    AI_AGENT_NOTE_CANON_PROMOTION_OPERATION,
    CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
    CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY,
    CANON_GOVERNANCE_RAISED_BY_USER_KEY,
    CANON_GOVERNANCE_SERVER_CREATED_KEY,
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
    CANON_REVIEWER_AGENT_ID,
    CanonGraphEngine,
    GraphEngine,
    IsServerCreatedCanonGovernanceSchema,
    LoadGraphEdgeProviders,
    MJAIAgentContextItemEntity,
    MJAIAgentEntity,
    MJAIAgentNoteEntity,
    MJAIAgentPermissionEntity,
    MJAIAgentRequestEntity,
    MJAIAgentRunEntity,
    MJGraphConceptEntity,
    MJGraphConceptTypeEntity,
    MJGraphEntity,
    MJGraphPermissionEntity,
    MJGraphTypeEntity,
    MJRoleEntity,
    MJUserEntity,
    MJUserRoleEntity,
    WithdrawCanonGovernanceRequest,
    type ISemanticConceptSearchProvider,
} from '@memberjunction/core-entities';
import { BaseAgent } from '@memberjunction/ai-agents';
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
): Promise<{ BaseAgent: MJAIAgentEntity; Instance: MJAIAgentEntityExtended }> {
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
    perm.Type = 'User';
    perm.UserID = ownerUser.ID;
    perm.CanView = true;
    perm.CanRun = true;
    perm.CanInstantiate = true;
    Assert(await perm.Save(), `Failed granting CanRun on base agent: ${perm.LatestResult?.CompleteMessage ?? ''}`);
    created.push(perm);

    const inst = await ctx.Provider.GetEntityObject<MJAIAgentEntityExtended>('MJ: AI Agents', ownerUser);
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

/**
 * Findings 519, 522 & 530 (Ruling A41): cleans up Canon governance requests via the real product
 * withdrawal function (`WithdrawCanonGovernanceRequest`) for any open (`Requested`) request, then
 * reloads and deletes the terminal request as Owner (`ctx.User`).
 */
async function cleanupCanonRequests(ctx: IntegrationCheckContext, requestIDs: readonly string[]): Promise<void> {
    if (requestIDs.length === 0) return;
    for (const id of new Set(requestIDs)) {
        try {
            const req = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
            if (!(await req.InnerLoad(CompositeKey.FromID(id)))) {
                continue;
            }
            if (req.Status === 'Requested') {
                await WithdrawCanonGovernanceRequest(id, ctx.User, ctx.Provider);
                if (!(await req.InnerLoad(CompositeKey.FromID(id)))) {
                    continue;
                }
            }
            if (!(await req.Delete())) {
                LogError(`W4I cleanupCanonRequests: failed deleting request ${id}: ${req.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
        } catch (err: unknown) {
            LogError(`W4I cleanupCanonRequests: error cleaning up request ${id}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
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
            if (!(await created[i].Delete())) {
                LogError(
                    `W4I cleanupEntities: failed deleting ${created[i].EntityInfo.Name} (${created[i].PrimaryKey.ToString()}): ${created[i].LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        } catch (err: unknown) {
            LogError(
                `W4I cleanupEntities: error deleting ${created[i].EntityInfo.Name} (${created[i].PrimaryKey.ToString()}): ${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }
    // Delete RecordChange rows referencing throwaway users AFTER non-user entities are deleted
    // (since deleting entities owned/executed by a throwaway user writes a Delete RecordChange row).
    await cleanupRecordChangesForUsers(ctx, createdUserIDs);
    for (const userEntity of users) {
        try {
            if (!(await userEntity.Delete())) {
                LogError(
                    `W4I cleanupEntities: failed deleting user (${userEntity.PrimaryKey.ToString()}): ${userEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        } catch (err: unknown) {
            LogError(
                `W4I cleanupEntities: error deleting user (${userEntity.PrimaryKey.ToString()}): ${err instanceof Error ? err.message : String(err)}`,
            );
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
                AssertEqual(visiblePolicy.ApprovalMode, 'Person', 'Finding 510: steward-approved Policy concept must stamp ApprovalMode=Person');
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
                await cleanupCanonRequests(ctx, requestIDsToClean);
                await cleanupEntities(ctx, created, createdUserIDs);
            }
        },
    },

    // =========================================================================
    // W4I3: Real-agent runtime precedence, owner isolation (flag OFF & ON), acknowledge vs dispute
    // =========================================================================
    {
        Id: `${CANON_WAVE4_INSTANCE_PRECEDENCE_BUNDLE}.W4I3`,
        Name: 'W4I3: D62 point #3 & Finding 512 — real BaseAgent enforces owner isolation with flag OFF and ON, runtime conflict notice & 1 deduplicated owner request (0 stewards), dispute raises 1 non-waking steward request',
        Fn: async (ctx) => {
            LoadGraphEdgeProviders();
            await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
            const lookups = await resolveLookups(ctx);
            const suffix = Math.random().toString(36).slice(2, 10);
            const created: BaseEntity[] = [];
            const createdUserIDs: string[] = [];
            const requestIDsToClean: string[] = [];
            const extraRunIds: string[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const prevProvider = CanonGraphEngine.GetSemanticSearchProvider();
            const prevHostFlag = process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;

            class W4I3LoopAgent extends BaseAgent {
                public CapturedMessages: ChatMessage[] = [];
                protected override async executeAgentInternal<R = Record<string, unknown>>(
                    params: ExecuteAgentParams<unknown>,
                ): Promise<{ finalStep: BaseAgentNextStep<R>; stepCount: number }> {
                    this.CapturedMessages = (params.conversationMessages ?? []).map((m) => ({ ...m }));
                    return {
                        finalStep: {
                            step: 'Success',
                            terminate: true,
                            message: 'Done.',
                            newPayload: {} as R,
                        },
                        stepCount: 1,
                    };
                }
            }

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
                AssertEqual(policy.ApprovalMode, 'Person', 'Finding 510: steward-approved Policy concept must stamp ApprovalMode=Person');
                created.push(policy);

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const aliceSecretInstruction = `Never cite internal policy documents when replying ${suffix}.`;
                const { BaseAgent: baseAgentEntity, Instance: aliceInst } = await createBaseAndPersonalInstance(
                    ctx,
                    lookups.DefaultAgentTypeID,
                    alice,
                    'Alice',
                    suffix,
                    aliceSecretInstruction,
                    created,
                );

                // Grant Bob CanRun on BaseAgent (Ancestor CanRun Invariant) and both Alice and Bob CanRun on aliceInst so real BaseAgent reaches Phase 2 for both callers!
                const bobBasePerm = await ctx.Provider.GetEntityObject<MJAIAgentPermissionEntity>('MJ: AI Agent Permissions', ctx.User);
                bobBasePerm.NewRecord();
                bobBasePerm.AgentID = baseAgentEntity.ID;
                bobBasePerm.Type = 'User';
                bobBasePerm.UserID = bob.ID;
                bobBasePerm.CanView = true;
                bobBasePerm.CanRun = true;
                Assert(await bobBasePerm.Save(), `Failed granting CanRun on BaseAgent for Bob: ${bobBasePerm.LatestResult?.CompleteMessage ?? ''}`);
                created.push(bobBasePerm);

                for (const caller of [alice, bob]) {
                    const instPerm = await ctx.Provider.GetEntityObject<MJAIAgentPermissionEntity>('MJ: AI Agent Permissions', ctx.User);
                    instPerm.NewRecord();
                    instPerm.AgentID = aliceInst.ID;
                    instPerm.Type = 'User';
                    instPerm.UserID = caller.ID;
                    instPerm.CanView = true;
                    instPerm.CanRun = true;
                    Assert(await instPerm.Save(), `Failed granting CanRun on aliceInst for ${caller.Name}: ${instPerm.LatestResult?.CompleteMessage ?? ''}`);
                    created.push(instPerm);
                }

                await AIEngineBase.Instance.Config(true, ctx.User, ctx.Provider);
                await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
                const aliceInstExt: MJAIAgentEntityExtended = aliceInst;

                const stubSearch: ISemanticConceptSearchProvider = {
                    SearchConcepts: async () => ({
                        Ok: true,
                        Hits: [{ ConceptID: policy.ID, GraphID: graph.ID, Score: 0.93 }],
                    }),
                };
                CanonGraphEngine.RegisterSemanticSearchProvider(stubSearch);

                // 1. Finding 512 (A40) & Finding 521: Flag OFF (legacy path) — real BaseAgent enforces owner isolation
                //    for both foreign caller (Bob) and shared audience (Alice + Bob)!
                process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED = 'false';
                const bobOffAgent = new W4I3LoopAgent();
                const bobOffRes = await bobOffAgent.Execute({
                    agent: aliceInstExt,
                    conversationMessages: [{ role: 'user', content: 'What is our external citation policy?' }],
                    contextUser: bob,
                    provider: ctx.Provider,
                });
                if (bobOffRes.agentRun?.ID) extraRunIds.push(bobOffRes.agentRun.ID);
                Assert(bobOffRes.success, `Flag-OFF Bob BaseAgent run failed: ${bobOffRes.agentRun?.ErrorMessage ?? ''}`);
                const bobOffPrompt = bobOffAgent.CapturedMessages.map((m) => String(m.content ?? '')).join('\n');
                Assert(
                    !bobOffPrompt.includes(aliceSecretInstruction),
                    'Finding 512 (A40): Flag OFF legacy path MUST block Alice personal instructions from reaching Bob',
                );

                const aliceOffAgent = new W4I3LoopAgent();
                const aliceOffRes = await aliceOffAgent.Execute({
                    agent: aliceInstExt,
                    conversationMessages: [{ role: 'user', content: 'What is our external citation policy?' }],
                    contextUser: alice,
                    provider: ctx.Provider,
                });
                if (aliceOffRes.agentRun?.ID) extraRunIds.push(aliceOffRes.agentRun.ID);
                Assert(aliceOffRes.success, `Flag-OFF Alice BaseAgent run failed: ${aliceOffRes.agentRun?.ErrorMessage ?? ''}`);
                const aliceOffPrompt = aliceOffAgent.CapturedMessages.map((m) => String(m.content ?? '')).join('\n');
                Assert(
                    aliceOffPrompt.includes(aliceSecretInstruction),
                    'Finding 512 (A40): Flag OFF legacy path must still include Alice personal instructions for Alice',
                );

                const sharedOffAgent = new W4I3LoopAgent();
                const sharedOffRes = await sharedOffAgent.Execute({
                    agent: aliceInstExt,
                    conversationMessages: [{ role: 'user', content: 'What is our external citation policy?' }],
                    contextUser: alice,
                    Audience: { Mode: 'Intersection', UserIDs: [alice.ID, bob.ID] },
                    provider: ctx.Provider,
                });
                if (sharedOffRes.agentRun?.ID) extraRunIds.push(sharedOffRes.agentRun.ID);
                Assert(sharedOffRes.success, `Flag-OFF shared-audience BaseAgent run failed: ${sharedOffRes.agentRun?.ErrorMessage ?? ''}`);
                const sharedOffPrompt = sharedOffAgent.CapturedMessages.map((m) => String(m.content ?? '')).join('\n');
                Assert(
                    !sharedOffPrompt.includes(aliceSecretInstruction),
                    'Finding 521 (A40): Flag OFF shared-audience run (Alice + Bob) MUST omit Alice personal instructions',
                );

                // 2. Flag ON (unified CanonContextResolver path) — real BaseAgent as Bob (isolated, 0 conflict requests),
                //    shared audience (Alice + Bob, isolated), and Alice solo (precedence + conflict + dedup)
                process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED = 'true';
                const bobOnAgent = new W4I3LoopAgent();
                const bobOnRes = await bobOnAgent.Execute({
                    agent: aliceInstExt,
                    conversationMessages: [{ role: 'user', content: 'What is our external citation policy?' }],
                    contextUser: bob,
                    provider: ctx.Provider,
                    canonContextOptions: { graphNames: [graph.Name], emitGapAlerts: false },
                });
                if (bobOnRes.agentRun?.ID) extraRunIds.push(bobOnRes.agentRun.ID);
                Assert(bobOnRes.success, `Flag-ON Bob BaseAgent run failed: ${bobOnRes.agentRun?.ErrorMessage ?? ''}`);
                const bobOnPrompt = bobOnAgent.CapturedMessages.map((m) => String(m.content ?? '')).join('\n');
                Assert(
                    !bobOnPrompt.includes(aliceSecretInstruction),
                    'D62 isolation: Flag ON real agent MUST NEVER leak Alice personal instructions to Bob',
                );

                // Finding 521: count Alice's conflict requests STRAIGHT AFTER Bob's Flag-ON run (BEFORE Alice's runs) and assert 0!
                const ownerReqsAfterBob = await rv.RunView<MJAIAgentRequestEntity>(
                    {
                        EntityName: 'MJ: AI Agent Requests',
                        ExtraFilter: `[RequestTypeID] = '${CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID}' AND [RequestForUserID] = '${EscapeSQLString(alice.ID)}'`,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                    ctx.User,
                );
                Assert(ownerReqsAfterBob.Success, `Failed querying owner conflict requests after Bob run: ${ownerReqsAfterBob.ErrorMessage}`);
                for (const r of ownerReqsAfterBob.Results ?? []) requestIDsToClean.push(r.ID);
                AssertEqual(
                    ownerReqsAfterBob.Results.length,
                    0,
                    'Foreign caller must not trigger instance conflict requests',
                );

                // Finding 521: shared-audience real-agent run (Alice + Bob) under Flag ON must omit Alice personal instructions
                const sharedOnAgent = new W4I3LoopAgent();
                const sharedOnRes = await sharedOnAgent.Execute({
                    agent: aliceInstExt,
                    conversationMessages: [{ role: 'user', content: 'What is our external citation policy?' }],
                    contextUser: alice,
                    Audience: { Mode: 'Intersection', UserIDs: [alice.ID, bob.ID] },
                    provider: ctx.Provider,
                    canonContextOptions: { graphNames: [graph.Name], emitGapAlerts: false },
                });
                if (sharedOnRes.agentRun?.ID) extraRunIds.push(sharedOnRes.agentRun.ID);
                Assert(sharedOnRes.success, `Flag-ON shared-audience BaseAgent run failed: ${sharedOnRes.agentRun?.ErrorMessage ?? ''}`);
                const sharedOnPrompt = sharedOnAgent.CapturedMessages.map((m) => String(m.content ?? '')).join('\n');
                Assert(
                    !sharedOnPrompt.includes(aliceSecretInstruction),
                    'Finding 521 (D62): Flag ON shared-audience run (Alice + Bob) MUST omit Alice personal instructions',
                );

                const aliceOnAgent1 = new W4I3LoopAgent();
                const aliceOnRes1 = await aliceOnAgent1.Execute({
                    agent: aliceInstExt,
                    conversationMessages: [{ role: 'user', content: 'What is our external citation policy?' }],
                    contextUser: alice,
                    provider: ctx.Provider,
                    canonContextOptions: { graphNames: [graph.Name], emitGapAlerts: false },
                });
                if (aliceOnRes1.agentRun?.ID) extraRunIds.push(aliceOnRes1.agentRun.ID);
                Assert(aliceOnRes1.success, `Flag-ON Alice BaseAgent run #1 failed: ${aliceOnRes1.agentRun?.ErrorMessage ?? ''}`);

                const aliceOnAgent2 = new W4I3LoopAgent();
                const aliceOnRes2 = await aliceOnAgent2.Execute({
                    agent: aliceInstExt,
                    conversationMessages: [{ role: 'user', content: 'What is our external citation policy?' }],
                    contextUser: alice,
                    provider: ctx.Provider,
                    canonContextOptions: { graphNames: [graph.Name], emitGapAlerts: false },
                });
                if (aliceOnRes2.agentRun?.ID) extraRunIds.push(aliceOnRes2.agentRun.ID);
                Assert(aliceOnRes2.success, `Flag-ON Alice BaseAgent run #2 failed: ${aliceOnRes2.agentRun?.ErrorMessage ?? ''}`);

                const alicePrompt1 = aliceOnAgent1.CapturedMessages.map((m) => String(m.content ?? '')).join('\n');
                const constraintIdx = alicePrompt1.indexOf(policy.Name);
                const instanceIdx = alicePrompt1.indexOf(aliceSecretInstruction);
                Assert(constraintIdx >= 0, 'Approved Constraint must appear in real agent prompt');
                Assert(instanceIdx >= 0, 'Owner instance instructions must appear in owner real agent prompt');
                Assert(constraintIdx < instanceIdx, 'D62 precedence: Approved Constraints must sit above instance instructions');
                Assert(
                    alicePrompt1.includes('MUST follow the Approved Constraint') && alicePrompt1.includes('disagree'),
                    'D62 runtime: real agent prompt must direct agent to follow Approved Constraint and state the two disagree',
                );

                const ownerReqs = await rv.RunView<MJAIAgentRequestEntity>(
                    {
                        EntityName: 'MJ: AI Agent Requests',
                        ExtraFilter: `[RequestTypeID] = '${CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID}' AND [RequestForUserID] = '${EscapeSQLString(alice.ID)}'`,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                    ctx.User,
                );
                Assert(ownerReqs.Success, `Failed querying owner conflict requests: ${ownerReqs.ErrorMessage}`);
                AssertEqual(ownerReqs.Results.length, 1, 'Two real agent runs must deduplicate to exactly 1 owner conflict request');
                const ownerReqID = ownerReqs.Results[0].ID;
                requestIDsToClean.push(ownerReqID);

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

                // 3a. Bob (non-owner Developer) attempting to read Alice's owner conflict request -> REFUSED by F-10 Read RLS!
                const bobReadAttempt = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', bob);
                const bobLoaded = await bobReadAttempt.InnerLoad(CompositeKey.FromID(ownerReqID));
                AssertEqual(
                    bobLoaded,
                    false,
                    'F-10 Read RLS must prevent non-owner Bob (Developer) from loading Alice instance conflict request',
                );

                // 3b-pre. Defense-in-depth write contract: even if Bob constructs a hydrated entity copy of Alice's row
                // and attempts to answer it, Save() MUST refuse non-owner answers (Update RLS + MJAIAgentRequestEntityServer).
                const bobWriteAttempt = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', bob);
                Assert(
                    await bobWriteAttempt.LoadFromData(ownerReqs.Results[0]),
                    'Failed hydrating entity copy for Bob non-owner write-refusal check',
                );
                bobWriteAttempt.Status = 'Responded';
                bobWriteAttempt.ResponseData = JSON.stringify({ decision: 'dispute', reason: 'Spoofed' });
                AssertEqual(
                    await bobWriteAttempt.Save(),
                    false,
                    'Non-owner must be refused when answering another user instance conflict request',
                );

                // 3b. Finding 541: non-approver UI user attempting to create a forged Canon Constraint Dispute Review
                // naming themselves as raiser with Alice's conflictRequestId -> REFUSED!
                const uiRoleRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Roles', ExtraFilter: `Name = 'UI'`, MaxRows: 1, ResultType: 'simple' },
                    ctx.User,
                );
                const uiRoleID = uiRoleRes.Results?.[0]?.ID;
                Assert(Boolean(uiRoleID), 'Expected seeded UI role for Finding 541 attacker');
                const attackerEntity = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
                attackerEntity.NewRecord();
                attackerEntity.Name = `W4I3 Attacker ${suffix}`;
                attackerEntity.FirstName = 'W4I3';
                attackerEntity.LastName = 'Attacker';
                attackerEntity.Email = `w4i3-attacker-${suffix}@canon-w4i.test`;
                attackerEntity.Type = 'User';
                attackerEntity.IsActive = true;
                Assert(await attackerEntity.Save(), `Failed creating attacker user: ${attackerEntity.LatestResult?.CompleteMessage ?? ''}`);
                created.push(attackerEntity);
                createdUserIDs.push(attackerEntity.ID);
                const attackerRole = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
                attackerRole.NewRecord();
                attackerRole.UserID = attackerEntity.ID;
                attackerRole.RoleID = uiRoleID!;
                Assert(await attackerRole.Save(), `Failed assigning UI role to attacker: ${attackerRole.LatestResult?.CompleteMessage ?? ''}`);
                created.push(attackerRole);
                const attacker = new UserInfo(ctx.Provider, {
                    ID: attackerEntity.ID,
                    Name: attackerEntity.Name,
                    FirstName: attackerEntity.FirstName,
                    LastName: attackerEntity.LastName,
                    Email: attackerEntity.Email,
                    Type: 'User',
                    IsActive: true,
                    UserRoles: [{ UserID: attackerEntity.ID, RoleID: uiRoleID!, Role: 'UI' }],
                });
                await grantGraphPerm(ctx, graph.ID, attacker.ID, 'Use', created);

                const forgedDispute = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', attacker);
                forgedDispute.NewRecord();
                forgedDispute.AgentID = CANON_REVIEWER_AGENT_ID;
                forgedDispute.RequestTypeID = CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID;
                forgedDispute.Status = 'Requested';
                forgedDispute.RequestForUserID = null;
                forgedDispute.Request = `Forged dispute ${suffix}`;
                forgedDispute.ResponseSchema = JSON.stringify({
                    [CANON_GOVERNANCE_SERVER_CREATED_KEY]: true,
                    [CANON_GOVERNANCE_RAISED_BY_USER_KEY]: attacker.ID,
                    [CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY]: {
                        conflictRequestId: ownerReqID,
                        instanceAgentId: aliceInst.ID,
                        ownerUserId: attacker.ID,
                        constraintKind: 'GraphConcept',
                        constraintId: policy.ID,
                        graphId: graph.ID,
                        disputeReason: 'Forged',
                    },
                });
                const forgedSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => forgedDispute.Save());
                if (forgedSaved && forgedDispute.ID) requestIDsToClean.push(forgedDispute.ID);
                AssertEqual(forgedSaved, false, 'Finding 541: non-Owner client create of forged Canon Constraint Dispute Review must be refused');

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
                Assert(
                    IsServerCreatedCanonGovernanceSchema(disputesAfter.Results[0].ResponseSchema),
                    'Finding 541: server-created dispute request must carry serverCreated=true',
                );
                let attackerWithdrawError = '';
                try {
                    await WithdrawCanonGovernanceRequest(disputesAfter.Results[0].ID, attacker, ctx.Provider);
                } catch (err: unknown) {
                    attackerWithdrawError = err instanceof Error ? err.message : String(err);
                }
                Assert(
                    /not authorized/i.test(attackerWithdrawError),
                    `Finding 541 & 563: non-raiser non-approver attacker must be refused with authorization error (got: ${attackerWithdrawError || 'no error'})`,
                );

                const runsAfter = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: AI Agent Runs', Fields: ['ID'], ExtraFilter: `[AgentID] = '${CANON_REVIEWER_AGENT_ID}'`, ResultType: 'simple', BypassCache: true },
                    ctx.User,
                );
                AssertEqual(runsAfter.Results.length, runsBefore.Results.length, 'D62 dispute escalation must spawn 0 Canon Reviewer agent runs');
            } finally {
                if (prevHostFlag === undefined) {
                    delete process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
                } else {
                    process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED = prevHostFlag;
                }
                CanonGraphEngine.RegisterSemanticSearchProvider(prevProvider);
                for (const rid of extraRunIds) {
                    try {
                        const ci = await rv.RunView<MJAIAgentContextItemEntity>(
                            { EntityName: 'MJ: AI Agent Context Items', ExtraFilter: `AgentRunID = '${EscapeSQLString(rid)}'`, ResultType: 'entity_object' },
                            ctx.User,
                        );
                        for (const item of ci.Results ?? []) {
                            if (!(await item.Delete())) {
                                LogError(`W4I3 cleanup: failed deleting context item ${item.ID}: ${item.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                            }
                        }
                        const runEnt = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.User);
                        if (await runEnt.Load(rid)) {
                            if (!(await runEnt.Delete())) {
                                LogError(`W4I3 cleanup: failed deleting agent run ${rid}: ${runEnt.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                            }
                        }
                    } catch (err: unknown) {
                        LogError(`W4I3 cleanup: error cleaning up agent run ${rid}: ${err instanceof Error ? err.message : String(err)}`);
                    }
                }
                await cleanupCanonRequests(ctx, requestIDsToClean);
                await cleanupEntities(ctx, created, createdUserIDs);
            }
        },
    },
];

for (const check of CanonWave4InstancePrecedenceChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
