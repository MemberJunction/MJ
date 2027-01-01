import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJScheduledJobEntity, MJScheduledJobRunEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { BaseScheduledJob, type ScheduledJobExecutionContext } from '../BaseScheduledJob';
import {
    DiscoverDueInboxAccounts,
    InboxBackgroundSyncScheduledJobDriver,
    IsInboxAccountCoveredByBackgroundSync,
    IsInboxDriverCoveredByBackgroundSync,
    ParseAndValidateInboxBackgroundSyncJobConfiguration,
    ResolveActiveInboxBackgroundSyncCoverage,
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
        Provider:
            overrides?.Provider ??
            ({
                RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                    if (params.EntityName === 'MJ: User Connected Accounts') {
                        const filter = params.ExtraFilter ?? '';
                        if (filter.includes('88888888-8888-4888-8888-888888888882')) {
                            return { Success: true, Results: [{ UserID: USER_B_ID }] };
                        }
                        if (filter.includes('88888888-8888-4888-8888-888888888883')) {
                            return { Success: true, Results: [{ UserID: INACTIVE_USER_ID }] };
                        }
                        return { Success: true, Results: [{ UserID: USER_A_ID }] };
                    }
                    return { Success: true, Results: [] };
                }),
            } as unknown as IMetadataProvider),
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
            DiscoverAccounts: async () => [
                makeCandidate({ ID: 'acct-inactive-owner', OwnerUserID: INACTIVE_USER_ID }),
                makeCandidate({ ID: 'acct-alice-outlook', OwnerUserID: USER_A_ID, ChannelDriverClass: 'OutlookGraph' }),
                makeCandidate({ ID: 'acct-bob-teams', OwnerUserID: USER_B_ID, ChannelTypeID: CH_TEAMS_ID, ChannelDriverClass: 'TeamsDelegatedChat' }),
                makeCandidate({ ID: 'acct-overflow', OwnerUserID: USER_A_ID }),
            ],
            ResolveAccountOwner: async ({ Account }) => {
                const u = Account.OwnerUserID ? ownerById.get(Account.OwnerUserID) : null;
                return u && u.IsActive ? u : null;
            },
            ExecuteAccountSync: async (req) => {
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
            DiscoverAccounts: async () => candidates,
            ResolveAccountOwner: async () => userA,
            ExecuteAccountSync: async () => {
                inFlight++;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise((r) => setTimeout(r, 15));
                inFlight--;
                return { Success: true, SyncedThreads: 0, SyncedMessages: 1 };
            },
        });

        const ctx = makeContext({ BatchSize: 6, MaxConcurrency: 2 });
        (ctx.Provider as unknown as { CreateIndependentInstance?: () => Promise<IMetadataProvider> }).CreateIndependentInstance = async () => ({ ...ctx.Provider }) as IMetadataProvider;
        const res = await driver.Execute(ctx);
        expect(res.Success).toBe(true);
        expect(maxInFlight).toBeLessThanOrEqual(2);
        expect(maxInFlight).toBe(2);
        expect(res.Details?.AccountsSucceeded).toBe(6);
    });

    it('isolates throwing accounts, tracks reauth/locked outcomes cleanly, and redacts bearer tokens', async () => {
        const userA = makeUser(USER_A_ID, 'Alice');
        const userB = makeUser(USER_B_ID, 'Bob');
        const driver = new InboxBackgroundSyncScheduledJobDriver({
            DiscoverAccounts: async () => [
                makeCandidate({ ID: 'acct-throws', OwnerUserID: USER_A_ID, ChannelDriverClass: 'OutlookGraph' }),
                makeCandidate({ ID: 'acct-reauth', OwnerUserID: USER_A_ID, ChannelDriverClass: 'TeamsDelegatedChat' }),
                makeCandidate({ ID: 'acct-locked', OwnerUserID: USER_B_ID, ChannelDriverClass: 'GmailOAuth' }),
                makeCandidate({ ID: 'acct-ok', OwnerUserID: USER_B_ID, ChannelDriverClass: 'SendGridMail', AgentID: 'agent-1', UserConnectedAccountID: null }),
            ],
            ResolveAccountOwner: async ({ Account }) => (Account.OwnerUserID === USER_A_ID ? userA : userB),
            ExecuteAccountSync: async (req: InboxBackgroundAccountSyncRequest) => {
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
        const runViewSpy = vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Inbox Channel Types') {
                return {
                    Success: true,
                    Results: [
                        { ID: CH_OUTLOOK_ID, DriverClass: 'OutlookGraph' },
                        { ID: CH_TEAMS_ID, DriverClass: 'TeamsDelegatedChat' },
                    ],
                } as Awaited<ReturnType<RunView['RunView']>>;
            }
            if (String(params.ExtraFilter ?? '').includes('NextBackgroundSyncAt IS NULL')) {
                return {
                    Success: true,
                    Results: [
                        { ID: 'acct-never', ChannelTypeID: CH_OUTLOOK_ID, AccountScope: 'Personal', OwnerUserID: USER_A_ID, NextBackgroundSyncAt: null },
                        { ID: 'acct-disabled-ch', ChannelTypeID: CH_SHARED_ID, AccountScope: 'Org Shared', OwnerUserID: USER_A_ID, NextBackgroundSyncAt: null },
                    ],
                } as Awaited<ReturnType<RunView['RunView']>>;
            }
            return {
                Success: true,
                Results: [
                    { ID: 'acct-older', ChannelTypeID: CH_TEAMS_ID, AccountScope: 'Personal', OwnerUserID: USER_B_ID, NextBackgroundSyncAt: '2026-12-30T11:30:00.000Z' },
                    { ID: 'acct-newer', ChannelTypeID: CH_OUTLOOK_ID, AccountScope: 'Personal', OwnerUserID: USER_A_ID, NextBackgroundSyncAt: '2026-12-30T11:55:00.000Z' },
                ],
            } as Awaited<ReturnType<RunView['RunView']>>;
        });

        const fakeProvider = { PlatformKey: 'sqlserver' } as unknown as IMetadataProvider;
        const rows = await DiscoverDueInboxAccounts({
            SystemUser: systemUser,
            Provider: fakeProvider,
            Now: now,
            BatchSize: 10,
        });

        expect(runViewSpy).toHaveBeenCalledTimes(3);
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
                Account: makeCandidate({ OwnerUserID: USER_A_ID, UserConnectedAccountID: null }),
                SystemUser: systemUser,
                Provider: { RunView: vi.fn(async () => ({ Success: true, Results: [] })) } as unknown as IMetadataProvider,
            });
            expect(personalRes?.ID).toBe(USER_A_ID);

            // Inactive personal owner returns null (NEVER falls back to System)
            const inactiveRes = await ResolveInboxAccountOwner({
                Account: makeCandidate({ OwnerUserID: INACTIVE_USER_ID, UserConnectedAccountID: null }),
                SystemUser: systemUser,
                Provider: {} as IMetadataProvider,
            });
            expect(inactiveRes).toBeNull();

            // H02: Ownerless Agent Inbox resolves MJ: AI Agents.OwnerUserID (and fails closed if agent has no active owner)
            const roleAndAgentProvider = {
                RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                    if (params.EntityName === 'MJ: AI Agents' && params.ExtraFilter?.includes('agent-owned')) {
                        return { Success: true, Results: [{ OwnerUserID: USER_A_ID }] };
                    }
                    if (params.EntityName === 'MJ: User Roles' && params.ExtraFilter?.includes('role-support')) {
                        return { Success: true, Results: [{ UserID: USER_A_ID }] };
                    }
                    return { Success: true, Results: [] };
                }),
            } as unknown as IMetadataProvider;

            const ownerlessAgentResolved = await ResolveInboxAccountOwner({
                Account: makeCandidate({ OwnerUserID: null, AgentID: 'agent-owned', ChannelTypeID: CH_AGENT_ID, UserConnectedAccountID: null }),
                SystemUser: systemUser,
                Provider: roleAndAgentProvider,
            });
            expect(ownerlessAgentResolved?.ID).toBe(USER_A_ID);

            const missingOwnerAgent = await ResolveInboxAccountOwner({
                Account: makeCandidate({ OwnerUserID: null, AgentID: 'agent-unowned', ChannelTypeID: CH_AGENT_ID, UserConnectedAccountID: null }),
                SystemUser: systemUser,
                Provider: roleAndAgentProvider,
            });
            expect(missingOwnerAgent).toBeNull();

            // H01 + H02: Org Shared / Shared mailbox resolves AuthorizedUserIDs or AuthorizedRoleIDs — NEVER falls back to System!
            const sharedWithAuth = await ResolveInboxAccountOwner({
                Account: makeCandidate({
                    AccountScope: 'Org Shared',
                    OwnerUserID: null,
                    UserConnectedAccountID: null,
                    CredentialID: 'cred-1',
                    SyncPolicyJSON: JSON.stringify({ AuthorizedUserIDs: [USER_A_ID] }),
                }),
                SystemUser: systemUser,
                Provider: roleAndAgentProvider,
            });
            expect(sharedWithAuth?.ID).toBe(USER_A_ID);

            const sharedViaRole = await ResolveInboxAccountOwner({
                Account: makeCandidate({
                    AccountScope: 'Shared',
                    OwnerUserID: null,
                    UserConnectedAccountID: null,
                    CredentialID: 'cred-1',
                    SyncPolicyJSON: JSON.stringify({ AuthorizedRoleIDs: ['role-support'] }),
                }),
                SystemUser: systemUser,
                Provider: roleAndAgentProvider,
            });
            expect(sharedViaRole?.ID).toBe(USER_A_ID);

            // H01: Org Shared with NO eligible active human/service principal FAILS CLOSED (null, NEVER System!)
            const sharedOrgOnly = await ResolveInboxAccountOwner({
                Account: makeCandidate({
                    AccountScope: 'Org Shared',
                    OwnerUserID: null,
                    UserConnectedAccountID: null,
                    CredentialID: 'cred-1',
                    SyncPolicyJSON: null,
                }),
                SystemUser: systemUser,
                Provider: roleAndAgentProvider,
            });
            expect(sharedOrgOnly).toBeNull();
        } finally {
            if (origCache === undefined) {
                delete (globalThis as Record<string, unknown>)['___SINGLETON__UserCache'];
            } else {
                (globalThis as Record<string, unknown>)['___SINGLETON__UserCache'] = origCache;
            }
        }
    });

    it('H10/H12/H13/M02: includes inbound-capable TeamsDelegatedChannels and Slack in SQL filter, isolates owner lookup failures, and redacts quoted JSON secrets', async () => {
        const systemUser = makeUser(SYSTEM_USER_ID, 'System');
        const userA = makeUser(USER_A_ID, 'Alice');
        const fakeProvider = {
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Inbox Channel Types') {
                    return {
                        Success: true,
                        Results: [
                            { ID: CH_OUTLOOK_ID, DriverClass: 'OutlookGraph' },
                            { ID: 'ch-teams-channels-id', DriverClass: 'TeamsDelegatedChannels' },
                            { ID: 'ch-slack-id', DriverClass: 'Slack' },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        await DiscoverDueInboxAccounts({
            SystemUser: systemUser,
            Provider: fakeProvider,
            Now: new Date('2026-12-30T12:00:00Z'),
            BatchSize: 10,
        });
        const acctCall = ((fakeProvider as unknown as { RunView: ReturnType<typeof vi.fn> }).RunView).mock.calls.find(
            (c) => (c[0] as { EntityName: string }).EntityName === 'MJ: Inbox Accounts'
        );
        expect(acctCall).toBeDefined();
        expect(String((acctCall![0] as { ExtraFilter: string }).ExtraFilter)).toContain(CH_OUTLOOK_ID);
        expect(String((acctCall![0] as { ExtraFilter: string }).ExtraFilter)).toContain('ch-teams-channels-id');
        expect(String((acctCall![0] as { ExtraFilter: string }).ExtraFilter)).toContain('ch-slack-id');

        const synced: string[] = [];
        const driver = new InboxBackgroundSyncScheduledJobDriver({
            DiscoverAccounts: async () => [
                makeCandidate({ ID: 'acct-bad-owner', OwnerUserID: 'broken-user' }),
                makeCandidate({ ID: 'acct-healthy', OwnerUserID: USER_A_ID }),
            ],
            ResolveAccountOwner: async ({ Account }) => {
                if (Account.ID === 'acct-bad-owner') {
                    throw new Error('Directory failure {"refresh_token":"rt-secret-99","client_secret":"cs-secret-88"}');
                }
                return userA;
            },
            ExecuteAccountSync: async (req) => {
                synced.push(req.AccountID);
                return { Success: true, SyncedThreads: 1, SyncedMessages: 1 };
            },
            Sleep: async () => undefined,
        });

        const ctx = makeContext({ BatchSize: 10, MaxConcurrency: 2, MaxStaggerMs: 0 });
        (ctx.Provider as unknown as { CreateIndependentInstance?: () => Promise<IMetadataProvider> }).CreateIndependentInstance = async () => ctx.Provider;
        const res = await driver.Execute(ctx);
        expect(synced).toEqual(['acct-healthy']);
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).not.toContain('rt-secret-99');
        expect(res.ErrorMessage).not.toContain('cs-secret-88');
    });

    it('R2-H08 & R2-M13: account-targeted job covers ONLY targeted AccountIDs, and malformed/empty configs never advertise coverage', async () => {
        const systemUser = makeUser(SYSTEM_USER_ID, 'System');
        const acctA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
        const acctB = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
        const fakeProvider = {
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Scheduled Job Types') {
                    return { Success: true, Results: [{ ID: 'jt-1' }] };
                }
                if (params.EntityName === 'MJ: Scheduled Jobs') {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'job-1', Configuration: JSON.stringify({ AccountIDs: [acctA] }) },
                            { ID: 'job-malformed', Configuration: '{not-valid-json' },
                            { ID: 'job-empty-accts', Configuration: JSON.stringify({ AccountIDs: [] }) },
                            { ID: 'job-bad-bounds', Configuration: JSON.stringify({ BatchSize: 0 }) },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const cov = await ResolveActiveInboxBackgroundSyncCoverage(fakeProvider, systemUser);
        expect(cov.Status).toBe('active');
        expect(IsInboxAccountCoveredByBackgroundSync(acctA, 'OutlookGraph', cov)).toBe(true);
        expect(IsInboxAccountCoveredByBackgroundSync(acctB, 'OutlookGraph', cov)).toBe(false);
        expect(IsInboxAccountCoveredByBackgroundSync(acctB, 'GmailOAuth', cov)).toBe(false);
        expect(IsInboxDriverCoveredByBackgroundSync('GmailOAuth', cov)).toBe(false);

        const emptyParsed = ParseAndValidateInboxBackgroundSyncJobConfiguration(JSON.stringify({ AccountIDs: [] }));
        expect(emptyParsed.Valid).toBe(true);
        expect(emptyParsed.MatchNone).toBe(true);

        const badAcctParsed = ParseAndValidateInboxBackgroundSyncJobConfiguration(JSON.stringify({ AccountIDs: ['not-a-uuid'] }));
        expect(badAcctParsed.Valid).toBe(false);
    });

    it('R2-H09: paged inline principal filtering reaches eligible account #151 past 150 inactive leading accounts without starvation', async () => {
        const userA = makeUser(USER_A_ID, 'Alice', true);
        const allRows = [
            ...Array.from({ length: 150 }, (_, i) => ({
                ID: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
                ChannelTypeID: CH_OUTLOOK_ID,
                AccountScope: 'Personal',
                OwnerUserID: INACTIVE_USER_ID,
                UserConnectedAccountID: null,
                CredentialID: null,
                AgentID: null,
                SyncPolicyJSON: null,
                DisplayLabel: `Inactive ${i + 1}`,
                NextBackgroundSyncAt: null,
            })),
            {
                ID: '00000000-0000-4000-8000-000000000151',
                ChannelTypeID: CH_OUTLOOK_ID,
                AccountScope: 'Personal',
                OwnerUserID: USER_A_ID,
                UserConnectedAccountID: null,
                CredentialID: null,
                AgentID: null,
                SyncPolicyJSON: null,
                DisplayLabel: 'Eligible 151',
                NextBackgroundSyncAt: null,
            },
        ];

        const pagedProvider = {
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; MaxRows?: number }) => {
                if (params.EntityName === 'MJ: Inbox Channel Types') {
                    return { Success: true, Results: [{ ID: CH_OUTLOOK_ID, DriverClass: 'OutlookGraph' }] };
                }
                if (params.EntityName === 'MJ: Inbox Accounts') {
                    const filter = params.ExtraFilter ?? '';
                    if (filter.includes('NextBackgroundSyncAt IS NOT NULL')) {
                        return { Success: true, Results: [] };
                    }
                    const m = /AND ID > '([^']+)'/.exec(filter);
                    const cursor = m ? m[1] : null;
                    const slice = allRows.filter((r) => !cursor || r.ID > cursor).slice(0, params.MaxRows ?? 50);
                    return { Success: true, Results: slice };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const synced: string[] = [];
        const driver = new InboxBackgroundSyncScheduledJobDriver({
            ResolveAccountOwner: async ({ Account }) => (Account.OwnerUserID === USER_A_ID ? userA : null),
            ExecuteAccountSync: async (req) => {
                synced.push(req.AccountID);
                return { Success: true, SyncedThreads: 1, SyncedMessages: 1 };
            },
            Sleep: async () => undefined,
        });

        const res = await driver.Execute(makeContext({ BatchSize: 50, MaxConcurrency: 1 }, { Provider: pagedProvider }));
        expect(res.Success).toBe(true);
        expect(synced).toEqual(['00000000-0000-4000-8000-000000000151']);
        expect(res.Details?.AccountsSkippedInactive).toBe(150);
    });

    it('R2-M05: sweep returns Success=false when every owner lookup throws (never reports false success)', async () => {
        const driver = new InboxBackgroundSyncScheduledJobDriver({
            DiscoverAccounts: async () => [makeCandidate({ ID: 'acct-1' })],
            ResolveAccountOwner: async () => {
                throw new Error('Simulated directory outage');
            },
            ExecuteAccountSync: async () => ({ Success: true, SyncedThreads: 0, SyncedMessages: 0 }),
            Sleep: async () => undefined,
        });
        const res = await driver.Execute(makeContext({ BatchSize: 10 }));
        expect(res.Success).toBe(false);
        expect(res.Details?.AccountsFailed).toBe(1);
    });

    it('R2-H10: serializes execution when CreateIndependentInstance returns the same provider instance', async () => {
        const userA = makeUser(USER_A_ID, 'Alice');
        let inFlight = 0;
        let maxInFlight = 0;
        const driver = new InboxBackgroundSyncScheduledJobDriver({
            DiscoverAccounts: async () => [
                makeCandidate({ ID: 'a1' }),
                makeCandidate({ ID: 'a2' }),
                makeCandidate({ ID: 'a3' }),
            ],
            ResolveAccountOwner: async () => userA,
            ExecuteAccountSync: async () => {
                inFlight++;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise((r) => setTimeout(r, 15));
                inFlight--;
                return { Success: true, SyncedThreads: 0, SyncedMessages: 0 };
            },
            Sleep: async () => undefined,
        });
        const ctx = makeContext({ BatchSize: 10, MaxConcurrency: 5 });
        // Same instance returned -> must serialize to 1!
        (ctx.Provider as unknown as { CreateIndependentInstance?: () => Promise<IMetadataProvider> }).CreateIndependentInstance = async () => ctx.Provider;
        const res = await driver.Execute(ctx);
        expect(res.Success).toBe(true);
        expect(maxInFlight).toBe(1);
    });

    it('R2-H01: paginates MJ: User Roles past 25 inactive members and rejects UCA owner mismatch', async () => {
        const activeRoleUser = makeUser(USER_B_ID, 'ActiveRoleMember', true);
        const origUserCache = (globalThis as { ___SINGLETON__UserCache?: unknown }).___SINGLETON__UserCache;
        (globalThis as { ___SINGLETON__UserCache?: unknown }).___SINGLETON__UserCache = {
            FindUser: async ({ ID }: { ID: string }) => (ID === USER_B_ID ? activeRoleUser : makeUser(ID, 'Inactive', false)),
            GetSystemUser: () => makeUser(SYSTEM_USER_ID, 'System'),
        };
        try {
            const roleRows = [
                ...Array.from({ length: 105 }, (_, i) => ({
                    ID: `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
                    UserID: INACTIVE_USER_ID,
                })),
                { ID: '10000000-0000-4000-8000-000000000106', UserID: USER_B_ID },
            ];
            const provider = {
                RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; MaxRows?: number }) => {
                    if (params.EntityName === 'MJ: User Roles') {
                        const m = /AND ID > '([^']+)'/.exec(params.ExtraFilter ?? '');
                        const cursor = m ? m[1] : null;
                        const slice = roleRows.filter((r) => !cursor || r.ID > cursor).slice(0, params.MaxRows ?? 100);
                        return { Success: true, Results: slice };
                    }
                    if (params.EntityName === 'MJ: User Connected Accounts') {
                        return { Success: true, Results: [{ UserID: USER_B_ID }] };
                    }
                    return { Success: true, Results: [] };
                }),
            } as unknown as IMetadataProvider;

            const resolvedShared = await ResolveInboxAccountOwner({
                Account: makeCandidate({
                    AccountScope: 'Org Shared',
                    OwnerUserID: null,
                    UserConnectedAccountID: null,
                    CredentialID: 'cred-1',
                    SyncPolicyJSON: JSON.stringify({ AuthorizedRoleIDs: ['role-1'] }),
                }),
                Provider: provider,
                SystemUser: makeUser(SYSTEM_USER_ID, 'System'),
            });
            expect(resolvedShared?.ID).toBe(USER_B_ID);

            // Personal account owned by USER_A_ID but UCA owned by USER_B_ID -> must fail closed!
            const mismatch = await ResolveInboxAccountOwner({
                Account: makeCandidate({
                    AccountScope: 'Personal',
                    OwnerUserID: USER_A_ID,
                    UserConnectedAccountID: '88888888-8888-4888-8888-888888888889',
                }),
                Provider: provider,
                SystemUser: makeUser(SYSTEM_USER_ID, 'System'),
            });
            expect(mismatch).toBeNull();
        } finally {
            (globalThis as { ___SINGLETON__UserCache?: unknown }).___SINGLETON__UserCache = origUserCache;
        }
    });

    it('R3-M04: persists transition into overdue phase when unscheduled discovery exhausts page budget on short/empty final page (4,950 ineligible unscheduled + 1 eligible overdue)', async () => {
        const activeUser = makeUser(USER_A_ID, 'Alice', true);
        const origUserCache = (globalThis as { ___SINGLETON__UserCache?: unknown }).___SINGLETON__UserCache;
        (globalThis as { ___SINGLETON__UserCache?: unknown }).___SINGLETON__UserCache = {
            FindUser: async ({ ID }: { ID: string }) => (ID === USER_A_ID ? activeUser : makeUser(ID, 'Inactive', false)),
            GetSystemUser: () => makeUser(SYSTEM_USER_ID, 'System'),
        };
        try {
            // 4,950 ineligible unscheduled accounts (99 full pages of 50 + 1 empty page = 100 pages = exact page budget!)
            const unscheduledRows = Array.from({ length: 4950 }, (_, i) => ({
                ID: `20000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
                ChannelTypeID: 'ch-outlook',
                AccountScope: 'Personal',
                OwnerUserID: INACTIVE_USER_ID,
                UserConnectedAccountID: null,
                CredentialID: null,
                AgentID: null,
                SyncPolicyJSON: null,
                DisplayLabel: `Ineligible ${i}`,
                NextBackgroundSyncAt: null,
            }));
            const overdueEligible = {
                ID: '30000000-0000-4000-8000-000000000001',
                ChannelTypeID: 'ch-outlook',
                AccountScope: 'Personal',
                OwnerUserID: USER_A_ID,
                UserConnectedAccountID: null,
                CredentialID: null,
                AgentID: null,
                SyncPolicyJSON: null,
                DisplayLabel: 'Eligible Overdue Alice',
                NextBackgroundSyncAt: new Date(Date.now() - 60_000).toISOString(),
            };
            const provider = {
                RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; MaxRows?: number }) => {
                    if (params.EntityName === 'MJ: Inbox Channel Types') {
                        return { Success: true, Results: [{ ID: 'ch-outlook', DriverClass: 'OutlookGraph', IsActive: true }] };
                    }
                    if (params.EntityName === 'MJ: Inbox Accounts') {
                        const f = params.ExtraFilter ?? '';
                        if (f.includes('NextBackgroundSyncAt IS NULL')) {
                            const m = /AND ID > '([^']+)'/.exec(f);
                            const cursor = m ? m[1] : null;
                            const slice = unscheduledRows.filter((r) => !cursor || r.ID > cursor).slice(0, params.MaxRows ?? 50);
                            return { Success: true, Results: slice };
                        }
                        if (f.includes('NextBackgroundSyncAt IS NOT NULL')) {
                            return { Success: true, Results: [overdueEligible] };
                        }
                    }
                    return { Success: true, Results: [] };
                }),
            } as unknown as IMetadataProvider;

            const syncedIds: string[] = [];
            const driver = new InboxBackgroundSyncScheduledJobDriver({
                ReconcileReauthAccounts: async () => ({ AccountsResetAfterReconnect: 0, PendingNotificationsDelivered: 0, Errors: [] }),
                ExecuteAccountSync: async (req) => {
                    syncedIds.push(req.AccountID);
                    return { Success: true, SyncedThreads: 0, SyncedMessages: 0 };
                },
                Sleep: async () => undefined,
            });
            const ctx = {
                Schedule: {
                    ID: 'job-r3-m04-boundary',
                    Name: 'Unified Inbox Background Sync',
                    Configuration: JSON.stringify({ BatchSize: 1, MaxConcurrency: 1, MaxStaggerMs: 0 }),
                } as unknown as MJScheduledJobEntity,
                Run: { ID: 'run-r3-m04-1' } as unknown as MJScheduledJobRunEntity,
                ContextUser: makeUser(SYSTEM_USER_ID, 'System'),
                Provider: provider,
            };
            // Sweep 1 hits exact 100-page scan budget on the empty trailing unscheduled page -> persists { Phase: 'overdue', LastID: null }
            const res1 = await driver.Execute(ctx);
            expect(res1.Success).toBe(true);
            expect(syncedIds).toHaveLength(0);

            // Sweep 2 resumes directly in overdue phase and syncs the eligible overdue account!
            const res2 = await driver.Execute({ ...ctx, Run: { ID: 'run-r3-m04-2' } as unknown as MJScheduledJobRunEntity });
            expect(res2.Success).toBe(true);
            expect(syncedIds).toEqual([overdueEligible.ID]);
        } finally {
            (globalThis as { ___SINGLETON__UserCache?: unknown }).___SINGLETON__UserCache = origUserCache;
        }
    });

    it('R3-M05: serializes concurrency to 1 when CreateIndependentInstance returns the same cached secondary clone', async () => {
        const userA = makeUser(USER_A_ID, 'Alice');
        const seenProviders: IMetadataProvider[] = [];
        let inFlight = 0;
        let maxInFlight = 0;
        const driver = new InboxBackgroundSyncScheduledJobDriver({
            ReconcileReauthAccounts: async () => ({ AccountsResetAfterReconnect: 0, PendingNotificationsDelivered: 0, Errors: [] }),
            DiscoverAccounts: async () => [
                makeCandidate({ ID: 'c1' }),
                makeCandidate({ ID: 'c2' }),
                makeCandidate({ ID: 'c3' }),
            ],
            ResolveAccountOwner: async () => userA,
            ExecuteAccountSync: async (req) => {
                seenProviders.push(req.Provider);
                inFlight++;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise((r) => setTimeout(r, 15));
                inFlight--;
                return { Success: true, SyncedThreads: 0, SyncedMessages: 0 };
            },
            Sleep: async () => undefined,
        });
        const ctx = makeContext({ BatchSize: 10, MaxConcurrency: 3 });
        const sharedSecondaryClone = { ProviderType: 'Database', Entities: [] } as unknown as IMetadataProvider;
        // Different from ctx.Provider, but identical across every CreateIndependentInstance() call!
        (ctx.Provider as unknown as { CreateIndependentInstance?: () => Promise<IMetadataProvider> }).CreateIndependentInstance = async () =>
            sharedSecondaryClone;
        const res = await driver.Execute(ctx);
        expect(res.Success).toBe(true);
        expect(maxInFlight).toBe(1);
        expect(seenProviders).toHaveLength(3);
    });

    it('R3-M07, R3-M15 & R3-M17: rejects misspelled config key AccountIds, throws on failed role lookup, and safely catches async heartbeat rejections', async () => {
        // R3-M07: Misspelled restriction key fails validation instead of widening scope
        const misspelled = ParseAndValidateInboxBackgroundSyncJobConfiguration(JSON.stringify({ AccountIds: [] }));
        expect(misspelled.Valid).toBe(false);
        expect(misspelled.Errors.some((e) => e.includes('AccountIds'))).toBe(true);

        // R3-M15: Failed MJ: User Roles query throws instead of returning null silently
        const failingRoleProvider = {
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: User Roles') {
                    return { Success: false, ErrorMessage: 'DB connection lost', Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;
        await expect(
            ResolveInboxAccountOwner({
                Account: makeCandidate({
                    AccountScope: 'Org Shared',
                    OwnerUserID: null,
                    UserConnectedAccountID: null,
                    CredentialID: 'cred-1',
                    SyncPolicyJSON: JSON.stringify({ AuthorizedRoleIDs: ['role-1'] }),
                }),
                Provider: failingRoleProvider,
                SystemUser: makeUser(SYSTEM_USER_ID, 'System'),
            })
        ).rejects.toThrow(/MJ: User Roles/);

        // R3-M17: Rejected async heartbeat promise never escapes as unhandled rejection
        const userA = makeUser(USER_A_ID, 'Alice');
        let heartbeatCalled = 0;
        const driver = new InboxBackgroundSyncScheduledJobDriver({
            ReconcileReauthAccounts: async () => ({ AccountsResetAfterReconnect: 0, PendingNotificationsDelivered: 0, Errors: [] }),
            DiscoverAccounts: async () => [makeCandidate({ ID: 'hb-1' })],
            ResolveAccountOwner: async () => userA,
            ExecuteAccountSync: async () => ({ Success: true, SyncedThreads: 0, SyncedMessages: 0 }),
            Sleep: async () => undefined,
        });
        const ctx = makeContext({ BatchSize: 1, MaxConcurrency: 1 });
        ctx.heartbeat = () => {
            heartbeatCalled++;
            return Promise.reject(new Error('Simulated scheduler heartbeat timeout'));
        };
        const res = await driver.Execute(ctx);
        expect(res.Success).toBe(true);
        expect(heartbeatCalled).toBeGreaterThanOrEqual(1);
    });

    it('R4-M02 & R4-M03: scopes continuation cursors by config/provider, guards sub-ms overdue non-progress, and surfaces ReauthReconciliationTruncated telemetry', async () => {
        const scheduleId = 'sched-r4-m03-scope-test';
        const chOutlook = 'cccc0000-0000-4000-8000-000000000001';
        const chGmail = 'cccc0000-0000-4000-8000-000000000002';
        const seenFilters: string[] = [];
        const tiedTs = '2026-12-30T10:00:00.123456Z';
        const provider = {
            ProviderType: 'Database',
            PlatformKey: 'postgresql',
            MJCoreSchemaName: '__mj',
            ConfigData: { Host: 'db-r4-m03.local', Database: 'MJ_R4M03_A', Port: 5432 },
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Inbox Channel Types') {
                    return {
                        Success: true,
                        Results: [
                            { ID: chOutlook, DriverClass: 'OutlookGraph', IsActive: true },
                            { ID: chGmail, DriverClass: 'GmailOAuth', IsActive: true },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Inbox Accounts') {
                    const f = params.ExtraFilter ?? '';
                    seenFilters.push(f);
                    if (f.includes('NextBackgroundSyncAt IS NULL')) {
                        return { Success: true, Results: [] };
                    }
                    const nowFuture = new Date(Date.now() + 300_000).toISOString();
                    const rows = Array.from({ length: 250 }, (_, idx) => ({
                        ID: `aaaa0000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
                        ChannelTypeID: f.includes(chGmail) ? chGmail : chOutlook,
                        AccountScope: 'Personal',
                        OwnerUserID: '11111111-1111-4111-8111-111111111111',
                        UserConnectedAccountID: null,
                        CredentialID: null,
                        AgentID: null,
                        SyncPolicyJSON: null,
                        DisplayLabel: `Locked ${idx}`,
                        NextBackgroundSyncAt: tiedTs,
                        SyncLeaseOwner: 'other-worker',
                        SyncLeaseExpiresAt: nowFuture,
                    }));
                    return { Success: true, Results: rows };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const driver = new InboxBackgroundSyncScheduledJobDriver({
            ReconcileReauthAccounts: async () => ({
                AccountsResetAfterReconnect: 0,
                PendingNotificationsDelivered: 5000,
                Errors: [],
                Truncated: true,
            }),
            ResolveAccountOwner: async () => null,
            ExecuteAccountSync: async () => ({ Success: true, SyncedThreads: 0, SyncedMessages: 0 }),
        });

        const ctx1 = makeContext({ BatchSize: 5, MaxConcurrency: 1, ChannelDriverClasses: ['OutlookGraph'] });
        ctx1.Schedule = { ...ctx1.Schedule, ID: scheduleId } as MJScheduledJobEntity;
        ctx1.Provider = provider;
        const res1 = await driver.Execute(ctx1);
        expect(res1.Success).toBe(true);
        expect(res1.Details?.ReauthReconciliationTruncated).toBe(true);

        const filterCountBeforeRun2 = seenFilters.length;
        const ctx2 = makeContext({ BatchSize: 5, MaxConcurrency: 1, ChannelDriverClasses: ['GmailOAuth'] });
        ctx2.Schedule = { ...ctx2.Schedule, ID: scheduleId } as MJScheduledJobEntity;
        ctx2.Provider = provider;
        const res2 = await driver.Execute(ctx2);
        expect(res2.Success).toBe(true);
        const run2Phase2Filters = seenFilters.slice(filterCountBeforeRun2).filter((f) => !f.includes('NextBackgroundSyncAt IS NULL'));
        expect(run2Phase2Filters.length).toBeGreaterThanOrEqual(1);
        expect(run2Phase2Filters[0]).not.toContain('aaaa0000-0000-4000-8000-000000000250');
    });
});
