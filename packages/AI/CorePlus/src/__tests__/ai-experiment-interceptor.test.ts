import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    AIExperimentContextManager,
    AIExperimentInterceptorRegistry,
    DetermineExperimentOriginExclusion,
    GetUnsupportedExperimentOverrides,
    SanitizeExperimentErrorCode,
    StackAIExperimentContextTracker,
    type AIExperimentContext,
    type IAIExperimentInterceptor,
} from '../ai-experiment-interceptor';

describe('ai-experiment-interceptor contracts and registries', () => {
    beforeEach(() => {
        AIExperimentInterceptorRegistry.Instance.ClearInterceptor();
        AIExperimentContextManager.Instance.SetTracker(new StackAIExperimentContextTracker());
    });

    afterEach(() => {
        AIExperimentInterceptorRegistry.Instance.ClearInterceptor();
        AIExperimentContextManager.Instance.SetTracker(new StackAIExperimentContextTracker());
    });

    describe('AIExperimentInterceptorRegistry', () => {
        it('defaults to null and supports registering/clearing an interceptor', () => {
            expect(AIExperimentInterceptorRegistry.Instance.Interceptor).toBeNull();
            const stub: IAIExperimentInterceptor = {
                ResolveAndReserve: async () => ({ Matched: false, Enrolled: false }),
                ConfirmExposure: async () => undefined,
                CompleteObservation: async () => undefined,
            };
            AIExperimentInterceptorRegistry.Instance.SetInterceptor(stub);
            expect(AIExperimentInterceptorRegistry.Instance.Interceptor).toBe(stub);
            AIExperimentInterceptorRegistry.Instance.ClearInterceptor();
            expect(AIExperimentInterceptorRegistry.Instance.Interceptor).toBeNull();
        });
    });

    describe('StackAIExperimentContextTracker', () => {
        const rootCtx: AIExperimentContext = {
            EntryPoint: 'AgentRunner',
            RootRunId: 'root-1',
            TargetType: 'Agent',
            TargetId: '00000000-0000-4000-8000-000000000001',
            Enrolled: true,
        };

        const nestedCtx: AIExperimentContext = {
            EntryPoint: 'AIPromptRunner',
            RootRunId: 'root-2',
            TargetType: 'Prompt',
            TargetId: '00000000-0000-4000-8000-000000000002',
            Enrolled: false,
        };

        it('propagates context synchronously and restores cleanly after completion', () => {
            expect(AIExperimentContextManager.Instance.GetContext()).toBeUndefined();
            const value = AIExperimentContextManager.Instance.RunInContext(rootCtx, () => {
                expect(AIExperimentContextManager.Instance.IsInsideExperimentContext()).toBe(true);
                expect(AIExperimentContextManager.Instance.GetContext()).toEqual(rootCtx);
                return AIExperimentContextManager.Instance.RunInContext(nestedCtx, () => {
                    expect(AIExperimentContextManager.Instance.GetContext()).toEqual(nestedCtx);
                    return 'ok';
                });
            });
            expect(value).toBe('ok');
            expect(AIExperimentContextManager.Instance.GetContext()).toBeUndefined();
        });

        it('pops context cleanly after rejected promises', async () => {
            await expect(
                AIExperimentContextManager.Instance.RunInContext(rootCtx, async () => {
                    expect(AIExperimentContextManager.Instance.GetContext()).toEqual(rootCtx);
                    throw new Error('boom');
                }),
            ).rejects.toThrow('boom');
            expect(AIExperimentContextManager.Instance.GetContext()).toBeUndefined();
        });
    });

    describe('DetermineExperimentOriginExclusion', () => {
        it('returns null for eligible root invocations', () => {
            expect(
                DetermineExperimentOriginExclusion({
                    HasActiveExperimentContext: false,
                    PromptRunType: 'Single',
                }),
            ).toBeNull();
        });

        it('excludes nested experiment contexts, test runs, sub-agents, child prompts, and parallel children', () => {
            expect(
                DetermineExperimentOriginExclusion({ HasActiveExperimentContext: true }),
            ).toBe('NestedExperimentContext');
            expect(
                DetermineExperimentOriginExclusion({
                    HasActiveExperimentContext: false,
                    TestRunId: 'test-run-1',
                }),
            ).toBe('TestRunExecution');
            expect(
                DetermineExperimentOriginExclusion({
                    HasActiveExperimentContext: false,
                    IsSubAgentExecution: true,
                }),
            ).toBe('SubAgentExecution');
            expect(
                DetermineExperimentOriginExclusion({
                    HasActiveExperimentContext: false,
                    AgentId: 'agent-1',
                }),
            ).toBe('ChildPromptExecution');
            expect(
                DetermineExperimentOriginExclusion({
                    HasActiveExperimentContext: false,
                    ParentPromptRunId: 'parent-prompt-run-1',
                }),
            ).toBe('ChildPromptExecution');
            expect(
                DetermineExperimentOriginExclusion({
                    HasActiveExperimentContext: false,
                    PromptRunType: 'ParallelChild',
                }),
            ).toBe('ParallelChildOrSelector');
            expect(
                DetermineExperimentOriginExclusion({
                    HasActiveExperimentContext: false,
                    PromptRunType: 'ResultSelector',
                }),
            ).toBe('ParallelChildOrSelector');
            expect(
                DetermineExperimentOriginExclusion({
                    HasActiveExperimentContext: false,
                    HasExplicitCallerOverride: true,
                }),
            ).toBe('ExplicitCallerOverride');
        });
    });

    describe('GetUnsupportedExperimentOverrides', () => {
        it('flags unsupported override fields per entry point', () => {
            expect(GetUnsupportedExperimentOverrides('AIPromptRunner', undefined)).toEqual([]);
            expect(
                GetUnsupportedExperimentOverrides('AIPromptRunner', {
                    ModelId: 'm1',
                    VendorId: 'v1',
                    ConfigurationId: 'c1',
                    EffortLevel: 50,
                    MaxTokens: 256,
                }),
            ).toEqual([]);
            expect(
                GetUnsupportedExperimentOverrides('AIPromptRunner', {
                    PromptVersionHash: 'abc',
                    PolicyOverrides: { strict: true },
                }),
            ).toEqual(['PromptVersionHash', 'PolicyOverrides']);
            expect(
                GetUnsupportedExperimentOverrides('AgentRunner', {
                    ModelId: 'm1',
                    VendorId: 'v1',
                    MaxTokens: 512,
                }),
            ).toEqual(['MaxTokens']);
        });
    });

    describe('SanitizeExperimentErrorCode', () => {
        it('maps errors to a fixed non-PII code set and never persists message text', () => {
            expect(SanitizeExperimentErrorCode(undefined)).toBe('EXECUTION_ERROR');
            expect(SanitizeExperimentErrorCode(null)).toBe('EXECUTION_ERROR');
            expect(SanitizeExperimentErrorCode('')).toBe('EXECUTION_ERROR');
            expect(SanitizeExperimentErrorCode(new TypeError('bad input'))).toBe('TypeError');
            expect(SanitizeExperimentErrorCode(new Error('Patient jane.doe@example.com SSN 123-45-6789 not found'))).toBe('EXECUTION_ERROR');
            expect(
                SanitizeExperimentErrorCode(Object.assign(new Error('boom'), { name: 'SSN 123-45-6789' })),
            ).toBe('EXECUTION_ERROR');
            expect(SanitizeExperimentErrorCode('timeout error: upstream (504)!')).toBe('NetworkError');
            expect(SanitizeExperimentErrorCode('Rate limit exceeded for org_12345')).toBe('RateLimit');
            expect(SanitizeExperimentErrorCode('Patient jane.doe@example.com SSN 123-45-6789 not found')).toBe('EXECUTION_ERROR');
            expect(SanitizeExperimentErrorCode('Incorrect API key provided: sk-proj-abcdef1234567890')).toBe('EXECUTION_ERROR');
            expect(SanitizeExperimentErrorCode('x'.repeat(150))).toBe('EXECUTION_ERROR');
        });
    });
});
