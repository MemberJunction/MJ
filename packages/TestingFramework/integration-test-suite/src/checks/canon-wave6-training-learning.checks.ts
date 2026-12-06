/**
 * @fileoverview Integration check bundle `'canon-wave6-training-learning'` — Real-database
 * (SQL Server + PostgreSQL) verification of Canon Wave 6 Slices 6.2, 6.3, and 6.4:
 *
 * - `W6_1` (Slice 6.2 / D23): Concept Profiles — selects most-connected Approved concept, gathers
 *   visible `SourcedFrom` chunks, drops ungrounded/unknown-chunk facts fail-closed, writes a
 *   deduplicated `'Update Concept Profile'` proposal through the ledger with clickable chunk
 *   citations (`[[MJ: Content Item Chunks|...|...]]`), never mutates `Specification` before human
 *   settlement (Frozen Test #8), and applies the profile cleanly when a second steward settles it.
 * - `W6_2` (Slice 6.3 / MJ 6213 Phases 2–4 & D46): All settings ship OFF; with D46 ON, an action
 *   governed by an Approved `Policy` concept receives that policy in pre-action context without
 *   blocking, while a Policy the caller cannot see is NEVER shown; Dreaming persists a real
 *   `MJ: AI Agent Learning Cycles` row, stops at `MaxDreamCycleCostUSD`, and enforces the monotonic
 *   `'Untrusted External' <= 'Provisional'` trust ceiling; `DraftSkillProposal` creates a `Pending`
 *   non-canonical skill + `'Draft Skill'` ledger proposal.
 * - `W6_3` (Slice 6.4): Learning from usage — a query executed 8 times against a concept's entity
 *   produces **exactly one** `Proposed` `Measures` edge (`Query -> Concept`, D2 direction) and
 *   **exactly one** `'Create Graph Edge'` (`SamplerStrategy = 'Usage Retrospective'`) proposal,
 *   and re-running after 5 more runs creates zero duplicates.
 *
 * @module @memberjunction/integration-test-suite
 */

import { randomUUID } from 'node:crypto';
import { CompositeKey, RunView, ServerOperationScopeManager } from '@memberjunction/core';
import type { MJActionEntityExtended } from '@memberjunction/actions-base';
import {
    ApplicationSettingEngine,
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    SettleCanonProposal,
    type MJAIAgentEntity,
    type MJAIAgentLearningCycleEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type MJApplicationSettingEntity,
    type MJContentItemChunkEntity,
    type MJContentItemEntity,
    type MJContentSourceEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type MJGraphEdgeTypeEntity,
    type MJQueryEntity,
    type MJQueryEntityEntity,
} from '@memberjunction/core-entities';
import {
    CANON_CONTEXT_SETTING_KEYS,
    CanonD46GoverningPolicyHook,
    CanonDreamingCycleService,
    D46_GOVERNING_POLICIES_CONTEXT_KEY,
    DEFAULT_CANON_CONTEXT_CONFIG,
    DraftSkillProposal,
    type ResolvedGoverningPolicy,
} from '@memberjunction/ai-agents';
import {
    CanonConceptProfileBuilder,
    CanonUsageMeasuresProposer,
} from '@memberjunction/content-pipeline';
import { EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import {
    CleanupWave5Fixtures,
    CreateWave5Concept,
    CreateWave5ContentSource,
    CreateWave5Graph,
    CreateWave5TeardownTracker,
    CreateWave5User,
    GrantWave5GraphPermission,
    ResolveWave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';
import { ExecDialectSQL, QuoteIdent, QuoteTable } from './canon-wave2-security.fixtures';

export const CANON_WAVE6_TRAINING_LEARNING_BUNDLE = 'canon-wave6-training-learning';

function makeSuffix(): string {
    return `w6_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

async function resolveEdgeTypeId(ctx: IntegrationCheckContext, name: string): Promise<string> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView<Pick<MJGraphEdgeTypeEntity, 'ID' | 'Name'>>(
        {
            EntityName: 'MJ: Graph Edge Types',
            Fields: ['ID', 'Name'],
            ExtraFilter: `[Name] = '${EscapeSQLString(name)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        ctx.User,
    );
    const found = res.Results?.[0]?.ID;
    Assert(Boolean(found), `Edge type '${name}' must be seeded`);
    return found!;
}

async function setKnowledgeHubAppSettingTemp(
    ctx: IntegrationCheckContext,
    name: string,
    value: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const khApp = ctx.Provider.Applications?.find(
        (a) => a.Name?.trim().toLowerCase() === 'knowledge hub',
    );
    Assert(Boolean(khApp?.ID), 'Knowledge Hub application must exist for Canon settings');

    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const existingRes = await rv.RunView<Pick<MJApplicationSettingEntity, 'ID' | 'Value'>>(
        {
            EntityName: 'MJ: Application Settings',
            Fields: ['ID', 'Value'],
            ExtraFilter: `[ApplicationID] = '${EscapeSQLString(khApp!.ID)}' AND [Name] = '${EscapeSQLString(name)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        ctx.User,
    );
    const existing = existingRes.Results?.[0];
    if (existing) {
        const prevVal = existing.Value;
        const entity = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', ctx.User);
        Assert(await entity.InnerLoad(CompositeKey.FromID(existing.ID)), `Failed loading ApplicationSetting ${name}`);
        entity.Value = value;
        Assert(await entity.Save(), `Failed updating ApplicationSetting ${name}: ${entity.LatestResult?.CompleteMessage}`);
        tracker.Cleanups.push(async () => {
            const restore = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', ctx.User);
            if (await restore.InnerLoad(CompositeKey.FromID(existing.ID))) {
                restore.Value = prevVal;
                await restore.Save();
            }
            await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);
        });
    } else {
        const entity = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', ctx.User);
        entity.NewRecord();
        entity.ApplicationID = khApp!.ID;
        entity.Name = name;
        entity.Value = value;
        Assert(await entity.Save(), `Failed creating ApplicationSetting ${name}: ${entity.LatestResult?.CompleteMessage}`);
        const createdId = entity.ID;
        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'ApplicationSetting')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(createdId)}'`,
            );
            await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);
        });
    }
    await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);
}

