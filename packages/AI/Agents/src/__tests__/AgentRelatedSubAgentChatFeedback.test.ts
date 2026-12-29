/**
 * Unit tests for Issue #6710:
 * Root agent propagating a child sub-agent `Chat` step under `ChatHandlingOption = null`
 * must invoke `RaiseFeedbackRequest` so an `MJ: AI Agent Requests` row is created.
 *
 * Also verifies `RaiseFeedbackRequest` is NOT invoked when:
 * - `ctx.Depth > 0` (non-root agent), or
 * - `validatedStep.step !== 'Chat'` (e.g. remapped to `'Success'`, `'Failed'`, or `'Retry'`).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    AgentSubAgentRequest,
    BaseAgentNextStep,
    ExecuteAgentParams,
    ExecuteAgentResult,
    MJAIAgentEntityExtended,
    MJAIAgentRunEntityExtended,
    MJAIAgentRunStepEntityExtended,
} from '@memberjunction/ai-core-plus';
import type { MJAIAgentEntity, MJAIAgentRelationshipEntity } from '@memberjunction/core-entities';
import { UserInfo } from '@memberjunction/core';
import { BaseAgentType } from '../agent-types/base-agent-type';
import { AgentStepValidationHelper } from '../helpers/steps/AgentStepValidationHelper';
import { AgentRelatedSubAgentAndTaskGraphHelper } from '../helpers/subagents/AgentRelatedSubAgentAndTaskGraphHelper';
import { AgentSubAgentHelper } from '../helpers/subagents/AgentSubAgentHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';

let mockRelationships: MJAIAgentRelationshipEntity[] = [];

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        get Instance() {
            return {
                AgentRelationships: mockRelationships,
            };
        },
    },
}));

const ROOT_AGENT_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const CHILD_AGENT_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const ROOT_RUN_ID = 'aaaaaaaa-2222-4000-8000-000000000001';
const CHILD_RUN_ID = 'bbbbbbbb-2222-4000-8000-000000000001';
const STEP_ID = 'aaaaaaaa-1111-4000-8000-000000000001';
const USER_ID = 'aaaaaaaa-0000-4000-8000-000000000008';

class FlowAgentTypeStub extends BaseAgentType {
    public override get InjectLoopResultsAsMessage(): boolean {
        return false;
    }
    public async Initialize(): Promise<void> {}
    public async DetermineInitialStep(): Promise<null> {
        return null;
    }
    public async DetermineNextStep(): Promise<null> {
        return null;
    }
    public async PreProcessNextStep(): Promise<void> {}
    public GetPromptForStep(): null {
        return null;
    }
}

function makeAgent(
    id: string,
    name: string,
    chatHandlingOption: MJAIAgentEntity['ChatHandlingOption'] = null,
    maxConsultRounds: number | null = null
): MJAIAgentEntityExtended {
    return {
        ID: id,
        Name: name,
        ChatHandlingOption: chatHandlingOption,
        MaxSubAgentConsultRounds: maxConsultRounds,
    } as MJAIAgentEntityExtended;
}

function makeParams(parentAgent: MJAIAgentEntityExtended): ExecuteAgentParams<Record<string, never>> {
    return {
        agent: parentAgent,
        conversationMessages: [{ role: 'user', content: 'Run the task' }],
        contextUser: new UserInfo(null, { ID: USER_ID, Name: 'Test User', Email: 'test@example.com' }),
    };
}

function makeSubAgentChatResult(message: string): ExecuteAgentResult<Record<string, string>> {
    return {
        success: true,
        payload: { draft: 'v1' },
        agentRun: {
            ID: CHILD_RUN_ID,
            AgentID: CHILD_AGENT_ID,
            Status: 'AwaitingFeedback',
            FinalStep: 'Chat',
            Message: message,
        } as MJAIAgentRunEntityExtended,
    };
}

function makeStepEntity(): MJAIAgentRunStepEntityExtended {
    return {
        ID: STEP_ID,
        AgentRunID: ROOT_RUN_ID,
        StepType: 'Sub-Agent',
        StepName: 'Execute Sub-Agent: ChildAgent',
    } as MJAIAgentRunStepEntityExtended;
}

function createRunContextWithRealValidation(options: {
    depth: number;
    agentTypeInstance?: BaseAgentType;
    priorConsultRounds?: number;
}) {
    const raiseFeedbackRequest = vi.fn(async () => undefined);
    const finalizeStepEntity = vi.fn(async () => undefined);
    const subAgentHelper = new AgentSubAgentHelper();
    const stepValidationHelper = new AgentStepValidationHelper();

    const ctx = CreateMockAgentRunContext({
        Depth: options.depth,
        AgentTypeInstance: options.agentTypeInstance,
        Hooks: {
            RaiseFeedbackRequest: raiseFeedbackRequest,
            FinalizeStepEntity: finalizeStepEntity,
            ResolveSubAgentChatHandlingOption: (parentAgent, relationship) =>
                subAgentHelper.ResolveSubAgentChatHandlingOption(ctx, parentAgent, relationship),
            ValidateChatNextStep: (params, nextStep, currentPayload, agentRun, currentStep, overrideOption) =>
                stepValidationHelper.ValidateChatNextStep(
                    ctx,
                    params,
                    nextStep,
                    currentPayload,
                    agentRun,
                    currentStep,
                    overrideOption
                ),
            ValidateNextStep: async (_params, nextStep) => nextStep,
        },
    });

    if (options.priorConsultRounds !== undefined) {
        ctx.SubAgentConsultRounds.set(CHILD_AGENT_ID, options.priorConsultRounds);
    }

    return { ctx, subAgentHelper, raiseFeedbackRequest, finalizeStepEntity };
}

describe('AgentRelatedSubAgentAndTaskGraphHelper.HandleSingleSubAgentChatStep (#6710)', () => {
    const helper = new AgentRelatedSubAgentAndTaskGraphHelper();
    const subAgentRequest: AgentSubAgentRequest<Record<string, never>> = {
        name: 'ChildAgent',
        message: 'Handle sub-task',
        terminateAfter: false,
    };
    const previousDecision: BaseAgentNextStep<Record<string, string>, Record<string, never>> = {
        step: 'Sub-Agent',
        terminate: false,
        newPayload: { initial: 'true' },
    };

    beforeEach(() => {
        vi.clearAllMocks();
        mockRelationships = [];
    });

    it('calls RaiseFeedbackRequest when a root agent (depth === 0) propagates a child Chat step with ChatHandlingOption = null', async () => {
        const parentAgent = makeAgent(ROOT_AGENT_ID, 'RootAgent', null);
        const childAgent = makeAgent(CHILD_AGENT_ID, 'ChildAgent', null);
        const params = makeParams(parentAgent);
        const stepEntity = makeStepEntity();
        const subAgentResult = makeSubAgentChatResult('Which environment should I deploy to?');
        const { ctx, subAgentHelper, raiseFeedbackRequest } = createRunContextWithRealValidation({ depth: 0 });

        const result = await helper.HandleSingleSubAgentChatStep(
            ctx,
            subAgentHelper,
            params,
            previousDecision,
            subAgentRequest,
            childAgent,
            undefined,
            subAgentResult,
            { draft: 'v1' },
            stepEntity,
            {}
        );

        expect(result.step).toBe('Chat');
        expect(result.terminate).toBe(true);
        expect(result.message).toBe('Which environment should I deploy to?');
        expect(raiseFeedbackRequest).toHaveBeenCalledTimes(1);
        expect(raiseFeedbackRequest).toHaveBeenCalledWith(
            params,
            stepEntity,
            expect.objectContaining({
                step: 'Chat',
                terminate: true,
                message: 'Which environment should I deploy to?',
            })
        );
    });

    it('calls RaiseFeedbackRequest when a root Flow agent downgrades ChatHandlingOption = Consult to null', async () => {
        const parentAgent = makeAgent(ROOT_AGENT_ID, 'FlowRootAgent', 'Consult');
        const childAgent = makeAgent(CHILD_AGENT_ID, 'ChildAgent', null);
        const params = makeParams(parentAgent);
        const stepEntity = makeStepEntity();
        const subAgentResult = makeSubAgentChatResult('Flow child question?');
        const { ctx, subAgentHelper, raiseFeedbackRequest } = createRunContextWithRealValidation({
            depth: 0,
            agentTypeInstance: new FlowAgentTypeStub(),
        });

        const result = await helper.HandleSingleSubAgentChatStep(
            ctx,
            subAgentHelper,
            params,
            previousDecision,
            subAgentRequest,
            childAgent,
            undefined,
            subAgentResult,
            { draft: 'v1' },
            stepEntity,
            {}
        );

        expect(result.step).toBe('Chat');
        expect(result.terminate).toBe(true);
        expect(raiseFeedbackRequest).toHaveBeenCalledTimes(1);
    });

    it('calls RaiseFeedbackRequest when a root agent under Consult exceeds MaxSubAgentConsultRounds', async () => {
        const parentAgent = makeAgent(ROOT_AGENT_ID, 'ConsultRootAgent', 'Consult', 1);
        const childAgent = makeAgent(CHILD_AGENT_ID, 'ChildAgent', null);
        const params = makeParams(parentAgent);
        const stepEntity = makeStepEntity();
        const subAgentResult = makeSubAgentChatResult('Bound exceeded question?');
        const { ctx, subAgentHelper, raiseFeedbackRequest } = createRunContextWithRealValidation({
            depth: 0,
            priorConsultRounds: 1,
        });

        const result = await helper.HandleSingleSubAgentChatStep(
            ctx,
            subAgentHelper,
            params,
            previousDecision,
            subAgentRequest,
            childAgent,
            undefined,
            subAgentResult,
            { draft: 'v1' },
            stepEntity,
            {}
        );

        expect(result.step).toBe('Chat');
        expect(result.terminate).toBe(true);
        expect(raiseFeedbackRequest).toHaveBeenCalledTimes(1);
    });

    it('does NOT call RaiseFeedbackRequest at non-root depth (depth > 0) when ChatHandlingOption = null', async () => {
        const parentAgent = makeAgent(ROOT_AGENT_ID, 'MiddleAgent', null);
        const childAgent = makeAgent(CHILD_AGENT_ID, 'LeafAgent', null);
        const params = makeParams(parentAgent);
        const stepEntity = makeStepEntity();
        const subAgentResult = makeSubAgentChatResult('Nested child question?');
        const { ctx, subAgentHelper, raiseFeedbackRequest } = createRunContextWithRealValidation({ depth: 1 });

        const result = await helper.HandleSingleSubAgentChatStep(
            ctx,
            subAgentHelper,
            params,
            previousDecision,
            subAgentRequest,
            childAgent,
            undefined,
            subAgentResult,
            { draft: 'v1' },
            stepEntity,
            {}
        );

        expect(result.step).toBe('Chat');
        expect(result.terminate).toBe(true);
        expect(raiseFeedbackRequest).not.toHaveBeenCalled();
    });

    it.each(['Success', 'Failed', 'Retry'] as const)(
        'does NOT call RaiseFeedbackRequest at root depth when ChatHandlingOption = %s remaps Chat away from Chat',
        async (remapOption) => {
            const parentAgent = makeAgent(ROOT_AGENT_ID, 'RootAgent', remapOption);
            const childAgent = makeAgent(CHILD_AGENT_ID, 'ChildAgent', null);
            const params = makeParams(parentAgent);
            const stepEntity = makeStepEntity();
            const subAgentResult = makeSubAgentChatResult('Remapped child question?');
            const { ctx, subAgentHelper, raiseFeedbackRequest } = createRunContextWithRealValidation({ depth: 0 });

            const result = await helper.HandleSingleSubAgentChatStep(
                ctx,
                subAgentHelper,
                params,
                previousDecision,
                subAgentRequest,
                childAgent,
                undefined,
                subAgentResult,
                { draft: 'v1' },
                stepEntity,
                {}
            );

            expect(result.step).toBe(remapOption);
            expect(raiseFeedbackRequest).not.toHaveBeenCalled();
        }
    );
});
