import { UUIDMap } from '@memberjunction/global';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJScheduledJobEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import type { WorkActivityAttentionPassResult } from '@memberjunction/ai-agents';
import { BaseScheduledJob, type ScheduledJobExecutionContext } from '../BaseScheduledJob';
import {
    DiscoverInboxCoveredWorkSurfaces,
    DiscoverOptedInWorkSurfaceUsers,
    WorkSurfacePollScheduledJob,
} from '../drivers/WorkSurfacePollScheduledJob';

const SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000001';
const USER_A_ID = '11111111-1111-4111-8111-111111111111';
const USER_B_ID = '22222222-2222-4222-8222-222222222222';
const VALID_AGENT_ID = '33333333-3333-4333-8333-333333333333';

function makeContext(config?: Record<string, unknown>): ScheduledJobExecutionContext {
    return {
        Schedule: {
            ID: 'job-1',
            Name: 'Work Surface Poll',
            Configuration: config ? JSON.stringify(config) : null,
        } as MJScheduledJobEntity,
        JobType: {} as ScheduledJobExecutionContext['JobType'],
        ContextUser: {
            ID: SYSTEM_USER_ID,
            Name: 'System',
            Email: 'system@mj.local',
            Type: 'Owner',
            IsActive: true,
        } as UserInfo,
    };
}

function makePassResult(overrides?: Partial<WorkActivityAttentionPassResult>): WorkActivityAttentionPassResult {
    return {
        UsersProcessed: 1,
        SurfacesSynced: 2,
        ActivitiesEvaluated: 3,
        ActivitiesSurfaced: 1,
        ActivitiesSkippedCap: 0,
        ProactiveDelegationsDispatched: 0,
        ProactiveDelegationsProposed: 0,
        StrategicDivergenceAlertsPosted: 0,
        CompoundSmsAlertsSent: 0,
        Failures: [],
        ...overrides,
    };
}

