/**
 * Answering an agent request resumes or wakes an agent. When the answer is saved inside a larger
 * transaction, the agent starts only after that transaction commits. Before, it started while the
 * transaction was still open: it could read the request as unanswered, and a rolled-back answer
 * still set it running.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, PostCommitTask, UserInfo } from '@memberjunction/core';

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: { get Instance() { return { Config: vi.fn(async () => undefined), AgentTypes: [] }; } },
}));

import { AgentWakeTriggerService } from '../AgentWakeTriggerService';
import { MJAIAgentRequestEntityServer } from '../MJAIAgentRequestEntityServer';

/** The private seam `Save()` calls once the row is written. */
interface WakeSeam {
    resumeAgent(): Promise<void>;
    dispatchPostSaveAgentWake(wasNew: boolean, wasRequested: boolean, isNowResponded: boolean, md: IMetadataProvider | undefined): void;
}

const resume = vi.fn(async () => undefined);

function request(overrides: Record<string, string | null>): WakeSeam {
    const req = Object.create(MJAIAgentRequestEntityServer.prototype) as MJAIAgentRequestEntityServer;
    const fields: Record<string, unknown> = {
        ID: 'request-1',
        Status: 'Responded',
        ResponseSource: 'Dashboard',
        AgentID: 'agent-1',
        OriginatingAgentRunID: null,
        ResumingAgentRunID: null,
        OriginatingTaskID: null,
        ContextCurrentUser: { ID: 'user-1' } as unknown as UserInfo,
        resumeAgent: resume,
        ...overrides,
    };
    for (const [name, value] of Object.entries(fields)) {
        Object.defineProperty(req, name, { value, writable: true, configurable: true });
    }
    return req as unknown as WakeSeam;
}

/** A provider with an open transaction whose end the test decides. */
function openTransaction(): { Provider: IMetadataProvider; Commit: () => Promise<void> } {
    const pending: PostCommitTask[] = [];
    return {
        Provider: { RunAfterCommit: (task: PostCommitTask) => void pending.push(task) } as unknown as IMetadataProvider,
        Commit: async () => {
            for (const task of pending) await task();
        },
    };
}

describe('agent resume and wake, and the caller\'s transaction', () => {
    const resolution = vi.fn();
    const incoming = vi.fn();

    beforeEach(() => {
        resume.mockClear();
        resolution.mockReset().mockResolvedValue(undefined);
        incoming.mockReset().mockResolvedValue(undefined);
        vi.spyOn(AgentWakeTriggerService.Instance, 'TriggerWakeOnAgentRequestResolution').mockImplementation(resolution);
        vi.spyOn(AgentWakeTriggerService.Instance, 'TriggerWakeOnIncomingInterAgentRequest').mockImplementation(incoming);
    });
    afterEach(() => void vi.restoreAllMocks());

    it.each([
        ['resumes the run that asked', { OriginatingAgentRunID: 'run-0' }, [false, true, true], resume],
        ['wakes the agent whose request was answered', {}, [false, true, true], resolution],
        ['wakes the agent a new request is for', { Status: 'Requested' }, [true, true, false], incoming],
    ] as const)('%s only after the commit', async (_what, fields, flags, effect) => {
        const tx = openTransaction();
        request(fields).dispatchPostSaveAgentWake(...flags, tx.Provider);
        expect(effect).not.toHaveBeenCalled();

        await tx.Commit();
        expect(effect).toHaveBeenCalledTimes(1);
    });

    it('does not make the commit wait for the agent run', async () => {
        resume.mockReturnValueOnce(new Promise<undefined>(() => undefined));
        const tx = openTransaction();
        request({ OriginatingAgentRunID: 'run-0' }).dispatchPostSaveAgentWake(false, true, true, tx.Provider);
        await tx.Commit();
        expect(resume).toHaveBeenCalledTimes(1);
    });

    it('starts straight away with no transaction to wait for', () => {
        request({ OriginatingAgentRunID: 'run-0' }).dispatchPostSaveAgentWake(false, true, true, {} as unknown as IMetadataProvider);
        expect(resume).toHaveBeenCalledTimes(1);
    });
});