/**
 * W6_1 — Slice 6.2 (D23): Concept Profiles through the ledger with verified visible `SourcedFrom`
 * chunk links, fail-closed ungrounded fact rejection, dedup, and steward settlement.
 */
async function runW6_1ConceptProfiles(ctx: IntegrationCheckContext): Promise<void> {
    const suffix = makeSuffix();
    const lookups = await ResolveWave5Lookups(ctx);
    const tracker = CreateWave5TeardownTracker();
    let failed = false;

    try {
        const graph = await CreateWave5Graph(ctx, lookups, `W6_1 Profile Graph ${suffix}`, tracker);
        const proposer = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w6_1_prop', suffix, tracker);
        const steward = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w6_1_stew', suffix, tracker);
        await GrantWave5GraphPermission(ctx, graph.ID, proposer.ID, 'Approve', tracker);
        await GrantWave5GraphPermission(ctx, graph.ID, steward.ID, 'Approve', tracker);

        const csId = await CreateWave5ContentSource(
            ctx,
            lookups,
            `w6_1_${suffix}`,
            { Enabled: true, GraphID: graph.ID, SourceTrustTier: 'Verified Active' },
            tracker,
        );

        const ci = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
        ci.NewRecord();
        ci.ContentSourceID = csId;
        ci.ContentTypeID = lookups.Wave3Seeds.ContentTypeID;
        ci.ContentFileTypeID = lookups.Wave3Seeds.ContentFileTypeID;
        ci.ContentSourceTypeID = lookups.Wave3Seeds.ContentSourceTypeID;
        ci.Name = `Finance Handbook ${suffix}`;
        ci.Text = 'Annual Recurring Revenue (ARR) excludes one-time professional services fees.';
        ci.Checksum = `w6-1-checksum-${suffix}`;
        ci.URL = `https://example.invalid/w6-1-item/${suffix}`;
        Assert(await ci.Save(), `Failed saving ContentItem: ${ci.LatestResult?.CompleteMessage}`);
        const ciId = ci.ID;
        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'ContentItem')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(ciId)}'`,
            );
        });

        const chunk = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
        chunk.NewRecord();
        chunk.ContentItemID = ci.ID;
        chunk.Sequence = 1;
        chunk.Text = 'Annual Recurring Revenue (ARR) excludes one-time professional services fees.';
        Assert(await chunk.Save(), `Failed saving ContentItemChunk: ${chunk.LatestResult?.CompleteMessage}`);
        const chunkId = chunk.ID;
        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'ContentItemChunk')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(chunkId)}'`,
            );
        });

        const concept = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graph.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `ARR Profile Target ${suffix}`,
                Description: 'Target concept for Wave 6.2 profile builder check.',
                Status: 'Approved',
                Origin: 'Declared',
                SourcedFromChunkID: chunk.ID,
            },
            tracker,
        );

        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        const builder = new CanonConceptProfileBuilder();
        const firstRun = await builder.BuildProfiles(
            {
                GraphID: graph.ID,
                ConceptIDs: [concept.ID],
                Synthesizer: async ({ Chunks }) => [
                    { Statement: 'ARR excludes one-time professional services fees.', SourceChunkID: Chunks[0].ChunkID },
                    { Statement: 'Fabricated ungrounded fact.', SourceChunkID: '00000000-0000-0000-0000-000000000099' },
                ],
            },
            proposer,
            ctx.Provider,
        );

        AssertEqual(firstRun.CreatedProposals, 1, 'W6_1: should create 1 Update Concept Profile proposal');
        const outcome = firstRun.Outcomes[0];
        AssertEqual(outcome.GroundedFacts.length, 1, 'W6_1: exactly 1 grounded fact should survive');
        AssertEqual(outcome.DroppedUngroundedFacts, 1, 'W6_1: fabricated fact must be dropped fail-closed');
        Assert(
            Boolean(outcome.SpecificationDraft?.includes(`[[MJ: Content Item Chunks|${chunk.ID}|`)),
            'W6_1: rendered profile draft must include clickable chunk citation token',
        );
        Assert(Boolean(outcome.ProposalID), 'W6_1: ProposalID must be recorded');

        // Frozen Test #8: concept Specification MUST NOT be mutated before human approval!
        const beforeReload = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
        Assert(await beforeReload.InnerLoad(CompositeKey.FromID(concept.ID)), 'W6_1: reload concept before settle');
        Assert(!beforeReload.Specification?.includes('ARR excludes one-time'), 'W6_1: Specification must remain untouched prior to settlement');

        // Dedup: second run MUST skip creating a duplicate open proposal
        const secondRun = await builder.BuildProfiles(
            {
                GraphID: graph.ID,
                ConceptIDs: [concept.ID],
            },
            proposer,
            ctx.Provider,
        );
        AssertEqual(secondRun.CreatedProposals, 0, 'W6_1: second run must not create duplicate proposal');
        AssertEqual(secondRun.SkippedDuplicates, 1, 'W6_1: second run must report SkippedDuplicate');

        // Steward settles proposal -> applies grounded Specification with chunk link!
        const propEntity = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
            PROPOSAL_LEDGER_ENTITY,
            steward,
        );
        Assert(await propEntity.InnerLoad(CompositeKey.FromID(outcome.ProposalID!)), 'W6_1: load proposal for settlement');
        const settled = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            SettleCanonProposal(propEntity, 'Approved', steward, ctx.Provider),
        );
        Assert(settled.Settled, 'W6_1: steward settlement must succeed');

        const afterReload = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
        Assert(await afterReload.InnerLoad(CompositeKey.FromID(concept.ID)), 'W6_1: reload concept after settle');
        Assert(
            Boolean(afterReload.Specification?.includes(`[[MJ: Content Item Chunks|${chunk.ID}|`)),
            'W6_1: settled concept Specification must carry the clickable SourcedFrom chunk link',
        );
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(`${CANON_WAVE6_TRAINING_LEARNING_BUNDLE}.W6_1`, ctx, tracker, failed);
    }
}

