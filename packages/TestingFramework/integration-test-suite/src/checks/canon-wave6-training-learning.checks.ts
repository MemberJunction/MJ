/**
 * @fileoverview Integration check bundle `'canon-wave6-training-learning'` (`IT225`) — Real-database
 * (SQL Server + PostgreSQL) deterministic (`$0`) verification of Canon Wave 6 Slices 6.2, 6.3,
 * 6.4, and Follow-Up Slice 2:
 *
 * - `W6_1` (Slice 6.2 / D23): Concept Profiles — verifies the `Build Canon Concept Profiles`
 *   Action (`Active`) and `Canon Concept Profile Builder` Scheduled Job (`Disabled`); verifies a
 *   restricted Read-only user is refused by the Action; runs `CanonConceptProfileBuilder` with a
 *   deterministic `PromptRunnerFactory` verifying `PromptRunIDs` on result + ledger `GeneratorMetadata`,
 *   fail-closed ungrounded fact rejection, clickable chunk citations, Frozen Test #8, dedup, and
 *   steward settlement.
 * - `W6_2` (Slice 6.3 / MJ 6213 & D46): Verifies all 4 Wave 6 Actions (`Active`) and 4 Scheduled
 *   Jobs (`Disabled`); verifies default-off flags and `MaxHarnessRefinerCostUSD > 0`; verifies D46
 *   governing policy injection through `ExecuteActionWithMiddlewareHooks` (pushed once per action
 *   per run, never blocks, hidden policies never leaked); verifies restricted `UI`-role user is
 *   refused by `Run Canon Dreaming Cycle` and `Run Canon Harness Refiner`; verifies Dreaming &
 *   Harness Refiner cost caps + D33 same-model refusal + `DraftSkillProposal`.
 * - `W6_3` (Slice 6.4): Learning from usage — creates a real `Approved` `MJ: Queries` row with
 *   `AuditQueryRuns = true`, executes `RunQuery` 3 times (`ForceAuditLog = true`), waits for real
 *   `'Run Query'` rows in `MJ: Audit Logs`, verifies Read-only user is refused by
 *   `Propose Canon Usage Measures` Action (requires `Use`), runs `Propose Canon Usage Measures` as
 *   an approver WITHOUT `IncludeAuditLogRuns: false` or injected `ObservedQueryRuns`, asserts
 *   EXACTLY ONE `Proposed` `Measures` edge (`Query -> Concept`) and ONE ledger proposal, and
 *   verifies repeated query runs + second Action invocation produce zero duplicates.
 *
 * @module @memberjunction/integration-test-suite
 */

