import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    type IMetadataProvider,
    type IRunViewProvider,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import type { MJInboxAccountEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { MJUserConnectedAccountEntityServer } from '../custom/MJUserConnectedAccountEntityServer.server';

const SYSTEM_USER_ID = '11111111-1111-4111-8111-111111111111';
const ALICE_ID = '22222222-2222-4222-8222-222222222222';
const CONNECTED_ACCOUNT_ID = '33333333-3333-4333-8333-333333333333';
const INBOX_ACCOUNT_ID = '44444444-4444-4444-8444-444444444444';

function makeUser(id: string, name: string, type: 'Owner' | 'User'): UserInfo {
    return {
        ID: id,
        Name: name,
        Email: `${name.toLowerCase()}@example.com`,
        Type: type,
        UserRoles: type === 'Owner' ? [{ Role: 'System' }] : [],
    } as unknown as UserInfo;
}

function makeConnectedAccountInstance(params: {
    status: string;
    previousStatus: string;
    lastRefreshedDirty: boolean;
    contextUser: UserInfo;
    provider: IMetadataProvider;
}): MJUserConnectedAccountEntityServer {
    const entity = Object.create(MJUserConnectedAccountEntityServer.prototype) as MJUserConnectedAccountEntityServer;
    Object.defineProperties(entity, {
        ID: { value: CONNECTED_ACCOUNT_ID, writable: true, configurable: true },
        UserID: { value: ALICE_ID, writable: true, configurable: true },
        Status: { value: params.status, writable: true, configurable: true },
        ExternalAccountID: { value: 'ext-alice-1', writable: true, configurable: true },
        ExternalEmail: { value: 'alice@example.com', writable: true, configurable: true },
        DisconnectedAt: { value: null, writable: true, configurable: true },
        ContextCurrentUser: { value: params.contextUser, writable: true, configurable: true },
        ProviderToUse: { value: params.provider, writable: true, configurable: true },
        IsSaved: { value: true, writable: true, configurable: true },
        GetFieldByName: {
            value: (name: string) => {
                if (name === 'Status') return { Dirty: params.status !== params.previousStatus, OldValue: params.previousStatus };
                if (name === 'LastRefreshedAt') return { Dirty: params.lastRefreshedDirty, OldValue: null };
                return { Dirty: false, OldValue: null };
            },
            configurable: true,
        },
    });
    return entity;
}

describe('MJUserConnectedAccountEntityServer re-authentication reset on linked Inbox accounts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('clears ReauthNotifiedAt, ConsecutiveSyncErrors, LastSyncError, NextBackgroundSyncAt and restores Healthy when Status transitions to Connected', async () => {
        const systemUser = makeUser(SYSTEM_USER_ID, 'System', 'Owner');
        const alice = makeUser(ALICE_ID, 'Alice', 'User');

        const saveInboxSpy = vi.fn().mockResolvedValue(true);
        const linkedInboxAccount = {
            ID: INBOX_ACCOUNT_ID,
            UserConnectedAccountID: CONNECTED_ACCOUNT_ID,
            OwnerUserID: ALICE_ID,
            HealthStatus: 'Reauth Required',
            ReauthNotifiedAt: new Date('2026-12-30T01:00:00Z'),
            ConsecutiveSyncErrors: 3,
            LastSyncError: 'HTTP 401 token expired',
            NextBackgroundSyncAt: null,
            Save: saveInboxSpy,
            LatestResult: { CompleteMessage: '' },
        } as unknown as MJInboxAccountEntity;

        const runViewSpy = vi.fn().mockResolvedValue({
            Success: true,
            Results: [linkedInboxAccount],
        });

        const fakeProvider = {
            ProviderType: 'Database',
            Entities: [],
            RunView: runViewSpy,
        } as unknown as IMetadataProvider & IRunViewProvider;

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewSpy,
        } as unknown as RunView);
        const superSaveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);

        const entity = makeConnectedAccountInstance({
            status: 'Connected',
            previousStatus: 'Error',
            lastRefreshedDirty: true,
            contextUser: systemUser,
            provider: fakeProvider,
        });

        const saved = await entity.Save();
        expect(saved).toBe(true);
        expect(superSaveSpy).toHaveBeenCalledTimes(1);
        expect(runViewSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                EntityName: 'MJ: Inbox Accounts',
                BypassCache: true,
            }),
            systemUser
        );
        expect(linkedInboxAccount.HealthStatus).toBe('Healthy');
        expect(linkedInboxAccount.ReauthNotifiedAt).toBeNull();
        expect(linkedInboxAccount.ConsecutiveSyncErrors).toBe(0);
        expect(linkedInboxAccount.LastSyncError).toBeNull();
        expect(linkedInboxAccount.NextBackgroundSyncAt).toBeNull();
        expect(saveInboxSpy).toHaveBeenCalledTimes(1);
    });

    it('does NOT reset linked Inbox accounts when connected account saves in non-Connected status (e.g. Error)', async () => {
        const systemUser = makeUser(SYSTEM_USER_ID, 'System', 'Owner');
        const runViewSpy = vi.fn().mockResolvedValue({ Success: true, Results: [] });
        const fakeProvider = {
            ProviderType: 'Database',
            Entities: [],
            RunView: runViewSpy,
        } as unknown as IMetadataProvider & IRunViewProvider;

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewSpy,
        } as unknown as RunView);
        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);

        const entity = makeConnectedAccountInstance({
            status: 'Error',
            previousStatus: 'Connected',
            lastRefreshedDirty: false,
            contextUser: systemUser,
            provider: fakeProvider,
        });

        const saved = await entity.Save();
        expect(saved).toBe(true);
        expect(runViewSpy).not.toHaveBeenCalled();
    });
});
