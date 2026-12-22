import { describe, it, expect, vi, afterEach } from 'vitest';
import { LoopAgentType } from '../agent-types/loop-agent-type';
import { AgentStepValidationHelper } from '../helpers/steps/AgentStepValidationHelper';
import { AgentPromptContextAndDiscoveryHelper } from '../helpers/prompt/AgentPromptContextAndDiscoveryHelper';
import { DECISION_DISCOVERY_TIMEOUT_MS } from '../decision-discovery';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';
import type { AIPromptRunResult, ExecuteAgentParams } from '@memberjunction/ai-core-plus';

describe('eval-dogfood-1 agent framework regressions', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    describe('AgentStepValidationHelper.IsFatalPromptError', () => {
        it('treats missing LLM provider registration and synchronous TypeErrors as fatal', () => {
            const helper = new AgentStepValidationHelper();

            expect(helper.IsFatalPromptError({
                success: false,
                errorMessage: "Missing LLM provider registration for driver class 'OpenAILLM'. No BaseLLM providers are registered in this process.",
            } as AIPromptRunResult)).toBe(true);

            // Single missing driver when other providers exist must NOT abort the whole agent run
            expect(helper.IsFatalPromptError({
                success: false,
                errorMessage: "Missing LLM provider registration for driver class 'GroqLLM'. Ensure the provider package for 'GroqLLM' is installed and imported.",
            } as AIPromptRunResult)).toBe(false);

            // Generic driver bugs ("is not a function") stay non-fatal so vendor failover can recover
            expect(helper.IsFatalPromptError({
                success: false,
                errorMessage: 'TypeError: response.foo is not a function',
            } as AIPromptRunResult)).toBe(false);

            expect(helper.IsFatalPromptError({
                success: false,
                errorMessage: 'TypeError: this.nonStreamingChatCompletion is not a function',
            } as AIPromptRunResult)).toBe(true);

            expect(helper.IsFatalPromptError({
                success: false,
                errorMessage: 'Temporary 503 service unavailable',
            } as AIPromptRunResult)).toBe(false);
        });
    });

    describe('LoopAgentType.DetermineNextStep in NativeImplicit mode', () => {
        it('returns valid Markdown prose replies as Success without logging JSON parse errors', async () => {
            const agentType = new LoopAgentType();
            const parseSpy = vi.spyOn(
                agentType as unknown as { parseJSONResponse: (r: AIPromptRunResult) => unknown },
                'parseJSONResponse'
            );

            const promptResult = {
                success: true,
                result: '# Executive Brief\n\n1. **Ship Launch** — Highest impact this week.\n\n**Decision needed:** Approve timeline?',
                rawResult: '# Executive Brief\n\n1. **Ship Launch** — Highest impact this week.\n\n**Decision needed:** Approve timeline?',
                chatResult: {
                    success: true,
                },
                promptRun: {
                    ToolCallingMode: 'NativeImplicit',
                },
            } as unknown as AIPromptRunResult;

            const step = await agentType.DetermineNextStep(
                promptResult,
                { agent: { Name: 'Chief of Staff', TypeConfiguration: null } } as unknown as ExecuteAgentParams,
                {},
                {}
            );

            expect(step.step).toBe('Success');
            expect(step.terminate).toBe(true);
            expect(step.message).toContain('Executive Brief');
            expect(parseSpy).not.toHaveBeenCalled();
        });

        it('still parses prose-wrapped JSON code fences in NativeImplicit mode so payloads are not dropped', async () => {
            const agentType = new LoopAgentType();
            const parsedEnvelope = {
                taskComplete: true,
                message: 'Wrapped summary',
                payloadChangeRequest: { set: { answer: 42 } },
            };
            const parseSpy = vi.spyOn(
                agentType as unknown as { parseJSONResponse: (r: AIPromptRunResult) => unknown },
                'parseJSONResponse'
            ).mockReturnValue(parsedEnvelope);

            const wrapped = "Here's the result:\n```json\n{\"taskComplete\":true,\"message\":\"Wrapped summary\",\"payloadChangeRequest\":{\"set\":{\"answer\":42}}}\n```";
            const promptResult = {
                success: true,
                result: wrapped,
                rawResult: wrapped,
                chatResult: { success: true },
                promptRun: { ToolCallingMode: 'NativeImplicit' },
            } as unknown as AIPromptRunResult;

            const step = await agentType.DetermineNextStep(
                promptResult,
                { agent: { Name: 'Chief of Staff', TypeConfiguration: null } } as unknown as ExecuteAgentParams,
                {},
                {}
            );

            expect(parseSpy).toHaveBeenCalledTimes(1);
            expect(step.step).toBe('Success');
            expect(step.message).toBe('Wrapped summary');
        });

        it('still parses and retries genuinely malformed JSON envelope attempts in NativeImplicit mode', async () => {
            const agentType = new LoopAgentType();
            const parseSpy = vi.spyOn(
                agentType as unknown as { parseJSONResponse: (r: AIPromptRunResult) => unknown },
                'parseJSONResponse'
            ).mockReturnValue(null);

            const promptResult = {
                success: true,
                result: '{"taskComplete": true, "message": "truncated',
                rawResult: '{"taskComplete": true, "message": "truncated',
                chatResult: {
                    success: true,
                },
                promptRun: {
                    ToolCallingMode: 'NativeImplicit',
                },
            } as unknown as AIPromptRunResult;

            const step = await agentType.DetermineNextStep(
                promptResult,
                { agent: { Name: 'Chief of Staff', TypeConfiguration: null } } as unknown as ExecuteAgentParams,
                {},
                {}
            );

            expect(step.step).toBe('Retry');
            expect(parseSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('AgentPromptContextAndDiscoveryHelper.BoundDecisionDiscovery timeout', () => {
        it('waits for slow Calibrated Decision calls past 1500ms under the 10000ms default', async () => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            expect(DECISION_DISCOVERY_TIMEOUT_MS).toBeGreaterThanOrEqual(8000);

            const helper = new AgentPromptContextAndDiscoveryHelper();
            const ctx = CreateMockAgentRunContext();
            const promptHelper = { LinkLateDecisionPromptRun: vi.fn() } as never;

            const pending = helper.BoundDecisionDiscovery(
                ctx,
                promptHelper,
                (signal) => new Promise((resolve) => {
                    const t = setTimeout(() => {
                        resolve(signal.aborted
                            ? { Injected: false, Succeeded: false, Reason: 'aborted' }
                            : { Injected: true, Succeeded: true, Message: '<suggested_agent>Research Agent</suggested_agent>' });
                    }, 3000);
                    signal.addEventListener('abort', () => clearTimeout(t), { once: true });
                })
            );

            await vi.advanceTimersByTimeAsync(3000);
            const outcome = await pending;
            expect(outcome.Succeeded).toBe(true);
            expect(outcome.Injected).toBe(true);
        });
    });
});
