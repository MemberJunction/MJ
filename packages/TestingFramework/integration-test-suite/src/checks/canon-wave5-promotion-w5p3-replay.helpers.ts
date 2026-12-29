/**
 * @fileoverview Slice 5.5 counterfactual replay integration verification helpers
 * (Findings 606, 1178–1182, 1184, 1186–1189, Decisions A64 & A65) extracted from
 * `canon-wave5-promotion.checks.ts` to keep every function well under 180 lines.
 */

import { CompositeKey, type UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import type { AIPromptRunner } from '@memberjunction/ai-prompts';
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
    ManagedPromptCanonReplayResponder,
    RunCanonProposalReplayVerification,
    type CanonReplayVerificationEvidence,
    type ICanonReplayJudge,
} from '@memberjunction/ai-agents';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, type IntegrationCheckContext } from '@memberjunction/testing-integration';
import {
    CreateWave5Concept,
    CreateWave5Graph,
    CreateWave5User,
    RecordConceptProposalWithRequest,
    type Wave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';
import type { W5P2SharedControlSource } from './canon-wave5-promotion-w5p2.helpers';

interface SeededReplayFixtures {
    readonly EligibleRunIDs: readonly string[];
    readonly BiasRunID: string;
    readonly OtherGraphRunID: string;
    readonly OtherUserRunID: string;
    readonly MissingQuestionRunID: string;
    readonly Cleanup: () => Promise<void>;
}

async function seedSlice55ReplayRuns(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graphA: MJGraphEntity,
    baselineConcept: MJGraphConceptEntity,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<SeededReplayFixtures> {
    const otherGraph = await CreateWave5Graph(ctx, lookups, `W5P3 OtherReplayGraph ${suffix}`, tracker);
    const otherUser = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'W5P3 OtherReplayUser', suffix, tracker);

    const toDelete: Array<{ deleteFn: () => Promise<boolean>; label: string }> = [];
    const saveRunWithCtx = async (opts: {
        ownerUser: UserInfo;
        graphId: string;
        convQuestion?: string;
        startingPayloadQuestion?: string;
        fallbackOnlyMessage?: string;
    }): Promise<string> => {
        let convId: string | null = null;
        let detailId: string | null = null;
        if (opts.convQuestion) {
            const conv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', opts.ownerUser);
            conv.NewRecord();
            conv.Name = `W5P3 Replay Conv ${suffix}`;
            conv.UserID = opts.ownerUser.ID;
            Assert(await conv.Save(), `F606 setup: failed saving conversation: ${conv.LatestResult?.CompleteMessage ?? ''}`);
            toDelete.push({ deleteFn: () => conv.Delete(), label: `conversation ${conv.ID}` });
            convId = conv.ID;

            const det = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', opts.ownerUser);
            det.NewRecord();
            det.ConversationID = conv.ID;
            det.Role = 'User';
            det.Message = opts.convQuestion;
            Assert(await det.Save(), `F606 setup: failed saving user detail: ${det.LatestResult?.CompleteMessage ?? ''}`);
            toDelete.push({ deleteFn: () => det.Delete(), label: `detail ${det.ID}` });
            detailId = det.ID;
        }
        const run = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.User);
        run.NewRecord();
        run.AgentID = CANON_REVIEWER_AGENT_ID;
        run.Status = 'Completed';
        run.StartedAt = new Date(Date.now() - 60_000);
        run.CompletedAt = new Date(Date.now() - 55_000);
        run.UserID = opts.ownerUser.ID;
        run.ConversationID = convId;
        run.ConversationDetailID = detailId;
        if (opts.startingPayloadQuestion) run.StartingPayload = JSON.stringify({ userPrompt: opts.startingPayloadQuestion });
        if (opts.fallbackOnlyMessage) run.Message = opts.fallbackOnlyMessage;
        Assert(await run.Save(), `F606 setup: failed saving agent run: ${run.LatestResult?.CompleteMessage ?? ''}`);
        toDelete.push({ deleteFn: () => run.Delete(), label: `agent run ${run.ID}` });

        const ctxRow = await ctx.Provider.GetEntityObject<MJAIAgentContextItemEntity>('MJ: AI Agent Context Items', ctx.User);
        ctxRow.NewRecord();
        ctxRow.AgentRunID = run.ID;
        ctxRow.EventType = 'Injected';
        ctxRow.ItemType = 'Graph Concept';
        ctxRow.GraphConceptID = baselineConcept.ID;
        ctxRow.Details = JSON.stringify({ Version: 1, Lane: 'Canon', VisibilityOutcome: 'Allowed', GraphID: opts.graphId });
        Assert(await ctxRow.Save(), `F606 setup: failed saving context item: ${ctxRow.LatestResult?.CompleteMessage ?? ''}`);
        toDelete.push({ deleteFn: () => ctxRow.Delete(), label: `context item ${ctxRow.ID}` });
        return run.ID;
    };

    const q1 = await saveRunWithCtx({ ownerUser: ctx.User, graphId: graphA.ID, convQuestion: 'Does Net Dollar Retention include one-time onboarding fees?' });
    const q2 = await saveRunWithCtx({ ownerUser: ctx.User, graphId: graphA.ID, convQuestion: 'How are one-time services fees treated in Net Dollar Retention?' });
    const q3 = await saveRunWithCtx({ ownerUser: ctx.User, graphId: graphA.ID, convQuestion: 'What is our standard Net Dollar Retention formula?' });
    const missingQ = await saveRunWithCtx({ ownerUser: ctx.User, graphId: graphA.ID, fallbackOnlyMessage: 'Agent final reply must NEVER be treated as a user question' });
    const otherGraphRun = await saveRunWithCtx({ ownerUser: ctx.User, graphId: otherGraph.ID, convQuestion: 'Cross-graph question that must be rejected' });
    const otherUserRun = await saveRunWithCtx({ ownerUser: otherUser, graphId: graphA.ID, startingPayloadQuestion: 'Another user private prompt that must be excluded' });

    return {
        EligibleRunIDs: [q1, q2, q3],
        BiasRunID: q3,
        OtherGraphRunID: otherGraphRun,
        OtherUserRunID: otherUserRun,
        MissingQuestionRunID: missingQ,
        Cleanup: async () => {
            for (let i = toDelete.length - 1; i >= 0; i--) {
                Assert(await toDelete[i].deleteFn(), `F606 cleanup: failed deleting ${toDelete[i].label}`);
            }
        },
    };
}

