import { describe, expect, it, vi } from 'vitest';
import type {
    AgentConfiguration,
    AIPromptParams,
    AIPromptRunResult,
    ExecuteAgentParams,
    MJAIAgentEntityExtended,
    MJAIAgentRunStepEntityExtended,
    MJAIPromptEntityExtended,
} from '@memberjunction/ai-core-plus';
import type { MJAIAgentTypeEntity } from '@memberjunction/core-entities';
import { AgentMessagingHelper } from '../helpers/messaging/AgentMessagingHelper';
import { AgentPromptExecutionHelper } from '../helpers/prompt/AgentPromptExecutionHelper';
import { AgentPromptHelper } from '../helpers/prompt/AgentPromptHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';

function createFailedPromptStepHarness(promptResult: AIPromptRunResult) {
    const messagingHelper = new AgentMessagingHelper();
    const stepEntity = {
        ID: 'step-fail-1',
        StepType: 'Prompt',
        StepNumber: 1,
        Status: 'Running',
        StartedAt: new Date('2026-12-23T10:00:00.000Z'),
        CompletedAt: null,
        Success: null,
        ErrorMessage: null,
        PayloadAtStart: JSON.stringify({ input: 'hello' }),
        PayloadAtStartSourceStepID: null,
        PayloadAtEnd: null,
        PayloadAtEndSourceStepID: null,
        OutputData: null,
        TargetLogID: null,
    } as unknown as MJAIAgentRunStepEntityExtended;

    const finalizeSpy = vi.fn(
        async (
            entity: MJAIAgentRunStepEntityExtended,
            success: boolean,
            errorMessage?: string,
            outputData?: unknown,
        ) => {
            await messagingHelper.FinalizeStepEntity(ctx, entity, success, errorMessage, outputData);
        },
    );

    const ctx = CreateMockAgentRunContext({
        AgentTypeInstance: {
            GetPromptForStep: vi.fn(async () => ({ ID: 'prompt-1', Name: 'LoopPrompt' })),
        } as NonNullable<ReturnType<typeof CreateMockAgentRunContext>['AgentTypeInstance']>,
        Hooks: {
            CreateStepEntity: vi.fn(async () => stepEntity),
            FinalizeStepEntity: finalizeSpy,
            QueueStepSave: vi.fn(),
            SerializePayloadAtEnd: vi.fn((p: unknown) => JSON.stringify(p)),
            HasDefaultPayloadSerializers: () => true,
            PreparePromptParams: vi.fn(async () => ({ conversationMessages: [] }) as AIPromptParams),
            ExecutePrompt: vi.fn(async () => promptResult),
            IsFatalPromptError: vi.fn(() => false),
        },
    });

    const params: ExecuteAgentParams = {
        agent: { ID: 'agent-1', Name: 'TestAgent' } as MJAIAgentEntityExtended,
        payload: { input: 'hello' },
        conversationMessages: [],
    };

    const config: AgentConfiguration = {
        success: true,
        agentType: { ID: 'type-1', Name: 'Loop' } as MJAIAgentTypeEntity,
        childPrompt: { ID: 'prompt-1', Name: 'LoopPrompt' } as MJAIPromptEntityExtended,
    };

    return { ctx, params, config, stepEntity, finalizeSpy };
}

describe('AgentPromptExecutionHelper failed prompt structured errorInfo (RF-MJ-5 F-2)', () => {
    it('persists { errorInfo: { httpStatusCode, errorType } } into step.OutputData through FinalizeStepEntity', async () => {
        const { ctx, params, config, stepEntity, finalizeSpy } = createFailedPromptStepHarness({
            success: false,
            errorMessage: '429 Rate limit reached for gpt-4o',
            chatResult: {
                success: false,
                errorInfo: {
                    httpStatusCode: 429,
                    errorType: 'RateLimit',
                    severity: 'Retriable',
                    canFailover: true,
                },
            },
        } as AIPromptRunResult);

        const execHelper = new AgentPromptExecutionHelper();
        const promptHelper = new AgentPromptHelper();
        const result = await execHelper.ExecutePromptStep(ctx, promptHelper, params, config, undefined, 0);

        expect(result.step).toBe('Failed');
        expect(finalizeSpy).toHaveBeenCalledWith(stepEntity, false, '429 Rate limit reached for gpt-4o', {
            errorInfo: {
                httpStatusCode: 429,
                errorType: 'RateLimit',
            },
        });
        expect(stepEntity.OutputData).toBeTruthy();
        const parsed = JSON.parse(stepEntity.OutputData!) as {
            errorInfo?: { httpStatusCode?: number; errorType?: string };
            context?: { success?: boolean; errorMessage?: string };
        };
        expect(parsed.errorInfo).toEqual({
            httpStatusCode: 429,
            errorType: 'RateLimit',
        });
        expect(parsed.context?.success).toBe(false);
        expect(parsed.context?.errorMessage).toBe('429 Rate limit reached for gpt-4o');
    });

    it('passes undefined outputData when failed promptResult has no chatResult.errorInfo', async () => {
        const { ctx, params, config, stepEntity, finalizeSpy } = createFailedPromptStepHarness({
            success: false,
            errorMessage: 'No credentials found for any model-vendor combination',
        } as AIPromptRunResult);

        const execHelper = new AgentPromptExecutionHelper();
        const promptHelper = new AgentPromptHelper();
        const result = await execHelper.ExecutePromptStep(ctx, promptHelper, params, config, undefined, 0);

        expect(result.step).toBe('Failed');
        expect(finalizeSpy).toHaveBeenCalledWith(
            stepEntity,
            false,
            'No credentials found for any model-vendor combination',
            undefined,
        );
        expect(stepEntity.OutputData).toBeNull();
    });

    it('persists partial errorInfo when only errorType is present', async () => {
        const { ctx, params, config, stepEntity } = createFailedPromptStepHarness({
            success: false,
            errorMessage: 'No credentials found',
            chatResult: {
                success: false,
                errorInfo: {
                    errorType: 'NoCredentials',
                    severity: 'Fatal',
                    canFailover: false,
                },
            },
        } as AIPromptRunResult);

        const execHelper = new AgentPromptExecutionHelper();
        const promptHelper = new AgentPromptHelper();
        await execHelper.ExecutePromptStep(ctx, promptHelper, params, config, undefined, 0);

        const parsed = JSON.parse(stepEntity.OutputData!) as {
            errorInfo?: { httpStatusCode?: number; errorType?: string };
        };
        expect(parsed.errorInfo).toEqual({ errorType: 'NoCredentials' });
    });
});
