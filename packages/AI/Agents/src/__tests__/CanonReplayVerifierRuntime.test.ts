import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import * as coreEntities from '@memberjunction/core-entities';
import type { CanonContextResolver } from '../canon/CanonContextResolver';
import { VerifyProposalByReplay } from '../canon/CanonReplayVerifier';
import {
    CANON_REPLAY_SETTING_KEYS,
    LoadPastDecisionReplayTrials,
} from '../canon/CanonReplayTrialLoader';
import {
    ManagedPromptCanonReplayJudge,
    ManagedPromptCanonReplayResponder,
    RunCanonProposalReplayVerification,
} from '../canon/CanonReplayVerifierRuntime';
import { CanonGovernanceError } from '../canon/CanonGovernanceError';
import { LearningPromptExecutionError } from '../learning/CanonLearningPromptUtils';

const GRAPH_A = 'AA000000-0000-4000-8000-000000000001';
const GRAPH_B = 'AA000000-0000-4000-8000-000000000002';
const USER_A = 'AA000000-0000-4000-8000-0000000000A1';
const USER_B = 'AA000000-0000-4000-8000-0000000000B2';
const VENDOR_GOOGLE_ID = 'AA000000-0000-4000-8000-000000000101';
const VENDOR_OPENAI_ID = 'AA000000-0000-4000-8000-000000000102';
const VENDOR_ANTHROPIC_ID = 'AA000000-0000-4000-8000-000000000103';
const MODEL_GEMINI_ID = 'AA000000-0000-4000-8000-000000000201';
const MODEL_GPT_ID = 'AA000000-0000-4000-8000-000000000202';
const MODEL_CLAUDE_ID = 'AA000000-0000-4000-8000-000000000203';
const PROMPT_RESPONDER_ID = 'AA000000-0000-4000-8000-000000000301';
const PROMPT_JUDGE_ID = 'AA000000-0000-4000-8000-000000000302';

const nonOwnerUser = {
    ID: USER_A,
    Name: 'Steward A',
    Type: 'User',
    UserRoles: [],
} as unknown as UserInfo;

