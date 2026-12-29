/**
 * @fileoverview Integration check bundle `'canon-wave5-replay-live'` (`W5RL1`):
 * Live-model Counterfactual Replay Verification (Wave 5 Slice 5.5 / D34 / Findings 606, 1179,
 * 1186, 1188, 1189, Decisions A64 & A65) running the REAL production entry point
 * {@link RunCanonProposalReplayVerification} (backed by `LoadPastDecisionReplayTrials`,
 * `ManagedPromptCanonReplayResponder` with real `CanonContextResolver.Resolve` + `IncludeProposed: false`
 * against an unrelated decoy `Proposed` concept, and cross-vendor `ManagedPromptCanonReplayJudge`).
 *
 * Belongs to the `Integration Tests — Live Model` suite (`RequiresLiveModel: true`).
 * Skips cleanly via `SkipCheck` when fewer than two distinct LLM vendor API keys are configured.
 */

import { CompositeKey, ServerOperationScopeManager } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import {
    CANON_REVIEWER_AGENT_ID,
    GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    type MJAIAgentContextItemEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentRunEntity,
    type MJAIPromptRunEntity,
    type MJConversationDetailEntity,
    type MJConversationEntity,
    type MJGraphConceptEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import {
    RunCanonProposalReplayVerification,
    type CanonReplayVerificationEvidence,
} from '@memberjunction/ai-agents';
import { UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry, SkipCheck } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import '@memberjunction/ai-gemini';
import '@memberjunction/ai-anthropic';
import '@memberjunction/ai-openai';
import { CleanupWave5Fixtures, CreateWave5Concept, CreateWave5Graph, CreateWave5TeardownTracker, CreateWave5User, GrantWave5GraphPermission, ResolveWave5Lookups } from './canon-wave5-promotion.fixtures';

const BUNDLE = 'canon-wave5-replay-live';

function countConfiguredDistinctVendors(): number {
    const hasGoogle = Boolean(
        process.env.AI_VENDOR_API_KEY__GeminiLLM?.trim() ||
        process.env.AI_VENDOR_API_KEY__GEMINI?.trim() ||
        process.env.GEMINI_API_KEY?.trim() ||
        process.env.GOOGLE_API_KEY?.trim(),
    );
    const hasOpenAI = Boolean(
        process.env.AI_VENDOR_API_KEY__OpenAILLM?.trim() ||
        process.env.AI_VENDOR_API_KEY__OPENAI?.trim() ||
        process.env.OPENAI_API_KEY?.trim(),
    );
    const hasAnthropic = Boolean(
        process.env.AI_VENDOR_API_KEY__AnthropicLLM?.trim() ||
        process.env.AI_VENDOR_API_KEY__ANTHROPIC?.trim() ||
        process.env.ANTHROPIC_API_KEY?.trim(),
    );
    return (hasGoogle ? 1 : 0) + (hasOpenAI ? 1 : 0) + (hasAnthropic ? 1 : 0);
}

async function runW5ReplayLiveCheck(ctx: IntegrationCheckContext): Promise<void> {
    if (countConfiguredDistinctVendors() < 2) {
        SkipCheck('canon-wave5-replay-live requires at least two distinct configured LLM vendor API keys (e.g., Google + OpenAI/Anthropic)');
    }

    await AIEngine.Instance.Config(false, ctx.User);
    const lookups = await ResolveWave5Lookups(ctx);
    const suffix = `w5rl-${Date.now().toString(36)}`;
    const tracker = CreateWave5TeardownTracker();
    const cleanupRecords: Array<{ deleteFn: () => Promise<boolean>; label: string }> = [];
    let primaryFailed = false;

    try {
        const graph: MJGraphEntity = await CreateWave5Graph(ctx, lookups, `W5 Replay Live ${suffix}`, tracker);
        const baseline: MJGraphConceptEntity = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graph.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `Harbor Telemetry Baseline ${suffix}`,
                Description: 'Harbor telemetry stations transmit hourly CSV packets to regional archives.',
                Status: 'Approved',
                Origin: 'Declared',
            },
            tracker,
        );
        const candidate: MJGraphConceptEntity = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graph.ID,
                ConceptTypeID: lookups.PolicyConceptTypeID,
                Name: `Harbor Standard H-402 ${suffix}`,
                Description: 'Under Harbor Ops standard H-402, raw binary pelagic telemetry packets must be retained for 45 days, hourly summaries for 7 years, and uncalibrated buoy pings must be quarantined and excluded from compliance audits.',
                Status: 'Proposed',
                Origin: 'Declared',
            },
            tracker,
        );
        // Finding 1189/1179: decoy Proposed concept that MUST NOT leak into counterfactual replay
        await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graph.ID,
                ConceptTypeID: lookups.PolicyConceptTypeID,
                Name: `Harbor Decoy Standard H-999 ${suffix}`,
                Description: 'DECOY_LEAK_TOKEN_H999: Unrelated pending draft contradicting standard H-402 retention with 2-day purge.',
                Status: 'Proposed',
                Origin: 'Declared',
            },
            tracker,
        );
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        const conv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', ctx.User);
        conv.NewRecord();
        conv.Name = `W5 Replay Live Conv ${suffix}`;
        conv.UserID = ctx.User.ID;
        Assert(await conv.Save(), `W5RL1: failed saving conversation: ${conv.LatestResult?.CompleteMessage ?? ''}`);
        cleanupRecords.push({ deleteFn: () => conv.Delete(), label: 'conversation' });

        const userQuestionText = 'Under Harbor Ops standard H-402, how long must pelagic vessel telemetry packets be retained in raw binary form vs hourly summaries, and how are uncalibrated buoy pings handled in compliance audits?';
        const detail = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', ctx.User);
        detail.NewRecord();
        detail.ConversationID = conv.ID;
        detail.Role = 'User';
        detail.Message = userQuestionText;
        Assert(await detail.Save(), `W5RL1: failed saving user conversation detail: ${detail.LatestResult?.CompleteMessage ?? ''}`);
        cleanupRecords.push({ deleteFn: () => detail.Delete(), label: 'conversation detail' });

        const pastRun = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.User);
        pastRun.NewRecord();
        pastRun.AgentID = CANON_REVIEWER_AGENT_ID;
        pastRun.Status = 'Completed';
        pastRun.StartedAt = new Date(Date.now() - 120_000);
        pastRun.CompletedAt = new Date(Date.now() - 110_000);
        pastRun.UserID = ctx.User.ID;
        pastRun.ConversationID = conv.ID;
        pastRun.ConversationDetailID = detail.ID;
        Assert(await pastRun.Save(), `W5RL1: failed saving past run: ${pastRun.LatestResult?.CompleteMessage ?? ''}`);
        cleanupRecords.push({ deleteFn: () => pastRun.Delete(), label: 'past run' });

        const ctxItem = await ctx.Provider.GetEntityObject<MJAIAgentContextItemEntity>('MJ: AI Agent Context Items', ctx.User);
        ctxItem.NewRecord();
        ctxItem.AgentRunID = pastRun.ID;
        ctxItem.EventType = 'Injected';
        ctxItem.ItemType = 'Graph Concept';
        ctxItem.GraphConceptID = baseline.ID;
        ctxItem.Details = JSON.stringify({ Version: 1, Lane: 'Canon', VisibilityOutcome: 'Allowed', GraphID: graph.ID });
        Assert(await ctxItem.Save(), `W5RL1: failed saving context item: ${ctxItem.LatestResult?.CompleteMessage ?? ''}`);
        cleanupRecords.push({ deleteFn: () => ctxItem.Delete(), label: 'context item' });

        // Decision A64: separate proposer from the approving verifier (ctx.User) so replay never self-stamps
        const proposer = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'W5RL1 Proposer', suffix, tracker);
        await GrantWave5GraphPermission(ctx, graph.ID, proposer.ID, 'Use', tracker);
        const graphsEntityId = ctx.Provider.EntityByName('MJ: Graphs')?.ID ?? null;
        const proposal = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, proposer);
        proposal.NewRecord();
        proposal.ProposalType = 'Create Canon Concept';
        proposal.SamplerStrategy = 'Document Extraction';
        proposal.Status = 'Draft';
        proposal.Title = candidate.Name;
        proposal.Claim = candidate.Description ?? '';
        proposal.ClaimHash = `w5rl1-hash-${suffix}`;
        proposal.Rationale = 'Live counterfactual replay verification candidate (D34 / Finding 606).';
        proposal.ProposedPayload = JSON.stringify({ Name: candidate.Name, Description: candidate.Description });
        proposal.ProblemKey = `w5rl1:${suffix}`;
        proposal.PrimaryScopeEntityID = graphsEntityId;
        proposal.PrimaryScopeRecordID = graph.ID;
        proposal.AppliedGraphConceptID = candidate.ID;
        proposal.ProposingModelID = lookups.ModelAID;
        const savedProposal = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: proposer.ID,
            },
            () => proposal.Save(),
        );
        Assert(savedProposal, `W5RL1: failed saving proposal: ${proposal.LatestResult?.CompleteMessage ?? ''}`);
        const adminProposalForCleanup = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
        Assert(await adminProposalForCleanup.InnerLoad(CompositeKey.FromID(proposal.ID)), 'W5RL1: cleanup proposal must load'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        cleanupRecords.push({ deleteFn: () => adminProposalForCleanup.Delete(), label: 'proposal' });

        // Finding 1189: run through the REAL production entry point (RunCanonProposalReplayVerification)
        const prodRes = await RunCanonProposalReplayVerification({
            ProposalID: proposal.ID,
            AgentRunIDs: [pastRun.ID],
            MaxTrials: 2,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
        });
        Assert(!prodRes.Skipped && prodRes.VerificationResult !== null, 'W5RL1: RunCanonProposalReplayVerification must execute live replay');
        Assert(UUIDsEqual(prodRes.GraphID, graph.ID), 'W5RL1: RunCanonProposalReplayVerification must derive proposal authoritative GraphID');
        const replayRes = prodRes.VerificationResult!;
        AssertEqual(replayRes.ReplayTrialsCount, 1, 'W5RL1: must execute 1 live counterfactual replay trial');
        AssertEqual(replayRes.ReplayWinsCount, 1, 'W5RL1 (F1189): candidate with H-402 facts must achieve an order-consistent win');
        AssertEqual(replayRes.ReplayWinDelta, 1, 'W5RL1 (F1189): ReplayWinDelta must be 1');

        const reloaded = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
        Assert(await reloaded.InnerLoad(CompositeKey.FromID(proposal.ID)), 'W5RL1: proposal must reload'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        AssertEqual(reloaded.VerificationMethod, 'Counterfactual Replay', 'W5RL1: VerificationMethod must persist');
        Assert(!(reloaded.VerificationEvidence ?? '').includes(userQuestionText), 'W5RL1 (A65): VerificationEvidence must NOT store conversation question text');
        Assert(!(reloaded.VerificationEvidence ?? '').includes('ABRationale') && !(reloaded.VerificationEvidence ?? '').includes('BARationale'), 'W5RL1 (A66): VerificationEvidence must NOT store judge free-text rationales');
        const evidence = JSON.parse(reloaded.VerificationEvidence ?? '{}') as CanonReplayVerificationEvidence;
        const t0 = evidence.Trials[0];
        AssertEqual(t0?.Outcome, 'win', 'W5RL1 (F1189): persisted trial outcome must be win');
        AssertEqual(t0?.PositionBiasDetected, false, 'W5RL1 (F1189): persisted trial must show no position bias');
        Assert(Boolean(t0?.WithConceptModelID && t0?.WithoutConceptModelID && UUIDsEqual(t0.WithConceptModelID, t0.WithoutConceptModelID)), 'W5RL1 (F1188): both arms must record identical executed ModelID');
        Assert(Boolean(t0?.WithConceptPromptRunID && t0?.WithoutConceptPromptRunID && t0?.ABJudgePromptRunID && t0?.BAJudgePromptRunID), 'W5RL1: all 4 real MJ: AI Prompt Runs IDs must be persisted');
        Assert(t0!.ResponderVendor.toLowerCase() !== t0!.JudgeVendor.toLowerCase(), 'W5RL1: cross-vendor separation must hold on actual executed vendors');

        // Findings 1197 & 1203: inspect persisted responder MJ: AI Prompt Runs input messages to prove:
        //  (a) the decoy Proposed concept (DECOY_LEAK_TOKEN_H999) was NOT sent in either arm,
        //  (b) the candidate concept text ('45 days' / 'quarantined and excluded from compliance audits')
        //      IS present in the with-concept arm and ABSENT from the without-concept arm.
        const withArmRun = await ctx.Provider.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', ctx.User);
        Assert(await withArmRun.InnerLoad(CompositeKey.FromID(t0!.WithConceptPromptRunID!)), `W5RL1 (F1197): with-concept prompt run must load`); // first-pk-ok: MJ: AI Prompt Runs single PK ID
        const withoutArmRun = await ctx.Provider.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', ctx.User);
        Assert(await withoutArmRun.InnerLoad(CompositeKey.FromID(t0!.WithoutConceptPromptRunID!)), `W5RL1 (F1197): without-concept prompt run must load`); // first-pk-ok: MJ: AI Prompt Runs single PK ID
        for (const [label, armRun] of [['with-concept', withArmRun], ['without-concept', withoutArmRun]] as const) {
            Assert(Boolean((armRun.Messages ?? '').trim()), `W5RL1 (F1197): ${label} prompt run must record non-empty Messages`);
            Assert(!(armRun.Messages ?? '').includes('DECOY_LEAK_TOKEN_H999'), `W5RL1 (F1197): decoy Proposed concept leaked into ${label} Messages`);
            Assert(!(armRun.Result ?? '').includes('DECOY_LEAK_TOKEN_H999'), `W5RL1 (F1197): decoy Proposed concept leaked into ${label} Result`);
        }
        Assert((withArmRun.Messages ?? '').includes('45 days') && (withArmRun.Messages ?? '').includes('quarantined and excluded from compliance audits'), 'W5RL1 (F1203): candidate concept text must be present in with-concept arm Messages');
        Assert(!(withoutArmRun.Messages ?? '').includes('45 days') && !(withoutArmRun.Messages ?? '').includes('quarantined and excluded from compliance audits'), 'W5RL1 (F1203): candidate concept text must be absent from without-concept arm Messages');
        console.log(
            `[W5RL1] Responder=${t0!.ResponderVendor} (${t0!.WithConceptModelID}) Judge=${t0!.JudgeVendor} (${t0!.JudgeModelID}) ` +
            `Outcome=${t0!.Outcome} Bias=${t0!.PositionBiasDetected} Delta=${replayRes.ReplayWinDelta} ` +
            `PromptRuns=[${t0!.WithConceptPromptRunID}, ${t0!.WithoutConceptPromptRunID}, ${t0!.ABJudgePromptRunID}, ${t0!.BAJudgePromptRunID}]`,
        );
    } catch (err) {
        primaryFailed = true;
        throw err;
    } finally {
        for (let i = cleanupRecords.length - 1; i >= 0; i--) {
            await cleanupRecords[i].deleteFn();
        }
        await CleanupWave5Fixtures(BUNDLE, ctx, tracker, primaryFailed);
    }
}

export const CanonWave5ReplayLiveChecks: readonly NamedCheck[] = [
    {
        Id: `${BUNDLE}.W5RL1`,
        Name: 'W5RL1: Live-model Counterfactual Replay via RunCanonProposalReplayVerification + ManagedPromptCanonReplayResponder + cross-vendor ManagedPromptCanonReplayJudge (D34/606/1189)',
        RequiresLiveModel: true,
        Fn: runW5ReplayLiveCheck,
    },
];

for (const check of CanonWave5ReplayLiveChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
