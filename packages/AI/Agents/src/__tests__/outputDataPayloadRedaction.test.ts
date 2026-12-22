import { describe, expect, it, vi } from 'vitest';
import type {
    AgentChatMessage,
    AgentConfiguration,
    AIPromptParams,
    AIPromptRunResult,
    BaseAgentNextStep,
    ExecuteAgentParams,
    MJAIAgentEntityExtended,
    MJAIAgentRunStepEntityExtended,
    MJAIPromptEntityExtended,
} from '@memberjunction/ai-core-plus';
import type { MJAIAgentTypeEntity } from '@memberjunction/core-entities';
import { AgentPromptExecutionHelper } from '../helpers/prompt/AgentPromptExecutionHelper';
import { AgentPromptHelper } from '../helpers/prompt/AgentPromptHelper';
import { AgentStoppedRunContinuationHelper } from '../helpers/messaging/AgentStoppedRunContinuationHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';

interface SamplePayload {
    clientRows: Array<{ ssn: string; name: string }>;
    embeddedSource: string;
}

const SENSITIVE_SENTINEL = 'SSN-999-88-7777-RAW-CLIENT-ROW';
const LARGE_SOURCE_SENTINEL = 'EMBEDDED_COMPONENT_SOURCE_'.repeat(200);
const REDACTED_SUMMARY = JSON.stringify({ redacted: true, rowCount: 1 });

function createPromptStepHarness(options: {
    initialPayload: SamplePayload;
    updatedPayload: SamplePayload;
    nextStepOverrides?: Partial<BaseAgentNextStep<SamplePayload>>;
    serializePayloadAtEnd?: (payload: unknown) => string | null;
}) {
    const finalizedSteps: Array<{
        stepEntity: MJAIAgentRunStepEntityExtended;
        success: boolean;
        errorMessage?: string;
        outputData?: Record<string, unknown>;
    }> = [];

    const stepEntity = {
        ID: 'step-prompt-1',
        StepType: 'Prompt',
        StepNumber: 1,
        Status: 'Running',
        PayloadAtStart: JSON.stringify(options.initialPayload),
        PayloadAtStartSourceStepID: null,
        PayloadAtEnd: null,
        PayloadAtEndSourceStepID: null,
        OutputData: null,
        TargetLogID: null,
    } as unknown as MJAIAgentRunStepEntityExtended;

    const serializePayloadAtEnd = options.serializePayloadAtEnd ?? (() => REDACTED_SUMMARY);
    const hasCustomSerializers = Boolean(options.serializePayloadAtEnd);

    const ctx = CreateMockAgentRunContext({
        AgentTypeInstance: {
            GetPromptForStep: vi.fn(async () => ({ ID: 'prompt-1', Name: 'LoopPrompt' })),
        } as NonNullable<ReturnType<typeof CreateMockAgentRunContext>['AgentTypeInstance']>,
        Hooks: {
            CreateStepEntity: vi.fn(async () => stepEntity),
            FinalizeStepEntity: vi.fn(async (entity, success, errorMessage, outputData) => {
                finalizedSteps.push({
                    stepEntity: entity,
                    success,
                    errorMessage,
                    outputData: outputData as Record<string, unknown> | undefined,
                });
                entity.OutputData = outputData ? JSON.stringify(outputData) : null;
            }),
            SerializePayloadAtEnd: vi.fn(serializePayloadAtEnd),
            HasDefaultPayloadSerializers: () => !hasCustomSerializers,
            PreparePromptParams: vi.fn(async () => ({ conversationMessages: [] }) as AIPromptParams),
            ExecutePrompt: vi.fn(async () => ({ success: true, result: '{}' }) as AIPromptRunResult),
            DetermineNextStep: vi.fn(async () => ({
                step: 'Actions' as const,
                terminate: false,
                reasoning: 'Executing lookup action',
                actions: [
                    {
                        name: 'LookupRecord',
                        params: [{ name: 'id', value: '42' }],
                        toolCallId: 'call_lookup_1',
                    },
                ],
                nativeTurn: {
                    text: 'Looking up record',
                    toolCalls: [{ id: 'call_lookup_1', name: 'action_LookupRecord', arguments: { id: '42' } }],
                    sendResultsNatively: true,
                },
                previousPayload: options.initialPayload,
                newPayload: options.updatedPayload,
                ...options.nextStepOverrides,
            })),
            ProcessNextStep: vi.fn(async (step) => step),
        },
    });

    const params: ExecuteAgentParams = {
        agent: { ID: 'agent-1', Name: 'SensitiveDataAgent' } as MJAIAgentEntityExtended,
        payload: options.initialPayload,
        conversationMessages: [],
    };

    const config: AgentConfiguration = {
        success: true,
        agentType: { ID: 'type-1', Name: 'Loop' } as MJAIAgentTypeEntity,
        childPrompt: { ID: 'prompt-1', Name: 'LoopPrompt' } as MJAIPromptEntityExtended,
    };

    return { ctx, params, config, stepEntity, finalizedSteps };
}

