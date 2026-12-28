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
import { RunActionParams, type MJActionEntityExtended } from '@memberjunction/actions-base';
import { AIEngine } from '@memberjunction/aiengine';
import type { AIPromptRunner } from '@memberjunction/ai-prompts';
import {
    ApplicationSettingEngine,
    ComputeCanonProposalClaimHash,
    GraphEngine,
} from '@memberjunction/core-entities';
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
};
const provider = {
    Applications: [{ ID: 'app-kh', Name: 'Knowledge Hub' }],
    EntityByName: (name: string) => (entityIds[name] ? { ID: entityIds[name], Name: name } : undefined),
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
        const dreaming = new CanonDreamingCycleService();
        const samples = [
            {
                SamplerStrategy: 'Distant Note Pair' as const,
                Key: 's1',
                Summary: 'Sample 1',
                Sources: [{ Kind: 'Note' as const, NoteID: 'n1', Role: 'Supporting Note' as const, TrustTier: 'Untrusted External' as const }],
            },
            {
                SamplerStrategy: 'Distant Note Pair' as const,
                Key: 's2',
                Summary: 'Sample 2',
                Sources: [{ Kind: 'Note' as const, NoteID: 'n2', Role: 'Supporting Note' as const, TrustTier: 'Verified Active' as const }],
            },
            {
                SamplerStrategy: 'Distant Note Pair' as const,
                Key: 's3',
                Summary: 'Sample 3',
                Sources: [{ Kind: 'Note' as const, NoteID: 'n3', Role: 'Supporting Note' as const, TrustTier: 'Verified Active' as const }],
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
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: AI Agent Notes') {
                    return {
                        Success: true,
                        TotalRowCount: 2,
                        Results: [
                            { ID: 'n1', Type: 'Preference', Note: 'Pref A', Status: 'Active', SourceConversationID: 'c1', __mj_UpdatedAt: '2026-04-01T10:00:00Z' },
                            { ID: 'n2', Type: 'Constraint', Note: 'Const B', Status: 'Active', SourceConversationID: 'c2', __mj_UpdatedAt: '2026-04-01T11:00:00Z' },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: AI Agent Learning Cycles') {
                    return {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [{ ID: 'prev-cycle-1', EndedAt: '2026-04-02T00:00:00Z', StartedAt: '2026-04-01T23:55:00Z' }],
                    };
                }
                return { Success: true, TotalRowCount: 0, Results: [] };
            }),
        } as unknown as RunView);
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
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string; MaxRows?: number }) => {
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
        } as unknown as RunView);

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
                            Sources: [{ TrustTier: 'Verified Active' }],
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
            { ID: 'n-1', Type: 'Preference', Status: 'Active', Note: 'ICF Comté requires 12 months.' },
            { ID: 'n-2', Type: 'Constraint', Status: 'Active', Note: 'ICF Brie requires 28 days.' },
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
        const fingerprintProvider = {
            Entities: [],
            EntityByName: (name: string) =>
                name === 'MJ: Application Settings' ? { ID: 'ent-app-settings', Name: name } : undefined,
        } as unknown as IMetadataProvider;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                capturedFilters.push({ EntityName: params.EntityName, ExtraFilter: params.ExtraFilter });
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
        } as unknown as RunView);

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
            { ID: 'n-c1', Type: 'Preference', Status: 'Active', Note: 'ICF Comté requires 12 months aging.' },
            { ID: 'n-c2', Type: 'Constraint', Status: 'Active', Note: 'ICF Brie requires 28 days humidity control.' },
            { ID: 'n-c3', Type: 'Context', Status: 'Active', Note: 'ICF Roquefort caves stay at 9C.' },
            { ID: 'n-c4', Type: 'Issue', Status: 'Active', Note: 'ICF Camembert wrap must remain breathable.' },
        ];
        const persistedSummaries: Array<{ Status: string; AgentSummary: string | null }> = [];
        const capturedQueries: Array<{ EntityName: string; OrderBy?: string; ExtraFilter?: string }> = [];
        const convergenceProvider = {
            Entities: [],
            EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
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

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (p: { EntityName: string; OrderBy?: string; ExtraFilter?: string }) => {
                capturedQueries.push({ EntityName: p.EntityName, OrderBy: p.OrderBy, ExtraFilter: p.ExtraFilter });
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
        } as unknown as RunView);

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
                    { Key: 's-u1', SamplerStrategy: 'Distant Note Pair', Summary: 'S1', Sources: [{ TrustTier: 'Verified Active' }] },
                    { Key: 's-u2', SamplerStrategy: 'Distant Note Pair', Summary: 'S2', Sources: [{ TrustTier: 'Verified Active' }] },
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

    it('Round 3 hardening (Astra H3/H5/H7/M1, Opus H1/H2/H3): 24+ notes converge past 25 cycles with 0 repeats, mid-run new note runs only new pairs, 48 notes page past MaxScanRows=40, FlushPendingSaves throw charges spend, missing settings fail safe, and D61 pre-check avoids falsifier & orphan notes', async () => {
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

        // Helper building a realistic in-memory Dreaming provider supporting keyset cursor pagination & cycle history
        const makeDreamingEnv = (initialNoteCount: number) => {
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
            }> = [];
            for (let i = 1; i <= initialNoteCount; i++) {
                const pad = String(i).padStart(4, '0');
                notes.push({
                    ID: `81000000-0000-4000-8000-00000000${pad}`,
                    AgentID: AGENT_ID,
                    UserID: null,
                    CompanyID: null,
                    PrimaryScopeEntityID: null,
                    Type: i % 2 === 0 ? 'Preference' : 'Constraint',
                    Status: 'Active',
                    Note: `ICF cheese cave rule #${i}: age batch ${i} cleanly.`,
                    SourceConversationID: `conv-${i}`,
                    __mj_CreatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
                });
            }
            const cycles: Array<{ ID: string; Status: string; AgentSummary: string; StartedAt: string }> = [];
            const createdPendingNotes: Array<Record<string, unknown>> = [];
            const provider = {
                Entities: [
                    { Name: 'MJ: Application Settings', ID: 'e-app-settings' },
                    { Name: 'MJ: AI Agent Learning Cycles', ID: 'e-cycles' },
                    { Name: 'MJ: AI Agent Notes', ID: 'e-notes' },
                ],
                EntityByName: (name: string) =>
                    ['MJ: Application Settings', 'MJ: AI Agent Learning Cycles', 'MJ: AI Agent Notes'].includes(name)
                        ? { Name: name, ID: `id-${name}` }
                        : undefined,
                Applications: [{ ID: 'app-kh', Name: 'Knowledge Hub' }],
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

            const runViewSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; MaxRows?: number }) => {
                    if (params.EntityName === 'MJ: AI Agent Learning Cycles') {
                        return {
                            Success: true,
                            Results: [...cycles].reverse().filter((c) => c.Status === 'Complete').slice(0, params.MaxRows ?? 25),
                        };
                    }
                    if (params.EntityName === 'MJ: AI Agent Notes') {
                        let filtered = [...notes];
                        const filter = params.ExtraFilter ?? '';
                        const cursorMatch = filter.match(
                            /\(\[__mj_CreatedAt\] > '([^']+)' OR \(\[__mj_CreatedAt\] = '([^']+)' AND \[ID\] > '([^']+)'\)\)/,
                        );
                        if (cursorMatch) {
                            const cursorTs = cursorMatch[1];
                            const cursorId = cursorMatch[3].toLowerCase();
                            filtered = filtered.filter(
                                (n) => n.__mj_CreatedAt > cursorTs || (n.__mj_CreatedAt === cursorTs && n.ID.toLowerCase() > cursorId),
                            );
                        }
                        const maxRows = params.MaxRows ?? filtered.length;
                        return { Success: true, Results: filtered.slice(0, maxRows) };
                    }
                    return { Success: true, Results: [] };
                }),
            } as unknown as RunView);

            return { notes, cycles, createdPendingNotes, provider, runViewSpy };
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
        const envFlush = makeDreamingEnv(0);
        let flushSpendCalls = 0;
        const flushRes = await dreaming.RunCycle(
            {
                AgentID: AGENT_ID,
                MaxCostUSD: 1.0,
                SkipFalsifier: true,
                Samples: [
                    { Key: 'f1', SamplerStrategy: 'Distant Note Pair', Summary: 'F1', Sources: [{ TrustTier: 'Verified Active' }] },
                    { Key: 'f2', SamplerStrategy: 'Distant Note Pair', Summary: 'F2', Sources: [{ TrustTier: 'Verified Active' }] },
                    { Key: 'f3', SamplerStrategy: 'Distant Note Pair', Summary: 'F3', Sources: [{ TrustTier: 'Verified Active' }] },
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

        // 6. Opus R3-H3: D61 note-source pre-check skips uncorroborated single-user/system note pairs
        //    BEFORE paying the falsifier AND creates ZERO orphan Pending notes!
        const sysUserSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(user);
        const envD61 = makeDreamingEnv(2);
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
        let falsifierCallsD61 = 0;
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
                            { Kind: 'Note', NoteID: d61Note1Id, TrustTier: 'Provisional User', AuthorUserID: null },
                            { Kind: 'Note', NoteID: d61Note2Id, TrustTier: 'Provisional User', AuthorUserID: null },
                        ],
                    },
                ],
                PromptRunnerFactory: () =>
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
                    }) as unknown as AIPromptRunner,
            },
            user,
            d61Provider,
        );
        expect(falsifierCallsD61).toBe(0); // Falsifier NEVER billed!
        expect(d61Res.ProposalsFilteredOut).toBe(1);
        expect(d61Res.ProposalsGenerated).toBe(0);
        expect(envD61.createdPendingNotes).toHaveLength(0); // ZERO orphan Pending notes!
        envD61.runViewSpy.mockRestore();
        sysUserSpy.mockRestore();
    });
});
