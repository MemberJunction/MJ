/**
 * @fileoverview Integration check bundle `'canon-wave2-u2'` — Real-database deterministic
 * verification for Wave 2 Slice 2.1 (U2 derived providers + D22 derived `Tagged` edges):
 *   - `W2U1`: Verifies `MJ Canon` registers all 5 U2+D22 derived edge providers, `Tagged` is seeded
 *     as provider-only (`AllowStored = false`), `MJGraphEdgeEntityServer` rejects storing a `Tagged`
 *     edge, and `MJ: Tags` has no `BaseCanonMemberAdapter` (D22).
 *   - `W2U2`: End-to-end reachability from an `Approved` concept in `MJ Canon` to an approved
 *     Component, an approved code-bearing Action, an active AI Skill, an active Flow AI Agent, and
 *     an active Tag — with ZERO stored graph edges pointing to any of those five kinds — while
 *     excluding an unapproved code-bearing Action (D53), a Deprecated AI Skill, a non-Flow Loop
 *     Agent, and a Deprecated Tag.
 */
import { randomUUID } from 'node:crypto';
import { CompositeKey, RunView, UserInfo, UserRoleInfo } from '@memberjunction/core';
import {
    CanonMemberAdapterRegistry,
    GraphEngine,
    LoadGraphEdgeProviders,
    MJActionEntity,
    MJAIAgentEntity,
    MJAIAgentStepEntity,
    MJAIAgentTypeEntity,
    MJAISkillActionEntity,
    MJAISkillEntity,
    MJComponentEntity,
    MJEntityActionEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJTagEntity,
    MJTaggedItemEntity,
    MJUserEntity,
    MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';

const BUNDLE = 'canon-wave2-u2';
const FIXTURE_TAG = '(mj-integration-test — safe to delete)';

type CleanupFn = () => Promise<void>;

interface SqlExecProvider {
    Dialect?: {
        QuoteIdentifier(name: string): string;
        QuoteSchema(schema: string, object: string): string;
    };
    ExecuteSQL?<T>(query: string): Promise<T[]>;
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
    for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
            await cleanups[i]();
        } catch {
            // Best-effort teardown so earlier fixtures are always cleaned up
        }
    }
}

