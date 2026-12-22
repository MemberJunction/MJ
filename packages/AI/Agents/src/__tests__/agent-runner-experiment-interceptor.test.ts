import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    AI_EXPERIMENT_UNSUPPORTED_OVERRIDE_ERROR_CODE,
    AIExperimentContextManager,
    AIExperimentInterceptorRegistry,
    StackAIExperimentContextTracker,
    type ExecuteAgentParams,
    type ExecuteAgentResult,
    type IAIExperimentInterceptor,
    type MJAIAgentRunEntityExtended,
} from '@memberjunction/ai-core-plus';

const mockExecute = vi.fn();
vi.mock('../agent-instance', () => ({
    CreateAgentInstance: vi.fn(async () => ({
        Execute: mockExecute,
        TreeBudget: undefined,
    })),
}));

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        get Instance() {
            return {
                Config: vi.fn(async () => undefined),
                AgentTypes: [{ ID: 'type-1', Name: 'Loop' }],
                ResolveEffectiveAgentProperties: undefined,
            };
        },
    },
}));

import { AgentRunner } from '../AgentRunner';

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const CHALLENGER_MODEL_ID = '22222222-2222-4222-8222-222222222222';
const SPLIT_TEST_ID = '33333333-3333-4333-8333-333333333333';
const ASSIGNMENT_ID = '44444444-4444-4444-8444-444444444444';
const VARIANT_ID = '55555555-5555-4555-8555-555555555555';
const OBS_ID = '66666666-6666-4666-8666-666666666666';

const USER = { ID: '77777777-7777-4777-8777-777777777777', Email: 'u@example.com' } as UserInfo;
const PROVIDER = {} as IMetadataProvider;

function makeParams(overrides: Partial<ExecuteAgentParams> = {}): ExecuteAgentParams {
    return {
        agent: { ID: AGENT_ID, Name: 'Test Agent', TypeID: 'type-1' },
        conversationMessages: [],
        contextUser: USER,
        provider: PROVIDER,
        ...overrides,
    } as ExecuteAgentParams;
}