function mockAIEngineCatalog(): void {
    vi.spyOn(AIEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
    vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([
        { ID: PROMPT_RESPONDER_ID, Name: 'Canon Replay Responder', Status: 'Active' } as unknown as MJAIPromptEntityExtended,
        { ID: PROMPT_JUDGE_ID, Name: 'Canon Replay Pairwise Judge', Status: 'Active' } as unknown as MJAIPromptEntityExtended,
    ]);
    vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([
        { ID: MODEL_GEMINI_ID, Name: 'Gemini', Status: 'Active', IsActive: true },
        { ID: MODEL_GPT_ID, Name: 'GPT', Status: 'Active', IsActive: true },
        { ID: MODEL_CLAUDE_ID, Name: 'Claude', Status: 'Active', IsActive: true },
    ] as unknown as typeof AIEngine.Instance.Models);
    vi.spyOn(AIEngine.Instance, 'Vendors', 'get').mockReturnValue([
        { ID: VENDOR_GOOGLE_ID, Name: 'Google' },
        { ID: VENDOR_OPENAI_ID, Name: 'OpenAI' },
        { ID: VENDOR_ANTHROPIC_ID, Name: 'Anthropic' },
    ] as unknown as typeof AIEngine.Instance.Vendors);
    vi.spyOn(AIEngine.Instance, 'ModelVendors', 'get').mockReturnValue([
        { ModelID: MODEL_GEMINI_ID, VendorID: VENDOR_GOOGLE_ID, Vendor: 'Google', Type: 'Inference Provider', Status: 'Active' },
        { ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Vendor: 'OpenAI', Type: 'Inference Provider', Status: 'Active' },
        { ModelID: MODEL_CLAUDE_ID, VendorID: VENDOR_ANTHROPIC_ID, Vendor: 'Anthropic', Type: 'Inference Provider', Status: 'Active' },
    ] as unknown as typeof AIEngine.Instance.ModelVendors);
    vi.spyOn(AIEngine.Instance, 'PromptModels', 'get').mockReturnValue([
        { PromptID: PROMPT_RESPONDER_ID, ModelID: MODEL_GEMINI_ID, VendorID: VENDOR_GOOGLE_ID, Priority: 10, Status: 'Active' },
        { PromptID: PROMPT_RESPONDER_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 5, Status: 'Active' },
        { PromptID: PROMPT_JUDGE_ID, ModelID: MODEL_CLAUDE_ID, VendorID: VENDOR_ANTHROPIC_ID, Priority: 20, Status: 'Active' },
        { PromptID: PROMPT_JUDGE_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' },
    ] as unknown as typeof AIEngine.Instance.PromptModels);
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('ManagedPromptCanonReplayResponder & ManagedPromptCanonReplayJudge (Findings 606, 1179, 1181)', () => {
    it('Finding 1179: responder always resolves Approved-only (IncludeProposed: false) and injects ONLY the single candidate text', async () => {
        mockAIEngineCatalog();
        const resolveCalls: Array<{ IncludeProposed?: boolean }> = [];
        const fakeResolver = {
            Resolve: async (req: { IncludeProposed?: boolean }) => {
                resolveCalls.push({ IncludeProposed: req.IncludeProposed });
                return { PromptText: 'Approved baseline policy only.' };
            },
        } as unknown as CanonContextResolver;

        const capturedData: Array<Record<string, unknown>> = [];
        const runnerFactory = () =>
            ({
                ExecutePrompt: async (p: { data?: Record<string, unknown> }) => {
                    capturedData.push(p.data ?? {});
                    return {
                        success: true,
                        rawResult: 'Answer text',
                        promptRun: { ID: 'pr-resp-1', ModelID: MODEL_GEMINI_ID, VendorID: VENDOR_GOOGLE_ID },
                    };
                },
            }) as unknown as AIPromptRunner;

        const responder = new ManagedPromptCanonReplayResponder({
            GraphName: 'Harbor Ops',
            Resolver: fakeResolver,
            RunnerFactory: runnerFactory,
        });
        const trial = { TrialID: 't1', Question: 'What is the retention window?' };
        const withOut = await responder.ProduceAnswer({
            Trial: trial,
            CandidateConceptText: 'Candidate Rule: retain 90 days.',
            IncludeCandidate: true,
            ContextUser: nonOwnerUser,
        });
        const withoutOut = await responder.ProduceAnswer({
            Trial: trial,
            CandidateConceptText: null,
            IncludeCandidate: false,
            ContextUser: nonOwnerUser,
        });

        expect(resolveCalls).toEqual([{ IncludeProposed: false }, { IncludeProposed: false }]);
        expect(String(capturedData[0]?.canonContext)).toContain('Candidate Rule: retain 90 days.');
        expect(String(capturedData[1]?.canonContext)).not.toContain('Candidate Rule: retain 90 days.');
        expect(withOut.Vendor).toBe('Google');
        expect(withoutOut.ModelID).toBe(MODEL_GEMINI_ID);
    });

    it('Finding 1181: judge refuses empty ExcludedVendors, excludes responder/proposer before model selection, and detects failover vendor violation', async () => {
        mockAIEngineCatalog();
        const judgeNoExcl = new ManagedPromptCanonReplayJudge();
        await expect(
            judgeNoExcl.JudgePair({
                Trial: { TrialID: 't1', Question: 'Q?' },
                AnswerA: 'A',
                AnswerB: 'B',
                Order: 'AB',
                ContextUser: nonOwnerUser,
            }),
        ).rejects.toThrow(/at least one excluded vendor/i);

        // Exclude Anthropic (Priority 20) + Google -> MUST select OpenAI (Priority 10) BEFORE calling ExecutePrompt
        let selectedOverrideModelId: string | undefined;
        const goodJudge = new ManagedPromptCanonReplayJudge({
            RunnerFactory: () =>
                ({
                    ExecutePrompt: async (p: { override?: { modelId?: string } }) => {
                        selectedOverrideModelId = p.override?.modelId;
                        return {
                            success: true,
                            result: { winner: 'A', rationale: 'A is specific.' },
                            promptRun: { ID: 'pr-j-ok', ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID },
                        };
                    },
                }) as unknown as AIPromptRunner,
        });
        const res = await goodJudge.JudgePair({
            Trial: { TrialID: 't1', Question: 'Q?' },
            AnswerA: 'A',
            AnswerB: 'B',
            Order: 'AB',
            ExcludedVendors: ['Google', 'Anthropic'],
            ContextUser: nonOwnerUser,
        });
        expect(selectedOverrideModelId).toBe(MODEL_GPT_ID);
        expect(res.JudgeVendor).toBe('OpenAI');
        expect(res.Winner).toBe('A');

        // Failover case: planned OpenAI, but promptRun actually executed on Google (excluded!) -> MUST fail closed!
        const failoverJudge = new ManagedPromptCanonReplayJudge({
            RunnerFactory: () =>
                ({
                    ExecutePrompt: async () => ({
                        success: true,
                        result: { winner: 'A', rationale: 'Failover.' },
                        promptRun: { ID: 'pr-j-failover', ModelID: MODEL_GEMINI_ID, VendorID: VENDOR_GOOGLE_ID },
                    }),
                }) as unknown as AIPromptRunner,
        });
        await expect(
            failoverJudge.JudgePair({
                Trial: { TrialID: 't1', Question: 'Q?' },
                AnswerA: 'A',
                AnswerB: 'B',
                Order: 'AB',
                ExcludedVendors: ['Google', 'Anthropic'],
                ContextUser: nonOwnerUser,
            }),
        ).rejects.toThrow(/violates cross-vendor exclusion/i);
    });

    it('Finding 1181: VerifyProposalByReplay passes actual responder vendor into Judge.JudgePair ExcludedVendors', async () => {
        const receivedExcluded: string[][] = [];
        const proposal = {
            ID: 'PP000000-0000-4000-8000-000000000001',
            VerificationMethod: null,
            ReplayTrialsCount: null,
            ReplayWinsCount: null,
            ReplayLossesCount: null,
            ReplayWinDelta: null,
            VerificationEvidence: null,
        } as unknown as coreEntities.MJAIAgentLearningCycleProposalEntity;

        await VerifyProposalByReplay({
            Proposal: proposal,
            CandidateConceptText: 'Candidate policy',
            Trials: [{ TrialID: 't1', Question: 'Q?' }],
            ProposingModelVendor: 'Anthropic',
            SaveProposal: false,
            ContextUser: nonOwnerUser,
            Responder: {
                ProduceAnswer: async () => ({ Answer: 'Ans', ModelID: MODEL_GEMINI_ID, Vendor: 'Google' }),
            },
            Judge: {
                JudgePair: async (inp) => {
                    receivedExcluded.push([...(inp.ExcludedVendors ?? [])]);
                    return { Winner: inp.Order === 'AB' ? 'A' : 'B', Rationale: 'ok', JudgeModelID: MODEL_GPT_ID, JudgeVendor: 'OpenAI' };
                },
            },
        });
        expect(receivedExcluded).toEqual([
            ['Google', 'Anthropic'],
            ['Google', 'Anthropic'],
        ]);
    });

    it('L2 (Finding 1181): when Anthropic credentials are absent and responder ran on OpenRouter, judge skips unconfigured Anthropic via PreviewModelSelection and selects OpenAI without hitting OpenRouter', async () => {
        mockAIEngineCatalog();
        const VENDOR_OPENROUTER_ID = 'AA000000-0000-4000-8000-000000000104';
        vi.spyOn(AIEngine.Instance, 'Vendors', 'get').mockReturnValue([
            { ID: VENDOR_GOOGLE_ID, Name: 'Google' },
            { ID: VENDOR_OPENAI_ID, Name: 'OpenAI' },
            { ID: VENDOR_ANTHROPIC_ID, Name: 'Anthropic' },
            { ID: VENDOR_OPENROUTER_ID, Name: 'OpenRouter' },
        ] as unknown as typeof AIEngine.Instance.Vendors);

        const executedOverrides: Array<{ modelId?: string; vendorId?: string }> = [];
        const judge = new ManagedPromptCanonReplayJudge({
            RunnerFactory: () =>
                ({
                    PreviewModelSelection: () => [
                        { ModelID: MODEL_CLAUDE_ID, ModelName: 'Claude Haiku 4.5', VendorName: 'Anthropic', DriverClass: 'AnthropicLLM', HasCredentials: false },
                        { ModelID: MODEL_CLAUDE_ID, ModelName: 'Claude Haiku 4.5', VendorName: 'OpenRouter', DriverClass: 'OpenRouterLLM', HasCredentials: true },
                        { ModelID: MODEL_GPT_ID, ModelName: 'GPT 4o-mini', VendorName: 'OpenAI', DriverClass: 'OpenAILLM', HasCredentials: true },
                    ],
                    ExecutePrompt: async (p: { override?: { modelId?: string; vendorId?: string } }) => {
                        executedOverrides.push({ ...(p.override ?? {}) });
                        if (p.override?.modelId === MODEL_CLAUDE_ID) {
                            // Simulates what happened in IT222.W5RL1 if Claude was attempted without Anthropic creds: failover to OpenRouter
                            return {
                                success: true,
                                result: { winner: 'A', rationale: 'OpenRouter failover' },
                                promptRun: { ID: 'pr-or', ModelID: MODEL_CLAUDE_ID, VendorID: VENDOR_OPENROUTER_ID },
                            };
                        }
                        return {
                            success: true,
                            result: { winner: 'B', rationale: 'OpenAI judge' },
                            promptRun: { ID: 'pr-openai', ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID },
                        };
                    },
                }) as unknown as AIPromptRunner,
        });

        const res = await judge.JudgePair({
            Trial: { TrialID: 't-l2', Question: 'Q?' },
            AnswerA: 'A',
            AnswerB: 'B',
            Order: 'AB',
            ExcludedVendors: ['LocalEmbeddings', 'OpenRouter'],
            ContextUser: nonOwnerUser,
        });

        expect(executedOverrides).toEqual([{ modelId: MODEL_GPT_ID, vendorId: VENDOR_OPENAI_ID }]);
        expect(res.JudgeModelID).toBe(MODEL_GPT_ID);
        expect(res.JudgeVendor).toBe('OpenAI');
        expect(res.Winner).toBe('B');
    });

    it('L2 (Finding 1181): when Candidate 1 fails over at runtime to an excluded vendor (OpenRouter) with zero spend, judge continues to Candidate 2 (OpenAI)', async () => {
        mockAIEngineCatalog();
        const VENDOR_OPENROUTER_ID = 'AA000000-0000-4000-8000-000000000104';
        vi.spyOn(AIEngine.Instance, 'Vendors', 'get').mockReturnValue([
            { ID: VENDOR_GOOGLE_ID, Name: 'Google' },
            { ID: VENDOR_OPENAI_ID, Name: 'OpenAI' },
            { ID: VENDOR_ANTHROPIC_ID, Name: 'Anthropic' },
            { ID: VENDOR_OPENROUTER_ID, Name: 'OpenRouter' },
        ] as unknown as typeof AIEngine.Instance.Vendors);

        const executedModelIds: string[] = [];
        const judge = new ManagedPromptCanonReplayJudge({
            RunnerFactory: () =>
                ({
                    ExecutePrompt: async (p: { override?: { modelId?: string; vendorId?: string } }) => {
                        executedModelIds.push(p.override?.modelId ?? '');
                        if (p.override?.modelId === MODEL_CLAUDE_ID) {
                            return {
                                success: true,
                                result: { winner: 'A', rationale: 'Failover to OpenRouter' },
                                promptRun: {
                                    ID: 'pr-failover-or',
                                    ModelID: MODEL_CLAUDE_ID,
                                    VendorID: VENDOR_OPENROUTER_ID,
                                    Cost: 0,
                                    TotalCost: 0,
                                },
                            };
                        }
                        return {
                            success: true,
                            result: { winner: 'A', rationale: 'OpenAI succeeded' },
                            promptRun: {
                                ID: 'pr-openai-2',
                                ModelID: MODEL_GPT_ID,
                                VendorID: VENDOR_OPENAI_ID,
                                TotalCost: 0.01,
                            },
                        };
                    },
                }) as unknown as AIPromptRunner,
        });

        const res = await judge.JudgePair({
            Trial: { TrialID: 't-l2-fallback', Question: 'Q?' },
            AnswerA: 'A',
            AnswerB: 'B',
            Order: 'AB',
            ExcludedVendors: ['LocalEmbeddings', 'OpenRouter'],
            ContextUser: nonOwnerUser,
        });

        expect(executedModelIds).toEqual([MODEL_CLAUDE_ID, MODEL_GPT_ID]);
        expect(res.JudgeModelID).toBe(MODEL_GPT_ID);
        expect(res.JudgeVendor).toBe('OpenAI');
        expect(res.CostUSD).toBe(0.01);
    });

    it('Astra R4-H2 / Opus R4-M5: when Candidate 1 incurs paid or unknown spend on an excluded vendor, judge does NOT discard spend or silently retry Candidate 2', async () => {
        mockAIEngineCatalog();
        const VENDOR_OPENROUTER_ID = 'AA000000-0000-4000-8000-000000000104';
        vi.spyOn(AIEngine.Instance, 'Vendors', 'get').mockReturnValue([
            { ID: VENDOR_GOOGLE_ID, Name: 'Google' },
            { ID: VENDOR_OPENAI_ID, Name: 'OpenAI' },
            { ID: VENDOR_ANTHROPIC_ID, Name: 'Anthropic' },
            { ID: VENDOR_OPENROUTER_ID, Name: 'OpenRouter' },
        ] as unknown as typeof AIEngine.Instance.Vendors);

        const executedModelIds: string[] = [];
        let flushed = false;
        const paidJudge = new ManagedPromptCanonReplayJudge({
            RunnerFactory: () =>
                ({
                    ExecutePrompt: async (p: { override?: { modelId?: string } }) => {
                        executedModelIds.push(p.override?.modelId ?? '');
                        return {
                            success: true,
                            result: { winner: 'A', rationale: 'Excluded vendor' },
                            promptRun: {
                                ID: 'pr-paid-or',
                                ModelID: MODEL_CLAUDE_ID,
                                VendorID: VENDOR_OPENROUTER_ID,
                                TotalCost: 0.04,
                            },
                        };
                    },
                    FlushPendingSaves: async () => {
                        flushed = true;
                    },
                }) as unknown as AIPromptRunner,
        });

        let caughtPaid: unknown = null;
        try {
            await paidJudge.JudgePair({
                Trial: { TrialID: 't-paid-or', Question: 'Q?' },
                AnswerA: 'A',
                AnswerB: 'B',
                Order: 'AB',
                ExcludedVendors: ['LocalEmbeddings', 'OpenRouter'],
                ContextUser: nonOwnerUser,
            });
        } catch (err) {
            caughtPaid = err;
        }
        expect(flushed).toBe(true);
        expect(executedModelIds).toEqual([MODEL_CLAUDE_ID]);
        expect(caughtPaid).toBeInstanceOf(Error);
        expect((caughtPaid as { CostUSD?: number | null }).CostUSD).toBe(0.04);
        expect((caughtPaid as { HasUnknownCost?: boolean }).HasUnknownCost).toBe(false);

        const unknownCostJudge = new ManagedPromptCanonReplayJudge({
            RunnerFactory: () =>
                ({
                    ExecutePrompt: async () => ({
                        success: true,
                        result: { winner: 'A', rationale: 'Excluded vendor unknown cost' },
                        promptRun: {
                            ID: 'pr-unknown-or',
                            ModelID: MODEL_CLAUDE_ID,
                            VendorID: VENDOR_OPENROUTER_ID,
                        },
                    }),
                }) as unknown as AIPromptRunner,
        });

        let caughtUnknown: unknown = null;
        try {
            await unknownCostJudge.JudgePair({
                Trial: { TrialID: 't-unknown-or', Question: 'Q?' },
                AnswerA: 'A',
                AnswerB: 'B',
                Order: 'AB',
                ExcludedVendors: ['LocalEmbeddings', 'OpenRouter'],
                ContextUser: nonOwnerUser,
            });
        } catch (err) {
            caughtUnknown = err;
        }
        expect((caughtUnknown as { CostUSD?: number | null }).CostUSD).toBeNull();
        expect((caughtUnknown as { HasUnknownCost?: boolean }).HasUnknownCost).toBe(true);
    });
});

describe('LoadPastDecisionReplayTrials (Findings 1180, 1182, 1184)', () => {
    it('enforces Knowledge Hub caps with CapHit, GraphID SQL filter + AgentRunIDs graph enforcement, UserID scope, and real ConversationDetails without run.Message fallback', async () => {
        vi.spyOn(coreEntities, 'ReadKnowledgeHubSettingsWithSystemAuthority').mockResolvedValue(
            new Map([
                [CANON_REPLAY_SETTING_KEYS.DefaultTrials, '5'],
                [CANON_REPLAY_SETTING_KEYS.MaxTrials, '2'],
                [CANON_REPLAY_SETTING_KEYS.ScanFactor, '4'],
            ]),
        );

        const observedFilters: Array<{ entity: string; filter: string }> = [];
        const runOwnConvId = 'AA000000-0000-4000-8000-000000001001';
        const runNoQuestionId = 'AA000000-0000-4000-8000-000000001002';
        const runOtherGraphId = 'AA000000-0000-4000-8000-000000001003';
        const runOtherUserId = 'AA000000-0000-4000-8000-000000001004';
        const convId = 'AA000000-0000-4000-8000-000000002001';
        const aiDetailId = 'AA000000-0000-4000-8000-000000002002';

        const provider = {
            RunView: async (p: RunViewParams): Promise<RunViewResult> => {
                observedFilters.push({ entity: p.EntityName ?? '', filter: p.ExtraFilter ?? '' });
                if (p.EntityName === 'MJ: AI Agent Context Items') {
                    return {
                        Success: true,
                        Results: [
                            { AgentRunID: runOwnConvId, Details: JSON.stringify({ GraphID: GRAPH_A }) },
                            { AgentRunID: runNoQuestionId, Details: JSON.stringify({ GraphID: GRAPH_A }) },
                            { AgentRunID: runOtherGraphId, Details: JSON.stringify({ GraphID: GRAPH_B }) },
                            { AgentRunID: runOtherUserId, Details: JSON.stringify({ GraphID: GRAPH_A }) },
                        ],
                        UserViewRunID: '',
                        RowCount: 4,
                        TotalRowCount: 4,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                if (p.EntityName === 'MJ: AI Agent Runs') {
                    // Simulate DB enforcing UserID = USER_A (runOtherUserId excluded)
                    expect(p.ExtraFilter).toContain(`[UserID] = '${USER_A}'`);
                    return {
                        Success: true,
                        Results: [
                            { ID: runOwnConvId, UserID: USER_A, ConversationID: convId, ConversationDetailID: aiDetailId, StartingPayload: null, Data: null },
                            { ID: runNoQuestionId, UserID: USER_A, ConversationID: null, ConversationDetailID: null, StartingPayload: null, Data: null },
                        ],
                        UserViewRunID: '',
                        RowCount: 2,
                        TotalRowCount: 2,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                if (p.EntityName === 'MJ: Conversations') {
                    return {
                        Success: true,
                        Results: [{ ID: convId, UserID: USER_A }],
                        UserViewRunID: '',
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                if (p.EntityName === 'MJ: Conversation Details') {
                    if ((p.ExtraFilter ?? '').includes('[ID] IN')) {
                        return {
                            Success: true,
                            Results: [{ ID: aiDetailId, ConversationID: convId, UserID: null, Role: 'AI', Message: 'Agent final reply — never use!', __mj_CreatedAt: '2026-12-03T10:00:05Z' }],
                            UserViewRunID: '',
                            RowCount: 1,
                            TotalRowCount: 1,
                            ExecutionTime: 1,
                            ErrorMessage: '',
                        };
                    }
                    // Finding 1182 & 1200: preceding-turn query must filter by sender and set bounded MaxRows
                    expect(p.MaxRows).toBeGreaterThan(0);
                    expect(p.ExtraFilter).toContain('[UserID]');
                    return {
                        Success: true,
                        Results: [
                            // Newer turn from another user in USER_A's conversation MUST be skipped (Finding 1182)
                            { ID: 'det-other-user', ConversationID: convId, UserID: USER_B, Role: 'User', Message: 'Other user turn must never be picked!', __mj_CreatedAt: '2026-12-03T10:00:04Z' },
                            { ID: 'det-user', ConversationID: convId, UserID: USER_A, Role: 'User', Message: 'Actual user prompt from ConversationDetails?', __mj_CreatedAt: '2026-12-03T10:00:01Z' },
                        ],
                        UserViewRunID: '',
                        RowCount: 2,
                        TotalRowCount: 2,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                return { Success: true, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            },
            RunViews: async function (this: { RunView: (p: RunViewParams) => Promise<RunViewResult> }, ps: RunViewParams[]): Promise<RunViewResult[]> {
                return Promise.all(ps.map((p) => this.RunView(p)));
            },
        } as unknown as IMetadataProvider;

        // Non-Owner passing IncludeOtherUsersRuns: true MUST throw (Finding 1184)
        await expect(
            LoadPastDecisionReplayTrials({
                GraphID: GRAPH_A,
                IncludeOtherUsersRuns: true,
                ContextUser: nonOwnerUser,
                Provider: provider,
            }),
        ).rejects.toThrow(/Owner authority/i);

        // Requesting MaxTrials: 5 when setting canon.replay.maxTrials = 2 MUST record CapHit: true!
        const res = await LoadPastDecisionReplayTrials({
            GraphID: GRAPH_A,
            AgentRunIDs: [runOwnConvId, runNoQuestionId, runOtherGraphId, runOtherUserId],
            MaxTrials: 5,
            ContextUser: nonOwnerUser,
            Provider: provider,
        });

        expect(observedFilters[0]?.filter.toLowerCase()).toContain(GRAPH_A.toLowerCase());
        expect(res.CapHit).toBe(true);
        expect(res.CapReason).toBe('MaxTrials');
        expect(res.MaxTrialsApplied).toBe(2);
        expect(res.SkippedMissingQuestionCount).toBe(1);
        expect(res.SkippedUnauthorizedOrOtherGraphCount).toBe(2); // runOtherGraphId + runOtherUserId
        expect(res.Trials).toHaveLength(1);
        expect(res.Trials[0]?.Question).toBe('Actual user prompt from ConversationDetails?');
        expect(res.Trials[0]?.SourceAgentRunID).toBe(runOwnConvId);
    });

    it('Finding 1180 & 1182 & 1193: sets ScanLimit when other users fill scan, throws on ConversationDetails RunView error, and fails closed when VendorID is absent', async () => {
        mockAIEngineCatalog();
        vi.spyOn(coreEntities, 'ReadKnowledgeHubSettingsWithSystemAuthority').mockResolvedValue(
            new Map([
                [CANON_REPLAY_SETTING_KEYS.DefaultTrials, '2'],
                [CANON_REPLAY_SETTING_KEYS.MaxTrials, '9999'], // clamped to 500
                [CANON_REPLAY_SETTING_KEYS.ScanFactor, '1'],
            ]),
        );

        const scanProvider = {
            RunView: async (p: RunViewParams): Promise<RunViewResult> => {
                if (p.EntityName === 'MJ: AI Agent Context Items') {
                    // 2 rows fill scanLimit = 2*1 = 2, both belong to USER_B so USER_A gets 0 runs!
                    return {
                        Success: true,
                        Results: [
                            { AgentRunID: 'AA000000-0000-4000-8000-000000009001', Details: JSON.stringify({ GraphID: GRAPH_A }) },
                            { AgentRunID: 'AA000000-0000-4000-8000-000000009002', Details: JSON.stringify({ GraphID: GRAPH_A }) },
                        ],
                        UserViewRunID: '', RowCount: 2, TotalRowCount: 2, ExecutionTime: 1, ErrorMessage: '',
                    };
                }
                return { Success: true, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            },
        } as unknown as IMetadataProvider;

        const saturatedRes = await LoadPastDecisionReplayTrials({
            GraphID: GRAPH_A,
            ContextUser: nonOwnerUser,
            Provider: scanProvider,
        });
        expect(saturatedRes.SettingsClamped).toBe(true);
        expect(saturatedRes.CapHit).toBe(true);
        expect(saturatedRes.CapReason).toBe('ScanLimit');
        expect(saturatedRes.Trials).toHaveLength(0);

        // Failed Conversation Details read must throw instead of silently returning missing question
        const failingConvProvider = {
            RunView: async (p: RunViewParams): Promise<RunViewResult> => {
                if (p.EntityName === 'MJ: AI Agent Context Items') {
                    return { Success: true, Results: [{ AgentRunID: 'AA000000-0000-4000-8000-000000009010', Details: JSON.stringify({ GraphID: GRAPH_A }) }], UserViewRunID: '', RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (p.EntityName === 'MJ: AI Agent Runs') {
                    return { Success: true, Results: [{ ID: 'AA000000-0000-4000-8000-000000009010', UserID: USER_A, ConversationDetailID: 'AA000000-0000-4000-8000-000000009099' }], UserViewRunID: '', RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                return { Success: false, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: 'Permission denied' };
            },
        } as unknown as IMetadataProvider;
        await expect(
            LoadPastDecisionReplayTrials({ GraphID: GRAPH_A, ContextUser: nonOwnerUser, Provider: failingConvProvider }),
        ).rejects.toThrow(/Permission denied/);

        // Finding 1193: missing promptRun.VendorID must fail closed instead of guessing vendor
        const missingVendorJudge = new ManagedPromptCanonReplayJudge({
            RunnerFactory: () =>
                ({
                    ExecutePrompt: async () => ({
                        success: true,
                        result: { winner: 'A', rationale: 'ok' },
                        promptRun: { ID: 'pr-no-vendor', ModelID: MODEL_GPT_ID, VendorID: null },
                    }),
                }) as unknown as AIPromptRunner,
        });
        await expect(
            missingVendorJudge.JudgePair({
                Trial: { TrialID: 't1', Question: 'Q?' },
                AnswerA: 'A',
                AnswerB: 'B',
                Order: 'AB',
                ExcludedVendors: ['Google', 'Anthropic'],
                ContextUser: nonOwnerUser,
            }),
        ).rejects.toThrow(/VendorID/i);
    });
});

describe('RunCanonProposalReplayVerification (Findings 1186, 1187/A64, 1189, A65)', () => {
    it('enforces proposal status, graph match, target concept status, Approve permission, and proposer separation of duties', async () => {
        const approverUser = { ID: USER_B, Name: 'Approver B', Type: 'User', UserRoles: [] } as unknown as UserInfo;
        const conceptId = 'AA000000-0000-4000-8000-000000005001';
        const proposalId = 'AA000000-0000-4000-8000-000000005002';

        let mockProposalStatus: coreEntities.MJAIAgentLearningCycleProposalEntity['Status'] = 'Awaiting Approval';
        let mockProposalUserId: string | null = USER_A;
        let mockProposalType: coreEntities.MJAIAgentLearningCycleProposalEntity['ProposalType'] = 'Create Canon Concept';
        let mockAppliedConceptId: string | null = conceptId;
        let mockAppliedEdgeId: string | null = null;
        let mockProposalPayload = '{}';
        let mockConceptStatus: coreEntities.MJGraphConceptEntity['Status'] = 'Proposed';
        let mockEdgeStatus: coreEntities.MJGraphEdgeEntity['Status'] = 'Proposed';
        let mockCanApprove = true;
        const edgeId = 'AA000000-0000-4000-8000-000000005099';

        vi.spyOn(coreEntities, 'ResolveAuthoritativeProposalTargetGraphIDs').mockResolvedValue({
            GraphIDs: [GRAPH_A],
            RequiresGlobalApproverIfNoGraph: false,
            ScopeKind: 'concept',
        });
        vi.spyOn(coreEntities.GraphEngine.Instance, 'CanUserApproveGraph').mockImplementation(async () => mockCanApprove);
        vi.spyOn(coreEntities, 'ReadKnowledgeHubSettingsWithSystemAuthority').mockResolvedValue(new Map());

        const CANON_GRAPH_TYPE_ID = 'AA000000-0000-4000-8000-000000009001';
        const makeProvider = (includeGraphTypes = true): IMetadataProvider =>
            ({
                EntityByName: (name: string) =>
                    includeGraphTypes && name === 'MJ: Graph Types'
                        ? { ID: 'ent-graph-types', Name: name }
                        : name === 'MJ: Graphs'
                          ? { ID: 'ent-graphs', Name: name }
                          : undefined,
                GetEntityObject: async (entityName: string) => {
                    if (entityName === coreEntities.PROPOSAL_LEDGER_ENTITY) {
                        return {
                            ID: proposalId,
                            ProposalType: mockProposalType,
                            Status: mockProposalStatus,
                            UserID: mockProposalUserId,
                            Title: 'NDR Metric',
                            Claim: 'Excludes setup fees.',
                            AppliedGraphConceptID: mockAppliedConceptId,
                            AppliedGraphEdgeID: mockAppliedEdgeId,
                            ProposedPayload: mockProposalPayload,
                            ProposingModelID: null,
                            InnerLoad: async () => true,
                            Save: async () => true,
                        };
                    }
                    if (entityName === 'MJ: Graph Concepts') {
                        return { ID: conceptId, Status: mockConceptStatus, InnerLoad: async () => true };
                    }
                    if (entityName === 'MJ: Graph Edges') {
                        return { ID: edgeId, Status: mockEdgeStatus, InnerLoad: async () => true };
                    }
                    if (entityName === 'MJ: Graphs') {
                        return {
                            ID: GRAPH_A,
                            Name: 'Finance Graph',
                            GraphTypeID: CANON_GRAPH_TYPE_ID,
                            Status: 'Active',
                            InnerLoad: async () => true,
                        };
                    }
                    return { InnerLoad: async () => false };
                },
                RunView: async (params?: RunViewParams) => {
                    if (includeGraphTypes && params?.EntityName === 'MJ: Graph Types') {
                        return {
                            Success: true,
                            Results: [{ ID: CANON_GRAPH_TYPE_ID, Name: 'Canon', IsCanon: true }],
                            UserViewRunID: '',
                            RowCount: 1,
                            TotalRowCount: 1,
                            ExecutionTime: 1,
                            ErrorMessage: '',
                        };
                    }
                    return {
                        Success: true,
                        Results: [],
                        UserViewRunID: '',
                        RowCount: 0,
                        TotalRowCount: 0,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                },
            }) as unknown as IMetadataProvider;

        // 1a. A64: relational proposer cannot stamp their own proposal
        await expect(
            RunCanonProposalReplayVerification({ ProposalID: proposalId, ContextUser: nonOwnerUser, Provider: makeProvider() }),
        ).rejects.toThrow(/proposer/i);

        // 1b. Finding 1194 (A64): payload-only proposer (UserID = null) cannot stamp their own proposal
        mockProposalUserId = null;
        mockProposalPayload = JSON.stringify({ proposedByUserId: USER_A });
        await expect(
            RunCanonProposalReplayVerification({ ProposalID: proposalId, ContextUser: nonOwnerUser, Provider: makeProvider() }),
        ).rejects.toThrow(/proposer/i);
        mockProposalUserId = USER_A;
        mockProposalPayload = '{}';

        // 2. 1186: mismatched GraphID refused
        await expect(
            RunCanonProposalReplayVerification({ ProposalID: proposalId, GraphID: GRAPH_B, ContextUser: approverUser, Provider: makeProvider() }),
        ).rejects.toThrow(/does not match/i);

        // 3. A64: caller without Approve permission refused
        mockCanApprove = false;
        await expect(
            RunCanonProposalReplayVerification({ ProposalID: proposalId, ContextUser: approverUser, Provider: makeProvider() }),
        ).rejects.toThrow(/Approve permission/i);
        mockCanApprove = true;

        // 4. 1186: settled proposal refused
        mockProposalStatus = 'Approved';
        await expect(
            RunCanonProposalReplayVerification({ ProposalID: proposalId, ContextUser: approverUser, Provider: makeProvider() }),
        ).rejects.toThrow(/cannot be replayed/i);
        mockProposalStatus = 'Awaiting Approval';

        // 5a. 1186/1195: Deprecated target concept via AppliedGraphConceptID refused
        mockConceptStatus = 'Deprecated';
        await expect(
            RunCanonProposalReplayVerification({ ProposalID: proposalId, ContextUser: approverUser, Provider: makeProvider() }),
        ).rejects.toThrow(/Deprecated/i);

        // 5b. 1195: Deprecated target concept via ProposedPayload.conceptId refused
        mockAppliedConceptId = null;
        mockProposalType = 'Update Canon Concept';
        mockProposalPayload = JSON.stringify({ conceptId });
        await expect(
            RunCanonProposalReplayVerification({ ProposalID: proposalId, ContextUser: approverUser, Provider: makeProvider() }),
        ).rejects.toThrow(/Deprecated/i);
        mockConceptStatus = 'Proposed';

        // 5c. 1195: Rejected target edge via AppliedGraphEdgeID refused
        mockProposalType = 'Resolve Graph Contradiction';
        mockAppliedEdgeId = edgeId;
        mockProposalPayload = '{}';
        mockEdgeStatus = 'Rejected';
        await expect(
            RunCanonProposalReplayVerification({ ProposalID: proposalId, ContextUser: approverUser, Provider: makeProvider() }),
        ).rejects.toThrow(/Rejected/i);
        mockAppliedEdgeId = null;
        mockAppliedConceptId = conceptId;
        mockProposalType = 'Create Canon Concept';
        mockEdgeStatus = 'Proposed';

        // 6. Authorized approver succeeds cleanly (Skipped when 0 trials exist)
        const okRes = await RunCanonProposalReplayVerification({
            ProposalID: proposalId,
            ContextUser: approverUser,
            Provider: makeProvider(true),
        });
        expect(okRes.Skipped).toBe(true);
        expect(okRes.GraphID).toBe(GRAPH_A);
        expect(okRes.GraphName).toBe('Finance Graph');

        // 7. Astra R5-H5: Missing 'MJ: Graph Types' metadata MUST fail closed with CanonGovernanceError!
        await expect(
            RunCanonProposalReplayVerification({
                ProposalID: proposalId,
                ContextUser: approverUser,
                Provider: makeProvider(false),
            }),
        ).rejects.toThrow(/MJ: Graph Types/i);
    });

    it('Round 5 hardening (Astra H10/H11, Opus L2): indeterminate-cost attempt never retries second model, post-dispatch cancellation preserves $0.17 spend, and non-string judge winner throws cost-preserving LearningPromptExecutionError', async () => {
        mockAIEngineCatalog();
        const trialInput = {
            Trial: {
                TrialID: 'trial-r5-1',
                Question: 'What is the ICF Brie aging humidity target?',
                ReferenceContext: 'ICF Dairy Guidelines',
            },
            AnswerA: '85% relative humidity for 28 days.',
            AnswerB: '90% relative humidity for 21 days.',
            Order: 'AB' as const,
            ExcludedVendors: ['Google'],
            ContextUser: nonOwnerUser,
        };

        // 1. Astra R5-H10: Indeterminate-cost failed attempt (no cost/tokens reported on timeout) MUST stop
        //    with HasUnknownCost=true instead of retrying Candidate 2!
        const executeIndeterminate = vi.fn(async () => ({
            success: false,
            errorMessage: 'Upstream gateway timeout after request dispatch',
            promptRun: { ID: 'pr-indet-1', ModelID: MODEL_CLAUDE_ID, VendorID: VENDOR_ANTHROPIC_ID, Cost: null, TotalCost: null },
        }));
        const judgeIndet = new ManagedPromptCanonReplayJudge({
            RunnerFactory: () =>
                ({
                    PreviewModelSelection: () => [
                        { ModelID: MODEL_CLAUDE_ID, VendorID: VENDOR_ANTHROPIC_ID, HasCredentials: true },
                        { ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, HasCredentials: true },
                    ],
                    ExecutePrompt: executeIndeterminate,
                    FlushPendingSaves: async () => undefined,
                }) as unknown as AIPromptRunner,
        });
        let indetErr: unknown = null;
        try {
            await judgeIndet.JudgePair(trialInput);
        } catch (err: unknown) {
            indetErr = err;
        }
        expect(executeIndeterminate).toHaveBeenCalledTimes(1); // Candidate 2 NEVER called!
        expect(indetErr).toBeInstanceOf(LearningPromptExecutionError);
        expect((indetErr as LearningPromptExecutionError).HasUnknownCost).toBe(true);

        // 2. Astra R5-H11 / Opus R5-L2: Cancellation during FlushPendingSaves AFTER a $0.17 judge call
        //    MUST preserve CostUSD = 0.17 on the thrown CanonGovernanceError!
        const abortCtrl = new AbortController();
        const judgeCancel = new ManagedPromptCanonReplayJudge({
            RunnerFactory: () =>
                ({
                    PreviewModelSelection: () => [
                        { ModelID: MODEL_CLAUDE_ID, VendorID: VENDOR_ANTHROPIC_ID, HasCredentials: true },
                    ],
                    ExecutePrompt: async () => ({
                        success: true,
                        result: { winner: 'A', rationale: 'More accurate humidity range.' },
                        promptRun: { ID: 'pr-cancel-1', ModelID: MODEL_CLAUDE_ID, VendorID: VENDOR_ANTHROPIC_ID, Cost: 0.17, TotalCost: 0.17 },
                    }),
                    FlushPendingSaves: async () => {
                        abortCtrl.abort();
                    },
                }) as unknown as AIPromptRunner,
        });
        let cancelErr: unknown = null;
        try {
            await judgeCancel.JudgePair({ ...trialInput, AbortSignal: abortCtrl.signal });
        } catch (err: unknown) {
            cancelErr = err;
        }
        expect(cancelErr).toBeInstanceOf(CanonGovernanceError);
        expect((cancelErr as CanonGovernanceError).Code).toBe('CANCELLED');
        expect((cancelErr as CanonGovernanceError).AccruedCostUSD).toBeCloseTo(0.17, 6);

        // 3. Astra R5-H11: Non-string judge winner `{ winner: 1 }` MUST throw cost-preserving
        //    LearningPromptExecutionError (NOT unpriced TypeError)!
        const judgeMalformed = new ManagedPromptCanonReplayJudge({
            RunnerFactory: () =>
                ({
                    PreviewModelSelection: () => [
                        { ModelID: MODEL_CLAUDE_ID, VendorID: VENDOR_ANTHROPIC_ID, HasCredentials: true },
                    ],
                    ExecutePrompt: async () => ({
                        success: true,
                        result: { winner: 1, rationale: { bad: true } },
                        promptRun: { ID: 'pr-bad-win', ModelID: MODEL_CLAUDE_ID, VendorID: VENDOR_ANTHROPIC_ID, Cost: 0.09, TotalCost: 0.09 },
                    }),
                    FlushPendingSaves: async () => undefined,
                }) as unknown as AIPromptRunner,
        });
        let malformedErr: unknown = null;
        try {
            await judgeMalformed.JudgePair(trialInput);
        } catch (err: unknown) {
            malformedErr = err;
        }
        expect(malformedErr).toBeInstanceOf(LearningPromptExecutionError);
        expect((malformedErr as LearningPromptExecutionError).CostUSD).toBeCloseTo(0.09, 6);
    });

    it('Finding 1201 (D38): bounds preceding-turn reads per conversation by time & canon.replay.maxTurnsPerConversation and records ConversationTurnLimit cap hit', async () => {
        vi.spyOn(coreEntities, 'ReadKnowledgeHubSettingsWithSystemAuthority').mockResolvedValue(
            new Map([[CANON_REPLAY_SETTING_KEYS.MaxTurnsPerConversation, '2']]),
        );

        const convId = 'AA000000-0000-4000-8000-000000007001';
        const runLateId = 'AA000000-0000-4000-8000-000000007010';
        const runEarlyId = 'AA000000-0000-4000-8000-000000007011';
        const detLateId = 'AA000000-0000-4000-8000-000000007020';
        const detEarlyId = 'AA000000-0000-4000-8000-000000007021';
        const priorTurnQueries: Array<{ filter: string; maxRows?: number }> = [];

        const provider = {
            RunView: async (p: RunViewParams): Promise<RunViewResult> => {
                if (p.EntityName === 'MJ: AI Agent Context Items') {
                    return {
                        Success: true,
                        Results: [
                            { AgentRunID: runLateId, Details: JSON.stringify({ GraphID: GRAPH_A }) },
                            { AgentRunID: runEarlyId, Details: JSON.stringify({ GraphID: GRAPH_A }) },
                        ],
                        UserViewRunID: '', RowCount: 2, TotalRowCount: 2, ExecutionTime: 1, ErrorMessage: '',
                    };
                }
                if (p.EntityName === 'MJ: AI Agent Runs') {
                    return {
                        Success: true,
                        Results: [
                            { ID: runLateId, UserID: USER_A, ConversationID: convId, ConversationDetailID: detLateId, StartingPayload: null, Data: null },
                            { ID: runEarlyId, UserID: USER_A, ConversationID: convId, ConversationDetailID: detEarlyId, StartingPayload: null, Data: null },
                        ],
                        UserViewRunID: '', RowCount: 2, TotalRowCount: 2, ExecutionTime: 1, ErrorMessage: '',
                    };
                }
                if (p.EntityName === 'MJ: Conversations') {
                    return { Success: true, Results: [{ ID: convId, UserID: USER_A }], UserViewRunID: '', RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (p.EntityName === 'MJ: Conversation Details') {
                    if ((p.ExtraFilter ?? '').includes('[ID] IN')) {
                        return {
                            Success: true,
                            Results: [
                                { ID: detLateId, ConversationID: convId, Role: 'AI', Message: 'Late reply', __mj_CreatedAt: '2026-12-03T10:05:00.000Z' },
                                { ID: detEarlyId, ConversationID: convId, Role: 'AI', Message: 'Early reply', __mj_CreatedAt: '2026-12-03T10:00:30.000Z' },
                            ],
                            UserViewRunID: '', RowCount: 2, TotalRowCount: 2, ExecutionTime: 1, ErrorMessage: '',
                        };
                    }
                    priorTurnQueries.push({ filter: p.ExtraFilter ?? '', maxRows: p.MaxRows });
                    // MaxRows = 2 returns only the 2 newest user turns (10:04 and 10:03), cutting off 10:00:10 before detEarly!
                    return {
                        Success: true,
                        Results: [
                            { ID: 'u-3', ConversationID: convId, UserID: USER_A, Role: 'User', Message: 'Late question?', __mj_CreatedAt: '2026-12-03T10:04:00.000Z' },
                            { ID: 'u-2', ConversationID: convId, UserID: USER_A, Role: 'User', Message: 'Middle question?', __mj_CreatedAt: '2026-12-03T10:03:00.000Z' },
                        ],
                        UserViewRunID: '', RowCount: 2, TotalRowCount: 2, ExecutionTime: 1, ErrorMessage: '',
                    };
                }
                return { Success: true, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            },
            RunViews: async function (this: { RunView: (p: RunViewParams) => Promise<RunViewResult> }, ps: RunViewParams[]): Promise<RunViewResult[]> {
                return Promise.all(ps.map((p) => this.RunView(p)));
            },
        } as unknown as IMetadataProvider;

        const res = await LoadPastDecisionReplayTrials({ GraphID: GRAPH_A, ContextUser: nonOwnerUser, Provider: provider });
        expect(priorTurnQueries).toHaveLength(1);
        expect(priorTurnQueries[0]?.maxRows).toBe(2);
        expect(priorTurnQueries[0]?.filter).toContain("[__mj_CreatedAt] <= '2026-12-03T10:05:00.000Z'");
        expect(res.MaxTurnsPerConversationApplied).toBe(2);
        expect(res.Trials).toHaveLength(1);
        expect(res.Trials[0]?.Question).toBe('Late question?');
        expect(res.SkippedConversationTurnCapCount).toBe(1);
        expect(res.SkippedMissingQuestionCount).toBe(0);
        expect(res.CapHit).toBe(true);
        expect(res.CapReason).toBe('ConversationTurnLimit');
    });

    it('Astra R7-H3 & R10-H2: rejects PreviewModelSelection models/vendors absent from provider B bindings and never appends preview-rejected bindings', async () => {
        mockAIEngineCatalog();
        const engine = AIEngine.Instance;
        const providerB = Object.assign(
            { InstanceConnectionString: 'db-B-replay-isolation' } as unknown as IMetadataProvider,
            {
                EntityByName: () => ({}),
                RunView: async ({ EntityName }: RunViewParams): Promise<RunViewResult> => ({
                    Success: true,
                    Results:
                        EntityName === 'MJ: AI Prompts'
                            ? engine.Prompts
                            : EntityName === 'MJ: AI Models'
                              ? engine.Models
                              : EntityName === 'MJ: AI Vendors'
                                ? engine.Vendors
                                : EntityName === 'MJ: AI Model Vendors'
                                  ? engine.ModelVendors.filter((mv) => mv.ModelID === MODEL_GPT_ID)
                                  : EntityName === 'MJ: AI Prompt Models'
                                    ? engine.PromptModels.filter((p) => p.ModelID === MODEL_GPT_ID)
                                    : [],
                    UserViewRunID: '',
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                }),
            },
        );
        const previewSpy = vi.spyOn(AIPromptRunner.prototype, 'PreviewModelSelection').mockReturnValue([
            {
                ModelID: MODEL_CLAUDE_ID,
                ModelName: 'Claude',
                VendorName: 'Anthropic',
                DriverClass: 'AnthropicLLM',
                HasCredentials: true,
            } as unknown as ReturnType<AIPromptRunner['PreviewModelSelection']>[number],
            {
                ModelID: MODEL_GPT_ID,
                ModelName: 'GPT',
                VendorName: 'OpenAI',
                DriverClass: 'OpenAILLM',
                HasCredentials: true,
            } as unknown as ReturnType<AIPromptRunner['PreviewModelSelection']>[number],
        ]);
        const executeSpy = vi
            .spyOn(AIPromptRunner.prototype, 'ExecutePrompt')
            .mockRejectedValue(new Error('Stop before dispatch'));

        await new ManagedPromptCanonReplayJudge()
            .JudgePair({
                Trial: { TrialID: '1', Question: 'Q?' },
                AnswerA: 'A',
                AnswerB: 'B',
                Order: 'AB',
                ExcludedVendors: ['Google'],
                ContextUser: nonOwnerUser,
                Provider: providerB,
            })
            .catch(() => undefined);

        const triedModels = executeSpy.mock.calls.map(([p]) => p.override?.modelId);
        expect(triedModels).not.toContain(MODEL_CLAUDE_ID);
        expect(triedModels).toContain(MODEL_GPT_ID);

        // Astra R10-H2: When PreviewModelSelection returns ONLY a mismatched vendor for MODEL_GPT_ID
        // (Anthropic instead of provider B's OpenAI binding), judge MUST NOT fall back to appending
        // preview-rejected bindings or execute any model!
        executeSpy.mockClear();
        previewSpy.mockReturnValue([
            {
                ModelID: MODEL_GPT_ID,
                ModelName: 'GPT',
                VendorName: 'Anthropic',
                DriverClass: 'AnthropicLLM',
                HasCredentials: true,
            } as unknown as ReturnType<AIPromptRunner['PreviewModelSelection']>[number],
        ]);
        await expect(
            new ManagedPromptCanonReplayJudge().JudgePair({
                Trial: { TrialID: '2', Question: 'Q?' },
                AnswerA: 'A',
                AnswerB: 'B',
                Order: 'AB',
                ExcludedVendors: ['Google'],
                ContextUser: nonOwnerUser,
                Provider: providerB,
            }),
        ).rejects.toThrow(/no active credentialed model/i);
        expect(executeSpy).not.toHaveBeenCalled();
    });
});
