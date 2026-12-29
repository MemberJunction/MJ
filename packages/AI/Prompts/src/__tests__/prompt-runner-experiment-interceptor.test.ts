import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    AI_EXPERIMENT_UNSUPPORTED_OVERRIDE_ERROR_CODE,
    AIExperimentContextManager,
    AIExperimentInterceptorRegistry,
    StackAIExperimentContextTracker,
    type AIPromptParams,
    type AIPromptRunResult,
    type IAIExperimentInterceptor,
    type MJAIPromptEntityExtended,
} from '@memberjunction/ai-core-plus';

vi.mock('@memberjunction/ai-engine-base', () => ({
    AIEngineBase: {
        get Instance() {
            return {
                EnsureLoaded: vi.fn(async () => undefined),
            };
        },
    },
}));

import { AIPromptRunner } from '../AIPromptRunner';

const PROMPT_ID = '11111111-1111-4111-8111-111111111111';
const CHALLENGER_MODEL_ID = '22222222-2222-4222-8222-222222222222';
const CHALLENGER_VENDOR_ID = '33333333-3333-4333-8333-333333333333';
const SPLIT_TEST_ID = '44444444-4444-4444-8444-444444444444';
const ASSIGNMENT_ID = '55555555-5555-4555-8555-555555555555';
const VARIANT_ID = '66666666-6666-4666-8666-666666666666';
const OBS_ID = '77777777-7777-4777-8777-777777777777';
const USER = { ID: '88888888-8888-4888-8888-888888888888', Email: 'u@example.com' } as UserInfo;

interface RunnerCoreSeam {
    executePromptCore<T>(params: AIPromptParams, startTime: Date): Promise<AIPromptRunResult<T>>;
}

function makeParams(overrides: Partial<AIPromptParams> = {}): AIPromptParams {
    return {
        prompt: { ID: PROMPT_ID, Name: 'Test Prompt', Status: 'Active' } as MJAIPromptEntityExtended,
        contextUser: USER,
        ...overrides,
    } as AIPromptParams;
}

