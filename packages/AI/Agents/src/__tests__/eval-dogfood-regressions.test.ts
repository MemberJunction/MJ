import { describe, it, expect, vi, afterEach } from 'vitest';
import { LoopAgentType } from '../agent-types/loop-agent-type';
import { AIEngine } from '@memberjunction/aiengine';
import { AgentStepValidationHelper } from '../helpers/steps/AgentStepValidationHelper';
import { AgentPromptContextAndDiscoveryHelper } from '../helpers/prompt/AgentPromptContextAndDiscoveryHelper';
import { AgentPromptCatalogAndNarrowingHelper } from '../helpers/prompt/AgentPromptCatalogAndNarrowingHelper';
import { DECISION_DISCOVERY_TIMEOUT_MS, MAX_DECISION_DISCOVERY_TIMEOUT_MS } from '../decision-discovery';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';
import type { AIPromptRunResult, ExecuteAgentParams, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';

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

            const markdownWithBrackets = '# Executive Brief [1]\n\n- [ ] Approve budget ([docs](https://example.com))\n- [x] Notify Legal\n\n**Decision needed:** Approve timeline?';
            const promptResult = {
                success: true,
                result: markdownWithBrackets,
                rawResult: markdownWithBrackets,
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

        it('does not skip parseJSONResponse when NativeImplicit promptResult.result is already a parsed object', async () => {
            const agentType = new LoopAgentType();
            const parsedObj = {
                taskComplete: true,
                message: 'Structured completion',
                payloadChangeRequest: { set: { status: 'done' } },
            };
            const parseSpy = vi.spyOn(
                agentType as unknown as { parseJSONResponse: (r: AIPromptRunResult) => unknown },
                'parseJSONResponse'
            ).mockReturnValue(parsedObj);

            const promptResult = {
                success: true,
                result: parsedObj,
                rawResult: 'Plain prose fallback',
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
            expect(step.message).toBe('Structured completion');
        });

        it('accepts bare scalar replies (e.g. "true") as plain-text Success in NativeImplicit mode', async () => {
            const agentType = new LoopAgentType();
            const parseSpy = vi.spyOn(
                agentType as unknown as { parseJSONResponse: (r: AIPromptRunResult) => unknown },
                'parseJSONResponse'
            );

            const promptResult = {
                success: true,
                result: 'true',
                rawResult: 'true',
                chatResult: { success: true },
                promptRun: { ToolCallingMode: 'NativeImplicit' },
            } as unknown as AIPromptRunResult;

            const step = await agentType.DetermineNextStep(
                promptResult,
                { agent: { Name: 'Chief of Staff', TypeConfiguration: null } } as unknown as ExecuteAgentParams,
                {},
                {}
            );

            expect(step.step).toBe('Success');
            expect(step.message).toBe('true');
            expect(parseSpy).not.toHaveBeenCalled();
        });
    });

    describe('AgentPromptContextAndDiscoveryHelper decision discovery timeout end-to-end', () => {
        it('waits for slow Calibrated Decision calls past 1500ms under the 4000ms default', async () => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            expect(DECISION_DISCOVERY_TIMEOUT_MS).toBe(4000);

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

        it('RunDecisionDiscovery forwards promptParams.decisionDiscoveryTimeoutMS to both the step record and abort timer', async () => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

            const helper = new AgentPromptContextAndDiscoveryHelper();
            const ctx = CreateMockAgentRunContext();
            const recordedSteps: Array<Record<string, unknown>> = [];
            ctx.AgentRun = { ID: 'run-1' } as never;
            ctx.OpeningRequest = 'Summarize Q4 revenue';
            ctx.Hooks = {
                ...ctx.Hooks,
                CreateStepEntity: vi.fn(async (input) => {
                    recordedSteps.push(input as unknown as Record<string, unknown>);
                    return { ID: 'step-1' } as never;
                }),
            };

            const promptHelper = { LinkLateDecisionPromptRun: vi.fn() } as never;
            const agent = { ID: 'agent-sage', Name: 'Sage' } as MJAIAgentEntityExtended;
            const user = { ID: 'user-1', Name: 'Test' } as never;

            vi.spyOn(helper, 'DiscoverAgent').mockImplementation((_c, _a, _u, _p, _h, _e, signal) =>
                new Promise((resolve) => {
                    const t = setTimeout(() => {
                        resolve({ Injected: true, Succeeded: true, Message: '<suggested_agent>Analytics</suggested_agent>' });
                    }, 3000);
                    signal.addEventListener('abort', () => clearTimeout(t), { once: true });
                })
            );
            vi.spyOn(helper, 'FinishDecisionDiscoveryStep').mockResolvedValue(undefined);

            // Short 500ms override aborts the 3000ms call and records timeoutMS: 500
            const pendingShort = helper.RunDecisionDiscovery(
                ctx,
                promptHelper,
                agent,
                user,
                { decisionDiscoveryTimeoutMS: 500 },
                undefined,
                undefined
            );
            await vi.advanceTimersByTimeAsync(500);
            const shortOutcome = await pendingShort;

            expect(shortOutcome.Succeeded).toBe(false);
            expect(shortOutcome.Reason).toContain('500ms');
            expect(recordedSteps[0]?.inputData).toMatchObject({ timeoutMS: 500 });

            // Oversized 3e9 override clamps to MAX_DECISION_DISCOVERY_TIMEOUT_MS (60000ms) instead of overflowing
            const pendingHuge = helper.RunDecisionDiscovery(
                ctx,
                promptHelper,
                agent,
                user,
                { decisionDiscoveryTimeoutMS: 3e9 },
                undefined,
                undefined
            );
            await vi.advanceTimersByTimeAsync(3000);
            const hugeOutcome = await pendingHuge;

            expect(hugeOutcome.Succeeded).toBe(true);
            expect(hugeOutcome.Injected).toBe(true);
            expect(recordedSteps[1]?.inputData).toMatchObject({ timeoutMS: MAX_DECISION_DISCOVERY_TIMEOUT_MS });
        });
    });

    describe('AgentPromptCatalogAndNarrowingHelper agentBaseAgentName fallback', () => {
        function buildHelperAndContext(agents: Array<{ ID: string; Name: string; Description?: string }>) {
            const engine = AIEngine.Instance;
            vi.spyOn(engine, 'Agents', 'get').mockReturnValue(agents as never);
            vi.spyOn(engine, 'GetAgentBaseCatalog').mockReturnValue({
                uniqueActiveSubAgents: [],
                subAgentDetails: '',
                subAgentCount: 0,
                activeActions: [],
                baseActionsRaw: [],
                actionDetails: '',
                clientToolDetails: '',
                clientToolCount: 0,
                skills: [],
                skillDetails: '',
                skillCount: 0,
            } as never);
            vi.spyOn(engine, 'GetAgentInheritanceChain').mockImplementation((id) =>
                agents.filter((a) => a.ID === id) as never
            );
            vi.spyOn(engine, 'GetUserRunnableAgentDirectory').mockReturnValue([] as never);
            vi.spyOn(engine, 'GetAgentConfigurationPresets').mockReturnValue([] as never);

            const ctx = CreateMockAgentRunContext();
            ctx.Depth = 0;
            ctx.Hooks = {
                ...ctx.Hooks,
                IsSubAgentConsultEnabledForSubAgent: () => false,
            };
            ctx.ActionPolicyHelper = {
                BindsAnyAction: () => false,
                CallerContextSections: () => ({ clientToolDetails: '', appContext: '' }),
            } as never;
            ctx.SkillsHelper = {
                GetAvailableSkillsForAgent: () => [],
            } as never;

            const helper = new AgentPromptCatalogAndNarrowingHelper();
            vi.spyOn(helper, 'EnsureCatalogNarrowing').mockResolvedValue(undefined);
            return { helper, ctx };
        }

        it('supplies agent.Name on base agents, baseAgent.Name on derived instances, and a neutral fallback when base is missing', async () => {
            const baseAgent = { ID: '11111111-1111-1111-1111-111111111111', Name: 'Chief of Staff', BaseAgentID: null, Description: 'Base' };
            const derivedWithBase = { ID: '22222222-2222-2222-2222-222222222222', Name: 'Pepper', BaseAgentID: baseAgent.ID, Description: 'Derived' };
            const derivedMissingBase = { ID: '33333333-3333-3333-3333-333333333333', Name: 'Atlas', BaseAgentID: '99999999-9999-9999-9999-999999999999', Description: 'Orphaned' };

            const { helper, ctx } = buildHelperAndContext([baseAgent, derivedWithBase, derivedMissingBase]);
            const promptHelper = {} as never;

            const baseCtx = await helper.GatherPromptTemplateData(ctx, promptHelper, baseAgent as never) as Record<string, unknown>;
            expect(baseCtx.agentBaseAgentName).toBe('Chief of Staff');
            expect(baseCtx.agentIsDerivedInstance).toBeUndefined();

            const derivedCtx = await helper.GatherPromptTemplateData(ctx, promptHelper, derivedWithBase as never) as Record<string, unknown>;
            expect(derivedCtx.agentBaseAgentName).toBe('Chief of Staff');
            expect(derivedCtx.agentIsDerivedInstance).toBe(true);

            const missingBaseCtx = await helper.GatherPromptTemplateData(ctx, promptHelper, derivedMissingBase as never) as Record<string, unknown>;
            expect(missingBaseCtx.agentBaseAgentName).toBe('base agent');
            expect(missingBaseCtx.agentBaseAgentName).not.toBe('Atlas');
            expect(missingBaseCtx.agentIsDerivedInstance).toBe(true);
        });
    });
});
