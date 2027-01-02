import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    FormatVisibilityNodeKey,
    LogError,
    ResolveVisibility,
    RunQuery,
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
    type VisibilityDecision,
} from '@memberjunction/core';
import { ActionEngineBase, RunActionParams, type MJActionEntityExtended } from '@memberjunction/actions-base';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { AIEngine } from '@memberjunction/aiengine';
import type { AIPromptRunner } from '@memberjunction/ai-prompts';
import {
    ApplicationSettingEngine,
    CanonicalizeCanonProposalProblemKey,
    ComputeCanonProposalClaimHash,
    GraphEngine,
} from '@memberjunction/core-entities';
import {
    ComputeDreamingSampleFingerprint,
    ExtractPriorDreamingProgress,
    FormatDreamingCheckpointTag,
    NormalizeDreamingSynthesizerCandidates,
} from '../learning/CanonDreamingCycleTypes';
import {
    BuildKeysetAfterClause,
    ComputeDreamingNoteContentHash,
    FilterSemanticallyMutatedNotesWithRecordChanges,
    MergeNoteContentHashes,
} from '../learning/CanonDreamingD61Screener';
import {
    CreateDreamingPendingTargetNote,
    SampleDreamingCandidatesFromDatabase,
} from '../learning/CanonDreamingCycleHelpers';
import {
    EnsureProviderScopedAICatalog,
    GetProviderScopedActions,
    GetProviderScopedAgentTypes,
    ResolveProviderScopedEffectiveAgentProperties,
} from '../learning/CanonLearningPromptUtils';
import { CompileFlowAgentToTaskGraph } from '../agent-types/flow-graph-executor';
import { GetFlowStepActionsForProvider, ResolveScopedActionEntity } from '../agent-types/flow-graph-adapters';
import { ResolveConfiguredWorkflow } from '../ConfiguredWorkflowResolver';
import { IsAgentMemoryEligible } from '../helpers/AgentHelperResolver';
import { LoadExpiredPendingNotes } from '../memory-manager-hardening';
import {
    DEFAULT_CANON_CONTEXT_CONFIG,
    CANON_CONTEXT_SETTING_KEYS,
    ResolveCanonContextConfig,
} from '../canon/CanonContextConfig';
import {
    AgentMiddlewareHookRegistry,
    BaseAgentMiddlewareHook,
    ExecuteActionWithMiddlewareHooks,
} from '../hooks/BaseAgentMiddlewareHook';
import {
    CanonD46GoverningPolicyHook,
    D46_GOVERNING_POLICIES_CONTEXT_KEY,
} from '../hooks/CanonD46GoverningPolicyHook';
import { MemoryToolManager } from '../MemoryToolManager';
import { AgentPromptExecutionHelper } from '../helpers/prompt/AgentPromptExecutionHelper';
import { AgentPromptHelper } from '../helpers/prompt/AgentPromptHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';
import type { AgentConfiguration, ExecuteAgentParams, MJAIAgentEntityExtended, MJAIAgentRunStepEntityExtended, MJAIPromptEntityExtended, AIPromptParams, AIPromptRunResult } from '@memberjunction/ai-core-plus';
import type { MJAIAgentTypeEntity } from '@memberjunction/core-entities';
import {
    CanonVerificationRouter,
    EnforceMonotonicSourceTrustCeiling,
    SelectDefaultVerificationMethod,
} from '../learning/CanonVerificationRouter';
import {
    BuildDistantNotePairs,
    BuildFailedRunClusters,
    CANON_DREAMING_FALSIFIER_PROMPT_NAME,
    CANON_DREAMING_SYNTHESIZER_PROMPT_NAME,
    CanonDreamingCycleService,
} from '../learning/CanonDreamingCycleService';
import {
    CANON_HARNESS_REFINER_BLIND_JUDGE_PROMPT_NAME,
    CANON_HARNESS_REFINER_PROPOSER_PROMPT_NAME,
    CanonHarnessRefinerService,
    EvaluateCandidateBlindProbes,
} from '../learning/CanonHarnessRefinerService';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(actual.LogError),
        ResolveVisibility: vi.fn(),
        RunView: {
            ...actual.RunView,
            FromMetadataProvider: vi.fn(),
        },
        RunQuery: vi.fn(),
    };
});

const GRAPH_ID = '11111111-1111-1111-1111-111111111111';
const ACTION_ID = '22222222-2222-2222-2222-222222222222';
const POLICY_VISIBLE_ID = '33333333-3333-3333-3333-333333333333';
const POLICY_HIDDEN_ID = '44444444-4444-4444-4444-444444444444';
const AGENT_ID = '55555555-5555-5555-5555-555555555555';
const PROPOSER_MODEL_ID = '66666666-6666-6666-6666-666666666666';
const JUDGE_MODEL_ID = '77777777-7777-7777-7777-777777777777';

