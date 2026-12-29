import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@memberjunction/ai';
import {
    GetValueFromPath,
    type AgentChatMessage,
    type AgentSubAgentRequest,
    type BaseAgentNextStep,
    type ExecuteAgentParams,
    type ExecuteAgentResult,
    type MJAIAgentEntityExtended,
    type MJAIAgentRunEntityExtended,
    type MJAIAgentRunStepEntityExtended,
} from '@memberjunction/ai-core-plus';
import type { MJAIAgentRelationshipEntity } from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import { AgentStepDispatcher } from '../AgentStepDispatcher';
import { SUB_AGENT_CONTEXT_PREFIX } from '../constants';
import { AgentSubAgentHelper } from '../helpers/subagents/AgentSubAgentHelper';
import { BuildToolResultTurn } from '../native-tools/tool-result-turns';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';

const ROOT_ID = '10000000-0000-4000-8000-000000000001';
const AGENT_A_ID = '20000000-0000-4000-8000-000000000002';
const AGENT_B_ID = '20000000-0000-4000-8000-00000000000b';
const RELATIONSHIP_ROOT_A_ID = '30000000-0000-4000-8000-000000000003';
const RELATIONSHIP_A_B_ID = '30000000-0000-4000-8000-000000000004';
const RELATIONSHIP_B_A_ID = '30000000-0000-4000-8000-000000000005';
const CHILD_RUN_ROUND1_ID = '60000000-0000-4000-8000-000000000001';
const CHILD_RUN_ROUND2_ID = '60000000-0000-4000-8000-000000000002';

function makeAgent(overrides: Partial<MJAIAgentEntityExtended> = {}): MJAIAgentEntityExtended {
    return {
        ID: ROOT_ID,
        Name: 'ParentAgent',
        Status: 'Active',
        ParentID: null,
        BaseAgentID: null,
        MessageMode: 'None',
        MaxMessages: null,
        ChatHandlingOption: null,
        MaxSubAgentConsultRounds: null,
        ...overrides,
    } as MJAIAgentEntityExtended;
}

function makeRelationship(overrides: Partial<MJAIAgentRelationshipEntity> = {}): MJAIAgentRelationshipEntity {
    return {
        ID: RELATIONSHIP_ROOT_A_ID,
        AgentID: ROOT_ID,
        SubAgentID: AGENT_A_ID,
        Status: 'Active',
        MessageMode: 'All',
        MaxMessages: null,
        ChatHandlingOption: null,
        SubAgentInputMapping: null,
        SubAgentOutputMapping: null,
        SubAgentContextPaths: JSON.stringify(['customer.tier', 'request.version']),
        ...overrides,
    } as MJAIAgentRelationshipEntity;
}

function makeParams(
    conversationMessages: ChatMessage[],
    overrides: Partial<ExecuteAgentParams> = {}
): ExecuteAgentParams {
    return {
        agent: makeAgent(),
        conversationMessages,
        ...overrides,
    } as ExecuteAgentParams;
}

function makeStepEntity(id: string): MJAIAgentRunStepEntityExtended {
    return {
        ID: id,
        StepNumber: 1,
        InputData: null,
        OutputData: null,
        PayloadAtStart: null,
        PayloadAtEnd: null,
        Success: null,
        ErrorMessage: null,
        TargetLogID: null,
        SubAgentRun: undefined,
    } as unknown as MJAIAgentRunStepEntityExtended;
}

function createHelperWithContext(
    executeSubAgentOverride?: (
        params: ExecuteAgentParams,
        subAgentRequest: AgentSubAgentRequest,
        subAgent: MJAIAgentEntityExtended,
        stepEntity: MJAIAgentRunStepEntityExtended,
        payload: unknown,
        contextMessage: ChatMessage | undefined,
        stepCount: number
    ) => Promise<ExecuteAgentResult>
): {
    helper: AgentSubAgentHelper;
    dispatcher: AgentStepDispatcher;
    ctx: ReturnType<typeof CreateMockAgentRunContext>;
} {
    const helper = new AgentSubAgentHelper();
    const dispatcher = new AgentStepDispatcher();
    let stepSeq = 0;
    const ctx = CreateMockAgentRunContext({
        StepDispatcher: dispatcher,
        Hooks: {
            GetValueFromPath,
            MakeToolTurnsSelfConsistent: (window) => helper.MakeToolTurnsSelfConsistent(ctx, window),
            PrepareSubAgentMessages: (p, req, sa, cm, cq) => helper.PrepareSubAgentMessages(ctx, p, req, sa, cm, cq),
            ResolveSubAgentChatHandlingOption: (parent, rel) => helper.ResolveSubAgentChatHandlingOption(ctx, parent, rel),
            CreateStepEntity: vi.fn(async () => makeStepEntity(`70000000-0000-4000-8000-${String(++stepSeq).padStart(12, '0')}`)),
            FinalizeStepEntity: vi.fn(async () => undefined),
            ...(executeSubAgentOverride
                ? {
                      ExecuteSubAgent: executeSubAgentOverride as ReturnType<typeof CreateMockAgentRunContext>['Hooks']['ExecuteSubAgent'],
                  }
                : {}),
        },
    });
    return { helper, dispatcher, ctx };
}

function isParentContextMessage(msg: ChatMessage): boolean {
    if (msg.role !== 'user' && msg.role !== 'system') {
        return false;
    }
    const meta = (msg as AgentChatMessage).metadata;
    if (meta?.conversationDetailId || meta?.userId) {
        return false;
    }
    if (meta?.messageType && meta.messageType !== 'system' && meta.messageType !== 'user') {
        return false;
    }
    return typeof msg.content === 'string' && msg.content.startsWith(SUB_AGENT_CONTEXT_PREFIX);
}

