import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJScheduledJobEntity, MJScheduledJobRunEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { BaseScheduledJob, type ScheduledJobExecutionContext } from '../BaseScheduledJob';
import {
    DiscoverDueInboxAccounts,
    InboxBackgroundSyncScheduledJobDriver,
    ResolveInboxAccountOwner,
    type DueInboxAccountCandidate,
    type InboxBackgroundAccountSyncRequest,
} from '../drivers/InboxBackgroundSyncScheduledJobDriver';

const SYSTEM_USER_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
const USER_A_ID = '11111111-1111-4111-8111-111111111111';
const USER_B_ID = '22222222-2222-4222-8222-222222222222';
const INACTIVE_USER_ID = '33333333-3333-4333-8333-333333333333';
const CH_OUTLOOK_ID = '44444444-4444-4444-8444-444444444441';
const CH_TEAMS_ID = '44444444-4444-4444-8444-444444444442';
const CH_SHARED_ID = '44444444-4444-4444-8444-444444444443';
const CH_AGENT_ID = '44444444-4444-4444-8444-444444444444';

function makeUser(id: string, name: string, isActive = true): UserInfo {
    return { ID: id, Name: name, Email: `${name.toLowerCase()}@example.com`, IsActive: isActive } as UserInfo;
}

function makeCandidate(overrides: Partial<DueInboxAccountCandidate>): DueInboxAccountCandidate {
    return {
        ID: '99999999-9999-4999-8999-999999999991',
        ChannelTypeID: CH_OUTLOOK_ID,
        ChannelDriverClass: 'OutlookGraph',
        AccountScope: 'Personal',
        OwnerUserID: USER_A_ID,
        UserConnectedAccountID: '88888888-8888-4888-8888-888888888881',
        CredentialID: null,
        AgentID: null,
        SyncPolicyJSON: null,
        DisplayLabel: 'Outlook Primary',
        NextBackgroundSyncAt: null,
        ...overrides,
    };
}

function makeContext(
    config: Record<string, unknown> = {},
    overrides?: { heartbeat?: () => Promise<void>; Provider?: IMetadataProvider }
): ScheduledJobExecutionContext {
    return {
        Schedule: {
            ID: '77777777-7777-4777-8777-777777777771',
            Name: 'Unified Inbox Background Sync',
            Configuration: JSON.stringify({ MaxStaggerMs: 0, ...config }),
        } as unknown as MJScheduledJobEntity,
        Run: { ID: '77777777-7777-4777-8777-777777777772' } as unknown as MJScheduledJobRunEntity,
        ContextUser: makeUser(SYSTEM_USER_ID, 'System'),
        Provider: overrides?.Provider ?? ({} as IMetadataProvider),
        heartbeat: overrides?.heartbeat,
    };
}

