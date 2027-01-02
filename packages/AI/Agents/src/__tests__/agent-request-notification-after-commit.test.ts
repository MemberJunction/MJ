/**
 * Agent request notifications are sent after the caller's transaction commits. Before, they were
 * sent inside it: on PostgreSQL, a notification to a user who had just been deleted failed the
 * commit and rolled back the Canon proposal that raised the request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseProviderBase, type IMetadataProvider, type PostCommitTask, type UserInfo } from '@memberjunction/core';
import {
    RegisterAgentRequestNotificationHandler,
    type AgentRequestNotificationEvent,
    type MJAIAgentRequestEntity,
} from '@memberjunction/core-entities';
import { DispatchAgentRequestLifecycleNotificationIfNeeded } from '../helpers/AgentRequestNotificationBridge';

const USER = { ID: '11111111-1111-4111-8111-111111111111', Type: 'Owner' } as unknown as UserInfo;
const REQUEST = {
    ID: '22222222-2222-4222-8222-222222222222',
    Status: 'Requested',
    Request: 'Please review this proposal.',
    RequestForUserID: null,
} as unknown as MJAIAgentRequestEntity;

/** A database provider whose commit the test controls. */
function transactionalProvider(): { Provider: DatabaseProviderBase; Commit: () => Promise<void>; Rollback: () => void } {
    let pending: PostCommitTask[] = [];
    const provider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
    provider.RunAfterCommit = (task: PostCommitTask): void => void pending.push(task);
    return {
        Provider: provider,
        Commit: async () => {
            for (const task of pending) await task();
            pending = [];
        },
        Rollback: () => void (pending = []),
    };
}

function dispatchCreated(provider: IMetadataProvider): void {
    DispatchAgentRequestLifecycleNotificationIfNeeded({
        Request: REQUEST,
        WasNewRecord: true,
        WasRequested: true,
        IsNowTerminal: false,
        AssigneeChanged: false,
        IsDirectClientCrud: false,
        IsNonWakingCanon: true,
        PreviousAssigneeUserID: null,
        Provider: provider,
        ContextUser: USER,
    });
}

describe('agent request notifications and the caller\'s transaction', () => {
    const handler = vi.fn<(event: AgentRequestNotificationEvent) => Promise<boolean>>();

    beforeEach(() => {
        handler.mockReset().mockResolvedValue(true);
        RegisterAgentRequestNotificationHandler(handler);
    });
    afterEach(() => RegisterAgentRequestNotificationHandler(null));

    it('sends nothing until the transaction commits', async () => {
        const tx = transactionalProvider();
        dispatchCreated(tx.Provider);
        expect(handler).not.toHaveBeenCalled();

        await tx.Commit();
        expect(handler).toHaveBeenCalledTimes(1);
        expect(handler).toHaveBeenCalledWith(expect.objectContaining({ Kind: 'created', RequestID: REQUEST.ID, IsCanonGovernance: true }));
    });

    it('sends nothing when the transaction rolls back', async () => {
        const tx = transactionalProvider();
        dispatchCreated(tx.Provider);
        tx.Rollback();
        await tx.Commit();
        expect(handler).not.toHaveBeenCalled();
    });

    it('does not make the commit wait for delivery', async () => {
        handler.mockReturnValue(new Promise<boolean>(() => undefined));
        const tx = transactionalProvider();
        dispatchCreated(tx.Provider);
        await tx.Commit();
        expect(handler).toHaveBeenCalledTimes(1);
    });

    it('waits for the commit when the provider is a wrapper, not a DatabaseProviderBase', async () => {
        const tx = transactionalProvider();
        const wrapper = { RunAfterCommit: (task: PostCommitTask) => tx.Provider.RunAfterCommit(task) };
        dispatchCreated(wrapper as unknown as IMetadataProvider);
        expect(handler).not.toHaveBeenCalled();

        await tx.Commit();
        expect(handler).toHaveBeenCalledTimes(1);
    });

    it('sends straight away on a provider without transactions', () => {
        dispatchCreated({} as unknown as IMetadataProvider);
        expect(handler).toHaveBeenCalledTimes(1);
    });
});