describe('AIPromptRunner.ExecutePrompt experiment interceptor instrumentation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        AIExperimentInterceptorRegistry.Instance.ClearInterceptor();
        AIExperimentContextManager.Instance.SetTracker(new StackAIExperimentContextTracker());
    });

    afterEach(() => {
        AIExperimentInterceptorRegistry.Instance.ClearInterceptor();
        AIExperimentContextManager.Instance.SetTracker(new StackAIExperimentContextTracker());
    });

    it('preserves normal execution when no interceptor is registered', async () => {
        const runner = new AIPromptRunner();
        const coreSpy = vi.spyOn(runner as unknown as RunnerCoreSeam, 'executePromptCore').mockResolvedValue({
            success: true,
            executionTimeMS: 12,
            chatResult: { success: true },
            tokensUsed: 10,
            combinedTokensUsed: 10,
        } as AIPromptRunResult);

        const res = await runner.ExecutePrompt(makeParams());
        expect(res.success).toBe(true);
        expect(coreSpy).toHaveBeenCalledTimes(1);
    });

    it('applies variant overrides, propagates context, confirms exposure, and completes observation on root prompt runs', async () => {
        const runner = new AIPromptRunner();
        let seenInsidePrompt: boolean = false;
        const coreSpy = vi.spyOn(runner as unknown as RunnerCoreSeam, 'executePromptCore').mockImplementation(async (params) => {
            const ctx = AIExperimentContextManager.Instance.GetContext();
            seenInsidePrompt = ctx?.Enrolled === true && ctx.SplitTestId === SPLIT_TEST_ID;
            return {
                success: true,
                executionTimeMS: 55,
                cost: 0.008,
                modelInfo: { modelId: params.override?.modelId ?? '', modelName: 'Model B', vendorId: params.override?.vendorId },
                promptRun: { ID: '99999999-9999-4999-8999-999999999999', IsSaved: true },
                chatResult: { success: true },
                tokensUsed: 100,
                combinedTokensUsed: 100,
            } as AIPromptRunResult;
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
                Override: { ModelId: CHALLENGER_MODEL_ID, VendorId: CHALLENGER_VENDOR_ID },
            })),
            ConfirmExposure: vi.fn(async () => ({ Confirmed: true })),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

        const callerParams = makeParams();
        const res = await runner.ExecutePrompt(callerParams);

        expect(res.success).toBe(true);
        expect(seenInsidePrompt).toBe(true);
        expect(coreSpy.mock.calls[0][0].override).toEqual({
            modelId: CHALLENGER_MODEL_ID,
            vendorId: CHALLENGER_VENDOR_ID,
        });
        expect(callerParams.override).toBeUndefined();
        expect(interceptor.ConfirmExposure).toHaveBeenCalledTimes(1);
        expect(interceptor.CompleteObservation).toHaveBeenCalledWith(
            expect.objectContaining({
                SplitTestId: SPLIT_TEST_ID,
                ObservationId: OBS_ID,
                Outcome: 'Completed',
                CostUSD: 0.008,
                DurationMS: 55,
                ResolvedModelId: CHALLENGER_MODEL_ID,
                ResolvedVendorId: CHALLENGER_VENDOR_ID,
            }),
        );
        expect(AIExperimentContextManager.Instance.GetContext()).toBeUndefined();
    });

    it('excludes child prompts inside an agent, parentPromptRunId, parallel children, and active experiment context', async () => {
        const runner = new AIPromptRunner();
        vi.spyOn(runner as unknown as RunnerCoreSeam, 'executePromptCore').mockResolvedValue({
            success: true,
            chatResult: { success: true },
            tokensUsed: 0,
            combinedTokensUsed: 0,
        } as AIPromptRunResult);

        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({ Matched: true, Enrolled: true })),
            ConfirmExposure: vi.fn(async () => undefined),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

        await runner.ExecutePrompt(makeParams({ agentId: 'agent-1' }));
        await runner.ExecutePrompt(makeParams({ parentPromptRunId: 'parent-1' }));
        await runner.ExecutePrompt(makeParams({ RunType: 'ParallelChild' }));
        await runner.ExecutePrompt(makeParams({ RunType: 'ResultSelector' }));
        await AIExperimentContextManager.Instance.RunInContext(
            {
                EntryPoint: 'AgentRunner',
                RootRunId: 'outer',
                TargetType: 'Agent',
                TargetId: PROMPT_ID,
                Enrolled: true,
            },
            async () => {
                await runner.ExecutePrompt(makeParams());
            },
        );
        expect(interceptor.ResolveAndReserve).not.toHaveBeenCalled();
    });

    it('swallows interceptor errors without blocking prompt execution', async () => {
        const runner = new AIPromptRunner();
        vi.spyOn(runner as unknown as RunnerCoreSeam, 'executePromptCore').mockResolvedValue({
            success: true,
            executionTimeMS: 15,
            chatResult: { success: true },
            tokensUsed: 5,
            combinedTokensUsed: 5,
        } as AIPromptRunResult);

        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({
                Matched: true,
                Enrolled: true,
                SplitTestId: SPLIT_TEST_ID,
                SplitTestAssignmentId: ASSIGNMENT_ID,
                SplitTestVariantId: VARIANT_ID,
                ObservationId: OBS_ID,
                IsControl: true,
            })),
            ConfirmExposure: vi.fn(async () => {
                throw new Error('exposure failed');
            }),
            CompleteObservation: vi.fn(async () => {
                throw new Error('completion failed');
            }),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

        const res = await runner.ExecutePrompt(makeParams());
        expect(res.success).toBe(true);
        expect(interceptor.ConfirmExposure).toHaveBeenCalledTimes(1);
        expect(interceptor.CompleteObservation).toHaveBeenCalledTimes(1);
    });

    it('passes params.provider (or runner.Provider) to all interceptor hooks (F1)', async () => {
        const runner = new AIPromptRunner();
        const provider = { Entities: [] } as unknown as IMetadataProvider;
        vi.spyOn(runner as unknown as RunnerCoreSeam, 'executePromptCore').mockResolvedValue({
            success: true,
            executionTimeMS: 10,
            chatResult: { success: true },
            tokensUsed: 5,
            combinedTokensUsed: 5,
        } as AIPromptRunResult);

        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({
                Matched: true,
                Enrolled: true,
                SplitTestId: SPLIT_TEST_ID,
                SplitTestAssignmentId: ASSIGNMENT_ID,
                SplitTestVariantId: VARIANT_ID,
                ObservationId: OBS_ID,
                IsControl: false,
                Override: { ModelId: CHALLENGER_MODEL_ID, EffortLevel: 50, MaxTokens: 512 },
            })),
            ConfirmExposure: vi.fn(async () => ({ Confirmed: true })),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

        await runner.ExecutePrompt(makeParams({ provider }));
        expect(interceptor.ResolveAndReserve).toHaveBeenCalledWith(expect.objectContaining({ Provider: provider }));
        expect(interceptor.ConfirmExposure).toHaveBeenCalledWith(expect.objectContaining({ Provider: provider }));
        expect(interceptor.CompleteObservation).toHaveBeenCalledWith(expect.objectContaining({ Provider: provider }));

        vi.clearAllMocks();
        runner.Provider = provider;
        await runner.ExecutePrompt(makeParams());
        expect(interceptor.ResolveAndReserve).toHaveBeenCalledWith(expect.objectContaining({ Provider: provider }));
    });

    it('drops challenger overrides and skips CompleteObservation when ConfirmExposure signals kill switch (F3)', async () => {
        const runner = new AIPromptRunner();
        const coreSpy = vi.spyOn(runner as unknown as RunnerCoreSeam, 'executePromptCore').mockResolvedValue({
            success: true,
            executionTimeMS: 10,
            chatResult: { success: true },
            tokensUsed: 5,
            combinedTokensUsed: 5,
        } as AIPromptRunResult);

        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({
                Matched: true,
                Enrolled: true,
                SplitTestId: SPLIT_TEST_ID,
                SplitTestAssignmentId: ASSIGNMENT_ID,
                SplitTestVariantId: VARIANT_ID,
                ObservationId: OBS_ID,
                IsControl: false,
                Override: { ModelId: CHALLENGER_MODEL_ID, EffortLevel: 80, MaxTokens: 1024 },
            })),
            ConfirmExposure: vi.fn(async () => ({ Confirmed: false, KillSwitchTriggered: true })),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

        await runner.ExecutePrompt(makeParams());
        expect(coreSpy.mock.calls[0][0].override).toBeUndefined();
        expect(coreSpy.mock.calls[0][0].effortLevel).toBeUndefined();
        expect(coreSpy.mock.calls[0][0].additionalParameters).toBeUndefined();
        expect(interceptor.CompleteObservation).not.toHaveBeenCalled();
    });

    it('applies EffortLevel and MaxTokens overrides and refuses unsupported challenger overrides (F7)', async () => {
        const runner = new AIPromptRunner();
        const coreSpy = vi.spyOn(runner as unknown as RunnerCoreSeam, 'executePromptCore').mockResolvedValue({
            success: true,
            executionTimeMS: 10,
            chatResult: { success: true },
            tokensUsed: 5,
            combinedTokensUsed: 5,
        } as AIPromptRunResult);

        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({
                Matched: true,
                Enrolled: true,
                SplitTestId: SPLIT_TEST_ID,
                SplitTestAssignmentId: ASSIGNMENT_ID,
                SplitTestVariantId: VARIANT_ID,
                ObservationId: OBS_ID,
                IsControl: false,
                Override: { ModelId: CHALLENGER_MODEL_ID, EffortLevel: 65, MaxTokens: 768 },
            })),
            ConfirmExposure: vi.fn(async () => ({ Confirmed: true })),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

        await runner.ExecutePrompt(makeParams());
        expect(coreSpy.mock.calls[0][0].effortLevel).toBe(65);
        expect(coreSpy.mock.calls[0][0].additionalParameters?.maxOutputTokens).toBe(768);

        vi.clearAllMocks();
        vi.mocked(interceptor.ResolveAndReserve).mockResolvedValue({
            Matched: true,
            Enrolled: true,
            SplitTestId: SPLIT_TEST_ID,
            SplitTestAssignmentId: ASSIGNMENT_ID,
            SplitTestVariantId: VARIANT_ID,
            ObservationId: OBS_ID,
            IsControl: false,
            Override: { ModelId: CHALLENGER_MODEL_ID, PromptVersionHash: 'deadbeef' },
        });
        await runner.ExecutePrompt(makeParams());
        expect(coreSpy.mock.calls[0][0].override).toBeUndefined();
        expect(interceptor.ConfirmExposure).not.toHaveBeenCalled();
        expect(interceptor.CompleteObservation).toHaveBeenCalledWith(
            expect.objectContaining({
                Outcome: 'Cancelled',
                ErrorCode: AI_EXPERIMENT_UNSUPPORTED_OVERRIDE_ERROR_CODE,
            }),
        );
    });

    it('excludes TestRunID prompts and propagates excluded context to nested prompts (F8)', async () => {
        const runner = new AIPromptRunner();
        let nestedContextSeen: string | undefined;
        vi.spyOn(runner as unknown as RunnerCoreSeam, 'executePromptCore').mockImplementation(async () => {
            nestedContextSeen = AIExperimentContextManager.Instance.GetContext()?.OriginExcludedReason;
            return {
                success: true,
                chatResult: { success: true },
                tokensUsed: 0,
                combinedTokensUsed: 0,
            } as AIPromptRunResult;
        });

        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({ Matched: true, Enrolled: true })),
            ConfirmExposure: vi.fn(async () => ({ Confirmed: true })),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

        await runner.ExecutePrompt(makeParams({ TestRunID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }));
        expect(interceptor.ResolveAndReserve).not.toHaveBeenCalled();
        expect(nestedContextSeen).toBe('TestRunExecution');
        expect(AIExperimentContextManager.Instance.GetContext()).toBeUndefined();
    });

    it('drops challenger override and unenrolls when ConfirmExposure does not return Confirmed=true (F2)', async () => {
        const runner = new AIPromptRunner();
        const coreSpy = vi.spyOn(runner as unknown as RunnerCoreSeam, 'executePromptCore').mockResolvedValue({
            success: true,
            executionTimeMS: 10,
            chatResult: { success: true },
            tokensUsed: 5,
            combinedTokensUsed: 5,
        } as AIPromptRunResult);

        const challengerDecision = {
            Matched: true,
            Enrolled: true,
            SplitTestId: SPLIT_TEST_ID,
            SplitTestAssignmentId: ASSIGNMENT_ID,
            SplitTestVariantId: VARIANT_ID,
            ObservationId: OBS_ID,
            IsControl: false,
            Override: { ModelId: CHALLENGER_MODEL_ID, EffortLevel: 80, MaxTokens: 1024 },
        };

        for (const confirmImpl of [
            async () => ({ Confirmed: false }),
            async () => undefined,
            async () => { throw new Error('exposure save failed'); },
        ]) {
            coreSpy.mockClear();
            const interceptor: IAIExperimentInterceptor = {
                ResolveAndReserve: vi.fn(async () => challengerDecision),
                ConfirmExposure: vi.fn(confirmImpl),
                CompleteObservation: vi.fn(async () => undefined),
            };
            AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

            const res = await runner.ExecutePrompt(makeParams());
            expect(res.success).toBe(true);
            expect(coreSpy.mock.calls[0][0].override).toBeUndefined();
            expect(coreSpy.mock.calls[0][0].effortLevel).toBeUndefined();
            expect(coreSpy.mock.calls[0][0].additionalParameters).toBeUndefined();
            expect(interceptor.CompleteObservation).not.toHaveBeenCalled();
        }
    });

    it('skips enrollment when the caller specifies an explicit override (F4)', async () => {
        const runner = new AIPromptRunner();
        let seenReason: string | undefined;
        vi.spyOn(runner as unknown as RunnerCoreSeam, 'executePromptCore').mockImplementation(async () => {
            seenReason = AIExperimentContextManager.Instance.GetContext()?.OriginExcludedReason;
            return {
                success: true,
                chatResult: { success: true },
                tokensUsed: 0,
                combinedTokensUsed: 0,
            } as AIPromptRunResult;
        });

        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({ Matched: false, Enrolled: false })),
            ConfirmExposure: vi.fn(async () => ({ Confirmed: true })),
            CompleteObservation: vi.fn(async () => undefined),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

        for (const overrides of [
            { override: { modelId: 'caller-model' } },
            { override: { vendorId: 'caller-vendor' } },
            { configurationId: 'caller-config' },
            { effortLevel: 42 },
            { additionalParameters: { maxOutputTokens: 2048 } },
        ]) {
            vi.mocked(interceptor.ResolveAndReserve).mockClear();
            await runner.ExecutePrompt(makeParams(overrides));
            expect(interceptor.ResolveAndReserve).not.toHaveBeenCalled();
            expect(seenReason).toBe('ExplicitCallerOverride');
        }
    });

    it('awaits queued prompt-run INSERT before CompleteObservation and records Unresolved when unsaved (MR-3)', async () => {
        const runner = new AIPromptRunner();
        const promptRunQueue = (runner as unknown as {
            _promptRunQueue: { Settled(entity: unknown): Promise<void> };
        })._promptRunQueue;

        const events: string[] = [];
        let releaseInsert!: () => void;
        const insertPromise = new Promise<void>((resolve) => {
            releaseInsert = resolve;
        });

        const promptRun = { ID: '99999999-9999-4999-8999-999999999999', IsSaved: false };
        const settledSpy = vi.spyOn(promptRunQueue, 'Settled').mockImplementation(async () => {
            events.push('settled:start');
            await insertPromise;
            promptRun.IsSaved = true;
            events.push('settled:done');
        });

        vi.spyOn(runner as unknown as RunnerCoreSeam, 'executePromptCore').mockResolvedValue({
            success: true,
            executionTimeMS: 20,
            promptRun,
            chatResult: { success: true },
            tokensUsed: 10,
            combinedTokensUsed: 10,
        } as unknown as AIPromptRunResult);

        const interceptor: IAIExperimentInterceptor = {
            ResolveAndReserve: vi.fn(async () => ({
                Matched: true,
                Enrolled: true,
                SplitTestId: SPLIT_TEST_ID,
                SplitTestAssignmentId: ASSIGNMENT_ID,
                SplitTestVariantId: VARIANT_ID,
                ObservationId: OBS_ID,
                IsControl: true,
            })),
            ConfirmExposure: vi.fn(async () => ({ Confirmed: true })),
            CompleteObservation: vi.fn(async () => {
                events.push('complete');
            }),
        };
        AIExperimentInterceptorRegistry.Instance.SetInterceptor(interceptor);

        const runPromise = runner.ExecutePrompt(makeParams());
        await vi.waitFor(() => {
            expect(settledSpy).toHaveBeenCalledWith(promptRun);
        });
        expect(interceptor.CompleteObservation).not.toHaveBeenCalled();

        releaseInsert();
        await runPromise;

        expect(events).toEqual(['settled:start', 'settled:done', 'complete']);
        expect(interceptor.CompleteObservation).toHaveBeenCalledWith(
            expect.objectContaining({
                Outcome: 'Completed',
                PromptRunId: promptRun.ID,
            }),
        );

        // When the queued INSERT failed (IsSaved remains false), omit PromptRunId and record Unresolved
        vi.clearAllMocks();
        const unsavedRun = { ID: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', IsSaved: false };
        settledSpy.mockResolvedValueOnce(undefined);
        vi.spyOn(runner as unknown as RunnerCoreSeam, 'executePromptCore').mockResolvedValueOnce({
            success: true,
            executionTimeMS: 20,
            promptRun: unsavedRun,
            chatResult: { success: true },
            tokensUsed: 10,
            combinedTokensUsed: 10,
        } as unknown as AIPromptRunResult);

        await runner.ExecutePrompt(makeParams());
        expect(settledSpy).toHaveBeenCalledWith(unsavedRun);
        const unsavedEvent = vi.mocked(interceptor.CompleteObservation).mock.calls[0][0];
        expect(unsavedEvent.Outcome).toBe('Unresolved');
        expect(unsavedEvent.PromptRunId).toBeUndefined();

        // When no promptRun was returned on a successful result, also record Unresolved without PromptRunId
        vi.clearAllMocks();
        vi.spyOn(runner as unknown as RunnerCoreSeam, 'executePromptCore').mockResolvedValueOnce({
            success: true,
            executionTimeMS: 12,
            chatResult: { success: true },
            tokensUsed: 5,
            combinedTokensUsed: 5,
        } as unknown as AIPromptRunResult);

        await runner.ExecutePrompt(makeParams());
        const missingRunEvent = vi.mocked(interceptor.CompleteObservation).mock.calls[0][0];
        expect(missingRunEvent.Outcome).toBe('Unresolved');
        expect(missingRunEvent.PromptRunId).toBeUndefined();

        // On a failed run whose promptRun did not save, keep Outcome 'Failed' and omit PromptRunId
        vi.clearAllMocks();
        settledSpy.mockResolvedValueOnce(undefined);
        vi.spyOn(runner as unknown as RunnerCoreSeam, 'executePromptCore').mockResolvedValueOnce({
            success: false,
            executionTimeMS: 12,
            errorMessage: 'upstream failure',
            promptRun: unsavedRun,
            chatResult: { success: false },
            tokensUsed: 0,
            combinedTokensUsed: 0,
        } as unknown as AIPromptRunResult);

        await runner.ExecutePrompt(makeParams());
        const failedUnsavedEvent = vi.mocked(interceptor.CompleteObservation).mock.calls[0][0];
        expect(failedUnsavedEvent.Outcome).toBe('Failed');
        expect(failedUnsavedEvent.PromptRunId).toBeUndefined();
    });
});