export const CanonWave2U2Checks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.W2U1`,
        Name: 'W2U1: MJ Canon registers all 5 U2+D22 derived providers, Tagged has AllowStored=false and cannot be stored, and MJ: Tags has no Canon adapter',
        Fn: async (ctx: IntegrationCheckContext) => {
            LoadGraphEdgeProviders();
            await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

            const canon = GraphEngine.Instance.GetGraph('MJ Canon');
            Assert(canon != null, 'Expected MJ Canon graph to be active');

            const providers = GraphEngine.Instance.EdgeProviders.filter((p) => UUIDsEqual(p.GraphID, canon!.ID));
            const activeDrivers = new Set(providers.filter((p) => p.IsActive).map((p) => p.DriverClass));
            for (const requiredDriver of [
                'ComponentMetadataEdgeProvider',
                'ActionMetadataEdgeProvider',
                'AISkillMetadataEdgeProvider',
                'FlowAgentEdgeProvider',
                'TagEdgeProvider',
            ]) {
                Assert(
                    activeDrivers.has(requiredDriver),
                    `MJ Canon missing active derived provider '${requiredDriver}'; found: [${[...activeDrivers].join(', ')}]`,
                );
            }

            const taggedType = GraphEngine.Instance.EdgeTypes.find((t) => t.Name === 'Tagged');
            Assert(taggedType != null, 'Expected global Tagged edge type to be seeded');
            AssertEqual(taggedType!.AllowStored, false, 'Tagged edge type must have AllowStored = false (D22)');
            AssertEqual(CanonMemberAdapterRegistry.Instance.GetAdapter('MJ: Tags'), null, 'MJ: Tags must never be a Canon member (D22)');

            // Storing a Tagged edge must fail closed via MJGraphEdgeEntityServer
            const rolesEntity = ctx.Provider.EntityByName('MJ: Roles');
            const tagsEntity = ctx.Provider.EntityByName('MJ: Tags');
            Assert(rolesEntity != null && tagsEntity != null, 'Expected MJ: Roles and MJ: Tags metadata');
            const badEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
            badEdge.NewRecord();
            badEdge.GraphID = canon!.ID;
            badEdge.EdgeTypeID = taggedType!.ID;
            badEdge.SourceEntityID = rolesEntity!.ID;
            badEdge.SourceRecordID = randomUUID();
            badEdge.TargetEntityID = tagsEntity!.ID;
            badEdge.TargetRecordID = randomUUID();
            badEdge.Origin = 'Declared';
            badEdge.Status = 'Proposed';
            const saved = await badEdge.Save();
            AssertEqual(saved, false, 'MJGraphEdgeEntityServer must refuse saving a Tagged (AllowStored=false) edge');
        },
    },
    {
        Id: `${BUNDLE}.W2U2`,
        Name: 'W2U2: Concept in MJ Canon reaches approved Component, approved Action, active AI Skill, active Flow Agent, and active Tag with zero stored edges to any of them',
        Fn: async (ctx: IntegrationCheckContext) => {
            LoadGraphEdgeProviders();
            await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

            const canon = GraphEngine.Instance.GetGraph('MJ Canon');
            Assert(canon != null, 'Expected MJ Canon graph');
            const describesType = GraphEngine.Instance.EdgeTypes.find((t) => t.Name === 'Describes');
            Assert(describesType != null, 'Expected Describes edge type');
            const conceptType = GraphEngine.Instance.ConceptTypes[0];
            Assert(conceptType != null, 'Expected at least one Graph Concept Type');

            const entitiesMeta = ctx.Provider.EntityByName('MJ: Entities');
            const conceptsMeta = ctx.Provider.EntityByName('MJ: Graph Concepts');
            const targetEntity = ctx.Provider.EntityByName('MJ: Roles');
            Assert(entitiesMeta != null && conceptsMeta != null && targetEntity != null, 'Expected core entity metadata');

            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const typesRes = await rv.RunView<Pick<MJAIAgentTypeEntity, 'ID' | 'Name' | 'DriverClass'>>(
                {
                    EntityName: 'MJ: AI Agent Types',
                    Fields: ['ID', 'Name', 'DriverClass'],
                    ResultType: 'simple',
                },
                ctx.User,
            );
            Assert(typesRes.Success, `Failed loading MJ: AI Agent Types: ${typesRes.ErrorMessage}`);
            const flowType = typesRes.Results.find((t) => t.DriverClass === 'FlowAgentType' || t.Name === 'Flow');
            const loopType = typesRes.Results.find((t) => t.DriverClass === 'LoopAgentType' || t.Name === 'Loop');
            Assert(flowType != null && loopType != null, 'Expected Flow and Loop AI Agent Types');

            const suffix = randomUUID().slice(0, 8);
            const cleanups: CleanupFn[] = [];
            try {
                // 1. Concept grounded to MJ: Roles via ONE stored Describes edge
                const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                concept.NewRecord();
                concept.GraphID = canon!.ID;
                concept.ConceptTypeID = conceptType.ID;
                concept.Name = `W2U2 Role Governance ${suffix}`;
                concept.Description = `Wave 2.1 reachability fixture ${FIXTURE_TAG}`;
                concept.Status = 'Approved';
                Assert(await concept.Save(), `Failed saving concept: ${concept.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { await concept.Delete(); });

                const describesEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                describesEdge.NewRecord();
                describesEdge.GraphID = canon!.ID;
                describesEdge.EdgeTypeID = describesType!.ID;
                describesEdge.SourceEntityID = entitiesMeta!.ID;
                describesEdge.SourceRecordID = targetEntity!.ID;
                describesEdge.TargetEntityID = conceptsMeta!.ID;
                describesEdge.TargetRecordID = concept.ID;
                describesEdge.Origin = 'Declared';
                describesEdge.Status = 'Approved';
                Assert(await describesEdge.Save(), `Failed saving Describes edge: ${describesEdge.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { await describesEdge.Delete(); });

                // 2. Approved Component referencing MJ: Roles in Specification (0 stored edges!)
                const comp = await ctx.Provider.GetEntityObject<MJComponentEntity>('MJ: Components', ctx.User);
                comp.NewRecord();
                comp.Namespace = `CanonTest/${suffix}`;
                comp.Name = `RoleMatrix_${suffix}`;
                comp.Title = `Role Matrix ${suffix}`;
                comp.Version = '1.0.0';
                comp.Status = 'Published';
                comp.ApprovalStatus = 'Approved';
                comp.Specification = JSON.stringify({
                    name: `RoleMatrix_${suffix}`,
                    dataRequirements: { entities: [{ name: targetEntity!.Name }] },
                });
                Assert(await comp.Save(), `Failed saving approved component: ${comp.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { await comp.Delete(); });

                // 3. Approved code-bearing Action (two-step approval by a second admin user per MJActionEntityServer)
                //    + Unapproved spoofed-Custom code-bearing Action (D53) via MJ: Entity Actions
                const approverRec = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
                approverRec.NewRecord();
                approverRec.Name = `W2U2 Approver ${suffix}`;
                approverRec.FirstName = 'W2U2';
                approverRec.LastName = suffix;
                approverRec.Email = `w2u2-approver-${suffix}@example.com`;
                approverRec.Type = 'Owner';
                approverRec.IsActive = true;
                Assert(await approverRec.Save(), `Failed saving approver user: ${approverRec.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesByUserId(ctx, approverRec.ID);
                    await approverRec.Delete();
                });

                const approverRoles: UserRoleInfo[] = [];
                for (const ur of ctx.User.UserRoles ?? []) {
                    const roleRec = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
                    roleRec.NewRecord();
                    roleRec.UserID = approverRec.ID;
                    roleRec.RoleID = ur.RoleID;
                    Assert(await roleRec.Save(), `Failed saving approver user role: ${roleRec.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => { await roleRec.Delete(); });
                    approverRoles.push(new UserRoleInfo({ UserID: approverRec.ID, RoleID: ur.RoleID, Role: ur.Role }));
                }

                const approverUser = new UserInfo(ctx.Provider, {
                    ID: approverRec.ID,
                    Name: approverRec.Name,
                    Email: approverRec.Email,
                    Type: 'Owner',
                    IsActive: true,
                    UserRoles: approverRoles,
                });

                const approvedAction = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', ctx.User);
                approvedAction.NewRecord();
                approvedAction.Name = `W2U2 Approved Gen Action ${suffix}`;
                approvedAction.Description = FIXTURE_TAG;
                approvedAction.Type = 'Generated';
                approvedAction.Status = 'Active';
                approvedAction.Code = 'return { Success: true };';
                approvedAction.CodeLocked = true;
                Assert(await approvedAction.Save(), `Failed creating generated action: ${approvedAction.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { await approvedAction.Delete(); });

                // Second-party approval so CodeApprovalStatus transitions cleanly from Pending -> Approved
                const approvedActionAsApprover = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', approverUser);
                Assert(await approvedActionAsApprover.InnerLoad(CompositeKey.FromID(approvedAction.ID)), 'Failed reloading generated action for approval'); // first-pk-ok: MJ: Actions core entity
                approvedActionAsApprover.CodeApprovalStatus = 'Approved';
                Assert(
                    await approvedActionAsApprover.Save(),
                    `Failed approving generated action as second admin: ${approvedActionAsApprover.LatestResult?.CompleteMessage}`,
                );
                AssertEqual(approvedActionAsApprover.CodeApprovalStatus, 'Approved', 'Expected generated action to reach CodeApprovalStatus=Approved');

                const unapprovedAction = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', ctx.User);
                unapprovedAction.NewRecord();
                unapprovedAction.Name = `W2U2 Unapproved Spoof Action ${suffix}`;
                unapprovedAction.Description = FIXTURE_TAG;
                unapprovedAction.Type = 'Custom';
                unapprovedAction.Status = 'Active';
                unapprovedAction.Code = 'return { Success: false };';
                unapprovedAction.CodeLocked = true;
                unapprovedAction.CodeApprovalStatus = 'Pending';
                Assert(await unapprovedAction.Save(), `Failed saving unapproved action: ${unapprovedAction.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { await unapprovedAction.Delete(); });

                const eaApproved = await ctx.Provider.GetEntityObject<MJEntityActionEntity>('MJ: Entity Actions', ctx.User);
                eaApproved.NewRecord();
                eaApproved.EntityID = targetEntity!.ID;
                eaApproved.ActionID = approvedAction.ID;
                eaApproved.Status = 'Active';
                Assert(await eaApproved.Save(), `Failed saving approved EntityAction: ${eaApproved.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { await eaApproved.Delete(); });

                const eaUnapproved = await ctx.Provider.GetEntityObject<MJEntityActionEntity>('MJ: Entity Actions', ctx.User);
                eaUnapproved.NewRecord();
                eaUnapproved.EntityID = targetEntity!.ID;
                eaUnapproved.ActionID = unapprovedAction.ID;
                eaUnapproved.Status = 'Active';
                Assert(await eaUnapproved.Save(), `Failed saving unapproved EntityAction: ${eaUnapproved.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { await eaUnapproved.Delete(); });

                // 4. Active AI Skill + Deprecated AI Skill linked to approvedAction
                const activeSkill = await ctx.Provider.GetEntityObject<MJAISkillEntity>('MJ: AI Skills', ctx.User);
                activeSkill.NewRecord();
                activeSkill.Name = `W2U2 Active Skill ${suffix}`;
                activeSkill.Description = FIXTURE_TAG;
                activeSkill.Instructions = 'Use the approved role action.';
                activeSkill.Status = 'Active';
                Assert(await activeSkill.Save(), `Failed saving active skill: ${activeSkill.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { await activeSkill.Delete(); });

                const deprecatedSkill = await ctx.Provider.GetEntityObject<MJAISkillEntity>('MJ: AI Skills', ctx.User);
                deprecatedSkill.NewRecord();
                deprecatedSkill.Name = `W2U2 Deprecated Skill ${suffix}`;
                deprecatedSkill.Description = FIXTURE_TAG;
                deprecatedSkill.Instructions = 'Retired skill.';
                deprecatedSkill.Status = 'Deprecated';
                Assert(await deprecatedSkill.Save(), `Failed saving deprecated skill: ${deprecatedSkill.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { await deprecatedSkill.Delete(); });

                for (const sk of [activeSkill, deprecatedSkill]) {
                    const sa = await ctx.Provider.GetEntityObject<MJAISkillActionEntity>('MJ: AI Skill Actions', ctx.User);
                    sa.NewRecord();
                    sa.SkillID = sk.ID;
                    sa.ActionID = approvedAction.ID;
                    Assert(await sa.Save(), `Failed saving SkillAction: ${sa.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => { await sa.Delete(); });
                }

                // 5. Active Flow AI Agent + Loop AI Agent linked to approvedAction via MJ: AI Agent Steps
                const flowAgent = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
                flowAgent.NewRecord();
                flowAgent.Name = `W2U2 Flow Agent ${suffix}`;
                flowAgent.Description = FIXTURE_TAG;
                flowAgent.TypeID = flowType!.ID;
                flowAgent.Status = 'Active';
                Assert(await flowAgent.Save(), `Failed saving flow agent: ${flowAgent.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { await flowAgent.Delete(); });

                const loopAgent = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
                loopAgent.NewRecord();
                loopAgent.Name = `W2U2 Loop Agent ${suffix}`;
                loopAgent.Description = FIXTURE_TAG;
                loopAgent.TypeID = loopType!.ID;
                loopAgent.Status = 'Active';
                Assert(await loopAgent.Save(), `Failed saving loop agent: ${loopAgent.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { await loopAgent.Delete(); });

                for (const ag of [flowAgent, loopAgent]) {
                    const step = await ctx.Provider.GetEntityObject<MJAIAgentStepEntity>('MJ: AI Agent Steps', ctx.User);
                    step.NewRecord();
                    step.AgentID = ag.ID;
                    step.Name = `Execute Approved Role Action ${suffix}`;
                    step.StepType = 'Action';
                    step.ActionID = approvedAction.ID;
                    step.StartingStep = true;
                    step.Status = 'Active';
                    Assert(await step.Save(), `Failed saving agent step: ${step.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => { await step.Delete(); });
                }

                // 6. Active Tag + Deprecated Tag applied to concept via MJ: Tagged Items (D22)
                const activeTag = await ctx.Provider.GetEntityObject<MJTagEntity>('MJ: Tags', ctx.User);
                activeTag.NewRecord();
                activeTag.Name = `w2u2-active-tag-${suffix}`;
                activeTag.DisplayName = `W2U2 Active Tag ${suffix}`;
                activeTag.Status = 'Active';
                Assert(await activeTag.Save(), `Failed saving active tag: ${activeTag.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { await activeTag.Delete(); });

                const deprecatedTag = await ctx.Provider.GetEntityObject<MJTagEntity>('MJ: Tags', ctx.User);
                deprecatedTag.NewRecord();
                deprecatedTag.Name = `w2u2-deprecated-tag-${suffix}`;
                deprecatedTag.DisplayName = `W2U2 Deprecated Tag ${suffix}`;
                deprecatedTag.Status = 'Deprecated';
                Assert(await deprecatedTag.Save(), `Failed saving deprecated tag: ${deprecatedTag.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => { await deprecatedTag.Delete(); });

                for (const tag of [activeTag, deprecatedTag]) {
                    const ti = await ctx.Provider.GetEntityObject<MJTaggedItemEntity>('MJ: Tagged Items', ctx.User);
                    ti.NewRecord();
                    ti.TagID = tag.ID;
                    ti.EntityID = conceptsMeta!.ID;
                    ti.RecordID = concept.ID;
                    ti.Weight = 0.9;
                    Assert(await ti.Save(), `Failed saving TaggedItem: ${ti.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => { await ti.Delete(); });
                }

                // Confirm ZERO stored graph edges reference any of the 5 artifacts
                const artifactIds = [comp.ID, approvedAction.ID, activeSkill.ID, flowAgent.ID, activeTag.ID]
                    .map((id) => `'${EscapeSQLString(id)}'`)
                    .join(', ');
                const storedCheck = await rv.RunView<{ ID: string }>(
                    {
                        EntityName: 'MJ: Graph Edges',
                        ExtraFilter: `[SourceRecordID] IN (${artifactIds}) OR [TargetRecordID] IN (${artifactIds})`,
                        Fields: ['ID'],
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(storedCheck.Success, `Stored edge check failed: ${storedCheck.ErrorMessage}`);
                AssertEqual(storedCheck.Results.length, 0, 'Expected ZERO stored edges referencing any U2/D22 target artifact');

                // Reload GraphEngine so preloaded stored Describes edge is indexed
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                // Traverse from concept in MJ Canon with depth 4
                const sub = await GraphEngine.Instance.Subgraph(
                    'MJ Canon',
                    [{ EntityName: 'MJ: Graph Concepts', RecordID: concept.ID }],
                    { Depth: 4, MaxNodes: 200 },
                    ctx.User,
                    ctx.Provider,
                );

                const hasNode = (entityName: string, recordId: string): boolean =>
                    sub.Nodes.some(
                        (n) =>
                            n.EntityName.toLowerCase() === entityName.toLowerCase() &&
                            UUIDsEqual(n.RecordID, recordId),
                    );

                Assert(hasNode('MJ: Components', comp.ID), 'Expected approved Component to be reachable from concept with zero stored edges');
                Assert(hasNode('MJ: Actions', approvedAction.ID), 'Expected approved Action to be reachable from concept with zero stored edges');
                Assert(!hasNode('MJ: Actions', unapprovedAction.ID), 'Unapproved code-bearing Action must NOT be reachable (D53)');
                Assert(hasNode('MJ: AI Skills', activeSkill.ID), 'Expected active AI Skill to be reachable from concept with zero stored edges');
                Assert(!hasNode('MJ: AI Skills', deprecatedSkill.ID), 'Deprecated AI Skill must NOT be reachable');
                Assert(hasNode('MJ: AI Agents', flowAgent.ID), 'Expected active Flow Agent to be reachable from concept with zero stored edges');
                Assert(!hasNode('MJ: AI Agents', loopAgent.ID), 'Non-Flow Loop Agent must NOT be reached by FlowAgentEdgeProvider');
                Assert(hasNode('MJ: Tags', activeTag.ID), 'Expected active Tag to be reachable from concept via derived Tagged edge (D22)');
                Assert(!hasNode('MJ: Tags', deprecatedTag.ID), 'Deprecated Tag must NOT be reachable');

                const tagNode = sub.Nodes.find(
                    (n) => n.EntityName === 'MJ: Tags' && UUIDsEqual(n.RecordID, activeTag.ID),
                );
                AssertEqual(tagNode?.CanonState, undefined, 'Tag node must never carry CanonState (D22: tags are never Canon members)');
                const taggedEdge = sub.Edges.find(
                    (e) => e.TypeName === 'Tagged' && UUIDsEqual(e.Target.RecordID, activeTag.ID),
                );
                Assert(taggedEdge != null && taggedEdge.Origin === 'Derived', 'Expected derived Tagged edge to active tag');
            } finally {
                await runCleanups(cleanups);
            }
        },
    },
];

for (const check of CanonWave2U2Checks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