describe('AgentPromptExecutionHelper OutputData payload redaction (#7558)', () => {
    it('omits raw newPayload and previousPayload from OutputData.nextStep while respecting SerializePayloadAtEnd and preserving in-memory return values', async () => {
        const initialPayload: SamplePayload = {
            clientRows: [{ ssn: SENSITIVE_SENTINEL, name: 'Before' }],
            embeddedSource: LARGE_SOURCE_SENTINEL,
        };
        const updatedPayload: SamplePayload = {
            clientRows: [{ ssn: SENSITIVE_SENTINEL, name: 'After' }],
            embeddedSource: LARGE_SOURCE_SENTINEL + '_UPDATED',
        };

        const { ctx, params, config, stepEntity, finalizedSteps } = createPromptStepHarness({
            initialPayload,
            updatedPayload,
            serializePayloadAtEnd: () => REDACTED_SUMMARY,
        });

        const execHelper = new AgentPromptExecutionHelper();
        const promptHelper = new AgentPromptHelper();

        const returned = await execHelper.ExecutePromptStep<SamplePayload>(
            ctx,
            promptHelper,
            params,
            config,
            {
                step: 'Retry',
                terminate: false,
                newPayload: initialPayload,
                previousPayload: initialPayload,
            },
            0
        );

        expect(finalizedSteps).toHaveLength(1);
        const outputData = finalizedSteps[0].outputData;
        expect(outputData).toBeDefined();

        const persistedNextStep = outputData!.nextStep as Record<string, unknown>;
        expect(persistedNextStep).toBeDefined();
        expect(persistedNextStep).not.toHaveProperty('newPayload');
        expect(persistedNextStep).not.toHaveProperty('previousPayload');

        const serializedOutput = JSON.stringify(outputData);
        expect(serializedOutput).not.toContain(SENSITIVE_SENTINEL);
        expect(serializedOutput).not.toContain(LARGE_SOURCE_SENTINEL);

        // Decision fields remain intact for observability and stopped-run resume.
        expect(persistedNextStep.step).toBe('Actions');
        expect(persistedNextStep.terminate).toBe(false);
        expect(persistedNextStep.reasoning).toBe('Executing lookup action');
        expect(persistedNextStep.actions).toHaveLength(1);
        expect(persistedNextStep.nativeTurn).toBeDefined();

        // Subclass PayloadAtEnd serializer is still called and stores the redacted summary.
        expect(ctx.Hooks.SerializePayloadAtEnd).toHaveBeenCalledWith(updatedPayload);
        expect(stepEntity.PayloadAtEnd).toBe(REDACTED_SUMMARY);

        // In-memory return value still exposes payloads for subsequent loop steps.
        expect(returned.newPayload).toEqual(updatedPayload);
        expect(returned.previousPayload).toEqual(initialPayload);
    });

    it('omits newPayload and previousPayload even when a ProcessNextStep override injects them with default serializers', async () => {
        const initialPayload: SamplePayload = {
            clientRows: [{ ssn: SENSITIVE_SENTINEL, name: 'Initial' }],
            embeddedSource: LARGE_SOURCE_SENTINEL,
        };
        const injectedPayload: SamplePayload = {
            clientRows: [{ ssn: SENSITIVE_SENTINEL, name: 'InjectedBySubclass' }],
            embeddedSource: LARGE_SOURCE_SENTINEL + '_INJECTED',
        };

        const { ctx, params, config, finalizedSteps } = createPromptStepHarness({
            initialPayload,
            updatedPayload: initialPayload,
        });

        ctx.Hooks.DetermineNextStep = vi.fn(async () => ({
            step: 'Success' as const,
            terminate: true,
            reasoning: 'Done',
        }));
        ctx.Hooks.ProcessNextStep = vi.fn(async (step) => ({
            ...step,
            previousPayload: initialPayload,
            newPayload: injectedPayload,
        }));

        const execHelper = new AgentPromptExecutionHelper();
        const promptHelper = new AgentPromptHelper();

        await execHelper.ExecutePromptStep<SamplePayload>(ctx, promptHelper, params, config, undefined, 0);

        expect(finalizedSteps).toHaveLength(1);
        const outputData = finalizedSteps[0].outputData!;
        const persistedNextStep = outputData.nextStep as Record<string, unknown>;
        expect(persistedNextStep).not.toHaveProperty('newPayload');
        expect(persistedNextStep).not.toHaveProperty('previousPayload');
        expect(JSON.stringify(outputData)).not.toContain(SENSITIVE_SENTINEL);
        expect(JSON.stringify(outputData)).not.toContain(LARGE_SOURCE_SENTINEL);
    });

    it('preserves AgentStoppedRunContinuationHelper resume compatibility when OutputData.nextStep omits payload fields', async () => {
        const initialPayload: SamplePayload = {
            clientRows: [{ ssn: SENSITIVE_SENTINEL, name: 'Initial' }],
            embeddedSource: LARGE_SOURCE_SENTINEL,
        };

        const { ctx, params, config, stepEntity } = createPromptStepHarness({
            initialPayload,
            updatedPayload: initialPayload,
            serializePayloadAtEnd: () => REDACTED_SUMMARY,
        });

        const execHelper = new AgentPromptExecutionHelper();
        const promptHelper = new AgentPromptHelper();
        await execHelper.ExecutePromptStep<SamplePayload>(ctx, promptHelper, params, config, undefined, 0);

        // Verify persisted OutputData round-trips cleanly through BuildResumedStoppedRunTurns / readPromptStepDecision.
        const continuationHelper = new AgentStoppedRunContinuationHelper();
        const capturedDecisions: Array<BaseAgentNextStep | null> = [];
        const resumeCtx = CreateMockAgentRunContext({
            Hooks: {
                BuildStoppedRunTail: vi.fn((decision) => {
                    capturedDecisions.push(decision);
                    return [{ role: 'assistant', content: 'resumed' } as AgentChatMessage];
                }),
            },
        });

        const priorMessages: AgentChatMessage[] = [{ role: 'user', content: 'start' }];
        const turns = continuationHelper.BuildResumedStoppedRunTurns(
            resumeCtx,
            [
                {
                    StepNumber: 1,
                    StepType: 'Prompt',
                    StepName: 'Execute Agent Prompt',
                    Status: 'Completed',
                    Success: true,
                    InputData: JSON.stringify({ conversationMessages: priorMessages }),
                    OutputData: stepEntity.OutputData,
                },
            ],
            params
        );

        expect(turns).not.toBeNull();
        expect(capturedDecisions).toHaveLength(1);
        expect(capturedDecisions[0]?.step).toBe('Actions');
        expect(capturedDecisions[0]?.actions).toHaveLength(1);
        expect(capturedDecisions[0]?.nativeTurn?.sendResultsNatively).toBe(true);
        expect(capturedDecisions[0]).not.toHaveProperty('newPayload');
        expect(capturedDecisions[0]).not.toHaveProperty('previousPayload');
    });
});
