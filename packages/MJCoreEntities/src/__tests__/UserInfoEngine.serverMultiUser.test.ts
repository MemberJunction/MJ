import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseEnginePropertyConfig, IMetadataProvider, ProviderType, UserInfo } from '@memberjunction/core';

interface LoadCallRecord {
    configs: Partial<BaseEnginePropertyConfig>[];
    provider: IMetadataProvider | undefined;
    forceRefresh: boolean | undefined;
    contextUser: UserInfo | undefined;
}

const loadCalls: LoadCallRecord[] = [];
const runViewsCalls: Array<{ params: Array<Record<string, unknown>>; user: UserInfo | undefined }> = [];
const runViewCalls: Array<{ params: Record<string, unknown>; user: UserInfo | undefined }> = [];
let mockRunViewsResponses: Array<{ Success: boolean; Results: unknown[]; ErrorMessage?: string }> = [
    { Success: true, Results: [] },
    { Success: true, Results: [] },
    { Success: true, Results: [] },
];
let mockRunViewResponse: { Success: boolean; Results: unknown[]; ErrorMessage?: string } = { Success: true, Results: [] };
let mockDefaultProviderType: ProviderType = 'Database';
let mockDefaultCurrentUser: { ID: string } | undefined = { ID: '00000000-0000-4000-8000-000000000001' };

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: object) => target,
        MJGlobal: { Instance: { GetGlobalObjectStore: () => ({}) } },
    };
});

vi.mock('@memberjunction/core', () => {
    return {
        BaseEngine: class MockBaseEngine {
            static getInstance<T>(): T {
                const ctor = this as unknown as { _testInstance?: T; new (): T };
                if (!ctor._testInstance) {
                    ctor._testInstance = new ctor();
                }
                return ctor._testInstance;
            }
            get ProviderToUse(): { ProviderType: ProviderType; CurrentUser: { ID: string } | undefined } {
                return {
                    ProviderType: mockDefaultProviderType,
                    CurrentUser: mockDefaultCurrentUser,
                };
            }
            protected emitPropertyChange(): void {}
            protected GetConfigData<E>(name: string): E[] {
                return ((this as unknown as Record<string, unknown>)[name] as E[]) ?? [];
            }
            async HandleIndividualBaseEntityEvent(): Promise<boolean> {
                return true;
            }
            async Load(
                configs: Partial<BaseEnginePropertyConfig>[],
                provider?: IMetadataProvider,
                forceRefresh?: boolean,
                contextUser?: UserInfo
            ): Promise<void> {
                loadCalls.push({ configs, provider, forceRefresh, contextUser });
            }
        },
        BaseEnginePropertyConfig: class {},
        IMetadataProvider: class {},
        LogStatus: vi.fn(),
        LogError: vi.fn(),
        RunView: {
            FromMetadataProvider: () => ({
                RunViews: async (params: Array<Record<string, unknown>>, user?: UserInfo) => {
                    runViewsCalls.push({ params, user });
                    return mockRunViewsResponses;
                },
                RunView: async (params: Record<string, unknown>, user?: UserInfo) => {
                    runViewCalls.push({ params, user });
                    return mockRunViewResponse;
                },
            }),
        },
        ApplicationInfo: class {},
        RegisterForStartup: () => () => {},
        UserInfo: class {},
    };
});

vi.mock('../generated/entity_subclasses', () => ({
    MJApplicationRoleEntity: class {},
    MJUserNotificationEntity: class {},
    MJUserNotificationTypeEntity: class {},
    MJWorkspaceEntity: class {},
    MJUserApplicationEntity: class {},
    MJUserFavoriteEntity: class {},
    MJUserRecordLogEntity: class {},
    MJUserSettingEntity: class {},
    MJUserNotificationPreferenceEntity: class {},
}));

import { UserInfoEngine } from '../engines/UserInfoEngine';

