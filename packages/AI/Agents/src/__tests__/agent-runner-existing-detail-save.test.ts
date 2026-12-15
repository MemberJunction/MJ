/**
 * RunAgentInConversation with an existing conversation detail saves that row before the run, as the
 * new-message branch does, and runs the agent only once the save succeeds.
 *
 * No DB, no network: the provider is a fake whose rows save as the test says.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { ExecuteAgentParams, ExecuteAgentResult } from '@memberjunction/ai-core-plus';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        RunView: class {
            async RunView() {
                return { Success: true, Results: [] };
            }
        },
        RunQuery: class {
            async RunQuery() {
                return { Success: true, Results: [] };
            }
        },
    };
});

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: { get Instance() { return { Config: vi.fn(async () => undefined), AgentTypes: [] }; } },
}));

import { AgentRunner } from '../AgentRunner';

const USER = { ID: 'user-1', Email: 'user@example.com' } as unknown as UserInfo;
const PARAMS = { agent: { ID: 'agent-1', Name: 'Agent' }, conversationMessages: [], contextUser: USER } as unknown as ExecuteAgentParams;

/** A provider whose rows load into conversation `conv-1` and whose saves return `saveResult`. */
function fakeProvider(saveResult: boolean): { provider: IMetadataProvider; saves: Array<Record<string, unknown>> } {
    const saves: Array<Record<string, unknown>> = [];
    const provider = {
        GetEntityObject: vi.fn(async () => {
            const row: Record<string, unknown> = {
                ID: 'detail-1',
                ConversationID: 'conv-1',
                Status: 'Complete',
                LatestResult: { CompleteMessage: 'refused' },
                NewRecord: () => undefined,
                Load: async () => true,
                EnsureSaveComplete: async () => undefined,
            };
            row.Save = async () => {
                saves.push({ ...row });
                return saveResult;
            };
            return row;
        }),
    } as unknown as IMetadataProvider;
    return { provider, saves };
}

function spyRun(runner: AgentRunner) {
    return vi
        .spyOn(runner as unknown as { RunAgent(p: ExecuteAgentParams): Promise<ExecuteAgentResult> }, 'RunAgent')
        .mockResolvedValue({ success: true, agentRun: { Message: 'done' } } as unknown as ExecuteAgentResult);
}

describe('AgentRunner.RunAgentInConversation with an existing conversation detail', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('runs the agent once the save before the run succeeds', async () => {
        const { provider, saves } = fakeProvider(true);
        const runner = new AgentRunner(provider);
        const run = spyRun(runner);

        await runner.RunAgentInConversation(PARAMS, { conversationId: 'conv-1', conversationDetailId: 'detail-1' });

        expect(run).toHaveBeenCalledTimes(1);
        expect(saves[0]).toMatchObject({ Status: 'In-Progress' });
    });

    it('does not run the agent when the save before the run fails', async () => {
        const { provider } = fakeProvider(false);
        const runner = new AgentRunner(provider);
        const run = spyRun(runner);

        await expect(
            runner.RunAgentInConversation(PARAMS, { conversationId: 'conv-1', conversationDetailId: 'detail-1' })
        ).rejects.toThrow('refused');
        expect(run).not.toHaveBeenCalled();
    });

    it('does not run the agent when the detail is in a different conversation', async () => {
        const { provider, saves } = fakeProvider(true);
        const runner = new AgentRunner(provider);
        const run = spyRun(runner);

        await expect(
            runner.RunAgentInConversation(PARAMS, { conversationId: 'conv-2', conversationDetailId: 'detail-1' })
        ).rejects.toThrow();
        expect(run).not.toHaveBeenCalled();
        expect(saves).toHaveLength(0);
    });
});
