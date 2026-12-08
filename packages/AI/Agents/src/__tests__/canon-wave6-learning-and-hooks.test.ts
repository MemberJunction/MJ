import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    FormatVisibilityNodeKey,
    LogError,
    ResolveVisibility,
    RunQuery,
    RunView,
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
};
const provider = {
    Applications: [{ ID: 'app-kh', Name: 'Knowledge Hub' }],
    EntityByName: (name: string) => (entityIds[name] ? { ID: entityIds[name], Name: name } : undefined),
} as unknown as IMetadataProvider;

function mockSettings(values: Record<string, string | undefined>): void {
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

    it('ships all Slice 6.3 / D46 features switched OFF by default', () => {
        expect(DEFAULT_CANON_CONTEXT_CONFIG.GoverningPoliciesBeforeActionEnabled).toBe(false);
        expect(DEFAULT_CANON_CONTEXT_CONFIG.DreamingEnabled).toBe(false);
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

        // 1. Disabled by default
        const skipped = await dreaming.RunCycle(
            { AgentID: AGENT_ID, Samples: samples, DryRun: true },
            user,
            provider,
        );
        expect(skipped.Executed).toBe(false);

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
                capturedMaxRows.push(params.MaxRows ?? 0);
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

        // Failed completion Save() logs CompleteMessage instead of silently dropping the cap report
        vi.mocked(LogError).mockClear();
        saveBehavior = 'fail-completion';
        await dreaming.RunCycle(
            {
                AgentID: AGENT_ID,
                DryRun: false,
                SkipFalsifier: true,
                Samples: [samples[0]],
                PromptRunnerFactory: emptySynthFactory(0.12),
            },
            user,
            persistProvider,
        );
        expect(vi.mocked(LogError)).toHaveBeenCalledWith(expect.stringContaining('simulated completion save failure'));

        // Failed catch Save() logs CompleteMessage and still rethrows the original synthesizer error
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
                                throw new Error('synthesizer exploded');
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
        const ledgerHash = await ComputeCanonProposalClaimHash('Prompt Revision', null, `${problemKey}|${claim}`);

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

        // 2. Explicit MaxCostUSD <= 0 throws
        await expect(
            dreaming.RunCycle(
                {
                    AgentID: AGENT_ID,
                    MaxCostUSD: 0,
                    Samples: [],
                    DryRun: true,
                },
                user,
                provider,
            ),
        ).rejects.toThrow(/MaxCostUSD must be a finite positive number/i);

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
});