/**
 * W6_2 — Slice 6.3 (MJ 6213 Phases 2–4 & D46): default-off flags, live D46 governing policy
 * pre-action context injection with visibility isolation, Dreaming cost cap + monotonic Untrusted
 * External <= Provisional ceiling, and DraftSkillProposal.
 */
async function runW6_2LearningAndD46(ctx: IntegrationCheckContext): Promise<void> {
    const suffix = makeSuffix();
    const lookups = await ResolveWave5Lookups(ctx);
    const tracker = CreateWave5TeardownTracker();
    let failed = false;

    try {
        AssertEqual(DEFAULT_CANON_CONTEXT_CONFIG.GoverningPoliciesBeforeActionEnabled, false, 'W6_2: D46 ships OFF');
        AssertEqual(DEFAULT_CANON_CONTEXT_CONFIG.DreamingEnabled, false, 'W6_2: Dreaming ships OFF');
        AssertEqual(DEFAULT_CANON_CONTEXT_CONFIG.HarnessRefinerEnabled, false, 'W6_2: Harness Refiner ships OFF');

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const actionRes = await rv.RunView<Pick<MJActionEntityExtended, 'ID' | 'Name'>>(
            { EntityName: 'MJ: Actions', Fields: ['ID', 'Name'], MaxRows: 1, ResultType: 'simple' },
            ctx.User,
        );
        const actionRow = actionRes.Results?.[0];
        Assert(Boolean(actionRow?.ID), 'W6_2: requires at least one seeded MJ: Actions row');
        const actionsEntityId = ctx.Provider.EntityByName('MJ: Actions')?.ID;
        Assert(Boolean(actionsEntityId), 'W6_2: MJ: Actions entity metadata required');
        const governsEdgeTypeId = await resolveEdgeTypeId(ctx, 'Governs');

        const visibleGraph = await CreateWave5Graph(ctx, lookups, `W6_2 Visible Graph ${suffix}`, tracker);
        const hiddenGraph = await CreateWave5Graph(ctx, lookups, `W6_2 Hidden Graph ${suffix}`, tracker);
        const reader = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w6_2_reader', suffix, tracker);
        // Grant reader Use ONLY on visibleGraph — NOT on hiddenGraph!
        await GrantWave5GraphPermission(ctx, visibleGraph.ID, reader.ID, 'Use', tracker);

        const visiblePolicy = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: visibleGraph.ID,
                ConceptTypeID: lookups.PolicyConceptTypeID,
                Name: `Visible Action Policy ${suffix}`,
                Description: 'Visible policy governing the target action.',
                Status: 'Approved',
                Origin: 'Declared',
            },
            tracker,
        );
        const hiddenPolicy = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: hiddenGraph.ID,
                ConceptTypeID: lookups.PolicyConceptTypeID,
                Name: `Secret Hidden Policy ${suffix}`,
                Description: 'Confidential policy in unshared graph.',
                Status: 'Approved',
                Origin: 'Declared',
            },
            tracker,
        );

        for (const [gId, pId] of [
            [visibleGraph.ID, visiblePolicy.ID],
            [hiddenGraph.ID, hiddenPolicy.ID],
        ]) {
            const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
            edge.NewRecord();
            edge.GraphID = gId;
            edge.EdgeTypeID = governsEdgeTypeId;
            edge.SourceEntityID = lookups.ConceptsEntityID;
            edge.SourceRecordID = pId;
            edge.TargetEntityID = actionsEntityId!;
            edge.TargetRecordID = actionRow!.ID;
            edge.Status = 'Approved';
            Assert(await edge.Save(), `Failed saving Governs edge: ${edge.LatestResult?.CompleteMessage}`);
            tracker.EdgeIDs.push(edge.ID);
        }

        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        const hook = new CanonD46GoverningPolicyHook();
        const hookCtx = {
            Action: { name: actionRow!.Name, params: {} },
            ActionEntity: actionRow as MJActionEntityExtended,
            Params: { contextUser: reader, provider: ctx.Provider, conversationMessages: [] } as never,
            ContextUser: reader,
            Provider: ctx.Provider,
            InjectedContexts: [] as string[],
            Metadata: {} as Record<string, unknown>,
        };

        // 1. D46 OFF -> nothing injected
        const offRes = await hook.BeforeAction(hookCtx);
        Assert(offRes === undefined, 'W6_2: D46 hook must inject nothing when setting is OFF');

        // 2. D46 ON -> visible Policy injected, hidden Policy NEVER shown, never blocks
        await setKnowledgeHubAppSettingTemp(
            ctx,
            CANON_CONTEXT_SETTING_KEYS.GoverningPoliciesBeforeActionEnabled,
            'true',
            tracker,
        );
        const onRes = await hook.BeforeAction(hookCtx);
        Assert(Boolean(onRes), 'W6_2: D46 hook must return result when setting is ON');
        AssertEqual(onRes!.Blocked, false, 'W6_2: D46 must NEVER block action execution');
        Assert(
            Boolean(onRes!.InjectedContext?.includes(visiblePolicy.Name)),
            'W6_2: visible governing policy must be injected into context before action runs',
        );
        const injectedLower = (onRes!.InjectedContext ?? '').toLowerCase();
        Assert(
            !injectedLower.includes(hiddenPolicy.Name.toLowerCase()) &&
                !injectedLower.includes(NormalizeUUID(hiddenPolicy.ID)),
            'W6_2: hidden governing policy must NEVER be leaked to reader',
        );
        const injectedPolicies = onRes!.Metadata?.[D46_GOVERNING_POLICIES_CONTEXT_KEY] as ResolvedGoverningPolicy[];
        AssertEqual(injectedPolicies.length, 1, 'W6_2: only 1 visible governing policy should be resolved');
        Assert(UUIDsEqual(injectedPolicies[0].ConceptID, visiblePolicy.ID), 'W6_2: resolved policy ID must match visible policy');

        // 3. Dreaming live DB cycle: cost cap stops cleanly
        const agentRes = await rv.RunView<Pick<MJAIAgentEntity, 'ID' | 'Name'>>(
            { EntityName: 'MJ: AI Agents', Fields: ['ID', 'Name'], MaxRows: 1, ResultType: 'simple' },
            ctx.User,
        );
        const agentId = agentRes.Results?.[0]?.ID;
        Assert(Boolean(agentId), 'W6_2: requires at least one seeded MJ: AI Agents row');

        await setKnowledgeHubAppSettingTemp(ctx, CANON_CONTEXT_SETTING_KEYS.DreamingEnabled, 'true', tracker);
        await setKnowledgeHubAppSettingTemp(ctx, CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD, '0.05', tracker);

        let synthCalls = 0;
        const dreaming = new CanonDreamingCycleService();
        const dreamRes = await dreaming.RunCycle(
            {
                AgentID: agentId!,
                Samples: [
                    { SamplerStrategy: 'Distant Note Pair', Key: `w6-s1-${suffix}`, Summary: 'Sample 1', Sources: [] },
                    { SamplerStrategy: 'Distant Note Pair', Key: `w6-s2-${suffix}`, Summary: 'Sample 2', Sources: [] },
                    { SamplerStrategy: 'Distant Note Pair', Key: `w6-s3-${suffix}`, Summary: 'Sample 3', Sources: [] },
                ],
                Synthesizer: async () => {
                    synthCalls++;
                    return { CostUSD: 0.03, Candidates: [] };
                },
            },
            ctx.User,
            ctx.Provider,
        );
        Assert(dreamRes.Executed, 'W6_2: Dreaming cycle must execute when enabled');
        Assert(dreamRes.StoppedAtCostCap, 'W6_2: Dreaming cycle must stop at MaxDreamCycleCostUSD ($0.05)');
        AssertEqual(synthCalls, 2, 'W6_2: sample 3 must not execute after hitting cost cap');
        Assert(Boolean(dreamRes.LearningCycleID), 'W6_2: LearningCycle row must be persisted');
        const cycleId = dreamRes.LearningCycleID!;
        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentLearningCycle')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(cycleId)}'`,
            );
        });

        const loadedCycle = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleEntity>(
            'MJ: AI Agent Learning Cycles',
            ctx.User,
        );
        Assert(await loadedCycle.InnerLoad(CompositeKey.FromID(cycleId)), 'W6_2: persisted Dreaming cycle must load');
        AssertEqual(loadedCycle.CycleType, 'Dreaming', 'W6_2: CycleType must be Dreaming');

        // 4. DraftSkillProposal with Untrusted External ceiling -> Pending non-canonical skill + Provisional cap
        const drafted = await DraftSkillProposal(
            {
                Name: `W6_2 Drafted Skill ${suffix}`,
                Description: 'Skill drafted from trajectory',
                Instructions: 'Verify policy constraints before issuing refunds.',
                TargetAgentID: agentId!,
                Rationale: 'Extracted from recurring trajectory.',
                ProblemKey: `w6-2-skill-${suffix}`,
                SourceTrustCeiling: 'Untrusted External',
            },
            ctx.User,
            ctx.Provider,
        );
        AssertEqual(drafted.SkillStatus, 'Pending', 'W6_2: drafted skill must be Pending');
        AssertEqual(drafted.TrustCeiling.MaxAllowedStatus, 'Provisional', 'W6_2: Untrusted External skill cannot rise above Provisional');
        tracker.Cleanups.push(async () => {
            if (drafted.ApprovalRequestID) {
                await ExecDialectSQL(
                    ctx,
                    `UPDATE ${QuoteTable(ctx, 'AIAgentLearningCycleProposal')} SET ${QuoteIdent(ctx, 'ApprovalRequestID')} = NULL WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(drafted.ProposalID)}'`,
                );
                await ExecDialectSQL(
                    ctx,
                    `DELETE FROM ${QuoteTable(ctx, 'AIAgentRequest')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(drafted.ApprovalRequestID)}'`,
                );
            }
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentLearningCycleProposal')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(drafted.ProposalID)}'`,
            );
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AISkill')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(drafted.SkillID)}'`,
            );
        });
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(`${CANON_WAVE6_TRAINING_LEARNING_BUNDLE}.W6_2`, ctx, tracker, failed);
    }
}

