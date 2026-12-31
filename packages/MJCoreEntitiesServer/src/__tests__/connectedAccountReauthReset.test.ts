import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    type IMetadataProvider,
    type IRunViewProvider,
    RunView,
    type UserInfo,
    DatabaseProviderBase,
    WellKnownUserSource,
} from '@memberjunction/core';
import type { MJInboxAccountEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { MJUserConnectedAccountEntityServer } from '../custom/MJUserConnectedAccountEntityServer.server';

const SYSTEM_USER_ID = '11111111-1111-4111-8111-111111111111';
const ALICE_ID = '22222222-2222-4222-8222-222222222222';
const CONNECTED_ACCOUNT_ID = '33333333-3333-4333-8333-333333333333';
const INBOX_ACCOUNT_1_ID = '44444444-4444-4444-8444-444444444441';
const INBOX_ACCOUNT_2_ID = '44444444-4444-4444-8444-444444444442';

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
    connectedAtDirty: boolean;
    connectedAt?: Date | null;
    oldConnectedAt?: Date | null;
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
        ConnectedAt: { value: params.connectedAt ?? null, writable: true, configurable: true },
        DisconnectedAt: { value: null, writable: true, configurable: true },
        ContextCurrentUser: { value: params.contextUser, writable: true, configurable: true },
        ProviderToUse: { value: params.provider, writable: true, configurable: true },
        IsSaved: { value: true, writable: true, configurable: true },
        GetFieldByName: {
            value: (name: string) => {
                if (name === 'Status') return { Dirty: params.status !== params.previousStatus, OldValue: params.previousStatus };
                if (name === 'ConnectedAt') return { Dirty: params.connectedAtDirty, OldValue: params.oldConnectedAt ?? null };
                if (name === 'LastRefreshedAt') return { Dirty: params.lastRefreshedDirty, OldValue: null };
                return { Dirty: false, OldValue: null };
            },
            configurable: true,
        },
    });
    return entity;
}

