/**
 * @fileoverview Slice 5.5 counterfactual replay integration verification helpers
 * (Findings 606, 1178, 1179, 1180, 1181, 1182 & 1184) extracted from
 * `canon-wave5-promotion.checks.ts` to keep every function well under 180 lines.
 */

import { CompositeKey, type UserInfo } from '@memberjunction/core';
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
    CanonContextResolver,
    LoadPastDecisionReplayTrials,
    VerifyProposalByReplay,
    type CanonReplayVerificationEvidence,
    type ICanonReplayJudge,
    type ICanonReplayResponder,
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
 * Deterministic dual-DB verification for Slice 5.5 counterfactual replay (Findings 606, 1178–1182, 1184):
 * proves real `ConversationDetails` question loading, skips agent-reply-only runs, blocks cross-graph
 * and cross-user runs, isolates strictly the ONE candidate concept (excluding unrelated pending decoy
 * proposals under `IncludeProposed: false`), passes responder actual vendor into judge `ExcludedVendors`,
 * reconciles AB/BA order-swapped verdicts, and persists/reloads all columns on the ledger.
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
        Description: 'Unrelated pending proposal that must NOT leak into counterfactual replay.',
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
    const replayProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(await replayProp.InnerLoad(CompositeKey.FromID(replayRecorded.ProposalID)), 'Slice 5.5: replay proposal must load'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID

    const seeded = await seedSlice55ReplayRuns(ctx, lookups, graphA, baseline, suffix, tracker);
    try {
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

        const conceptsEntityId = ctx.Provider.EntityByName('MJ: Graph Concepts')?.ID;
        Assert(Boolean(conceptsEntityId), 'F606: MJ: Graph Concepts entity ID required');
        const resolver = new CanonContextResolver();
        const responder: ICanonReplayResponder = {
            ProduceAnswer: async (input) => {
                // Finding 1179: ALWAYS resolve strictly Approved concepts (IncludeProposed: false)
                const resolved = await resolver.Resolve({
                    Seeds: [
                        { EntityName: 'MJ: Graph Concepts', EntityID: conceptsEntityId!, RecordID: baseline.ID },
                        { EntityName: 'MJ: Graph Concepts', EntityID: conceptsEntityId!, RecordID: replayConcept.ID },
                        { EntityName: 'MJ: Graph Concepts', EntityID: conceptsEntityId!, RecordID: decoyProposed.ID },
                    ],
                    GraphNames: [graphA.Name],
                    IncludeProposed: false,
                    EmitGapAlerts: false,
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                });
                Assert(!resolved.Concepts.some((c) => UUIDsEqual(c.ConceptID, decoyProposed.ID)), 'F1179: unrelated decoy Proposed concept must NEVER be resolved');
                Assert(!resolved.Concepts.some((c) => UUIDsEqual(c.ConceptID, replayConcept.ID)), 'F1179: baseline resolve must exclude Proposed candidate');
                const contextText = input.IncludeCandidate && input.CandidateConceptText
                    ? `${resolved.PromptText}\n\nCandidate: ${replayConcept.Name} - ${input.CandidateConceptText}`
                    : resolved.PromptText;
                return { Answer: contextText, ModelID: lookups.ModelAID, Vendor: 'OpenAI' };
            },
        };
        const crossVendorJudge: ICanonReplayJudge = {
            JudgePair: async (input) => {
                Assert(Boolean(input.ExcludedVendors?.some((v) => v.toLowerCase() === 'openai')), 'F1181: responder actual vendor must be passed in ExcludedVendors');
                if (input.Trial.SourceAgentRunID && UUIDsEqual(input.Trial.SourceAgentRunID, seeded.BiasRunID)) {
                    return { Winner: 'A', Rationale: 'Position-biased judge picks A', JudgeModelID: lookups.ModelBID, JudgeVendor: 'Anthropic' };
                }
                const aHas = input.AnswerA.includes(replayConcept.Name);
                const bHas = input.AnswerB.includes(replayConcept.Name);
                return {
                    Winner: aHas && !bHas ? 'A' : bHas && !aHas ? 'B' : 'Tie',
                    Rationale: `Grounded candidate verdict in ${input.Order} order`,
                    JudgeModelID: lookups.ModelBID,
                    JudgeVendor: 'Anthropic',
                };
            },
        };

        const replayResult = await VerifyProposalByReplay({
            Proposal: replayProp,
            CandidateConceptText: 'Net Dollar Retention excludes one-time services fees.',
            Trials: loaded.Trials,
            Responder: responder,
            Judge: crossVendorJudge,
            ProposingModelVendor: 'OpenAI',
            ContextUser: ctx.User,
        });
        AssertEqual(replayResult.ReplayTrialsCount, 3, 'Slice 5.5: must run 3 DB-loaded trials');
        AssertEqual(replayResult.ReplayWinsCount, 2, 'Slice 5.5: 2 order-consistent wins');
        AssertEqual(replayResult.ReplayLossesCount, 0, 'Slice 5.5: 0 losses');
        AssertEqual(replayResult.ReplayTiesCount, 1, 'Slice 5.5: position-flipped trial must count as tie');
        AssertEqual(replayResult.ReplayWinDelta, 0.6667, 'Slice 5.5: ReplayWinDelta must be 0.6667');

        const reloaded = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
        Assert(await reloaded.InnerLoad(CompositeKey.FromID(replayRecorded.ProposalID)), 'Slice 5.5: verified proposal must reload'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        AssertEqual(reloaded.VerificationMethod, 'Counterfactual Replay', 'D34: VerificationMethod must persist');
        AssertEqual(Number(reloaded.ReplayWinDelta), 0.6667, 'D34: persisted ReplayWinDelta must be 0.6667');
        const evidence = JSON.parse(reloaded.VerificationEvidence ?? '{}') as CanonReplayVerificationEvidence;
        AssertEqual(evidence.PositionBiasCount, 1, 'D34: VerificationEvidence must record 1 position-bias tie');
        const biasEv = evidence.Trials.find((t) => Boolean(t.SourceAgentRunID && UUIDsEqual(t.SourceAgentRunID, seeded.BiasRunID)));
        Assert(Boolean(biasEv) && biasEv!.Outcome === 'tie' && biasEv!.PositionBiasDetected, 'F606: position-biased trial must persist as tie with PositionBiasDetected=true');
    } finally {
        await seeded.Cleanup();
    }
}
