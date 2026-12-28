import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@memberjunction/ai';
import {
    GetValueFromPath,
    type AgentChatMessage,
    type AgentSubAgentRequest,
    type ExecuteAgentParams,
    type MJAIAgentEntityExtended,
} from '@memberjunction/ai-core-plus';
import type { MJAIAgentRelationshipEntity } from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import { AgentStepDispatcher } from '../AgentStepDispatcher';
import { SUB_AGENT_CONTEXT_PREFIX } from '../constants';
import { AgentSubAgentHelper } from '../helpers/subagents/AgentSubAgentHelper';
import { BuildToolResultTurn } from '../native-tools/tool-result-turns';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';

const PARENT_ID = '10000000-0000-4000-8000-000000000001';
const SUB_AGENT_ID = '20000000-0000-4000-8000-000000000002';
const RELATIONSHIP_ID = '30000000-0000-4000-8000-000000000003';

function makeAgent(overrides: Partial<MJAIAgentEntityExtended> = {}): MJAIAgentEntityExtended {
    return {
        ID: PARENT_ID,
        Name: 'ParentAgent',
        Status: 'Active',
        ParentID: null,
        BaseAgentID: null,
        MessageMode: 'None',
        MaxMessages: null,
        ...overrides,
    } as MJAIAgentEntityExtended;
}