/**
 * W6_3 — Slice 6.4: Learning from usage — a query executed 8 times against a concept's entity
 * produces EXACTLY ONE `Proposed` `Measures` edge (`Query -> Concept`) and ONE ledger proposal,
 * and re-running after 5 more runs creates zero duplicates.
 */
async function runW6_3UsageMeasuresProposer(ctx: IntegrationCheckContext): Promise<void> {
    const suffix = makeSuffix();
    const lookups = await ResolveWave5Lookups(ctx);
    const tracker = CreateWave5TeardownTracker();
    let failed = false;

    try {
        const graph = await CreateWave5Graph(ctx, lookups, `W6_3 Usage Graph ${suffix}`, tracker);
        const proposerUser = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w6_3_prop', suffix, tracker);
        await GrantWave5GraphPermission(ctx, graph.ID, proposerUser.ID, 'Approve', tracker);

        const entitiesEntityId = ctx.Provider.EntityByName('MJ: Entities')?.ID;
        const usersEntityId = ctx.Provider.EntityByName('MJ: Users')?.ID;
        const queriesEntityId = ctx.Provider.EntityByName('MJ: Queries')?.ID;
        Assert(Boolean(entitiesEntityId && usersEntityId && queriesEntityId), 'W6_3: core entity metadata required');
        const describesEdgeTypeId = await resolveEdgeTypeId(ctx, 'Describes');

        const concept = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graph.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `Active Users Metric ${suffix}`,
                Description: 'Measures active users count.',
                Status: 'Approved',
                Origin: 'Declared',
            },
            tracker,
        );

        const descEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
        descEdge.NewRecord();
        descEdge.GraphID = graph.ID;
        descEdge.EdgeTypeID = describesEdgeTypeId;
        descEdge.SourceEntityID = entitiesEntityId!;
        descEdge.SourceRecordID = usersEntityId!;
        descEdge.TargetEntityID = lookups.ConceptsEntityID;
        descEdge.TargetRecordID = concept.ID;
        descEdge.Status = 'Approved';
        Assert(await descEdge.Save(), `Failed saving Describes edge: ${descEdge.LatestResult?.CompleteMessage}`);
        tracker.EdgeIDs.push(descEdge.ID);

        const queryId = randomUUID().toUpperCase();
        const qeId = randomUUID().toUpperCase();
        await ExecDialectSQL(
            ctx,
            `INSERT INTO ${QuoteTable(ctx, 'Query')} (${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'Name')}, ${QuoteIdent(ctx, 'SQL')}, ${QuoteIdent(ctx, 'Status')}) ` +
                `VALUES ('${queryId}', 'W6_3 Active Users Query ${EscapeSQLString(suffix)}', 'SELECT COUNT(*) AS ActiveUsers FROM __mj.vwUsers', 'Pending')`,
        );
        await ExecDialectSQL(
            ctx,
            `INSERT INTO ${QuoteTable(ctx, 'QueryEntity')} (${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'QueryID')}, ${QuoteIdent(ctx, 'EntityID')}) ` +
                `VALUES ('${qeId}', '${queryId}', '${EscapeSQLString(usersEntityId!)}')`,
        );

        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'QueryEntity')} WHERE ${QuoteIdent(ctx, 'QueryID')} = '${EscapeSQLString(queryId)}'`,
            );
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'Query')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(queryId)}'`,
            );
        });

        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        const proposer = new CanonUsageMeasuresProposer();
        const firstRun = await proposer.ProposeMeasuresEdges(
            {
                GraphID: graph.ID,
                MinRunCount: 3,
                IncludeAuditLogRuns: false,
                IncludeApprovedQueries: false,
                ObservedQueryRuns: Array.from({ length: 8 }, (_, i) => ({
                    QueryID: queryId,
                    UserID: i % 2 === 0 ? proposerUser.ID : ctx.User.ID,
                    ExecutedAt: new Date(Date.now() - i * 60_000),
                })),
            },
            proposerUser,
            ctx.Provider,
        );

        AssertEqual(firstRun.CreatedProposals, 1, 'W6_3: 8 runs of same query must produce EXACTLY 1 Measures proposal');
        AssertEqual(firstRun.Outcomes[0].RunCount, 8, 'W6_3: aggregated run count must be 8');
        const createdEdgeId = firstRun.Outcomes[0].EdgeID!;
        tracker.EdgeIDs.push(createdEdgeId);

        const loadedEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
        Assert(await loadedEdge.InnerLoad(CompositeKey.FromID(createdEdgeId)), 'W6_3: proposed Measures edge must load');
        AssertEqual(loadedEdge.Status, 'Proposed', 'W6_3: Measures edge must land Proposed (Frozen Test #8)');
        Assert(UUIDsEqual(loadedEdge.SourceEntityID, queriesEntityId!), 'W6_3: D2 direction source must be MJ: Queries');
        Assert(UUIDsEqual(loadedEdge.SourceRecordID, queryId), 'W6_3: D2 direction source record must be QueryID');
        Assert(UUIDsEqual(loadedEdge.TargetEntityID, lookups.ConceptsEntityID), 'W6_3: D2 direction target must be MJ: Graph Concepts');
        Assert(UUIDsEqual(loadedEdge.TargetRecordID, concept.ID), 'W6_3: D2 direction target record must be ConceptID');

        const secondRun = await proposer.ProposeMeasuresEdges(
            {
                GraphID: graph.ID,
                MinRunCount: 3,
                IncludeAuditLogRuns: false,
                IncludeApprovedQueries: false,
                ObservedQueryRuns: Array.from({ length: 5 }, () => ({
                    QueryID: queryId,
                    UserID: proposerUser.ID,
                })),
            },
            proposerUser,
            ctx.Provider,
        );
        AssertEqual(secondRun.CreatedProposals, 0, 'W6_3: repeated runs must produce 0 additional proposals');
        Assert(
            secondRun.SkippedExistingEdges === 1 || secondRun.SkippedExistingProposals === 1,
            'W6_3: second run must report existing edge/proposal skip',
        );
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(`${CANON_WAVE6_TRAINING_LEARNING_BUNDLE}.W6_3`, ctx, tracker, failed);
    }
}

export const CanonWave6TrainingLearningChecks: NamedCheck[] = [
    {
        Id: `${CANON_WAVE6_TRAINING_LEARNING_BUNDLE}.W6_1`,
        Name: 'W6_1: Slice 6.2 (D23) — Concept Profiles through ledger with verified visible SourcedFrom chunk links, fail-closed ungrounded rejection, dedup, and settlement',
        Fn: runW6_1ConceptProfiles,
    },
    {
        Id: `${CANON_WAVE6_TRAINING_LEARNING_BUNDLE}.W6_2`,
        Name: 'W6_2: Slice 6.3 (MJ 6213 & D46) — off-by-default flags, D46 governing policy pre-action context with visibility isolation, Dreaming cost cap, Untrusted External ceiling, and DraftSkillProposal',
        Fn: runW6_2LearningAndD46,
    },
    {
        Id: `${CANON_WAVE6_TRAINING_LEARNING_BUNDLE}.W6_3`,
        Name: 'W6_3: Slice 6.4 — Usage-driven Measures edge proposals deduplicated to one proposal across repeated query runs (D2 artifact -> concept)',
        Fn: runW6_3UsageMeasuresProposer,
    },
];

for (const check of CanonWave6TrainingLearningChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