const USER_A = { ID: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' } as UserInfo;
const USER_B = { ID: 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB' } as UserInfo;

function createFreshEngine(): UserInfoEngine {
    const Ctor = UserInfoEngine as unknown as { new (): UserInfoEngine };
    return new Ctor();
}

describe('UserInfoEngine.Config — Server vs Client Multi-User Reload Behavior', () => {
    beforeEach(() => {
        loadCalls.length = 0;
        runViewsCalls.length = 0;
        runViewCalls.length = 0;
        mockRunViewsResponses = [
            { Success: true, Results: [] },
            { Success: true, Results: [] },
            { Success: true, Results: [] },
        ];
        mockRunViewResponse = { Success: true, Results: [] };
        mockDefaultProviderType = 'Database';
        mockDefaultCurrentUser = { ID: USER_A.ID };
    });

    it('does NOT forceRefresh or clobber _loadedForUserId across different users on a server Database provider', async () => {
        mockDefaultProviderType = 'Database';
        const engine = createFreshEngine();

        await engine.Config(false, USER_A);
        expect(loadCalls).toHaveLength(1);
        expect(loadCalls[0].forceRefresh).toBe(false);
        expect(loadCalls[0].configs.every(c => c.Filter === undefined)).toBe(true);

        // Sensitive per-user entities MUST NOT be registered as process-global BaseEnginePropertyConfig
        const loadedEntities = loadCalls[0].configs.map(c => c.EntityName);
        expect(loadedEntities).not.toContain('MJ: User Notifications');
        expect(loadedEntities).not.toContain('MJ: User Settings');
        expect(loadedEntities).not.toContain('MJ: User Notification Preferences');

        // Second request under USER_B must NOT trigger a full BypassCache reload
        await engine.Config(false, USER_B);
        expect(loadCalls).toHaveLength(2);
        expect(loadCalls[1].forceRefresh).toBe(false);
        expect(Reflect.get(engine, '_loadedForUserId')).toBe(USER_A.ID);
    });

    it('DOES forceRefresh and update _loadedForUserId when switching users on a client Network provider', async () => {
        mockDefaultProviderType = 'Network';
        const engine = createFreshEngine();

        await engine.Config(false, USER_A);
        expect(loadCalls).toHaveLength(1);
        expect(loadCalls[0].forceRefresh).toBe(false);
        expect(loadCalls[0].configs.find(c => c.PropertyName === '_userApplications')?.Filter).toBe(
            `UserID='${USER_A.ID}'`
        );

        // Same user with different UUID casing does NOT trigger a redundant forceRefresh
        const userALower = { ID: USER_A.ID.toLowerCase() } as UserInfo;
        await engine.Config(false, userALower);
        expect(loadCalls[1].forceRefresh).toBe(false);

        // Switching to USER_B on the client DOES forceRefresh and re-scopes the UserID filter
        await engine.Config(false, USER_B);
        expect(loadCalls[2].forceRefresh).toBe(true);
        expect(loadCalls[2].configs.find(c => c.PropertyName === '_userApplications')?.Filter).toBe(
            `UserID='${USER_B.ID}'`
        );
        expect(Reflect.get(engine, '_loadedForUserId')).toBe(USER_B.ID);
    });

    it('uses the explicit provider argument ProviderType when passed to Config()', async () => {
        mockDefaultProviderType = 'Database';
        const engine = createFreshEngine();
        const explicitNetworkProvider = {
            ProviderType: 'Network' as ProviderType,
            CurrentUser: USER_A,
        } as unknown as IMetadataProvider;

        await engine.Config(false, USER_A, explicitNetworkProvider);
        expect(loadCalls[0].configs.find(c => c.PropertyName === '_userApplications')?.Filter).toBe(
            `UserID='${USER_A.ID}'`
        );
    });

    it('refreshes client sensitive entities on real GraphQLDataProvider remote-invalidate event shape (top-level event.entityName)', async () => {
        mockDefaultProviderType = 'Network';
        mockDefaultCurrentUser = { ID: 'other-current-user' };
        mockRunViewsResponses = [
            { Success: true, Results: [{ ID: 'N1', UserID: USER_A.ID }] },
            { Success: true, Results: [{ ID: 'S1', UserID: USER_A.ID, Setting: 'theme', Value: 'light' }] },
            { Success: true, Results: [] },
        ];
        const engine = createFreshEngine();

        await engine.Config(false, USER_A);
        expect(Reflect.get(engine, '_userNotifications')).toHaveLength(1);

        // GraphQLDataProvider.dispatchCacheInvalidationEvent puts entityName at top level, NOT inside payload
        mockRunViewResponse = {
            Success: true,
            Results: [
                { ID: 'N1', UserID: USER_A.ID },
                { ID: 'N2', UserID: USER_A.ID },
            ],
        };
        const handler = (engine as unknown as {
            HandleIndividualBaseEntityEvent: (ev: Record<string, unknown>) => Promise<boolean>;
        }).HandleIndividualBaseEntityEvent.bind(engine);
        const handled = await handler({
            type: 'remote-invalidate',
            entityName: 'MJ: User Notifications',
            payload: { cacheKey: 'abc', action: 'saved' },
        });

        expect(handled).toBe(true);
        expect(runViewCalls).toHaveLength(1);
        expect(runViewCalls[0].params.EntityName).toBe('MJ: User Notifications');
        expect(runViewCalls[0].user).toBe(USER_A);
        expect(Reflect.get(engine, '_userNotifications')).toHaveLength(2);
    });

    it('does NOT pin _clientSensitiveLoadedForUserId on partial RunViews failure and clears prior arrays on user switch', async () => {
        mockDefaultProviderType = 'Network';
        mockRunViewsResponses = [
            { Success: true, Results: [{ ID: 'N-A', UserID: USER_A.ID }] },
            { Success: false, Results: [], ErrorMessage: 'transient error' },
            { Success: true, Results: [] },
        ];
        const engine = createFreshEngine();

        await engine.Config(false, USER_A);
        // Partial failure must NOT pin _clientSensitiveLoadedForUserId so the next Config() retries
        expect(Reflect.get(engine, '_clientSensitiveLoadedForUserId')).toBeNull();

        // Retry succeeds and pins USER_A
        mockRunViewsResponses = [
            { Success: true, Results: [{ ID: 'N-A', UserID: USER_A.ID }] },
            { Success: true, Results: [{ ID: 'S-A', UserID: USER_A.ID, Setting: 'k', Value: 'vA' }] },
            { Success: true, Results: [] },
        ];
        await engine.Config(false, USER_A);
        expect(runViewsCalls).toHaveLength(2);
        expect(Reflect.get(engine, '_clientSensitiveLoadedForUserId')).toBe(USER_A.ID);

        // Switching to USER_B with a failing notification fetch must clear USER_A's stale notifications
        mockRunViewsResponses = [
            { Success: false, Results: [], ErrorMessage: 'network error' },
            { Success: true, Results: [] },
            { Success: true, Results: [] },
        ];
        await engine.Config(false, USER_B);
        expect(Reflect.get(engine, '_userNotifications')).toEqual([]);
        expect(Reflect.get(engine, '_clientSensitiveLoadedForUserId')).toBeNull();
    });

    it('keys _pendingSettings by userId + settingKey so concurrent users never collide or leak', async () => {
        mockDefaultProviderType = 'Database';
        const engine = createFreshEngine();
        vi.spyOn(engine, 'SetSetting').mockResolvedValue(true);

        engine.SetSettingDebounced('theme', 'dark-A', USER_A);
        engine.SetSettingDebounced('theme', 'light-B', USER_B);

        expect(engine.PendingSettingsCount).toBe(2);
        expect(engine.GetSetting('theme', USER_A)).toBe('dark-A');
        expect(engine.GetSetting('theme', USER_B)).toBe('light-B');

        await engine.FlushPendingSettings();
        expect(engine.SetSetting).toHaveBeenCalledWith('theme', 'dark-A', USER_A);
        expect(engine.SetSetting).toHaveBeenCalledWith('theme', 'light-B', USER_B);
        expect(engine.PendingSettingsCount).toBe(0);
    });
});