function mockLearningPrompts(): void {
    vi.spyOn(AIEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
    vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([
        { ID: 'p-dream-synth', Name: CANON_DREAMING_SYNTHESIZER_PROMPT_NAME, Status: 'Active' } as never,
        { ID: 'p-dream-fals', Name: CANON_DREAMING_FALSIFIER_PROMPT_NAME, Status: 'Active' } as never,
        { ID: 'p-ref-prop', Name: CANON_HARNESS_REFINER_PROPOSER_PROMPT_NAME, Status: 'Active' } as never,
        { ID: 'p-ref-judge', Name: CANON_HARNESS_REFINER_BLIND_JUDGE_PROMPT_NAME, Status: 'Active' } as never,
    ]);
    vi.spyOn(AIEngine.Instance, 'PromptModels', 'get').mockReturnValue([
        { PromptID: 'p-dream-synth', ModelID: PROPOSER_MODEL_ID, Priority: 20, Status: 'Active' } as never,
        { PromptID: 'p-dream-fals', ModelID: JUDGE_MODEL_ID, Priority: 20, Status: 'Active' } as never,
        { PromptID: 'p-ref-prop', ModelID: PROPOSER_MODEL_ID, Priority: 20, Status: 'Active' } as never,
        { PromptID: 'p-ref-judge', ModelID: JUDGE_MODEL_ID, Priority: 20, Status: 'Active' } as never,
    ]);
    vi.spyOn(AIEngine.Instance, 'ModelTypes', 'get').mockReturnValue([]);
}

const user = { ID: 'user-1', Name: 'Operator' } as UserInfo;
const entityIds: Record<string, string> = {
    'MJ: Graph Concepts': 'ent-concepts',
    'MJ: Actions': 'ent-actions',
    'MJ: AI Agent Notes': 'ent-notes',
    'MJ: Application Settings': 'ent-app-settings',
    'MJ: AI Agent Learning Cycle Proposals': 'ent-proposals',
    'MJ: Record Changes': 'ent-record-changes',
    'MJ: Users': 'ent-users',
};
const TEST_SYSTEM_USER = {
    ID: '00000000-0000-0000-0000-000000000000',
    Name: 'System',
    Email: 'system@cheese-federation.org',
    Type: 'System',
    IsActive: true,
} as unknown as UserInfo;
const TEST_HUMAN_CLAIRE_ID = '31000000-0000-4000-8000-000000000001';
const TEST_HUMAN_HENRI_ID = '31000000-0000-4000-8000-000000000002';

let activeProviderRunViewHandler:
    | ((params: { EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }) => Promise<unknown>)
    | null = null;

function wrapRunViewMock(
    fn: (params: { EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }) => Promise<unknown>,
): RunView {
    activeProviderRunViewHandler = fn;
    const runView = vi.fn(fn);
    return {
        RunView: runView,
        RunViews: vi.fn(async (list: Array<{ EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }>) =>
            Promise.all(list.map((item) => runView(item))),
        ),
    } as unknown as RunView;
}

function makeHumanNoteProvenanceRunView(noteAuthorPairs: Record<string, string>) {
    const users = [
        { ID: TEST_HUMAN_CLAIRE_ID, Name: 'Claire Dubois', Email: 'claire.dubois@cheese-federation.org', Type: 'User', IsActive: true },
        { ID: TEST_HUMAN_HENRI_ID, Name: 'Henri Moreau', Email: 'henri.moreau@cheese-federation.org', Type: 'User', IsActive: true },
    ];
    return (entityName: string, extraFilter?: string) => {
        if (entityName === 'MJ: Record Changes') {
            return {
                Success: true,
                TotalRowCount: Object.keys(noteAuthorPairs).length,
                Results: Object.entries(noteAuthorPairs).map(([noteId, uid]) => ({
                    RecordID: noteId,
                    UserID: uid,
                    Type: 'Create',
                })),
            };
        }
        if (entityName === 'MJ: Users') {
            return { Success: true, TotalRowCount: users.length, Results: users };
        }
        if (entityName === 'MJ: AI Agent Notes' && extraFilter && extraFilter.includes('[ID] IN')) {
            return {
                Success: true,
                TotalRowCount: Object.keys(noteAuthorPairs).length,
                Results: Object.keys(noteAuthorPairs).map((noteId) => ({
                    ID: noteId,
                    Status: 'Active',
                    IsCanonical: false,
                })),
            };
        }
        return null;
    };
}
const provider = {
    Applications: [{ ID: 'app-kh', Name: 'Knowledge Hub' }],
    EntityByName: (name: string) => (entityIds[name] ? { ID: entityIds[name], Name: name } : undefined),
    RunView: async (params: { EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }) =>
        activeProviderRunViewHandler
            ? activeProviderRunViewHandler(params)
            : { Success: true, TotalRowCount: 0, Results: [] },
    RunViews: async (list: Array<{ EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }>) =>
        Promise.all(
            list.map((item) =>
                activeProviderRunViewHandler
                    ? activeProviderRunViewHandler(item)
                    : Promise.resolve({ Success: true, TotalRowCount: 0, Results: [] }),
            ),
        ),
} as unknown as IMetadataProvider;

function mockSettings(values: Record<string, string | undefined>): void {
    const fakeEngine = {
        Loaded: true,
        Config: vi.fn().mockResolvedValue(undefined),
        GetSetting: vi.fn((key: string) => values[key]),
    } as unknown as ApplicationSettingEngine;
    vi.spyOn(ApplicationSettingEngine, 'GetProviderInstance').mockReturnValue(fakeEngine);
    vi.spyOn(ApplicationSettingEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
    vi.spyOn(ApplicationSettingEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(ApplicationSettingEngine.Instance, 'GetSetting').mockImplementation((key: string) => values[key]);
}

describe('Wave 6 / Slice 6.3 — D46 Hooks, MemoryToolManager, Dreaming, Harness Refiner & Verification', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
        mockSettings({});
        mockLearningPrompts();
    });

    afterEach(() => {
        AgentMiddlewareHookRegistry.Instance.UnregisterHook('TestCustomHook');
    });

    it('ships D46/harnessRefiner OFF by default and dreaming smart-ON with $1.00 cap', () => {
        expect(DEFAULT_CANON_CONTEXT_CONFIG.GoverningPoliciesBeforeActionEnabled).toBe(false);
        expect(DEFAULT_CANON_CONTEXT_CONFIG.DreamingEnabled).toBe(true);
        expect(DEFAULT_CANON_CONTEXT_CONFIG.HarnessRefinerEnabled).toBe(false);
        expect(DEFAULT_CANON_CONTEXT_CONFIG.MaxDreamCycleCostUSD).toBeGreaterThan(0);
    });

    it('D46 hook is a no-op when off, and when on injects ONLY visible Approved Policy concepts without blocking', async () => {
        const hook = new CanonD46GoverningPolicyHook();
        const actionEntity = { ID: ACTION_ID, Name: 'Refund Customer' } as MJActionEntityExtended;
        const baseCtx = {
            Action: { name: 'Refund Customer', params: {} },
            ActionEntity: actionEntity,
            Params: { contextUser: user, provider, conversationMessages: [] } as never,
            ContextUser: user,
            Provider: provider,
            InjectedContexts: [] as string[],
            Metadata: {} as Record<string, unknown>,
        };

        // 1. OFF as shipped -> returns undefined without querying RunView
        const offResult = await hook.BeforeAction(baseCtx);
        expect(offResult).toBeUndefined();
        expect(RunView.FromMetadataProvider).not.toHaveBeenCalled();

        // 2. Turn D46 ON -> visible Approved Policy shown, hidden Policy NEVER shown, never blocks
        mockSettings({ [CANON_CONTEXT_SETTING_KEYS.GoverningPoliciesBeforeActionEnabled]: 'true' });

        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Graph Edges') {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'e1', GraphID: GRAPH_ID, SourceRecordID: POLICY_VISIBLE_ID },
                            { ID: 'e2', GraphID: GRAPH_ID, SourceRecordID: POLICY_HIDDEN_ID },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: POLICY_VISIBLE_ID,
                                GraphID: GRAPH_ID,
                                Name: 'Refund Cap Policy',
                                ConceptType: 'Policy',
                                Description: 'Refunds over $500 require manager sign-off.',
                                Specification: null,
                                Status: 'Approved',
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        vi.mocked(ResolveVisibility).mockImplementation(async (refs, _principals, opts) => {
            const map = new Map<string, VisibilityDecision>();
            for (const r of refs) {
                map.set(FormatVisibilityNodeKey({ EntityName: r.EntityName, RecordID: r.RecordID }, opts?.Provider), {
                    EntityName: r.EntityName,
                    RecordID: r.RecordID,
                    Outcome: r.RecordID === POLICY_HIDDEN_ID ? 'Hidden' : 'Allowed',
                    Reason: r.RecordID === POLICY_HIDDEN_ID ? 'Hidden' : 'Allowed',
                } as VisibilityDecision);
            }
            return map;
        });

        const onResult = await hook.BeforeAction(baseCtx);
        expect(onResult).toBeDefined();
        expect(onResult?.Blocked).toBe(false);
        expect(onResult?.InjectedContext).toContain(`[[MJ: Graph Concepts|${POLICY_VISIBLE_ID}|Refund Cap Policy]]`);
        expect(onResult?.InjectedContext).toContain('Refunds over $500');
        expect(onResult?.InjectedContext).not.toContain(POLICY_HIDDEN_ID);
        const policies = onResult?.Metadata?.[D46_GOVERNING_POLICIES_CONTEXT_KEY] as Array<{ ConceptID: string }>;
        expect(policies).toHaveLength(1);
        expect(policies[0].ConceptID).toBe(POLICY_VISIBLE_ID);
    });

    it('AgentMiddlewareHookRegistry runs BeforeAction hooks in priority order', async () => {
        const order: string[] = [];
        class CustomHook extends BaseAgentMiddlewareHook {
            public readonly Name = 'TestCustomHook';
            public override readonly Priority = 10;
            public override BeforeAction() {
                order.push('custom');
                return { InjectedContext: 'custom-note', Metadata: { customKey: 42 } };
            }
        }
        AgentMiddlewareHookRegistry.Instance.RegisterHook(new CustomHook());

        const summary = await AgentMiddlewareHookRegistry.Instance.RunBeforeAction({
            Action: { name: 'A', params: {} },
            ActionEntity: { ID: ACTION_ID, Name: 'A' } as MJActionEntityExtended,
            Params: { contextUser: user, provider } as never,
            ContextUser: user,
            Provider: provider,
        });
        expect(order).toEqual(['custom']);
        expect(summary.Blocked).toBe(false);
        expect(summary.InjectedContexts).toContain('custom-note');
        expect(summary.Metadata.customKey).toBe(42);
    });

    it('MemoryToolManager gates strictly on AllowInFlightMemorySearch and hides restricted concepts', async () => {
        const manager = new MemoryToolManager();
        manager.Initialize({ Enabled: false, AgentID: AGENT_ID, ContextUser: user, Provider: provider });
        expect(manager.IsAvailable).toBe(false);
        const denied = await manager.ExecuteSingleToolCall({ tool: 'searchMemory', input: { query: 'refund' } });
        expect(denied.result.success).toBe(false);

        manager.Initialize({ Enabled: true, AgentID: AGENT_ID, ContextUser: user, Provider: provider });
        expect(manager.IsAvailable).toBe(true);

        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [
                            { ID: POLICY_VISIBLE_ID, GraphID: GRAPH_ID, Name: 'Refund Policy', Description: 'Visible', Status: 'Approved', EffectiveFrom: null, EffectiveTo: null },
                            { ID: POLICY_HIDDEN_ID, GraphID: GRAPH_ID, Name: 'Secret Refund Rule', Description: 'Hidden', Status: 'Approved', EffectiveFrom: null, EffectiveTo: null },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        vi.mocked(ResolveVisibility).mockImplementation(async (refs, _principals, opts) => {
            const map = new Map<string, VisibilityDecision>();
            for (const r of refs) {
                map.set(FormatVisibilityNodeKey({ EntityName: r.EntityName, RecordID: r.RecordID }, opts?.Provider), {
                    EntityName: r.EntityName,
                    RecordID: r.RecordID,
                    Outcome: r.RecordID === POLICY_HIDDEN_ID ? 'Hidden' : 'Allowed',
                    Reason: 'test',
                } as VisibilityDecision);
            }
            return map;
        });

        const res = await manager.ExecuteSingleToolCall({ tool: 'searchMemory', input: { query: 'Refund' } });
        expect(res.result.success).toBe(true);
        const data = res.result.data as { Concepts: Array<{ ConceptID: string }> };
        expect(data.Concepts).toHaveLength(1);
        expect(data.Concepts[0].ConceptID).toBe(POLICY_VISIBLE_ID);
    });

    it('Dreaming stops at MaxDreamCycleCostUSD, stops fail-closed on unknown cost (A2), enforces D33, and caps Untrusted External at Provisional', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(TEST_SYSTEM_USER);
        const dreaming = new CanonDreamingCycleService();
        const S1_N1 = '41000000-0000-4000-8000-000000000001';
        const S1_N2 = '41000000-0000-4000-8000-000000000002';
        const S2_N1 = '41000000-0000-4000-8000-000000000003';
        const S2_N2 = '41000000-0000-4000-8000-000000000004';
        const S3_N1 = '41000000-0000-4000-8000-000000000005';
        const S3_N2 = '41000000-0000-4000-8000-000000000006';
        const provenance = makeHumanNoteProvenanceRunView({
            [S1_N1]: TEST_HUMAN_CLAIRE_ID,
            [S1_N2]: TEST_HUMAN_HENRI_ID,
            [S2_N1]: TEST_HUMAN_CLAIRE_ID,
            [S2_N2]: TEST_HUMAN_HENRI_ID,
            [S3_N1]: TEST_HUMAN_CLAIRE_ID,
            [S3_N2]: TEST_HUMAN_HENRI_ID,
        });
        const samples = [
            {
                SamplerStrategy: 'Distant Note Pair' as const,
                Key: 's1',
                Summary: 'Sample 1',
                Sources: [
                    { Kind: 'Note' as const, NoteID: S1_N1, Role: 'Supporting Note' as const, TrustTier: 'Untrusted External' as const },
                    { Kind: 'Note' as const, NoteID: S1_N2, Role: 'Supporting Note' as const, TrustTier: 'Verified Active' as const },
                ],
            },
            {
                SamplerStrategy: 'Distant Note Pair' as const,
                Key: 's2',
                Summary: 'Sample 2',
                Sources: [
                    { Kind: 'Note' as const, NoteID: S2_N1, Role: 'Supporting Note' as const, TrustTier: 'Verified Active' as const },
                    { Kind: 'Note' as const, NoteID: S2_N2, Role: 'Supporting Note' as const, TrustTier: 'Verified Active' as const },
                ],
            },
            {
                SamplerStrategy: 'Distant Note Pair' as const,
                Key: 's3',
                Summary: 'Sample 3',
                Sources: [
                    { Kind: 'Note' as const, NoteID: S3_N1, Role: 'Supporting Note' as const, TrustTier: 'Verified Active' as const },
                    { Kind: 'Note' as const, NoteID: S3_N2, Role: 'Supporting Note' as const, TrustTier: 'Verified Active' as const },
                ],
            },
        ];

        // 1a. Explicit opt-out via canon.learning.dreamingEnabled = 'false' skips cleanly
        mockSettings({
            [CANON_CONTEXT_SETTING_KEYS.DreamingEnabled]: 'false',
        });
        const skipped = await dreaming.RunCycle(
            { AgentID: AGENT_ID, Samples: samples, DryRun: true },
            user,
            provider,
        );
        expect(skipped.Executed).toBe(false);
        expect(skipped.TotalCostUSD).toBe(0);

        // 1b. Smart $0 no-op guard when fewer than 2 distinct usable LLM models are configured (D33)
        mockSettings({ [CANON_CONTEXT_SETTING_KEYS.DreamingEnabled]: 'true' });
        const origPromptModels = AIEngine.Instance.PromptModels;
        vi.spyOn(AIEngine.Instance, 'PromptModels', 'get').mockReturnValue([
            { PromptID: 'p-dream-synth', ModelID: PROPOSER_MODEL_ID, Priority: 20, Status: 'Active' } as never,
            { PromptID: 'p-dream-fals', ModelID: PROPOSER_MODEL_ID, Priority: 20, Status: 'Active' } as never,
        ]);
        const singleModelSkipped = await dreaming.RunCycle(
            { AgentID: AGENT_ID, Samples: samples, DryRun: true },
            user,
            provider,
        );
        vi.spyOn(AIEngine.Instance, 'PromptModels', 'get').mockReturnValue(origPromptModels);
        expect(singleModelSkipped.Executed).toBe(false);
        expect(singleModelSkipped.TotalCostUSD).toBe(0);
        expect(singleModelSkipped.SkippedReason).toMatch(/Fewer than 2 distinct usable LLM models/i);

        // 1c. Smart $0 no-op guard when there are zero new/changed agent notes or runs since last completed cycle
        const s1Notes = [
            { ID: S1_N1, Type: 'Preference', Note: 'Pref A', Status: 'Active', SourceConversationID: 'c1', __mj_UpdatedAt: '2026-04-01T10:00:00Z' },
            { ID: S1_N2, Type: 'Constraint', Note: 'Const B', Status: 'Active', SourceConversationID: 'c2', __mj_UpdatedAt: '2026-04-01T11:00:00Z' },
        ];
        const s1Fp = ComputeDreamingSampleFingerprint(s1Notes, []);
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue(
            wrapRunViewMock(async (params) => {
                const prov = provenance(params.EntityName, params.ExtraFilter);
                if (prov) return prov;
                if (params.EntityName === 'MJ: AI Agent Notes') {
                    return {
                        Success: true,
                        TotalRowCount: 2,
                        Results: s1Notes,
                    };
                }
                if (params.EntityName === 'MJ: AI Agent Learning Cycles') {
                    return {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [
                            {
                                ID: 'prev-cycle-1',
                                Status: 'Complete',
                                EndedAt: '2026-04-02T00:00:00Z',
                                StartedAt: '2026-04-01T23:55:00Z',
                                AgentSummary: `Completed 1 sample(s). [fp:${s1Fp}|capped:0|partial:0|custom:0]`,
                            },
                        ],
                    };
                }
                return { Success: true, TotalRowCount: 0, Results: [] };
            }),
        );
        const noNewActivity = await dreaming.RunCycle(
            { AgentID: AGENT_ID, DryRun: true },
            user,
            provider,
        );
        expect(noNewActivity.Executed).toBe(false);
        expect(noNewActivity.TotalCostUSD).toBe(0);
        expect(noNewActivity.SkippedReason).toMatch(/No new or changed agent runs or notes/i);

        // 2. Enabled with $0.10 cost cap -> stops after sample 2 ($0.06 + $0.05 = $0.11 >= $0.10), sample 3 NEVER runs!
        mockSettings({
            [CANON_CONTEXT_SETTING_KEYS.DreamingEnabled]: 'true',
            [CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD]: '0.10',
        });

        let synthCalls = 0;
        const cappedRunnerFactory = (): AIPromptRunner =>
            ({
                ExecutePrompt: vi.fn(async (params: AIPromptParams) => {
                    if (params.prompt?.Name === CANON_DREAMING_SYNTHESIZER_PROMPT_NAME) {
                        synthCalls++;
                        const sampleKey = String(params.data?.SampleKey ?? 's');
                        const cost = synthCalls === 1 ? 0.06 : 0.05;
                        return {
                            success: true,
                            result: {
                                candidates: [
                                    {
                                        proposalType: 'Create Note',
                                        title: `Dream ${sampleKey}`,
                                        claim: `Claim from ${sampleKey}`,
                                        rationale: 'Test',
                                        problemKey: `dream:${sampleKey}`,
                                        proposedPayload: { note: 'hello' },
                                    },
                                ],
                            },
                            promptRun: {
                                ID: `dream-synth-run-${synthCalls}`,
                                ModelID: PROPOSER_MODEL_ID,
                                Cost: cost,
                                TotalCost: cost,
                                DescendantCost: null,
                            },
                        };
                    }
                    return {
                        success: true,
                        result: { verdict: 'Passed', critique: 'Solid', gateProbability: 0.85 },
                        promptRun: {
                            ID: `dream-fals-run-${synthCalls}`,
                            ModelID: JUDGE_MODEL_ID,
                            Cost: 0.0,
                            TotalCost: 0.0,
                            DescendantCost: null,
                        },
                    };
                }),
                FlushPendingSaves: vi.fn(async () => undefined),
            }) as unknown as AIPromptRunner;

        const capped = await dreaming.RunCycle(
            {
                AgentID: AGENT_ID,
                Samples: samples,
                DryRun: true,
                PromptRunnerFactory: cappedRunnerFactory,
            },
            user,
            provider,
        );

        expect(capped.Executed).toBe(true);
        expect(capped.StoppedAtCostCap).toBe(true);
        expect(capped.StoppedForUnknownCost).toBe(false);
        expect(synthCalls).toBe(2); // Sample 3 was NEVER called!
        expect(capped.PromptRunIDs).toContain('dream-synth-run-1');
        expect(capped.PromptRunIDs).toContain('dream-fals-run-1');
        expect(capped.Outcomes[0].TrustCeiling.EffectiveCeiling).toBe('Untrusted External');
        expect(capped.Outcomes[0].TrustCeiling.MaxAllowedStatus).toBe('Provisional');
        expect(capped.Outcomes[0].TrustCeiling.CanRiseAboveProvisional).toBe(false);

        // 2b. D33 refusal when falsifier model equals proposer model
        await expect(
            dreaming.RunCycle(
                {
                    AgentID: AGENT_ID,
                    Samples: [samples[0]],
                    DryRun: true,
                    ProposerModelID: PROPOSER_MODEL_ID,
                    FalsifierModelID: PROPOSER_MODEL_ID,
                    PromptRunnerFactory: cappedRunnerFactory,
                },
                user,
                provider,
            ),
        ).rejects.toThrow(/must not equal proposing ModelID.*D33/i);

        // 3. A2 unknown cost fail-closed -> stops immediately when Cost is null
        let unknownCalls = 0;
        const unknownRes = await dreaming.RunCycle(
            {
                AgentID: AGENT_ID,
                Samples: samples,
                DryRun: true,
                SkipFalsifier: true,
                PromptRunnerFactory: () =>
                    ({
                        ExecutePrompt: vi.fn(async () => {
                            unknownCalls++;
                            return {
                                success: true,
                                result: { candidates: [] },
                                promptRun: {
                                    ID: `dream-unknown-${unknownCalls}`,
                                    ModelID: PROPOSER_MODEL_ID,
                                    Cost: null,
                                    TotalCost: 0,
                                    DescendantCost: null,
                                },
                            };
                        }),
                        FlushPendingSaves: vi.fn(async () => undefined),
                    }) as unknown as AIPromptRunner,
            },
            user,
            provider,
        );
        expect(unknownRes.StoppedForUnknownCost).toBe(true);
        expect(unknownCalls).toBe(1);

        // Samplers work deterministically
        expect(
            BuildDistantNotePairs([
                { ID: 'n1', Type: 'Preference', Note: 'Pref A', Status: 'Active', SourceConversationID: 'c1' },
                { ID: 'n2', Type: 'Constraint', Note: 'Const B', Status: 'Provisional', SourceConversationID: 'c2' },
            ]),
        ).toHaveLength(1);
        expect(
            BuildFailedRunClusters([
                { ID: 'r1', ErrorMessage: 'Timeout on SQL', Status: 'Failed' },
                { ID: 'r2', ErrorMessage: 'Timeout on SQL', Status: 'Failed' },
            ]),
        ).toHaveLength(1);

        // 4. Slice 1 moved limit: canon.learning.maxDreamSampleScanRows stops DB sampling and reports the cap hit
        mockSettings({
            [CANON_CONTEXT_SETTING_KEYS.DreamingEnabled]: 'true',
            [CANON_CONTEXT_SETTING_KEYS.MaxDreamSampleScanRows]: '3',
        });
        const capturedMaxRows: number[] = [];
        const scanProv = makeHumanNoteProvenanceRunView({
            n1: TEST_HUMAN_CLAIRE_ID,
            n2: TEST_HUMAN_HENRI_ID,
            n3: TEST_HUMAN_CLAIRE_ID,
            n4: TEST_HUMAN_HENRI_ID,
            [S1_N1]: TEST_HUMAN_CLAIRE_ID,
            [S1_N2]: TEST_HUMAN_HENRI_ID,
        });
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue(
            wrapRunViewMock(async (params) => {
                const prov = scanProv(params.EntityName, params.ExtraFilter);
                if (prov) return prov;
                if (params.EntityName === 'MJ: AI Agent Notes' || params.EntityName === 'MJ: AI Agent Runs') {
                    capturedMaxRows.push(params.MaxRows ?? 0);
                }
                if (params.EntityName === 'MJ: AI Agent Notes') {
                    return {
                        Success: true,
                        TotalRowCount: 4,
                        Results: [
                            { ID: 'n1', Type: 'Preference', Note: 'Note 1', Status: 'Active', SourceConversationID: 'c1' },
                            { ID: 'n2', Type: 'Constraint', Note: 'Note 2', Status: 'Active', SourceConversationID: 'c2' },
                            { ID: 'n3', Type: 'Context', Note: 'Note 3', Status: 'Active', SourceConversationID: 'c3' },
                            { ID: 'n4', Type: 'Preference', Note: 'Note 4', Status: 'Active', SourceConversationID: 'c4' },
                        ],
                    };
                }
                return { Success: true, TotalRowCount: 0, Results: [] };
            }),
        );

        const emptySynthFactory = (cost = 0.01): (() => AIPromptRunner) =>
            () =>
                ({
                    ExecutePrompt: vi.fn(async () => ({
                        success: true,
                        result: { candidates: [] },
                        promptRun: {
                            ID: 'dream-empty-run',
                            ModelID: PROPOSER_MODEL_ID,
                            Cost: cost,
                            TotalCost: cost,
                            DescendantCost: null,
                        },
                    })),
                    FlushPendingSaves: vi.fn(async () => undefined),
                }) as unknown as AIPromptRunner;

        const scanLimited = await dreaming.RunCycle(
            {
                AgentID: AGENT_ID,
                DryRun: true,
                SkipFalsifier: true,
                PromptRunnerFactory: emptySynthFactory(0.01),
            },
            user,
            provider,
        );
        expect(capturedMaxRows).toEqual([4, 4]); // maxDreamSampleScanRows (3) + 1 truncation probe
        expect(scanLimited.Executed).toBe(true);
        expect(scanLimited.SampleScanLimitHit).toBe(true);
        expect(scanLimited.MaxSampleScanRows).toBe(3);
        expect(scanLimited.CapsHit).toContain('maxDreamSampleScanRows');

        // 5. Finding 1261: non-dry-run (DryRun=false) writes AgentSummary cap-stop text and checks both Save() results
        mockSettings({
            [CANON_CONTEXT_SETTING_KEYS.DreamingEnabled]: 'true',
            [CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD]: '0.10',
            [CANON_CONTEXT_SETTING_KEYS.MaxDreamSampleScanRows]: '3',
        });

        const cycleSummaries: Array<{ Status?: string; AgentSummary?: string | null }> = [];
        let saveBehavior: 'succeed' | 'fail-completion' | 'fail-catch' = 'succeed';
        const persistProvider = {
            Applications: [{ ID: 'app-kh', Name: 'Knowledge Hub' }],
            EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
            RunView: async (params: { EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }) =>
                activeProviderRunViewHandler
                    ? activeProviderRunViewHandler(params)
                    : { Success: true, TotalRowCount: 0, Results: [] },
            RunViews: async (list: Array<{ EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }>) =>
                Promise.all(
                    list.map((item) =>
                        activeProviderRunViewHandler
                            ? activeProviderRunViewHandler(item)
                            : Promise.resolve({ Success: true, TotalRowCount: 0, Results: [] }),
                    ),
                ),
            GetEntityObject: vi.fn(async () => {
                const record = {
                    ID: 'cycle-persisted-1',
                    Status: 'In-Progress',
                    AgentSummary: null as string | null,
                    LatestResult: null as { CompleteMessage: string } | null,
                    NewRecord: vi.fn(),
                    Save: vi.fn(async (): Promise<boolean> => {
                        cycleSummaries.push({ Status: record.Status, AgentSummary: record.AgentSummary });
                        if (record.Status === 'Complete' && saveBehavior === 'fail-completion') {
                            record.LatestResult = { CompleteMessage: 'simulated completion save failure' };
                            return false;
                        }
                        if (record.Status === 'Failed' && saveBehavior === 'fail-catch') {
                            record.LatestResult = { CompleteMessage: 'simulated catch save failure' };
                            return false;
                        }
                        return true;
                    }),
                };
                return record;
            }),
        } as unknown as IMetadataProvider;

        let persistedSynthCalls = 0;
        const nonDryRunResult = await dreaming.RunCycle(
            {
                AgentID: AGENT_ID,
                DryRun: false,
                SkipFalsifier: true,
                PromptRunnerFactory: () =>
                    ({
                        ExecutePrompt: vi.fn(async () => {
                            persistedSynthCalls++;
                            return {
                                success: true,
                                result: { candidates: [] },
                                promptRun: {
                                    ID: `dream-persisted-${persistedSynthCalls}`,
                                    ModelID: PROPOSER_MODEL_ID,
                                    Cost: 0.12,
                                    TotalCost: 0.12,
                                    DescendantCost: null,
                                },
                            };
                        }),
                        FlushPendingSaves: vi.fn(async () => undefined),
                    }) as unknown as AIPromptRunner,
            },
            user,
            persistProvider,
        );
        expect(persistedSynthCalls).toBe(1);
        expect(nonDryRunResult.SampleScanLimitHit).toBe(true);
        expect(nonDryRunResult.StoppedAtCostCap).toBe(true);
        expect(cycleSummaries).toHaveLength(2);
        expect(cycleSummaries[1].Status).toBe('Complete');
        expect(cycleSummaries[1].AgentSummary).toContain('Stopped at MaxDreamCycleCostUSD cap ($0.1000).');
        expect(cycleSummaries[1].AgentSummary).toContain(`Stopped DB sample scan at ${CANON_CONTEXT_SETTING_KEYS.MaxDreamSampleScanRows} (3).`);

        // Failed completion Save() logs CompleteMessage and throws fail-closed (H6)
        vi.mocked(LogError).mockClear();
        saveBehavior = 'fail-completion';
        await expect(
            dreaming.RunCycle(
                {
                    AgentID: AGENT_ID,
                    DryRun: false,
                    SkipFalsifier: true,
                    Samples: [samples[0]],
                    PromptRunnerFactory: emptySynthFactory(0.12),
                },
                user,
                persistProvider,
            ),
        ).rejects.toThrow(/simulated completion save failure/i);
        expect(vi.mocked(LogError)).toHaveBeenCalledWith(expect.stringContaining('simulated completion save failure'));

        // Non-governance per-sample error isolates cleanly into PartialFailureCount (R2-H3)
        saveBehavior = 'succeed';
        const isolatedSampleRes = await dreaming.RunCycle(
            {
                AgentID: AGENT_ID,
                DryRun: false,
                SkipFalsifier: true,
                Samples: [samples[0]],
                PromptRunnerFactory: () =>
                    ({
                        ExecutePrompt: vi.fn(async () => {
                            throw new Error('transient sample failure');
                        }),
                    }) as unknown as AIPromptRunner,
            },
            user,
            persistProvider,
        );
        expect(isolatedSampleRes.PartialFailureCount).toBe(1);

        // Failed catch Save() on a hard governance error logs CompleteMessage and still rethrows the error
        const { CanonGovernanceError: GovErr } = await import('../canon/CanonGovernanceError');
        vi.mocked(LogError).mockClear();
        saveBehavior = 'fail-catch';
        await expect(
            dreaming.RunCycle(
                {
                    AgentID: AGENT_ID,
                    DryRun: false,
                    SkipFalsifier: true,
                    Samples: [samples[0]],
                    PromptRunnerFactory: () =>
                        ({
                            ExecutePrompt: vi.fn(async () => {
                                throw new GovErr('MODEL_SEPARATION_VIOLATION', 'synthesizer exploded');
                            }),
                        }) as unknown as AIPromptRunner,
                },
                user,
                persistProvider,
            ),
        ).rejects.toThrow('synthesizer exploded');
        expect(vi.mocked(LogError)).toHaveBeenCalledWith(expect.stringContaining('simulated catch save failure'));
    });

    it('Slice 1 moved limit: MemoryToolManager and AgentPromptExecutionHelper stop at canon.memoryTools.maxCallsPerTurn and report the cap hit', async () => {
        mockSettings({ [CANON_CONTEXT_SETTING_KEYS.MaxMemoryToolCallsPerTurn]: '2' });

        // Finding 1263: explicit MaxCallsPerTurn=10 cannot raise cap above host setting (2)
        const clampedMgr = new MemoryToolManager();
        clampedMgr.Initialize({
            Enabled: true,
            AgentID: AGENT_ID,
            ContextUser: user,
            Provider: provider,
            MaxCallsPerTurn: 10,
        });
        expect(await clampedMgr.ResolveMaxCallsPerTurn()).toBe(2);
        expect(clampedMgr.GetMaxCallsPerTurn()).toBe(2);

        // Lower explicit MaxCallsPerTurn=1 below host setting (2) IS honored
        const lowerMgr = new MemoryToolManager();
        lowerMgr.Initialize({
            Enabled: true,
            AgentID: AGENT_ID,
            ContextUser: user,
            Provider: provider,
            MaxCallsPerTurn: 1,
        });
        expect(await lowerMgr.ResolveMaxCallsPerTurn()).toBe(1);

        const mgr = new MemoryToolManager();
        mgr.Initialize({ Enabled: true, AgentID: AGENT_ID, ContextUser: user, Provider: provider });

        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as RunView);

        const requestedCalls = [
            { tool: 'searchMemory' as const, input: { query: 'q1' } },
            { tool: 'searchMemory' as const, input: { query: 'q2' } },
            { tool: 'searchMemory' as const, input: { query: 'q3' } },
            { tool: 'searchMemory' as const, input: { query: 'q4' } },
        ];
        const limitCheck = await mgr.SelectCallsForTurn(requestedCalls);
        expect(limitCheck.LimitHit).toBe(true);
        expect(limitCheck.MaxCallsPerTurn).toBe(2);
        expect(limitCheck.RequestedCount).toBe(4);
        expect(limitCheck.ExecutedCount).toBe(2);
        expect(limitCheck.DroppedCount).toBe(2);
        expect(limitCheck.SelectedCalls).toHaveLength(2);
        expect(limitCheck.CapReason).toContain(CANON_CONTEXT_SETTING_KEYS.MaxMemoryToolCallsPerTurn);
        expect(mgr.LastTurnCapHit?.LimitHit).toBe(true);

        const formatted = mgr.FormatResultsForPrompt([], limitCheck);
        expect(formatted).toContain('[MemoryTools Cap Hit]');
        expect(formatted).toContain('canon.memoryTools.maxCallsPerTurn');

        // Verify AgentPromptExecutionHelper wires SelectCallsForTurn, logs the stop, and forwards the cap notice into conversationMessages
        const statusLogs: string[] = [];
        const finalizedOutputs: Array<Record<string, unknown> | undefined> = [];
        const convMessages: Array<{ role: string; content: string }> = [];
        const ctx = CreateMockAgentRunContext({
            MemoryToolManager: mgr,
            AgentTypeInstance: {
                GetPromptForStep: vi.fn(async () => ({ ID: 'prompt-1', Name: 'LoopPrompt' })),
            } as NonNullable<ReturnType<typeof CreateMockAgentRunContext>['AgentTypeInstance']>,
            Hooks: {
                CreateStepEntity: vi.fn(async () => ({ ID: 'step-1', PayloadAtStart: null, PayloadAtEnd: null }) as MJAIAgentRunStepEntityExtended),
                FinalizeStepEntity: vi.fn(async (_step, _ok, _err, output) => {
                    finalizedOutputs.push(output as Record<string, unknown> | undefined);
                }),
                PreparePromptParams: vi.fn(async () => ({ conversationMessages: convMessages }) as AIPromptParams),
                ExecutePrompt: vi.fn(async () => ({ success: true, result: '{}' }) as AIPromptRunResult),
                DetermineNextStep: vi.fn(async () => ({
                    step: 'Retry',
                    terminate: false,
                    memoryToolCalls: requestedCalls,
                })),
                ProcessNextStep: vi.fn(async (step) => step),
                LogStatus: vi.fn((msg: string) => {
                    statusLogs.push(msg);
                }),
            },
        });

        const execHelper = new AgentPromptExecutionHelper();
        const promptHelper = new AgentPromptHelper();
        const params = {
            agent: { ID: AGENT_ID, Name: 'MemAgent', AllowInFlightMemorySearch: true } as MJAIAgentEntityExtended,
            contextUser: user,
            conversationMessages: convMessages,
        } as ExecuteAgentParams;
        const config: AgentConfiguration = {
            success: true,
            agentType: { ID: 'type-1', Name: 'Loop' } as MJAIAgentTypeEntity,
            childPrompt: { ID: 'prompt-1', Name: 'LoopPrompt' } as MJAIPromptEntityExtended,
        };

        await execHelper.ExecutePromptStep(ctx, promptHelper, params, config, undefined, 0);

        // Two capped tool sub-steps plus the outer prompt step are finalized.
        expect(finalizedOutputs).toHaveLength(3);
        expect(finalizedOutputs[0]?.MaxMemoryToolCallsCapHit).toBe(true);
        expect(finalizedOutputs[0]?.DroppedCalls).toBe(2);
        expect(finalizedOutputs[1]?.MaxMemoryToolCallsCapHit).toBe(true);
        expect(finalizedOutputs[1]?.DroppedCalls).toBe(2);
        expect(statusLogs.some((m) => m.includes('Stopped at memory tool calls per-turn limit'))).toBe(true);
        expect(convMessages.some((m) => m.content.includes('[MemoryTools Cap Hit]'))).toBe(true);
    });

    it('Harness Refiner cancels positional bias via blind A/B+B/A probing and flags model-change supersession', async () => {
        const candidate = {
            ProposalType: 'Prompt Revision' as const,
            Title: 'Tighten citation prompt',
            Claim: 'Cite Canon tokens explicitly.',
            Rationale: 'Improves citation coverage.',
            TestablePrediction: 'Win rate improves >= 0.2.',
            PredictedEffect: 0.3,
            EffectMetric: 'citation_accuracy',
            ProposedPayload: { patch: 'add citation rule' },
        };

        // Positional-biased judge always picks 'A' -> MUST cancel out to 0 observed effect (Tie)!
        const biasedProbe = await EvaluateCandidateBlindProbes(
            candidate,
            [{ CaseID: 'c1', InputSummary: 'Q1' }, { CaseID: 'c2', InputSummary: 'Q2' }],
            async () => 'A',
        );
        expect(biasedProbe.CandidateWins).toBe(0);
        expect(biasedProbe.BaselineWins).toBe(0);
        expect(biasedProbe.Ties).toBe(2);
        expect(biasedProbe.ObservedEffect).toBe(0);

        // Consistent judge prefers Candidate regardless of presentation order -> ObservedEffect = 1.0
        mockSettings({ [CANON_CONTEXT_SETTING_KEYS.HarnessRefinerEnabled]: 'true' });
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    {
                        ID: 'prior-prop-1',
                        Title: 'Old prompt revision',
                        Status: 'Applied',
                        ObservedEffect: 0.4,
                        EffectMetric: 'citation_accuracy',
                        EvaluationContext: JSON.stringify({ modelFingerprint: 'model-v1' }),
                        ClaimHash: 'old-hash',
                    },
                ],
            }),
        } as unknown as RunView);

        const refiner = new CanonHarnessRefinerService();
        let judgeOrderIdx = 0;
        const runRes = await refiner.RunRefinement(
            {
                TargetAgentID: AGENT_ID,
                ProblemKey: 'citation-coverage',
                CurrentModelFingerprint: 'model-v2',
                ProbeCases: [{ CaseID: 'c1', InputSummary: 'Q1' }],
                DryRun: true,
                PromptRunnerFactory: () =>
                    ({
                        ExecutePrompt: vi.fn(async (params: AIPromptParams) => {
                            if (params.prompt?.Name === CANON_HARNESS_REFINER_PROPOSER_PROMPT_NAME) {
                                return {
                                    success: true,
                                    result: { candidates: [candidate] },
                                    promptRun: {
                                        ID: 'ref-prop-run-1',
                                        ModelID: PROPOSER_MODEL_ID,
                                        Cost: 0.01,
                                        TotalCost: 0.01,
                                        DescendantCost: null,
                                    },
                                };
                            }
                            judgeOrderIdx++;
                            const winner = judgeOrderIdx % 2 === 1 ? 'A' : 'B';
                            return {
                                success: true,
                                result: { winner, rationale: 'Better citations' },
                                promptRun: {
                                    ID: `ref-judge-run-${judgeOrderIdx}`,
                                    ModelID: JUDGE_MODEL_ID,
                                    Cost: 0.005,
                                    TotalCost: 0.005,
                                    DescendantCost: null,
                                },
                            };
                        }),
                        FlushPendingSaves: vi.fn(async () => undefined),
                    }) as unknown as AIPromptRunner,
            },
            user,
            provider,
        );

        expect(runRes.Executed).toBe(true);
        expect(runRes.ProposalsRecorded).toBe(1);
        expect(runRes.TotalCostUSD).toBe(0.02);
        expect(runRes.PromptRunIDs).toEqual(['ref-prop-run-1', 'ref-judge-run-1', 'ref-judge-run-2']);
        expect(runRes.Outcomes[0].Accepted).toBe(true);
        expect(runRes.Outcomes[0].ReVerifiedForModelChange).toBe(true);
        expect(runRes.Outcomes[0].SupersedesProposalID).toBe('prior-prop-1');
        expect(runRes.Outcomes[0].Probe?.ObservedEffect).toBe(1);
    });

    it('Slice 2 Done When: Harness Refiner stops at canon.learning.maxHarnessRefinerCostUSD and reports the cap hit', async () => {
        mockSettings({
            [CANON_CONTEXT_SETTING_KEYS.HarnessRefinerEnabled]: 'true',
            [CANON_CONTEXT_SETTING_KEYS.MaxHarnessRefinerCostUSD]: '0.05',
        });
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as RunView);

        let judgeCalls = 0;
        const refiner = new CanonHarnessRefinerService();
        const res = await refiner.RunRefinement(
            {
                TargetAgentID: AGENT_ID,
                ProblemKey: 'cost-cap-test',
                CurrentModelFingerprint: 'model-v1',
                ProbeCases: [
                    { CaseID: 'c1', InputSummary: 'Case 1' },
                    { CaseID: 'c2', InputSummary: 'Case 2' },
                    { CaseID: 'c3', InputSummary: 'Case 3' },
                ],
                DryRun: true,
                PromptRunnerFactory: () =>
                    ({
                        ExecutePrompt: vi.fn(async (params: AIPromptParams) => {
                            if (params.prompt?.Name === CANON_HARNESS_REFINER_PROPOSER_PROMPT_NAME) {
                                return {
                                    success: true,
                                    result: {
                                        candidates: [
                                            {
                                                proposalType: 'Prompt Revision',
                                                title: 'Cap candidate',
                                                claim: 'Add verification checklist.',
                                                rationale: 'Reduces errors.',
                                                testablePrediction: 'Higher pass rate.',
                                                predictedEffect: 0.3,
                                                effectMetric: 'probe_win_rate',
                                                proposedPayload: { instruction: 'verify' },
                                            },
                                        ],
                                    },
                                    promptRun: {
                                        ID: 'ref-cap-prop-1',
                                        ModelID: PROPOSER_MODEL_ID,
                                        Cost: 0.02,
                                        TotalCost: 0.02,
                                        DescendantCost: null,
                                    },
                                };
                            }
                            judgeCalls++;
                            return {
                                success: true,
                                result: { winner: judgeCalls % 2 === 1 ? 'A' : 'B', rationale: 'ok' },
                                promptRun: {
                                    ID: `ref-cap-judge-${judgeCalls}`,
                                    ModelID: JUDGE_MODEL_ID,
                                    Cost: 0.03,
                                    TotalCost: 0.03,
                                    DescendantCost: null,
                                },
                            };
                        }),
                        FlushPendingSaves: vi.fn(async () => undefined),
                    }) as unknown as AIPromptRunner,
            },
            user,
            provider,
        );

        // Proposer ($0.02) + 1st judge call ($0.03) = $0.05 >= $0.05 cap -> remaining 5 judge calls MUST NOT run!
        expect(res.Executed).toBe(true);
        expect(res.StoppedAtCostCap).toBe(true);
        expect(res.StoppedForUnknownCost).toBe(false);
        expect(res.CapsHit).toContain('maxHarnessRefinerCostUSD');
        expect(res.TotalCostUSD).toBe(0.05);
        expect(judgeCalls).toBe(1);
        expect(res.Outcomes[0].Accepted).toBe(false);
        expect(res.Outcomes[0].SkipReason).toContain('canon.learning.maxHarnessRefinerCostUSD');
    });

    it('Slice 2 Done When: Harness Refiner refuses run when judge and proposer models are the same (D33)', async () => {
        mockSettings({ [CANON_CONTEXT_SETTING_KEYS.HarnessRefinerEnabled]: 'true' });
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as RunView);

        const refiner = new CanonHarnessRefinerService();
        // 1. Pre-call refusal when explicit overrides match
        await expect(
            refiner.RunRefinement(
                {
                    TargetAgentID: AGENT_ID,
                    ProblemKey: 'd33-test',
                    CurrentModelFingerprint: 'model-v1',
                    ProbeCases: [{ CaseID: 'c1', InputSummary: 'Case 1' }],
                    ProposerModelID: PROPOSER_MODEL_ID,
                    JudgeModelID: PROPOSER_MODEL_ID,
                    DryRun: true,
                },
                user,
                provider,
            ),
        ).rejects.toThrow(/must not equal proposing ModelID.*D33/i);

        // 2. Post-call refusal if judge prompt actually executes on the same model as proposer
        await expect(
            refiner.RunRefinement(
                {
                    TargetAgentID: AGENT_ID,
                    ProblemKey: 'd33-post-test',
                    CurrentModelFingerprint: 'model-v1',
                    ProbeCases: [{ CaseID: 'c1', InputSummary: 'Case 1' }],
                    DryRun: true,
                    PromptRunnerFactory: () =>
                        ({
                            ExecutePrompt: vi.fn(async (params: AIPromptParams) => {
                                if (params.prompt?.Name === CANON_HARNESS_REFINER_PROPOSER_PROMPT_NAME) {
                                    return {
                                        success: true,
                                        result: {
                                            candidates: [
                                                {
                                                    proposalType: 'Prompt Revision',
                                                    title: 'D33 candidate',
                                                    claim: 'Claim',
                                                    rationale: 'Rationale',
                                                    proposedPayload: { instruction: 'x' },
                                                },
                                            ],
                                        },
                                        promptRun: { ID: 'd33-prop', ModelID: PROPOSER_MODEL_ID, Cost: 0.01, TotalCost: 0.01, DescendantCost: null },
                                    };
                                }
                                // Judge reports the SAME ModelID as proposer -> must be refused!
                                return {
                                    success: true,
                                    result: { winner: 'A', rationale: 'same model' },
                                    promptRun: { ID: 'd33-judge', ModelID: PROPOSER_MODEL_ID, Cost: 0.01, TotalCost: 0.01, DescendantCost: null },
                                };
                            }),
                            FlushPendingSaves: vi.fn(async () => undefined),
                        }) as unknown as AIPromptRunner,
                },
                user,
                provider,
            ),
        ).rejects.toThrow(/must not equal proposing ModelID.*D33/i);
    });

    it('Slice 2: failed RunView reads fail cleanly in MemoryToolManager and CanonHarnessRefinerService', async () => {
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: false, ErrorMessage: 'db offline', Results: [] }),
        } as unknown as RunView);

        const mgr = new MemoryToolManager();
        mgr.Initialize({ Enabled: true, AgentID: AGENT_ID, ContextUser: user, Provider: provider });
        const searchFail = await mgr.ExecuteSingleToolCall({ tool: 'searchMemory', input: { query: 'arr' } });
        expect(searchFail.result.success).toBe(false);
        expect(searchFail.result.errorMessage).toContain('db offline');

        mockSettings({ [CANON_CONTEXT_SETTING_KEYS.HarnessRefinerEnabled]: 'true' });
        const refiner = new CanonHarnessRefinerService();
        await expect(
            refiner.RunRefinement(
                { TargetAgentID: AGENT_ID, ProblemKey: 'fail-read', CurrentModelFingerprint: 'v1', DryRun: true },
                user,
                provider,
            ),
        ).rejects.toThrow(/db offline/);
    });

    it('Slice 2: ExecuteActionWithMiddlewareHooks builds a real RunActionParams on block and pushes D46 policy once per action per run', async () => {
        // 1. Blocked hook returns a real RunActionParams instance (no `as unknown as` cast)
        class BlockingHook extends BaseAgentMiddlewareHook {
            public readonly Name = 'TestBlockingHook';
            public override BeforeAction() {
                return { Blocked: true, BlockReason: 'Denied in test' };
            }
        }
        const actionEntity = { ID: ACTION_ID, Name: 'Refund Customer' } as MJActionEntityExtended;
        const blockedRes = await ExecuteActionWithMiddlewareHooks({
            Action: { name: 'Refund Customer', params: {} },
            ActionEntity: actionEntity,
            Params: { contextUser: user, provider, conversationMessages: [] } as unknown as ExecuteAgentParams,
            ContextUser: user,
            Provider: provider,
            ExtraHooks: [new BlockingHook()],
            BaseActionContext: {},
            Execute: vi.fn(),
        });
        expect(blockedRes.Success).toBe(false);
        expect(blockedRes.RunParams).toBeInstanceOf(RunActionParams);
        expect(blockedRes.RunParams.Action).toBe(actionEntity);

        // 2. D46 governing policy pushed ONCE per action per run across repeated calls, while metadata is always merged
        mockSettings({ [CANON_CONTEXT_SETTING_KEYS.GoverningPoliciesBeforeActionEnabled]: 'true' });
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Graph Edges') {
                    return { Success: true, Results: [{ ID: 'e1', GraphID: GRAPH_ID, SourceRecordID: POLICY_VISIBLE_ID }] };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: POLICY_VISIBLE_ID,
                                GraphID: GRAPH_ID,
                                Name: 'Refund Cap Policy',
                                ConceptType: 'Policy',
                                Description: 'Refunds over $500 require manager sign-off.',
                                Specification: null,
                                Status: 'Approved',
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        vi.mocked(ResolveVisibility).mockImplementation(async (refs, _principals, opts) => {
            const map = new Map<string, VisibilityDecision>();
            for (const r of refs) {
                map.set(FormatVisibilityNodeKey({ EntityName: r.EntityName, RecordID: r.RecordID }, opts?.Provider), {
                    EntityName: r.EntityName,
                    RecordID: r.RecordID,
                    Outcome: 'Allowed',
                    Reason: 'Allowed',
                } as VisibilityDecision);
            }
            return map;
        });

        const runParams = {
            contextUser: user,
            provider,
            conversationMessages: [] as Array<{ role: string; content: string }>,
        } as unknown as ExecuteAgentParams;
        const d46Hook = new CanonD46GoverningPolicyHook();
        const seenContexts: Array<Record<string, unknown>> = [];

        for (let call = 0; call < 2; call++) {
            await ExecuteActionWithMiddlewareHooks({
                Action: { name: 'Refund Customer', params: {} },
                ActionEntity: actionEntity,
                Params: runParams,
                ContextUser: user,
                Provider: provider,
                ExtraHooks: [d46Hook],
                BaseActionContext: { baseKey: true },
                Execute: async (mergedCtx) => {
                    seenContexts.push(mergedCtx);
                    return { Success: true, Message: 'ok', Params: [], RunParams: new RunActionParams() };
                },
            });
        }

        // Policy system message pushed ONLY ONCE for this action in this run!
        const policyMessages = runParams.conversationMessages!.filter(
            (m) => m.role === 'system' && String(m.content).includes('Refund Cap Policy'),
        );
        expect(policyMessages).toHaveLength(1);
        // Metadata still passed to Execute on BOTH invocations
        expect(seenContexts).toHaveLength(2);
        expect((seenContexts[0][D46_GOVERNING_POLICIES_CONTEXT_KEY] as unknown[]).length).toBe(1);
        expect((seenContexts[1][D46_GOVERNING_POLICIES_CONTEXT_KEY] as unknown[]).length).toBe(1);

        // A NEW runParams receives the policy message once for its own run
        const secondRunParams = {
            contextUser: user,
            provider,
            conversationMessages: [] as Array<{ role: string; content: string }>,
        } as unknown as ExecuteAgentParams;
        await ExecuteActionWithMiddlewareHooks({
            Action: { name: 'Refund Customer', params: {} },
            ActionEntity: actionEntity,
            Params: secondRunParams,
            ContextUser: user,
            Provider: provider,
            ExtraHooks: [d46Hook],
            BaseActionContext: {},
            Execute: async () => ({ Success: true, Message: 'ok', Params: [], RunParams: new RunActionParams() }),
        });
        expect(secondRunParams.conversationMessages).toHaveLength(1);
    });

    it('CanonVerificationRouter enforces monotonic trust ceiling and routes Hybrid replay + read-only Query Check', async () => {
        expect(EnforceMonotonicSourceTrustCeiling(undefined, []).EffectiveCeiling).toBe('Untrusted External');
        expect(EnforceMonotonicSourceTrustCeiling(undefined, []).MaxAllowedStatus).toBe('Provisional');
        expect(
            EnforceMonotonicSourceTrustCeiling('Approved Canon', [{ TrustTier: 'Untrusted External' }]).MaxAllowedStatus,
        ).toBe('Provisional');
        expect(SelectDefaultVerificationMethod('Prompt Revision')).toBe('Counterfactual Replay');

        vi.mocked(RunQuery).mockImplementation(function MockRunQuery() {
            return { RunQuery: vi.fn().mockResolvedValue({ Success: true, Results: [{ cnt: 5 }] }) } as unknown as RunQuery;
        });

        const router = new CanonVerificationRouter();
        const res = await router.Verify(
            {
                ProposalType: 'Create Canon Concept',
                Method: 'Hybrid',
                SourceTrustCeiling: 'Approved Canon',
                Sources: [{ Kind: 'Note', NoteID: 'n1', Role: 'Supporting Note', TrustTier: 'Untrusted External' }],
                QueryCheck: { QueryID: 'q-check-1', ExpectPredicate: (rows) => rows.length === 1 },
                ReplayRunner: async () => ({
                    TrialsCount: 4,
                    WinsCount: 3,
                    LossesCount: 0,
                    WinDelta: 0.75,
                    EvidenceSummary: '3/4 wins',
                }),
            },
            user,
            provider,
        );

        expect(res.Passed).toBe(true);
        expect(res.QueryCheckPassed).toBe(true);
        expect(res.ReplayWinDelta).toBe(0.75);
        // Even though verification PASSED, Untrusted External ceiling caps MaxAllowedStatus at Provisional!
        expect(res.MaxAllowedStatus).toBe('Provisional');
        expect(res.TrustCeiling.CanRiseAboveProvisional).toBe(false);
    });

    it('ADV-1: D46 hook includes caller in principals when audienceReaders are present (excludes policy hidden from caller)', async () => {
        mockSettings({ [CANON_CONTEXT_SETTING_KEYS.GoverningPoliciesBeforeActionEnabled]: 'true' });
        const audienceReader = { ID: 'user-2', Name: 'Teammate' } as UserInfo;
        const canUseSpy = vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);

        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Graph Edges') {
                    return {
                        Success: true,
                        Results: [{ ID: 'e-adv1', GraphID: GRAPH_ID, SourceRecordID: POLICY_HIDDEN_ID }],
                    };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: POLICY_HIDDEN_ID,
                                GraphID: GRAPH_ID,
                                Name: 'Caller Hidden Policy',
                                ConceptType: 'Policy',
                                Description: 'Hidden from caller, visible to teammate',
                                Specification: 'Secret spec',
                                Status: 'Approved',
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        let seenPrincipalIds: string[] = [];
        vi.mocked(ResolveVisibility).mockImplementation(async (refs, principals, opts) => {
            seenPrincipalIds = principals.map((p) => p.ID);
            const map = new Map<string, VisibilityDecision>();
            for (const r of refs) {
                // Hidden if caller is in principals; allowed if only teammate was checked
                const includesCaller = seenPrincipalIds.includes(user.ID);
                map.set(FormatVisibilityNodeKey({ EntityName: r.EntityName, RecordID: r.RecordID }, opts?.Provider), {
                    EntityName: r.EntityName,
                    RecordID: r.RecordID,
                    Outcome: includesCaller ? 'Hidden' : 'Allowed',
                    Reason: includesCaller ? 'DeniedForCaller' : 'Allowed',
                } as VisibilityDecision);
            }
            return map;
        });

        const hook = new CanonD46GoverningPolicyHook();
        const res = await hook.BeforeAction({
            Action: { name: 'Send Email', params: {} },
            ActionEntity: { ID: ACTION_ID, Name: 'Send Email' } as MJActionEntityExtended,
            Params: { contextUser: user, provider } as never,
            ContextUser: user,
            Provider: provider,
            AudienceReaders: [audienceReader],
            ActionContext: {},
        });

        expect(seenPrincipalIds).toEqual([user.ID, audienceReader.ID]);
        expect(canUseSpy).toHaveBeenCalledWith(user, GRAPH_ID, provider);
        expect(canUseSpy).toHaveBeenCalledWith(audienceReader, GRAPH_ID, provider);
        expect(res).toBeUndefined();
    });

    it('ADV-2: MemoryToolManager enforces two-person shared-room UserID IS NULL, caller+audience principals, and note scope', async () => {
        const teammate = { ID: 'user-teammate', Name: 'Teammate' } as UserInfo;
        const capturedNoteFilters: string[] = [];
        const capturedPrincipals: string[][] = [];

        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: AI Agent Notes') {
                    capturedNoteFilters.push(params.ExtraFilter ?? '');
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'note-global',
                                Type: 'Context',
                                Status: 'Active',
                                IsCanonical: true,
                                Note: 'Shared billing guidance',
                                AgentID: AGENT_ID,
                                UserID: null,
                                CompanyID: null,
                                PrimaryScopeEntityID: null,
                                PrimaryScopeRecordID: null,
                                SecondaryScopes: null,
                            },
                            {
                                ID: 'note-org-a',
                                Type: 'Context',
                                Status: 'Active',
                                IsCanonical: false,
                                Note: 'Org A billing guidance',
                                AgentID: AGENT_ID,
                                UserID: null,
                                CompanyID: null,
                                PrimaryScopeEntityID: 'ent-org',
                                PrimaryScopeRecordID: '11111111-1111-4111-8111-111111111111',
                                SecondaryScopes: null,
                            },
                            {
                                ID: 'note-org-b',
                                Type: 'Context',
                                Status: 'Active',
                                IsCanonical: false,
                                Note: 'Org B billing guidance (wrong tenant!)',
                                AgentID: AGENT_ID,
                                UserID: null,
                                CompanyID: null,
                                PrimaryScopeEntityID: 'ent-org',
                                PrimaryScopeRecordID: '22222222-2222-4222-8222-222222222222',
                                SecondaryScopes: null,
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        vi.mocked(ResolveVisibility).mockImplementation(async (refs, principals, opts) => {
            capturedPrincipals.push(principals.map((p) => p.ID));
            const map = new Map<string, VisibilityDecision>();
            for (const r of refs) {
                map.set(FormatVisibilityNodeKey({ EntityName: r.EntityName, RecordID: r.RecordID }, opts?.Provider), {
                    EntityName: r.EntityName,
                    RecordID: r.RecordID,
                    Outcome: 'Allowed',
                    Reason: 'Allowed',
                } as VisibilityDecision);
            }
            return map;
        });

        const mgr = new MemoryToolManager();
        mgr.Initialize({
            Enabled: true,
            AgentID: AGENT_ID,
            ContextUser: user,
            Provider: provider,
            AudienceReaders: [teammate], // 2-person room: audienceReaders excludes caller -> length 1!
            UserID: user.ID,
            PrimaryScopeEntityID: 'ent-org',
            PrimaryScopeRecordID: '11111111-1111-4111-8111-111111111111',
        });

        const execRes = await mgr.ExecuteSingleToolCall({
            tool: 'searchMemory',
            input: { query: 'billing' },
        });
        expect(execRes.result.success).toBe(true);
        // Must enforce [UserID] IS NULL in a 2-person room (never leak caller's private notes)
        expect(capturedNoteFilters[0]).toContain('[UserID] IS NULL');
        expect(capturedNoteFilters[0]).not.toContain(user.ID);
        // Must pass BOTH caller and teammate into ResolveVisibility
        expect(capturedPrincipals[0]).toEqual([user.ID, teammate.ID]);
        // Must include global + Org A notes and EXCLUDE Org B note!
        const data = execRes.result.data as { Notes: Array<{ NoteID: string }> };
        expect(data.Notes.map((n) => n.NoteID)).toEqual(['note-global', 'note-org-a']);
    });

    it('ADV-5: Harness Refiner skips previously rejected candidate using ledger-exact ClaimHash before invoking BlindJudge', async () => {
        mockSettings({ [CANON_CONTEXT_SETTING_KEYS.HarnessRefinerEnabled]: 'true' });
        const problemKey = 'citation-coverage';
        const claim = 'Cite Canon tokens explicitly.';
        const ledgerHash = await ComputeCanonProposalClaimHash('Prompt Revision', null, `${problemKey}|${claim}`, {
            TargetAgentID: AGENT_ID,
        });

        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    {
                        ID: 'rejected-prop-1',
                        Title: 'Tighten citation prompt',
                        Status: 'Rejected',
                        ObservedEffect: null,
                        EffectMetric: 'citation_accuracy',
                        EvaluationContext: JSON.stringify({ modelFingerprint: 'model-v1' }),
                        ClaimHash: ledgerHash,
                    },
                ],
            }),
        } as unknown as RunView);

        const judgeSpy = vi.fn();
        const refiner = new CanonHarnessRefinerService();
        const res = await refiner.RunRefinement(
            {
                TargetAgentID: AGENT_ID,
                ProblemKey: problemKey,
                CurrentModelFingerprint: 'model-v1',
                ProbeCases: [{ CaseID: 'c1', InputSummary: 'Q1' }],
                DryRun: true,
                PromptRunnerFactory: () =>
                    ({
                        ExecutePrompt: vi.fn(async (params: AIPromptParams) => {
                            if (params.prompt?.Name === CANON_HARNESS_REFINER_PROPOSER_PROMPT_NAME) {
                                return {
                                    success: true,
                                    result: {
                                        candidates: [
                                            {
                                                proposalType: 'Prompt Revision',
                                                title: 'Tighten citation prompt',
                                                claim: claim,
                                                rationale: 'Improves citations',
                                                testablePrediction: 'Win delta >= 0.2',
                                                predictedEffect: 0.3,
                                                effectMetric: 'citation_accuracy',
                                                proposedPayload: { patch: 'rule' },
                                            },
                                        ],
                                    },
                                    promptRun: {
                                        ID: 'adv5-prop-run',
                                        ModelID: PROPOSER_MODEL_ID,
                                        Cost: 0.01,
                                        TotalCost: 0.01,
                                        DescendantCost: null,
                                    },
                                };
                            }
                            judgeSpy();
                            return {
                                success: true,
                                result: { winner: 'A', rationale: 'unused' },
                                promptRun: { ID: 'adv5-judge-run', ModelID: JUDGE_MODEL_ID, Cost: 0.01, TotalCost: 0.01, DescendantCost: null },
                            };
                        }),
                        FlushPendingSaves: vi.fn(async () => undefined),
                    }) as unknown as AIPromptRunner,
            },
            user,
            provider,
        );

        expect(res.Executed).toBe(true);
        expect(res.ProposalsRecorded).toBe(0);
        expect(res.Outcomes[0].Accepted).toBe(false);
        expect(res.Outcomes[0].SkipReason).toContain('previously rejected');
        expect(judgeSpy).not.toHaveBeenCalled();
    });

    it('fails closed on cross-user UserID, invalid MaxCostUSD <= 0, and null/empty Stage 1 proposingModelId (D33)', async () => {
        mockLearningPrompts();
        const nonAdminUser = {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'StandardUser',
            Type: 'User',
            UserRoles: [{ Role: 'Developer' }],
        } as unknown as UserInfo;

        mockSettings({
            [CANON_CONTEXT_SETTING_KEYS.DreamingEnabled]: 'true',
            [CANON_CONTEXT_SETTING_KEYS.HarnessRefinerEnabled]: 'true',
        });

        const dreaming = new CanonDreamingCycleService();
        // 1. Cross-user UserID refused for non-Owner/non-Admin caller
        await expect(
            dreaming.RunCycle(
                {
                    AgentID: AGENT_ID,
                    UserID: '99999999-9999-4999-8999-999999999999',
                    Samples: [],
                    DryRun: true,
                },
                nonAdminUser,
                provider,
            ),
        ).rejects.toThrow(/cannot specify cross-user UserID/i);

        // 2. Explicit MaxCostUSD === 0 performs a clean $0 ZERO_COST_CAP skip; negative MaxCostUSD throws INVALID_CONFIGURATION
        const zeroCapRes = await dreaming.RunCycle(
            {
                AgentID: AGENT_ID,
                MaxCostUSD: 0,
                Samples: [],
                DryRun: true,
            },
            user,
            provider,
        );
        expect(zeroCapRes.Executed).toBe(false);
        expect(zeroCapRes.SkippedCode).toBe('ZERO_COST_CAP');
        expect(zeroCapRes.StoppedAtCostCap).toBe(true);

        await expect(
            dreaming.RunCycle(
                {
                    AgentID: AGENT_ID,
                    MaxCostUSD: -1,
                    Samples: [],
                    DryRun: true,
                },
                user,
                provider,
            ),
        ).rejects.toThrow(/MaxCostUSD must be a finite non-negative number/i);

        // 3. D33 fail-closed when Stage 1 finishes with null/empty proposingModelId
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(TEST_SYSTEM_USER);
        const NULL_N1 = '42000000-0000-4000-8000-000000000001';
        const NULL_N2 = '42000000-0000-4000-8000-000000000002';
        const nullModelProv = makeHumanNoteProvenanceRunView({
            [NULL_N1]: TEST_HUMAN_CLAIRE_ID,
            [NULL_N2]: TEST_HUMAN_HENRI_ID,
        });
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue(
            wrapRunViewMock(async (p) => nullModelProv(p.EntityName, p.ExtraFilter) ?? { Success: true, TotalRowCount: 0, Results: [] }),
        );
        const nullProposerRunner = (): AIPromptRunner =>
            ({
                ExecutePrompt: vi.fn(async () => ({
                    success: true,
                    result: {
                        candidates: [
                            {
                                proposalType: 'Create Note',
                                title: 'Unknown model proposal',
                                claim: 'Claim with unknown proposing model',
                                rationale: 'Test',
                                problemKey: 'dream:unknown-model',
                                proposedPayload: { note: 'x' },
                            },
                        ],
                    },
                    promptRun: {
                        ID: 'dream-null-model-run',
                        ModelID: null,
                        Cost: 0.01,
                        TotalCost: 0.01,
                        DescendantCost: null,
                    },
                })),
                FlushPendingSaves: vi.fn(async () => undefined),
            }) as unknown as AIPromptRunner;

        await expect(
            dreaming.RunCycle(
                {
                    AgentID: AGENT_ID,
                    Samples: [
                        {
                            Key: 's-null-model',
                            SamplerStrategy: 'Distant Note Pair',
                            Summary: 'Sample',
                            Sources: [
                                { Kind: 'Note', NoteID: NULL_N1, TrustTier: 'Verified Active' },
                                { Kind: 'Note', NoteID: NULL_N2, TrustTier: 'Verified Active' },
                            ],
                        },
                    ],
                    DryRun: true,
                    PromptRunnerFactory: nullProposerRunner,
                },
                user,
                provider,
            ),
        ).rejects.toThrow(/proposing ModelID is unknown\/empty.*D33/i);

        // 4. Harness refiner also rejects MaxCostUSD <= 0 and cross-user RequestForUserID for non-admins
        const refiner = new CanonHarnessRefinerService();
        await expect(
            refiner.RunRefinement(
                {
                    TargetAgentID: AGENT_ID,
                    ProblemKey: 'p-cap',
                    CurrentModelFingerprint: 'm1',
                    MaxCostUSD: -1,
                    DryRun: true,
                },
                user,
                provider,
            ),
        ).rejects.toThrow(/MaxCostUSD must be a finite positive number/i);

        await expect(
            refiner.RunRefinement(
                {
                    TargetAgentID: AGENT_ID,
                    ProblemKey: 'p-cross-user',
                    CurrentModelFingerprint: 'm1',
                    RequestForUserID: '99999999-9999-4999-8999-999999999999',
                    DryRun: true,
                },
                nonAdminUser,
                provider,
            ),
        ).rejects.toThrow(/cannot specify cross-user RequestForUserID/i);
    });

    it('C2 hardening (M1/R2-M1, H3/R2-L4, R2-H1, R2-H3, R2-H4, H5/H6, H7): config fail-safe, credentialed model readiness, fingerprint dedupe, tenant isolation, and abort', async () => {
        const { ResolveCanonContextConfig } = await import('../canon/CanonContextConfig');
        // 1. M1 / R2-M1: Settings load failure fails safe (DreamingEnabled=false, MaxDreamCycleCostUSD=0)
        //    and non-boolean/off/0 values disable dreaming; MaxDreamCycleCostUSD=0 is honored.
        vi.spyOn(ApplicationSettingEngine, 'GetProviderInstance').mockReturnValueOnce({
            Loaded: false,
            Config: async () => {
                throw new Error('simulated settings outage');
            },
            GetSetting: () => undefined,
        } as unknown as ApplicationSettingEngine);
        const failedCfg = await ResolveCanonContextConfig(user, {
            Entities: [],
            EntityByName: () => ({ ID: 'ent-app-settings', Name: 'MJ: Application Settings' }),
        } as unknown as IMetadataProvider);
        expect(failedCfg.DreamingEnabled).toBe(false);
        expect(failedCfg.MaxDreamCycleCostUSD).toBe(0);

        for (const offValue of ['false', '0', 'off', 'disabled', 'garbage-value']) {
            vi.spyOn(ApplicationSettingEngine, 'GetProviderInstance').mockReturnValueOnce({
                Loaded: true,
                Config: async () => undefined,
                GetSetting: (name: string) =>
                    name === CANON_CONTEXT_SETTING_KEYS.DreamingEnabled
                        ? offValue
                        : name === CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD
                          ? '0'
                          : undefined,
            } as unknown as ApplicationSettingEngine);
            const cfg = await ResolveCanonContextConfig(user, {
                Entities: [],
                EntityByName: () => ({ ID: 'ent-app-settings', Name: 'MJ: Application Settings' }),
            } as unknown as IMetadataProvider);
            expect(cfg.DreamingEnabled).toBe(false);
            expect(cfg.MaxDreamCycleCostUSD).toBe(0);
        }

        // 2. H3 / R2-L4: HasSufficientDistinctLearningModels refuses empty/throwing PreviewModelSelection,
        //    uncredentialed explicit falsifier, and single-model primary proposer pools.
        const MODEL_A = 'model-a-h3';
        const MODEL_B = 'model-b-h3';
        const synthPromptId = 'p-synth-h3';
        const falsPromptId = 'p-fals-h3';
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            Config: async () => undefined,
            Prompts: [
                { ID: synthPromptId, Name: CANON_DREAMING_SYNTHESIZER_PROMPT_NAME, Status: 'Active' },
                { ID: falsPromptId, Name: CANON_DREAMING_FALSIFIER_PROMPT_NAME, Status: 'Active' },
            ],
            PromptModels: [
                { PromptID: synthPromptId, ModelID: MODEL_A, Status: 'Active', Priority: 1 },
                { PromptID: synthPromptId, ModelID: MODEL_B, Status: 'Active', Priority: 2 },
                { PromptID: falsPromptId, ModelID: MODEL_A, Status: 'Active', Priority: 1 },
                { PromptID: falsPromptId, ModelID: MODEL_B, Status: 'Active', Priority: 2 },
            ],
            ModelTypes: [{ ID: 'mt-llm', Name: 'LLM' }],
            Models: [
                { ID: MODEL_A, AIModelTypeID: 'mt-llm', IsActive: true },
                { ID: MODEL_B, AIModelTypeID: 'mt-llm', IsActive: true },
            ],
            ModelVendors: [],
            Vendors: [],
            Configurations: [],
        } as unknown as AIEngine);

        const synthPrompt = {
            ID: synthPromptId,
            Name: CANON_DREAMING_SYNTHESIZER_PROMPT_NAME,
            Status: 'Active',
        } as unknown as MJAIPromptEntityExtended;
        const falsPrompt = {
            ID: falsPromptId,
            Name: CANON_DREAMING_FALSIFIER_PROMPT_NAME,
            Status: 'Active',
        } as unknown as MJAIPromptEntityExtended;

        const { HasSufficientDistinctLearningModels } = await import('../learning/CanonLearningPromptUtils');
        // Empty preview => false (must NOT fall back to uncredentialed PromptModels!)
        const emptyPreview = HasSufficientDistinctLearningModels({
            SynthesizerPrompt: synthPrompt,
            FalsifierPrompt: falsPrompt,
            RequireDistinctPair: true,
            Runner: { PreviewModelSelection: vi.fn(() => []) } as unknown as AIPromptRunner,
        });
        expect(emptyPreview).toBe(false);

        // Throwing preview => false
        const throwingPreview = HasSufficientDistinctLearningModels({
            SynthesizerPrompt: synthPrompt,
            FalsifierPrompt: falsPrompt,
            RequireDistinctPair: true,
            Runner: {
                PreviewModelSelection: vi.fn(() => {
                    throw new Error('credential store offline');
                }),
            } as unknown as AIPromptRunner,
        });
        expect(throwingPreview).toBe(false);

        // Explicit uncredentialed falsifier => false
        const badExplicitFalsifier = HasSufficientDistinctLearningModels({
            SynthesizerPrompt: synthPrompt,
            FalsifierPrompt: falsPrompt,
            RequireDistinctPair: true,
            ExplicitProposerModelID: MODEL_A,
            ExplicitFalsifierModelID: MODEL_B,
            Runner: {
                PreviewModelSelection: vi.fn(() => [
                    { ModelID: MODEL_A, HasCredentials: true },
                    { ModelID: MODEL_B, HasCredentials: false },
                ]),
            } as unknown as AIPromptRunner,
        });
        expect(badExplicitFalsifier).toBe(false);

        // Primary proposer (MODEL_A) has NO distinct credentialed falsifier (only MODEL_A credentialed on falsifier) => false
        const noDistinctForPrimary = HasSufficientDistinctLearningModels({
            SynthesizerPrompt: synthPrompt,
            FalsifierPrompt: falsPrompt,
            RequireDistinctPair: true,
            Runner: {
                PreviewModelSelection: vi.fn((prompt: { ID: string }) =>
                    prompt.ID === synthPromptId
                        ? [
                              { ModelID: MODEL_A, HasCredentials: true },
                              { ModelID: MODEL_B, HasCredentials: true },
                          ]
                        : [{ ModelID: MODEL_A, HasCredentials: true }],
                ),
            } as unknown as AIPromptRunner,
        });
        expect(noDistinctForPrimary).toBe(false);

        // 3. R2-H1 + R2-H4 + H6: Content fingerprint skips unchanged notes even after Memory Manager
        //    bumps __mj_UpdatedAt; tenant scoping filters CompanyID + PrimaryScopeEntityID IS NULL +
        //    failed-run UserID; failed watermark query throws fail-closed!
        const { ComputeDreamingSampleFingerprint } = await import('../learning/CanonDreamingCycleService');
        const notesBefore = [
            { ID: '43000000-0000-4000-8000-000000000001', Type: 'Preference', Status: 'Active', Note: 'ICF Comté requires 12 months.' },
            { ID: '43000000-0000-4000-8000-000000000002', Type: 'Constraint', Status: 'Active', Note: 'ICF Brie requires 28 days.' },
        ];
        const fp = ComputeDreamingSampleFingerprint(notesBefore, []);
        expect(fp).toHaveLength(16);
        expect(ComputeDreamingSampleFingerprint([...notesBefore].reverse(), [])).toBe(fp);

        vi.spyOn(ApplicationSettingEngine, 'GetProviderInstance').mockReturnValue({
            Loaded: true,
            Config: async () => undefined,
            GetSetting: (name: string) =>
                name === CANON_CONTEXT_SETTING_KEYS.DreamingEnabled
                    ? 'true'
                    : name === CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD
                      ? '1.0'
                      : undefined,
        } as unknown as ApplicationSettingEngine);

        const capturedFilters: Array<{ EntityName: string; ExtraFilter?: string }> = [];
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(TEST_SYSTEM_USER);
        const fpProvenance = makeHumanNoteProvenanceRunView({
            '43000000-0000-4000-8000-000000000001': TEST_HUMAN_CLAIRE_ID,
            '43000000-0000-4000-8000-000000000002': TEST_HUMAN_HENRI_ID,
        });
        const fingerprintProvider = {
            Entities: [],
            EntityByName: (name: string) =>
                [
                    'MJ: Application Settings',
                    'MJ: AI Agent Learning Cycle Proposals',
                    'MJ: AI Agent Notes',
                    'MJ: Record Changes',
                    'MJ: Users',
                ].includes(name)
                    ? { ID: `ent-${name}`, Name: name }
                    : undefined,
            RunView: async (params: { EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }) =>
                activeProviderRunViewHandler
                    ? activeProviderRunViewHandler(params)
                    : { Success: true, TotalRowCount: 0, Results: [] },
            RunViews: async (list: Array<{ EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }>) =>
                Promise.all(
                    list.map((item) =>
                        activeProviderRunViewHandler
                            ? activeProviderRunViewHandler(item)
                            : Promise.resolve({ Success: true, TotalRowCount: 0, Results: [] }),
                    ),
                ),
            GetEntityObject: vi.fn(async () => ({
                ID: 'cyc-fp-1',
                Status: 'In-Progress',
                AgentSummary: null,
                NewRecord: vi.fn(),
                Save: vi.fn(async () => true),
                LatestResult: { CompleteMessage: '' },
            })),
        } as unknown as IMetadataProvider;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(
            wrapRunViewMock(async (params) => {
                capturedFilters.push({ EntityName: params.EntityName, ExtraFilter: params.ExtraFilter });
                const prov = fpProvenance(params.EntityName, params.ExtraFilter);
                if (prov) return prov;
                if (params.EntityName === 'MJ: AI Agent Learning Cycles') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'cyc-prev',
                                StartedAt: new Date(Date.now() - 86_400_000),
                                Status: 'Complete',
                                AgentSummary: `Processed 1 sample(s). [fp:${fp}|capped:0|partial:0|custom:0]`,
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: AI Agent Notes') {
                    // Simulate Memory Manager score-decay save bumping __mj_UpdatedAt AFTER previous cycle!
                    return {
                        Success: true,
                        Results: notesBefore.map((n) => ({
                            ...n,
                            __mj_UpdatedAt: new Date(),
                        })),
                    };
                }
                return { Success: true, Results: [] };
            }),
        );

        const dreaming = new CanonDreamingCycleService();
        const promptCalls = vi.fn();
        const readyRunnerFactory = () =>
            ({
                PreviewModelSelection: vi.fn(() => [
                    { ModelID: MODEL_A, HasCredentials: true },
                    { ModelID: MODEL_B, HasCredentials: true },
                ]),
                ExecutePrompt: promptCalls,
            }) as unknown as AIPromptRunner;

        const fpSkipRes = await dreaming.RunCycle(
            {
                AgentID: AGENT_ID,
                CompanyID: 'comp-icf-1',
                DryRun: false,
                PromptRunnerFactory: readyRunnerFactory,
            },
            user,
            fingerprintProvider,
        );
        expect(fpSkipRes.Executed).toBe(false);
        expect(fpSkipRes.SkippedCode).toBe('NO_NEW_ACTIVITY');
        expect(promptCalls).not.toHaveBeenCalled();

        // Verify R2-H4 tenant scoping clauses on sampled notes!
        const noteQuery = capturedFilters.find((f) => f.EntityName === 'MJ: AI Agent Notes');
        expect(noteQuery?.ExtraFilter).toContain("[CompanyID] = 'comp-icf-1'");
        expect(noteQuery?.ExtraFilter).toContain('[PrimaryScopeEntityID] IS NULL');

        // User-scoped call enforces [UserID] on failed runs and ([UserID] = ... OR [UserID] IS NULL) on notes!
        capturedFilters.length = 0;
        const userScopedRunnerFactory = () =>
            ({
                PreviewModelSelection: vi.fn(() => [
                    { ModelID: MODEL_A, HasCredentials: true },
                    { ModelID: MODEL_B, HasCredentials: true },
                ]),
                ExecutePrompt: vi.fn(async () => ({
                    success: true,
                    result: { candidates: [] },
                    modelInfo: { modelId: MODEL_A },
                    promptRun: { ID: 'pr-scoped', ModelID: MODEL_A, TotalCost: 0.001 },
                })),
            }) as unknown as AIPromptRunner;
        await dreaming.RunCycle(
            {
                AgentID: AGENT_ID,
                CompanyID: 'comp-icf-1',
                UserID: user.ID,
                DryRun: true,
                PromptRunnerFactory: userScopedRunnerFactory,
            },
            user,
            fingerprintProvider,
        );
        const failedRunQuery = capturedFilters.find((f) => f.EntityName === 'MJ: AI Agent Runs');
        expect(failedRunQuery?.ExtraFilter).toContain(`[UserID] = '${user.ID}'`);
        const userNoteQuery = capturedFilters.find((f) => f.EntityName === 'MJ: AI Agent Notes');
        expect(userNoteQuery?.ExtraFilter).toContain(`[UserID] = '${user.ID}'`);

        // Unscoped call MUST enforce [CompanyID] IS NULL AND [PrimaryScopeEntityID] IS NULL
        capturedFilters.length = 0;
        await dreaming.RunCycle(
            { AgentID: AGENT_ID, DryRun: false, PromptRunnerFactory: readyRunnerFactory },
            user,
            fingerprintProvider,
        );
        const unscopedNoteQuery = capturedFilters.find((f) => f.EntityName === 'MJ: AI Agent Notes');
        expect(unscopedNoteQuery?.ExtraFilter).toContain('[CompanyID] IS NULL');
        expect(unscopedNoteQuery?.ExtraFilter).toContain('[PrimaryScopeEntityID] IS NULL');

        // H6: Failed watermark query throws fail-closed instead of executing paid calls
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: AI Agent Learning Cycles') {
                    return { Success: false, ErrorMessage: 'watermark query timeout', Results: [] };
                }
                return { Success: true, Results: notesBefore };
            }),
        } as unknown as RunView);
        await expect(
            dreaming.RunCycle(
                { AgentID: AGENT_ID, DryRun: false, PromptRunnerFactory: readyRunnerFactory },
                user,
                fingerprintProvider,
            ),
        ).rejects.toThrow(/watermark query timeout/i);
        expect(promptCalls).not.toHaveBeenCalled();

        // 4. R2-H3: Unpersistable 'Revise Concept' / 'Create Graph Edge' rejected by synthesizer parser
        const { NormalizeDreamingSynthesizerCandidates } = await import('../learning/CanonDreamingCycleTypes');
        const normalized = NormalizeDreamingSynthesizerCandidates(
            {
                candidates: [
                    {
                        proposalType: 'Revise Concept',
                        title: 'Should be dropped',
                        claim: 'Graph-only type',
                        rationale: 'Not persistable without GraphID',
                        problemKey: 'dream:drop-1',
                        proposedPayload: {},
                    },
                    {
                        proposalType: 'Create Note',
                        title: 'Valid note proposal',
                        claim: 'Persistable note claim',
                        rationale: 'Backed by note pair',
                        problemKey: 'dream:keep-1',
                        proposedPayload: { note: 'Keep me' },
                    },
                ],
            },
            'sample-r2-h3',
        );
        expect(normalized).toHaveLength(1);
        expect(normalized[0].ProposalType).toBe('Create Note');
    });

    it('Round 2 hardening (Astra H2/H4/H5/H7/M10, Opus H2/H3/H4/M1/M3/M4/M7): non-throwing Loaded=false, multi-cycle sample convergence, failed-run isolation, opaque keys, failed-prompt spend accounting, and malformed JSON resilience', async () => {
        const { ResolveCanonContextConfig } = await import('../canon/CanonContextConfig');
        const { NormalizeDreamingSynthesizerCandidates } = await import('../learning/CanonDreamingCycleTypes');

        // 1. Astra H5 / Opus M3: non-throwing ApplicationSettingEngine.Config() with Loaded=false fails safe!
        vi.spyOn(ApplicationSettingEngine, 'GetProviderInstance').mockReturnValueOnce({
            Loaded: false,
            Config: vi.fn().mockResolvedValue(undefined),
            GetSetting: vi.fn(() => 'true'),
        } as unknown as ApplicationSettingEngine);
        const nonThrowingOutageCfg = await ResolveCanonContextConfig(user, {
            Entities: [],
            EntityByName: () => ({ ID: 'ent-app-settings', Name: 'MJ: Application Settings' }),
        } as unknown as IMetadataProvider);
        expect(nonThrowingOutageCfg.DreamingEnabled).toBe(false);
        expect(nonThrowingOutageCfg.MaxDreamCycleCostUSD).toBe(0);
        expect(nonThrowingOutageCfg.HarnessRefinerEnabled).toBe(false);
        expect(nonThrowingOutageCfg.GoverningPoliciesBeforeActionEnabled).toBe(false);

        // 2. Astra H2 / Opus H3: BuildFailedRunClusters uses opaque hash keys (never leaks raw ErrorMessage)
        //    and sanitizes control chars in summaries.
        const rawErr = 'Confidential customer error\nwith\u0007control chars and secret-token-99';
        const clusters = BuildFailedRunClusters([
            { ID: 'run-f1', ErrorMessage: rawErr },
            { ID: 'run-f2', ErrorMessage: rawErr },
        ]);
        expect(clusters).toHaveLength(1);
        expect(clusters[0].Key).toMatch(/^failed-cluster:[0-9a-f]{16}$/);
        expect(clusters[0].Key).not.toContain('secret-token-99');
        expect(clusters[0].Summary).not.toContain('\u0007');

        // 3. Astra H7 / Opus H2: 4 notes (6 pairs) under MaxSamples=3 converges across 2 cycles to NO_NEW_ACTIVITY
        //    and queries notes/runs ordered by [__mj_CreatedAt] ASC, [ID] ASC with strict tenant clauses!
        mockSettings({
            [CANON_CONTEXT_SETTING_KEYS.DreamingEnabled]: 'true',
            [CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD]: '1.0',
        });
        const fourNotes = [
            { ID: '44000000-0000-4000-8000-000000000001', Type: 'Preference', Status: 'Active', Note: 'ICF Comté requires 12 months aging.' },
            { ID: '44000000-0000-4000-8000-000000000002', Type: 'Constraint', Status: 'Active', Note: 'ICF Brie requires 28 days humidity control.' },
            { ID: '44000000-0000-4000-8000-000000000003', Type: 'Context', Status: 'Active', Note: 'ICF Roquefort caves stay at 9C.' },
            { ID: '44000000-0000-4000-8000-000000000004', Type: 'Issue', Status: 'Active', Note: 'ICF Camembert wrap must remain breathable.' },
        ];
        const persistedSummaries: Array<{ Status: string; AgentSummary: string | null }> = [];
        const capturedQueries: Array<{ EntityName: string; OrderBy?: string; ExtraFilter?: string }> = [];
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(TEST_SYSTEM_USER);
        const convUsers = [
            { ID: '31000000-0000-4000-8000-000000000011', Name: 'Claire Dubois', Email: 'claire@cheese-federation.org', Type: 'User', IsActive: true },
            { ID: '31000000-0000-4000-8000-000000000012', Name: 'Henri Moreau', Email: 'henri@cheese-federation.org', Type: 'User', IsActive: true },
            { ID: '31000000-0000-4000-8000-000000000013', Name: 'Sophie Laurent', Email: 'sophie@cheese-federation.org', Type: 'User', IsActive: true },
            { ID: '31000000-0000-4000-8000-000000000014', Name: 'Luc Bernard', Email: 'luc@cheese-federation.org', Type: 'User', IsActive: true },
        ];
        const convergenceProvider = {
            Entities: [],
            EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
            RunView: async (params: { EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }) =>
                activeProviderRunViewHandler
                    ? activeProviderRunViewHandler(params)
                    : { Success: true, TotalRowCount: 0, Results: [] },
            RunViews: async (list: Array<{ EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }>) =>
                Promise.all(
                    list.map((item) =>
                        activeProviderRunViewHandler
                            ? activeProviderRunViewHandler(item)
                            : Promise.resolve({ Success: true, TotalRowCount: 0, Results: [] }),
                    ),
                ),
            GetEntityObject: vi.fn(async () => {
                const rec = {
                    ID: `cyc-conv-${persistedSummaries.length + 1}`,
                    Status: 'In-Progress',
                    AgentSummary: null as string | null,
                    LatestResult: null,
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        if (rec.Status === 'Complete' || rec.Status === 'Failed') {
                            persistedSummaries.push({ Status: rec.Status, AgentSummary: rec.AgentSummary });
                        }
                        return true;
                    }),
                };
                return rec;
            }),
        } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(
            wrapRunViewMock(async (p) => {
                capturedQueries.push({ EntityName: p.EntityName, OrderBy: p.OrderBy, ExtraFilter: p.ExtraFilter });
                if (p.EntityName === 'MJ: Record Changes') {
                    return {
                        Success: true,
                        Results: fourNotes.map((n, idx) => ({
                            RecordID: n.ID,
                            UserID: convUsers[idx].ID,
                            Type: 'Create',
                        })),
                    };
                }
                if (p.EntityName === 'MJ: Users') {
                    return { Success: true, Results: convUsers };
                }
                if (p.EntityName === 'MJ: AI Agent Learning Cycles') {
                    return {
                        Success: true,
                        Results: [...persistedSummaries].reverse().map((s, idx) => ({
                            ID: `cyc-prev-${idx}`,
                            Status: s.Status,
                            AgentSummary: s.AgentSummary,
                            StartedAt: new Date(Date.now() - (idx + 1) * 60_000),
                        })),
                    };
                }
                if (p.EntityName === 'MJ: AI Agent Notes') {
                    return { Success: true, Results: fourNotes };
                }
                return { Success: true, Results: [] };
            }),
        );

        const dreaming = new CanonDreamingCycleService();
        let synthExecutions = 0;
        const convergenceRunnerFactory = () =>
            ({
                PreviewModelSelection: vi.fn(() => [
                    { ModelID: PROPOSER_MODEL_ID, HasCredentials: true },
                    { ModelID: JUDGE_MODEL_ID, HasCredentials: true },
                ]),
                ExecutePrompt: vi.fn(async () => {
                    synthExecutions++;
                    return {
                        success: true,
                        result: { candidates: [] },
                        modelInfo: { modelId: PROPOSER_MODEL_ID },
                        promptRun: { ID: `pr-conv-${synthExecutions}`, ModelID: PROPOSER_MODEL_ID, TotalCost: 0.01 },
                    };
                }),
                FlushPendingSaves: vi.fn(async () => undefined),
            }) as unknown as AIPromptRunner;

        // Cycle 1 processes first 3 of 6 pairs
        const c1 = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 3, DryRun: false, PromptRunnerFactory: convergenceRunnerFactory },
            user,
            convergenceProvider,
        );
        expect(c1.Executed).toBe(true);
        expect(c1.SamplesProcessed).toBe(3);

        // Verify deterministic oldest-first ordering + unscoped tenant filters on BOTH notes & failed runs
        const noteQ = capturedQueries.find((q) => q.EntityName === 'MJ: AI Agent Notes');
        const runQ = capturedQueries.find((q) => q.EntityName === 'MJ: AI Agent Runs');
        expect(noteQ?.OrderBy).toBe('[__mj_CreatedAt] ASC, [ID] ASC');
        expect(runQ?.OrderBy).toBe('[__mj_CreatedAt] ASC, [ID] ASC');
        expect(runQ?.ExtraFilter).toContain('[UserID] IS NULL');

        // Cycle 2 processes remaining 3 of 6 pairs (full coverage!)
        const c2 = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 3, DryRun: false, PromptRunnerFactory: convergenceRunnerFactory },
            user,
            convergenceProvider,
        );
        expect(c2.Executed).toBe(true);
        expect(c2.SamplesProcessed).toBe(3);

        // Cycle 3 skips at $0 with NO_NEW_ACTIVITY because all 6 pairs converged!
        const callsBeforeC3 = synthExecutions;
        const c3 = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 3, DryRun: false, PromptRunnerFactory: convergenceRunnerFactory },
            user,
            convergenceProvider,
        );
        expect(c3.Executed).toBe(false);
        expect(c3.SkippedCode).toBe('NO_NEW_ACTIVITY');
        expect(synthExecutions).toBe(callsBeforeC3);

        // 4. Astra H4 / Opus M1 & M7: Failed prompt run charges spend and stops fail-closed on unknown cost;
        //    0 samples succeeded + partialFailureCount > 0 marks cycle row 'Failed'!
        let unknownCostCalls = 0;
        const unknownCostRes = await dreaming.RunCycle(
            {
                AgentID: AGENT_ID,
                DryRun: false,
                SkipFalsifier: true,
                MaxCostUSD: 0.5,
                Samples: [
                    {
                        Key: 's-u1',
                        SamplerStrategy: 'Distant Note Pair',
                        Summary: 'S1',
                        Sources: [
                            { Kind: 'Note', NoteID: '44000000-0000-4000-8000-000000000001', TrustTier: 'Verified Active' },
                            { Kind: 'Note', NoteID: '44000000-0000-4000-8000-000000000002', TrustTier: 'Verified Active' },
                        ],
                    },
                    {
                        Key: 's-u2',
                        SamplerStrategy: 'Distant Note Pair',
                        Summary: 'S2',
                        Sources: [
                            { Kind: 'Note', NoteID: '44000000-0000-4000-8000-000000000003', TrustTier: 'Verified Active' },
                            { Kind: 'Note', NoteID: '44000000-0000-4000-8000-000000000004', TrustTier: 'Verified Active' },
                        ],
                    },
                ],
                PromptRunnerFactory: () =>
                    ({
                        PreviewModelSelection: vi.fn(() => [{ ModelID: PROPOSER_MODEL_ID, HasCredentials: true }]),
                        ExecutePrompt: vi.fn(async () => {
                            unknownCostCalls++;
                            return {
                                success: false,
                                errorMessage: 'Upstream provider timeout',
                                promptRun: { ID: `pr-unk-${unknownCostCalls}`, ModelID: PROPOSER_MODEL_ID, Cost: null, TotalCost: null },
                            };
                        }),
                        FlushPendingSaves: vi.fn(async () => undefined),
                    }) as unknown as AIPromptRunner,
            },
            user,
            convergenceProvider,
        );
        expect(unknownCostCalls).toBe(1); // stopped immediately after first unknown-cost paid call!
        expect(unknownCostRes.StoppedForUnknownCost).toBe(true);
        expect(unknownCostRes.PartialFailureCount).toBe(1);
        expect(persistedSummaries[persistedSummaries.length - 1]?.Status).toBe('Failed');

        // 5. Astra M10 / Opus L7: Malformed non-string fields in LLM JSON never throw TypeError,
        //    and model-supplied GraphID is ignored.
        const malformed = NormalizeDreamingSynthesizerCandidates(
            {
                candidates: [
                    {
                        proposalType: 42,
                        title: ['bad'],
                        claim: { nested: true },
                        rationale: null,
                    },
                    {
                        proposalType: 'Create Note',
                        title: 'Valid Note Title',
                        claim: 'Valid Claim',
                        rationale: 'Valid Rationale',
                        problemKey: 'dream:safe-1',
                        graphId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                        proposedPayload: { note: 'Safe note text', noteType: 'Context' },
                    },
                ],
            },
            'sample-malformed',
        );
        expect(malformed).toHaveLength(1);
        expect(malformed[0].Title).toBe('Valid Note Title');
        expect(malformed[0].GraphID).toBeNull();
    });

    it('Round 3 & 4 hardening (Astra H3/H5/H7/M1/M2/M3/M5/L2, Opus H1/H2/H3/M6): 24 & 280 notes converge with 0 repeats, 9 notes/8-row window pairs note #9, note status/conv changes invalidate, malformed cost -> $0, FlushPendingSaves throw charges spend, and pre-synthesis D61 rejects System notes & failed-run clusters at $0', async () => {
        const AGENT_ID = '92000000-0000-4000-8000-00000000a033';
        const PROPOSER_MODEL_ID = '11111111-1111-4111-8111-111111111111';
        const FALSIFIER_MODEL_ID = '22222222-2222-4222-8222-222222222222';
        const user = { ID: '32000000-0000-4000-8000-00000000c001', Name: 'Claire Dubois', Email: 'claire.dubois@cheese-federation.org', Type: 'Owner', UserRoles: [{ Role: 'Administrator' }] } as unknown as UserInfo;

        // 1. Astra R3-H5: Provider lacking 'MJ: Application Settings' entity metadata MUST fail safe (DreamingEnabled=false, MaxDreamCycleCostUSD=0)
        const bareProvider = {
            Entities: [],
            EntityByName: () => undefined,
            Applications: [],
        } as unknown as IMetadataProvider;
        const failSafeCfg = await ResolveCanonContextConfig(user, bareProvider);
        expect(failSafeCfg.DreamingEnabled).toBe(false);
        expect(failSafeCfg.MaxDreamCycleCostUSD).toBe(0);

        // Shared AIEngine setup for Dreaming tests
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            Config: vi.fn(async () => undefined),
            Prompts: [
                { ID: 'p-synth', Name: CANON_DREAMING_SYNTHESIZER_PROMPT_NAME, Status: 'Active' },
                { ID: 'p-fals', Name: CANON_DREAMING_FALSIFIER_PROMPT_NAME, Status: 'Active' },
            ],
            PromptModels: [
                { PromptID: 'p-synth', ModelID: PROPOSER_MODEL_ID, Status: 'Active', Priority: 100 },
                { PromptID: 'p-fals', ModelID: FALSIFIER_MODEL_ID, Status: 'Active', Priority: 100 },
            ],
            Models: [
                { ID: PROPOSER_MODEL_ID, Name: 'Proposer-A', IsActive: true, AIModelTypeID: 'llm' },
                { ID: FALSIFIER_MODEL_ID, Name: 'Falsifier-B', IsActive: true, AIModelTypeID: 'llm' },
            ],
            ModelTypes: [{ ID: 'llm', Name: 'LLM' }],
        } as unknown as AIEngine);
        vi.spyOn(ApplicationSettingEngine, 'GetProviderInstance').mockReturnValue({
            Loaded: true,
            Config: vi.fn(async () => undefined),
            GetSetting: (k: string) => {
                if (k === CANON_CONTEXT_SETTING_KEYS.DreamingEnabled) return 'true';
                if (k === CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD) return '1.0';
                return undefined;
            },
        } as unknown as ApplicationSettingEngine);

        // Helper building a realistic in-memory Dreaming provider supporting keyset cursor pagination,
        // sub-millisecond timestamps, mutation cursors, batched D61 human provenance, and cycle history
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(TEST_SYSTEM_USER);
        const makeDreamingEnv = (
            initialNoteCount: number,
            opts?: {
                authorMode?: 'distinctHumans' | 'systemOnly' | 'firstNSystem';
                systemPrefixCount?: number;
                subMsTimestamps?: boolean;
                omitProposalLedger?: boolean;
                throwOnMutationQuery?: boolean;
            },
        ) => {
            const notes: Array<{
                ID: string;
                AgentID: string;
                UserID: string | null;
                CompanyID: string | null;
                PrimaryScopeEntityID: string | null;
                Type: string;
                Status: string;
                Note: string;
                SourceConversationID: string | null;
                __mj_CreatedAt: string;
                __mj_UpdatedAt: string;
            }> = [];
            const noteAuthorMap = new Map<string, string>();
            const humanUsers: Array<{ ID: string; Name: string; Email: string; Type: string; IsActive: boolean }> = [];
            const authorMode = opts?.authorMode ?? 'distinctHumans';
            const systemPrefixCount = opts?.systemPrefixCount ?? 0;

            for (let i = 1; i <= initialNoteCount; i++) {
                const pad = String(i).padStart(4, '0');
                const noteId = `81000000-0000-4000-8000-00000000${pad}`;
                const createdIso = opts?.subMsTimestamps
                    ? `2026-04-01T12:00:00.123${String(i).padStart(4, '0')}Z`
                    : new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
                notes.push({
                    ID: noteId,
                    AgentID: AGENT_ID,
                    UserID: null,
                    CompanyID: null,
                    PrimaryScopeEntityID: null,
                    Type: i % 2 === 0 ? 'Preference' : 'Constraint',
                    Status: 'Active',
                    Note: `ICF cheese cave rule #${i}: age batch ${i} cleanly.`,
                    SourceConversationID: `conv-${i}`,
                    __mj_CreatedAt: createdIso,
                    __mj_UpdatedAt: createdIso,
                });
                const isSystemAuthored =
                    authorMode === 'systemOnly' || (authorMode === 'firstNSystem' && i <= systemPrefixCount);
                if (!isSystemAuthored) {
                    const humanId = `35000000-0000-4000-8000-00000000${pad}`;
                    noteAuthorMap.set(noteId.toLowerCase(), humanId);
                    humanUsers.push({
                        ID: humanId,
                        Name: `ICF Steward ${i}`,
                        Email: `steward.${i}@cheese-federation.org`,
                        Type: 'User',
                        IsActive: true,
                    });
                } else {
                    noteAuthorMap.set(noteId.toLowerCase(), TEST_SYSTEM_USER.ID);
                }
            }
            const cycles: Array<{ ID: string; Status: string; AgentSummary: string; StartedAt: string }> = [];
            const createdPendingNotes: Array<Record<string, unknown>> = [];
            const recordChangeQueries: string[] = [];
            const userQueries: string[] = [];
            const allowedEntities = [
                'MJ: Application Settings',
                'MJ: AI Agent Learning Cycles',
                'MJ: AI Agent Notes',
                'MJ: Record Changes',
                'MJ: Users',
                ...(opts?.omitProposalLedger ? [] : ['MJ: AI Agent Learning Cycle Proposals']),
            ];
            const provider = {
                Entities: allowedEntities.map((name) => ({ Name: name, ID: `id-${name}` })),
                EntityByName: (name: string) =>
                    allowedEntities.includes(name) ? { Name: name, ID: `id-${name}` } : undefined,
                Applications: [{ ID: 'app-kh', Name: 'Knowledge Hub' }],
                RunView: async (params: { EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }) =>
                    activeProviderRunViewHandler
                        ? activeProviderRunViewHandler(params)
                        : { Success: true, TotalRowCount: 0, Results: [] },
                RunViews: async (list: Array<{ EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }>) =>
                    Promise.all(
                        list.map((item) =>
                            activeProviderRunViewHandler
                                ? activeProviderRunViewHandler(item)
                                : Promise.resolve({ Success: true, TotalRowCount: 0, Results: [] }),
                        ),
                    ),
                GetEntityObject: vi.fn(async (entityName: string) => {
                    if (entityName === 'MJ: AI Agent Notes') {
                        const noteRow: Record<string, unknown> = { ID: `pending-note-${createdPendingNotes.length + 1}` };
                        return Object.assign(noteRow, {
                            NewRecord: () => undefined,
                            Save: async () => {
                                createdPendingNotes.push({ ...noteRow });
                                return true;
                            },
                            LatestResult: { CompleteMessage: '' },
                        });
                    }
                    const cycleRow: Record<string, unknown> = { ID: `cycle-${cycles.length + 1}` };
                    return Object.assign(cycleRow, {
                        NewRecord: () => undefined,
                        Save: async () => {
                            const existingIdx = cycles.findIndex((c) => c.ID === cycleRow.ID);
                            const snap = {
                                ID: String(cycleRow.ID),
                                Status: String(cycleRow.Status ?? 'Running'),
                                AgentSummary: String(cycleRow.AgentSummary ?? ''),
                                StartedAt: new Date(Date.UTC(2026, 2, 1, 0, 0, cycles.length + 1)).toISOString(),
                            };
                            if (existingIdx >= 0) cycles[existingIdx] = snap;
                            else cycles.push(snap);
                            return true;
                        },
                        LatestResult: { CompleteMessage: '' },
                    });
                }),
            } as unknown as IMetadataProvider;

            const compareTs = (a: string, b: string): number => {
                const msA = new Date(a).getTime();
                const msB = new Date(b).getTime();
                if (msA !== msB) return msA < msB ? -1 : 1;
                return a < b ? -1 : a > b ? 1 : 0;
            };

            const runViewSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(
                wrapRunViewMock(async (params) => {
                    if (params.EntityName === 'MJ: Record Changes') {
                        recordChangeQueries.push(params.ExtraFilter ?? '');
                        const results = Array.from(noteAuthorMap.entries()).map(([nid, uid]) => ({
                            RecordID: nid,
                            UserID: uid,
                            Type: 'Create',
                        }));
                        return { Success: true, Results: results };
                    }
                    if (params.EntityName === 'MJ: Users') {
                        userQueries.push(params.ExtraFilter ?? '');
                        return { Success: true, Results: humanUsers };
                    }
                    if (params.EntityName === 'MJ: AI Agent Learning Cycles') {
                        const filter = params.ExtraFilter ?? '';
                        const scopeLike = filter.match(/LIKE '%([^']+)%'/);
                        let matchingCycles = [...cycles]
                            .reverse()
                            .filter((c) => c.Status === 'Complete' || c.Status === 'Failed');
                        if (scopeLike) {
                            matchingCycles = matchingCycles.filter((c) => (c.AgentSummary ?? '').includes(scopeLike[1]));
                        }
                        return {
                            Success: true,
                            Results: matchingCycles.slice(0, params.MaxRows ?? 25),
                        };
                    }
                    if (params.EntityName === 'MJ: AI Agent Notes') {
                        let filtered = [...notes];
                        const filter = params.ExtraFilter ?? '';
                        const parseKeysetAfter = (col: '__mj_CreatedAt' | '__mj_UpdatedAt') => {
                            const re = new RegExp(
                                `\\(\\[${col}\\] >= '([^']+)' OR \\(\\(\\[${col}\\] > '([^']+)' OR \\(\\[${col}\\] = '([^']+)' AND \\[ID\\] > '([^']+)'\\)\\) AND \\[ID\\] NOT IN \\(([^)]+)\\)\\)\\)`,
                            );
                            const m = filter.match(re);
                            if (m) {
                                return {
                                    nextMsIso: m[1],
                                    cursorTs: m[2],
                                    cursorId: m[4].toLowerCase(),
                                    notInSet: new Set<string>(
                                        m[5].split(',').map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase()),
                                    ),
                                };
                            }
                            const legacy = filter.match(
                                new RegExp(`\\(\\[${col}\\] > '([^']+)' OR \\(\\[${col}\\] = '([^']+)' AND \\[ID\\] > '([^']+)'\\)\\)`),
                            );
                            if (legacy) {
                                return { nextMsIso: null, cursorTs: legacy[1], cursorId: legacy[3].toLowerCase(), notInSet: new Set<string>() };
                            }
                            const gteOnly = filter.match(new RegExp(`\\[${col}\\] >= '([^']+)'`));
                            return gteOnly
                                ? { nextMsIso: gteOnly[1], cursorTs: gteOnly[1], cursorId: '', notInSet: new Set<string>() }
                                : null;
                        };
                        const afterCreated = parseKeysetAfter('__mj_CreatedAt');
                        const afterUpdated = parseKeysetAfter('__mj_UpdatedAt');
                        const atOrBeforeCreated = filter.match(
                            /\(\[__mj_CreatedAt\] < '([^']+)' OR \(\[__mj_CreatedAt\] = '([^']+)' AND \[ID\] <= '([^']+)'\)(?: OR \[ID\] IN \(([^)]+)\))?\)/,
                        );
                        if (afterUpdated) {
                            if (opts?.throwOnMutationQuery) {
                                return { Success: false, ErrorMessage: 'Simulated mutation query failure', Results: [] };
                            }
                            if (filter.includes('[__mj_UpdatedAt] > [__mj_CreatedAt]')) {
                                filtered = filtered.filter((n) => compareTs(n.__mj_UpdatedAt, n.__mj_CreatedAt) > 0);
                            }
                            filtered = filtered.filter((n) => {
                                if (afterUpdated.nextMsIso && compareTs(n.__mj_UpdatedAt, afterUpdated.nextMsIso) >= 0) {
                                    return true;
                                }
                                const cmp = compareTs(n.__mj_UpdatedAt, afterUpdated.cursorTs);
                                const pastCursor = cmp > 0 || (cmp === 0 && n.ID.toLowerCase() > afterUpdated.cursorId);
                                return pastCursor && !afterUpdated.notInSet.has(n.ID.toLowerCase());
                            });
                            if (atOrBeforeCreated) {
                                const cTs = atOrBeforeCreated[1];
                                const cId = atOrBeforeCreated[3].toLowerCase();
                                const inIds = new Set<string>(
                                    atOrBeforeCreated[4]
                                        ? atOrBeforeCreated[4].split(',').map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase())
                                        : [],
                                );
                                filtered = filtered.filter((n) => {
                                    const cmp = compareTs(n.__mj_CreatedAt, cTs);
                                    return cmp < 0 || (cmp === 0 && n.ID.toLowerCase() <= cId) || inIds.has(n.ID.toLowerCase());
                                });
                            }
                        } else if (afterCreated) {
                            filtered = filtered.filter((n) => {
                                if (afterCreated.nextMsIso && compareTs(n.__mj_CreatedAt, afterCreated.nextMsIso) >= 0) {
                                    return true;
                                }
                                const cmp = compareTs(n.__mj_CreatedAt, afterCreated.cursorTs);
                                const pastCursor = cmp > 0 || (cmp === 0 && n.ID.toLowerCase() > afterCreated.cursorId);
                                return pastCursor && !afterCreated.notInSet.has(n.ID.toLowerCase());
                            });
                        } else if (atOrBeforeCreated) {
                            const cursorTs = atOrBeforeCreated[1];
                            const cursorId = atOrBeforeCreated[3].toLowerCase();
                            const inIds = new Set<string>(
                                atOrBeforeCreated[4]
                                    ? atOrBeforeCreated[4].split(',').map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase())
                                    : [],
                            );
                            filtered = filtered.filter((n) => {
                                const cmp = compareTs(n.__mj_CreatedAt, cursorTs);
                                return cmp < 0 || (cmp === 0 && n.ID.toLowerCase() <= cursorId) || inIds.has(n.ID.toLowerCase());
                            });
                        }
                        const orderBy = params.OrderBy ?? '';
                        if (orderBy.includes('__mj_UpdatedAt')) {
                            filtered.sort((a, b) => compareTs(a.__mj_UpdatedAt, b.__mj_UpdatedAt) || a.ID.localeCompare(b.ID));
                        } else {
                            filtered.sort((a, b) => compareTs(a.__mj_CreatedAt, b.__mj_CreatedAt) || a.ID.localeCompare(b.ID));
                        }
                        if (orderBy.includes('DESC')) {
                            filtered.reverse();
                        }
                        const maxRows = params.MaxRows ?? filtered.length;
                        return { Success: true, Results: filtered.slice(0, maxRows) };
                    }
                    return { Success: true, Results: [] };
                }),
            );

            return { notes, cycles, createdPendingNotes, provider, runViewSpy, noteAuthorMap, humanUsers, recordChangeQueries, userQueries };
        };

        const dreaming = new CanonDreamingCycleService();

        // 2. Opus R3-H1 & Astra R3-H7: 24 unchanged notes (276 pairs) across 29+ cycles converges to
        //    NO_NEW_ACTIVITY with ZERO repeated sample pairs!
        const env24 = makeDreamingEnv(24);
        const seenSamplePrompts24 = new Set<string>();
        let repeatCount24 = 0;
        const synthOnlyFactory = (seenSet: Set<string>, onRepeat: () => void) => () =>
            ({
                PreviewModelSelection: vi.fn((p: { ID: string }) =>
                    p.ID === 'p-synth'
                        ? [{ ModelID: PROPOSER_MODEL_ID, HasCredentials: true }]
                        : [{ ModelID: FALSIFIER_MODEL_ID, HasCredentials: true }],
                ),
                ExecutePrompt: vi.fn(async (p: AIPromptParams) => {
                    const summary = String((p.data as Record<string, unknown>)?.SampleSummary ?? '');
                    if (seenSet.has(summary)) onRepeat();
                    seenSet.add(summary);
                    return {
                        success: true,
                        result: { candidates: [] },
                        promptRun: { ID: `pr-24-${seenSet.size}`, ModelID: PROPOSER_MODEL_ID, Cost: 0.001, TotalCost: 0.001 },
                    };
                }),
                FlushPendingSaves: vi.fn(async () => undefined),
            }) as unknown as AIPromptRunner;

        let executedCycles24 = 0;
        let converged24 = false;
        for (let night = 0; night < 32; night++) {
            const res = await dreaming.RunCycle(
                {
                    AgentID: AGENT_ID,
                    MaxSamples: 10,
                    MaxSampleScanRows: 40,
                    MaxCostUSD: 1.0,
                    PromptRunnerFactory: synthOnlyFactory(seenSamplePrompts24, () => {
                        repeatCount24++;
                    }),
                },
                user,
                env24.provider,
            );
            if (!res.Executed) {
                expect(res.SkippedCode).toBe('NO_NEW_ACTIVITY');
                converged24 = true;
                break;
            }
            executedCycles24++;
        }
        expect(converged24).toBe(true);
        expect(executedCycles24).toBe(28); // ceil(276 / 10) = 28 cycles!
        expect(seenSamplePrompts24.size).toBe(276);
        expect(repeatCount24).toBe(0);
        env24.runViewSpy.mockRestore();

        // 3. Opus R3-H1 (incremental new note): 10 notes converge in 5 cycles (45 pairs); adding 1 new
        //    note (#11) ONLY processes the 10 new pairs involving note #11 — 0 repeated old pairs!
        const env10 = makeDreamingEnv(10);
        const seen10 = new Set<string>();
        let repeats10 = 0;
        const factory10 = synthOnlyFactory(seen10, () => {
            repeats10++;
        });
        for (let c = 0; c < 6; c++) {
            await dreaming.RunCycle(
                { AgentID: AGENT_ID, MaxSamples: 10, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: factory10 },
                user,
                env10.provider,
            );
        }
        expect(seen10.size).toBe(45);
        expect(repeats10).toBe(0);
        env10.notes.push({
            ID: '81000000-0000-4000-8000-000000000011',
            AgentID: AGENT_ID,
            UserID: null,
            CompanyID: null,
            PrimaryScopeEntityID: null,
            Type: 'Preference',
            Status: 'Active',
            Note: 'ICF cheese cave rule #11: brand new Camembert rule.',
            SourceConversationID: 'conv-11',
            __mj_CreatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 11)).toISOString(),
            __mj_UpdatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 11)).toISOString(),
        });
        env10.noteAuthorMap.set('81000000-0000-4000-8000-000000000011', '35000000-0000-4000-8000-000000000011');
        env10.humanUsers.push({
            ID: '35000000-0000-4000-8000-000000000011',
            Name: 'ICF Steward 11',
            Email: 'steward.11@cheese-federation.org',
            Type: 'User',
            IsActive: true,
        });
        const afterNewNote = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 20, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: factory10 },
            user,
            env10.provider,
        );
        expect(afterNewNote.Executed).toBe(true);
        expect(afterNewNote.SamplesProcessed).toBe(10); // ONLY the 10 pairs involving note #11!
        expect(repeats10).toBe(0);
        env10.runViewSpy.mockRestore();

        // 4. Opus R3-H2 & Astra R3-M1: 12 notes with MaxSampleScanRows=8 advances keyset cursor past row 8
        //    so notes 9..12 are reached instead of being permanently starved!
        const envKeyset = makeDreamingEnv(12);
        const seenKeyset = new Set<string>();
        let sawNoteBeyondWindow = false;
        const keysetFactory = () =>
            ({
                PreviewModelSelection: vi.fn((p: { ID: string }) =>
                    p.ID === 'p-synth'
                        ? [{ ModelID: PROPOSER_MODEL_ID, HasCredentials: true }]
                        : [{ ModelID: FALSIFIER_MODEL_ID, HasCredentials: true }],
                ),
                ExecutePrompt: vi.fn(async (p: AIPromptParams) => {
                    const summary = String((p.data as Record<string, unknown>)?.SampleSummary ?? '');
                    if (summary.includes('rule #9') || summary.includes('rule #10') || summary.includes('rule #11') || summary.includes('rule #12')) {
                        sawNoteBeyondWindow = true;
                    }
                    seenKeyset.add(summary);
                    return {
                        success: true,
                        result: { candidates: [] },
                        promptRun: { ID: `pr-ks-${seenKeyset.size}`, ModelID: PROPOSER_MODEL_ID, Cost: 0.001, TotalCost: 0.001 },
                    };
                }),
                FlushPendingSaves: vi.fn(async () => undefined),
            }) as unknown as AIPromptRunner;
        // First 3 cycles finish window 1 (8 notes -> 28 pairs at 10/cycle); cycle 4 advances keyset cursor to notes 9..12!
        for (let c = 0; c < 5; c++) {
            await dreaming.RunCycle(
                { AgentID: AGENT_ID, MaxSamples: 10, MaxSampleScanRows: 8, MaxCostUSD: 1.0, PromptRunnerFactory: keysetFactory },
                user,
                envKeyset.provider,
            );
        }
        expect(sawNoteBeyondWindow).toBe(true);
        envKeyset.runViewSpy.mockRestore();

        // 5. Astra R3-H3: FlushPendingSaves() throwing AFTER a $0.80 prompt run still charges $0.80
        //    and stops at the $1.00 cap instead of executing unlimited extra calls!
        const envFlush = makeDreamingEnv(2);
        const fNoteA = envFlush.notes[0].ID;
        const fNoteB = envFlush.notes[1].ID;
        let flushSpendCalls = 0;
        const flushRes = await dreaming.RunCycle(
            {
                AgentID: AGENT_ID,
                MaxCostUSD: 1.0,
                SkipFalsifier: true,
                Samples: [
                    {
                        Key: 'f1',
                        SamplerStrategy: 'Distant Note Pair',
                        Summary: 'F1',
                        Sources: [
                            { Kind: 'Note', NoteID: fNoteA, TrustTier: 'Verified Active' },
                            { Kind: 'Note', NoteID: fNoteB, TrustTier: 'Verified Active' },
                        ],
                    },
                    {
                        Key: 'f2',
                        SamplerStrategy: 'Distant Note Pair',
                        Summary: 'F2',
                        Sources: [
                            { Kind: 'Note', NoteID: fNoteA, TrustTier: 'Verified Active' },
                            { Kind: 'Note', NoteID: fNoteB, TrustTier: 'Verified Active' },
                        ],
                    },
                    {
                        Key: 'f3',
                        SamplerStrategy: 'Distant Note Pair',
                        Summary: 'F3',
                        Sources: [
                            { Kind: 'Note', NoteID: fNoteA, TrustTier: 'Verified Active' },
                            { Kind: 'Note', NoteID: fNoteB, TrustTier: 'Verified Active' },
                        ],
                    },
                ],
                PromptRunnerFactory: () =>
                    ({
                        PreviewModelSelection: vi.fn(() => [{ ModelID: PROPOSER_MODEL_ID, HasCredentials: true }]),
                        ExecutePrompt: vi.fn(async () => {
                            flushSpendCalls++;
                            return {
                                success: true,
                                result: { candidates: [] },
                                promptRun: { ID: `pr-flush-${flushSpendCalls}`, ModelID: PROPOSER_MODEL_ID, Cost: 0.8, TotalCost: 0.8 },
                            };
                        }),
                        FlushPendingSaves: vi.fn(async () => {
                            throw new Error('Simulated DB flush timeout');
                        }),
                    }) as unknown as AIPromptRunner,
            },
            user,
            envFlush.provider,
        );
        expect(flushSpendCalls).toBe(2); // $0.80 -> under $1.00 -> $1.60 >= $1.00 -> STOPPED before 3rd call!
        expect(flushRes.TotalCostUSD).toBeCloseTo(1.6, 5);
        expect(flushRes.StoppedAtCostCap).toBe(true);
        envFlush.runViewSpy.mockRestore();

        // 6. Opus R3-H3 + R4-H2 + Astra R4-M3: Pre-synthesis D61 check rejects uncorroborated System-authored
        //    note pairs AND failed-run-only clusters at $0.00 BEFORE calling the synthesizer or falsifier!
        const sysUserSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(TEST_SYSTEM_USER);
        const envD61 = makeDreamingEnv(2, { authorMode: 'systemOnly' });
        const d61Note1Id = envD61.notes[0].ID;
        const d61Note2Id = envD61.notes[1].ID;
        const origEntityByName = envD61.provider.EntityByName;
        const d61Provider = {
            ...envD61.provider,
            EntityByName: (name: string) =>
                name === 'MJ: AI Agent Learning Cycle Proposals'
                    ? { Name: name, ID: 'id-proposals' }
                    : origEntityByName.call(envD61.provider, name),
        } as unknown as IMetadataProvider;
        let synthCallsD61 = 0;
        let falsifierCallsD61 = 0;
        const d61RunnerFactory = () =>
            ({
                PreviewModelSelection: vi.fn((p: { ID: string }) =>
                    p.ID === 'p-synth'
                        ? [{ ModelID: PROPOSER_MODEL_ID, HasCredentials: true }]
                        : [{ ModelID: FALSIFIER_MODEL_ID, HasCredentials: true }],
                ),
                ExecutePrompt: vi.fn(async (p: AIPromptParams) => {
                    if (p.prompt.ID === 'p-fals') {
                        falsifierCallsD61++;
                        return {
                            success: true,
                            result: { verdict: 'Pass', critique: 'ok', gateProbability: 0.9 },
                            promptRun: { ID: 'pr-d61-fals', ModelID: FALSIFIER_MODEL_ID, Cost: 0.01, TotalCost: 0.01 },
                        };
                    }
                    synthCallsD61++;
                    return {
                        success: true,
                        result: {
                            candidates: [
                                {
                                    proposalType: 'Create Note',
                                    title: 'Uncorroborated note',
                                    claim: 'System notes without 2 human authors',
                                    rationale: 'Test D61 pre-check',
                                    problemKey: 'dream:d61-precheck',
                                    proposedPayload: { note: 'Should not create orphan pending note', type: 'Context' },
                                },
                            ],
                        },
                        promptRun: { ID: 'pr-d61-synth', ModelID: PROPOSER_MODEL_ID, Cost: 0.01, TotalCost: 0.01 },
                    };
                }),
                FlushPendingSaves: vi.fn(async () => undefined),
            }) as unknown as AIPromptRunner;

        const d61Res = await dreaming.RunCycle(
            {
                AgentID: AGENT_ID,
                MaxCostUSD: 1.0,
                Samples: [
                    {
                        Key: 'd61-single-author',
                        SamplerStrategy: 'Distant Note Pair',
                        Summary: 'Two system-authored notes',
                        Sources: [
                            { Kind: 'Note', NoteID: d61Note1Id, TrustTier: 'Provisional User' },
                            { Kind: 'Note', NoteID: d61Note2Id, TrustTier: 'Provisional User' },
                        ],
                    },
                    {
                        Key: 'd61-failed-run-only',
                        SamplerStrategy: 'Failed Run Cluster',
                        Summary: 'Two failed runs with no human corroboration',
                        Sources: [
                            { Kind: 'AgentRun', AgentRunID: 'run-1', Role: 'Failed Run', TrustTier: 'Verified Active' },
                            { Kind: 'AgentRun', AgentRunID: 'run-2', Role: 'Failed Run', TrustTier: 'Verified Active' },
                        ],
                    },
                ],
                PromptRunnerFactory: d61RunnerFactory,
            },
            user,
            d61Provider,
        );
        expect(d61Res.Executed).toBe(false);
        expect(d61Res.SkippedCode).toBe('NO_ELIGIBLE_SAMPLES');
        expect(d61Res.TotalCostUSD).toBe(0);
        expect(synthCallsD61).toBe(0); // Synthesizer NEVER billed!
        expect(falsifierCallsD61).toBe(0); // Falsifier NEVER billed!
        expect(envD61.createdPendingNotes).toHaveLength(0); // ZERO orphan Pending notes!
        envD61.runViewSpy.mockRestore();
        sysUserSpy.mockRestore();

        // 7. Astra R4-M1 + L2: 9 notes with MaxSampleScanRows=8 pairs note #9 against overlap anchors
        //    (never orphaned on a singleton last page!) and converges to NO_NEW_ACTIVITY with 0 repeats!
        const env9 = makeDreamingEnv(9);
        const seen9 = new Set<string>();
        let repeats9 = 0;
        let sawNote9 = false;
        const factory9 = () =>
            ({
                PreviewModelSelection: vi.fn((p: { ID: string }) =>
                    p.ID === 'p-synth'
                        ? [{ ModelID: PROPOSER_MODEL_ID, HasCredentials: true }]
                        : [{ ModelID: FALSIFIER_MODEL_ID, HasCredentials: true }],
                ),
                ExecutePrompt: vi.fn(async (p: AIPromptParams) => {
                    const summary = String((p.data as Record<string, unknown>)?.SampleSummary ?? '');
                    const key = String((p.data as Record<string, unknown>)?.SampleKey ?? '');
                    if (summary.includes('rule #9')) sawNote9 = true;
                    if (seen9.has(key)) repeats9++;
                    seen9.add(key);
                    return {
                        success: true,
                        result: { candidates: [] },
                        promptRun: { ID: `pr-9-${seen9.size}`, ModelID: PROPOSER_MODEL_ID, Cost: 0.001, TotalCost: 0.001 },
                    };
                }),
                FlushPendingSaves: vi.fn(async () => undefined),
            }) as unknown as AIPromptRunner;
        let converged9 = false;
        for (let c = 0; c < 12; c++) {
            const res = await dreaming.RunCycle(
                { AgentID: AGENT_ID, MaxSamples: 10, MaxSampleScanRows: 8, MaxCostUSD: 1.0, PromptRunnerFactory: factory9 },
                user,
                env9.provider,
            );
            if (!res.Executed && res.SkippedCode === 'NO_NEW_ACTIVITY') {
                converged9 = true;
                break;
            }
        }
        expect(sawNote9).toBe(true); // Singleton page-2 note #9 WAS paired via overlap anchors!
        expect(converged9).toBe(true);
        expect(repeats9).toBe(0);

        // 8. Astra R4-M2: Changing an existing note's Status (Active -> Provisional) and SourceConversationID
        //    invalidates its sample signatures and MUST NOT return false NO_NEW_ACTIVITY!
        env9.notes[8].Status = 'Provisional';
        env9.notes[8].__mj_UpdatedAt = '2026-06-01T00:00:01.000Z';
        const afterStatusEdit = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 10, MaxSampleScanRows: 8, MaxCostUSD: 1.0, PromptRunnerFactory: factory9 },
            user,
            env9.provider,
        );
        expect(afterStatusEdit.Executed).toBe(true);
        expect(afterStatusEdit.SamplesProcessed).toBeGreaterThan(0);
        env9.notes[8].SourceConversationID = 'conv-mutated-9';
        env9.notes[8].__mj_UpdatedAt = '2026-06-01T00:00:02.000Z';
        const afterConvEdit = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 10, MaxSampleScanRows: 8, MaxCostUSD: 1.0, PromptRunnerFactory: factory9 },
            user,
            env9.provider,
        );
        expect(afterConvEdit.Executed).toBe(true);
        expect(afterConvEdit.SamplesProcessed).toBeGreaterThan(0);
        env9.runViewSpy.mockRestore();

        // 9. Astra R4-H5 + Opus R4-M6: 280 notes with 40-row scan window converges across all 7 windows
        //    with ZERO signature truncation repeats (0 repeats across >5,000 pairs!) and note #281
        //    arriving later is sampled on the VERY NEXT cycle!
        const env280 = makeDreamingEnv(280);
        const seen280 = new Set<string>();
        let repeats280 = 0;
        const factory280 = () =>
            ({
                PreviewModelSelection: vi.fn((p: { ID: string }) =>
                    p.ID === 'p-synth'
                        ? [{ ModelID: PROPOSER_MODEL_ID, HasCredentials: true }]
                        : [{ ModelID: FALSIFIER_MODEL_ID, HasCredentials: true }],
                ),
                ExecutePrompt: vi.fn(async (p: AIPromptParams) => {
                    const key = String((p.data as Record<string, unknown>)?.SampleKey ?? '');
                    if (seen280.has(key)) repeats280++;
                    seen280.add(key);
                    return {
                        success: true,
                        result: { candidates: [] },
                        promptRun: { ID: `pr-280-${seen280.size}`, ModelID: PROPOSER_MODEL_ID, Cost: 0.0001, TotalCost: 0.0001 },
                    };
                }),
                FlushPendingSaves: vi.fn(async () => undefined),
            }) as unknown as AIPromptRunner;
        let converged280 = false;
        for (let c = 0; c < 150; c++) {
            const res = await dreaming.RunCycle(
                { AgentID: AGENT_ID, MaxSamples: 100, MaxSampleScanRows: 40, MaxCostUSD: 10.0, PromptRunnerFactory: factory280 },
                user,
                env280.provider,
            );
            if (!res.Executed && res.SkippedCode === 'NO_NEW_ACTIVITY') {
                converged280 = true;
                break;
            }
        }
        expect(converged280).toBe(true);
        expect(seen280.size).toBeGreaterThan(5000);
        expect(repeats280).toBe(0); // ZERO repeats across >5,000 pairs!
        // Adding note #281 is sampled immediately on the very next cycle!
        env280.notes.push({
            ID: '81000000-0000-4000-8000-000000000281',
            AgentID: AGENT_ID,
            UserID: null,
            CompanyID: null,
            PrimaryScopeEntityID: null,
            Type: 'Preference',
            Status: 'Active',
            Note: 'ICF cheese cave rule #281: newly added cave humidity check.',
            SourceConversationID: 'conv-281',
            __mj_CreatedAt: new Date(Date.UTC(2026, 0, 1, 0, 5, 0)).toISOString(),
            __mj_UpdatedAt: new Date(Date.UTC(2026, 0, 1, 0, 5, 0)).toISOString(),
        });
        env280.noteAuthorMap.set('81000000-0000-4000-8000-000000000281', '35000000-0000-4000-8000-000000000281');
        env280.humanUsers.push({
            ID: '35000000-0000-4000-8000-000000000281',
            Name: 'ICF Steward 281',
            Email: 'steward.281@cheese-federation.org',
            Type: 'User',
            IsActive: true,
        });
        const after281 = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 20, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: factory280 },
            user,
            env280.provider,
        );
        expect(after281.Executed).toBe(true);
        expect(after281.SamplesProcessed).toBeGreaterThan(0);
        expect(repeats280).toBe(0);
        env280.runViewSpy.mockRestore();

        // 10. Astra R4-M5: Malformed explicit cost config values fail safe to $0 (NOT $1.00)!
        for (const badVal of ['', '   ', '-1', 'abc', 'NaN', 'Infinity']) {
            vi.spyOn(ApplicationSettingEngine, 'GetProviderInstance').mockReturnValue({
                Loaded: true,
                Config: vi.fn(async () => undefined),
                GetSetting: (k: string) => {
                    if (k === CANON_CONTEXT_SETTING_KEYS.DreamingEnabled) return 'true';
                    if (k === CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD) return badVal;
                    return undefined;
                },
            } as unknown as ApplicationSettingEngine);
            const badCfg = await ResolveCanonContextConfig(user, env9.provider);
            expect(badCfg.MaxDreamCycleCostUSD).toBe(0);
        }

        // Restore valid dreaming settings before Round 5 assertions
        vi.spyOn(ApplicationSettingEngine, 'GetProviderInstance').mockReturnValue({
            Loaded: true,
            Config: vi.fn(async () => undefined),
            GetSetting: (k: string) => {
                if (k === CANON_CONTEXT_SETTING_KEYS.DreamingEnabled) return 'true';
                if (k === CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD) return '1.0';
                return undefined;
            },
        } as unknown as ApplicationSettingEngine);

        // 11. Round 5 hardening (Astra H6/H7/H8/M1/M9, Opus H1/H2/M1/M2/M6/L4):
        // 11a. Astra R5-H6: Missing proposal-ledger metadata fails closed at $0 even with SkipFalsifier=true!
        const envNoLedger = makeDreamingEnv(4, { omitProposalLedger: true });
        const noLedgerCalls = vi.fn();
        const noLedgerRes = await dreaming.RunCycle(
            {
                AgentID: AGENT_ID,
                MaxCostUSD: 1.0,
                SkipFalsifier: true,
                PromptRunnerFactory: () =>
                    ({
                        PreviewModelSelection: () => [{ ModelID: PROPOSER_MODEL_ID, HasCredentials: true }],
                        ExecutePrompt: noLedgerCalls,
                        FlushPendingSaves: async () => undefined,
                    }) as unknown as AIPromptRunner,
            },
            user,
            envNoLedger.provider,
        );
        expect(noLedgerRes.Executed).toBe(false);
        expect(noLedgerRes.SkippedCode).toBe('NO_ELIGIBLE_SAMPLES');
        expect(noLedgerRes.TotalCostUSD).toBe(0);
        expect(noLedgerCalls).not.toHaveBeenCalled();
        envNoLedger.runViewSpy.mockRestore();

        // 11b. Astra R5-H7 / Opus R5-H1 + Opus R5-M2: 40 System-authored notes on page 1 followed by
        //      6 distinct human-authored notes on page 2 MUST advance past page 1 and sample page 2
        //      using O(1) batched D61 queries (not 1,388+ per-pair reads)!
        const envSysThenHuman = makeDreamingEnv(46, { authorMode: 'firstNSystem', systemPrefixCount: 40 });
        const seenSysThenHuman = new Set<string>();
        const factorySysThenHuman = () =>
            ({
                PreviewModelSelection: (p: { ID: string }) =>
                    p.ID === 'p-synth'
                        ? [{ ModelID: PROPOSER_MODEL_ID, HasCredentials: true }]
                        : [{ ModelID: FALSIFIER_MODEL_ID, HasCredentials: true }],
                ExecutePrompt: async (p: AIPromptParams) => {
                    const key = String((p.data as Record<string, unknown>)?.SampleKey ?? '');
                    seenSysThenHuman.add(key);
                    return {
                        success: true,
                        result: { candidates: [] },
                        promptRun: { ID: `pr-sh-${seenSysThenHuman.size}`, ModelID: PROPOSER_MODEL_ID, Cost: 0.001, TotalCost: 0.001 },
                    };
                },
                FlushPendingSaves: async () => undefined,
            }) as unknown as AIPromptRunner;
        const page2Res = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 20, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: factorySysThenHuman },
            user,
            envSysThenHuman.provider,
        );
        expect(page2Res.Executed).toBe(true);
        expect(page2Res.SamplesProcessed).toBe(15); // C(6, 2) = 15 pairs from notes #41..#46!
        // Opus R5-M2: Batched O(1) author queries — at most 2 chunks across all 46 notes (never O(N^2))!
        expect(envSysThenHuman.recordChangeQueries.length).toBeLessThanOrEqual(4);
        expect(envSysThenHuman.userQueries.length).toBeLessThanOrEqual(4);
        envSysThenHuman.runViewSpy.mockRestore();

        // 11c. Opus R5-H2: 10 unchanged notes with sub-millisecond DATETIMEOFFSET(7) timestamps converge
        //      to NO_NEW_ACTIVITY with 0 repeated pairs!
        const envSubMs = makeDreamingEnv(10, { subMsTimestamps: true });
        const seenSubMs = new Set<string>();
        let repeatsSubMs = 0;
        let convergedSubMs = false;
        const factorySubMs = () =>
            ({
                PreviewModelSelection: (p: { ID: string }) =>
                    p.ID === 'p-synth'
                        ? [{ ModelID: PROPOSER_MODEL_ID, HasCredentials: true }]
                        : [{ ModelID: FALSIFIER_MODEL_ID, HasCredentials: true }],
                ExecutePrompt: async (p: AIPromptParams) => {
                    const key = String((p.data as Record<string, unknown>)?.SampleKey ?? '');
                    if (seenSubMs.has(key)) repeatsSubMs++;
                    seenSubMs.add(key);
                    return {
                        success: true,
                        result: { candidates: [] },
                        promptRun: { ID: `pr-subms-${seenSubMs.size}`, ModelID: PROPOSER_MODEL_ID, Cost: 0.001, TotalCost: 0.001 },
                    };
                },
                FlushPendingSaves: async () => undefined,
            }) as unknown as AIPromptRunner;
        for (let i = 0; i < 10; i++) {
            const r = await dreaming.RunCycle(
                { AgentID: AGENT_ID, MaxSamples: 10, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: factorySubMs },
                user,
                envSubMs.provider,
            );
            if (!r.Executed && r.SkippedCode === 'NO_NEW_ACTIVITY') {
                convergedSubMs = true;
                break;
            }
        }
        expect(convergedSubMs).toBe(true);
        expect(seenSubMs.size).toBe(45);
        expect(repeatsSubMs).toBe(0);
        envSubMs.runViewSpy.mockRestore();

        // 11d. Astra R5-H8: 41 unchanged notes with 40-row scan window converges with 0 repeats!
        const env41 = makeDreamingEnv(41);
        const seen41 = new Set<string>();
        let repeats41 = 0;
        let converged41 = false;
        const factory41 = () =>
            ({
                PreviewModelSelection: (p: { ID: string }) =>
                    p.ID === 'p-synth'
                        ? [{ ModelID: PROPOSER_MODEL_ID, HasCredentials: true }]
                        : [{ ModelID: FALSIFIER_MODEL_ID, HasCredentials: true }],
                ExecutePrompt: async (p: AIPromptParams) => {
                    const key = String((p.data as Record<string, unknown>)?.SampleKey ?? '');
                    if (seen41.has(key)) repeats41++;
                    seen41.add(key);
                    return {
                        success: true,
                        result: { candidates: [] },
                        promptRun: { ID: `pr-41-${seen41.size}`, ModelID: PROPOSER_MODEL_ID, Cost: 0.0001, TotalCost: 0.0001 },
                    };
                },
                FlushPendingSaves: async () => undefined,
            }) as unknown as AIPromptRunner;
        for (let i = 0; i < 20; i++) {
            const r = await dreaming.RunCycle(
                { AgentID: AGENT_ID, MaxSamples: 100, MaxSampleScanRows: 40, MaxCostUSD: 5.0, PromptRunnerFactory: factory41 },
                user,
                env41.provider,
            );
            if (!r.Executed && r.SkippedCode === 'NO_NEW_ACTIVITY') {
                converged41 = true;
                break;
            }
        }
        expect(converged41).toBe(true);
        expect(repeats41).toBe(0);
        // Edit note #1 after converging -> independent __mj_UpdatedAt mutation cursor MUST catch & resample it!
        env41.notes[0].Note = 'ICF edited cave rule #1: updated Roquefort humidity.';
        env41.notes[0].__mj_UpdatedAt = '2026-07-01T00:00:01.000Z';
        const afterEdit1 = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 5, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: factory41 },
            user,
            env41.provider,
        );
        expect(afterEdit1.Executed).toBe(true);
        expect(afterEdit1.SamplesProcessed).toBe(5);
        env41.runViewSpy.mockRestore();

        // 11e. Opus R5-M1: Failed mutation-cursor query MUST throw fail-closed instead of silently skipping!
        const envMutSeed = makeDreamingEnv(4);
        await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 10, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: factory41 },
            user,
            envMutSeed.provider,
        );
        const seededCycles = [...envMutSeed.cycles];
        envMutSeed.runViewSpy.mockRestore();
        const envMutFail = makeDreamingEnv(4, { throwOnMutationQuery: true });
        envMutFail.cycles.push(...seededCycles);
        await expect(
            dreaming.RunCycle(
                { AgentID: AGENT_ID, MaxSamples: 10, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: factory41 },
                user,
                envMutFail.provider,
            ),
        ).rejects.toThrow(/Simulated mutation query failure/i);
        envMutFail.runViewSpy.mockRestore();

        // 11f. Astra R5-M1: 5,050 completed signatures round-trip losslessly through Format/Extract!
        const sigs5050 = Array.from({ length: 5050 }, (_, i) => i.toString(16).padStart(12, '0'));
        const tag5050 = FormatDreamingCheckpointTag({
            ScopedUserTag: 'shared',
            ContentFingerprint: 'aaaaaaaaaaaaaaaa',
            CompletedSignatures: sigs5050,
            NoteScanCursor: null,
            RunScanCursor: null,
            AllWindowCompleted: false,
            Capped: false,
            Partial: true,
        });
        const progress5050 = ExtractPriorDreamingProgress(
            [{ ID: '99999999-9999-4999-8999-999999999907', StartedAt: new Date(), EndedAt: new Date(), AgentSummary: tag5050 }],
            'aaaaaaaaaaaaaaaa',
            [],
            [],
        );
        expect(progress5050.CompletedSampleHashes.size).toBe(5050);

        // 11g. Astra R5-M9: Long user-scoped ProblemKey (>200 chars) canonicalizes identically for pre-check & ledger!
        const longKey = `dream:${'cheese-cave-aging-policy-'.repeat(12)}:user:${user.ID}`;
        const canonicalKey = CanonicalizeCanonProposalProblemKey(longKey);
        expect(canonicalKey.length).toBeLessThanOrEqual(200);
        expect(
            await ComputeCanonProposalClaimHash('Create Note', null, canonicalKey, {
                TargetAgentID: AGENT_ID,
                UserID: user.ID,
            }),
        ).toBe(
            await ComputeCanonProposalClaimHash('Create Note', null, CanonicalizeCanonProposalProblemKey(longKey), {
                TargetAgentID: AGENT_ID,
                UserID: user.ID,
            }),
        );
        expect(canonicalKey).toBe(CanonicalizeCanonProposalProblemKey(canonicalKey));
        // Distinct suffix beyond 200 chars produces a DIFFERENT canonical key (hash-suffixed, never colliding on prefix truncation!)
        const otherLongKey = `dream:${'cheese-cave-aging-policy-'.repeat(12)}:user:99999999-9999-4999-8999-999999999999`;
        expect(CanonicalizeCanonProposalProblemKey(otherLongKey)).not.toBe(canonicalKey);

        // 11h. Opus R5-L4: Aborted/failed dreaming cycle after sample 1 completes persists partial checkpoint so
        //      next cycle does NOT re-bill sample 1 and still processes remaining samples! Also verify an
        //      untagged Failed cycle (0 completed samples) NEVER poisons legacy no-new-activity detection!
        const envPartial = makeDreamingEnv(6);
        const calledKeysPartial: string[] = [];
        let partialCallIdx = 0;
        const partialAbort = new AbortController();
        const partialFailFactory = () =>
            ({
                PreviewModelSelection: (p: { ID: string }) =>
                    p.ID === 'p-synth'
                        ? [{ ModelID: PROPOSER_MODEL_ID, HasCredentials: true }]
                        : [{ ModelID: FALSIFIER_MODEL_ID, HasCredentials: true }],
                ExecutePrompt: async (p: AIPromptParams) => {
                    partialCallIdx++;
                    const key = String((p.data as Record<string, unknown>)?.SampleKey ?? '');
                    calledKeysPartial.push(key);
                    if (partialCallIdx === 2) {
                        partialAbort.abort('Simulated mid-cycle cancellation during sample 2 after sample 1 completed');
                    }
                    return {
                        success: true,
                        result: { candidates: [] },
                        promptRun: { ID: `pr-part-${partialCallIdx}`, ModelID: PROPOSER_MODEL_ID, Cost: 0.01, TotalCost: 0.01 },
                    };
                },
                FlushPendingSaves: async () => undefined,
            }) as unknown as AIPromptRunner;
        await expect(
            dreaming.RunCycle(
                {
                    AgentID: AGENT_ID,
                    MaxSamples: 3,
                    MaxSampleScanRows: 40,
                    MaxCostUSD: 1.0,
                    AbortSignal: partialAbort.signal,
                    PromptRunnerFactory: partialFailFactory,
                },
                user,
                envPartial.provider,
            ),
        ).rejects.toThrow(/aborted|cancel/i);
        expect(envPartial.cycles[0]?.Status).toBe('Failed');
        expect(envPartial.cycles[0]?.AgentSummary).toContain('[v4|');
        const firstCompletedKey = calledKeysPartial[0];
        calledKeysPartial.length = 0;
        partialCallIdx = 10; // Succeed on subsequent calls
        const recoveryRes = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 3, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: partialFailFactory },
            user,
            envPartial.provider,
        );
        expect(recoveryRes.Executed).toBe(true);
        expect(calledKeysPartial).not.toContain(firstCompletedKey);
        envPartial.runViewSpy.mockRestore();

        // Also verify untagged Failed cycle with 0 completed samples does NOT poison next cycle as legacy AllCompleted!
        const envUntaggedFail = makeDreamingEnv(4);
        envUntaggedFail.cycles.push({
            ID: 'cycle-untagged-fail',
            Status: 'Failed',
            AgentSummary: 'Failed (ref: DEADBEEF).',
            StartedAt: new Date(Date.UTC(2026, 5, 1)).toISOString(),
        });
        const untaggedRecovery = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 2, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: partialFailFactory },
            user,
            envUntaggedFail.provider,
        );
        expect(untaggedRecovery.Executed).toBe(true);
        envUntaggedFail.runViewSpy.mockRestore();

        // 11i. Opus R5-M6: LoadExpiredPendingNotes excludes proposal-owned Pending notes (OriginProposalID IS NULL)!
        let capturedPendingFilter = '';
        const pendingCleanupProvider = { EntityByName: () => undefined } as unknown as IMetadataProvider;
        const pendingRvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValueOnce({
            RunView: vi.fn(async (p: { ExtraFilter?: string }) => {
                capturedPendingFilter = String(p.ExtraFilter ?? '');
                return { Success: true, Results: [], TotalRowCount: 0, RowCount: 0, ExecutionTime: 0, UserViewRunID: '', ErrorMessage: '' };
            }),
        } as unknown as RunView);
        await LoadExpiredPendingNotes('2026-07-01T00:00:00.000Z', user, pendingCleanupProvider);
        pendingRvSpy.mockRestore();
        expect(capturedPendingFilter).toContain('OriginProposalID IS NULL');

        // 11j. Opus R6-H1 / Astra R6-M2: Metadata-only ImportanceScore decay save (__mj_UpdatedAt bump,
        //      Note/Type/Status unchanged) produces ZERO paid dreaming samples and advances mwm cleanly!
        const decayEnv = makeDreamingEnv(3);
        let decayPromptCalls = 0;
        const countingFactory = () => {
            const inner = partialFailFactory();
            const origExec = inner.ExecutePrompt.bind(inner);
            return {
                ...inner,
                ExecutePrompt: async (p: AIPromptParams) => {
                    decayPromptCalls++;
                    return origExec(p);
                },
            } as unknown as AIPromptRunner;
        };
        const decayRes1 = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 10, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: countingFactory },
            user,
            decayEnv.provider,
        );
        expect(decayRes1.Executed).toBe(true);
        const callsAfterCycle1 = decayPromptCalls;
        // Simulate Memory Manager computeImportanceScores() bumping __mj_UpdatedAt on all notes without editing Note text!
        const decayTs = new Date(Date.UTC(2026, 5, 2, 0, 0, 0)).toISOString();
        for (const n of decayEnv.notes) {
            n.__mj_UpdatedAt = decayTs;
        }
        const decayRes2 = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 10, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: countingFactory },
            user,
            decayEnv.provider,
        );
        expect(decayRes2.Executed).toBe(false);
        expect(decayPromptCalls).toBe(callsAfterCycle1); // $0 spent on metadata-only saves!
        // Now genuinely edit Note 1 text -> MUST be detected and dreamed!
        decayEnv.notes[0].Note = 'Updated ICF cheese federation compliance procedure after audit';
        decayEnv.notes[0].__mj_UpdatedAt = new Date(Date.UTC(2026, 5, 3, 0, 0, 0)).toISOString();
        const decayRes3 = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 10, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: countingFactory },
            user,
            decayEnv.provider,
        );
        expect(decayRes3.Executed).toBe(true);
        expect(decayPromptCalls).toBeGreaterThan(callsAfterCycle1);

        // 11j-2. Astra R7-H4 / Opus R7-H1: Partial mutation checkpoint MUST NOT commit new `nh:` hashes
        //        before the mutation window finishes! Editing notes[0] with MaxSamples=1 MUST process
        //        pair 1 on Cycle 1 AND pair 2 on Cycle 2 instead of losing remaining pairs!
        decayEnv.notes[0].Note += ' v2';
        decayEnv.notes[0].__mj_UpdatedAt = new Date(Date.UTC(2026, 5, 4, 0, 0, 0)).toISOString();
        const runMutOne = () =>
            dreaming.RunCycle(
                { AgentID: AGENT_ID, MaxSamples: 1, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: countingFactory },
                user,
                decayEnv.provider,
            );
        expect((await runMutOne()).SamplesProcessed).toBe(1);
        expect((await runMutOne()).SamplesProcessed).toBe(1);

        // 11j-3. Astra R7-M4 / Opus R7-H2: Editing Note 0 AND rescoring Note 1 & Note 2 in the SAME
        //        mutation window MUST NOT strip Note 1/2 from anchors!
        decayEnv.notes[0].Note += ' v3';
        const sameWindowTs = new Date(Date.UTC(2026, 5, 5, 0, 0, 0)).toISOString();
        for (const n of decayEnv.notes) {
            n.__mj_UpdatedAt = sameWindowTs;
        }
        const sameWindowMut = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 10, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: countingFactory },
            user,
            decayEnv.provider,
        );
        expect(sameWindowMut.Executed).toBe(true);
        expect(sameWindowMut.SamplesProcessed).toBe(2);
        decayEnv.runViewSpy.mockRestore();

        // 11j-4. Opus R7-M3: Prior user-scoped V4 cycle OR untagged base-format cycle MUST NOT skip
        //        all existing notes on the first shared dreaming cycle!
        const scopeEnv = makeDreamingEnv(3);
        scopeEnv.cycles.push({
            ID: 'cyc-other-user',
            Status: 'Complete',
            StartedAt: new Date(Date.UTC(2026, 5, 2)).toISOString(),
            AgentSummary: 'Completed 1 sample(s). [v4|u:deadbeef|fp:0123456789abcdef|all:1|nc:|rc:|wm:|rwm:|capped:0|partial:0|done:|custom:0]',
        });
        scopeEnv.cycles.push({
            ID: 'cyc-untagged-base',
            Status: 'Complete',
            StartedAt: new Date(Date.UTC(2026, 5, 3)).toISOString(),
            AgentSummary: 'Completed 1 sample(s), generated 0 proposal(s).',
        });
        const firstSharedRes = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 10, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: countingFactory },
            user,
            scopeEnv.provider,
        );
        expect(firstSharedRes.Executed).toBe(true);
        expect(firstSharedRes.SamplesProcessed).toBeGreaterThan(0);
        scopeEnv.runViewSpy.mockRestore();

        // 11j-5. Opus R7-M4: Permanently failing pair is quarantined after 3 attempts and stops re-billing!
        const failEnv = makeDreamingEnv(2);
        let failPairCalls = 0;
        const alwaysFailFactory = () =>
            ({
                PreviewModelSelection: (p: { ID: string }) =>
                    p.ID === 'p-synth'
                        ? [{ ModelID: PROPOSER_MODEL_ID, HasCredentials: true }]
                        : [{ ModelID: FALSIFIER_MODEL_ID, HasCredentials: true }],
                ExecutePrompt: async () => {
                    failPairCalls++;
                    return {
                        success: false,
                        errorMessage: 'Provider content filter refused',
                        promptRun: { ID: `pr-fail-${failPairCalls}`, ModelID: PROPOSER_MODEL_ID, Cost: 0.01, TotalCost: 0.01 },
                    };
                },
                FlushPendingSaves: async () => undefined,
            }) as unknown as AIPromptRunner;
        for (let attempt = 1; attempt <= 3; attempt++) {
            await dreaming.RunCycle(
                { AgentID: AGENT_ID, MaxSamples: 5, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: alwaysFailFactory },
                user,
                failEnv.provider,
            );
        }
        expect(failPairCalls).toBe(3);
        const fourthAttempt = await dreaming.RunCycle(
            { AgentID: AGENT_ID, MaxSamples: 5, MaxSampleScanRows: 40, MaxCostUSD: 1.0, PromptRunnerFactory: alwaysFailFactory },
            user,
            failEnv.provider,
        );
        expect(fourthAttempt.Executed).toBe(false);
        expect(failPairCalls).toBe(3); // Quarantined after 3 attempts -> $0 further spend!
        failEnv.runViewSpy.mockRestore();

        // 11k. Astra R6-M3: Full-precision (>3 fractional digits) cursor uses lossless keyset comparison
        //      so a genuine second edit to the same note within the same millisecond is NOT excluded!
        const subMsClause = BuildKeysetAfterClause(
            { CreatedAtIso: '2026-06-01T00:00:00.0001000Z', ID: 'note-same-1', SameMsIDs: ['note-same-1'] },
            '__mj_UpdatedAt',
        );
        expect(subMsClause).not.toContain('NOT IN');
        expect(subMsClause).toContain("2026-06-01T00:00:00.0001000Z");

        // 11l. Astra R6-H4 / Opus R6-L5: Failed provider-scoped catalog load throws & does NOT poison cache!
        const primaryProvider = { InstanceConnectionString: 'conn-primary-a' } as unknown as IMetadataProvider;
        const flakyProvider = {
            InstanceConnectionString: 'conn-flaky-b',
            Entities: [{ ID: 'e-steps', Name: 'MJ: AI Agent Steps' }, { ID: 'e-paths', Name: 'MJ: AI Agent Step Paths' }],
            EntityByName: (name: string) =>
                name === 'MJ: AI Agent Steps' || name === 'MJ: AI Agent Step Paths' ? { ID: name, Name: name } : undefined,
        } as unknown as IMetadataProvider;
        const origAIEngineProvider = (AIEngine.Instance as unknown as { ProviderToUse?: IMetadataProvider }).ProviderToUse;
        (AIEngine.Instance as unknown as { ProviderToUse?: IMetadataProvider }).ProviderToUse = primaryProvider;
        let failPaths = true;
        const flakyRvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (p: { EntityName: string }) => {
                if (p.EntityName === 'MJ: AI Agent Step Paths' && failPaths) {
                    return { Success: false, Results: [], ErrorMessage: 'Transient DB timeout' };
                }
                if (p.EntityName === 'MJ: AI Agent Step Paths') {
                    return { Success: true, Results: [{ ID: 'path-1', OriginStepID: 's1', DestinationStepID: 's2' }] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        try {
            await expect(EnsureProviderScopedAICatalog(flakyProvider, user)).rejects.toThrow(/MJ: AI Agent Step Paths/i);
            failPaths = false;
            const recovered = await EnsureProviderScopedAICatalog(flakyProvider, user);
            expect(recovered.GetPathsFromStep('s1')).toHaveLength(1);
        } finally {
            (AIEngine.Instance as unknown as { ProviderToUse?: IMetadataProvider }).ProviderToUse = origAIEngineProvider;
            flakyRvSpy.mockRestore();
        }
        // Sanity check note content hash helper exported cleanly
        const hMap = MergeNoteContentHashes(undefined, [{ ID: 'n1', Note: 'hello', Type: 'Preference', Status: 'Active' }]);
        expect(hMap.size).toBe(1);
        expect(ComputeDreamingNoteContentHash({ Note: 'hello', Type: 'Preference', Status: 'Active' })).toMatch(/^[0-9a-f]{8}$/);
    });

    it('Round 8 hardening (Opus C1/H1/M1/M2/M3/L3, Astra H1/H2/M1/M2/M3/M4/M5): primary & secondary Flow actions/types, mwm preservation, same-ms bulk mutations, ID| Record Changes, and budget vs unknown-cost quarantine', async () => {
        const user = { ID: 'u-icf-r8', Name: 'Claire Dubois', Email: 'claire.dubois@cheese-federation.org', Type: 'User' } as unknown as UserInfo;

        // 1. Opus R8-C1 / Astra R8-H1, H2, M1: Primary DB resolves actions cleanly via ActionEngineBase;
        //    Secondary DB B resolves B-only actions in CompileFlowAgentToTaskGraph AND B-only AgentTypes!
        const providerA = {
            InstanceConnectionString: 'mssql://primary-db-a/MJ',
            EntityByName: (name: string) => ({ ID: name, Name: name }),
        } as unknown as IMetadataProvider;
        const actionA = { ID: 'a0000000-0000-4000-8000-000000000001', Name: 'ICF: Action A', Status: 'Active' } as unknown as MJActionEntityExtended;
        const aiProvSpy = vi.spyOn(AIEngineBase.Instance, 'ProviderToUse', 'get').mockReturnValue(providerA);
        const aiLoadedSpy = vi.spyOn(AIEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        const actProvSpy = vi.spyOn(ActionEngineBase.Instance, 'ProviderToUse', 'get').mockReturnValue(providerA);
        const actListSpy = vi.spyOn(ActionEngineBase.Instance, 'Actions', 'get').mockReturnValue([actionA]);
        try {
            await EnsureProviderScopedAICatalog(providerA, user);
            expect(GetProviderScopedActions(providerA)).toEqual([actionA]);
            expect(GetFlowStepActionsForProvider(providerA)).toEqual([actionA]);

            const stepIdB = 'b0000000-0000-4000-8000-000000000010';
            const agentIdB = 'b0000000-0000-4000-8000-000000000020';
            const typeIdB = 'b0000000-0000-4000-8000-000000000030';
            const rowsB: Record<string, object[]> = {
                'MJ: Actions': [{ ID: actionA.ID, Name: 'ICF: Action B', Status: 'Active' }],
                'MJ: AI Agent Types': [{ ID: typeIdB, Name: 'Flow-B', DriverClass: 'FlowAgentType' }],
                'MJ: AI Agents': [{ ID: agentIdB, Name: 'ICF Flow B', TypeID: typeIdB, Status: 'Active', DriverClass: null, BaseAgentID: null }],
                'MJ: AI Agent Steps': [{ ID: stepIdB, Name: 'Step B', AgentID: agentIdB, ActionID: actionA.ID, Status: 'Active', StartingStep: true, StepType: 'Action' }],
            };
            const providerB = {
                InstanceConnectionString: 'postgres://secondary-db-b/MJ',
                EntityByName: (name: string) => ({ ID: name, Name: name }),
            } as unknown as IMetadataProvider;
            const rvBSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn(async (p: { EntityName: string }) => ({ Success: true, Results: rowsB[p.EntityName] ?? [] })),
            } as unknown as RunView);
            try {
                await EnsureProviderScopedAICatalog(providerB, user);
                const compiledB = CompileFlowAgentToTaskGraph(agentIdB, 'ICF Flow B', undefined, undefined, providerB, user);
                expect(compiledB.Success).toBe(true);
                expect(compiledB.Spec?.tasks[0]?.configuration).toMatchObject({ actionName: 'ICF: Action B' });
                expect(GetProviderScopedAgentTypes(providerB, user).some((t) => t.ID === typeIdB)).toBe(true);
                const effB = ResolveProviderScopedEffectiveAgentProperties(
                    { ID: agentIdB, TypeID: typeIdB, DriverClass: null, BaseAgentID: null },
                    providerB,
                    user,
                );
                expect(effB?.TypeID).toBe(typeIdB);
            } finally {
                rvBSpy.mockRestore();
            }
        } finally {
            aiProvSpy.mockRestore();
            aiLoadedSpy.mockRestore();
            actProvSpy.mockRestore();
            actListSpy.mockRestore();
        }

        // 2. Opus R8-H1 / Astra R8-M2: New note creation at 03:00 MUST NOT advance prior mwm (01:00) past an unscanned 02:00 edit!
        const atHour = (h: number) => `2026-06-01T0${h}:00:00.000Z`;
        const mark = { CreatedAtIso: atHour(1), ID: 'c0000000-0000-4000-8000-000000000001' };
        const priorSummary = FormatDreamingCheckpointTag({
            ScopedUserTag: 'shared',
            ContentFingerprint: '0'.repeat(16),
            CompletedSignatures: [],
            NoteScanCursor: null,
            RunScanCursor: null,
            CompletedNoteWatermark: mark,
            CompletedMutationWatermark: mark,
            AllWindowCompleted: true,
            Capped: false,
            Partial: false,
        });
        const newerNote = {
            ID: 'c0000000-0000-4000-8000-000000000002',
            AgentID: AGENT_ID,
            Type: 'Preference',
            Status: 'Active',
            Note: 'Newer ICF note',
            __mj_CreatedAt: atHour(3),
            __mj_UpdatedAt: atHour(3),
        };
        const mwmProvider = {
            EntityByName: (name: string) => ({ ID: name, Name: name }),
        } as unknown as IMetadataProvider;
        const mwmRunView = vi.fn(async (p: { EntityName: string; OrderBy?: string }) => {
            if (p.EntityName === 'MJ: AI Agent Learning Cycles') {
                return { Success: true, Results: [{ ID: 'cyc-r8-mwm', Status: 'Complete', AgentSummary: priorSummary, StartedAt: atHour(1), EndedAt: atHour(1) }] };
            }
            if (p.EntityName === 'MJ: AI Agent Notes' && p.OrderBy === '[__mj_CreatedAt] ASC, [ID] ASC') {
                return { Success: true, Results: [newerNote] };
            }
            return { Success: true, Results: [] };
        });
        const mwmRvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: mwmRunView,
            RunViews: vi.fn(async (list: Array<{ EntityName: string; OrderBy?: string }>) => Promise.all(list.map((q) => mwmRunView(q)))),
        } as unknown as RunView);
        try {
            const sampledMwm = await SampleDreamingCandidatesFromDatabase({
                AgentID: AGENT_ID,
                MaxSamples: 5,
                MaxScanRows: 40,
                ScopedUserID: null,
                ScopedCompanyID: null,
                ContextUser: user,
                Provider: mwmProvider,
            });
            expect(sampledMwm.WindowEndMutationCursor?.CreatedAtIso).toBe(atHour(1));
        } finally {
            mwmRvSpy.mockRestore();
        }

        // 3. Opus R8-M1 / Astra R8-M3: Bulk same-ms boundary rows reserve extra fetch slots so later edits are never starved!
        const bulkTs = '2026-06-01T05:00:00.000Z';
        const bulkCoveredIds = [
            'c1000000-0000-4000-8000-000000000001',
            'c1000000-0000-4000-8000-000000000002',
            'c1000000-0000-4000-8000-000000000003',
        ];
        const bulkLaterId = 'c1000000-0000-4000-8000-000000000004';
        const bulkAnchorId = 'c1000000-0000-4000-8000-000000000099';
        const bulkRows = [
            ...bulkCoveredIds.map((id, i) => ({
                ID: id,
                AgentID: AGENT_ID,
                Type: 'Preference',
                Status: 'Active',
                Note: `Covered bulk note ${i}`,
                __mj_CreatedAt: '2026-06-01T01:00:00.000Z',
                __mj_UpdatedAt: bulkTs,
            })),
            {
                ID: bulkLaterId,
                AgentID: AGENT_ID,
                Type: 'Preference',
                Status: 'Active',
                Note: 'Later edited ICF note #4 that MUST NOT starve!',
                __mj_CreatedAt: '2026-06-01T01:00:00.000Z',
                __mj_UpdatedAt: '2026-06-01T06:00:00.000Z',
            },
        ];
        const bulkPriorHashes = MergeNoteContentHashes(undefined, bulkRows.slice(0, 3));
        const bulkSummary = FormatDreamingCheckpointTag({
            ScopedUserTag: 'shared',
            ContentFingerprint: '0'.repeat(16),
            CompletedSignatures: [],
            NoteScanCursor: null,
            RunScanCursor: null,
            CompletedNoteWatermark: { CreatedAtIso: '2026-06-01T02:00:00.000Z', ID: bulkAnchorId },
            CompletedMutationWatermark: { CreatedAtIso: bulkTs, ID: bulkCoveredIds[2], SameMsIDs: bulkCoveredIds },
            NoteContentHashes: bulkPriorHashes,
            AllWindowCompleted: true,
            Capped: false,
            Partial: false,
        });
        const bulkRv = vi.fn(async (p: { EntityName: string; OrderBy?: string; MaxRows?: number; ExtraFilter?: string }) => {
            if (p.EntityName === 'MJ: AI Agent Learning Cycles') {
                return { Success: true, Results: [{ ID: 'cyc-bulk', Status: 'Complete', AgentSummary: bulkSummary, StartedAt: bulkTs, EndedAt: bulkTs }] };
            }
            if (p.EntityName === 'MJ: AI Agent Notes' && p.OrderBy === '[__mj_UpdatedAt] ASC, [ID] ASC') {
                return { Success: true, Results: bulkRows.slice(0, p.MaxRows ?? 40) };
            }
            if (p.EntityName === 'MJ: AI Agent Notes' && p.OrderBy === '[__mj_CreatedAt] DESC, [ID] DESC') {
                return { Success: true, Results: [{ ID: bulkAnchorId, AgentID: AGENT_ID, Type: 'Preference', Status: 'Active', Note: 'Anchor note', __mj_CreatedAt: '2026-06-01T01:00:00.000Z', __mj_UpdatedAt: '2026-06-01T01:00:00.000Z' }] };
            }
            if (p.EntityName === 'MJ: Record Changes') {
                const isCreate = p.ExtraFilter?.includes("= 'Create'");
                if (isCreate) {
                    return {
                        Success: true,
                        Results: [
                            { RecordID: `ID|${bulkLaterId}`, UserID: '31000000-0000-4000-8000-000000000001' },
                            { RecordID: `ID|${bulkAnchorId}`, UserID: '31000000-0000-4000-8000-000000000002' },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }
            if (p.EntityName === 'MJ: Users') {
                return {
                    Success: true,
                    Results: [
                        { ID: '31000000-0000-4000-8000-000000000001', Name: 'Claire Dubois', Type: 'User', IsActive: true },
                        { ID: '31000000-0000-4000-8000-000000000002', Name: 'Marc Moreau', Type: 'User', IsActive: true },
                    ],
                };
            }
            return { Success: true, Results: [] };
        });
        const bulkRvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: bulkRv,
            RunViews: vi.fn(async (list: Array<{ EntityName: string }>) => Promise.all(list.map((q) => bulkRv(q)))),
        } as unknown as RunView);
        try {
            const bulkSampled = await SampleDreamingCandidatesFromDatabase({
                AgentID: AGENT_ID,
                MaxSamples: 5,
                MaxScanRows: 2, // Smaller than the 3 covered same-ms rows!
                ScopedUserID: null,
                ScopedCompanyID: null,
                ContextUser: user,
                Provider: mwmProvider,
            });
            expect(bulkSampled.NoNewActivitySinceLastCycle).toBe(false);
            expect(bulkSampled.Samples.some((s) => s.Key.includes(bulkLaterId))).toBe(true);
        } finally {
            bulkRvSpy.mockRestore();
        }

        // 4. Opus R8-M3 / Astra R8-M4: Evicted-note MJ: Record Changes fallback matches `ID|<uuid>` format!
        const evictedNoteId = 'c2000000-0000-4000-8000-000000000001';
        const rcFallbackSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (p: { EntityName: string; ExtraFilter?: string }) => {
                expect(p.ExtraFilter).toContain(`'id|${evictedNoteId}'`);
                return {
                    Success: true,
                    Results: [
                        {
                            RecordID: `ID|${evictedNoteId.toUpperCase()}`,
                            ChangesJSON: JSON.stringify({ ImportanceScore: { oldValue: 0.5, newValue: 0.8 } }),
                        },
                    ],
                };
            }),
        } as unknown as RunView);
        try {
            const filteredEvicted = await FilterSemanticallyMutatedNotesWithRecordChanges({
                Notes: [{ ID: evictedNoteId, Type: 'Preference', Status: 'Active', Note: 'Unchanged ICF rule', SourceConversationID: null }],
                PriorHashes: new Map(), // Evicted from 2,000-entry LRU!
                SinceIso: '2026-06-01T00:00:00.000Z',
                ContextUser: user,
                Provider: mwmProvider,
            });
            expect(filteredEvicted).toHaveLength(0);
        } finally {
            rcFallbackSpy.mockRestore();
        }

        // 5. Astra R8-M5 & Opus R8-M2: Budget-cap deferral does NOT increment fa: (healthy sample succeeds
        //    once cap is raised), whereas falsifier indeterminate-cost failures DO increment fa: until quarantined!
        const dreamingSvc = new CanonDreamingCycleService();
        const savedSummaries: string[] = [];
        const makeBudgetQuarantineEnv = () => {
            savedSummaries.length = 0;
            const n1 = 'c3000000-0000-4000-8000-000000000001';
            const n2 = 'c3000000-0000-4000-8000-000000000002';
            const noteRows = [
                { ID: n1, AgentID: AGENT_ID, UserID: null, CompanyID: null, PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, SecondaryScopes: null, Type: 'Preference', Status: 'Active', Note: 'Aged Comte wheels require ninety percent limestone cellar humidity.', SourceConversationID: 'conv-a', __mj_CreatedAt: '2026-06-01T00:00:00.000Z', __mj_UpdatedAt: '2026-06-01T00:00:00.000Z' },
                { ID: n2, AgentID: AGENT_ID, UserID: null, CompanyID: null, PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, SecondaryScopes: null, Type: 'Constraint', Status: 'Active', Note: 'Export customs manifests must list cooperative dairy batch certificates.', SourceConversationID: 'conv-b', __mj_CreatedAt: '2026-06-01T00:01:00.000Z', __mj_UpdatedAt: '2026-06-01T00:01:00.000Z' },
            ];
            const cycles: Array<{ ID: string; Status: string; AgentSummary: string; StartedAt: string; EndedAt: string }> = [];
            const envProvider = {
                Applications: [{ ID: 'app-kh', Name: 'Knowledge Hub' }],
                Entities: [
                    { ID: 'e-notes', Name: 'MJ: AI Agent Notes' },
                    { ID: 'e-rc', Name: 'MJ: Record Changes' },
                    { ID: 'e-users', Name: 'MJ: Users' },
                    { ID: 'e-props', Name: 'MJ: AI Agent Learning Cycle Proposals' },
                    { ID: 'e-cyc', Name: 'MJ: AI Agent Learning Cycles' },
                ],
                EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
                RunView: (p: { EntityName: string; ExtraFilter?: string }) => envRv(p),
                RunViews: (list: Array<{ EntityName: string; ExtraFilter?: string }>) => Promise.all(list.map((q) => envRv(q))),
                GetEntityObject: vi.fn(async (entityName: string) => {
                    if (entityName === 'MJ: AI Agent Learning Cycles') {
                        const row = {
                            ID: `cyc-bq-${cycles.length + 1}`,
                            Status: 'In-Progress',
                            AgentSummary: '',
                            StartedAt: new Date('2026-06-01T01:00:00.000Z'),
                            EndedAt: new Date('2026-06-01T01:01:00.000Z'),
                            NewRecord: () => undefined,
                            Save: vi.fn(async () => {
                                if (row.Status === 'Complete' || row.Status === 'Failed') {
                                    savedSummaries.push(row.AgentSummary);
                                    cycles.unshift({
                                        ID: row.ID,
                                        Status: row.Status,
                                        AgentSummary: row.AgentSummary,
                                        StartedAt: '2026-06-01T01:00:00.000Z',
                                        EndedAt: '2026-06-01T01:01:00.000Z',
                                    });
                                }
                                return true;
                            }),
                        };
                        return row;
                    }
                    return { ID: 'obj-1', NewRecord: () => undefined, Save: async () => true };
                }),
            } as unknown as IMetadataProvider;
            const envRv = vi.fn(async (p: { EntityName: string; ExtraFilter?: string }) => {
                if (p.EntityName === 'MJ: AI Agent Learning Cycles') return { Success: true, Results: [...cycles] };
                if (p.EntityName === 'MJ: AI Agent Notes') {
                    if (p.ExtraFilter?.includes('[__mj_UpdatedAt] > [__mj_CreatedAt]')) return { Success: true, Results: [] };
                    return { Success: true, Results: [...noteRows] };
                }
                if (p.EntityName === 'MJ: Record Changes') {
                    return {
                        Success: true,
                        Results: [
                            { RecordID: `ID|${n1}`, UserID: '31000000-0000-4000-8000-000000000001' },
                            { RecordID: `ID|${n2}`, UserID: '31000000-0000-4000-8000-000000000002' },
                        ],
                    };
                }
                if (p.EntityName === 'MJ: Users') {
                    return {
                        Success: true,
                        Results: [
                            { ID: '31000000-0000-4000-8000-000000000001', Name: 'Claire Dubois', Email: 'claire.dubois@cheese-federation.org', Type: 'User', IsActive: true },
                            { ID: '31000000-0000-4000-8000-000000000002', Name: 'Marc Moreau', Email: 'marc.moreau@cheese-federation.org', Type: 'User', IsActive: true },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            });
            const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: envRv,
                RunViews: vi.fn(async (list: Array<{ EntityName: string; ExtraFilter?: string }>) => Promise.all(list.map((q) => envRv(q)))),
            } as unknown as RunView);
            return { provider: envProvider, rvSpy };
        };

        const origPrompts = AIEngine.Instance.Prompts;
        const origPromptModels = AIEngine.Instance.PromptModels;
        const origModels = AIEngine.Instance.Models;
        const origLoaded = AIEngine.Instance.Loaded;
        Object.defineProperty(AIEngine.Instance, 'Loaded', { configurable: true, get: () => true });
        Object.defineProperty(AIEngine.Instance, 'Prompts', {
            configurable: true,
            get: () => [
                { ID: 'p-synth-bq', Name: CANON_DREAMING_SYNTHESIZER_PROMPT_NAME, Status: 'Active' },
                { ID: 'p-fals-bq', Name: CANON_DREAMING_FALSIFIER_PROMPT_NAME, Status: 'Active' },
            ],
        });
        Object.defineProperty(AIEngine.Instance, 'PromptModels', {
            configurable: true,
            get: () => [
                { PromptID: 'p-synth-bq', ModelID: '10000000-0000-4000-8000-000000000011', Status: 'Active', Priority: 1 },
                { PromptID: 'p-fals-bq', ModelID: '10000000-0000-4000-8000-000000000022', Status: 'Active', Priority: 1 },
            ],
        });
        const origModelTypes = AIEngine.Instance.ModelTypes;
        Object.defineProperty(AIEngine.Instance, 'ModelTypes', {
            configurable: true,
            get: () => [{ ID: 'mt-llm-bq', Name: 'LLM' }],
        });
        Object.defineProperty(AIEngine.Instance, 'Models', {
            configurable: true,
            get: () => [
                { ID: '10000000-0000-4000-8000-000000000011', Name: 'Proposer', AIModelTypeID: 'mt-llm-bq', Status: 'Active', IsActive: true },
                { ID: '10000000-0000-4000-8000-000000000022', Name: 'Falsifier', AIModelTypeID: 'mt-llm-bq', Status: 'Active', IsActive: true },
            ],
        });
        const sysUserSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue({
            ID: '00000000-0000-0000-0000-000000000001',
            Name: 'System',
            Email: 'system@cheese-federation.org',
            Type: 'Owner',
        } as unknown as UserInfo);
        const settingsSpy = vi.spyOn(ApplicationSettingEngine, 'GetProviderInstance').mockReturnValue({
            Loaded: true,
            Config: vi.fn(async () => undefined),
            GetSetting: (k: string) =>
                k === CANON_CONTEXT_SETTING_KEYS.DreamingEnabled
                    ? 'true'
                    : k === CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD
                      ? '2.0'
                      : undefined,
        } as unknown as ApplicationSettingEngine);
        try {
            // 5a. Astra R8-M5: 3 tight-budget cycles ($0.50 synth hits $0.50 cap) leave fa: empty -> 4th cycle ($2.00 cap) runs falsifier!
            const bqEnv = makeBudgetQuarantineEnv();
            let falsifierRan = false;
            const budgetFactory = () =>
                ({
                    PreviewModelSelection: (p: { ID: string }) =>
                        p.ID === 'p-synth-bq'
                            ? [{ ModelID: '10000000-0000-4000-8000-000000000011', HasCredentials: true }]
                            : [{ ModelID: '10000000-0000-4000-8000-000000000022', HasCredentials: true }],
                    ExecutePrompt: async (p: { prompt?: { ID?: string } }) => {
                        if (p.prompt?.ID === 'p-synth-bq') {
                            return {
                                success: true,
                                result: {
                                    candidates: [{
                                        proposalType: 'Create Note',
                                        title: 'ICF Cave Humidity',
                                        claim: 'Check humidity daily',
                                        rationale: 'Corroborated',
                                        problemKey: 'icf:humidity-budget',
                                        proposedPayload: { type: 'Preference', note: 'Check humidity daily' },
                                    }],
                                },
                                promptRun: { ID: 'pr-s', ModelID: '10000000-0000-4000-8000-000000000011', Cost: 0.5, TotalCost: 0.5 },
                            };
                        }
                        falsifierRan = true;
                        return {
                            success: true,
                            result: { verdict: 'Rejected', critique: 'Insufficient evidence', gateProbability: 0.2 },
                            promptRun: { ID: 'pr-f', ModelID: '10000000-0000-4000-8000-000000000022', Cost: 0.1, TotalCost: 0.1 },
                        };
                    },
                    FlushPendingSaves: async () => undefined,
                }) as unknown as AIPromptRunner;
            try {
                for (let i = 0; i < 3; i++) {
                    const r = await dreamingSvc.RunCycle(
                        { AgentID: AGENT_ID, MaxCostUSD: 0.5, DryRun: false, PromptRunnerFactory: budgetFactory },
                        user,
                        bqEnv.provider,
                    );
                    expect({
                        Executed: r.Executed,
                        SkippedCode: r.SkippedCode,
                        SkippedReason: r.SkippedReason,
                        StoppedAtCostCap: r.StoppedAtCostCap,
                        PartialFailureCount: r.PartialFailureCount,
                    }).toEqual({
                        Executed: true,
                        SkippedCode: undefined,
                        SkippedReason: undefined,
                        StoppedAtCostCap: true,
                        PartialFailureCount: 0,
                    });
                    expect(savedSummaries[savedSummaries.length - 1]).not.toContain('|fa:');
                }
                const cycle4 = await dreamingSvc.RunCycle(
                    { AgentID: AGENT_ID, MaxCostUSD: 2.0, DryRun: false, PromptRunnerFactory: budgetFactory },
                    user,
                    bqEnv.provider,
                );
                expect(cycle4.Executed).toBe(true);
                expect(falsifierRan).toBe(true);
            } finally {
                bqEnv.rvSpy.mockRestore();
            }

            // 5b. Opus R8-M2: Falsifier indeterminate-cost failure DOES increment fa: and quarantines after 3 attempts!
            const unkEnv = makeBudgetQuarantineEnv();
            let unkSynthCalls = 0;
            const unkFactory = () =>
                ({
                    PreviewModelSelection: (p: { ID: string }) =>
                        p.ID === 'p-synth-bq'
                            ? [{ ModelID: '10000000-0000-4000-8000-000000000011', HasCredentials: true }]
                            : [{ ModelID: '10000000-0000-4000-8000-000000000022', HasCredentials: true }],
                    ExecutePrompt: async (p: { prompt?: { ID?: string } }) => {
                        if (p.prompt?.ID === 'p-synth-bq') {
                            unkSynthCalls++;
                            return {
                                success: true,
                                result: {
                                    candidates: [{
                                        proposalType: 'Create Note',
                                        title: 'ICF Bad Pair',
                                        claim: 'Triggers falsifier crash',
                                        rationale: 'Corroborated',
                                        problemKey: 'icf:falsifier-crash',
                                        proposedPayload: { type: 'Preference', note: 'Triggers falsifier crash' },
                                    }],
                                },
                                promptRun: { ID: `pr-su-${unkSynthCalls}`, ModelID: '10000000-0000-4000-8000-000000000011', Cost: 0.05, TotalCost: 0.05 },
                            };
                        }
                        throw new Error('Upstream falsifier 502 with indeterminate billing');
                    },
                    FlushPendingSaves: async () => undefined,
                }) as unknown as AIPromptRunner;
            try {
                for (let i = 0; i < 3; i++) {
                    const r = await dreamingSvc.RunCycle(
                        { AgentID: AGENT_ID, MaxCostUSD: 2.0, DryRun: false, PromptRunnerFactory: unkFactory },
                        user,
                        unkEnv.provider,
                    );
                    expect(r.StoppedForUnknownCost).toBe(true);
                    expect(r.PartialFailureCount).toBe(1);
                }
                expect(unkSynthCalls).toBe(3);
                const cycle4Unk = await dreamingSvc.RunCycle(
                    { AgentID: AGENT_ID, MaxCostUSD: 2.0, DryRun: false, PromptRunnerFactory: unkFactory },
                    user,
                    unkEnv.provider,
                );
                expect(cycle4Unk.Executed).toBe(false);
                expect(unkSynthCalls).toBe(3); // Quarantined after 3 indeterminate-cost falsifier failures!
            } finally {
                unkEnv.rvSpy.mockRestore();
            }
        } finally {
            sysUserSpy.mockRestore();
            settingsSpy.mockRestore();
            Object.defineProperty(AIEngine.Instance, 'Loaded', { configurable: true, get: () => origLoaded });
            Object.defineProperty(AIEngine.Instance, 'Prompts', { configurable: true, get: () => origPrompts });
            Object.defineProperty(AIEngine.Instance, 'PromptModels', { configurable: true, get: () => origPromptModels });
            Object.defineProperty(AIEngine.Instance, 'Models', { configurable: true, get: () => origModels });
            Object.defineProperty(AIEngine.Instance, 'ModelTypes', { configurable: true, get: () => origModelTypes });
        }
    });

    it('Round 9 hardening (Opus #2/#3, Astra H1/M1/M2/M3/M4): provider-B flow action precedence, derived Flow type inheritance, provider-scoped memory defaults, window-1 cost-cap mwm, scope-change Record Changes, unknown-cost quarantine, and MaxScanRows=1/2 mutation anchors', async () => {
        const user = { ID: 'u-icf-r9', Name: 'Claire Dubois', Email: 'claire.dubois@cheese-federation.org', Type: 'User' } as unknown as UserInfo;

        // 1. Astra R9-H1, M1, M2: Provider B Flow action wins over Provider A collision; derived Flow agent inherits TypeID;
        //    Provider B memory eligibility ignores Provider A's opposing defaults!
        const providerA = {
            InstanceConnectionString: 'mssql://r9-primary-a.invalid/MJ',
            EntityByName: (name: string) => ({ ID: name, Name: name }),
        } as unknown as IMetadataProvider;
        const sharedActionId = 'a9000000-0000-4000-8000-000000000001';
        const actionA = { ID: sharedActionId, Name: 'ICF: Action A', DriverClass: 'DriverA', Status: 'Active' } as unknown as MJActionEntityExtended;
        const aiProvSpy = vi.spyOn(AIEngineBase.Instance, 'ProviderToUse', 'get').mockReturnValue(providerA);
        const aiLoadedSpy = vi.spyOn(AIEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        const aiResolveSpy = vi.spyOn(AIEngine.Instance, 'ResolveEffectiveAgentProperties').mockReturnValue({
            InjectNotes: false,
            InjectExamples: false,
        } as unknown as ReturnType<typeof AIEngine.Instance.ResolveEffectiveAgentProperties>);
        const actProvSpy = vi.spyOn(ActionEngineBase.Instance, 'ProviderToUse', 'get').mockReturnValue(providerA);
        const actListSpy = vi.spyOn(ActionEngineBase.Instance, 'Actions', 'get').mockReturnValue([actionA]);
        try {
            const agentIdB = 'b9000000-0000-4000-8000-000000000020';
            const derivedAgentIdB = 'b9000000-0000-4000-8000-000000000021';
            const typeIdB = 'b9000000-0000-4000-8000-000000000030';
            const catIdB = 'b9000000-0000-4000-8000-000000000040';
            const stepIdB = 'b9000000-0000-4000-8000-000000000050';
            const actionB = { ID: sharedActionId, Name: 'ICF: Action B', DriverClass: 'DriverB', Status: 'Active' } as unknown as MJActionEntityExtended;
            const rowsB: Record<string, object[]> = {
                'MJ: Actions': [actionB],
                'MJ: AI Agent Types': [{ ID: typeIdB, Name: 'Flow', DriverClass: 'FlowAgentType', DefaultAgentConfiguration: JSON.stringify({ memory: { injectNotes: false } }) }],
                'MJ: AI Agent Categories': [{ ID: catIdB, Name: 'ICF Learning', ParentID: null, DefaultConfiguration: JSON.stringify({ memory: { injectNotes: true } }) }],
                'MJ: AI Agents': [
                    { ID: agentIdB, Name: 'ICF Base Flow B', TypeID: typeIdB, CategoryID: catIdB, Status: 'Active', BaseAgentID: null, InjectNotes: true, InjectExamples: false },
                    { ID: derivedAgentIdB, Name: 'ICF Derived Flow B', TypeID: null, CategoryID: null, Status: 'Active', BaseAgentID: agentIdB, InstantiationMode: 'Shared', InjectNotes: true, InjectExamples: false },
                ],
                'MJ: AI Agent Steps': [{ ID: stepIdB, Name: 'Step B', AgentID: agentIdB, ActionID: sharedActionId, Status: 'Active', StartingStep: true, StepType: 'Action' }],
                'MJ: Application Settings': [{ ID: 'set-r9', Name: 'AgentLearning.CycleWorkflow', Value: 'ICF Derived Flow B', ApplicationID: null }],
            };
            const providerB = {
                InstanceConnectionString: 'postgres://r9-secondary-b.invalid/MJ',
                EntityByName: (name: string) => ({ ID: name, Name: name }),
            } as unknown as IMetadataProvider;
            const rvBSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn(async (p: { EntityName: string; ExtraFilter?: string }) => {
                    const all = rowsB[p.EntityName] ?? [];
                    if (p.EntityName === 'MJ: AI Agents' && p.ExtraFilter?.includes('ICF Derived Flow B')) {
                        return { Success: true, Results: [rowsB['MJ: AI Agents'][1]] };
                    }
                    return { Success: true, Results: all };
                }),
            } as unknown as RunView);
            try {
                await EnsureProviderScopedAICatalog(providerB, user);
                // H1: Provider B flow action replaces Provider A collision in GetAvailableActionsForAgent AND ResolveScopedActionEntity!
                const ctx = CreateMockAgentRunContext({
                    ActiveProvider: providerB,
                    ExecuteParams: { contextUser: user } as unknown as Parameters<typeof CreateMockAgentRunContext>[0]['ExecuteParams'],
                    Hooks: { GetEffectiveActionsForValidation: () => [actionA] },
                });
                expect(ctx.ActionsHelper.GetAvailableActionsForAgent(ctx, agentIdB).map((a) => a.Name)).toEqual(['ICF: Action B']);
                const picked = ResolveScopedActionEntity(
                    { name: 'ICF: Action A', params: {}, actionId: sharedActionId } as unknown as { name: string; params: Record<string, unknown> },
                    [actionB],
                    [actionA],
                    (n, pool) => pool.find((a) => a.Name === n),
                );
                expect(picked?.DriverClass).toBe('DriverB');

                // M1: Derived Flow agent (TypeID=null, BaseAgentID->Flow) resolves cleanly as 'Flow' on Provider B!
                const resolvedFlow = await ResolveConfiguredWorkflow({
                    Provider: providerB,
                    ContextUser: user,
                    SettingName: 'AgentLearning.CycleWorkflow',
                    DefaultWorkflowName: 'Agent Learning: Canon Cycle Workflow',
                    RequiredAgentTypeName: 'Flow',
                });
                expect(resolvedFlow.Found).toBe(true);
                expect(resolvedFlow.Agent?.ID).toBe(derivedAgentIdB);

                // M2: Memory eligibility evaluates Provider B's category/base cascade (InjectNotes=true), NOT Provider A's mocked false!
                const derivedAgentB = rowsB['MJ: AI Agents'][1] as unknown as MJAIAgentEntityExtended;
                expect(IsAgentMemoryEligible(derivedAgentB, { Provider: providerB, ContextUser: user })).toBe(true);
                expect(IsAgentMemoryEligible(derivedAgentB, { Provider: providerA })).toBe(false);
            } finally {
                rvBSpy.mockRestore();
            }
        } finally {
            aiProvSpy.mockRestore();
            aiLoadedSpy.mockRestore();
            aiResolveSpy.mockRestore();
            actProvSpy.mockRestore();
            actListSpy.mockRestore();
        }

        // 2. Opus R9-#2: Cost-capped cycle finishing window 1 (priorNoteWatermark=null, LastCycleEndedAtIso set)
        //    seeds mwm from window 1's maxObservedUpdatedCursor on window 2 so edits to window 1 notes are NOT skipped!
        const atHour = (h: number) => `2026-06-15T0${h}:00:00.000Z`;
        const w1Notes = [
            { ID: 'c9000000-0000-4000-8000-000000000001', Type: 'Preference', Status: 'Active', Note: 'ICF cheese affineur cellar humidity rule', __mj_CreatedAt: atHour(1), __mj_UpdatedAt: atHour(1), SourceConversationID: 'c1', PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, SecondaryScopes: null },
            { ID: 'c9000000-0000-4000-8000-000000000002', Type: 'Constraint', Status: 'Active', Note: 'ICF customs tariff code validation policy', __mj_CreatedAt: atHour(2), __mj_UpdatedAt: atHour(2), SourceConversationID: 'c2', PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, SecondaryScopes: null },
        ];
        const w2Note = { ID: 'c9000000-0000-4000-8000-000000000003', Type: 'Preference', Status: 'Active', Note: 'ICF quarterly tasting panel schedule', __mj_CreatedAt: atHour(3), __mj_UpdatedAt: atHour(3), SourceConversationID: 'c3', PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, SecondaryScopes: null };
        const { BuildDistantNotePairs, HashDreamingSampleSignature } = await import('../learning/CanonDreamingCycleTypes');
        const w1PairSigs = BuildDistantNotePairs(w1Notes, 4).map((s) => HashDreamingSampleSignature(s));
        const w1Summary = FormatDreamingCheckpointTag({
            ScopedUserTag: 'shared',
            ContentFingerprint: ComputeDreamingSampleFingerprint(w1Notes, []),
            CompletedSignatures: w1PairSigs,
            NoteScanCursor: null,
            RunScanCursor: null,
            CompletedNoteWatermark: null, // Cost cap landed on last pair of window 1 -> wm wasn't committed yet!
            CompletedMutationWatermark: null,
            AllWindowCompleted: false,
            Capped: true,
            Partial: false,
        });
        const w1Cycles = [{ ID: 'cyc-r9-1', AgentSummary: w1Summary, EndedAt: atHour(4), StartedAt: atHour(3), Status: 'Complete' }];
        const opus2Rv = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (p: { EntityName: string; ExtraFilter?: string; OrderBy?: string }) => {
                if (p.EntityName === 'MJ: AI Agent Learning Cycles') return { Success: true, Results: w1Cycles };
                if (p.EntityName === 'MJ: AI Agent Notes') {
                    if (p.ExtraFilter?.includes('[__mj_UpdatedAt] > [__mj_CreatedAt]')) return { Success: true, Results: [] };
                    if (p.OrderBy?.includes('DESC')) return { Success: true, Results: [w1Notes[1]] };
                    if (p.ExtraFilter?.includes(w1Notes[1].ID)) return { Success: true, Results: [w2Note] };
                    // Window 1 returns pageScanRows + 1 (= 3 rows) so notesLimitHit = true and window advances to window 2!
                    return { Success: true, Results: [...w1Notes, w2Note] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        try {
            const resOpus2 = await SampleDreamingCandidatesFromDatabase({
                AgentID: 'ag-r9-opus2',
                MaxSamples: 4,
                MaxScanRows: 2,
                ScopedUserID: null,
                ScopedCompanyID: null,
                ContextUser: user,
                Provider: { InstanceConnectionString: 'mem://r9-opus2', EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }) } as unknown as IMetadataProvider,
            });
            // Since priorNoteWatermark was null, advancing past window 1 anchors mwm at atHour(2) (NOT null!),
            // so edits to window 1 notes made while window 2 runs are never permanently skipped!
            expect(resOpus2.PriorCompletedMutationWatermark?.CreatedAtIso).toBe(atHour(2));
        } finally {
            opus2Rv.mockRestore();
        }

        // 3. Opus R9-#3: Scope-only MJ: Record Changes edit (UserID cleared private -> shared) is treated as semantic!
        const scopeNoteId = 'c9000000-0000-4000-8000-000000000099';
        const scopeRv = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (p: { EntityName: string }) => {
                if (p.EntityName === 'MJ: Record Changes') {
                    return {
                        Success: true,
                        Results: [{
                            RecordID: `ID|${scopeNoteId}`,
                            ChangedAt: atHour(4),
                            ChangesJSON: JSON.stringify({ UserID: { field: 'UserID', oldValue: 'u-claire', newValue: null } }),
                        }],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        try {
            const semRes = await FilterSemanticallyMutatedNotesWithRecordChanges({
                Notes: [{ ID: scopeNoteId, Type: 'Preference', Status: 'Active', Note: 'Now shared org-wide', __mj_CreatedAt: atHour(1), __mj_UpdatedAt: atHour(4), SourceConversationID: 'c9', PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, SecondaryScopes: null }],
                PriorHashes: new Map(),
                SinceIso: atHour(2),
                ContextUser: user,
                Provider: { EntityByName: (n: string) => ({ ID: n === 'MJ: AI Agent Notes' ? 'ent-notes-r9' : n, Name: n }) } as unknown as IMetadataProvider,
            });
            expect(semRes.map((n) => n.ID)).toEqual([scopeNoteId]);
        } finally {
            scopeRv.mockRestore();
        }

        // 4. Astra R9-M4: Small mutation scan (MaxScanRows = 1 and 2) with 2 covered notes and newest edited STILL yields pair!
        const nOlder = { ID: 'd9000000-0000-4000-8000-000000000001', Type: 'Preference', Status: 'Active', Note: 'ICF comte aging cellar 12C guideline', __mj_CreatedAt: atHour(1), __mj_UpdatedAt: atHour(1), SourceConversationID: 'conv-a', PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, SecondaryScopes: null };
        const nNewestEdited = { ID: 'd9000000-0000-4000-8000-000000000002', Type: 'Constraint', Status: 'Active', Note: 'ICF export phytosanitary certificate updated rule', __mj_CreatedAt: atHour(2), __mj_UpdatedAt: atHour(5), SourceConversationID: 'conv-b', PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, SecondaryScopes: null };
        const m4PriorTag = FormatDreamingCheckpointTag({
            ScopedUserTag: 'shared',
            ContentFingerprint: '0'.repeat(16),
            CompletedSignatures: [],
            NoteScanCursor: null,
            RunScanCursor: null,
            CompletedNoteWatermark: { CreatedAtIso: atHour(2), ID: nNewestEdited.ID },
            CompletedMutationWatermark: { CreatedAtIso: atHour(3), ID: nNewestEdited.ID },
            AllWindowCompleted: true,
            Capped: false,
            Partial: false,
            NoteContentHashes: MergeNoteContentHashes(undefined, [
                nOlder,
                { ...nNewestEdited, Note: 'Old unedited export rule' },
            ]),
        });
        const claireHumanId = '39000000-0000-4000-8000-000000000001';
        const marcHumanId = '39000000-0000-4000-8000-000000000002';
        const r9HumanRecordChanges = [
            { RecordID: nOlder.ID, UserID: claireHumanId },
            { RecordID: nNewestEdited.ID, UserID: marcHumanId },
        ];
        const r9HumanUsers = [
            { ID: claireHumanId, Name: 'Claire Dubois', Email: 'claire.dubois@cheese-federation.org', Type: 'User', IsActive: true },
            { ID: marcHumanId, Name: 'Marc Moreau', Email: 'marc.moreau@cheese-federation.org', Type: 'User', IsActive: true },
        ];
        for (const maxScan of [1, 2]) {
            const m4Rv = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn(async (p: { EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }) => {
                    if (p.EntityName === 'MJ: AI Agent Learning Cycles') {
                        return { Success: true, Results: [{ ID: 'cyc-m4', AgentSummary: m4PriorTag, EndedAt: atHour(3), StartedAt: atHour(2), Status: 'Complete' }] };
                    }
                    if (p.EntityName === 'MJ: Record Changes') {
                        return { Success: true, Results: r9HumanRecordChanges };
                    }
                    if (p.EntityName === 'MJ: Users') {
                        return { Success: true, Results: r9HumanUsers };
                    }
                    if (p.EntityName === 'MJ: AI Agent Notes') {
                        if (p.ExtraFilter?.includes('[__mj_UpdatedAt] > [__mj_CreatedAt]')) {
                            return { Success: true, Results: [nNewestEdited].slice(0, p.MaxRows ?? 10) };
                        }
                        if (p.OrderBy?.includes('DESC')) {
                            // Anchor query returns newest-first bounded by MaxRows!
                            return { Success: true, Results: [nNewestEdited, nOlder].slice(0, p.MaxRows ?? 10) };
                        }
                        return { Success: true, Results: [] };
                    }
                    return { Success: true, Results: [] };
                }),
            } as unknown as RunView);
            try {
                const resM4 = await SampleDreamingCandidatesFromDatabase({
                    AgentID: 'ag-r9-m4',
                    MaxSamples: 4,
                    MaxScanRows: maxScan,
                    ScopedUserID: null,
                    ScopedCompanyID: null,
                    ContextUser: user,
                    Provider: { InstanceConnectionString: `mem://r9-m4-${maxScan}`, EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }) } as unknown as IMetadataProvider,
                });
                expect(resM4.Samples.length, `MaxScanRows=${maxScan}`).toBeGreaterThanOrEqual(1);
            } finally {
                m4Rv.mockRestore();
            }
        }

        // 5. Astra R9-M3: Successful synthesizer & falsifier responses with unknown cost (Cost=null, TotalCost=null)
        //    count toward the 3-attempt quarantine cap instead of re-executing indefinitely!
        const origLoaded = AIEngine.Instance.Loaded;
        const origPrompts = AIEngine.Instance.Prompts;
        const origPromptModels = AIEngine.Instance.PromptModels;
        const origModels = AIEngine.Instance.Models;
        const origModelTypes = AIEngine.Instance.ModelTypes;
        const origVendors = AIEngine.Instance.Vendors;
        const origModelVendors = AIEngine.Instance.ModelVendors;
        const m3SynthModelId = '10000000-0000-4000-8000-000000000011';
        const m3FalsModelId = '10000000-0000-4000-8000-000000000022';
        const m3VendorId = '10000000-0000-4000-8000-000000000099';
        const m3ModelTypes = [{ ID: 'mt-llm', Name: 'LLM' }];
        const m3Models = [
            { ID: m3SynthModelId, AIModelTypeID: 'mt-llm', IsActive: true, Name: 'ICF Synth Model' },
            { ID: m3FalsModelId, AIModelTypeID: 'mt-llm', IsActive: true, Name: 'ICF Falsifier Model' },
        ];
        const m3Vendors = [{ ID: m3VendorId, Name: 'ICF Mock Vendor' }];
        const m3ModelVendors = [
            { ID: 'mv-1', ModelID: m3SynthModelId, VendorID: m3VendorId, Vendor: 'ICF Mock Vendor', Type: 'Inference Provider', DriverClass: 'MockLLM', Status: 'Active', Priority: 1 },
            { ID: 'mv-2', ModelID: m3FalsModelId, VendorID: m3VendorId, Vendor: 'ICF Mock Vendor', Type: 'Inference Provider', DriverClass: 'MockLLM', Status: 'Active', Priority: 1 },
        ];
        const m3Prompts = [
            { ID: 'p-synth-m3', Name: CANON_DREAMING_SYNTHESIZER_PROMPT_NAME, Status: 'Active' },
            { ID: 'p-fals-m3', Name: CANON_DREAMING_FALSIFIER_PROMPT_NAME, Status: 'Active' },
        ];
        const m3PromptModels = [
            { PromptID: 'p-synth-m3', ModelID: m3SynthModelId, VendorID: m3VendorId, Priority: 10, Status: 'Active' },
            { PromptID: 'p-fals-m3', ModelID: m3FalsModelId, VendorID: m3VendorId, Priority: 10, Status: 'Active' },
        ];
        const sysUserSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(user);
        const settingsSpy = vi.spyOn(ApplicationSettingEngine, 'GetProviderInstance').mockReturnValue({
            Loaded: true,
            Config: vi.fn(async () => undefined),
            GetSetting: (key: string) => {
                if (key === CANON_CONTEXT_SETTING_KEYS.DreamingEnabled) return 'true';
                if (key === CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD) return '1.0';
                return undefined;
            },
        } as unknown as ApplicationSettingEngine);
        Object.defineProperty(AIEngine.Instance, 'Loaded', { configurable: true, get: () => true });
        Object.defineProperty(AIEngine.Instance, 'ModelTypes', { configurable: true, get: () => m3ModelTypes });
        Object.defineProperty(AIEngine.Instance, 'Models', { configurable: true, get: () => m3Models });
        Object.defineProperty(AIEngine.Instance, 'Vendors', { configurable: true, get: () => m3Vendors });
        Object.defineProperty(AIEngine.Instance, 'ModelVendors', { configurable: true, get: () => m3ModelVendors });
        Object.defineProperty(AIEngine.Instance, 'Prompts', { configurable: true, get: () => m3Prompts });
        Object.defineProperty(AIEngine.Instance, 'PromptModels', { configurable: true, get: () => m3PromptModels });
        try {
            const dreamingSvc = new CanonDreamingCycleService();
            for (const mode of ['synth-unknown', 'falsifier-unknown'] as const) {
                const persistedCycles: Array<{ ID: string; AgentSummary: string; EndedAt: string; StartedAt: string; Status: string }> = [];
                let synthExecs = 0;
                const handleM3RunView = async (p: { EntityName: string; ExtraFilter?: string }) => {
                    if (p.EntityName === 'MJ: AI Agent Learning Cycles') return { Success: true, Results: [...persistedCycles].reverse() };
                    if (p.EntityName === 'MJ: Record Changes') return { Success: true, Results: r9HumanRecordChanges };
                    if (p.EntityName === 'MJ: Users') return { Success: true, Results: r9HumanUsers };
                    if (p.EntityName === 'MJ: AI Model Types') return { Success: true, Results: m3ModelTypes };
                    if (p.EntityName === 'MJ: AI Models') return { Success: true, Results: m3Models };
                    if (p.EntityName === 'MJ: AI Vendors') return { Success: true, Results: m3Vendors };
                    if (p.EntityName === 'MJ: AI Model Vendors') return { Success: true, Results: m3ModelVendors };
                    if (p.EntityName === 'MJ: AI Prompts') return { Success: true, Results: m3Prompts };
                    if (p.EntityName === 'MJ: AI Prompt Models') return { Success: true, Results: m3PromptModels };
                    if (p.EntityName === 'MJ: AI Agent Notes') {
                        if (p.ExtraFilter?.includes('[__mj_UpdatedAt] > [__mj_CreatedAt]')) return { Success: true, Results: [] };
                        return { Success: true, Results: [nOlder, { ...nNewestEdited, __mj_UpdatedAt: nNewestEdited.__mj_CreatedAt }] };
                    }
                    return { Success: true, Results: [] };
                };
                const rvM3 = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                    RunView: vi.fn(handleM3RunView),
                    RunViews: vi.fn(async (reqs: Array<{ EntityName: string; ExtraFilter?: string }>) =>
                        Promise.all(reqs.map((r) => handleM3RunView(r))),
                    ),
                } as unknown as RunView);
                const m3Provider = {
                    InstanceConnectionString: `mem://r9-m3-${mode}`,
                    EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }),
                    GetEntityObject: vi.fn(async () => {
                        const row: Record<string, unknown> = {
                            ID: `cyc-m3-${persistedCycles.length + 1}`,
                            AgentSummary: '',
                            Status: 'In-Progress',
                            EndedAt: null,
                            StartedAt: new Date().toISOString(),
                            NewRecord: () => undefined,
                            Save: async () => {
                                if (row.Status === 'Complete' || row.Status === 'Failed') {
                                    persistedCycles.push({ ID: String(row.ID), AgentSummary: String(row.AgentSummary ?? ''), EndedAt: new Date().toISOString(), StartedAt: String(row.StartedAt), Status: String(row.Status) });
                                }
                                return true;
                            },
                        };
                        return row;
                    }),
                    RunView: handleM3RunView,
                    RunViews: async (reqs: Array<{ EntityName: string; ExtraFilter?: string }>) =>
                        Promise.all(reqs.map((r) => handleM3RunView(r))),
                } as unknown as IMetadataProvider;
                const m3Factory = () =>
                    ({
                        PreviewModelSelection: (p: { ID: string }) =>
                            p.ID === 'p-synth-m3'
                                ? [{ ModelID: m3SynthModelId, VendorID: m3VendorId, DriverClass: 'MockLLM', HasCredentials: true }]
                                : [{ ModelID: m3FalsModelId, VendorID: m3VendorId, DriverClass: 'MockLLM', HasCredentials: true }],
                        ExecutePrompt: async (p: { prompt?: { ID?: string } }) => {
                            if (p.prompt?.ID === 'p-synth-m3') {
                                synthExecs++;
                                return {
                                    success: true,
                                    result: {
                                        candidates: [{
                                            proposalType: 'Create Note',
                                            title: 'ICF Unknown Cost Candidate',
                                            claim: 'Tests unknown cost quarantine',
                                            rationale: 'Corroborated',
                                            problemKey: 'icf:unknown-cost-quarantine',
                                            proposedPayload: { type: 'Preference', note: 'Tests unknown cost quarantine' },
                                        }],
                                    },
                                    promptRun: mode === 'synth-unknown'
                                        ? { ID: `pr-s-${synthExecs}`, ModelID: m3SynthModelId, VendorID: m3VendorId, Cost: null, TotalCost: null }
                                        : { ID: `pr-s-${synthExecs}`, ModelID: m3SynthModelId, VendorID: m3VendorId, Cost: 0.05, TotalCost: 0.05 },
                                };
                            }
                            return {
                                success: true,
                                result: { verdict: 'Supported', critique: 'Solid' },
                                promptRun: { ID: `pr-f-${synthExecs}`, ModelID: m3FalsModelId, VendorID: m3VendorId, Cost: null, TotalCost: null },
                            };
                        },
                        FlushPendingSaves: async () => undefined,
                    }) as unknown as AIPromptRunner;
                try {
                    for (let i = 0; i < 3; i++) {
                        const r = await dreamingSvc.RunCycle(
                            { AgentID: 'ag-r9-m3', MaxCostUSD: 1.0, DryRun: false, PromptRunnerFactory: m3Factory },
                            user,
                            m3Provider,
                        );
                        expect(r.StoppedForUnknownCost, `${mode} attempt ${i + 1}`).toBe(true);
                    }
                    expect(synthExecs, mode).toBe(3);
                    const cycle4 = await dreamingSvc.RunCycle(
                        { AgentID: 'ag-r9-m3', MaxCostUSD: 1.0, DryRun: false, PromptRunnerFactory: m3Factory },
                        user,
                        m3Provider,
                    );
                    expect(cycle4.Executed, `${mode} quarantined on cycle 4`).toBe(false);
                    expect(synthExecs, mode).toBe(3);
                } finally {
                    rvM3.mockRestore();
                }
            }
        } finally {
            sysUserSpy.mockRestore();
            settingsSpy.mockRestore();
            Object.defineProperty(AIEngine.Instance, 'Loaded', { configurable: true, get: () => origLoaded });
            Object.defineProperty(AIEngine.Instance, 'Prompts', { configurable: true, get: () => origPrompts });
            Object.defineProperty(AIEngine.Instance, 'PromptModels', { configurable: true, get: () => origPromptModels });
            Object.defineProperty(AIEngine.Instance, 'Models', { configurable: true, get: () => origModels });
            Object.defineProperty(AIEngine.Instance, 'ModelTypes', { configurable: true, get: () => origModelTypes });
            Object.defineProperty(AIEngine.Instance, 'Vendors', { configurable: true, get: () => origVendors });
            Object.defineProperty(AIEngine.Instance, 'ModelVendors', { configurable: true, get: () => origModelVendors });
        }
    });

    it('CreateDreamingPendingTargetNote persists Pending note via System user when caller is non-System', async () => {
        const caller = { ID: 'caller-non-sys-1', Name: 'Dreaming Caller', Type: 'User', UserRoles: [] } as unknown as UserInfo;
        const sysUser = { ID: 'system-user-id-1', Name: 'System', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const seenContextUsers: Array<UserInfo | undefined> = [];
        const savedNotes: Array<Record<string, unknown>> = [];
        const mockProvider = {
            EntityByName: (name: string) => (name === 'MJ: AI Agent Notes' ? { Name: name } : undefined),
            GetEntityObject: vi.fn(async (_entityName: string, ctxUser?: UserInfo) => {
                seenContextUsers.push(ctxUser);
                const record: Record<string, unknown> = {
                    ID: 'pending-note-id-1',
                    NewRecord: () => undefined,
                    Save: async () => {
                        savedNotes.push({ ...record });
                        return true;
                    },
                };
                return record;
            }),
        } as unknown as IMetadataProvider;

        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        try {
            const noteId = await CreateDreamingPendingTargetNote({
                Input: { AgentID: 'agent-1', CompanyID: 'comp-1', UserID: 'user-1' },
                Candidate: {
                    ProposalType: 'Create Note',
                    Title: 'T',
                    Claim: 'Pending dreaming claim',
                    Rationale: 'R',
                    ProblemKey: 'pk:1',
                    ProposedPayload: { type: 'Preference', note: 'Pending dreaming note text' },
                },
                ContextUser: caller,
                Provider: mockProvider,
            });
            expect(noteId).toBe('pending-note-id-1');
            expect(seenContextUsers).toEqual([sysUser]);
            expect(savedNotes).toHaveLength(1);
            expect(savedNotes[0].Status).toBe('Pending');
            expect(savedNotes[0].IsCanonical).toBe(false);
            expect(savedNotes[0].Note).toBe('Pending dreaming note text');

            // Falls back cleanly to caller when no System user is registered in WellKnownUserSource
            sysSpy.mockResolvedValueOnce(null);
            await CreateDreamingPendingTargetNote({
                Input: { AgentID: 'agent-1' },
                Candidate: {
                    ProposalType: 'Supersede Notes',
                    Title: 'T2',
                    Claim: 'Fallback claim',
                    Rationale: 'R2',
                    ProblemKey: 'pk:2',
                    ProposedPayload: {},
                },
                ContextUser: caller,
                Provider: mockProvider,
            });
            expect(seenContextUsers).toEqual([sysUser, caller]);
        } finally {
            sysSpy.mockRestore();
        }
    });
});
