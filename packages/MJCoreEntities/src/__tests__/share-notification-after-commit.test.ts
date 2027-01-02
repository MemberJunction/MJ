/**
 * A share's notification is sent after the caller's transaction commits. Before, it was sent while the
 * transaction was still open, so a share that was then rolled back still told the grantee about it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseProviderBase, type BaseEntity, type IMetadataProvider, type PostCommitTask, type UserInfo } from '@memberjunction/core';
import { DispatchShareNotificationAfterSave } from '../custom/Permissions/BaseShareEntityExtended';
import {
    CreateShareNotificationAfterCommit,
    RegisterShareNotificationHandler,
    type ShareNotificationInput,
} from '../custom/Permissions/shareNotification';

const GRANTOR = '11111111-1111-4111-8111-111111111111';
const GRANTEE = '22222222-2222-4222-8222-222222222222';
const USER = { ID: GRANTOR } as unknown as UserInfo;

/** A database provider whose commit the test controls. */
function transactionalProvider(): { Provider: DatabaseProviderBase; Commit: () => Promise<void>; Rollback: () => void } {
    let pending: PostCommitTask[] = [];
    const provider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
    provider.RunAfterCommit = (task: PostCommitTask): void => void pending.push(task);
    Object.defineProperty(provider, 'ProviderType', { value: 'Database' });
    return {
        Provider: provider,
        Commit: async () => {
            for (const task of pending) await task();
            pending = [];
        },
        Rollback: () => void (pending = []),
    };
}

function input(provider: IMetadataProvider): ShareNotificationInput {
    return {
        Provider: provider,
        ContextUser: USER,
        GrantorUserID: GRANTOR,
        GranteeUserID: GRANTEE,
        ResourceTypeLabel: 'Dashboard',
        ResourceRecordID: '33333333-3333-4333-8333-333333333333',
    };
}

describe('share notifications and the caller\'s transaction', () => {
    const handler = vi.fn<(i: ShareNotificationInput) => Promise<boolean>>();

    beforeEach(() => {
        handler.mockReset().mockResolvedValue(true);
        RegisterShareNotificationHandler(handler);
    });
    afterEach(() => RegisterShareNotificationHandler(null));

    it('sends nothing until the transaction commits', async () => {
        const tx = transactionalProvider();
        CreateShareNotificationAfterCommit(input(tx.Provider));
        expect(handler).not.toHaveBeenCalled();

        await tx.Commit();
        expect(handler).toHaveBeenCalledTimes(1);
        expect(handler).toHaveBeenCalledWith(expect.objectContaining({ GranteeUserID: GRANTEE }));
    });

    it('sends nothing when the transaction rolls back', async () => {
        const tx = transactionalProvider();
        CreateShareNotificationAfterCommit(input(tx.Provider));
        tx.Rollback();
        await tx.Commit();
        expect(handler).not.toHaveBeenCalled();
    });

    it('does not make the commit wait for delivery', async () => {
        handler.mockReturnValue(new Promise<boolean>(() => undefined));
        const tx = transactionalProvider();
        CreateShareNotificationAfterCommit(input(tx.Provider));
        await tx.Commit();
        expect(handler).toHaveBeenCalledTimes(1);
    });

    it('sends straight away on a provider without transactions', () => {
        CreateShareNotificationAfterCommit(input({} as unknown as IMetadataProvider));
        expect(handler).toHaveBeenCalledTimes(1);
    });

    it('a new dashboard, collection, artifact or access-rule share waits for the commit too', async () => {
        const tx = transactionalProvider();
        const share = { ProviderToUse: tx.Provider, ContextCurrentUser: USER } as unknown as BaseEntity;
        await DispatchShareNotificationAfterSave(share, true, GRANTOR, (provider) => input(provider));
        expect(handler).not.toHaveBeenCalled();

        await tx.Commit();
        expect(handler).toHaveBeenCalledTimes(1);
    });
});
