/**
 * @fileoverview Integration check bundle `'canon-wave5-replay-live'` (`W5RL1`):
 * Live-model Counterfactual Replay Verification (Wave 5 Slice 5.5 / D34 / Finding 606) running the
 * REAL production classes {@link LoadPastDecisionReplayTrials}, {@link ManagedPromptCanonReplayResponder}
 * (backed by real `CanonContextResolver.Resolve` with `IncludeProposed: false` + managed prompt
 * `'Canon Replay Responder'`), {@link ManagedPromptCanonReplayJudge} (strict cross-vendor separation
 * via managed prompt `'Canon Replay Pairwise Judge'`), and {@link VerifyProposalByReplay}.
 *
 * Belongs to the `Integration Tests — Live Model` suite (`RequiresLiveModel: true`).
 * Skips cleanly via `SkipCheck` when fewer than two distinct LLM vendor API keys are configured.
 */

import { CompositeKey } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import {
    CANON_REVIEWER_AGENT_ID,
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    type MJAIAgentContextItemEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentRunEntity,
    type MJConversationDetailEntity,
    type MJConversationEntity,
    type MJGraphConceptEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import {
    LoadPastDecisionReplayTrials,
    ManagedPromptCanonReplayJudge,
    ManagedPromptCanonReplayResponder,
    VerifyProposalByReplay,
    type CanonReplayVerificationEvidence,
} from '@memberjunction/ai-agents';
import { Assert, AssertEqual, IntegrationCheckRegistry, SkipCheck } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import '@memberjunction/ai-gemini';
import '@memberjunction/ai-anthropic';
import '@memberjunction/ai-openai';
import { CleanupWave5Fixtures, CreateWave5Concept, CreateWave5Graph, CreateWave5TeardownTracker, ResolveWave5Lookups } from './canon-wave5-promotion.fixtures';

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
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        const conv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', ctx.User);
        conv.NewRecord();
        conv.Name = `W5 Replay Live Conv ${suffix}`;
        conv.UserID = ctx.User.ID;
        Assert(await conv.Save(), `W5RL1: failed saving conversation: ${conv.LatestResult?.CompleteMessage ?? ''}`);
        cleanupRecords.push({ deleteFn: () => conv.Delete(), label: 'conversation' });

        const detail = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', ctx.User);
        detail.NewRecord();
        detail.ConversationID = conv.ID;
        detail.Role = 'User';
        detail.Message = 'Under Harbor Ops standard H-402, how long must pelagic vessel telemetry packets be retained in raw binary form vs hourly summaries, and how are uncalibrated buoy pings handled in compliance audits?';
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

        const proposal = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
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
        proposal.AppliedGraphConceptID = candidate.ID;
        proposal.ProposingModelID = lookups.ModelAID;
        Assert(await proposal.Save(), `W5RL1: failed saving proposal: ${proposal.LatestResult?.CompleteMessage ?? ''}`);
        cleanupRecords.push({ deleteFn: () => proposal.Delete(), label: 'proposal' });

        const loaded = await LoadPastDecisionReplayTrials({
            GraphID: graph.ID,
            AgentRunIDs: [pastRun.ID],
            MaxTrials: 2,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
        });
        AssertEqual(loaded.Trials.length, 1, 'W5RL1: LoadPastDecisionReplayTrials must load 1 real user question from ConversationDetails');

        const responder = new ManagedPromptCanonReplayResponder({ GraphName: graph.Name, Provider: ctx.Provider });
        const judge = new ManagedPromptCanonReplayJudge();
        const replayRes = await VerifyProposalByReplay({
            Proposal: proposal,
            CandidateConceptText: `${candidate.Name}: ${candidate.Description ?? ''}`,
            Trials: loaded.Trials,
            Responder: responder,
            Judge: judge,
            ContextUser: ctx.User,
        });
        AssertEqual(replayRes.ReplayTrialsCount, 1, 'W5RL1: must execute 1 live counterfactual replay trial');

        const reloaded = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
        Assert(await reloaded.InnerLoad(CompositeKey.FromID(proposal.ID)), 'W5RL1: proposal must reload'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        AssertEqual(reloaded.VerificationMethod, 'Counterfactual Replay', 'W5RL1: VerificationMethod must persist');
        const evidence = JSON.parse(reloaded.VerificationEvidence ?? '{}') as CanonReplayVerificationEvidence;
        const t0 = evidence.Trials[0];
        Assert(Boolean(t0?.WithConceptPromptRunID && t0?.WithoutConceptPromptRunID && t0?.ABJudgePromptRunID && t0?.BAJudgePromptRunID), 'W5RL1: all 4 real MJ: AI Prompt Runs IDs must be persisted');
        Assert(t0!.ResponderVendor.toLowerCase() !== t0!.JudgeVendor.toLowerCase(), 'W5RL1: cross-vendor separation must hold on actual executed vendors');
        console.log(
            `[W5RL1] Responder=${t0!.ResponderVendor} (${t0!.ResponderModelID}) Judge=${t0!.JudgeVendor} (${t0!.JudgeModelID}) ` +
            `Outcome=${t0!.Outcome} Delta=${replayRes.ReplayWinDelta} ` +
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
        Name: 'W5RL1: Live-model Counterfactual Replay via ManagedPromptCanonReplayResponder + cross-vendor ManagedPromptCanonReplayJudge (D34/606)',
        RequiresLiveModel: true,
        Fn: runW5ReplayLiveCheck,
    },
];

for (const check of CanonWave5ReplayLiveChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
