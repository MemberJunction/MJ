import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    AgentExecutionContext,
    type AgentExecutionContextFrame,
    type UserInfo,
} from '@memberjunction/core';
import type { ExecuteAgentParams, ExecuteAgentResult, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { NodeAsyncAgentExecutionContextTracker } from '@memberjunction/generic-database-provider';
import { BaseAgent } from '../base-agent';

const AGENT_PEPPER_ID = '91000000-0000-4000-8000-000000000001';
const AGENT_SAGE_ID = '91000000-0000-4000-8000-000000000002';
const AGENT_SUB_ID = '91000000-0000-4000-8000-000000000003';
const USER_ALICE_ID = '31000000-0000-4000-8000-000000000001';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

class ContextObservingAgent extends BaseAgent {
    public ObservedFrames: Array<AgentExecutionContextFrame | null> = [];
    public ChildToRun?: { Agent: ContextObservingAgent; Params: ExecuteAgentParams };
    public DelayMs: number = 0;

    protected override async executeRun<C = unknown, R = unknown>(
        _params: ExecuteAgentParams<C>,
    ): Promise<ExecuteAgentResult<R>> {
        this.ObservedFrames.push(AgentExecutionContext.Instance.GetCurrent());
        if (this.DelayMs > 0) {
            await delay(this.DelayMs);
        }
        if (this.ChildToRun) {
            await this.ChildToRun.Agent.Execute(this.ChildToRun.Params);
        }
        this.ObservedFrames.push(AgentExecutionContext.Instance.GetCurrent());
        return {
            success: true,
            agentRun: null as unknown as ExecuteAgentResult<R>['agentRun'],
        } as ExecuteAgentResult<R>;
    }
}

function makeAgentEntity(id: string, name: string): MJAIAgentEntityExtended {
    return {
        ID: id,
        Name: name,
    } as MJAIAgentEntityExtended;
}

function makeUser(): UserInfo {
    return {
        ID: USER_ALICE_ID,
        Name: 'Alice Executive',
        Email: 'alice@example.org',
        Type: 'User',
    } as UserInfo;
}

describe('BaseAgent.Execute ambient AgentExecutionContext wiring', () => {
    const previousTracker = AgentExecutionContext.Instance.GetTracker();

    beforeEach(() => {
        AgentExecutionContext.Instance.SetTracker(new NodeAsyncAgentExecutionContextTracker());
    });

    afterEach(() => {
        AgentExecutionContext.Instance.SetTracker(previousTracker);
    });

    it('binds AgentExecutionContext for the duration of BaseAgent.Execute and clears afterward', async () => {
        const user = makeUser();
        const agent = new ContextObservingAgent();

        expect(AgentExecutionContext.Instance.GetCurrent()).toBeNull();
        await agent.Execute({
            agent: makeAgentEntity(AGENT_SAGE_ID, 'Sage'),
            conversationMessages: [],
            contextUser: user,
        });

        expect(agent.ObservedFrames).toHaveLength(2);
        expect(agent.ObservedFrames[0]?.AgentID).toBe(AGENT_SAGE_ID);
        expect(agent.ObservedFrames[0]?.AgentName).toBe('Sage');
        expect(agent.ObservedFrames[0]?.ContextUser).toBe(user);
        expect(agent.ObservedFrames[0]?.ParentAgentID).toBeNull();
        expect(AgentExecutionContext.Instance.GetCurrent()).toBeNull();
    });

    it('switches ambient AgentID to sub-agent during nested Execute and restores parent afterward', async () => {
        const user = makeUser();
        const parent = new ContextObservingAgent();
        const child = new ContextObservingAgent();

        parent.ChildToRun = {
            Agent: child,
            Params: {
                agent: makeAgentEntity(AGENT_SUB_ID, 'Researcher'),
                conversationMessages: [],
                contextUser: user,
            },
        };

        await parent.Execute({
            agent: makeAgentEntity(AGENT_PEPPER_ID, 'Pepper'),
            conversationMessages: [],
            contextUser: user,
        });

        expect(parent.ObservedFrames[0]?.AgentID).toBe(AGENT_PEPPER_ID);
        expect(child.ObservedFrames[0]?.AgentID).toBe(AGENT_SUB_ID);
        expect(child.ObservedFrames[0]?.ParentAgentID).toBe(AGENT_PEPPER_ID);
        expect(parent.ObservedFrames[1]?.AgentID).toBe(AGENT_PEPPER_ID);
        expect(AgentExecutionContext.Instance.GetCurrent()).toBeNull();
    });

    it('keeps concurrent BaseAgent.Execute runs isolated via AsyncLocalStorage', async () => {
        const user = makeUser();
        const pepper = new ContextObservingAgent();
        pepper.DelayMs = 20;
        const sage = new ContextObservingAgent();
        sage.DelayMs = 10;

        await Promise.all([
            pepper.Execute({
                agent: makeAgentEntity(AGENT_PEPPER_ID, 'Pepper'),
                conversationMessages: [],
                contextUser: user,
            }),
            sage.Execute({
                agent: makeAgentEntity(AGENT_SAGE_ID, 'Sage'),
                conversationMessages: [],
                contextUser: user,
            }),
        ]);

        expect(pepper.ObservedFrames.map((f) => f?.AgentID)).toEqual([AGENT_PEPPER_ID, AGENT_PEPPER_ID]);
        expect(sage.ObservedFrames.map((f) => f?.AgentID)).toEqual([AGENT_SAGE_ID, AGENT_SAGE_ID]);
        expect(AgentExecutionContext.Instance.GetCurrent()).toBeNull();
    });
});