describe('MJUserConnectedAccountEntityServer re-authentication reset on linked Inbox accounts (M09)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('clears ReauthNotifiedAt and isolates per-account failures when Status transitions to Connected or ConnectedAt updates', async () => {
        const systemUser = makeUser(SYSTEM_USER_ID, 'System', 'Owner');
        const alice = makeUser(ALICE_ID, 'Alice', 'User');

        const throwingSaveSpy = vi.fn().mockRejectedValue(new Error('Transient lock on account 1'));
        const okSaveSpy = vi.fn().mockResolvedValue(true);

        const acct1 = {
            ID: INBOX_ACCOUNT_1_ID,
            HealthStatus: 'Reauth Required',
            ReauthNotifiedAt: new Date('2026-12-30T01:00:00Z'),
            ConsecutiveSyncErrors: 3,
            LastSyncError: 'HTTP 401',
            NextBackgroundSyncAt: null,
            Save: throwingSaveSpy,
            LatestResult: { CompleteMessage: '' },
        } as unknown as MJInboxAccountEntity;

        const acct2 = {
            ID: INBOX_ACCOUNT_2_ID,
            HealthStatus: 'Reauth Required',
            ReauthNotifiedAt: new Date('2026-12-30T01:00:00Z'),
            ConsecutiveSyncErrors: 2,
            LastSyncError: 'HTTP 401',
            NextBackgroundSyncAt: null,
            Save: okSaveSpy,
            LatestResult: { CompleteMessage: '' },
        } as unknown as MJInboxAccountEntity;

        const runViewSpy = vi.fn().mockResolvedValue({ Success: true, Results: [acct1, acct2] });
        const fakeProvider = {
            ProviderType: 'Database',
            Entities: [],
            RunView: runViewSpy,
        } as unknown as IMetadataProvider & IRunViewProvider;

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewSpy } as unknown as RunView);
        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);

        const entity = makeConnectedAccountInstance({
            status: 'Connected',
            previousStatus: 'Error',
            connectedAtDirty: true,
            lastRefreshedDirty: false,
            contextUser: systemUser,
            provider: fakeProvider,
        });

        expect(await entity.Save()).toBe(true);
        expect(throwingSaveSpy).toHaveBeenCalledTimes(1);
        expect(okSaveSpy).toHaveBeenCalledTimes(1);
        expect(acct2.HealthStatus).toBe('Healthy');
        expect(acct2.ReauthNotificationPending).toBe(false);
        expect(acct2.ReauthNotifiedAt).toBeNull();
        expect(acct2.ConsecutiveSyncErrors).toBe(0);
        expect(acct2.LastSyncError).toBeNull();
        expect(acct2.NextBackgroundSyncAt).toBeNull();
    });

    it('does NOT reset reauth state on routine background token refresh (LastRefreshedAt dirty alone while already Connected)', async () => {
        const systemUser = makeUser(SYSTEM_USER_ID, 'System', 'Owner');
        const runViewSpy = vi.fn().mockResolvedValue({ Success: true, Results: [] });
        const fakeProvider = {
            ProviderType: 'Database',
            Entities: [],
            RunView: runViewSpy,
        } as unknown as IMetadataProvider & IRunViewProvider;

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewSpy } as unknown as RunView);
        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);

        const entity = makeConnectedAccountInstance({
            status: 'Connected',
            previousStatus: 'Connected',
            connectedAtDirty: false,
            lastRefreshedDirty: true,
            contextUser: systemUser,
            provider: fakeProvider,
        });

        expect(await entity.Save()).toBe(true);
        expect(runViewSpy).not.toHaveBeenCalled();
    });

    it('R3-H07 & R3-M18: enforces strictly monotonic ConnectedAt advancement on reconnect and sanitizes reset failure logs', async () => {
        const systemUser = makeUser(SYSTEM_USER_ID, 'System', 'Owner');
        const priorConnectedAt = new Date(Date.now() + 60_000);
        const failingAcct = {
            ID: INBOX_ACCOUNT_1_ID,
            HealthStatus: 'Reauth Required',
            ReauthNotifiedAt: new Date('2026-12-30T01:00:00Z'),
            ConsecutiveSyncErrors: 1,
            LastSyncError: 'HTTP 401',
            NextBackgroundSyncAt: null,
            Save: vi.fn().mockRejectedValue(new Error('Bearer secret-jwt-token-xyz access_token=rawSecret123')),
            LatestResult: { CompleteMessage: '' },
        } as unknown as MJInboxAccountEntity;

        const runViewSpy = vi.fn().mockResolvedValue({ Success: true, Results: [failingAcct] });
        const fakeProvider = {
            ProviderType: 'Database',
            Entities: [],
            RunView: runViewSpy,
        } as unknown as IMetadataProvider & IRunViewProvider;

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewSpy } as unknown as RunView);
        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);

        const entity = makeConnectedAccountInstance({
            status: 'Connected',
            previousStatus: 'Error',
            connectedAtDirty: true,
            connectedAt: new Date(priorConnectedAt.getTime()),
            oldConnectedAt: priorConnectedAt,
            lastRefreshedDirty: false,
            contextUser: systemUser,
            provider: fakeProvider,
        });

        expect(await entity.Save()).toBe(true);
        expect(entity.ConnectedAt).toBeInstanceOf(Date);
        expect(entity.ConnectedAt!.getTime()).toBeGreaterThanOrEqual(priorConnectedAt.getTime() + 2);
    });

    it('R4-H06 & R4-M09: enforces DB-serialized monotonic ConnectedAt against live row, passes captured ReauthEpisodeID to guarded reset, and sanitizes prerequisite lookup errors', async () => {
        const systemUser = makeUser(SYSTEM_USER_ID, 'System', 'Owner');
        const liveDbConnectedAt = new Date(Date.now() + 120_000);
        const capturedEpisodeId = 'eeeeeeee-1111-4111-8111-111111111111';
        const execSqlCalls: Array<{ sql: string; params: unknown[] | undefined }> = [];
        let txDepth = 0;

        const linkedAcct = {
            ID: INBOX_ACCOUNT_1_ID,
            HealthStatus: 'Reauth Required',
            ReauthEpisodeID: capturedEpisodeId,
            ReauthNotifiedAt: new Date('2026-12-30T01:00:00Z'),
            ConsecutiveSyncErrors: 2,
            LastSyncError: 'HTTP 401',
            NextBackgroundSyncAt: null,
            Save: vi.fn().mockResolvedValue(true),
            LatestResult: { CompleteMessage: '' },
        } as unknown as MJInboxAccountEntity;

        const runViewSpy = vi.fn().mockResolvedValue({ Success: true, Results: [linkedAcct] });
        const makeDbFake = (rv: ReturnType<typeof vi.fn>) => {
            const p = Object.create(DatabaseProviderBase.prototype) as IMetadataProvider & IRunViewProvider;
            Object.defineProperties(p, {
                ProviderType: { value: 'Database', configurable: true },
                PlatformKey: { value: 'postgresql', configurable: true },
                MJCoreSchemaName: { value: '__mj', configurable: true },
                SupportsEntityTransactions: { value: true, configurable: true },
                BeginEntityTransaction: {
                    value: vi.fn(async () => {
                        txDepth++;
                        return {
                            IsNested: false,
                            Commit: vi.fn(async () => { txDepth--; }),
                            Rollback: vi.fn(async () => { txDepth--; }),
                        };
                    }),
                    configurable: true,
                },
                ExecuteSQL: {
                    value: vi.fn(async (sql: string, params?: unknown[]) => {
                        execSqlCalls.push({ sql, params });
                        if (sql.includes('FOR UPDATE')) {
                            return [{ ConnectedAt: liveDbConnectedAt }];
                        }
                        if (sql.includes('spInboxResetAccountAfterReconnect')) {
                            return [{ ResetApplied: true }];
                        }
                        return [];
                    }),
                    configurable: true,
                },
                Entities: { value: [], configurable: true },
                RunView: { value: rv, configurable: true },
            });
            return p;
        };
        const fakeProvider = makeDbFake(runViewSpy);

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewSpy } as unknown as RunView);
        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);

        const staleOld = new Date('2026-01-01T00:00:00Z');
        const entity = makeConnectedAccountInstance({
            status: 'Connected',
            previousStatus: 'Error',
            connectedAtDirty: true,
            connectedAt: new Date('2026-01-02T00:00:00Z'),
            oldConnectedAt: staleOld,
            lastRefreshedDirty: false,
            contextUser: systemUser,
            provider: fakeProvider,
        });

        expect(await entity.Save()).toBe(true);
        expect(txDepth).toBe(0);
        expect(entity.ConnectedAt!.getTime()).toBeGreaterThanOrEqual(liveDbConnectedAt.getTime() + 2);
        const resetCall = execSqlCalls.find((c) => c.sql.includes('spInboxResetAccountAfterReconnect'));
        expect(resetCall).toBeDefined();
        expect(resetCall!.params).toContain(capturedEpisodeId);

        const runViewErrSpy = vi.fn().mockResolvedValue({
            Success: false,
            ErrorMessage: 'Query failed: Bearer eyJhbGciOiJIUzI1NiJ9.supersecret.sig access_token=rawTok999',
            Results: [],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewErrSpy } as unknown as RunView);
        const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const entity2 = makeConnectedAccountInstance({
            status: 'Connected',
            previousStatus: 'Error',
            connectedAtDirty: true,
            connectedAt: new Date(),
            oldConnectedAt: staleOld,
            lastRefreshedDirty: false,
            contextUser: systemUser,
            provider: makeDbFake(runViewErrSpy),
        });
        expect(await entity2.Save()).toBe(true);
        const allErrText = consoleErrSpy.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
        expect(allErrText).not.toContain('eyJhbGciOiJIUzI1NiJ9');
        expect(allErrText).not.toContain('rawTok999');
    });
});
