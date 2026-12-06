import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    type MJUserWorkSurfacePreferenceEntity,
    type MJWorkActivityEntity,
    type MJWorkSurfaceTypeEntity,
    OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_ACTIVITY_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
    WORK_SURFACE_TYPE_IDS,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { RunWorkActivityAttentionPass } from '../work-surfaces';

const SYSTEM_ID = '99999999-9999-4999-8999-999999999999';
const ALICE_ID = '22222222-2222-4222-8222-222222222222';
const ACCT_ID = '55555555-5555-4555-8555-555555555555';

function makeUser(id: string, email: string, type: UserInfo['Type'] = 'User'): UserInfo {
    return {
        ID: id,
        Email: email,
        Name: email.split('@')[0],
        Type: type,
        IsActive: true,
        UserRoles: [],
    } as UserInfo;
}

function makeSurfaceType(): MJWorkSurfaceTypeEntity {
    return {
        ID: WORK_SURFACE_TYPE_IDS.MICROSOFT_MAIL,
        Code: 'MicrosoftMail',
        Name: 'Microsoft 365 Mail',
        Category: 'Mail',
        ConnectedAccountProvider: 'Microsoft 365',
        DriverClass: 'MicrosoftMailSurface',
        SupportsChannelSelection: false,
        SupportsDirectMessages: false,
        SupportsPushNotifications: true,
        IsEnabledForOrg: true,
        DefaultDailyCostCapUSD: 1.0,
        IsActive: true,
    } as MJWorkSurfaceTypeEntity;
}

function makePreference(): MJUserWorkSurfacePreferenceEntity {
    return {
        ID: 'pref-1',
        UserID: ALICE_ID,
        WorkSurfaceTypeID: WORK_SURFACE_TYPE_IDS.MICROSOFT_MAIL,
        UserConnectedAccountID: ACCT_ID,
        IsEnabled: true,
        IncludeDirectMessages: false,
        SelectedChannelsJSON: null,
        ExclusionsJSON: null,
        DailyCostCapUSD: 1.0,
        DailySpendUSD: 0,
        DailySpendDate: null,
        SyncCursor: null,
        SubscriptionID: null,
        LastSyncedAt: null,
        LastError: null,
        Save: vi.fn(async () => true),
    } as MJUserWorkSurfacePreferenceEntity;
}