describe('AgentRunner.RunAgent experiment interceptor instrumentation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        AIExperimentInterceptorRegistry.Instance.ClearInterceptor();
        AIExperimentContextManager.Instance.SetTracker(new StackAIExperimentContextTracker());
        mockExecute.mockResolvedValue({
            success: true,
            agentRun: { ID: '88888888-8888-4888-8888-888888888888', Status: 'Completed', TotalCost: 0.042 },
        } as ExecuteAgentResult);
    });

    afterEach(() => {
        AIExperimentInterceptorRegistry.Instance.ClearInterceptor();
        AIExperimentContextManager.Instance.SetTracker(new StackAIExperimentContextTracker());
    });

    it('preserves normal execution completely when no interceptor is registered', async () => {
        const runner = new AgentRunner(PROVIDER);
        const params = makeParams();
        const result = await runner.RunAgent(params);
        expect(result.success).toBe(true);
        expect(mockExecute).toHaveBeenCalledTimes(1);
        expect(mockExecute.mock.calls[0][0].override).toBeUndefined();
    });

    it('applies variant overrides, propagates context, confirms exposure, and completes observation on enrolled root runs', async () => {
        let contextSeenInsideAgent: boolean = false;
        let seenSplitTestId: string | undefined;
        mockExecute.mockImplementation(async () => {
            const ctx = AIExperimentContextManager.Instance.GetContext();
            contextSeenInsideAgent = ctx?.Enrolled === true;
            seenSplitTestId = ctx?.SplitTestId;
            return {
                success: true,
                agentRun: { ID: '88888888-8888-4888-8888-888888888888', Status: 'Completed', TotalCost: 0.12 },
            } as ExecuteAgentResult;
        });

        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({
                Matched: true,
                Enrolled: true,
                SplitTestId: SPLIT_TEST_ID,
                SplitTestAssignmentId: ASSIGNMENT_ID,
                SplitTestVariantId: VARIANT_ID,
                ObservationId: OBS_ID,
                IsControl: false,
                Override: { ModelId: CHALLENGER_MODEL_ID, EffortLevel: 3 },
            })),
            ConfirmExposure: vi.fn(async () => ({ Confirmed: true })),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

        const runner = new AgentRunner(PROVIDER);
        const callerParams = makeParams();
        const result = await runner.RunAgent(callerParams);

        expect(result.success).toBe(true);
        expect(contextSeenInsideAgent).toBe(true);
        expect(seenSplitTestId).toBe(SPLIT_TEST_ID);
        expect(mockExecute.mock.calls[0][0].override?.modelId).toBe(CHALLENGER_MODEL_ID);
        expect(mockExecute.mock.calls[0][0].effortLevel).toBe(3);
        expect(callerParams.override).toBeUndefined();
        expect(interceptor.ConfirmExposure).toHaveBeenCalledTimes(1);
        expect(interceptor.CompleteObservation).toHaveBeenCalledWith(
            expect.objectContaining({
                SplitTestId: SPLIT_TEST_ID,
                ObservationId: OBS_ID,
                Outcome: 'Completed',
                CostUSD: 0.12,
                ResolvedModelId: CHALLENGER_MODEL_ID,
            }),
        );
        expect(AIExperimentContextManager.Instance.GetContext()).toBeUndefined();
    });

    it('skips enrollment for test runs and nested experiment contexts', async () => {
        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({ Matched: true, Enrolled: true })),
            ConfirmExposure: vi.fn(async () => undefined),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);
        const runner = new AgentRunner(PROVIDER);

        await runner.RunAgent(makeParams({ testRunId: '99999999-9999-4999-8999-999999999999' }));
        expect(interceptor.ResolveAndReserve).not.toHaveBeenCalled();

        await AIExperimentContextManager.Instance.RunInContext(
            {
                EntryPoint: 'AgentRunner',
                RootRunId: 'outer',
                TargetType: 'Agent',
                TargetId: AGENT_ID,
                Enrolled: true,
            },
            async () => {
                await runner.RunAgent(makeParams());
            },
        );
        expect(interceptor.ResolveAndReserve).not.toHaveBeenCalled();
    });

    it('does not block or throw when interceptor telemetry hooks fail', async () => {
        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => {
                throw new Error('resolve DB outage');
            }),
            ConfirmExposure: vi.fn(async () => {
                throw new Error('exposure DB outage');
            }),
            CompleteObservation: vi.fn(async () => {
                throw new Error('complete DB outage');
            }),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

        const runner = new AgentRunner(PROVIDER);
        const res1 = await runner.RunAgent(makeParams());
        expect(res1.success).toBe(true);

        vi.mocked(interceptor.ResolveAndReserve).mockResolvedValue({
            Matched: true,
            Enrolled: true,
            SplitTestId: SPLIT_TEST_ID,
            SplitTestAssignmentId: ASSIGNMENT_ID,
            SplitTestVariantId: VARIANT_ID,
            ObservationId: OBS_ID,
            IsControl: true,
        });
        const res2 = await runner.RunAgent(makeParams());
        expect(res2.success).toBe(true);
        expect(interceptor.ConfirmExposure).toHaveBeenCalledTimes(1);
        expect(interceptor.CompleteObservation).toHaveBeenCalledTimes(1);
    });

    it('drops challenger overrides and skips CompleteObservation when ConfirmExposure signals kill switch (F3)', async () => {
        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({
                Matched: true,
                Enrolled: true,
                SplitTestId: SPLIT_TEST_ID,
                SplitTestAssignmentId: ASSIGNMENT_ID,
                SplitTestVariantId: VARIANT_ID,
                ObservationId: OBS_ID,
                IsControl: false,
                Override: { ModelId: CHALLENGER_MODEL_ID, VendorId: 'vendor-b', EffortLevel: 90 },
            })),
            ConfirmExposure: vi.fn(async () => ({ Confirmed: false, KillSwitchTriggered: true })),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

        const runner = new AgentRunner(PROVIDER);
        await runner.RunAgent(makeParams());
        expect(mockExecute.mock.calls[0][0].override).toBeUndefined();
        expect(mockExecute.mock.calls[0][0].effortLevel).toBeUndefined();
        expect(interceptor.CompleteObservation).not.toHaveBeenCalled();
    });

    it('sets IsSharedConversation=true when Audience adds a reader beyond caller (F4)', async () => {
        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({ Matched: false, Enrolled: false })),
            ConfirmExposure: vi.fn(async () => ({ Confirmed: true })),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

        const runner = new AgentRunner(PROVIDER);
        await runner.RunAgent(
            makeParams({
                Audience: {
                    Mode: 'Intersection',
                    UserIDs: ['99999999-9999-4999-8999-999999999999'],
                },
            }),
        );
        expect(interceptor.ResolveAndReserve).toHaveBeenCalledWith(
            expect.objectContaining({ IsSharedConversation: true }),
        );
    });

    it('excludes sub-agents and propagates excluded context to descendants of a test run (F5)', async () => {
        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({ Matched: true, Enrolled: true })),
            ConfirmExposure: vi.fn(async () => ({ Confirmed: true })),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);
        const runner = new AgentRunner(PROVIDER);

        await runner.RunAgent(
            makeParams({ parentRun: { ID: 'parent-run-1' } as MJAIAgentRunEntityExtended }),
        );
        expect(interceptor.ResolveAndReserve).not.toHaveBeenCalled();

        await runner.RunAgent(makeParams({ parentDepth: 1 }));
        expect(interceptor.ResolveAndReserve).not.toHaveBeenCalled();

        let nestedExcludedReason: string | undefined;
        mockExecute.mockImplementationOnce(async () => {
            nestedExcludedReason = AIExperimentContextManager.Instance.GetContext()?.OriginExcludedReason;
            // Even without testRunId on a child sub-agent, active excluded context blocks enrollment.
            await runner.RunAgent(makeParams());
            return {
                success: true,
                agentRun: { ID: '88888888-8888-4888-8888-888888888888', Status: 'Completed' },
            } as ExecuteAgentResult;
        });

        await runner.RunAgent(makeParams({ testRunId: '99999999-9999-4999-8999-999999999999' }));
        expect(nestedExcludedReason).toBe('TestRunExecution');
        expect(interceptor.ResolveAndReserve).not.toHaveBeenCalled();
        expect(AIExperimentContextManager.Instance.GetContext()).toBeUndefined();
    });

    it('forwards VendorId and refuses unsupported challenger overrides like MaxTokens (F7)', async () => {
        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({
                Matched: true,
                Enrolled: true,
                SplitTestId: SPLIT_TEST_ID,
                SplitTestAssignmentId: ASSIGNMENT_ID,
                SplitTestVariantId: VARIANT_ID,
                ObservationId: OBS_ID,
                IsControl: false,
                Override: { ModelId: CHALLENGER_MODEL_ID, VendorId: 'vendor-b' },
            })),
            ConfirmExposure: vi.fn(async () => ({ Confirmed: true })),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);
        const runner = new AgentRunner(PROVIDER);

        await runner.RunAgent(makeParams());
        expect(mockExecute.mock.calls[0][0].override).toEqual({
            modelId: CHALLENGER_MODEL_ID,
            vendorId: 'vendor-b',
        });

        vi.clearAllMocks();
        vi.mocked(interceptor.ResolveAndReserve).mockResolvedValue({
            Matched: true,
            Enrolled: true,
            SplitTestId: SPLIT_TEST_ID,
            SplitTestAssignmentId: ASSIGNMENT_ID,
            SplitTestVariantId: VARIANT_ID,
            ObservationId: OBS_ID,
            IsControl: false,
            Override: { ModelId: CHALLENGER_MODEL_ID, MaxTokens: 512 },
        });
        await runner.RunAgent(makeParams());
        expect(mockExecute.mock.calls[0][0].override).toBeUndefined();
        expect(interceptor.ConfirmExposure).not.toHaveBeenCalled();
        expect(interceptor.CompleteObservation).toHaveBeenCalledWith(
            expect.objectContaining({
                Outcome: 'Cancelled',
                ErrorCode: AI_EXPERIMENT_UNSUPPORTED_OVERRIDE_ERROR_CODE,
            }),
        );
    });

    it('drops challenger override and unenrolls when ConfirmExposure does not return Confirmed=true (F2)', async () => {
        const runner = new AgentRunner(PROVIDER);
        const challengerDecision = {
            Matched: true,
            Enrolled: true,
            SplitTestId: SPLIT_TEST_ID,
            SplitTestAssignmentId: ASSIGNMENT_ID,
            SplitTestVariantId: VARIANT_ID,
            ObservationId: OBS_ID,
            IsControl: false,
            Override: { ModelId: CHALLENGER_MODEL_ID, EffortLevel: 75 },
        };

        for (const confirmImpl of [
            async () => ({ Confirmed: false }),
            async () => undefined,
            async () => { throw new Error('exposure save failed'); },
        ]) {
            vi.clearAllMocks();
            const interceptor: IAIExperimentInterceptor = {
                ResolveAndReserve: vi.fn(async () => challengerDecision),
                ConfirmExposure: vi.fn(confirmImpl),
                CompleteObservation: vi.fn(async () => undefined),
            };
            AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

            const res = await runner.RunAgent(makeParams());
            expect(res.success).toBe(true);
            expect(mockExecute.mock.calls[0][0].override).toBeUndefined();
            expect(mockExecute.mock.calls[0][0].effortLevel).toBeUndefined();
            expect(interceptor.CompleteObservation).not.toHaveBeenCalled();
        }
    });

    it('skips enrollment when the caller specifies an explicit conflicting override, while allowing storageAccountId (F4)', async () => {
        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({ Matched: false, Enrolled: false })),
            ConfirmExposure: vi.fn(async () => ({ Confirmed: true })),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);
        const runner = new AgentRunner(PROVIDER);

        let seenReason: string | undefined;
        mockExecute.mockImplementation(async () => {
            seenReason = AIExperimentContextManager.Instance.GetContext()?.OriginExcludedReason;
            return { success: true, agentRun: { ID: '88888888-8888-4888-8888-888888888888', Status: 'Completed' } } as ExecuteAgentResult;
        });

        for (const overrides of [
            { override: { modelId: 'caller-model' } },
            { override: { vendorId: 'caller-vendor' } },
            { configurationId: 'caller-config' },
            { effortLevel: 42 },
        ]) {
            vi.mocked(interceptor.ResolveAndReserve).mockClear();
            await runner.RunAgent(makeParams(overrides));
            expect(interceptor.ResolveAndReserve).not.toHaveBeenCalled();
            expect(seenReason).toBe('ExplicitCallerOverride');
        }

        // storageAccountId alone does not conflict with canary model/vendor routing
        vi.mocked(interceptor.ResolveAndReserve).mockClear();
        await runner.RunAgent(makeParams({ override: { storageAccountId: 'storage-1' } }));
        expect(interceptor.ResolveAndReserve).toHaveBeenCalledTimes(1);
    });

    it('forwards options.testRunId from RunAgentInConversation so eval runs never call ResolveAndReserve (MR-1)', async () => {
        const evalTestRunId = '99999999-9999-4999-8999-999999999999';
        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({
                Matched: true,
                Enrolled: true,
                SplitTestId: SPLIT_TEST_ID,
                SplitTestAssignmentId: ASSIGNMENT_ID,
                SplitTestVariantId: VARIANT_ID,
                ObservationId: OBS_ID,
                IsControl: false,
                Override: { ModelId: CHALLENGER_MODEL_ID },
            })),
            ConfirmExposure: vi.fn(async () => ({ Confirmed: true })),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

        let seenOriginExcludedReason: string | undefined;
        let seenTestRunId: string | undefined;
        mockExecute.mockImplementationOnce(async (effectiveParams: ExecuteAgentParams) => {
            seenOriginExcludedReason = AIExperimentContextManager.Instance.GetContext()?.OriginExcludedReason;
            seenTestRunId = effectiveParams.testRunId;
            return {
                success: true,
                agentRun: { ID: '88888888-8888-4888-8888-888888888888', Status: 'Completed', Message: 'eval done' },
            } as ExecuteAgentResult;
        });

        const makeDetail = (id: string) => ({
            ID: id,
            ConversationID: 'conv-eval-1',
            BranchID: null,
            Status: 'Pending',
            Save: vi.fn(async () => true),
            Load: vi.fn(async () => true),
            EnsureSaveComplete: vi.fn(async () => undefined),
            MarkServerAuthoredReply: vi.fn(),
        });
        const details = [makeDetail('user-detail-1'), makeDetail('reply-detail-1')];
        const evalProvider = {
            GetEntityObject: vi.fn(async () => details.shift()),
        } as unknown as IMetadataProvider;

        const runner = new AgentRunner(evalProvider);
        vi.spyOn(
            runner as unknown as {
                gatherConversationArtifacts: () => Promise<unknown[]>;
            },
            'gatherConversationArtifacts',
        ).mockResolvedValue([]);

        // Mirrors AgentEvalDriver.ts: testRunId is passed ONLY on RunAgentInConversation options,
        // not on runParams.
        await runner.RunAgentInConversation(
            makeParams({ provider: evalProvider }),
            {
                conversationId: 'conv-eval-1',
                userMessage: 'Run eval prompt',
                createArtifacts: false,
                conversationName: 'Eval Run',
                testRunId: evalTestRunId,
            },
        );

        expect(interceptor.ResolveAndReserve).not.toHaveBeenCalled();
        expect(seenOriginExcludedReason).toBe('TestRunExecution');
        expect(seenTestRunId).toBe(evalTestRunId);
        expect(AIExperimentContextManager.Instance.GetContext()).toBeUndefined();
    });
});