import { randomUUID } from 'node:crypto';
import {
    CompositeKey,
    RunQuery,
    RunView,
    ServerOperationScopeManager,
    type IMetadataProvider,
    type IRunQueryProvider,
} from '@memberjunction/core';
import { ActionEngineServer } from '@memberjunction/actions';
import {
    ActionParam,
    RunActionParams,
    type MJActionEntityExtended,
} from '@memberjunction/actions-base';
import '@memberjunction/actions-content-autotag';
import '@memberjunction/core-actions';
import type { AIPromptParams } from '@memberjunction/ai-core-plus';
import type { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import {
    ApplicationSettingEngine,
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    QueryEngine,
    SettleCanonProposal,
    type MJAIAgentEntity,
    type MJAIAgentLearningCycleEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type MJApplicationSettingEntity,
    type MJAuditLogEntity,
    type MJContentItemChunkEntity,
    type MJContentItemEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type MJGraphEdgeTypeEntity,
    type MJQueryEntity,
    type MJQueryEntityEntity,
    type MJScheduledJobEntity,
} from '@memberjunction/core-entities';
import {
    CANON_CONTEXT_SETTING_KEYS,
    CANON_DREAMING_FALSIFIER_PROMPT_NAME,
    CANON_DREAMING_SYNTHESIZER_PROMPT_NAME,
    CANON_HARNESS_REFINER_BLIND_JUDGE_PROMPT_NAME,
    CANON_HARNESS_REFINER_PROPOSER_PROMPT_NAME,
    CanonD46GoverningPolicyHook,
    CanonDreamingCycleService,
    CanonHarnessRefinerService,
    D46_GOVERNING_POLICIES_CONTEXT_KEY,
    DEFAULT_CANON_CONTEXT_CONFIG,
    DraftSkillProposal,
    EnsureCanonMiddlewareHooksLoaded,
    ExecuteActionWithMiddlewareHooks,
    type ResolvedGoverningPolicy,
} from '@memberjunction/ai-agents';
import {
    CANON_CONCEPT_PROFILE_SYNTHESIS_PROMPT_NAME,
    CanonConceptProfileBuilder,
} from '@memberjunction/content-pipeline';
import { EscapeSQLString, NormalizeUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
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

const WAVE6_ACTION_NAMES = [
    'Build Canon Concept Profiles',
    'Propose Canon Usage Measures',
    'Run Canon Dreaming Cycle',
    'Run Canon Harness Refiner',
] as const;

const WAVE6_JOB_NAMES = [
    'Canon Concept Profile Builder',
    'Canon Usage Measures Proposer',
    'Canon Dreaming Cycle',
    'Canon Harness Refiner',
] as const;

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

async function resolveTwoDistinctModelIds(ctx: IntegrationCheckContext): Promise<{
    readonly ProposerModelID: string;
    readonly JudgeModelID: string;
}> {
    await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
    const models = AIEngine.Instance.Models ?? [];
    Assert(models.length >= 2, 'Wave 6 checks require at least two seeded MJ: AI Models rows');
    return {
        ProposerModelID: models[0].ID,
        JudgeModelID: models[1].ID,
    };
}

async function resolveRoleId(ctx: IntegrationCheckContext, roleName: string): Promise<string> {
    const role = ctx.Provider.Roles?.find((r) => (r.Name ?? '').trim().toLowerCase() === roleName.toLowerCase());
    Assert(Boolean(role?.ID), `Seeded role '${roleName}' must exist in metadata`);
    return role!.ID;
}

async function waitForRunQueryAuditLogs(
    ctx: IntegrationCheckContext,
    queryId: string,
    minCount: number,
    timeoutMs: number = 10_000,
): Promise<number> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const deadline = Date.now() + timeoutMs;
    let count = 0;
    while (Date.now() < deadline) {
        const res = await rv.RunView<Pick<MJAuditLogEntity, 'ID'>>(
            {
                EntityName: 'MJ: Audit Logs',
                Fields: ['ID'],
                ExtraFilter: `[AuditLogType] = 'Run Query' AND [RecordID] = '${EscapeSQLString(queryId)}' AND [Status] = 'Success'`,
                ResultType: 'simple',
            },
            ctx.User,
        );
        if (res.Success) {
            count = res.Results?.length ?? 0;
            if (count >= minCount) {
                return count;
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return count;
}

/**
 * W6_1 — Slice 6.2 (D23): Concept Profiles through the ledger with Action authorization, managed
 * prompt runner, PromptRunIDs persistence, verified visible `SourcedFrom` chunk links, fail-closed
 * ungrounded fact rejection, dedup, Frozen Test #8, and steward settlement.
 */
async function runW6_1ConceptProfiles(ctx: IntegrationCheckContext): Promise<void> {
    const suffix = makeSuffix();
    const lookups = await ResolveWave5Lookups(ctx);
    const tracker = CreateWave5TeardownTracker();
    let failed = false;

    try {
        await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
        const profileAction = ActionEngineServer.Instance.Actions.find(
            (a) => a.Name === 'Build Canon Concept Profiles',
        );
        Assert(Boolean(profileAction), 'W6_1: Build Canon Concept Profiles action must be seeded');
        AssertEqual(profileAction!.Status, 'Active', 'W6_1: Build Canon Concept Profiles action must be Active');

        const graph = await CreateWave5Graph(ctx, lookups, `W6_1 Profile Graph ${suffix}`, tracker);
        const readOnlyUser = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w6_1_ro', suffix, tracker);
        const proposer = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w6_1_prop', suffix, tracker);
        const steward = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w6_1_stew', suffix, tracker);
        await GrantWave5GraphPermission(ctx, graph.ID, readOnlyUser.ID, 'Read', tracker);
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
        const { ProposerModelID } = await resolveTwoDistinctModelIds(ctx);

        // Restricted user (Read-only on graph) MUST be refused by the Action when DryRun=false
        const restrictedActionRes = await ActionEngineServer.Instance.RunAction({
            Action: profileAction!,
            ContextUser: readOnlyUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: [
                Object.assign(new ActionParam(), { Name: 'GraphName', Type: 'Input', Value: graph.Name }),
                Object.assign(new ActionParam(), { Name: 'ConceptIDs', Type: 'Input', Value: concept.ID }),
            ],
        });
        AssertEqual(
            restrictedActionRes.Success,
            false,
            'W6_1: Build Canon Concept Profiles action must refuse a Read-only user on non-DryRun execution',
        );

        // Deterministic managed-prompt runner fixture ($0 deterministic tier; live models tested in IT232)
        const syntheticPromptRunId = randomUUID().toUpperCase();
        const promptRunnerFactory = (): AIPromptRunner =>
            ({
                ExecutePrompt: async (params: AIPromptParams) => {
                    AssertEqual(
                        params.prompt?.Name,
                        CANON_CONCEPT_PROFILE_SYNTHESIS_PROMPT_NAME,
                        'W6_1: must invoke Canon Concept Profile Synthesis managed prompt',
                    );
                    return {
                        success: true,
                        result: {
                            facts: [
                                {
                                    statement: 'ARR excludes one-time professional services fees.',
                                    sourceChunkId: chunk.ID,
                                },
                                {
                                    statement: 'Fabricated ungrounded fact.',
                                    sourceChunkId: '00000000-0000-0000-0000-000000000099',
                                },
                            ],
                        },
                        promptRun: {
                            ID: syntheticPromptRunId,
                            ModelID: ProposerModelID,
                            Cost: 0.0012,
                            TotalCost: 0.0012,
                            DescendantCost: null,
                        },
                    };
                },
                FlushPendingSaves: async () => undefined,
            }) as unknown as AIPromptRunner;

        const builder = new CanonConceptProfileBuilder();
        const firstRun = await builder.BuildProfiles(
            {
                GraphID: graph.ID,
                ConceptIDs: [concept.ID],
                PromptRunnerFactory: promptRunnerFactory,
            },
            proposer,
            ctx.Provider,
        );

        AssertEqual(firstRun.CreatedProposals, 1, 'W6_1: should create 1 Update Concept Profile proposal');
        AssertEqual(firstRun.PromptRunIDs.length, 1, 'W6_1: should record 1 prompt run ID');
        Assert(UUIDsEqual(firstRun.PromptRunIDs[0], syntheticPromptRunId), 'W6_1: prompt run ID must match runner output');
        AssertEqual(firstRun.TotalCostUSD, 0.0012, 'W6_1: total cost must come from prompt run');

        const outcome = firstRun.Outcomes[0];
        AssertEqual(outcome.GroundedFacts.length, 1, 'W6_1: exactly 1 grounded fact should survive');
        AssertEqual(outcome.DroppedUngroundedFacts, 1, 'W6_1: fabricated fact must be dropped fail-closed');
        Assert(
            Boolean(outcome.SpecificationDraft?.includes(`[[MJ: Content Item Chunks|${chunk.ID}|`)),
            'W6_1: rendered profile draft must include clickable chunk citation token',
        );
        Assert(Boolean(outcome.ProposalID), 'W6_1: ProposalID must be recorded');

        // Verify persisted ledger row carries GeneratorMetadata with PromptRunIDs and ProposingModelID
        const propEntity = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
            PROPOSAL_LEDGER_ENTITY,
            steward,
        );
        Assert(await propEntity.InnerLoad(CompositeKey.FromID(outcome.ProposalID!)), 'W6_1: load proposal for metadata & settlement');
        const genMeta = SafeJSONParse<{ promptRunIds?: string[] }>(propEntity.GeneratorMetadata ?? '');
        Assert(
            Array.isArray(genMeta?.promptRunIds) && genMeta!.promptRunIds.some((id) => UUIDsEqual(id, syntheticPromptRunId)),
            'W6_1: persisted proposal GeneratorMetadata must include PromptRunIDs',
        );
        Assert(
            Boolean(propEntity.ProposingModelID && UUIDsEqual(propEntity.ProposingModelID, ProposerModelID)),
            'W6_1: persisted proposal must record ProposingModelID from prompt run',
        );

        // Frozen Test #8: concept Specification MUST NOT be mutated before human approval!
        const beforeReload = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
        Assert(await beforeReload.InnerLoad(CompositeKey.FromID(concept.ID)), 'W6_1: reload concept before settle');
        Assert(!beforeReload.Specification?.includes('ARR excludes one-time'), 'W6_1: Specification must remain untouched prior to settlement');

        // Dedup: second run MUST skip creating a duplicate open proposal without re-invoking the prompt
        let secondPromptCalls = 0;
        const secondRun = await builder.BuildProfiles(
            {
                GraphID: graph.ID,
                ConceptIDs: [concept.ID],
                PromptRunnerFactory: () =>
                    ({
                        ExecutePrompt: async () => {
                            secondPromptCalls++;
                            throw new Error('W6_1: dedup must skip before calling prompt runner');
                        },
                        FlushPendingSaves: async () => undefined,
                    }) as unknown as AIPromptRunner,
            },
            proposer,
            ctx.Provider,
        );
        AssertEqual(secondRun.CreatedProposals, 0, 'W6_1: second run must not create duplicate proposal');
        AssertEqual(secondRun.SkippedDuplicates, 1, 'W6_1: second run must report SkippedDuplicate');
        AssertEqual(secondPromptCalls, 0, 'W6_1: dedup must skip before executing managed prompt');

        // Steward settles proposal -> applies grounded Specification with chunk link!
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
 * W6_2 — Slice 6.3 (MJ 6213 Phases 2–4, D46, & Slice 2):
 * - All 4 Wave 6 Actions are seeded Active and all 4 Scheduled Jobs ship Disabled.
 * - Default-off flags and MaxHarnessRefinerCostUSD > 0.
 * - D46 hook wired through `ExecuteActionWithMiddlewareHooks`: injects visible Policy ONCE per
 *   action per run, never leaks hidden policies, never blocks.
 * - Restricted `UI`-role user is refused by `Run Canon Dreaming Cycle` and `Run Canon Harness Refiner`.
 * - Dreaming and Harness Refiner both enforce cost caps, D33 same-model refusal, and persist real
 *   `MJ: AI Agent Learning Cycles` rows.
 * - `DraftSkillProposal` creates a `Pending` non-canonical skill capped at `Provisional`.
 */
async function runW6_2LearningAndD46(ctx: IntegrationCheckContext): Promise<void> {
    const suffix = makeSuffix();
    const lookups = await ResolveWave5Lookups(ctx);
    const tracker = CreateWave5TeardownTracker();
    let failed = false;

    try {
        AssertEqual(DEFAULT_CANON_CONTEXT_CONFIG.GoverningPoliciesBeforeActionEnabled, false, 'W6_2: D46 ships OFF');
        AssertEqual(DEFAULT_CANON_CONTEXT_CONFIG.DreamingEnabled, true, 'W6_2: Dreaming ships smart-ON with $0 no-op guards and $1.00 cap');
        AssertEqual(DEFAULT_CANON_CONTEXT_CONFIG.HarnessRefinerEnabled, false, 'W6_2: Harness Refiner ships OFF');
        Assert(DEFAULT_CANON_CONTEXT_CONFIG.MaxHarnessRefinerCostUSD > 0, 'W6_2: MaxHarnessRefinerCostUSD default > 0');

        // Verify all 4 Wave 6 Actions (Active) and 4 Scheduled Jobs (Disabled) are seeded
        await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
        for (const actionName of WAVE6_ACTION_NAMES) {
            const action = ActionEngineServer.Instance.Actions.find((a) => a.Name === actionName);
            Assert(Boolean(action), `W6_2: Action '${actionName}' must be seeded`);
            AssertEqual(action!.Status, 'Active', `W6_2: Action '${actionName}' must be Active`);
        }

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        for (const jobName of WAVE6_JOB_NAMES) {
            const jobRes = await rv.RunView<Pick<MJScheduledJobEntity, 'ID' | 'Name' | 'Status'>>(
                {
                    EntityName: 'MJ: Scheduled Jobs',
                    Fields: ['ID', 'Name', 'Status'],
                    ExtraFilter: `[Name] = '${EscapeSQLString(jobName)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                ctx.User,
            );
            Assert(jobRes.Success && (jobRes.Results?.length ?? 0) === 1, `W6_2: Scheduled Job '${jobName}' must be seeded`);
            AssertEqual(jobRes.Results![0].Status, 'Disabled', `W6_2: Scheduled Job '${jobName}' must ship Disabled`);
        }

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
        EnsureCanonMiddlewareHooksLoaded();

        // 1. D46 OFF -> ExecuteActionWithMiddlewareHooks pushes nothing
        const agentRunParams = {
            contextUser: reader,
            provider: ctx.Provider,
            conversationMessages: [] as Array<{ role: string; content: string }>,
        };
        let underlyingCalls = 0;
        const execStub = async () => {
            underlyingCalls++;
            return {
                Success: true,
                Message: 'ok',
                Params: [],
                RunParams: new RunActionParams(),
            };
        };

        const hookOffRes = await ExecuteActionWithMiddlewareHooks({
            Action: { name: actionRow!.Name, params: {} },
            ActionEntity: actionRow as MJActionEntityExtended,
            Params: agentRunParams as never,
            ContextUser: reader,
            Provider: ctx.Provider,
            BaseActionContext: {},
            Execute: execStub,
        });
        AssertEqual(hookOffRes.Success, true, 'W6_2: action must succeed with D46 OFF');
        AssertEqual(agentRunParams.conversationMessages.length, 0, 'W6_2: D46 OFF must push 0 messages');

        // 2. D46 ON -> ExecuteActionWithMiddlewareHooks pushes visible Policy ONCE per action per run
        await setKnowledgeHubAppSettingTemp(
            ctx,
            CANON_CONTEXT_SETTING_KEYS.GoverningPoliciesBeforeActionEnabled,
            'true',
            tracker,
        );
        const firstHookRes = await ExecuteActionWithMiddlewareHooks({
            Action: { name: actionRow!.Name, params: {} },
            ActionEntity: actionRow as MJActionEntityExtended,
            Params: agentRunParams as never,
            ContextUser: reader,
            Provider: ctx.Provider,
            BaseActionContext: {},
            Execute: execStub,
        });
        AssertEqual(firstHookRes.Success, true, 'W6_2: D46 must NEVER block action execution');
        AssertEqual(agentRunParams.conversationMessages.length, 1, 'W6_2: D46 must push policy message once on first call');
        const pushedContent = agentRunParams.conversationMessages[0].content;
        Assert(pushedContent.includes(visiblePolicy.Name), 'W6_2: pushed policy message must include visible policy');
        Assert(
            !pushedContent.toLowerCase().includes(hiddenPolicy.Name.toLowerCase()) &&
                !pushedContent.toLowerCase().includes(NormalizeUUID(hiddenPolicy.ID)),
            'W6_2: hidden governing policy must NEVER be leaked through middleware hook',
        );

        // Second call for SAME action in SAME run -> MUST NOT push duplicate message!
        await ExecuteActionWithMiddlewareHooks({
            Action: { name: actionRow!.Name, params: {} },
            ActionEntity: actionRow as MJActionEntityExtended,
            Params: agentRunParams as never,
            ContextUser: reader,
            Provider: ctx.Provider,
            BaseActionContext: {},
            Execute: execStub,
        });
        AssertEqual(
            agentRunParams.conversationMessages.length,
            1,
            'W6_2: D46 policy message must be pushed at most once per action per run',
        );
        AssertEqual(underlyingCalls, 3, 'W6_2: underlying action executor must run on all 3 calls');

        // Also sanity-check CanonD46GoverningPolicyHook metadata resolution
        const hook = new CanonD46GoverningPolicyHook();
        const directRes = await hook.BeforeAction({
            Action: { name: actionRow!.Name, params: {} },
            ActionEntity: actionRow as MJActionEntityExtended,
            Params: agentRunParams as never,
            ContextUser: reader,
            Provider: ctx.Provider,
            InjectedContexts: [],
            Metadata: {},
        });
        const injectedPolicies = directRes?.Metadata?.[D46_GOVERNING_POLICIES_CONTEXT_KEY] as ResolvedGoverningPolicy[];
        AssertEqual(injectedPolicies?.length, 1, 'W6_2: only 1 visible governing policy should be resolved');
        Assert(UUIDsEqual(injectedPolicies[0].ConceptID, visiblePolicy.ID), 'W6_2: resolved policy ID must match visible policy');

        // 3. Restricted UI-role user MUST be refused by Run Canon Dreaming Cycle & Run Canon Harness Refiner
        const agentRes = await rv.RunView<Pick<MJAIAgentEntity, 'ID' | 'Name'>>(
            { EntityName: 'MJ: AI Agents', Fields: ['ID', 'Name'], MaxRows: 1, ResultType: 'simple' },
            ctx.User,
        );
        const agentId = agentRes.Results?.[0]?.ID;
        Assert(Boolean(agentId), 'W6_2: requires at least one seeded MJ: AI Agents row');

        const uiRoleId = await resolveRoleId(ctx, 'UI');
        const restrictedUiUser = await CreateWave5User(ctx, uiRoleId, 'UI', 'w6_2_ui', suffix, tracker);

        const dreamingAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Run Canon Dreaming Cycle')!;
        const refinerAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Run Canon Harness Refiner')!;

        const restrictedDreamRes = await ActionEngineServer.Instance.RunAction({
            Action: dreamingAction,
            ContextUser: restrictedUiUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: [Object.assign(new ActionParam(), { Name: 'AgentID', Type: 'Input', Value: agentId! })],
        });
        AssertEqual(restrictedDreamRes.Success, false, 'W6_2: Run Canon Dreaming Cycle must refuse UI-role user');

        const restrictedRefinerRes = await ActionEngineServer.Instance.RunAction({
            Action: refinerAction,
            ContextUser: restrictedUiUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: [Object.assign(new ActionParam(), { Name: 'TargetAgentID', Type: 'Input', Value: agentId! })],
        });
        AssertEqual(restrictedRefinerRes.Success, false, 'W6_2: Run Canon Harness Refiner must refuse UI-role user');

        // 4. Dreaming live DB cycle: cost cap stops cleanly + D33 same-model refusal
        const { ProposerModelID, JudgeModelID } = await resolveTwoDistinctModelIds(ctx);
        await setKnowledgeHubAppSettingTemp(ctx, CANON_CONTEXT_SETTING_KEYS.DreamingEnabled, 'true', tracker);
        await setKnowledgeHubAppSettingTemp(ctx, CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD, '0.05', tracker);

        let synthCalls = 0;
        const dreamRunnerFactory = (): AIPromptRunner =>
            ({
                ExecutePrompt: async (params: AIPromptParams) => {
                    if (params.prompt?.Name === CANON_DREAMING_SYNTHESIZER_PROMPT_NAME) {
                        synthCalls++;
                        return {
                            success: true,
                            result: { candidates: [] },
                            promptRun: {
                                ID: randomUUID().toUpperCase(),
                                ModelID: ProposerModelID,
                                Cost: 0.03,
                                TotalCost: 0.03,
                                DescendantCost: null,
                            },
                        };
                    }
                    AssertEqual(
                        params.prompt?.Name,
                        CANON_DREAMING_FALSIFIER_PROMPT_NAME,
                        'W6_2: unexpected dreaming prompt name',
                    );
                    return {
                        success: true,
                        result: { verdict: 'Passed', critique: 'ok', gateProbability: 0.8 },
                        promptRun: {
                            ID: randomUUID().toUpperCase(),
                            ModelID: JudgeModelID,
                            Cost: 0.01,
                            TotalCost: 0.01,
                            DescendantCost: null,
                        },
                    };
                },
                FlushPendingSaves: async () => undefined,
            }) as unknown as AIPromptRunner;

        const dreaming = new CanonDreamingCycleService();
        // D33 refusal: FalsifierModelID === ProposerModelID must throw
        let dreamD33Threw = false;
        try {
            await dreaming.RunCycle(
                {
                    AgentID: agentId!,
                    Samples: [{ SamplerStrategy: 'Distant Note Pair', Key: `w6-d33-${suffix}`, Summary: 'D33', Sources: [] }],
                    ProposerModelID,
                    FalsifierModelID: ProposerModelID,
                    DryRun: true,
                    PromptRunnerFactory: dreamRunnerFactory,
                },
                ctx.User,
                ctx.Provider,
            );
        } catch (err: unknown) {
            dreamD33Threw = (err instanceof Error ? err.message : String(err)).includes('D33');
        }
        Assert(dreamD33Threw, 'W6_2: Dreaming must refuse when FalsifierModelID === ProposerModelID (D33)');

        // Seed a real document chunk so explicit dreaming samples satisfy D61 pre-synthesis corroboration
        const w62CsId = await CreateWave5ContentSource(
            ctx,
            lookups,
            `w6_2_${suffix}`,
            { Enabled: true, GraphID: visibleGraph.ID, SourceTrustTier: 'Verified Active' },
            tracker,
        );
        const w62Ci = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
        w62Ci.NewRecord();
        w62Ci.ContentSourceID = w62CsId;
        w62Ci.ContentTypeID = lookups.Wave3Seeds.ContentTypeID;
        w62Ci.ContentFileTypeID = lookups.Wave3Seeds.ContentFileTypeID;
        w62Ci.ContentSourceTypeID = lookups.Wave3Seeds.ContentSourceTypeID;
        w62Ci.Name = `W6_2 Dreaming Source ${suffix}`;
        w62Ci.Text = 'Verified document evidence backing W6_2 dreaming cost-cap test samples.';
        w62Ci.Checksum = `w6-2-checksum-${suffix}`;
        w62Ci.URL = `https://example.invalid/w6-2-item/${suffix}`;
        Assert(await w62Ci.Save(), `W6_2: failed saving ContentItem: ${w62Ci.LatestResult?.CompleteMessage}`);
        const w62CiId = w62Ci.ID;
        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'ContentItem')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(w62CiId)}'`,
            );
        });
        const w62Chunk = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
        w62Chunk.NewRecord();
        w62Chunk.ContentItemID = w62Ci.ID;
        w62Chunk.Sequence = 1;
        w62Chunk.Text = 'Verified document evidence backing W6_2 dreaming cost-cap test samples.';
        Assert(await w62Chunk.Save(), `W6_2: failed saving ContentItemChunk: ${w62Chunk.LatestResult?.CompleteMessage}`);
        const w62ChunkId = w62Chunk.ID;
        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'ContentItemChunk')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(w62ChunkId)}'`,
            );
        });
        const w62DocSource = {
            Kind: 'Record' as const,
            EntityID: lookups.ChunksEntityID,
            RecordID: w62ChunkId,
            Role: 'Other' as const,
            TrustTier: 'Verified Active' as const,
        };

        const dreamRes = await dreaming.RunCycle(
            {
                AgentID: agentId!,
                Samples: [
                    { SamplerStrategy: 'Distant Note Pair', Key: `w6-s1-${suffix}`, Summary: 'Sample 1', Sources: [w62DocSource] },
                    { SamplerStrategy: 'Distant Note Pair', Key: `w6-s2-${suffix}`, Summary: 'Sample 2', Sources: [w62DocSource] },
                    { SamplerStrategy: 'Distant Note Pair', Key: `w6-s3-${suffix}`, Summary: 'Sample 3', Sources: [w62DocSource] },
                ],
                ProposerModelID,
                FalsifierModelID: JudgeModelID,
                PromptRunnerFactory: dreamRunnerFactory,
            },
            ctx.User,
            ctx.Provider,
        );
        Assert(dreamRes.Executed, 'W6_2: Dreaming cycle must execute when enabled');
        Assert(dreamRes.StoppedAtCostCap, 'W6_2: Dreaming cycle must stop at MaxDreamCycleCostUSD ($0.05)');
        AssertEqual(synthCalls, 2, 'W6_2: sample 3 must not execute after hitting cost cap');
        Assert(Boolean(dreamRes.LearningCycleID), 'W6_2: LearningCycle row must be persisted');
        const dreamCycleId = dreamRes.LearningCycleID!;
        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentLearningCycle')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(dreamCycleId)}'`,
            );
        });

        const loadedCycle = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleEntity>(
            'MJ: AI Agent Learning Cycles',
            ctx.User,
        );
        Assert(await loadedCycle.InnerLoad(CompositeKey.FromID(dreamCycleId)), 'W6_2: persisted Dreaming cycle must load');
        AssertEqual(loadedCycle.CycleType, 'Dreaming', 'W6_2: CycleType must be Dreaming');

        // 5. Harness Refiner live DB cycle: cost cap stops cleanly + D33 same-model refusal
        await setKnowledgeHubAppSettingTemp(ctx, CANON_CONTEXT_SETTING_KEYS.HarnessRefinerEnabled, 'true', tracker);
        await setKnowledgeHubAppSettingTemp(ctx, CANON_CONTEXT_SETTING_KEYS.MaxHarnessRefinerCostUSD, '0.05', tracker);

        let refinerJudgeCalls = 0;
        const refinerRunnerFactory = (): AIPromptRunner =>
            ({
                ExecutePrompt: async (params: AIPromptParams) => {
                    if (params.prompt?.Name === CANON_HARNESS_REFINER_PROPOSER_PROMPT_NAME) {
                        return {
                            success: true,
                            result: {
                                candidates: [
                                    {
                                        proposalType: 'Revise Prompt',
                                        title: `Refiner Candidate ${suffix}`,
                                        claim: `Claim ${suffix}`,
                                        rationale: 'Test cap stop',
                                        testablePrediction: 'Improves win rate',
                                        predictedEffect: 0.5,
                                        effectMetric: 'win_rate',
                                        proposedPayload: { diff: 'cite chunks' },
                                    },
                                ],
                            },
                            promptRun: {
                                ID: randomUUID().toUpperCase(),
                                ModelID: ProposerModelID,
                                Cost: 0.03,
                                TotalCost: 0.03,
                                DescendantCost: null,
                            },
                        };
                    }
                    AssertEqual(
                        params.prompt?.Name,
                        CANON_HARNESS_REFINER_BLIND_JUDGE_PROMPT_NAME,
                        'W6_2: unexpected refiner prompt name',
                    );
                    refinerJudgeCalls++;
                    return {
                        success: true,
                        result: { winner: 'First', reason: 'Better' },
                        promptRun: {
                            ID: randomUUID().toUpperCase(),
                            ModelID: JudgeModelID,
                            Cost: 0.03,
                            TotalCost: 0.03,
                            DescendantCost: null,
                        },
                    };
                },
                FlushPendingSaves: async () => undefined,
            }) as unknown as AIPromptRunner;

        const refiner = new CanonHarnessRefinerService();
        let refinerD33Threw = false;
        try {
            await refiner.RunRefinement(
                {
                    TargetAgentID: agentId!,
                    ProblemKey: `w6-ref-d33-${suffix}`,
                    CurrentModelFingerprint: 'test-model',
                    ProbeCases: [{ CaseID: 'c1', InputSummary: 'case 1' }],
                    ProposerModelID,
                    JudgeModelID: ProposerModelID,
                    DryRun: true,
                    PromptRunnerFactory: refinerRunnerFactory,
                },
                ctx.User,
                ctx.Provider,
            );
        } catch (err: unknown) {
            refinerD33Threw = (err instanceof Error ? err.message : String(err)).includes('D33');
        }
        Assert(refinerD33Threw, 'W6_2: Harness Refiner must refuse when JudgeModelID === ProposerModelID (D33)');

        const refinerRes = await refiner.RunRefinement(
            {
                TargetAgentID: agentId!,
                ProblemKey: `w6-ref-cap-${suffix}`,
                CurrentModelFingerprint: 'test-model',
                ProbeCases: [
                    { CaseID: 'c1', InputSummary: 'case 1' },
                    { CaseID: 'c2', InputSummary: 'case 2' },
                    { CaseID: 'c3', InputSummary: 'case 3' },
                ],
                ProposerModelID,
                JudgeModelID,
                PromptRunnerFactory: refinerRunnerFactory,
            },
            ctx.User,
            ctx.Provider,
        );
        Assert(refinerRes.Executed, 'W6_2: Harness Refiner must execute when enabled');
        Assert(refinerRes.StoppedAtCostCap, 'W6_2: Harness Refiner must stop at MaxHarnessRefinerCostUSD ($0.05)');
        AssertEqual(refinerJudgeCalls, 1, 'W6_2: blind judge must stop after hitting $0.05 cap ($0.03 proposer + $0.03 judge = $0.06)');
        Assert(Boolean(refinerRes.LearningCycleID), 'W6_2: Harness Refiner LearningCycle row must be persisted');
        const refinerCycleId = refinerRes.LearningCycleID!;
        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentLearningCycle')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(refinerCycleId)}'`,
            );
        });
        const loadedRefinerCycle = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleEntity>(
            'MJ: AI Agent Learning Cycles',
            ctx.User,
        );
        Assert(await loadedRefinerCycle.InnerLoad(CompositeKey.FromID(refinerCycleId)), 'W6_2: persisted Refiner cycle must load');
        Assert(
            /cost.*cap/i.test(loadedRefinerCycle.AgentSummary ?? ''),
            `W6_2: Refiner cycle AgentSummary must report cost cap stop, got: ${loadedRefinerCycle.AgentSummary}`,
        );

        // 6. DraftSkillProposal with Untrusted External ceiling -> Pending non-canonical skill + Provisional cap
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
 * W6_3 — Slice 6.4 & Follow-Up Slice 2: Learning from REAL audited query runs (`MJ: Audit Logs`
 * `AuditLogType = 'Run Query'`) via the `Propose Canon Usage Measures` Action (no `ObservedQueryRuns`,
 * no `IncludeAuditLogRuns: false`), verifying Read-only refusal (requires `Use`), EXACTLY ONE
 * `Proposed` `Measures` edge (`Query -> Concept`) and ONE ledger proposal, and zero duplicates on
 * re-run after additional real query executions.
 */