describe('Work Activity Attention Pass Live-Snapshot & Orphan Note Hardening (F10)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('re-reads live preference mid-loop and skips evaluation/posting after switch-off or exclusion narrowing', async () => {
        const alice = makeUser(ALICE_ID, 'alice@company.com');
        const sysUser = makeUser(SYSTEM_ID, 'system@company.com', 'Owner');
        vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([alice, sysUser]);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

        const surface = makeSurfaceType();
        const pref = makePreference();
        const act1 = {
            ID: 'act-1',
            OwnerUserID: ALICE_ID,
            WorkSurfaceTypeID: surface.ID,
            ActivityKind: 'Email',
            SubjectOrTitle: 'First item',
            Summary: 'First summary',
            OccurredAt: new Date('2026-12-05T10:30:00Z'),
            AttentionStatus: 'Pending',
            ParticipantsJSON: JSON.stringify([{ role: 'from', address: 'bob@company.com' }]),
            SensitivityLabel: null,
            ChannelOrFolderKey: null,
        } as unknown as MJWorkActivityEntity;
        const act2 = {
            ID: 'act-2',
            OwnerUserID: ALICE_ID,
            WorkSurfaceTypeID: surface.ID,
            ActivityKind: 'Email',
            SubjectOrTitle: 'Second item after switch-off',
            Summary: 'Second summary',
            OccurredAt: new Date('2026-12-05T10:31:00Z'),
            AttentionStatus: 'Pending',
            ParticipantsJSON: JSON.stringify([{ role: 'from', address: 'carol@company.com' }]),
            SensitivityLabel: null,
            ChannelOrFolderKey: null,
        } as unknown as MJWorkActivityEntity;

        let liveEnabled = true;
        const posterMock = vi.fn(async () => {
            liveEnabled = false;
            return 'detail-act-1';
        });
        const evaluatorMock = vi.fn(async (activity: MJWorkActivityEntity) => ({
            ShouldSurface: true,
            HomeThreadMessage: `Observed: ${activity.SubjectOrTitle}`,
            CostUSD: 0,
        }));

        const mockProvider = {
            Entities: [{ ID: 'ent-wa-1', Name: WORK_ACTIVITY_ENTITY_NAME }],
            RunView: vi.fn(async (params: { EntityName: string; ResultType?: string }) => {
                if (params.EntityName === WORK_SURFACE_TYPE_ENTITY_NAME) {
                    return { Success: true, Results: [surface] };
                }
                if (params.EntityName === USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME) {
                    if (params.ResultType === 'simple') {
                        return {
                            Success: true,
                            Results: [
                                {
                                    IsEnabled: liveEnabled,
                                    IncludeDirectMessages: false,
                                    SelectedChannelsJSON: null,
                                    ExclusionsJSON: null,
                                },
                            ],
                        };
                    }
                    return { Success: true, Results: [pref] };
                }
                if (params.EntityName === WORK_ACTIVITY_ENTITY_NAME) {
                    if (params.ResultType === 'count_only') {
                        return { Success: true, TotalRowCount: liveEnabled ? 1 : 0, Results: [] };
                    }
                    return { Success: true, Results: [act1, act2] };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async () => ({
                ID: 'act-1',
                OwnerUserID: ALICE_ID,
                AttentionStatus: 'Pending',
                Load: vi.fn(async () => true),
                Save: vi.fn(async () => true),
            })),
        } as unknown as IMetadataProvider;

        const pass = await RunWorkActivityAttentionPass(sysUser, {
            UserIDs: [ALICE_ID],
            Provider: mockProvider,
            AgentID: '77777777-7777-4777-8777-777777777777',
            Now: new Date('2026-12-05T11:00:00Z'),
            SyncOptions: {
                OAuthResolver: { ResolveForPreference: vi.fn(async () => null) },
            },
            Evaluator: { EvaluateActivity: evaluatorMock },
            HomeThreadPoster: { PostObservedAwarenessNote: posterMock },
        });

        expect(evaluatorMock).toHaveBeenCalledTimes(1);
        expect(posterMock).toHaveBeenCalledTimes(1);
        expect(pass.ActivitiesEvaluated).toBe(1);
        expect(pass.ActivitiesSurfaced).toBe(1);
    });

    it('deletes orphan observed Home Thread note immediately if WorkActivity was purged concurrently before status link', async () => {
        const alice = makeUser(ALICE_ID, 'alice@company.com');
        const sysUser = makeUser(SYSTEM_ID, 'system@company.com', 'Owner');
        vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([alice, sysUser]);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

        const surface = makeSurfaceType();
        const pref = makePreference();
        const act = {
            ID: 'act-purged-mid-post',
            OwnerUserID: ALICE_ID,
            WorkSurfaceTypeID: surface.ID,
            ActivityKind: 'Email',
            SubjectOrTitle: 'Concurrent purge test',
            Summary: 'Summary',
            OccurredAt: new Date('2026-12-05T10:30:00Z'),
            AttentionStatus: 'Pending',
            ParticipantsJSON: null,
            SensitivityLabel: null,
            ChannelOrFolderKey: null,
        } as unknown as MJWorkActivityEntity;

        const orphanDetailDelete = vi.fn(async () => true);
        const mockProvider = {
            Entities: [{ ID: 'ent-wa-1', Name: WORK_ACTIVITY_ENTITY_NAME }],
            RunView: vi.fn(async (params: { EntityName: string; ResultType?: string }) => {
                if (params.EntityName === WORK_SURFACE_TYPE_ENTITY_NAME) {
                    return { Success: true, Results: [surface] };
                }
                if (params.EntityName === USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME) {
                    return { Success: true, Results: [pref] };
                }
                if (params.EntityName === WORK_ACTIVITY_ENTITY_NAME) {
                    if (params.ResultType === 'count_only') {
                        return { Success: true, TotalRowCount: 1, Results: [] };
                    }
                    return { Success: true, Results: [act] };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === WORK_ACTIVITY_ENTITY_NAME) {
                    return {
                        Load: vi.fn(async () => false),
                        Save: vi.fn(async () => true),
                    };
                }
                if (entityName === 'MJ: Conversation Details') {
                    return {
                        ID: 'detail-orphan-1',
                        UserID: ALICE_ID,
                        SourceTypeID: OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
                        Load: vi.fn(async () => true),
                        Delete: orphanDetailDelete,
                    };
                }
                return { Load: vi.fn(async () => false) };
            }),
        } as unknown as IMetadataProvider;

        const pass = await RunWorkActivityAttentionPass(sysUser, {
            UserIDs: [ALICE_ID],
            Provider: mockProvider,
            AgentID: '77777777-7777-4777-8777-777777777777',
            Now: new Date('2026-12-05T11:00:00Z'),
            SyncOptions: {
                OAuthResolver: { ResolveForPreference: vi.fn(async () => null) },
            },
            Evaluator: {
                EvaluateActivity: vi.fn(async () => ({
                    ShouldSurface: true,
                    HomeThreadMessage: 'Note that must be cleaned up',
                    CostUSD: 0,
                })),
            },
            HomeThreadPoster: { PostObservedAwarenessNote: vi.fn(async () => 'detail-orphan-1') },
        });

        expect(orphanDetailDelete).toHaveBeenCalledTimes(1);
        expect(pass.ActivitiesSurfaced).toBe(0);
    });
});