describe('SubAgentContextPaths recipient-scoped deduplication in PrepareSubAgentMessages (#6715)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('PrepareRelatedSubAgentContextMessage marker, shape, and subAgentId stamping', () => {
        it('formats wildcard and specific paths with SUB_AGENT_CONTEXT_PREFIX and stamps metadata.subAgentId when provided', () => {
            const { helper, ctx } = createHelperWithContext();

            const wildcardMsg = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { customer: { tier: 'Enterprise' } },
                ['*'],
                undefined,
                AGENT_A_ID
            ) as AgentChatMessage | null;
            expect(wildcardMsg).not.toBeNull();
            expect(wildcardMsg?.role).toBe('user');
            expect(String(wildcardMsg?.content)).toMatch(/^Parent Agent Context:\n\n/);
            expect(String(wildcardMsg?.content)).toContain('"tier": "Enterprise"');
            expect(wildcardMsg?.metadata).toEqual({ subAgentId: AGENT_A_ID });

            const pathMsg = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { customer: { tier: 'Enterprise' }, request: { version: 1 } },
                ['customer.tier', 'request.version'],
                undefined,
                AGENT_A_ID
            ) as AgentChatMessage | null;
            expect(pathMsg).toEqual({
                role: 'user',
                content: `${SUB_AGENT_CONTEXT_PREFIX}customer.tier:\nEnterprise\n\nrequest.version:\n1`,
                metadata: { subAgentId: AGENT_A_ID },
            });

            // Backward-compatible 3-arg call omits metadata when subAgentId is not supplied
            const unstampedMsg = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { customer: { tier: 'Enterprise' } },
                ['customer.tier']
            );
            expect(unstampedMsg).toEqual({
                role: 'user',
                content: `${SUB_AGENT_CONTEXT_PREFIX}customer.tier:\nEnterprise`,
            });
        });

        it('parallel BuildSubAgentInputs stamps metadata.subAgentId on generated contextMessage', async () => {
            const { helper, ctx } = createHelperWithContext();
            const subAgent = makeAgent({ ID: AGENT_A_ID, Name: 'RelatedSpecialist' });
            const relationship = makeRelationship({ SubAgentContextPaths: JSON.stringify(['customer.tier']) });
            const params = makeParams([{ role: 'user', content: 'Analyze' }]);
            const request: AgentSubAgentRequest = {
                id: AGENT_A_ID,
                name: 'RelatedSpecialist',
                message: 'Check tier',
                terminateAfter: false,
            };
            const decision: BaseAgentNextStep = {
                step: 'Sub-Agent',
                terminate: false,
                newPayload: { customer: { tier: 'Platinum' } },
            };

            const built = await helper.BuildSubAgentInputs(
                ctx,
                params,
                { request, subAgentEntity: subAgent, relationship },
                decision,
                undefined
            );

            expect(built.contextMessage).toEqual({
                role: 'user',
                content: `${SUB_AGENT_CONTEXT_PREFIX}customer.tier:\nPlatinum`,
                metadata: { subAgentId: AGENT_A_ID },
            });
        });
    });

    describe('Single-round injection', () => {
        it.each(['None', 'All', 'Latest', 'Bookend'] as const)(
            'injects contextMessage exactly once with metadata.subAgentId on a single round in %s mode',
            (mode) => {
                const { helper, ctx } = createHelperWithContext();
                vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                    makeRelationship({ MessageMode: mode, MaxMessages: mode === 'None' || mode === 'All' ? null : 3 }),
                ]);

                const subAgent = makeAgent({ ID: AGENT_A_ID, Name: 'RelatedSpecialist' });
                const contextMessage = helper.PrepareRelatedSubAgentContextMessage(
                    ctx,
                    { customer: { tier: 'Gold' }, request: { version: 1 } },
                    ['customer.tier', 'request.version'],
                    undefined,
                    AGENT_A_ID
                )!;
                const params = makeParams([
                    { role: 'user', content: 'Initial request' },
                    { role: 'assistant', content: 'Initial reply' },
                ]);
                const request: AgentSubAgentRequest = {
                    id: AGENT_A_ID,
                    name: 'RelatedSpecialist',
                    message: 'Analyze customer request',
                    terminateAfter: false,
                };

                const result = helper.PrepareSubAgentMessages(ctx, params, request, subAgent, contextMessage);
                const contextMessages = result.filter(isParentContextMessage) as AgentChatMessage[];

                expect(contextMessages).toHaveLength(1);
                expect(contextMessages[0]).toEqual(contextMessage);
                expect(contextMessages[0].metadata?.subAgentId).toBe(AGENT_A_ID);
                expect(result[result.length - 1]).toEqual({ role: 'user', content: 'Analyze customer request' });
            }
        );

        it('stamps metadata.subAgentId on the outgoing copy when a caller passes an unstamped SubAgentContextPaths message without mutating the input', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'All', MaxMessages: null }),
            ]);

            const subAgent = makeAgent({ ID: AGENT_A_ID, Name: 'RelatedSpecialist' });
            const unstampedContext: ChatMessage = {
                role: 'user',
                content: `${SUB_AGENT_CONTEXT_PREFIX}customer.tier:\nGold`,
            };

            const result = helper.PrepareSubAgentMessages(
                ctx,
                makeParams([{ role: 'user', content: 'Task' }]),
                { id: AGENT_A_ID, name: 'RelatedSpecialist', message: 'Go', terminateAfter: false },
                subAgent,
                unstampedContext
            );

            // Caller object was not mutated
            expect((unstampedContext as AgentChatMessage).metadata).toBeUndefined();
            // Outgoing message carries recipient subAgentId
            const injected = result.filter(isParentContextMessage) as AgentChatMessage[];
            expect(injected).toHaveLength(1);
            expect(injected[0].metadata).toEqual({ subAgentId: AGENT_A_ID });
        });
    });

    describe('Multi-hop ExecuteRelatedSubAgentStep flows (F-1 & F-2)', () => {
        it('Root -> A -> B with different SubAgentContextPaths preserves A inherited customer context alongside B draft context', async () => {
            const rootAgent = makeAgent({ ID: ROOT_ID, Name: 'RootAgent' });
            const agentA = makeAgent({ ID: AGENT_A_ID, Name: 'AgentA' });
            const agentB = makeAgent({ ID: AGENT_B_ID, Name: 'AgentB' });

            const relRootToA = makeRelationship({
                ID: RELATIONSHIP_ROOT_A_ID,
                AgentID: ROOT_ID,
                SubAgentID: AGENT_A_ID,
                MessageMode: 'All',
                SubAgentContextPaths: JSON.stringify(['customer']),
            });
            const relAToBWithDraft = makeRelationship({
                ID: RELATIONSHIP_A_B_ID,
                AgentID: AGENT_A_ID,
                SubAgentID: AGENT_B_ID,
                MessageMode: 'All',
                SubAgentContextPaths: JSON.stringify(['draft']),
            });
            const relAToBNoPaths = makeRelationship({
                ID: RELATIONSHIP_A_B_ID,
                AgentID: AGENT_A_ID,
                SubAgentID: AGENT_B_ID,
                MessageMode: 'All',
                SubAgentContextPaths: null,
            });

            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([relRootToA, relAToBWithDraft]);

            // Step 1: Root dispatches A via real ExecuteRelatedSubAgentStep
            let messagesDeliveredToA: ChatMessage[] = [];
            const rootRun = createHelperWithContext(async (p, req, sa, _step, _payload, cm) => {
                messagesDeliveredToA = rootRun.helper.PrepareSubAgentMessages(rootRun.ctx, p, req, sa, cm);
                return {
                    success: true,
                    agentRun: { ID: CHILD_RUN_ROUND1_ID, Status: 'Completed', FinalStep: 'Success' } as MJAIAgentRunEntityExtended,
                };
            });

            const rootParams = makeParams([{ role: 'user', content: 'Handle Acme request' }], { agent: rootAgent });
            const rootDecision: BaseAgentNextStep = {
                step: 'Sub-Agent',
                terminate: false,
                newPayload: { customer: 'Acme v2' },
                subAgent: { id: AGENT_A_ID, name: 'AgentA', message: 'Prepare draft for Acme', terminateAfter: false },
            };
            await rootRun.helper.ExecuteRelatedSubAgentStep(rootRun.ctx, rootParams, rootDecision, agentA, relRootToA);

            const contextsInA = messagesDeliveredToA.filter(isParentContextMessage) as AgentChatMessage[];
            expect(contextsInA).toHaveLength(1);
            expect(String(contextsInA[0].content)).toBe('Parent Agent Context:\n\ncustomer:\nAcme v2');
            expect(contextsInA[0].metadata?.subAgentId).toBe(AGENT_A_ID);

            // Step 2a: A dispatches B with SubAgentContextPaths = ['draft'] via real ExecuteRelatedSubAgentStep
            let messagesDeliveredToB: ChatMessage[] = [];
            const agentARun = createHelperWithContext(async (p, req, sa, _step, _payload, cm) => {
                messagesDeliveredToB = agentARun.helper.PrepareSubAgentMessages(agentARun.ctx, p, req, sa, cm);
                return {
                    success: true,
                    agentRun: { ID: CHILD_RUN_ROUND2_ID, Status: 'Completed', FinalStep: 'Success' } as MJAIAgentRunEntityExtended,
                };
            });

            const aParams = makeParams(
                messagesDeliveredToA.map((m) => rootRun.helper.CloneMessageForSubAgent(rootRun.ctx, m)),
                { agent: agentA }
            );
            const aDecision: BaseAgentNextStep = {
                step: 'Sub-Agent',
                terminate: false,
                newPayload: { draft: 'text' },
                subAgent: { id: AGENT_B_ID, name: 'AgentB', message: 'Review draft', terminateAfter: false },
            };
            await agentARun.helper.ExecuteRelatedSubAgentStep(agentARun.ctx, aParams, aDecision, agentB, relAToBWithDraft);

            const contextsInB = messagesDeliveredToB.filter(isParentContextMessage) as AgentChatMessage[];
            expect(contextsInB).toHaveLength(2);
            expect(contextsInB[0]).toEqual({
                role: 'user',
                content: 'Parent Agent Context:\n\ncustomer:\nAcme v2',
                metadata: { subAgentId: AGENT_A_ID },
            });
            expect(contextsInB[1]).toEqual({
                role: 'user',
                content: 'Parent Agent Context:\n\ndraft:\ntext',
                metadata: { subAgentId: AGENT_B_ID },
            });

            // Step 2b: Parity check — with SubAgentContextPaths = null, B also receives A's inherited customer context
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([relRootToA, relAToBNoPaths]);
            let messagesDeliveredToBWithoutPaths: ChatMessage[] = [];
            const agentANullRun = createHelperWithContext(async (p, req, sa, _step, _payload, cm) => {
                messagesDeliveredToBWithoutPaths = agentANullRun.helper.PrepareSubAgentMessages(
                    agentANullRun.ctx,
                    p,
                    req,
                    sa,
                    cm
                );
                return {
                    success: true,
                    agentRun: { ID: CHILD_RUN_ROUND2_ID, Status: 'Completed', FinalStep: 'Success' } as MJAIAgentRunEntityExtended,
                };
            });

            const aParamsNoPaths = makeParams(
                messagesDeliveredToA.map((m) => rootRun.helper.CloneMessageForSubAgent(rootRun.ctx, m)),
                { agent: agentA }
            );
            await agentANullRun.helper.ExecuteRelatedSubAgentStep(
                agentANullRun.ctx,
                aParamsNoPaths,
                aDecision,
                agentB,
                relAToBNoPaths
            );

            const contextsInBWithoutPaths = messagesDeliveredToBWithoutPaths.filter(isParentContextMessage) as AgentChatMessage[];
            expect(contextsInBWithoutPaths).toHaveLength(1);
            expect(contextsInBWithoutPaths[0]).toEqual(contextsInB[0]);
        });

        it('Root -> A -> B -> A re-entry replaces A stale context while preserving B inherited context', async () => {
            const rootAgent = makeAgent({ ID: ROOT_ID, Name: 'RootAgent' });
            const agentA = makeAgent({ ID: AGENT_A_ID, Name: 'AgentA' });
            const agentB = makeAgent({ ID: AGENT_B_ID, Name: 'AgentB' });

            const relRootToA = makeRelationship({
                ID: RELATIONSHIP_ROOT_A_ID,
                AgentID: ROOT_ID,
                SubAgentID: AGENT_A_ID,
                MessageMode: 'All',
                SubAgentContextPaths: JSON.stringify(['customer']),
            });
            const relAToB = makeRelationship({
                ID: RELATIONSHIP_A_B_ID,
                AgentID: AGENT_A_ID,
                SubAgentID: AGENT_B_ID,
                MessageMode: 'All',
                SubAgentContextPaths: JSON.stringify(['draft']),
            });
            const relBToA = makeRelationship({
                ID: RELATIONSHIP_B_A_ID,
                AgentID: AGENT_B_ID,
                SubAgentID: AGENT_A_ID,
                MessageMode: 'All',
                SubAgentContextPaths: JSON.stringify(['customer']),
            });

            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([relRootToA, relAToB, relBToA]);

            // Hop 1: Root -> A (customer: Acme v1)
            let msgsForA1: ChatMessage[] = [];
            const hop1 = createHelperWithContext(async (p, req, sa, _step, _payload, cm) => {
                msgsForA1 = hop1.helper.PrepareSubAgentMessages(hop1.ctx, p, req, sa, cm);
                return { success: true, agentRun: { Status: 'Completed', FinalStep: 'Success' } as MJAIAgentRunEntityExtended };
            });
            await hop1.helper.ExecuteRelatedSubAgentStep(
                hop1.ctx,
                makeParams([{ role: 'user', content: 'Kick off workflow' }], { agent: rootAgent }),
                {
                    step: 'Sub-Agent',
                    terminate: false,
                    newPayload: { customer: 'Acme v1' },
                    subAgent: { id: AGENT_A_ID, name: 'AgentA', message: 'Start', terminateAfter: false },
                },
                agentA,
                relRootToA
            );

            // Hop 2: A -> B (draft: rev1) — B inherits A's customer: Acme v1 AND receives draft: rev1
            let msgsForB: ChatMessage[] = [];
            const hop2 = createHelperWithContext(async (p, req, sa, _step, _payload, cm) => {
                msgsForB = hop2.helper.PrepareSubAgentMessages(hop2.ctx, p, req, sa, cm);
                return { success: true, agentRun: { Status: 'Completed', FinalStep: 'Success' } as MJAIAgentRunEntityExtended };
            });
            await hop2.helper.ExecuteRelatedSubAgentStep(
                hop2.ctx,
                makeParams(msgsForA1, { agent: agentA }),
                {
                    step: 'Sub-Agent',
                    terminate: false,
                    newPayload: { draft: 'rev1' },
                    subAgent: { id: AGENT_B_ID, name: 'AgentB', message: 'Audit draft', terminateAfter: false },
                },
                agentB,
                relAToB
            );
            expect(msgsForB.filter(isParentContextMessage)).toHaveLength(2);

            // Hop 3: B -> A (customer: Acme v2) — replaces A's stale Acme v1 while keeping B's draft: rev1
            let msgsForA2: ChatMessage[] = [];
            const hop3 = createHelperWithContext(async (p, req, sa, _step, _payload, cm) => {
                msgsForA2 = hop3.helper.PrepareSubAgentMessages(hop3.ctx, p, req, sa, cm);
                return { success: true, agentRun: { Status: 'Completed', FinalStep: 'Success' } as MJAIAgentRunEntityExtended };
            });
            await hop3.helper.ExecuteRelatedSubAgentStep(
                hop3.ctx,
                makeParams(msgsForB, { agent: agentB }),
                {
                    step: 'Sub-Agent',
                    terminate: false,
                    newPayload: { customer: 'Acme v2' },
                    subAgent: { id: AGENT_A_ID, name: 'AgentA', message: 'Revise for Acme v2', terminateAfter: false },
                },
                agentA,
                relBToA
            );

            const contextsInA2 = msgsForA2.filter(isParentContextMessage) as AgentChatMessage[];
            expect(contextsInA2).toHaveLength(2);
            expect(contextsInA2[0]).toEqual({
                role: 'user',
                content: 'Parent Agent Context:\n\ndraft:\nrev1',
                metadata: { subAgentId: AGENT_B_ID },
            });
            expect(contextsInA2[1]).toEqual({
                role: 'user',
                content: 'Parent Agent Context:\n\ncustomer:\nAcme v2',
                metadata: { subAgentId: AGENT_A_ID },
            });
            expect(msgsForA2.some((m) => String(m.content).includes('Acme v1'))).toBe(false);
        });

        it('Root -> A -> B deduplicates when B receives a byte-identical contextMessage to A inherited context', async () => {
            const rootAgent = makeAgent({ ID: ROOT_ID, Name: 'RootAgent' });
            const agentA = makeAgent({ ID: AGENT_A_ID, Name: 'AgentA' });
            const agentB = makeAgent({ ID: AGENT_B_ID, Name: 'AgentB' });

            const relRootToA = makeRelationship({
                ID: RELATIONSHIP_ROOT_A_ID,
                AgentID: ROOT_ID,
                SubAgentID: AGENT_A_ID,
                MessageMode: 'All',
                SubAgentContextPaths: JSON.stringify(['customer']),
            });
            const relAToB = makeRelationship({
                ID: RELATIONSHIP_A_B_ID,
                AgentID: AGENT_A_ID,
                SubAgentID: AGENT_B_ID,
                MessageMode: 'All',
                SubAgentContextPaths: JSON.stringify(['customer']),
            });

            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([relRootToA, relAToB]);

            let msgsForA: ChatMessage[] = [];
            const hop1 = createHelperWithContext(async (p, req, sa, _step, _payload, cm) => {
                msgsForA = hop1.helper.PrepareSubAgentMessages(hop1.ctx, p, req, sa, cm);
                return { success: true, agentRun: { Status: 'Completed', FinalStep: 'Success' } as MJAIAgentRunEntityExtended };
            });
            await hop1.helper.ExecuteRelatedSubAgentStep(
                hop1.ctx,
                makeParams([{ role: 'user', content: 'Handle Acme' }], { agent: rootAgent }),
                {
                    step: 'Sub-Agent',
                    terminate: false,
                    newPayload: { customer: 'Acme v2' },
                    subAgent: { id: AGENT_A_ID, name: 'AgentA', message: 'Step 1', terminateAfter: false },
                },
                agentA,
                relRootToA
            );

            let msgsForB: ChatMessage[] = [];
            const hop2 = createHelperWithContext(async (p, req, sa, _step, _payload, cm) => {
                msgsForB = hop2.helper.PrepareSubAgentMessages(hop2.ctx, p, req, sa, cm);
                return { success: true, agentRun: { Status: 'Completed', FinalStep: 'Success' } as MJAIAgentRunEntityExtended };
            });
            await hop2.helper.ExecuteRelatedSubAgentStep(
                hop2.ctx,
                makeParams(msgsForA, { agent: agentA }),
                {
                    step: 'Sub-Agent',
                    terminate: false,
                    newPayload: { customer: 'Acme v2' },
                    subAgent: { id: AGENT_B_ID, name: 'AgentB', message: 'Step 2', terminateAfter: false },
                },
                agentB,
                relAToB
            );

            const contextsInB = msgsForB.filter(isParentContextMessage) as AgentChatMessage[];
            expect(contextsInB).toHaveLength(1);
            expect(contextsInB[0]).toEqual({
                role: 'user',
                content: 'Parent Agent Context:\n\ncustomer:\nAcme v2',
                metadata: { subAgentId: AGENT_B_ID },
            });
        });

        it('consecutive consult rounds via ExecuteRelatedSubAgentStep on one shared parent history keep 0 context messages in parent history, 1 per round for child, and preserve sub-agent-consult messages', async () => {
            const parentAgent = makeAgent({
                ID: ROOT_ID,
                Name: 'DirectorAgent',
                ChatHandlingOption: 'Consult',
                MaxSubAgentConsultRounds: 3,
            });
            const subAgent = makeAgent({ ID: AGENT_A_ID, Name: 'RelatedSpecialist' });
            const relationship = makeRelationship({
                AgentID: ROOT_ID,
                SubAgentID: AGENT_A_ID,
                MessageMode: 'All',
                ChatHandlingOption: 'Consult',
                SubAgentContextPaths: JSON.stringify(['customer.tier', 'request.version']),
            });
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([relationship]);

            const capturedSubAgentMessages: ChatMessage[][] = [];
            let roundCounter = 0;

            const { helper, ctx } = createHelperWithContext(async (p, req, sa, _step, _payload, cm) => {
                roundCounter++;
                const matchedConsult = req.resumeRunId ? ctx.OpenSubAgentConsults.get(req.resumeRunId) : undefined;
                if (matchedConsult) {
                    ctx.OpenSubAgentConsults.delete(matchedConsult.childRunId);
                }
                const prepared = helper.PrepareSubAgentMessages(ctx, p, req, sa, cm, matchedConsult?.question);
                capturedSubAgentMessages.push(prepared);

                if (roundCounter === 1) {
                    return {
                        success: true,
                        agentRun: {
                            ID: CHILD_RUN_ROUND1_ID,
                            Status: 'Completed',
                            FinalStep: 'Chat',
                            Message: 'Which fiscal quarter should I target?',
                        } as MJAIAgentRunEntityExtended,
                    };
                }
                return {
                    success: true,
                    agentRun: {
                        ID: CHILD_RUN_ROUND2_ID,
                        Status: 'Completed',
                        FinalStep: 'Success',
                        Message: 'Quarterly report drafted for Q4.',
                    } as MJAIAgentRunEntityExtended,
                };
            });

            const sharedParentHistory: ChatMessage[] = [{ role: 'user', content: 'Draft the quarterly report' }];
            const sharedParams = makeParams(sharedParentHistory, { agent: parentAgent });

            // Round 1: child pauses with Chat (consult)
            const round1Step = await helper.ExecuteRelatedSubAgentStep(
                ctx,
                sharedParams,
                {
                    step: 'Sub-Agent',
                    terminate: false,
                    newPayload: { customer: { tier: 'Gold' }, request: { version: 1 } },
                    subAgent: { id: AGENT_A_ID, name: 'RelatedSpecialist', message: 'Start drafting', terminateAfter: false },
                },
                subAgent,
                relationship
            );

            expect(round1Step.step).toBe('Success');
            expect(round1Step.terminate).toBe(false);
            expect(ctx.OpenSubAgentConsults.has(CHILD_RUN_ROUND1_ID)).toBe(true);

            // Parent's shared history never gets SubAgentContextPaths context written back into it
            expect(sharedParentHistory.filter(isParentContextMessage)).toHaveLength(0);
            // Parent's shared history DOES contain the round-1 sub-agent-consult message tagged with subAgentId = AGENT_A_ID
            const parentConsultMessages = sharedParentHistory.filter(
                (m) => (m as AgentChatMessage).metadata?.messageType === 'sub-agent-consult'
            ) as AgentChatMessage[];
            expect(parentConsultMessages).toHaveLength(1);
            expect(parentConsultMessages[0].metadata?.subAgentId).toBe(AGENT_A_ID);

            // Round 2: parent resumes the child on the SAME shared parent history with updated payload
            const round2Step = await helper.ExecuteRelatedSubAgentStep(
                ctx,
                sharedParams,
                {
                    step: 'Sub-Agent',
                    terminate: false,
                    newPayload: { customer: { tier: 'Gold' }, request: { version: 2 } },
                    subAgent: {
                        id: AGENT_A_ID,
                        name: 'RelatedSpecialist',
                        message: 'Target fiscal Q4.',
                        terminateAfter: false,
                        resumeRunId: CHILD_RUN_ROUND1_ID,
                    },
                },
                subAgent,
                relationship
            );

            expect(round2Step.step).toBe('Success');
            expect(sharedParentHistory.filter(isParentContextMessage)).toHaveLength(0);
            expect(capturedSubAgentMessages).toHaveLength(2);

            // Round 1 delivered exactly 1 context message (version 1)
            const round1Contexts = capturedSubAgentMessages[0].filter(isParentContextMessage) as AgentChatMessage[];
            expect(round1Contexts).toHaveLength(1);
            expect(String(round1Contexts[0].content)).toContain('request.version:\n1');
            expect(round1Contexts[0].metadata?.subAgentId).toBe(AGENT_A_ID);

            // Round 2 delivered exactly 1 context message (version 2) AND preserved the sub-agent-consult message
            const round2Contexts = capturedSubAgentMessages[1].filter(isParentContextMessage) as AgentChatMessage[];
            expect(round2Contexts).toHaveLength(1);
            expect(String(round2Contexts[0].content)).toContain('request.version:\n2');
            expect(round2Contexts[0].metadata?.subAgentId).toBe(AGENT_A_ID);
            expect(
                capturedSubAgentMessages[1].some(
                    (m) => (m as AgentChatMessage).metadata?.messageType === 'sub-agent-consult'
                )
            ).toBe(true);
            // Round 2 ends with contextMessage, consult question (assistant), and parent's answer (user)
            const r2Tail = capturedSubAgentMessages[1].slice(-3);
            expect(String(r2Tail[0].content)).toContain('request.version:\n2');
            expect(r2Tail[1]).toEqual({ role: 'assistant', content: 'Which fiscal quarter should I target?' });
            expect(r2Tail[2]).toEqual({ role: 'user', content: 'Target fiscal Q4.' });
        });
    });

    describe('Recipient-scoped replacement across MessageMode when history already carries prior context for the same sub-agent', () => {
        it('All mode: replaces prior context addressed to the same subAgent.ID across 3 rounds (case-insensitive UUID match)', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'All', MaxMessages: null }),
            ]);
            const subAgent = makeAgent({ ID: AGENT_A_ID, Name: 'RelatedSpecialist' });

            // Round 1 (produces context stamped with AGENT_A_ID)
            const ctxRound1 = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { customer: { tier: 'Gold' }, request: { version: 1 } },
                ['customer.tier', 'request.version'],
                undefined,
                AGENT_A_ID.toUpperCase()
            )!;
            const round1Msgs = helper.PrepareSubAgentMessages(
                ctx,
                makeParams([{ role: 'user', content: 'Draft quarterly report' }]),
                { id: AGENT_A_ID, name: 'RelatedSpecialist', message: 'Start drafting', terminateAfter: false },
                subAgent,
                ctxRound1
            );
            expect(round1Msgs.filter(isParentContextMessage)).toHaveLength(1);

            // Round 2: carried history holds Round 1's stamped context (uppercase UUID vs lowercase subAgent.ID)
            const ctxRound2 = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { customer: { tier: 'Gold' }, request: { version: 2 } },
                ['customer.tier', 'request.version'],
                undefined,
                AGENT_A_ID
            )!;
            const round2Msgs = helper.PrepareSubAgentMessages(
                ctx,
                makeParams(round1Msgs),
                { id: AGENT_A_ID, name: 'RelatedSpecialist', message: 'Use fiscal Q4', terminateAfter: false },
                subAgent,
                ctxRound2,
                'Which quarter should I target?'
            );
            const round2ContextMsgs = round2Msgs.filter(isParentContextMessage);
            expect(round2ContextMsgs).toHaveLength(1);
            expect(String(round2ContextMsgs[0].content)).toContain('request.version:\n2');
            expect(String(round2ContextMsgs[0].content)).not.toContain('request.version:\n1');
            expect(round2Msgs.map((m) => String(m.content))).toEqual([
                'Draft quarterly report',
                'Start drafting',
                String(ctxRound2.content),
                'Which quarter should I target?',
                'Use fiscal Q4',
            ]);

            // Round 3: carried history holds Round 2's stamped context
            const ctxRound3 = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { customer: { tier: 'Platinum' }, request: { version: 3 } },
                ['customer.tier', 'request.version'],
                undefined,
                AGENT_A_ID
            )!;
            const round3Msgs = helper.PrepareSubAgentMessages(
                ctx,
                makeParams(round2Msgs),
                { id: AGENT_A_ID, name: 'RelatedSpecialist', message: 'Include EMEA breakdown', terminateAfter: false },
                subAgent,
                ctxRound3,
                'Should I include regional splits?'
            );
            const round3ContextMsgs = round3Msgs.filter(isParentContextMessage);
            expect(round3ContextMsgs).toHaveLength(1);
            expect(String(round3ContextMsgs[0].content)).toContain('customer.tier:\nPlatinum');
            expect(String(round3ContextMsgs[0].content)).toContain('request.version:\n3');
            expect(round3Msgs.map((m) => String(m.content))).toEqual([
                'Draft quarterly report',
                'Start drafting',
                'Which quarter should I target?',
                'Use fiscal Q4',
                String(ctxRound3.content),
                'Should I include regional splits?',
                'Include EMEA breakdown',
            ]);
        });

        it('Latest mode: strips prior context for the same subAgent.ID before slicing MaxMessages and appends only the latest copy', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'Latest', MaxMessages: 2 }),
            ]);
            const subAgent = makeAgent({ ID: AGENT_A_ID, Name: 'RelatedSpecialist' });

            const ctxRound1 = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { request: { version: 1 } },
                ['request.version'],
                undefined,
                AGENT_A_ID
            )!;
            const ctxRound2 = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { request: { version: 2 } },
                ['request.version'],
                undefined,
                AGENT_A_ID
            )!;

            // Place prior recipient-stamped context inside the last 2 messages so naive post-slice filtering would waste a MaxMessages slot
            const history: ChatMessage[] = [
                { role: 'user', content: 'm1' },
                { role: 'assistant', content: 'm2' },
                ctxRound1,
                { role: 'user', content: 'm3' },
            ];
            const result = helper.PrepareSubAgentMessages(
                ctx,
                makeParams(history),
                { id: AGENT_A_ID, name: 'RelatedSpecialist', message: 'Follow-up answer', terminateAfter: false },
                subAgent,
                ctxRound2,
                'Need clarification?'
            );

            const contextMsgs = result.filter(isParentContextMessage);
            expect(contextMsgs).toHaveLength(1);
            expect(String(contextMsgs[0].content)).toContain('request.version:\n2');
            expect(result.map((m) => String(m.content))).toEqual([
                'm2',
                'm3',
                String(ctxRound2.content),
                'Need clarification?',
                'Follow-up answer',
            ]);
        });

        it('Bookend mode: removes prior context for the same subAgent.ID from leading/trailing slots instead of pinning and duplicating it', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'Bookend', MaxMessages: 3 }),
            ]);
            const subAgent = makeAgent({ ID: AGENT_A_ID, Name: 'RelatedSpecialist' });

            const ctxRound1 = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { request: { version: 1 } },
                ['request.version'],
                undefined,
                AGENT_A_ID
            )!;
            const ctxRound2 = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { request: { version: 2 } },
                ['request.version'],
                undefined,
                AGENT_A_ID
            )!;
            const olderStampedCopy: AgentChatMessage = {
                role: 'user',
                content: 'Parent Agent Context:\n\nrequest.version:\n0',
                metadata: { subAgentId: AGENT_A_ID },
            };

            // Prior recipient-stamped contexts sit at index 0 (inside Bookend's firstTwo) AND near the tail
            const history: ChatMessage[] = [
                ctxRound1,
                { role: 'user', content: 'm1' },
                { role: 'assistant', content: 'm2' },
                { role: 'user', content: 'm3' },
                olderStampedCopy,
                { role: 'assistant', content: 'm4' },
            ];
            const result = helper.PrepareSubAgentMessages(
                ctx,
                makeParams(history),
                { id: AGENT_A_ID, name: 'RelatedSpecialist', message: 'Proceed', terminateAfter: false },
                subAgent,
                ctxRound2,
                'Confirm scope?'
            );

            const contextMsgs = result.filter(isParentContextMessage);
            expect(contextMsgs).toHaveLength(1);
            expect(String(contextMsgs[0].content)).toContain('request.version:\n2');
            // 4 real history messages [m1, m2, m3, m4] with MaxMessages=3 -> firstTwo [m1, m2], 1 omitted, remaining [m4]
            expect(result.map((m) => String(m.content))).toEqual([
                'm1',
                'm2',
                '[1 messages omitted for context management]',
                'm4',
                String(ctxRound2.content),
                'Confirm scope?',
                'Proceed',
            ]);
        });

        it('replaces prior recipient-stamped Parent Agent Context messages for both user and system roles', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'All', MaxMessages: null }),
            ]);
            const subAgent = makeAgent({ ID: AGENT_A_ID, Name: 'RelatedSpecialist' });

            const freshContext: AgentChatMessage = {
                role: 'user',
                content: 'Parent Agent Context:\n\nphase:\nfinal',
                metadata: { subAgentId: AGENT_A_ID },
            };
            const history: AgentChatMessage[] = [
                { role: 'user', content: 'Original task' },
                { role: 'user', content: 'Parent Agent Context:\n\nphase:\ndraft-user', metadata: { subAgentId: AGENT_A_ID } },
                { role: 'system', content: 'Parent Agent Context:\n\nphase:\ndraft-system', metadata: { subAgentId: AGENT_A_ID } },
                { role: 'assistant', content: 'Draft response' },
            ];

            const result = helper.PrepareSubAgentMessages(
                ctx,
                makeParams(history),
                { id: AGENT_A_ID, name: 'RelatedSpecialist', message: 'Finalize', terminateAfter: false },
                subAgent,
                freshContext
            );

            expect(result.map((m) => String(m.content))).toEqual([
                'Original task',
                'Draft response',
                'Parent Agent Context:\n\nphase:\nfinal',
                'Finalize',
            ]);
        });

        it('deduplicates an identical custom contextMessage via exact role+content equality without adding metadata', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'All', MaxMessages: null }),
            ]);
            const subAgent = makeAgent({ ID: AGENT_A_ID, Name: 'RelatedSpecialist' });
            const customContext: ChatMessage = {
                role: 'system',
                content: '# Context from Parent Agent\n{"project":"demo"}',
            };

            const round1 = helper.PrepareSubAgentMessages(
                ctx,
                makeParams([{ role: 'user', content: 'Begin' }]),
                { id: AGENT_A_ID, name: 'RelatedSpecialist', message: 'Round 1', terminateAfter: false },
                subAgent,
                customContext
            );
            expect(round1[1]).toEqual(customContext);

            const round2 = helper.PrepareSubAgentMessages(
                ctx,
                makeParams(round1),
                { id: AGENT_A_ID, name: 'RelatedSpecialist', message: 'Round 2', terminateAfter: false },
                subAgent,
                customContext,
                'Any changes?'
            );

            expect(round2.filter((m) => m.content === customContext.content)).toHaveLength(1);
            expect(round2.map((m) => String(m.content))).toEqual([
                'Begin',
                'Round 1',
                '# Context from Parent Agent\n{"project":"demo"}',
                'Any changes?',
                'Round 2',
            ]);
        });
    });

    describe('Preservation of unrelated, unstamped, lifecycle, and inherited messages + immutability', () => {
        it('preserves unrelated messages, unstamped prefix-only messages, other-recipient contexts, and sub-agent-consult/result messages with matching subAgentId', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'All', MaxMessages: null }),
            ]);
            const subAgent = makeAgent({ ID: AGENT_A_ID, Name: 'RelatedSpecialist' });

            const pairedAssistant: AgentChatMessage = {
                role: 'assistant',
                content: 'Calling helper tool',
                toolCalls: [{ id: 'tc-1', name: 'lookup', arguments: { id: 1 } }],
            };
            const pairedTool = BuildToolResultTurn([
                { toolCallId: 'tc-1', toolName: 'lookup', content: '{"ok":true}', isError: false },
            ]);
            const multimodalUser: ChatMessage = {
                role: 'user',
                content: [{ type: 'text', content: 'Look at this chart' }],
            };
            const persistedUserQuotingPrefix: AgentChatMessage = {
                role: 'user',
                content: 'Parent Agent Context:\n\nnewKey:\nnewValue',
                metadata: {
                    conversationDetailId: '40000000-0000-4000-8000-000000000004',
                    userId: '50000000-0000-4000-8000-000000000005',
                },
            };
            const unstampedDifferentPrefix: ChatMessage = {
                role: 'user',
                content: 'Parent Agent Context:\n\nunstampedKey:\nkeepMe',
            };
            const otherRecipientContext: AgentChatMessage = {
                role: 'user',
                content: 'Parent Agent Context:\n\nancestorKey:\nkeepForOtherAgent',
                metadata: { subAgentId: AGENT_B_ID },
            };
            const priorConsultMessage: AgentChatMessage = {
                role: 'user',
                content: '## Sub-agent RelatedSpecialist is asking you (round 1 of 3)\n**Question:** Which scope?',
                metadata: {
                    turnAdded: 1,
                    messageType: 'sub-agent-consult',
                    subAgentName: 'RelatedSpecialist',
                    subAgentId: AGENT_A_ID,
                },
            };
            const priorResultMessage: AgentChatMessage = {
                role: 'user',
                content: '## Sub-agent: RelatedSpecialist ✓\n**Status:** Completed',
                metadata: {
                    turnAdded: 2,
                    messageType: 'sub-agent-result',
                    subAgentName: 'RelatedSpecialist',
                    subAgentId: AGENT_A_ID,
                },
            };
            const staleSameRecipientContext: AgentChatMessage = {
                role: 'user',
                content: 'Parent Agent Context:\n\noldKey:\noldValue',
                metadata: { subAgentId: AGENT_A_ID },
            };

            const history: ChatMessage[] = [
                { role: 'system', content: 'Always respond with verified metrics.' },
                { role: 'user', content: 'Can you explain what Parent Agent Context: means?' },
                { role: 'assistant', content: 'Parent Agent Context:\n\nThat is an example quote.' },
                persistedUserQuotingPrefix,
                unstampedDifferentPrefix,
                otherRecipientContext,
                priorConsultMessage,
                priorResultMessage,
                multimodalUser,
                pairedAssistant,
                pairedTool,
                staleSameRecipientContext,
            ];

            const params = makeParams(history);
            const snapshot = JSON.stringify(params.conversationMessages);
            const freshContext = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { newKey: 'newValue' },
                ['newKey'],
                undefined,
                AGENT_A_ID
            )!;

            const result = helper.PrepareSubAgentMessages(
                ctx,
                params,
                { id: AGENT_A_ID, name: 'RelatedSpecialist', message: 'Continue', terminateAfter: false },
                subAgent,
                freshContext
            );

            // Original params.conversationMessages was not mutated
            expect(JSON.stringify(params.conversationMessages)).toBe(snapshot);

            // All 11 preserved messages remain intact; only staleSameRecipientContext is replaced by freshContext
            expect(result).toHaveLength(13);
            expect(result[0]).toEqual({ role: 'system', content: 'Always respond with verified metrics.' });
            expect(result[1]).toEqual({ role: 'user', content: 'Can you explain what Parent Agent Context: means?' });
            expect(result[2]).toEqual({ role: 'assistant', content: 'Parent Agent Context:\n\nThat is an example quote.' });
            expect(result[3]).toEqual(persistedUserQuotingPrefix);
            expect(result[4]).toEqual(unstampedDifferentPrefix);
            expect(result[5]).toEqual(otherRecipientContext);
            expect(result[6]).toEqual(priorConsultMessage);
            expect(result[7]).toEqual(priorResultMessage);
            expect(result[8]).toEqual(multimodalUser);
            expect(result[9]).toEqual(pairedAssistant);
            expect(result[10]).toEqual(pairedTool);
            expect(result[11]).toEqual(freshContext);
            expect(result[12]).toEqual({ role: 'user', content: 'Continue' });
        });

        it('does not strip existing Parent Agent Context messages when contextMessage is not provided', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'All', MaxMessages: null }),
            ]);
            const subAgent = makeAgent({ ID: AGENT_A_ID, Name: 'RelatedSpecialist' });
            const inheritedContext: AgentChatMessage = {
                role: 'user',
                content: 'Parent Agent Context:\n\ninherited:\ntrue',
                metadata: { subAgentId: AGENT_A_ID },
            };

            const result = helper.PrepareSubAgentMessages(
                ctx,
                makeParams([{ role: 'user', content: 'Task' }, inheritedContext]),
                { id: AGENT_A_ID, name: 'RelatedSpecialist', message: 'Run', terminateAfter: false },
                subAgent
            );

            expect(result.map((m) => String(m.content))).toEqual([
                'Task',
                'Parent Agent Context:\n\ninherited:\ntrue',
                'Run',
            ]);
        });
    });
});
