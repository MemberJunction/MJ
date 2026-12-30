/**
 * Execute Agent links a run to a conversation message only when the caller may write that message: they own its
 * conversation or hold an Edit or Owner grant on it, the rule conversation message saves follow.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { runAgentMock, agents, detailLoad, getEntityObject } = vi.hoisted(() => ({
    runAgentMock: vi.fn(),
    agents: [] as Array<Record<string, unknown>>,
    detailLoad: vi.fn(),
    getEntityObject: vi.fn(),
}));

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
    RegisterClass: () => (target: unknown) => target,
    UUIDsEqual: (a: string, b: string) => a?.toLowerCase() === b?.toLowerCase(),
}));
vi.mock('@memberjunction/actions', () => ({ BaseAction: class BaseAction {} }));
vi.mock('@memberjunction/actions-base', () => ({ ActionParam: class ActionParam { Name = ''; Type = ''; Value: unknown = null; } }));
vi.mock('@memberjunction/core', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core')>()),
    LogError: vi.fn(),
    Metadata: class { GetEntityObject = (...a: unknown[]) => getEntityObject(...a); },
}));
vi.mock('@memberjunction/ai-agents', () => ({
    AgentRunner: class { RunAgent = (...a: unknown[]) => runAgentMock(...a); },
}));
vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: { Instance: { Config: vi.fn().mockResolvedValue(undefined), get Agents() { return agents; } } },
}));

import { ExecuteAgentAction } from '../custom/ai/execute-agent.action';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (action: any, params: unknown) => action.InternalRunAction(params);

const OWNER = { ID: 'user-owner' };
const OTHER = { ID: 'user-other' };

function paramsFor(user: { ID: string } | undefined, detailId?: string) {
    const Params = [{ Name: 'AgentName', Type: 'Input', Value: 'Helper' }];
    if (detailId) Params.push({ Name: 'ConversationDetailID', Type: 'Input', Value: detailId });
    return { Params, ContextUser: user };
}

describe('ExecuteAgentAction with a ConversationDetailID', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        agents.length = 0;
        agents.push({ ID: 'AG-1', Name: 'Helper', ParentID: null, ExposeAsAction: true });
        runAgentMock.mockResolvedValue({ success: true, payload: {}, agentRun: { ID: 'RUN-1', GetAll: () => ({ ID: 'RUN-1' }) } });
        detailLoad.mockResolvedValue(true);
        // The conversation belongs to OWNER: only OWNER may write its messages.
        getEntityObject.mockImplementation(async (_name: string, user: { ID: string }) => ({
            Load: detailLoad,
            CurrentUserMayWrite: async () => user.ID === OWNER.ID,
        }));
    });

    it('refuses a caller who may not write the conversation, before running the agent', async () => {
        const r = await run(new ExecuteAgentAction(), paramsFor(OTHER, 'detail-1'));

        expect(r).toMatchObject({ Success: false, ResultCode: 'CONVERSATION_ACCESS_DENIED' });
        expect(getEntityObject).toHaveBeenCalledWith('MJ: Conversation Details', OTHER);
        expect(detailLoad).toHaveBeenCalledWith('detail-1');
        expect(runAgentMock).not.toHaveBeenCalled();
    });

    it('refuses a message the caller cannot load, before running the agent', async () => {
        detailLoad.mockResolvedValue(false);

        const r = await run(new ExecuteAgentAction(), paramsFor(OWNER, 'detail-1'));

        expect(r).toMatchObject({ Success: false, ResultCode: 'CONVERSATION_ACCESS_DENIED' });
        expect(runAgentMock).not.toHaveBeenCalled();
    });

    it('refuses when there is no calling user, before running the agent', async () => {
        const r = await run(new ExecuteAgentAction(), paramsFor(undefined, 'detail-1'));

        expect(r).toMatchObject({ Success: false, ResultCode: 'CONVERSATION_ACCESS_DENIED' });
        expect(runAgentMock).not.toHaveBeenCalled();
    });

    it('runs the agent with the message for the conversation owner', async () => {
        const r = await run(new ExecuteAgentAction(), paramsFor(OWNER, 'detail-1'));

        expect(r).toMatchObject({ Success: true });
        expect(runAgentMock).toHaveBeenCalledTimes(1);
        expect(runAgentMock.mock.calls[0][0]).toMatchObject({ conversationDetailId: 'detail-1', contextUser: OWNER });
    });

    it('runs the agent without a message and without a conversation check', async () => {
        const r = await run(new ExecuteAgentAction(), paramsFor(OTHER));

        expect(r).toMatchObject({ Success: true });
        expect(getEntityObject).not.toHaveBeenCalled();
        expect(runAgentMock).toHaveBeenCalledTimes(1);
    });
});