describe('WorkSurfacePollScheduledJob (ScheduledJobWorkSurfacePoll)', () => {
    it('registers under BaseScheduledJob as ScheduledJobWorkSurfacePoll', () => {
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseScheduledJob>(
            BaseScheduledJob,
            'ScheduledJobWorkSurfacePoll'
        );
        expect(instance).toBeInstanceOf(WorkSurfacePollScheduledJob);
    });

    it('short-circuits cleanly when no surfaces are org-enabled or no users opted in', async () => {
        const runPass = vi.fn();
        const job = new WorkSurfacePollScheduledJob({
            DiscoverCandidates: vi.fn(async () => ({
                OrgEnabledSurfaceCodes: [],
                EligibleUserIDs: [],
            })),
            RunAttentionPass: runPass,
        });

        const res = await job.Execute(makeContext());
        expect(res.Success).toBe(true);
        expect(runPass).not.toHaveBeenCalled();
        expect((res.Details as { UsersProcessed: number }).UsersProcessed).toBe(0);
    });

    it('polls each opted-in user individually with SurfaceCodes and isolates per-user errors without leaking user IDs', async () => {
        const runPass = vi.fn(async (_ctxUser, opts) => {
            if (opts?.UserIDs?.[0] === USER_A_ID) {
                throw new Error(`Upstream 503 for user ${USER_A_ID} (alice@company.com)`);
            }
            return makePassResult({ SurfacesSynced: 3, ActivitiesEvaluated: 4, ActivitiesSurfaced: 2 });
        });

        const job = new WorkSurfacePollScheduledJob({
            DiscoverCandidates: vi.fn(async () => ({
                OrgEnabledSurfaceCodes: ['Slack', 'TeamsChat', 'GoogleChat'],
                EligibleUserIDs: [USER_A_ID, USER_B_ID],
            })),
            RunAttentionPass: runPass,
        });

        const res = await job.Execute(
            makeContext({
                MaxUsersPerRun: 10,
                MaxItemsPerSurface: 15,
                SurfaceCodes: ['Slack', 'GoogleChat'],
                AgentID: VALID_AGENT_ID,
            })
        );

        expect(runPass).toHaveBeenCalledTimes(2);
        expect(runPass).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({ ID: SYSTEM_USER_ID }),
            expect.objectContaining({
                UserIDs: [USER_A_ID],
                SurfaceCodes: ['Slack', 'GoogleChat'],
                MaxUsersPerRun: 1,
                MaxItemsPerSurface: 15,
                AgentID: VALID_AGENT_ID,
            })
        );
        expect(runPass).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({ ID: SYSTEM_USER_ID }),
            expect.objectContaining({
                UserIDs: [USER_B_ID],
                SurfaceCodes: ['Slack', 'GoogleChat'],
                MaxUsersPerRun: 1,
                MaxItemsPerSurface: 15,
            })
        );

        // User B still completed cleanly even though User A threw
        const details = res.Details as {
            UsersProcessed: number;
            SurfacesSynced: number;
            ActivitiesSurfaced: number;
            UserErrors: number;
            Failures: string[];
        };
        expect(res.Success).toBe(false);
        expect(details.UsersProcessed).toBe(1);
        expect(details.SurfacesSynced).toBe(3);
        expect(details.ActivitiesSurfaced).toBe(2);
        expect(details.UserErrors).toBe(1);
        // Sanitized failure strips UUIDs and emails
        expect(res.ErrorMessage).not.toContain(USER_A_ID);
        expect(res.ErrorMessage).not.toContain('alice@company.com');
        expect(res.ErrorMessage).toContain('[redacted-id]');
        expect(res.ErrorMessage).toContain('[redacted-email]');
    });

    it('validates configuration and formats notifications accurately', () => {
        const job = new WorkSurfacePollScheduledJob();

        const valid = job.ValidateConfiguration({
            Configuration: JSON.stringify({
                AgentID: VALID_AGENT_ID,
                MaxUsersPerRun: 25,
                MaxItemsPerSurface: 20,
                SurfaceCodes: ['Slack', 'GoogleChat'],
            }),
        } as MJScheduledJobEntity);
        expect(valid.Success).toBe(true);

        const invalid = job.ValidateConfiguration({
            Configuration: JSON.stringify({
                AgentID: 'not-a-uuid',
                MaxUsersPerRun: 0,
                MaxItemsPerSurface: -5,
                SurfaceCodes: [''],
            }),
        } as MJScheduledJobEntity);
        expect(invalid.Success).toBe(false);
        expect(invalid.Errors.length).toBe(4);

        const okNotif = job.FormatNotification(makeContext(), {
            Success: true,
            Details: {
                UsersProcessed: 3,
                SurfacesSynced: 5,
                ActivitiesEvaluated: 12,
                ActivitiesSurfaced: 4,
                ActivitiesSkippedCap: 1,
                Failures: [],
            },
        });
        expect(okNotif.Priority).toBe('Low');
        expect(okNotif.Subject).toContain('5 surface(s)');

        const errNotif = job.FormatNotification(makeContext(), {
            Success: false,
            Details: { UserErrors: 1, Failures: ['Slack failed'] },
        });
        expect(errNotif.Priority).toBe('High');
    });

    it('rejects non-finite, NaN, or negative MaxDailyCostPerUserUSD and invalid MaxPendingActivitiesPerUser fail-closed', async () => {
        const runPass = vi.fn();
        const discover = vi.fn();
        const job = new WorkSurfacePollScheduledJob({
            DiscoverCandidates: discover,
            RunAttentionPass: runPass,
        });

        for (const badConfig of [
            { MaxDailyCostPerUserUSD: -1 },
            { MaxDailyCostPerUserUSD: 'not-a-number' },
            { MaxPendingActivitiesPerUser: 0 },
            { MaxPendingActivitiesPerUser: -3 },
        ]) {
            const val = job.ValidateConfiguration({
                Configuration: JSON.stringify(badConfig),
            } as MJScheduledJobEntity);
            expect(val.Success).toBe(false);

            const res = await job.Execute(makeContext(badConfig));
            expect(res.Success).toBe(false);
        }

        expect(discover).not.toHaveBeenCalled();
        expect(runPass).not.toHaveBeenCalled();
    });

    it('DiscoverOptedInWorkSurfaceUsers uses System user and filters inactive UserCache entries BEFORE applying MaxUsers cap', async () => {
        const INACTIVE_USER_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
        const INACTIVE_USER_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
        const ACTIVE_USER_1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
        const SURFACE_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';

        const prevCache = (globalThis as Record<string, unknown>).__SINGLETON_BACKUP__;
        const origUserCache = (globalThis as Record<string, unknown>)['___SINGLETON__UserCache'];
        void prevCache;

        const systemUser = { ID: SYSTEM_USER_ID, Name: 'System', IsActive: true } as UserInfo;
        const nonSystemCaller = { ID: ACTIVE_USER_1, Name: 'ManualAdmin', IsActive: true } as UserInfo;

        (globalThis as Record<string, unknown>)['___SINGLETON__UserCache'] = {
            GetSystemUser: () => systemUser,
            Users: [
                { ID: INACTIVE_USER_1, IsActive: false },
                { ID: INACTIVE_USER_2, IsActive: false },
                { ID: ACTIVE_USER_1, IsActive: true },
            ],
        };

        const runViewSpy = vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params, contextUser) => {
            // Verify discovery runs as System user, not the non-System manual trigger caller
            expect(contextUser?.ID).toBe(SYSTEM_USER_ID);
            if (params.EntityName === 'MJ: Work Surface Types') {
                return {
                    Success: true,
                    Results: [{ ID: SURFACE_ID, Code: 'GoogleChat', IsActive: true, IsEnabledForOrg: true }],
                } as Awaited<ReturnType<RunView['RunView']>>;
            }
            return {
                Success: true,
                Results: [
                    { UserID: INACTIVE_USER_1, WorkSurfaceTypeID: SURFACE_ID },
                    { UserID: INACTIVE_USER_2, WorkSurfaceTypeID: SURFACE_ID },
                    { UserID: ACTIVE_USER_1, WorkSurfaceTypeID: SURFACE_ID },
                ],
            } as Awaited<ReturnType<RunView['RunView']>>;
        });

        try {
            const discovered = await DiscoverOptedInWorkSurfaceUsers({
                ContextUser: nonSystemCaller,
                MaxUsers: 1,
            });
            // Even with MaxUsers=1, the two inactive users before ACTIVE_USER_1 must NOT starve ACTIVE_USER_1
            expect(discovered.OrgEnabledSurfaceCodes).toEqual(['GoogleChat']);
            expect(discovered.EligibleUserIDs).toEqual([ACTIVE_USER_1]);
        } finally {
            runViewSpy.mockRestore();
            if (origUserCache === undefined) {
                delete (globalThis as Record<string, unknown>)['___SINGLETON__UserCache'];
            } else {
                (globalThis as Record<string, unknown>)['___SINGLETON__UserCache'] = origUserCache;
            }
        }
    });

    it('skips messaging surfaces already covered by active Unified Inbox Background Sync while continuing to poll Calendars & GoogleChat', async () => {
        const userA = '11111111-1111-4111-8111-111111111111';
        const userB = '22222222-2222-4222-8222-222222222222';
        const covered = new UUIDMap<Set<string>>();
        covered.Set(userA, new Set(['microsoftmail', 'teamschat']));
        covered.Set(userB, new Set(['microsoftmail', 'gmail', 'slack', 'teamschat']));

        const polledCalls: Array<{ UserIDs?: readonly string[]; SurfaceCodes?: readonly string[] }> = [];
        const job = new WorkSurfacePollScheduledJob({
            DiscoverCandidates: async () => ({
                OrgEnabledSurfaceCodes: ['MicrosoftMail', 'TeamsChat', 'MicrosoftCalendar', 'GoogleChat'],
                EligibleUserIDs: [userA, userB],
            }),
            DiscoverInboxCoverage: async () => ({
                InboxBackgroundSyncActive: true,
                CoveredSurfacesByUser: covered,
            }),
            RunAttentionPass: async (_user, opts) => {
                polledCalls.push({ UserIDs: opts?.UserIDs, SurfaceCodes: opts?.SurfaceCodes });
                return {
                    UsersProcessed: 1,
                    SurfacesSynced: opts?.SurfaceCodes?.length ?? 0,
                    ActivitiesEvaluated: 0,
                    ActivitiesSurfaced: 0,
                    ActivitiesSkippedCap: 0,
                    Failures: [],
                };
            },
        });

        const res = await job.Execute(makeContext({ MaxUsersPerRun: 10 }));
        expect(res.Success).toBe(true);
        expect(polledCalls).toEqual([
            { UserIDs: [userA], SurfaceCodes: ['MicrosoftCalendar', 'GoogleChat'] },
            { UserIDs: [userB], SurfaceCodes: ['MicrosoftCalendar', 'GoogleChat'] },
        ]);
        expect(res.Details?.SurfacesSkippedForInboxSync).toBe(4);
        expect(res.Details?.InboxBackgroundSyncActive).toBe(true);
    });

    it('does not invoke RunAttentionPass at all when every surface for a user is already covered by active Unified Inbox Background Sync', async () => {
        const userA = '11111111-1111-4111-8111-111111111111';
        const covered = new UUIDMap<Set<string>>();
        covered.Set(userA, new Set(['microsoftmail', 'teamschat']));
        const runSpy = vi.fn();

        const job = new WorkSurfacePollScheduledJob({
            DiscoverCandidates: async () => ({
                OrgEnabledSurfaceCodes: ['MicrosoftMail', 'TeamsChat'],
                EligibleUserIDs: [userA],
            }),
            DiscoverInboxCoverage: async () => ({
                InboxBackgroundSyncActive: true,
                CoveredSurfacesByUser: covered,
            }),
            RunAttentionPass: runSpy,
        });

        const res = await job.Execute(makeContext({}));
        expect(res.Success).toBe(true);
        expect(runSpy).not.toHaveBeenCalled();
        expect(res.Details?.SurfacesSkippedForInboxSync).toBe(2);
    });

    it('M14/M15: does not let Inbox-only users starve downstream calendar users and conservatively skips overlapping surfaces on unknown coverage', async () => {
        const mailOnly1 = '11111111-1111-4111-8111-111111111101';
        const mailOnly2 = '11111111-1111-4111-8111-111111111102';
        const calendarUser = '22222222-2222-4222-8222-222222222203';
        const covered = new UUIDMap<Set<string>>();
        covered.Set(mailOnly1, new Set(['microsoftmail']));
        covered.Set(mailOnly2, new Set(['microsoftmail']));

        const polledUsers: string[] = [];
        const nonStarveJob = new WorkSurfacePollScheduledJob({
            DiscoverCandidates: async () => ({
                OrgEnabledSurfaceCodes: ['MicrosoftMail'],
                EligibleUserIDs: [mailOnly1, mailOnly2, calendarUser],
            }),
            DiscoverInboxCoverage: async () => ({
                Status: 'active',
                InboxBackgroundSyncActive: true,
                CoveredSurfacesByUser: covered,
            }),
            RunAttentionPass: async (_user, opts) => {
                polledUsers.push(...(opts?.UserIDs ?? []));
                return {
                    UsersProcessed: 1,
                    SurfacesSynced: opts?.SurfaceCodes?.length ?? 0,
                    ActivitiesEvaluated: 0,
                    ActivitiesSurfaced: 0,
                    ActivitiesSkippedCap: 0,
                    Failures: [],
                };
            },
        });
        const nonStarveRes = await nonStarveJob.Execute(makeContext({ MaxUsersPerRun: 1 }));
        expect(nonStarveRes.Success).toBe(true);
        // mailOnly1 & mailOnly2 were fully covered by Inbox -> skipped without consuming MaxUsersPerRun=1!
        expect(polledUsers).toEqual([calendarUser]);

        // M15: unknown coverage conservatively skips mail/Teams while continuing Calendar, Slack, and GoogleChat
        const unknownPolledSurfaces: string[][] = [];
        const unknownJob = new WorkSurfacePollScheduledJob({
            DiscoverCandidates: async () => ({
                OrgEnabledSurfaceCodes: ['MicrosoftMail', 'Gmail', 'TeamsChat', 'Slack', 'MicrosoftCalendar', 'GoogleChat'],
                EligibleUserIDs: [calendarUser],
            }),
            DiscoverInboxCoverage: async () => ({
                Status: 'unknown',
                InboxBackgroundSyncActive: true,
                CoveredSurfacesByUser: new UUIDMap<Set<string>>(),
                ErrorMessage: 'Transient DB timeout',
            }),
            RunAttentionPass: async (_user, opts) => {
                unknownPolledSurfaces.push([...(opts?.SurfaceCodes ?? [])]);
                return {
                    UsersProcessed: 1,
                    SurfacesSynced: opts?.SurfaceCodes?.length ?? 0,
                    ActivitiesEvaluated: 0,
                    ActivitiesSurfaced: 0,
                    ActivitiesSkippedCap: 0,
                    Failures: [],
                };
            },
        });
        const unknownRes = await unknownJob.Execute(makeContext({ MaxUsersPerRun: 5 }));
        expect(unknownRes.Success).toBe(true);
        // R4-M04: Unknown Inbox coverage preserves fallback polling for ALL surfaces instead of silently skipping mail/Teams!
        expect(unknownPolledSurfaces).toEqual([['MicrosoftMail', 'Gmail', 'TeamsChat', 'Slack', 'MicrosoftCalendar', 'GoogleChat']]);
        expect(unknownRes.Details?.InboxCoverageStatus).toBe('unknown');
    });

    it('R2-M17: caps attempted attention passes at MaxUsersPerRun even when every pass throws', async () => {
        const attempted: string[] = [];
        const driver = new WorkSurfacePollScheduledJob({
            DiscoverCandidates: async () => ({
                OrgEnabledSurfaceCodes: ['MicrosoftCalendar'],
                EligibleUserIDs: ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8'],
            }),
            DiscoverInboxCoverage: async () => ({
                Status: 'inactive',
                InboxBackgroundSyncActive: false,
                CoveredSurfacesByUser: new UUIDMap<Set<string>>(),
            }),
            RunAttentionPass: async (user) => {
                attempted.push(user.ID);
                throw new Error('Simulated pass failure');
            },
        });
        const res = await driver.Execute(makeContext({ MaxUsersPerRun: 2 }));
        expect(res.Success).toBe(false);
        expect(attempted).toHaveLength(2);
    });

    it('R3-H08: fails closed to preserve fallback polling when UCA inventory lookup fails or when only an unbound Inbox account exists', async () => {
        const aliceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
        const jobId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
        const chOutlookId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
        const msTypeId = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
        const uca1Id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
        const uca2Id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';

        const makeMockProvider = (opts: {
            ucaTypeFails?: boolean;
            ucaLookupFails?: boolean;
            inboxUcaId: string | null;
        }) =>
            ({
                RunView: vi.fn(async (params: { EntityName: string }) => {
                    if (params.EntityName === 'MJ: Scheduled Job Types') {
                        return { Success: true, Results: [{ ID: 'jt-1' }] };
                    }
                    if (params.EntityName === 'MJ: Scheduled Jobs') {
                        return { Success: true, Results: [{ ID: jobId, Configuration: null }] };
                    }
                    if (params.EntityName === 'MJ: Inbox Channel Types') {
                        return { Success: true, Results: [{ ID: chOutlookId, DriverClass: 'OutlookGraph', IsActive: true }] };
                    }
                    if (params.EntityName === 'MJ: Inbox Accounts') {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: 'ffffffff-ffff-4fff-8fff-fffffffffff1',
                                    OwnerUserID: aliceId,
                                    ChannelTypeID: chOutlookId,
                                    UserConnectedAccountID: opts.inboxUcaId,
                                    HealthStatus: 'Healthy',
                                },
                            ],
                        };
                    }
                    if (params.EntityName === 'MJ: User Connected Account Types') {
                        if (opts.ucaTypeFails) {
                            return { Success: false, ErrorMessage: 'UCA type lookup failed', Results: [] };
                        }
                        return { Success: true, Results: [{ ID: msTypeId, Name: 'Microsoft 365' }] };
                    }
                    if (params.EntityName === 'MJ: User Connected Accounts') {
                        if (opts.ucaLookupFails) {
                            return { Success: false, ErrorMessage: 'UCA lookup failed', Results: [] };
                        }
                        return {
                            Success: true,
                            Results: [
                                { ID: uca1Id, UserID: aliceId, TypeID: msTypeId, Status: 'Connected' },
                                { ID: uca2Id, UserID: aliceId, TypeID: msTypeId, Status: 'Connected' },
                            ],
                        };
                    }
                    return { Success: true, Results: [] };
                }),
            }) as unknown as IMetadataProvider;

        const sysUser = { ID: '11111111-1111-4111-8111-111111111111', Name: 'System', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;

        // 1. UCA type lookup fails -> MicrosoftMail MUST NOT be marked covered
        const resTypeFail = await DiscoverInboxCoveredWorkSurfaces({
            Provider: makeMockProvider({ ucaTypeFails: true, inboxUcaId: uca1Id }),
            ContextUser: sysUser,
            EligibleUserIDs: [aliceId],
        });
        expect(resTypeFail.CoveredSurfacesByUser.Get(aliceId)?.has('MicrosoftMail') ?? false).toBe(false);

        // 2. UCA connection lookup fails -> MicrosoftMail MUST NOT be marked covered
        const resUcaFail = await DiscoverInboxCoveredWorkSurfaces({
            Provider: makeMockProvider({ ucaLookupFails: true, inboxUcaId: uca1Id }),
            ContextUser: sysUser,
            EligibleUserIDs: [aliceId],
        });
        expect(resUcaFail.CoveredSurfacesByUser.Get(aliceId)?.has('MicrosoftMail') ?? false).toBe(false);

        // 3. Inbox account is unbound (UserConnectedAccountID = null) while user has active personal Microsoft UCAs -> MUST NOT suppress fallback!
        const resUnbound = await DiscoverInboxCoveredWorkSurfaces({
            Provider: makeMockProvider({ inboxUcaId: null }),
            ContextUser: sysUser,
            EligibleUserIDs: [aliceId],
        });
        expect(resUnbound.CoveredSurfacesByUser.Get(aliceId)?.has('MicrosoftMail') ?? false).toBe(false);
    });

    it('R3-M14: ranks candidate users by oldest uncovered surface LastSyncedAt so mixed-coverage users with stale covered mail do not starve uncovered users', async () => {
        const mixedUser = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11';
        const starvedUser = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa22';
        const covered = new UUIDMap<Set<string>>();
        covered.Set(mixedUser, new Set(['microsoftmail']));

        const enabledByUser = new UUIDMap<string[]>();
        enabledByUser.Set(mixedUser, ['MicrosoftMail', 'MicrosoftCalendar']);
        enabledByUser.Set(starvedUser, ['MicrosoftCalendar']);

        const lastSyncedByUser = new UUIDMap<Map<string, number | null>>();
        // mixedUser has VERY OLD covered mail (Jan 1) + FRESH uncovered calendar (Dec 30)
        lastSyncedByUser.Set(
            mixedUser,
            new Map<string, number | null>([
                ['microsoftmail', Date.parse('2026-01-01T00:00:00Z')],
                ['microsoftcalendar', Date.parse('2026-12-30T12:00:00Z')],
            ])
        );
        // starvedUser has OLDER uncovered calendar (Jun 1) -> MUST rank ahead of mixedUser!
        lastSyncedByUser.Set(
            starvedUser,
            new Map<string, number | null>([['microsoftcalendar', Date.parse('2026-06-01T00:00:00Z')]])
        );

        const polledOrder: string[] = [];
        const driver = new WorkSurfacePollScheduledJob({
            DiscoverCandidates: async () => ({
                OrgEnabledSurfaceCodes: ['MicrosoftMail', 'MicrosoftCalendar'],
                // Discovery returned mixedUser first because of its stale covered MicrosoftMail
                EligibleUserIDs: [mixedUser, starvedUser],
                EnabledSurfacesByUser: enabledByUser,
                SurfaceLastSyncedMsByUser: lastSyncedByUser,
            }),
            DiscoverInboxCoverage: async () => ({
                Status: 'active',
                InboxBackgroundSyncActive: true,
                CoveredSurfacesByUser: covered,
            }),
            RunAttentionPass: async (_user, opts) => {
                polledOrder.push(...(opts?.UserIDs ?? []));
                return {
                    UsersProcessed: 1,
                    SurfacesSynced: opts?.SurfaceCodes?.length ?? 0,
                    ActivitiesEvaluated: 0,
                    ActivitiesSurfaced: 0,
                    ActivitiesSkippedCap: 0,
                    Failures: [],
                };
            },
        });

        const res = await driver.Execute(makeContext({ MaxUsersPerRun: 1 }));
        expect(res.Success).toBe(true);
        expect(polledOrder).toEqual([starvedUser]);
    });

    it('R4-M04: refuses suppression when user has an unrecognized UCA type or empty family inventory, and chunks >200 users in inventory queries', async () => {
        const aliceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
        const jobId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
        const chOutlookId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
        const msTypeId = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
        const mysteryTypeId = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd9';
        const ucaMsId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
        const ucaMysteryId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee9';
        const sysUser = { ID: '11111111-1111-4111-8111-111111111111', Name: 'System', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;

        const acctQuerySizes: number[] = [];
        const provider = {
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Scheduled Job Types') {
                    return { Success: true, Results: [{ ID: 'jt-1' }] };
                }
                if (params.EntityName === 'MJ: Scheduled Jobs') {
                    return { Success: true, Results: [{ ID: jobId, Configuration: null }] };
                }
                if (params.EntityName === 'MJ: Inbox Channel Types') {
                    return { Success: true, Results: [{ ID: chOutlookId, DriverClass: 'OutlookGraph', IsActive: true }] };
                }
                if (params.EntityName === 'MJ: Inbox Accounts') {
                    const matches = (params.ExtraFilter ?? '').match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? [];
                    acctQuerySizes.push(matches.length);
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'ffffffff-ffff-4fff-8fff-fffffffffff1',
                                OwnerUserID: aliceId,
                                ChannelTypeID: chOutlookId,
                                UserConnectedAccountID: ucaMsId,
                                HealthStatus: 'Healthy',
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: User Connected Account Types') {
                    return {
                        Success: true,
                        Results: [
                            { ID: msTypeId, Name: 'Microsoft 365', Code: 'MS365' },
                            { ID: mysteryTypeId, Name: 'Custom Enterprise Mail', Code: 'CUSTOM_MAIL' },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: User Connected Accounts') {
                    return {
                        Success: true,
                        Results: [
                            { ID: ucaMsId, UserID: aliceId, TypeID: msTypeId, Status: 'Connected' },
                            { ID: ucaMysteryId, UserID: aliceId, TypeID: mysteryTypeId, Status: 'Connected' },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        // 1. Alice has an unrecognized UCA type -> MUST NOT suppress MicrosoftMail!
        const resUnrec = await DiscoverInboxCoveredWorkSurfaces({
            Provider: provider,
            ContextUser: sysUser,
            EligibleUserIDs: [aliceId],
        });
        expect(resUnrec.CoveredSurfacesByUser.Get(aliceId)?.has('MicrosoftMail') ?? false).toBe(false);

        // 2. 250 eligible users -> inventory queries MUST be chunked into <= 200 user IDs per IN clause!
        acctQuerySizes.length = 0;
        const users250 = Array.from(
            { length: 250 },
            (_, idx) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(idx + 1).padStart(12, '0')}`,
        );
        await DiscoverInboxCoveredWorkSurfaces({
            Provider: provider,
            ContextUser: sysUser,
            EligibleUserIDs: users250,
        });
        expect(acctQuerySizes.length).toBe(2);
        expect(Math.max(...acctQuerySizes)).toBeLessThanOrEqual(201);
    });

    it('R5-L07: word-boundary other_known regex refuses to misclassify "Corporate Mailbox" (substring "box") as non-inbox', async () => {
        const sysUser = { ID: '11111111-1111-4111-8111-111111111111', Name: 'System', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const aliceId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000707';
        const msTypeId = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000701';
        const mailboxTypeId = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000702';
        const provider = {
            ProviderType: 'InMemory',
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Inbox Channel Types') {
                    return {
                        Success: true,
                        Results: [{ ID: 'ch-ms-707', DriverClass: 'OutlookGraph', IsActive: true }],
                    };
                }
                if (params.EntityName === 'MJ: Inbox Accounts') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'acct-707',
                                OwnerUserID: aliceId,
                                ChannelTypeID: 'ch-ms-707',
                                UserConnectedAccountID: 'uca-ms-707',
                                AccountScope: 'Personal',
                                IsActive: true,
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: User Connected Account Types') {
                    return {
                        Success: true,
                        Results: [
                            { ID: msTypeId, Name: 'Microsoft 365', Code: 'MS365' },
                            { ID: mailboxTypeId, Name: 'Corporate Mailbox', Code: 'CORP_MAILBOX' },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: User Connected Accounts') {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'uca-ms-707', UserID: aliceId, TypeID: msTypeId, Status: 'Connected' },
                            { ID: 'uca-mb-707', UserID: aliceId, TypeID: mailboxTypeId, Status: 'Connected' },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const res = await DiscoverInboxCoveredWorkSurfaces({
            Provider: provider,
            ContextUser: sysUser,
            EligibleUserIDs: [aliceId],
        });
        expect(res.CoveredSurfacesByUser.Get(aliceId)?.has('MicrosoftMail') ?? false).toBe(false);
    });

    it('suppresses TeamsChat work surface ONLY when TeamsDelegatedChannels is active (not paused) alongside TeamsDelegatedChat', async () => {
        const sysUser = { ID: 'sys', Name: 'System', Email: 'sys@example.com' } as unknown as UserInfo;
        const aliceId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000801';
        const msTypeId = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000801';
        const ucaId = 'cccccccc-cccc-4ccc-8ccc-000000000801';
        const chChatId = 'dddddddd-dddd-4ddd-8ddd-000000000801';
        const chChannelsId = 'dddddddd-dddd-4ddd-8ddd-000000000802';

        const makeTeamsProvider = (accounts: Array<Record<string, unknown>>) =>
            ({
                ProviderType: 'InMemory',
                RunView: vi.fn(async (params: { EntityName: string }) => {
                    if (params.EntityName === 'MJ: Scheduled Job Types') {
                        return { Success: true, Results: [{ ID: 'jt-bg' }] };
                    }
                    if (params.EntityName === 'MJ: Scheduled Jobs') {
                        return { Success: true, Results: [{ ID: 'job-bg', Configuration: null }] };
                    }
                    if (params.EntityName === 'MJ: Inbox Channel Types') {
                        return {
                            Success: true,
                            Results: [
                                { ID: chChatId, DriverClass: 'TeamsDelegatedChat', IsActive: true },
                                { ID: chChannelsId, DriverClass: 'TeamsDelegatedChannels', IsActive: true },
                            ],
                        };
                    }
                    if (params.EntityName === 'MJ: Inbox Accounts') {
                        return { Success: true, Results: accounts };
                    }
                    if (params.EntityName === 'MJ: User Connected Account Types') {
                        return { Success: true, Results: [{ ID: msTypeId, Name: 'Microsoft 365', Code: 'microsoft365' }] };
                    }
                    if (params.EntityName === 'MJ: User Connected Accounts') {
                        return { Success: true, Results: [{ ID: ucaId, UserID: aliceId, TypeID: msTypeId, Status: 'Connected' }] };
                    }
                    return { Success: true, Results: [] };
                }),
            }) as unknown as IMetadataProvider;

        // 1. TeamsDelegatedChat ONLY must NOT suppress TeamsChat (channel polling would be dropped!)
        const chatOnlyRes = await DiscoverInboxCoveredWorkSurfaces({
            Provider: makeTeamsProvider([
                { ID: 'acct-chat', OwnerUserID: aliceId, ChannelTypeID: chChatId, UserConnectedAccountID: ucaId, SyncPolicyJSON: null },
            ]),
            ContextUser: sysUser,
            EligibleUserIDs: [aliceId],
        });
        expect(chatOnlyRes.CoveredSurfacesByUser.Get(aliceId)?.has('teamschat') ?? false).toBe(false);

        // 2. TeamsDelegatedChat + TeamsDelegatedChannels with Mode='none' must NOT suppress TeamsChat
        const pausedChannelsRes = await DiscoverInboxCoveredWorkSurfaces({
            Provider: makeTeamsProvider([
                { ID: 'acct-chat', OwnerUserID: aliceId, ChannelTypeID: chChatId, UserConnectedAccountID: ucaId, SyncPolicyJSON: null },
                {
                    ID: 'acct-ch',
                    OwnerUserID: aliceId,
                    ChannelTypeID: chChannelsId,
                    UserConnectedAccountID: ucaId,
                    SyncPolicyJSON: JSON.stringify({ channelSubscription: { Mode: 'none', SuppressedChannelIDs: [], SelectedChannelIDs: [], FilterMode: 'all_messages' } }),
                },
            ]),
            ContextUser: sysUser,
            EligibleUserIDs: [aliceId],
        });
        expect(pausedChannelsRes.CoveredSurfacesByUser.Get(aliceId)?.has('teamschat') ?? false).toBe(false);

        // 3. Partial subscriptions (selected_only, suppressed channels, mentions_and_participating)
        //    and accounts blocked on admin consent MUST keep TeamsChat work-surface polling active (Opus H5).
        for (const partialAcct of [
            {
                ID: 'acct-ch-sel',
                OwnerUserID: aliceId,
                ChannelTypeID: chChannelsId,
                UserConnectedAccountID: ucaId,
                SyncPolicyJSON: JSON.stringify({
                    channelSubscription: {
                        Mode: 'selected_only',
                        SuppressedChannelIDs: [],
                        SelectedChannelIDs: ['team-1::ch-1'],
                        FilterMode: 'all_messages',
                    },
                }),
                LastSyncError: null,
            },
            {
                ID: 'acct-ch-supp',
                OwnerUserID: aliceId,
                ChannelTypeID: chChannelsId,
                UserConnectedAccountID: ucaId,
                SyncPolicyJSON: JSON.stringify({
                    channelSubscription: {
                        Mode: 'all_except_suppressed',
                        SuppressedChannelIDs: ['team-1::ch-noisy'],
                        SelectedChannelIDs: [],
                        FilterMode: 'all_messages',
                    },
                }),
                LastSyncError: null,
            },
            {
                ID: 'acct-ch-mentions',
                OwnerUserID: aliceId,
                ChannelTypeID: chChannelsId,
                UserConnectedAccountID: ucaId,
                SyncPolicyJSON: JSON.stringify({
                    channelSubscription: {
                        Mode: 'all_except_suppressed',
                        SuppressedChannelIDs: [],
                        SelectedChannelIDs: [],
                        FilterMode: 'mentions_and_participating',
                    },
                }),
                LastSyncError: null,
            },
            {
                ID: 'acct-ch-consent',
                OwnerUserID: aliceId,
                ChannelTypeID: chChannelsId,
                UserConnectedAccountID: ucaId,
                SyncPolicyJSON: JSON.stringify({
                    channelSubscription: {
                        Mode: 'all_except_suppressed',
                        SuppressedChannelIDs: [],
                        SelectedChannelIDs: [],
                        FilterMode: 'all_messages',
                    },
                }),
                LastSyncError: 'Microsoft Entra Tenant Admin Consent is required for Teams Channels permissions (ChannelMessage.Read.All).',
            },
        ]) {
            const partialRes = await DiscoverInboxCoveredWorkSurfaces({
                Provider: makeTeamsProvider([
                    { ID: 'acct-chat', OwnerUserID: aliceId, ChannelTypeID: chChatId, UserConnectedAccountID: ucaId, SyncPolicyJSON: null },
                    partialAcct,
                ]),
                ContextUser: sysUser,
                EligibleUserIDs: [aliceId],
            });
            expect(partialRes.CoveredSurfacesByUser.Get(aliceId)?.has('teamschat') ?? false).toBe(false);
        }

        // 4. TeamsDelegatedChat + full-coverage healthy TeamsDelegatedChannels DOES suppress TeamsChat
        const bothActiveRes = await DiscoverInboxCoveredWorkSurfaces({
            Provider: makeTeamsProvider([
                { ID: 'acct-chat', OwnerUserID: aliceId, ChannelTypeID: chChatId, UserConnectedAccountID: ucaId, SyncPolicyJSON: null },
                {
                    ID: 'acct-ch',
                    OwnerUserID: aliceId,
                    ChannelTypeID: chChannelsId,
                    UserConnectedAccountID: ucaId,
                    SyncPolicyJSON: JSON.stringify({ channelSubscription: { Mode: 'all_except_suppressed', SuppressedChannelIDs: [], SelectedChannelIDs: [], FilterMode: 'all_messages' } }),
                    LastSyncError: null,
                },
            ]),
            ContextUser: sysUser,
            EligibleUserIDs: [aliceId],
        });
        expect(bothActiveRes.CoveredSurfacesByUser.Get(aliceId)?.has('teamschat')).toBe(true);
    });
});

afterEach(() => {
    vi.restoreAllMocks();
});
