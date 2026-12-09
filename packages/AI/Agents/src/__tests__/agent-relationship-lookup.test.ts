/**
 * Which `MJ: AI Agent Relationships` row governs a parent–sub-agent pair, and the settings that read
 * it: MessageMode / MaxMessages for the sub-agent's history, and ChatHandlingOption for the Consult
 * advertising. Only active rows count, and the parent's inheritance chain is walked nearest first.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSubAgentRequest, ExecuteAgentParams, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import type { MJAIAgentRelationshipEntity } from '@memberjunction/core-entities';
import { FindActiveAgentRelationship, FindChatHandlingRelationship } from '../agent-relationship-lookup';
import { AgentSubAgentHelper } from '../helpers/subagents/AgentSubAgentHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';

const PARENT_ID = '10000000-0000-4000-8000-000000000001';
const BASE_ID = '10000000-0000-4000-8000-000000000002';
const SUB_ID = '10000000-0000-4000-8000-000000000003';

interface EngineState {
    Agents: MJAIAgentEntityExtended[];
    AgentRelationships: MJAIAgentRelationshipEntity[];
}

const engine: EngineState = { Agents: [], AgentRelationships: [] };

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        get Instance() {
            return {
                Agents: engine.Agents,
                AgentRelationships: engine.AgentRelationships,
                // Root first, the agent itself last, as BaseAIEngine returns it; empty for an unknown agent.
                GetAgentInheritanceChain: (agentId: string): MJAIAgentEntityExtended[] => {
                    const chain: MJAIAgentEntityExtended[] = [];
                    let current = engine.Agents.find((a) => a.ID === agentId);
                    while (current) {
                        chain.unshift(current);
                        const baseId = current.BaseAgentID;
                        current = baseId ? engine.Agents.find((a) => a.ID === baseId) : undefined;
                    }
                    return chain;
                },
            };
        },
    },
}));

function agent(overrides: Partial<MJAIAgentEntityExtended>): MJAIAgentEntityExtended {
    return { Status: 'Active', ParentID: null, BaseAgentID: null, ChatHandlingOption: null, ...overrides } as MJAIAgentEntityExtended;
}

function row(overrides: Partial<MJAIAgentRelationshipEntity>): MJAIAgentRelationshipEntity {
    return {
        ID: `20000000-0000-4000-8000-${String(engine.AgentRelationships.length + 1).padStart(12, '0')}`,
        AgentID: PARENT_ID,
        SubAgentID: SUB_ID,
        Status: 'Active',
        MessageMode: 'None',
        MaxMessages: null,
        ChatHandlingOption: null,
        ...overrides,
    } as MJAIAgentRelationshipEntity;
}

const parent = agent({ ID: PARENT_ID, Name: 'Parent', BaseAgentID: BASE_ID });
const base = agent({ ID: BASE_ID, Name: 'Base' });
const sub = agent({ ID: SUB_ID, Name: 'Specialist', MessageMode: 'None' });

beforeEach(() => {
    engine.Agents = [parent, base, sub];
    engine.AgentRelationships = [];
});

describe('FindActiveAgentRelationship', () => {
    it('ignores a row whose Status is not Active', () => {
        engine.AgentRelationships = [row({ Status: 'Revoked' }), row({ Status: 'Pending' })];
        expect(FindActiveAgentRelationship(PARENT_ID, SUB_ID)).toBeUndefined();
    });

    it("prefers the parent's own row, then the rows of the agents it inherits from", () => {
        const baseRow = row({ AgentID: BASE_ID });
        engine.AgentRelationships = [baseRow];
        expect(FindActiveAgentRelationship(PARENT_ID, SUB_ID)).toBe(baseRow);

        const ownRow = row({});
        engine.AgentRelationships = [baseRow, ownRow];
        expect(FindActiveAgentRelationship(PARENT_ID, SUB_ID)).toBe(ownRow);
    });

    it("skips the parent's inactive row and uses an inherited active one", () => {
        const baseRow = row({ AgentID: BASE_ID });
        engine.AgentRelationships = [row({ Status: 'Revoked' }), baseRow];
        expect(FindActiveAgentRelationship(PARENT_ID, SUB_ID)).toBe(baseRow);
    });

    it('uses the parent ID itself when the engine has not loaded the parent', () => {
        const unknownParent = '10000000-0000-4000-8000-0000000000ff';
        const unknownRow = row({ AgentID: unknownParent });
        engine.AgentRelationships = [unknownRow];
        expect(FindActiveAgentRelationship(unknownParent, SUB_ID)).toBe(unknownRow);
    });
});

describe('FindChatHandlingRelationship', () => {
    it('returns the active row for a sub-agent that is not a child', () => {
        const activeRow = row({ ChatHandlingOption: 'Consult' });
        engine.AgentRelationships = [activeRow];
        expect(FindChatHandlingRelationship(parent, sub)).toBe(activeRow);
    });

    it('returns no row for a child of the parent or of an agent it inherits from', () => {
        engine.AgentRelationships = [row({ ChatHandlingOption: 'Consult' })];
        expect(FindChatHandlingRelationship(parent, agent({ ID: SUB_ID, ParentID: PARENT_ID }))).toBeUndefined();
        expect(FindChatHandlingRelationship(parent, agent({ ID: SUB_ID, ParentID: BASE_ID }))).toBeUndefined();
    });
});

describe('PrepareSubAgentMessages: a row sets MessageMode only while it is active', () => {
    const history = [
        { role: 'user' as const, content: 'm1' },
        { role: 'assistant' as const, content: 'm2' },
        { role: 'user' as const, content: 'm3' },
    ];
    const request: AgentSubAgentRequest = { id: SUB_ID, name: 'Specialist', message: 'Do it', terminateAfter: false };

    function messagesFor(): string[] {
        const helper = new AgentSubAgentHelper();
        const ctx = CreateMockAgentRunContext({
            Hooks: { MakeToolTurnsSelfConsistent: (w) => helper.MakeToolTurnsSelfConsistent(ctx, w) },
        });
        const params = { agent: parent, conversationMessages: [...history] } as ExecuteAgentParams;
        return helper.PrepareSubAgentMessages(ctx, params, request, sub).map((m) => String(m.content));
    }

    it("an active row's MessageMode applies", () => {
        engine.AgentRelationships = [row({ MessageMode: 'All' })];
        expect(messagesFor()).toEqual(['m1', 'm2', 'm3', 'Do it']);
    });

    it("an active row's MaxMessages applies with Latest", () => {
        engine.AgentRelationships = [row({ MessageMode: 'Latest', MaxMessages: 1 })];
        expect(messagesFor()).toEqual(['m3', 'Do it']);
    });

    it("an inactive row is ignored and the sub-agent's own MessageMode applies", () => {
        engine.AgentRelationships = [row({ MessageMode: 'All', Status: 'Revoked' })];
        expect(messagesFor()).toEqual(['Do it']);
    });
});

describe('IsSubAgentConsultEnabledForSubAgent agrees with the row the runtime uses', () => {
    function consultEnabled(subAgent: MJAIAgentEntityExtended): boolean {
        const helper = new AgentSubAgentHelper();
        const ctx = CreateMockAgentRunContext({
            Hooks: { ResolveSubAgentChatHandlingOption: (p, r) => helper.ResolveSubAgentChatHandlingOption(ctx, p, r) },
        });
        return helper.IsSubAgentConsultEnabledForSubAgent(ctx, parent, subAgent);
    }

    it('advertises Consult for an active row, including one inherited from a base agent', () => {
        engine.AgentRelationships = [row({ ChatHandlingOption: 'Consult' })];
        expect(consultEnabled(sub)).toBe(true);
        engine.AgentRelationships = [row({ AgentID: BASE_ID, ChatHandlingOption: 'Consult' })];
        expect(consultEnabled(sub)).toBe(true);
    });

    it('does not advertise Consult for an inactive row or for a child', () => {
        engine.AgentRelationships = [row({ ChatHandlingOption: 'Consult', Status: 'Revoked' })];
        expect(consultEnabled(sub)).toBe(false);
        engine.AgentRelationships = [row({ AgentID: BASE_ID, ChatHandlingOption: 'Consult' })];
        expect(consultEnabled(agent({ ID: SUB_ID, ParentID: BASE_ID }))).toBe(false);
    });
});