async function runW6_3UsageMeasuresProposer(ctx: IntegrationCheckContext): Promise<void> {
    const suffix = makeSuffix();
    const lookups = await ResolveWave5Lookups(ctx);
    const tracker = CreateWave5TeardownTracker();
    let failed = false;

    try {
        await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
        const usageAction = ActionEngineServer.Instance.Actions.find(
            (a) => a.Name === 'Propose Canon Usage Measures',
        );
        Assert(Boolean(usageAction), 'W6_3: Propose Canon Usage Measures action must be seeded');

        const graph = await CreateWave5Graph(ctx, lookups, `W6_3 Usage Graph ${suffix}`, tracker);
        const readOnlyUser = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w6_3_ro', suffix, tracker);
        const proposerUser = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w6_3_prop', suffix, tracker);
        await GrantWave5GraphPermission(ctx, graph.ID, readOnlyUser.ID, 'Read', tracker);
        await GrantWave5GraphPermission(ctx, graph.ID, proposerUser.ID, 'Approve', tracker);

        const entitiesEntityId = ctx.Provider.EntityByName('MJ: Entities')?.ID;
        const usersEntity = ctx.Provider.EntityByName('MJ: Users');
        const queriesEntityId = ctx.Provider.EntityByName('MJ: Queries')?.ID;
        Assert(Boolean(entitiesEntityId && usersEntity?.ID && queriesEntityId), 'W6_3: core entity metadata required');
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
        descEdge.SourceRecordID = usersEntity!.ID;
        descEdge.TargetEntityID = lookups.ConceptsEntityID;
        descEdge.TargetRecordID = concept.ID;
        descEdge.Status = 'Approved';
        Assert(await descEdge.Save(), `Failed saving Describes edge: ${descEdge.LatestResult?.CompleteMessage}`);
        tracker.EdgeIDs.push(descEdge.ID);

        // Create a real Approved MJ: Queries row with AuditQueryRuns = true and dialect-safe SQL
        const schemaPrefix = usersEntity!.SchemaName ? `${QuoteIdent(ctx, usersEntity!.SchemaName)}.` : '';
        const queryEntity = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
        queryEntity.NewRecord();
        queryEntity.Name = `W6_3 Active Users Query ${suffix}`;
        queryEntity.SQL = `SELECT COUNT(*) AS ${QuoteIdent(ctx, 'ActiveUsers')} FROM ${schemaPrefix}${QuoteIdent(ctx, usersEntity!.BaseView)}`;
        queryEntity.Status = 'Approved';
        queryEntity.AuditQueryRuns = true;
        Assert(await queryEntity.Save(), `W6_3: failed saving MJ: Queries row: ${queryEntity.LatestResult?.CompleteMessage}`);
        const queryId = queryEntity.ID;

        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'RecordID')} = '${EscapeSQLString(queryId)}'`,
            );
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'QueryField')} WHERE ${QuoteIdent(ctx, 'QueryID')} = '${EscapeSQLString(queryId)}'`,
            );
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'QueryEntity')} WHERE ${QuoteIdent(ctx, 'QueryID')} = '${EscapeSQLString(queryId)}'`,
            );
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'Query')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(queryId)}'`,
            );
            await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
        });

        // Ensure MJ: Query Entities maps this query to MJ: Users
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const existingQe = await rv.RunView<Pick<MJQueryEntityEntity, 'ID'>>(
            {
                EntityName: 'MJ: Query Entities',
                Fields: ['ID'],
                ExtraFilter: `[QueryID] = '${EscapeSQLString(queryId)}' AND [EntityID] = '${EscapeSQLString(usersEntity!.ID)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            ctx.User,
        );
        if (!existingQe.Success || (existingQe.Results?.length ?? 0) === 0) {
            const qe = await ctx.Provider.GetEntityObject<MJQueryEntityEntity>('MJ: Query Entities', ctx.User);
            qe.NewRecord();
            qe.QueryID = queryId;
            qe.EntityID = usersEntity!.ID;
            Assert(await qe.Save(), `W6_3: failed saving MJ: Query Entities row: ${qe.LatestResult?.CompleteMessage}`);
        }

        await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        // Execute 3 real query runs through RunQuery -> writes real 'Run Query' rows to MJ: Audit Logs
        const queryProvider = 'RunQuery' in ctx.Provider ? (ctx.Provider as IMetadataProvider & IRunQueryProvider) : null;
        Assert(Boolean(queryProvider), 'W6_3: ctx.Provider must implement RunQuery');
        const rq = new RunQuery(queryProvider);
        for (let i = 0; i < 3; i++) {
            const runRes = await rq.RunQuery({ QueryID: queryId, ForceAuditLog: true }, ctx.User);
            Assert(runRes.Success, `W6_3: RunQuery execution ${i + 1} failed: ${runRes.ErrorMessage}`);
        }
        const auditRowsLogged = await waitForRunQueryAuditLogs(ctx, queryId, 3);
        Assert(auditRowsLogged >= 3, `W6_3: expected >= 3 'Run Query' audit log rows, found ${auditRowsLogged}`);

        // Restricted user (Read-only on graph) MUST be refused by Propose Canon Usage Measures
        const restrictedRes = await ActionEngineServer.Instance.RunAction({
            Action: usageAction!,
            ContextUser: readOnlyUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: [
                Object.assign(new ActionParam(), { Name: 'GraphName', Type: 'Input', Value: graph.Name }),
                Object.assign(new ActionParam(), { Name: 'MinRunCount', Type: 'Input', Value: 3 }),
                Object.assign(new ActionParam(), { Name: 'IncludeApprovedQueries', Type: 'Input', Value: false }),
            ],
        });
        AssertEqual(
            restrictedRes.Success,
            false,
            'W6_3: Propose Canon Usage Measures action must refuse a Read-only user (requires Use)',
        );

        // Approver runs Action with default IncludeAuditLogRuns=true and IncludeApprovedQueries=false
        // so the ONLY signal is the real 'Run Query' audit log rows written above!
        const firstParams = [
            Object.assign(new ActionParam(), { Name: 'GraphName', Type: 'Input', Value: graph.Name }),
            Object.assign(new ActionParam(), { Name: 'MinRunCount', Type: 'Input', Value: 3 }),
            Object.assign(new ActionParam(), { Name: 'IncludeApprovedQueries', Type: 'Input', Value: false }),
        ];
        const firstActionRes = await ActionEngineServer.Instance.RunAction({
            Action: usageAction!,
            ContextUser: proposerUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: firstParams,
        });
        Assert(firstActionRes.Success, `W6_3: first Propose Canon Usage Measures action failed: ${firstActionRes.Message}`);
        const firstCreated = Number(firstParams.find((p) => p.Name === 'CreatedProposals')?.Value ?? 0);
        AssertEqual(firstCreated, 1, 'W6_3: 3 real audited query runs must produce EXACTLY 1 Measures proposal');

        const firstResults = SafeJSONParse<Array<{ Outcomes: Array<{ QueryID: string; RunCount: number; EdgeID: string | null; ProposalID: string | null }> }>>(
            String(firstParams.find((p) => p.Name === 'ResultsJSON')?.Value ?? '[]'),
        );
        const matchedOutcome = firstResults?.[0]?.Outcomes?.find((o) => UUIDsEqual(o.QueryID, queryId));
        Assert(Boolean(matchedOutcome?.EdgeID), 'W6_3: outcome must carry created Measures EdgeID');
        Assert(Boolean(matchedOutcome?.ProposalID), 'W6_3: outcome must carry created ProposalID');
        Assert(matchedOutcome!.RunCount >= 3, `W6_3: aggregated audit-log run count must be >= 3, got ${matchedOutcome!.RunCount}`);

        const createdEdgeId = matchedOutcome!.EdgeID!;
        tracker.EdgeIDs.push(createdEdgeId);

        const loadedEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
        Assert(await loadedEdge.InnerLoad(CompositeKey.FromID(createdEdgeId)), 'W6_3: proposed Measures edge must load');
        AssertEqual(loadedEdge.Status, 'Proposed', 'W6_3: Measures edge must land Proposed (Frozen Test #8)');
        Assert(UUIDsEqual(loadedEdge.SourceEntityID, queriesEntityId!), 'W6_3: D2 direction source must be MJ: Queries');
        Assert(UUIDsEqual(loadedEdge.SourceRecordID, queryId), 'W6_3: D2 direction source record must be QueryID');
        Assert(UUIDsEqual(loadedEdge.TargetEntityID, lookups.ConceptsEntityID), 'W6_3: D2 direction target must be MJ: Graph Concepts');
        Assert(UUIDsEqual(loadedEdge.TargetRecordID, concept.ID), 'W6_3: D2 direction target record must be ConceptID');

        // Execute 2 more real query runs, then re-run Action -> must create 0 duplicate proposals!
        for (let i = 0; i < 2; i++) {
            const runRes = await rq.RunQuery({ QueryID: queryId, ForceAuditLog: true }, ctx.User);
            Assert(runRes.Success, `W6_3: repeat RunQuery ${i + 1} failed: ${runRes.ErrorMessage}`);
        }
        await waitForRunQueryAuditLogs(ctx, queryId, 5);

        const secondParams = [
            Object.assign(new ActionParam(), { Name: 'GraphName', Type: 'Input', Value: graph.Name }),
            Object.assign(new ActionParam(), { Name: 'MinRunCount', Type: 'Input', Value: 3 }),
            Object.assign(new ActionParam(), { Name: 'IncludeApprovedQueries', Type: 'Input', Value: false }),
        ];
        const secondActionRes = await ActionEngineServer.Instance.RunAction({
            Action: usageAction!,
            ContextUser: proposerUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: secondParams,
        });
        Assert(secondActionRes.Success, `W6_3: second Propose Canon Usage Measures action failed: ${secondActionRes.Message}`);
        const secondCreated = Number(secondParams.find((p) => p.Name === 'CreatedProposals')?.Value ?? -1);
        const secondSkippedEdges = Number(secondParams.find((p) => p.Name === 'SkippedExistingEdges')?.Value ?? 0);
        const secondSkippedProposals = Number(secondParams.find((p) => p.Name === 'SkippedExistingProposals')?.Value ?? 0);
        AssertEqual(secondCreated, 0, 'W6_3: repeated runs must produce 0 additional proposals');
        Assert(
            secondSkippedEdges >= 1 || secondSkippedProposals >= 1,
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
        Name: 'W6_1: Slice 6.2 (D23) — Concept Profiles Action + managed prompt runner, PromptRunIDs, fail-closed ungrounded rejection, dedup, and settlement',
        Fn: runW6_1ConceptProfiles,
    },
    {
        Id: `${CANON_WAVE6_TRAINING_LEARNING_BUNDLE}.W6_2`,
        Name: 'W6_2: Slice 6.3 (MJ 6213 & D46) — Wave 6 Actions/Disabled Jobs, D46 via ExecuteActionWithMiddlewareHooks, Dreaming & Refiner cost caps + D33, and DraftSkillProposal',
        Fn: runW6_2LearningAndD46,
    },
    {
        Id: `${CANON_WAVE6_TRAINING_LEARNING_BUNDLE}.W6_3`,
        Name: 'W6_3: Slice 6.4 — Usage Measures Action over real MJ: Audit Logs (Run Query) with Use permission enforcement and deduplication',
        Fn: runW6_3UsageMeasuresProposer,
    },
];

for (const check of CanonWave6TrainingLearningChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