describe('InboxBackgroundSyncScheduledJobDriver', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('registers under BaseScheduledJob and marks IsHighFrequencyByDesign = true', () => {
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseScheduledJob>(
            BaseScheduledJob,
            'InboxBackgroundSyncScheduledJobDriver'
        );
        expect(instance).toBeInstanceOf(InboxBackgroundSyncScheduledJobDriver);
        expect(instance!.IsHighFrequencyByDesign).toBe(true);
    });

    it('validates configuration bounds cleanly', () => {
        const driver = new InboxBackgroundSyncScheduledJobDriver();
        const valid = driver.ValidateConfiguration({
            Configuration: JSON.stringify({
                BatchSize: 50,
                MaxConcurrency: 5,
                LeaseDurationSeconds: 420,
                JitterMaxPercent: 15,
                BaseBackoffSeconds: 60,
                MaxBackoffMinutes: 60,
                ChannelDriverClasses: ['OutlookGraph', 'TeamsDelegatedChat'],
            }),
        } as unknown as MJScheduledJobEntity);
        expect(valid.Success).toBe(true);

        const invalid = driver.ValidateConfiguration({
            Configuration: JSON.stringify({
                BatchSize: 0,
                MaxConcurrency: 99,
                LeaseDurationSeconds: 5,
                JitterMaxPercent: 80,
                ChannelDriverClasses: [''],
            }),
        } as unknown as MJScheduledJobEntity);
        expect(invalid.Success).toBe(false);
        expect(invalid.Errors.length).toBe(5);
    });

    it('enforces strict per-owner ContextUser isolation across accounts and skips inactive owners before BatchSize cap', async () => {
        const userA = makeUser(USER_A_ID, 'Alice');
        const userB = makeUser(USER_B_ID, 'Bob');
        const inactiveUser = makeUser(INACTIVE_USER_ID, 'Former', false);
        const ownerById = new Map<string, UserInfo>([
            [USER_A_ID, userA],
            [USER_B_ID, userB],
            [INACTIVE_USER_ID, inactiveUser],
        ]);

        const executedCalls: Array<{ AccountID: string; OwnerUserID: string }> = [];
        const heartbeatSpy = vi.fn(async () => undefined);

        const driver = new InboxBackgroundSyncScheduledJobDriver({
            DiscoverDueAccounts: async () => [
                makeCandidate({ ID: 'acct-inactive-owner', OwnerUserID: INACTIVE_USER_ID }),
                makeCandidate({ ID: 'acct-alice-outlook', OwnerUserID: USER_A_ID, ChannelDriverClass: 'OutlookGraph' }),
                makeCandidate({ ID: 'acct-bob-teams', OwnerUserID: USER_B_ID, ChannelTypeID: CH_TEAMS_ID, ChannelDriverClass: 'TeamsDelegatedChat' }),
                makeCandidate({ ID: 'acct-overflow', OwnerUserID: USER_A_ID }),
            ],
            ResolveAccountOwner: async ({ Account }) => {
                const u = Account.OwnerUserID ? ownerById.get(Account.OwnerUserID) : null;
                return u && u.IsActive ? u : null;
            },
            SyncAccount: async (req) => {
                executedCalls.push({ AccountID: req.AccountID, OwnerUserID: req.OwnerUser.ID });
                return { Success: true, SyncedThreads: 1, SyncedMessages: 2 };
            },
        });

        const res = await driver.Execute(makeContext({ BatchSize: 2, MaxConcurrency: 1 }, { heartbeat: heartbeatSpy }));
        expect(res.Success).toBe(true);
        // Inactive user skipped BEFORE applying BatchSize=2, so both Alice and Bob sync cleanly!
        expect(executedCalls).toEqual([
            { AccountID: 'acct-alice-outlook', OwnerUserID: USER_A_ID },
            { AccountID: 'acct-bob-teams', OwnerUserID: USER_B_ID },
        ]);
        expect(res.Details?.AccountsSkippedInactive).toBe(1);
        expect(res.Details?.AccountsSucceeded).toBe(2);
        expect(res.Details?.SyncedMessages).toBe(4);
        expect(heartbeatSpy).toHaveBeenCalledTimes(2);
    });

    it('enforces MaxConcurrency cap across a batch', async () => {
        const userA = makeUser(USER_A_ID, 'Alice');
        let inFlight = 0;
        let maxInFlight = 0;

        const candidates = Array.from({ length: 6 }, (_, i) =>
            makeCandidate({ ID: `acct-${i}`, OwnerUserID: USER_A_ID })
        );

        const driver = new InboxBackgroundSyncScheduledJobDriver({
            DiscoverDueAccounts: async () => candidates,
            ResolveAccountOwner: async () => userA,
            SyncAccount: async () => {
                inFlight++;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise((r) => setTimeout(r, 15));
                inFlight--;
                return { Success: true, SyncedThreads: 0, SyncedMessages: 1 };
            },
        });

        const res = await driver.Execute(makeContext({ BatchSize: 6, MaxConcurrency: 2 }));
        expect(res.Success).toBe(true);
        expect(maxInFlight).toBeLessThanOrEqual(2);
        expect(maxInFlight).toBe(2);
        expect(res.Details?.AccountsSucceeded).toBe(6);
    });

    it('isolates throwing accounts, tracks reauth/locked outcomes cleanly, and redacts bearer tokens', async () => {
        const userA = makeUser(USER_A_ID, 'Alice');
        const userB = makeUser(USER_B_ID, 'Bob');
        const driver = new InboxBackgroundSyncScheduledJobDriver({
            DiscoverDueAccounts: async () => [
                makeCandidate({ ID: 'acct-throws', OwnerUserID: USER_A_ID, ChannelDriverClass: 'OutlookGraph' }),
                makeCandidate({ ID: 'acct-reauth', OwnerUserID: USER_A_ID, ChannelDriverClass: 'TeamsDelegatedChat' }),
                makeCandidate({ ID: 'acct-locked', OwnerUserID: USER_B_ID, ChannelDriverClass: 'GmailOAuth' }),
                makeCandidate({ ID: 'acct-ok', OwnerUserID: USER_B_ID, ChannelDriverClass: 'SendGridMail', AgentID: 'agent-1', UserConnectedAccountID: null }),
            ],
            ResolveAccountOwner: async ({ Account }) => (Account.OwnerUserID === USER_A_ID ? userA : userB),
            SyncAccount: async (req: InboxBackgroundAccountSyncRequest) => {
                if (req.AccountID === 'acct-throws') {
                    throw new Error('Upstream failure Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig');
                }
                if (req.AccountID === 'acct-reauth') {
                    return {
                        Success: false,
                        SyncedThreads: 0,
                        SyncedMessages: 0,
                        HealthStatus: 'Reauth Required',
                        ReauthNotified: true,
                        ErrorMessage: 'Token expired (401)',
                    };
                }
                if (req.AccountID === 'acct-locked') {
                    return { Success: true, SyncedThreads: 0, SyncedMessages: 0, AlreadyInProgress: true };
                }
                return { Success: true, SyncedThreads: 2, SyncedMessages: 5 };
            },
        });

        const res = await driver.Execute(makeContext({ BatchSize: 10, MaxConcurrency: 2 }));
        expect(res.Success).toBe(false); // 1 throwing failure
        expect(res.ErrorMessage).toContain('Bearer [REDACTED]');
        expect(res.ErrorMessage).not.toContain('eyJhbGciOiJIUzI1NiJ9');
        expect(res.Details?.AccountsFailed).toBe(1);
        expect(res.Details?.AccountsReauthRequired).toBe(1);
        expect(res.Details?.ReauthNotificationsSent).toBe(1);
        expect(res.Details?.AccountsSkippedLocked).toBe(1);
        expect(res.Details?.AccountsSucceeded).toBe(1);
        expect(res.Details?.SyncedMessages).toBe(5);
    });

    it('orders DiscoverDueInboxAccounts most overdue first (NULL NextBackgroundSyncAt first, then oldest ASC) and filters disabled channels', async () => {
        const systemUser = makeUser(SYSTEM_USER_ID, 'System');
        const now = new Date('2026-12-30T12:00:00.000Z');
        const runViewSpy = vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [
                { ID: CH_OUTLOOK_ID, DriverClass: 'OutlookGraph' },
                { ID: CH_TEAMS_ID, DriverClass: 'TeamsDelegatedChat' },
            ],
        } as Awaited<ReturnType<RunView['RunView']>>);

        const runViewsSpy = vi.spyOn(RunView.prototype, 'RunViews').mockResolvedValue([
            {
                Success: true,
                Results: [
                    { ID: 'acct-never', ChannelTypeID: CH_OUTLOOK_ID, AccountScope: 'Personal', OwnerUserID: USER_A_ID, NextBackgroundSyncAt: null },
                    { ID: 'acct-disabled-ch', ChannelTypeID: CH_SHARED_ID, AccountScope: 'Org Shared', OwnerUserID: USER_A_ID, NextBackgroundSyncAt: null },
                ],
            },
            {
                Success: true,
                Results: [
                    { ID: 'acct-older', ChannelTypeID: CH_TEAMS_ID, AccountScope: 'Personal', OwnerUserID: USER_B_ID, NextBackgroundSyncAt: '2026-12-30T11:30:00.000Z' },
                    { ID: 'acct-newer', ChannelTypeID: CH_OUTLOOK_ID, AccountScope: 'Personal', OwnerUserID: USER_A_ID, NextBackgroundSyncAt: '2026-12-30T11:55:00.000Z' },
                ],
            },
        ] as Awaited<ReturnType<RunView['RunViews']>>);

        const fakeProvider = { PlatformKey: 'sqlserver' } as unknown as IMetadataProvider;
        const rows = await DiscoverDueInboxAccounts({
            SystemUser: systemUser,
            Provider: fakeProvider,
            Now: now,
            BatchSize: 10,
        });

        expect(runViewSpy).toHaveBeenCalledTimes(1);
        expect(runViewsSpy).toHaveBeenCalledTimes(1);
        expect(rows.map((r) => r.ID)).toEqual(['acct-never', 'acct-older', 'acct-newer']);
    });

    it('ResolveInboxAccountOwner refuses System fallback for personal/agent accounts and supports org-owned SharedMailbox credentials', async () => {
        const systemUser = makeUser(SYSTEM_USER_ID, 'System');
        const userA = makeUser(USER_A_ID, 'Alice');
        const inactiveUser = makeUser(INACTIVE_USER_ID, 'Former', false);
        const origCache = (globalThis as Record<string, unknown>)['___SINGLETON__UserCache'];
        (globalThis as Record<string, unknown>)['___SINGLETON__UserCache'] = {
            FindUser: async ({ ID }: { ID?: string }) =>
                ID === USER_A_ID ? userA : ID === INACTIVE_USER_ID ? inactiveUser : undefined,
        };
        try {
            // Active personal owner resolves strictly to that owner
            const personalRes = await ResolveInboxAccountOwner({
                Account: makeCandidate({ OwnerUserID: USER_A_ID }),
                SystemUser: systemUser,
                Provider: {} as IMetadataProvider,
            });
            expect(personalRes?.ID).toBe(USER_A_ID);

            // Inactive personal owner returns null (NEVER falls back to System)
            const inactiveRes = await ResolveInboxAccountOwner({
                Account: makeCandidate({ OwnerUserID: INACTIVE_USER_ID }),
                SystemUser: systemUser,
                Provider: {} as IMetadataProvider,
            });
            expect(inactiveRes).toBeNull();

            // Personal or Agent account with missing OwnerUserID returns null (fail closed)
            const missingOwnerAgent = await ResolveInboxAccountOwner({
                Account: makeCandidate({ OwnerUserID: null, AgentID: 'agent-1', ChannelTypeID: CH_AGENT_ID, UserConnectedAccountID: null }),
                SystemUser: systemUser,
                Provider: {} as IMetadataProvider,
            });
            expect(missingOwnerAgent).toBeNull();

            // Pure Org Shared mailbox with CredentialID and no OwnerUserID resolves to authorized user or System
            const sharedWithAuth = await ResolveInboxAccountOwner({
                Account: makeCandidate({
                    AccountScope: 'Org Shared',
                    OwnerUserID: null,
                    UserConnectedAccountID: null,
                    CredentialID: 'cred-1',
                    SyncPolicyJSON: JSON.stringify({ AuthorizedUserIDs: [USER_A_ID] }),
                }),
                SystemUser: systemUser,
                Provider: {} as IMetadataProvider,
            });
            expect(sharedWithAuth?.ID).toBe(USER_A_ID);

            const sharedOrgOnly = await ResolveInboxAccountOwner({
                Account: makeCandidate({
                    AccountScope: 'Org Shared',
                    OwnerUserID: null,
                    UserConnectedAccountID: null,
                    CredentialID: 'cred-1',
                    SyncPolicyJSON: null,
                }),
                SystemUser: systemUser,
                Provider: {} as IMetadataProvider,
            });
            expect(sharedOrgOnly?.ID).toBe(SYSTEM_USER_ID);
        } finally {
            if (origCache === undefined) {
                delete (globalThis as Record<string, unknown>)['___SINGLETON__UserCache'];
            } else {
                (globalThis as Record<string, unknown>)['___SINGLETON__UserCache'] = origCache;
            }
        }
    });
});
