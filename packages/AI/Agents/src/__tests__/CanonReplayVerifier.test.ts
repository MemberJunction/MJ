import { describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import * as coreEntities from '@memberjunction/core-entities';
import type { MJAIAgentLearningCycleProposalEntity } from '@memberjunction/core-entities';
import {
    AssertCrossVendorJudgeSeparation,
    COUNTERFACTUAL_REPLAY_VERIFICATION_METHOD,
    ReconcilePairedJudgeVerdicts,
    VerifyProposalByReplay,
    type CanonReplayJudgeInput,
    type CanonReplayVerificationEvidence,
    type ICanonReplayJudge,
    type ICanonReplayResponder,
} from '../canon/CanonReplayVerifier';
import { LoadPastDecisionReplayTrials } from '../canon/CanonReplayTrialLoader';
import { LearningPromptExecutionError } from '../learning/CanonLearningPromptUtils';

const TEST_USER = { ID: '90000000-0000-4000-8000-000000000001', Name: 'Verifier' } as UserInfo;
const PROPOSAL_ID = '60000000-0000-4000-8000-000000000001';

function makeMockProposal(): MJAIAgentLearningCycleProposalEntity {
    return {
        ID: PROPOSAL_ID,
        VerificationMethod: 'None',
        ReplayTrialsCount: 0,
        ReplayWinsCount: 0,
        ReplayLossesCount: 0,
        ReplayWinDelta: null,
        VerificationEvidence: null,
        Save: vi.fn().mockResolvedValue(true),
        LatestResult: null,
    } as unknown as MJAIAgentLearningCycleProposalEntity;
}

describe('CanonReplayVerifier (Slice 5.5 / D34)', () => {
    describe('AssertCrossVendorJudgeSeparation', () => {
        it('rejects empty vendors and same-vendor responder or proposer matches (case-insensitive)', () => {
            expect(() => AssertCrossVendorJudgeSeparation('', 'Google')).toThrow(/JudgeVendor is required/);
            expect(() => AssertCrossVendorJudgeSeparation('Anthropic', '')).toThrow(/ResponderVendor is required/);
            expect(() => AssertCrossVendorJudgeSeparation('Google', 'google')).toThrow(/must differ from ResponderVendor/);
            expect(() => AssertCrossVendorJudgeSeparation('Anthropic', 'Google', 'ANTHROPIC')).toThrow(
                /must differ from ProposingModelVendor/,
            );
        });

        it('accepts distinct judge vendor from both responder and proposing vendors', () => {
            expect(() => AssertCrossVendorJudgeSeparation('Anthropic', 'Google', 'OpenAI')).not.toThrow();
        });
    });

    describe('ReconcilePairedJudgeVerdicts', () => {
        it('counts order-consistent wins and losses and rejects position bias as tie', () => {
            expect(ReconcilePairedJudgeVerdicts('A', 'B')).toEqual({ Outcome: 'win', PositionBiasDetected: false });
            expect(ReconcilePairedJudgeVerdicts('B', 'A')).toEqual({ Outcome: 'loss', PositionBiasDetected: false });
            // Position-biased judge always picks slot A or slot B -> MUST become tie, never win!
            expect(ReconcilePairedJudgeVerdicts('A', 'A')).toEqual({ Outcome: 'tie', PositionBiasDetected: true });
            expect(ReconcilePairedJudgeVerdicts('B', 'B')).toEqual({ Outcome: 'tie', PositionBiasDetected: true });
            expect(ReconcilePairedJudgeVerdicts('A', 'Tie')).toEqual({ Outcome: 'tie', PositionBiasDetected: false });
            expect(ReconcilePairedJudgeVerdicts('Tie', 'Tie')).toEqual({ Outcome: 'tie', PositionBiasDetected: false });
        });
    });

    describe('VerifyProposalByReplay', () => {
        it('runs both AB and BA presentation orders per trial, rejects position bias as tie, and persists ledger columns', async () => {
            const proposal = makeMockProposal();
            const judgeCalls: CanonReplayJudgeInput[] = [];

            const responder: ICanonReplayResponder = {
                ProduceAnswer: async ({ Trial, IncludeCandidate }) => ({
                    Answer: IncludeCandidate ? `WITH:${Trial.TrialID}` : `WITHOUT:${Trial.TrialID}`,
                    ModelID: 'gemini-model-id',
                    Vendor: 'Google',
                    PromptRunID: IncludeCandidate ? `run-with-${Trial.TrialID}` : `run-without-${Trial.TrialID}`,
                }),
            };

            // 4 trials:
            // t1: order-consistent win (AB='A', BA='B')
            // t2: order-consistent win (AB='A', BA='B')
            // t3: position-biased judge always picks 'A' (AB='A', BA='A') -> tie (PositionBiasDetected=true)
            // t4: order-consistent loss (AB='B', BA='A')
            const judge: ICanonReplayJudge = {
                JudgePair: async (input) => {
                    judgeCalls.push(input);
                    let winner: 'A' | 'B' | 'Tie';
                    if (input.Trial.TrialID === 't1' || input.Trial.TrialID === 't2') {
                        winner = input.Order === 'AB' ? 'A' : 'B';
                    } else if (input.Trial.TrialID === 't3') {
                        winner = 'A'; // Position bias: always picks first answer
                    } else {
                        winner = input.Order === 'AB' ? 'B' : 'A';
                    }
                    return {
                        Winner: winner,
                        Rationale: `${input.Trial.TrialID}:${input.Order}:${winner}`,
                        JudgeModelID: 'claude-judge-id',
                        JudgeVendor: 'Anthropic',
                        PromptRunID: `judge-${input.Trial.TrialID}-${input.Order}`,
                    };
                },
            };

            const res = await VerifyProposalByReplay({
                Proposal: proposal,
                CandidateConceptText: 'Net Revenue excludes pass-through taxes.',
                Trials: [
                    { TrialID: 't1', Question: 'How is Net Revenue calculated?', SourceAgentRunID: 'run-1' },
                    { TrialID: 't2', Question: 'Are pass-through taxes in Net Revenue?' },
                    { TrialID: 't3', Question: 'Show Q3 Net Revenue formula.' },
                    { TrialID: 't4', Question: 'Compare Gross vs Net Revenue.' },
                ],
                Responder: responder,
                Judge: judge,
                ProposingModelVendor: 'OpenAI',
                ExecutedAt: new Date('2026-12-02T22:15:00Z'),
                ContextUser: TEST_USER,
            });

            // 4 trials x 2 orders (AB + BA) = 8 judge calls
            expect(judgeCalls).toHaveLength(8);
            // Verify AB swaps into BA properly for t1
            expect(judgeCalls[0].Order).toBe('AB');
            expect(judgeCalls[0].AnswerA).toBe('WITH:t1');
            expect(judgeCalls[0].AnswerB).toBe('WITHOUT:t1');
            expect(judgeCalls[1].Order).toBe('BA');
            expect(judgeCalls[1].AnswerA).toBe('WITHOUT:t1');
            expect(judgeCalls[1].AnswerB).toBe('WITH:t1');

            // 2 wins, 1 loss, 1 position-biased tie -> delta = (2 - 1) / 4 = 0.25
            expect(res.ReplayTrialsCount).toBe(4);
            expect(res.ReplayWinsCount).toBe(2);
            expect(res.ReplayLossesCount).toBe(1);
            expect(res.ReplayTiesCount).toBe(1);
            expect(res.ReplayWinDelta).toBe(0.25);

            // Persisted proposal ledger fields
            expect(proposal.VerificationMethod).toBe(COUNTERFACTUAL_REPLAY_VERIFICATION_METHOD);
            expect(proposal.ReplayTrialsCount).toBe(4);
            expect(proposal.ReplayWinsCount).toBe(2);
            expect(proposal.ReplayLossesCount).toBe(1);
            expect(proposal.ReplayWinDelta).toBe(0.25);
            expect(proposal.Save).toHaveBeenCalledTimes(1);

            const parsedEvidence = JSON.parse(proposal.VerificationEvidence ?? '{}') as CanonReplayVerificationEvidence;
            expect(parsedEvidence.PositionBiasCount).toBe(1);
            expect(parsedEvidence.RequestedTrialsCount).toBe(4);
            expect(parsedEvidence.TrialsTruncated).toBe(false);
            expect(parsedEvidence.Trials).toHaveLength(4);
            // Decisions A65 & A66: VerificationEvidence must NOT contain conversation question text or judge rationales
            const trialObj = parsedEvidence.Trials[0] as unknown as Record<string, unknown>;
            expect('Question' in trialObj).toBe(false);
            expect('ABRationale' in trialObj).toBe(false);
            expect('BARationale' in trialObj).toBe(false);
            expect(proposal.VerificationEvidence).not.toContain('How is Net Revenue calculated?');
            // Finding 1188: both arms record identical ModelID
            expect(parsedEvidence.Trials[0].WithConceptModelID).toBe('gemini-model-id');
            expect(parsedEvidence.Trials[0].WithoutConceptModelID).toBe('gemini-model-id');
            expect(parsedEvidence.Trials[2].Outcome).toBe('tie');
            expect(parsedEvidence.Trials[2].PositionBiasDetected).toBe(true);
            expect(parsedEvidence.Trials[0].JudgeVendor).toBe('Anthropic');
        });

        it('Finding 1188 & 1193: pins paired arms to same model, refuses mismatched arm models, and records trial truncation', async () => {
            const proposal = makeMockProposal();
            const observedPinnedIds: Array<string | undefined> = [];
            const mismatchedResponder: ICanonReplayResponder = {
                ProduceAnswer: async ({ IncludeCandidate, PinnedModelID }) => {
                    observedPinnedIds.push(PinnedModelID);
                    return {
                        Answer: IncludeCandidate ? 'with' : 'without',
                        ModelID: IncludeCandidate ? '11111111-1111-4111-8111-111111111111' : '22222222-2222-4222-8222-222222222222',
                        Vendor: 'Google',
                    };
                },
            };
            const stubJudge: ICanonReplayJudge = {
                JudgePair: async () => ({ Winner: 'A', Rationale: 'ok', JudgeModelID: 'm-j', JudgeVendor: 'Anthropic' }),
            };
            await expect(
                VerifyProposalByReplay({
                    Proposal: proposal,
                    CandidateConceptText: 'Concept text',
                    Trials: [{ TrialID: 't1', Question: 'Q1' }],
                    Responder: mismatchedResponder,
                    Judge: stubJudge,
                    ContextUser: TEST_USER,
                }),
            ).rejects.toThrow(/different models/i);
            expect(observedPinnedIds).toEqual([undefined, '11111111-1111-4111-8111-111111111111']);

            const truncRes = await VerifyProposalByReplay({
                Proposal: proposal,
                CandidateConceptText: 'Concept text',
                Trials: [
                    { TrialID: 't1', Question: 'Q1' },
                    { TrialID: 't2', Question: 'Q2' },
                ],
                MaxTrials: 1,
                SaveProposal: false,
                Responder: {
                    ProduceAnswer: async () => ({ Answer: 'ans', ModelID: '11111111-1111-4111-8111-111111111111', Vendor: 'Google' }),
                },
                Judge: {
                    JudgePair: async ({ Order }) => ({ Winner: Order === 'AB' ? 'A' : 'B', Rationale: 'ok', JudgeModelID: 'm-j', JudgeVendor: 'Anthropic' }),
                },
                ContextUser: TEST_USER,
            });
            expect(truncRes.Evidence.RequestedTrialsCount).toBe(2);
            expect(truncRes.Evidence.TrialsTruncated).toBe(true);
            expect(truncRes.ReplayTrialsCount).toBe(1);
        });

        it('fails closed without saving when JudgeVendor matches ResponderVendor or ProposingModelVendor', async () => {
            const proposal = makeMockProposal();
            const responder: ICanonReplayResponder = {
                ProduceAnswer: async () => ({ Answer: 'ans', ModelID: 'm1', Vendor: 'Google' }),
            };
            const sameVendorJudge: ICanonReplayJudge = {
                JudgePair: async () => ({
                    Winner: 'A',
                    Rationale: 'Same vendor',
                    JudgeModelID: 'm2',
                    JudgeVendor: 'google',
                }),
            };

            await expect(
                VerifyProposalByReplay({
                    Proposal: proposal,
                    CandidateConceptText: 'Concept text',
                    Trials: [{ TrialID: 't1', Question: 'Q1' }],
                    Responder: responder,
                    Judge: sameVendorJudge,
                    ContextUser: TEST_USER,
                }),
            ).rejects.toThrow(/cross-vendor judge separation violated/);
            expect(proposal.Save).not.toHaveBeenCalled();
        });

        it('Finding 1202: reloads proposal before saving, copies replay fields onto reloaded row, and preserves concurrent AI review stamps', async () => {
            const staleProposal = makeMockProposal();
            (staleProposal as unknown as Record<string, unknown>)['AIReviewerDecision'] = null;
            (staleProposal as unknown as Record<string, unknown>)['AIReviewerRationale'] = null;

            const reloadedProposal = makeMockProposal();
            (reloadedProposal as unknown as Record<string, unknown>)['AIReviewerDecision'] = 'Approve';
            (reloadedProposal as unknown as Record<string, unknown>)['AIReviewerRationale'] = 'Concurrent AI review completed during replay.';

            const res = await VerifyProposalByReplay({
                Proposal: staleProposal,
                CandidateConceptText: 'Candidate policy text',
                Trials: [{ TrialID: 't1', Question: 'Q1' }],
                Responder: {
                    ProduceAnswer: async () => ({ Answer: 'Ans', ModelID: 'm-1', Vendor: 'Google' }),
                },
                Judge: {
                    JudgePair: async ({ Order }) => ({ Winner: Order === 'AB' ? 'A' : 'B', Rationale: 'ok', JudgeModelID: 'm-j', JudgeVendor: 'Anthropic' }),
                },
                ReloadAndVerifyBeforeSave: async () => reloadedProposal,
                ContextUser: TEST_USER,
            });

            expect(staleProposal.Save).not.toHaveBeenCalled();
            expect(reloadedProposal.Save).toHaveBeenCalledTimes(1);
            expect(res.Proposal).toBe(reloadedProposal);
            expect((reloadedProposal as unknown as Record<string, unknown>)['AIReviewerDecision']).toBe('Approve');
            expect((reloadedProposal as unknown as Record<string, unknown>)['AIReviewerRationale']).toBe('Concurrent AI review completed during replay.');
            expect(reloadedProposal.VerificationMethod).toBe(COUNTERFACTUAL_REPLAY_VERIFICATION_METHOD);
            expect(reloadedProposal.ReplayWinsCount).toBe(1);
        });
    });

    describe('LoadPastDecisionReplayTrials (Finding 606)', () => {
        it('loads persisted past decisions from MJ: AI Agent Context Items and MJ: AI Agent Runs scoped to GraphID', async () => {
            const graphId = '11111111-1111-4111-8111-111111111111';
            const otherGraphId = '22222222-2222-4222-8222-222222222222';
            const run1Id = '33333333-3333-4333-8333-333333333331';
            const run2Id = '33333333-3333-4333-8333-333333333332';
            const runOtherId = '33333333-3333-4333-8333-333333333333';

            const settingsSpy = vi
                .spyOn(coreEntities, 'ReadKnowledgeHubSettingsWithSystemAuthority')
                .mockResolvedValue(new Map());
            const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn().mockImplementation(async (p: { EntityName: string }) => {
                    if (p.EntityName === 'MJ: AI Agent Context Items') {
                        return {
                            Success: true,
                            Results: [
                                { AgentRunID: run1Id, Details: JSON.stringify({ GraphID: graphId }) },
                                { AgentRunID: runOtherId, Details: JSON.stringify({ GraphID: otherGraphId }) },
                                { AgentRunID: run2Id, Details: JSON.stringify({ GraphID: graphId }) },
                            ],
                        };
                    }
                    if (p.EntityName === 'MJ: AI Agent Runs') {
                        return {
                            Success: true,
                            Results: [
                                { ID: run1Id, UserID: TEST_USER.ID, Data: JSON.stringify({ Question: 'How is NDR defined?', ReferenceContext: 'Finance Q3' }) },
                                { ID: run2Id, UserID: TEST_USER.ID, Data: null, Message: 'Agent final reply must be skipped (Finding 1182)' },
                            ],
                        };
                    }
                    return { Success: true, Results: [] };
                }),
            } as unknown as RunView);

            try {
                const loaded = await LoadPastDecisionReplayTrials({
                    GraphID: graphId,
                    ContextUser: TEST_USER,
                    Provider: {} as IMetadataProvider,
                });
                expect(loaded.Trials).toHaveLength(1);
                expect(loaded.SkippedMissingQuestionCount).toBe(1);
                expect(loaded.Trials[0]).toEqual({
                    TrialID: `past-run-${run1Id}`,
                    Question: 'How is NDR defined?',
                    ReferenceContext: 'Finance Q3',
                    SourceAgentRunID: run1Id,
                });
            } finally {
                spy.mockRestore();
                settingsSpy.mockRestore();
            }
        });

        it('Findings 1219 & 1220: batches preceding user-turn lookups across multiple conversations in a single RunViews call', async () => {
            const graphId = '11111111-1111-4111-8111-111111111219';
            const run1Id = '33333333-3333-4333-8333-333333331211';
            const run2Id = '33333333-3333-4333-8333-333333331212';
            const conv1Id = '44444444-4444-4444-8444-444444441211';
            const conv2Id = '44444444-4444-4444-8444-444444441212';
            const detail1Id = '55555555-5555-4555-8555-555555551211';
            const detail2Id = '55555555-5555-4555-8555-555555551212';

            const settingsSpy = vi
                .spyOn(coreEntities, 'ReadKnowledgeHubSettingsWithSystemAuthority')
                .mockResolvedValue(new Map([['canon.replay.maxTurnsPerConversation', '15']]));

            const runViewsMock = vi.fn().mockImplementation(async (views: Array<{ ExtraFilter?: string; MaxRows?: number }>) => {
                return views.map((v) => {
                    if (v.ExtraFilter?.includes(conv1Id)) {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: 'u-1',
                                    ConversationID: conv1Id,
                                    UserID: TEST_USER.ID,
                                    Role: 'User',
                                    Message: 'Question from conversation 1',
                                    __mj_CreatedAt: '2026-12-01T10:00:00Z',
                                },
                            ],
                        };
                    }
                    if (v.ExtraFilter?.includes(conv2Id)) {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: 'u-2',
                                    ConversationID: conv2Id,
                                    UserID: TEST_USER.ID,
                                    Role: 'User',
                                    Message: 'Question from conversation 2',
                                    __mj_CreatedAt: '2026-12-02T10:00:00Z',
                                },
                            ],
                        };
                    }
                    return { Success: true, Results: [] };
                });
            });

            const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn().mockImplementation(async (p: { EntityName: string }) => {
                    if (p.EntityName === 'MJ: AI Agent Context Items') {
                        return {
                            Success: true,
                            Results: [
                                { AgentRunID: run1Id, Details: JSON.stringify({ GraphID: graphId }) },
                                { AgentRunID: run2Id, Details: JSON.stringify({ GraphID: graphId }) },
                            ],
                        };
                    }
                    if (p.EntityName === 'MJ: AI Agent Runs') {
                        return {
                            Success: true,
                            Results: [
                                { ID: run1Id, UserID: TEST_USER.ID, ConversationDetailID: detail1Id, Data: null },
                                { ID: run2Id, UserID: TEST_USER.ID, ConversationDetailID: detail2Id, Data: null },
                            ],
                        };
                    }
                    if (p.EntityName === 'MJ: Conversation Details') {
                        return {
                            Success: true,
                            Results: [
                                { ID: detail1Id, ConversationID: conv1Id, UserID: TEST_USER.ID, Role: 'Assistant', Message: 'Reply 1', __mj_CreatedAt: '2026-12-01T10:01:00Z' },
                                { ID: detail2Id, ConversationID: conv2Id, UserID: TEST_USER.ID, Role: 'Assistant', Message: 'Reply 2', __mj_CreatedAt: '2026-12-02T10:01:00Z' },
                            ],
                        };
                    }
                    if (p.EntityName === 'MJ: Conversations') {
                        return {
                            Success: true,
                            Results: [
                                { ID: conv1Id, UserID: TEST_USER.ID },
                                { ID: conv2Id, UserID: TEST_USER.ID },
                            ],
                        };
                    }
                    return { Success: true, Results: [] };
                }),
                RunViews: runViewsMock,
            } as unknown as RunView);

            try {
                const loaded = await LoadPastDecisionReplayTrials({
                    GraphID: graphId,
                    ContextUser: TEST_USER,
                    Provider: {} as IMetadataProvider,
                });
                expect(runViewsMock).toHaveBeenCalledTimes(1);
                const batchedParams = runViewsMock.mock.calls[0][0] as Array<{ ExtraFilter: string; MaxRows: number }>;
                expect(batchedParams).toHaveLength(2);
                expect(batchedParams.every((p) => p.MaxRows === 15)).toBe(true);
                expect(loaded.MaxTurnsPerConversationApplied).toBe(15);
                expect(loaded.Trials).toHaveLength(2);
                expect(loaded.Trials.find((t) => t.SourceAgentRunID === run1Id)?.Question).toBe('Question from conversation 1');
                expect(loaded.Trials.find((t) => t.SourceAgentRunID === run2Id)?.Question).toBe('Question from conversation 2');
            } finally {
                spy.mockRestore();
                settingsSpy.mockRestore();
            }
        });
    });

    describe('Round 4 hardening: replay budget accounting, unknown-cost stop, and post-paid throw preservation (Astra R4-H2 / Opus R4-M5 & M15)', () => {
        it('enforces MaxCostUSD across replay trials, stops fail-closed on missing CostUSD under active cap, and carries accrued CostUSD on post-paid throws', async () => {
            // 1. Stops at MaxCostUSD between trials and reports exact TotalCostUSD
            const proposalCapped = makeMockProposal();
            const trials = [
                { TrialID: 't1', Question: 'What is our cheese aging policy?' },
                { TrialID: 't2', Question: 'What is our export tariff schedule?' },
            ];
            let responderCalls = 0;
            const cappedResponder: ICanonReplayResponder = {
                ProduceAnswer: vi.fn(async (input) => {
                    responderCalls++;
                    return {
                        Answer: input.IncludeCandidate ? 'With candidate' : 'Baseline',
                        ModelID: 'm-resp',
                        Vendor: 'OpenAI',
                        CostUSD: 0.03,
                    };
                }),
            };
            const cappedJudge: ICanonReplayJudge = {
                JudgePair: vi.fn(async () => ({
                    Winner: 'A' as const,
                    Rationale: 'Clear',
                    JudgeModelID: 'm-judge',
                    JudgeVendor: 'Anthropic',
                    CostUSD: 0.02,
                })),
            };
            const cappedRes = await VerifyProposalByReplay({
                Proposal: proposalCapped,
                CandidateConceptText: 'Candidate aging rule',
                Trials: trials,
                Responder: cappedResponder,
                Judge: cappedJudge,
                MaxCostUSD: 0.10, // Trial 1 costs 2*0.03 + 2*0.02 = 0.10 -> Trial 2 must NOT run!
                ContextUser: TEST_USER,
                Provider: {} as IMetadataProvider,
            });
            expect(cappedRes.ReplayTrialsCount).toBe(1);
            expect(responderCalls).toBe(2);
            expect(cappedRes.TotalCostUSD).toBe(0.10);
            expect(cappedRes.StoppedAtCostCap).toBe(true);
            expect(cappedRes.StoppedForUnknownCost).toBe(false);

            // 2. Missing CostUSD on a capped call stops fail-closed with StoppedForUnknownCost=true
            const proposalUnknown = makeMockProposal();
            const unknownRes = await VerifyProposalByReplay({
                Proposal: proposalUnknown,
                CandidateConceptText: 'Candidate aging rule',
                Trials: trials,
                Responder: {
                    ProduceAnswer: vi.fn(async () => ({
                        Answer: 'Ans',
                        ModelID: 'm-resp',
                        Vendor: 'OpenAI',
                        CostUSD: null,
                    })),
                },
                Judge: cappedJudge,
                MaxCostUSD: 0.50,
                ContextUser: TEST_USER,
                Provider: {} as IMetadataProvider,
            });
            expect(unknownRes.ReplayTrialsCount).toBe(0);
            expect(unknownRes.StoppedForUnknownCost).toBe(true);
            expect(unknownRes.StoppedAtCostCap).toBe(true);

            // 3. Post-paid cross-vendor violation throws LearningPromptExecutionError carrying accrued CostUSD!
            const proposalVendorThrow = makeMockProposal();
            let caught: unknown = null;
            try {
                await VerifyProposalByReplay({
                    Proposal: proposalVendorThrow,
                    CandidateConceptText: 'Candidate',
                    Trials: [trials[0]],
                    Responder: {
                        ProduceAnswer: vi.fn(async () => ({
                            Answer: 'Ans',
                            ModelID: 'm-resp',
                            Vendor: 'OpenAI',
                            CostUSD: 0.04,
                        })),
                    },
                    Judge: {
                        JudgePair: vi.fn(async () => ({
                            Winner: 'A' as const,
                            Rationale: 'Same vendor!',
                            JudgeModelID: 'm-same',
                            JudgeVendor: 'OpenAI', // Violates cross-vendor separation AFTER incurring $0.03!
                            CostUSD: 0.03,
                        })),
                    },
                    MaxCostUSD: 1.0,
                    ContextUser: TEST_USER,
                    Provider: {} as IMetadataProvider,
                });
            } catch (err) {
                caught = err;
            }
            expect(caught).toBeInstanceOf(LearningPromptExecutionError);
            const execErr = caught as LearningPromptExecutionError;
            expect(execErr.CostUSD).toBe(0.11); // 0.04 + 0.04 + 0.03
            expect(execErr.HasUnknownCost).toBe(false);
        });
    });
});