function makeRelationship(overrides: Partial<MJAIAgentRelationshipEntity> = {}): MJAIAgentRelationshipEntity {
    return {
        ID: RELATIONSHIP_ID,
        AgentID: PARENT_ID,
        SubAgentID: SUB_AGENT_ID,
        Status: 'Active',
        MessageMode: 'All',
        MaxMessages: null,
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

function createHelperWithContext(): {
    helper: AgentSubAgentHelper;
    dispatcher: AgentStepDispatcher;
    ctx: ReturnType<typeof CreateMockAgentRunContext>;
} {
    const helper = new AgentSubAgentHelper();
    const dispatcher = new AgentStepDispatcher();
    const ctx = CreateMockAgentRunContext({
        StepDispatcher: dispatcher,
        Hooks: {
            GetValueFromPath,
            MakeToolTurnsSelfConsistent: (window) => helper.MakeToolTurnsSelfConsistent(ctx, window),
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
    return typeof msg.content === 'string' && msg.content.startsWith(SUB_AGENT_CONTEXT_PREFIX);
}

describe('SubAgentContextPaths context message deduplication in PrepareSubAgentMessages (#6715)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('PrepareRelatedSubAgentContextMessage marker and shape', () => {
        it('formats wildcard and specific paths with the shared Parent Agent Context prefix', () => {
            const { helper, ctx } = createHelperWithContext();

            const wildcardMsg = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { customer: { tier: 'Enterprise' } },
                ['*']
            );
            expect(wildcardMsg).not.toBeNull();
            expect(wildcardMsg?.role).toBe('user');
            expect(String(wildcardMsg?.content)).toMatch(/^Parent Agent Context:\n\n/);
            expect(String(wildcardMsg?.content)).toContain('"tier": "Enterprise"');

            const pathMsg = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { customer: { tier: 'Enterprise' }, request: { version: 1 } },
                ['customer.tier', 'request.version']
            );
            expect(pathMsg).not.toBeNull();
            expect(pathMsg).toEqual({
                role: 'user',
                content: `${SUB_AGENT_CONTEXT_PREFIX}customer.tier:\nEnterprise\n\nrequest.version:\n1`,
            });
        });
    });

    describe('Single-round injection', () => {
        it.each(['None', 'All', 'Latest', 'Bookend'] as const)(
            'injects contextMessage exactly once on a single round in %s mode',
            (mode) => {
                const { helper, ctx } = createHelperWithContext();
                vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                    makeRelationship({ MessageMode: mode, MaxMessages: mode === 'None' || mode === 'All' ? null : 3 }),
                ]);

                const subAgent = makeAgent({ ID: SUB_AGENT_ID, Name: 'RelatedSpecialist' });
                const contextMessage = helper.PrepareRelatedSubAgentContextMessage(
                    ctx,
                    { customer: { tier: 'Gold' }, request: { version: 1 } },
                    ['customer.tier', 'request.version']
                )!;
                const params = makeParams([
                    { role: 'user', content: 'Initial request' },
                    { role: 'assistant', content: 'Initial reply' },
                ]);
                const request: AgentSubAgentRequest = {
                    id: SUB_AGENT_ID,
                    name: 'RelatedSpecialist',
                    message: 'Analyze customer request',
                    terminateAfter: false,
                };

                const result = helper.PrepareSubAgentMessages(ctx, params, request, subAgent, contextMessage);
                const contextMessages = result.filter(isParentContextMessage);

                expect(contextMessages).toHaveLength(1);
                expect(contextMessages[0]).toEqual(contextMessage);
                expect(result[result.length - 1]).toEqual({ role: 'user', content: 'Analyze customer request' });
            }
        );
    });

    describe('Multi-round consults deduplicate and replace prior SubAgentContextPaths context', () => {
        it('All mode: replaces prior SubAgentContextPaths context across 3 consult rounds, keeping only the latest copy', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'All', MaxMessages: null }),
            ]);
            const subAgent = makeAgent({ ID: SUB_AGENT_ID, Name: 'RelatedSpecialist' });

            // Round 1
            const ctxRound1 = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { customer: { tier: 'Gold' }, request: { version: 1 } },
                ['customer.tier', 'request.version']
            )!;
            const round1Msgs = helper.PrepareSubAgentMessages(
                ctx,
                makeParams([{ role: 'user', content: 'Draft quarterly report' }]),
                { id: SUB_AGENT_ID, name: 'RelatedSpecialist', message: 'Start drafting', terminateAfter: false },
                subAgent,
                ctxRound1
            );
            expect(round1Msgs.filter(isParentContextMessage)).toHaveLength(1);

            // Round 2: prior sub-agent conversation history carries Round 1's contextMessage
            const ctxRound2 = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { customer: { tier: 'Gold' }, request: { version: 2 } },
                ['customer.tier', 'request.version']
            )!;
            const round2Msgs = helper.PrepareSubAgentMessages(
                ctx,
                makeParams(round1Msgs),
                { id: SUB_AGENT_ID, name: 'RelatedSpecialist', message: 'Use fiscal Q4', terminateAfter: false },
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

            // Round 3: prior history carries Round 2's contextMessage
            const ctxRound3 = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { customer: { tier: 'Platinum' }, request: { version: 3 } },
                ['customer.tier', 'request.version']
            )!;
            const round3Msgs = helper.PrepareSubAgentMessages(
                ctx,
                makeParams(round2Msgs),
                { id: SUB_AGENT_ID, name: 'RelatedSpecialist', message: 'Include EMEA breakdown', terminateAfter: false },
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

        it('Latest mode: strips prior SubAgentContextPaths context before slicing MaxMessages and appends only the latest copy', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'Latest', MaxMessages: 2 }),
            ]);
            const subAgent = makeAgent({ ID: SUB_AGENT_ID, Name: 'RelatedSpecialist' });

            const ctxRound1 = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { request: { version: 1 } },
                ['request.version']
            )!;
            const ctxRound2 = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { request: { version: 2 } },
                ['request.version']
            )!;

            // Place prior context message inside the last 2 messages so naive post-slice filtering would waste a MaxMessages slot
            const history: ChatMessage[] = [
                { role: 'user', content: 'm1' },
                { role: 'assistant', content: 'm2' },
                ctxRound1,
                { role: 'user', content: 'm3' },
            ];
            const result = helper.PrepareSubAgentMessages(
                ctx,
                makeParams(history),
                { id: SUB_AGENT_ID, name: 'RelatedSpecialist', message: 'Follow-up answer', terminateAfter: false },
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

        it('Bookend mode: removes prior SubAgentContextPaths context from leading/trailing slots instead of pinning and duplicating it', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'Bookend', MaxMessages: 3 }),
            ]);
            const subAgent = makeAgent({ ID: SUB_AGENT_ID, Name: 'RelatedSpecialist' });

            const ctxRound1 = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { request: { version: 1 } },
                ['request.version']
            )!;
            const ctxRound2 = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { request: { version: 2 } },
                ['request.version']
            )!;

            // Prior context sits at index 0 (inside Bookend's firstTwo window) AND another stale copy sits near the tail
            const history: ChatMessage[] = [
                ctxRound1,
                { role: 'user', content: 'm1' },
                { role: 'assistant', content: 'm2' },
                { role: 'user', content: 'm3' },
                { role: 'user', content: 'Parent Agent Context:\n\nrequest.version:\n0' },
                { role: 'assistant', content: 'm4' },
            ];
            const result = helper.PrepareSubAgentMessages(
                ctx,
                makeParams(history),
                { id: SUB_AGENT_ID, name: 'RelatedSpecialist', message: 'Proceed', terminateAfter: false },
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

        it('deduplicates prior Parent Agent Context messages for both user and system roles', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'All', MaxMessages: null }),
            ]);
            const subAgent = makeAgent({ ID: SUB_AGENT_ID, Name: 'RelatedSpecialist' });

            const freshContext: ChatMessage = {
                role: 'user',
                content: 'Parent Agent Context:\n\nphase:\nfinal',
            };
            const history: ChatMessage[] = [
                { role: 'user', content: 'Original task' },
                { role: 'user', content: 'Parent Agent Context:\n\nphase:\ndraft-user' },
                { role: 'system', content: 'Parent Agent Context:\n\nphase:\ndraft-system' },
                { role: 'assistant', content: 'Draft response' },
            ];

            const result = helper.PrepareSubAgentMessages(
                ctx,
                makeParams(history),
                { id: SUB_AGENT_ID, name: 'RelatedSpecialist', message: 'Finalize', terminateAfter: false },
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

        it('deduplicates an identical custom contextMessage passed across rounds', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'All', MaxMessages: null }),
            ]);
            const subAgent = makeAgent({ ID: SUB_AGENT_ID, Name: 'RelatedSpecialist' });
            const customContext: ChatMessage = {
                role: 'system',
                content: '# Context from Parent Agent\n{"project":"demo"}',
            };

            const round1 = helper.PrepareSubAgentMessages(
                ctx,
                makeParams([{ role: 'user', content: 'Begin' }]),
                { id: SUB_AGENT_ID, name: 'RelatedSpecialist', message: 'Round 1', terminateAfter: false },
                subAgent,
                customContext
            );
            const round2 = helper.PrepareSubAgentMessages(
                ctx,
                makeParams(round1),
                { id: SUB_AGENT_ID, name: 'RelatedSpecialist', message: 'Round 2', terminateAfter: false },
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

    describe('Preservation of unrelated messages and immutability', () => {
        it('never drops unrelated system, user, assistant, multimodal, or tool messages when replacing contextMessage', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'All', MaxMessages: null }),
            ]);
            const subAgent = makeAgent({ ID: SUB_AGENT_ID, Name: 'RelatedSpecialist' });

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
                content: 'Parent Agent Context:\n\nI copied this example from the docs.',
                metadata: {
                    conversationDetailId: '40000000-0000-4000-8000-000000000004',
                    userId: '50000000-0000-4000-8000-000000000005',
                },
            };
            const unrelatedHistory: ChatMessage[] = [
                { role: 'system', content: 'Always respond with verified metrics.' },
                { role: 'user', content: 'Can you explain what Parent Agent Context: means?' },
                { role: 'assistant', content: 'Parent Agent Context:\n\nThat is an example quote.' },
                persistedUserQuotingPrefix,
                multimodalUser,
                pairedAssistant,
                pairedTool,
                {
                    role: 'user',
                    content: 'Parent Agent Context:\n\noldKey:\noldValue',
                },
            ];

            const params = makeParams(unrelatedHistory);
            const snapshot = JSON.stringify(params.conversationMessages);
            const freshContext = helper.PrepareRelatedSubAgentContextMessage(
                ctx,
                { newKey: 'newValue' },
                ['newKey']
            )!;

            const result = helper.PrepareSubAgentMessages(
                ctx,
                params,
                { id: SUB_AGENT_ID, name: 'RelatedSpecialist', message: 'Continue', terminateAfter: false },
                subAgent,
                freshContext
            );

            // Original params.conversationMessages was not mutated
            expect(JSON.stringify(params.conversationMessages)).toBe(snapshot);

            // All 7 unrelated messages are preserved intact, stale context replaced by freshContext
            expect(result).toHaveLength(9);
            expect(result[0]).toEqual({ role: 'system', content: 'Always respond with verified metrics.' });
            expect(result[1]).toEqual({ role: 'user', content: 'Can you explain what Parent Agent Context: means?' });
            expect(result[2]).toEqual({ role: 'assistant', content: 'Parent Agent Context:\n\nThat is an example quote.' });
            expect(result[3]).toEqual(persistedUserQuotingPrefix);
            expect(result[4]).toEqual(multimodalUser);
            expect(result[5]).toEqual(pairedAssistant);
            expect(result[6]).toEqual(pairedTool);
            expect(result[7]).toEqual(freshContext);
            expect(result[8]).toEqual({ role: 'user', content: 'Continue' });
        });

        it('does not strip existing Parent Agent Context messages when contextMessage is not provided', () => {
            const { helper, ctx } = createHelperWithContext();
            vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
                makeRelationship({ MessageMode: 'All', MaxMessages: null }),
            ]);
            const subAgent = makeAgent({ ID: SUB_AGENT_ID, Name: 'RelatedSpecialist' });
            const inheritedContext: ChatMessage = {
                role: 'user',
                content: 'Parent Agent Context:\n\ninherited:\ntrue',
            };

            const result = helper.PrepareSubAgentMessages(
                ctx,
                makeParams([{ role: 'user', content: 'Task' }, inheritedContext]),
                { id: SUB_AGENT_ID, name: 'RelatedSpecialist', message: 'Run', terminateAfter: false },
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
