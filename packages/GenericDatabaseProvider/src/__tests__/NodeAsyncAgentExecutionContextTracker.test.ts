import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    AgentExecutionContext,
    SyncFallbackAgentExecutionContextTracker,
    type UserInfo,
} from '@memberjunction/core';
import { NodeAsyncAgentExecutionContextTracker } from '../NodeAsyncAgentExecutionContextTracker.js';

const AGENT_PEPPER_ID = '91000000-0000-4000-8000-000000000001';
const AGENT_SAGE_ID = '91000000-0000-4000-8000-000000000002';
const AGENT_SUB_A_ID = '91000000-0000-4000-8000-000000000003';
const AGENT_SUB_B_ID = '91000000-0000-4000-8000-000000000004';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('NodeAsyncAgentExecutionContextTracker (AsyncLocalStorage isolation)', () => {
    const originalTracker = AgentExecutionContext.Instance.GetTracker();

    beforeEach(() => {
        AgentExecutionContext.Instance.SetTracker(new NodeAsyncAgentExecutionContextTracker());
    });

    afterEach(() => {
        AgentExecutionContext.Instance.SetTracker(originalTracker);
    });

    it('reports IsAsyncSafe = true and isolates concurrent Promise.all agent & human executions', async () => {
        expect(AgentExecutionContext.Instance.IsAsyncSafe).toBe(true);
        const alice = { ID: '31000000-0000-4000-8000-000000000001' } as UserInfo;

        const [pepperSeen, sageSeen, humanSeen] = await Promise.all([
            AgentExecutionContext.Instance.Run(
                { AgentID: AGENT_PEPPER_ID, AgentName: 'Pepper', ContextUser: alice },
                async () => {
                    const before = AgentExecutionContext.Instance.ActiveAgentID;
                    await delay(20);
                    const middle = AgentExecutionContext.Instance.GetCurrent()?.AgentName;
                    await delay(10);
                    const after = AgentExecutionContext.Instance.ActiveAgentID;
                    return { before, middle, after };
                },
            ),
            AgentExecutionContext.Instance.Run(
                { AgentID: AGENT_SAGE_ID, AgentName: 'Sage', ContextUser: alice },
                async () => {
                    const before = AgentExecutionContext.Instance.ActiveAgentID;
                    await delay(10);
                    const middle = AgentExecutionContext.Instance.GetCurrent()?.AgentName;
                    await delay(25);
                    const after = AgentExecutionContext.Instance.ActiveAgentID;
                    return { before, middle, after };
                },
            ),
            (async () => {
                const before = AgentExecutionContext.Instance.ActiveAgentID;
                await delay(15);
                const after = AgentExecutionContext.Instance.ActiveAgentID;
                return { before, after };
            })(),
        ]);

        expect(pepperSeen).toEqual({ before: AGENT_PEPPER_ID, middle: 'Pepper', after: AGENT_PEPPER_ID });
        expect(sageSeen).toEqual({ before: AGENT_SAGE_ID, middle: 'Sage', after: AGENT_SAGE_ID });
        expect(humanSeen).toEqual({ before: null, after: null });
        expect(AgentExecutionContext.Instance.GetCurrent()).toBeNull();
    });

    it('isolates nested sub-agents and RunWithoutAgent across concurrent branches', async () => {
        const [branchA, branchB] = await Promise.all([
            AgentExecutionContext.Instance.Run({ AgentID: AGENT_PEPPER_ID, AgentName: 'Pepper' }, async () => {
                await delay(5);
                const subFrame = await AgentExecutionContext.Instance.Run(
                    { AgentID: AGENT_SUB_A_ID, AgentName: 'Researcher' },
                    async () => {
                        await delay(15);
                        return AgentExecutionContext.Instance.GetCurrent();
                    },
                );
                const masked = await AgentExecutionContext.Instance.RunWithoutAgent(async () => {
                    await delay(10);
                    return AgentExecutionContext.Instance.GetCurrent();
                });
                const restored = AgentExecutionContext.Instance.GetCurrent();
                return { subFrame, masked, restored };
            }),
            AgentExecutionContext.Instance.Run({ AgentID: AGENT_SAGE_ID, AgentName: 'Sage' }, async () => {
                await delay(10);
                const subFrame = await AgentExecutionContext.Instance.Run(
                    { AgentID: AGENT_SUB_B_ID, AgentName: 'Helper' },
                    async () => {
                        await delay(10);
                        return AgentExecutionContext.Instance.GetCurrent();
                    },
                );
                const restored = AgentExecutionContext.Instance.GetCurrent();
                return { subFrame, restored };
            }),
        ]);

        expect(branchA.subFrame?.AgentID).toBe(AGENT_SUB_A_ID);
        expect(branchA.subFrame?.ParentAgentID).toBe(AGENT_PEPPER_ID);
        expect(branchA.masked).toBeNull();
        expect(branchA.restored?.AgentID).toBe(AGENT_PEPPER_ID);

        expect(branchB.subFrame?.AgentID).toBe(AGENT_SUB_B_ID);
        expect(branchB.subFrame?.ParentAgentID).toBe(AGENT_SAGE_ID);
        expect(branchB.restored?.AgentID).toBe(AGENT_SAGE_ID);
    });

    it('falls back cleanly when tracker is swapped back to sync stack tracker', () => {
        AgentExecutionContext.Instance.SetTracker(new SyncFallbackAgentExecutionContextTracker());
        expect(AgentExecutionContext.Instance.IsAsyncSafe).toBe(false);
    });
});