/**
 * Deterministic dual-DB verification for Slice 5.5 counterfactual replay (Findings 606, 1178–1182,
 * 1184, 1186–1189, Decisions A64 & A65): exercises the REAL production entry point
 * {@link RunCanonProposalReplayVerification} + REAL {@link ManagedPromptCanonReplayResponder}
 * (calling real `CanonContextResolver.Resolve` with `IncludeProposed: false` against an unrelated
 * decoy `Proposed` concept), proves Decision A64 proposer self-stamp refusal, Decision A65 zero
 * question text in `VerificationEvidence`, Finding 1188 identical paired-arm model IDs, and full
 * persistence/reload across SQL Server and PostgreSQL.
 */
export async function VerifySlice55PastDecisionReplay(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    await AIEngine.Instance.Config(false, ctx.User);
    const baseline = await CreateWave5Concept(ctx, lookups, {
        GraphID: graphA.ID,
        ConceptTypeID: lookups.TermConceptTypeID,
        Name: `W5P3 Baseline Revenue ${suffix}`,
        Description: 'Baseline recurring revenue definition already approved in Canon.',
        Status: 'Approved',
        Origin: 'Declared',
    }, tracker);
    const replayConcept = await CreateWave5Concept(ctx, lookups, {
        GraphID: graphA.ID,
        ConceptTypeID: lookups.TermConceptTypeID,
        Name: `W5P3 Replay Metric ${suffix}`,
        Description: 'Net Dollar Retention excludes one-time services fees.',
        Status: 'Proposed',
        Origin: 'Declared',
    }, tracker);
    const decoyProposed = await CreateWave5Concept(ctx, lookups, {
        GraphID: graphA.ID,
        ConceptTypeID: lookups.TermConceptTypeID,
        Name: `W5P3 Unrelated Decoy Proposal ${suffix}`,
        Description: 'Net Dollar Retention unrelated decoy that must NEVER leak into counterfactual replay.',
        Status: 'Proposed',
        Origin: 'Declared',
    }, tracker);
    await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

    const replayRecorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graphA.ID,
        ConceptID: replayConcept.ID,
        Title: replayConcept.Name,
        Claim: 'NDR excludes one-time services fees.',
        ProblemKey: `w5p3:replay:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        SourceTrustCeiling: 'Verified Active',
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });

    const seeded = await seedSlice55ReplayRuns(ctx, lookups, graphA, baseline, suffix, tracker);
    try {
        // Decision A64: proposer MUST be refused when attempting to stamp replay evidence on own proposal
        let selfReplayRefused = false;
        try {
            await RunCanonProposalReplayVerification({
                ProposalID: replayRecorded.ProposalID,
                AgentRunIDs: [...seeded.EligibleRunIDs],
                ContextUser: proposer,
                Provider: ctx.Provider,
            });
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            selfReplayRefused = /proposer/i.test(msg);
        }
        Assert(selfReplayRefused, 'Decision A64: RunCanonProposalReplayVerification must refuse proposer self-stamping');

        const loaded = await LoadPastDecisionReplayTrials({
            GraphID: graphA.ID,
            AgentRunIDs: [...seeded.EligibleRunIDs, seeded.MissingQuestionRunID, seeded.OtherGraphRunID, seeded.OtherUserRunID],
            MaxTrials: 10,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
        });
        AssertEqual(loaded.Trials.length, 3, 'F606/1180/1182/1184: must load exactly the 3 authorized same-graph user-question runs');
        AssertEqual(loaded.SkippedMissingQuestionCount, 1, 'F1182: agent-reply-only run must be skipped');
        AssertEqual(loaded.SkippedUnauthorizedOrOtherGraphCount, 2, 'F1180/1184: cross-graph and other-user runs must be excluded');
        const eligibleSet = new UUIDSet(seeded.EligibleRunIDs);
        for (const trial of loaded.Trials) {
            Assert(Boolean(trial.SourceAgentRunID && eligibleSet.Has(trial.SourceAgentRunID)), 'F606: loaded trial SourceAgentRunID must match seeded eligible run');
        }

        // Exercise REAL ManagedPromptCanonReplayResponder (real CanonContextResolver.Resolve with IncludeProposed: false)
        const mvA = (AIEngine.Instance.ModelVendors ?? []).find((m) => UUIDsEqual(m.ModelID, lookups.ModelAID) && m.Status === 'Active');
        const mvB = (AIEngine.Instance.ModelVendors ?? []).find((m) => UUIDsEqual(m.ModelID, lookups.ModelBID) && m.Status === 'Active');
        Assert(Boolean(mvA?.VendorID && mvB?.VendorID), 'F606: ModelA and ModelB active vendors required');

        const realResponder = new ManagedPromptCanonReplayResponder({
            GraphName: graphA.Name,
            ModelID: lookups.ModelAID,
            Provider: ctx.Provider,
            RunnerFactory: () =>
                ({
                    ExecutePrompt: async (p: { data?: Record<string, unknown> }) => {
                        const ctxText = String(p.data?.['canonContext'] ?? '');
                        Assert(!ctxText.includes(decoyProposed.Name), 'F1179: real ManagedPromptCanonReplayResponder must NEVER resolve unrelated decoy Proposed concept');
                        return {
                            success: true,
                            rawResult: ctxText || 'No canon context.',
                            promptRun: { ID: null, ModelID: lookups.ModelAID, VendorID: mvA!.VendorID },
                        };
                    },
                }) as unknown as AIPromptRunner,
        });
        const judgeVendorName = mvB!.Vendor || (AIEngine.Instance.Vendors ?? []).find((v) => UUIDsEqual(v.ID, mvB!.VendorID))?.Name || 'Anthropic';
        const respVendorName = mvA!.Vendor || (AIEngine.Instance.Vendors ?? []).find((v) => UUIDsEqual(v.ID, mvA!.VendorID))?.Name || 'OpenAI';
        const distinctJudgeVendor = judgeVendorName.toLowerCase() === respVendorName.toLowerCase() ? 'SyntheticDistinctJudgeVendor' : judgeVendorName;
        const crossVendorJudge: ICanonReplayJudge = {
            JudgePair: async (input) => {
                Assert(Boolean(input.ExcludedVendors?.some((v) => v.toLowerCase() === respVendorName.toLowerCase())), 'F1181: responder actual vendor must be passed in ExcludedVendors');
                if (input.Trial.SourceAgentRunID && UUIDsEqual(input.Trial.SourceAgentRunID, seeded.BiasRunID)) {
                    return { Winner: 'A', Rationale: 'Position-biased judge picks A', JudgeModelID: lookups.ModelBID, JudgeVendor: distinctJudgeVendor };
                }
                const aHas = input.AnswerA.includes(replayConcept.Name);
                const bHas = input.AnswerB.includes(replayConcept.Name);
                return {
                    Winner: aHas && !bHas ? 'A' : bHas && !aHas ? 'B' : 'Tie',
                    Rationale: `Grounded candidate verdict in ${input.Order} order`,
                    JudgeModelID: lookups.ModelBID,
                    JudgeVendor: distinctJudgeVendor,
                };
            },
        };

        const prodRes = await RunCanonProposalReplayVerification({
            ProposalID: replayRecorded.ProposalID,
            AgentRunIDs: [...seeded.EligibleRunIDs, seeded.MissingQuestionRunID, seeded.OtherGraphRunID, seeded.OtherUserRunID],
            MaxTrials: 10,
            Responder: realResponder,
            Judge: crossVendorJudge,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
        });
        Assert(!prodRes.Skipped && prodRes.VerificationResult !== null, 'F1189: RunCanonProposalReplayVerification must execute replay');
        Assert(UUIDsEqual(prodRes.GraphID, graphA.ID), 'F1186: RunCanonProposalReplayVerification must derive authoritative GraphID from proposal');
        const replayResult = prodRes.VerificationResult!;
        AssertEqual(replayResult.ReplayTrialsCount, 3, 'Slice 5.5: must run 3 DB-loaded trials');
        AssertEqual(replayResult.ReplayWinsCount, 2, 'Slice 5.5: 2 order-consistent wins');
        AssertEqual(replayResult.ReplayLossesCount, 0, 'Slice 5.5: 0 losses');
        AssertEqual(replayResult.ReplayTiesCount, 1, 'Slice 5.5: position-flipped trial must count as tie');
        AssertEqual(replayResult.ReplayWinDelta, 0.6667, 'Slice 5.5: ReplayWinDelta must be 0.6667');

        const reloaded = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
        Assert(await reloaded.InnerLoad(CompositeKey.FromID(replayRecorded.ProposalID)), 'Slice 5.5: verified proposal must reload'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        AssertEqual(reloaded.VerificationMethod, 'Counterfactual Replay', 'D34: VerificationMethod must persist');
        AssertEqual(Number(reloaded.ReplayWinDelta), 0.6667, 'D34: persisted ReplayWinDelta must be 0.6667');
        Assert(!(reloaded.VerificationEvidence ?? '').includes('one-time onboarding fees'), 'Decision A65: VerificationEvidence must NEVER persist conversation question text');
        const evidence = JSON.parse(reloaded.VerificationEvidence ?? '{}') as CanonReplayVerificationEvidence;
        AssertEqual(evidence.PositionBiasCount, 1, 'D34: VerificationEvidence must record 1 position-bias tie');
        const biasEv = evidence.Trials.find((t) => Boolean(t.SourceAgentRunID && UUIDsEqual(t.SourceAgentRunID, seeded.BiasRunID)));
        Assert(Boolean(biasEv) && biasEv!.Outcome === 'tie' && biasEv!.PositionBiasDetected, 'F606: position-biased trial must persist as tie with PositionBiasDetected=true');
        Assert(UUIDsEqual(biasEv!.WithConceptModelID, biasEv!.WithoutConceptModelID), 'F1188: paired arms must record identical executed ModelID');
    } finally {
        await seeded.Cleanup();
    }
}
