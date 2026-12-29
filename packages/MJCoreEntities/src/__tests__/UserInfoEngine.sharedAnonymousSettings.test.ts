import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Every anonymous magic-link visitor signs in as one shared Anonymous user, so a saved
 * `MJ: User Settings` row would be read back by every other visitor. In a browser session for
 * that user, settings are kept in memory only: set, read back and deleted without touching the
 * database.
 */

const ANONYMOUS_ID = '273910DF-28F1-45C1-A8F8-6E9AD8E5F008';

class FakeSetting {
    ID = '';
    UserID = '';
    Setting = '';
    Value = '';
    NewRecord = vi.fn();
    Save = vi.fn(async () => true);
    Delete = vi.fn(async () => true);
}

let mockProvider: { ProviderType: string; CurrentUser: { ID: string }; GetEntityObject: ReturnType<typeof vi.fn> };

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: unknown) => target,
        MJGlobal: { Instance: { GetGlobalObjectStore: () => ({}) } },
    };
});

vi.mock('@memberjunction/core', async () => {
    const { UUIDsEqual } = await import('@memberjunction/global');
    return {
        BaseEngine: class MockBaseEngine {
            static getInstance<T>(): T {
                const ctor = this as unknown as { _testInstance?: T; new (): T };
                if (!ctor._testInstance) {
                    ctor._testInstance = new ctor();
                }
                return ctor._testInstance;
            }
            async Load(): Promise<void> {}
            get ProviderToUse() {
                return mockProvider;
            }
            IsPropertyPermissionConstrained(): boolean {
                return false;
            }
            GetConfigData<E>(name: string): E[] {
                return (this as unknown as Record<string, E[]>)[name] ?? [];
            }
        },
        BaseEnginePropertyConfig: class {},
        IMetadataProvider: class {},
        IsSharedAnonymousUserID: (id: string | null | undefined) => UUIDsEqual(id, ANONYMOUS_ID),
        Metadata: class {},
        LogStatus: () => undefined,
        LogError: () => undefined,
        // The database holds no settings rows for the shared anonymous user (row-level security
        // gives it none), so every reload comes back empty.
        RunView: {
            FromMetadataProvider: () => ({
                RunView: async () => ({ Success: true, Results: [] }),
                RunViews: async (views: unknown[]) => views.map(() => ({ Success: true, Results: [] })),
            }),
        },
        ApplicationInfo: class {},
        RegisterForStartup: () => () => {},
        UserInfo: class {},
        PermissionConstrainedError: class extends Error {},
    };
});

vi.mock('../generated/entity_subclasses', () => ({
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

type EngineInternals = {
    _loadedForUserId: string | null;
    _userSettings: FakeSetting[];
    _sessionOnlySettings: FakeSetting[];
    HandleIndividualBaseEntityEvent(event: { type: string; entityName?: string }): Promise<boolean>;
    loadClientSensitiveEntities(md: unknown, userId: string, user: unknown, forceRefresh: boolean): Promise<void>;
};

function sessionFor(userId: string): { engine: UserInfoEngine; created: FakeSetting[] } {
    const created: FakeSetting[] = [];
    mockProvider = {
        ProviderType: 'Network',
        CurrentUser: { ID: userId },
        GetEntityObject: vi.fn(async () => {
            const s = new FakeSetting();
            created.push(s);
            return s;
        }),
    };
    const engine = UserInfoEngine.Instance;
    const internals = engine as unknown as EngineInternals;
    internals._loadedForUserId = userId;
    internals._userSettings = [];
    internals._sessionOnlySettings = [];
    return { engine, created };
}

describe('UserInfoEngine — settings for the shared anonymous user', () => {
    beforeEach(() => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    it('keeps a new setting in memory, readable for the session, and never saves it', async () => {
        const { engine, created } = sessionFor(ANONYMOUS_ID);

        await expect(engine.SetSetting('theme', 'dark')).resolves.toBe(true);
        await expect(engine.SetSetting('theme', 'light')).resolves.toBe(true);

        expect(engine.GetSetting('theme')).toBe('light');
        expect(created).toHaveLength(1);
        expect(created[0].Save).not.toHaveBeenCalled();
    });

    it('deletes a session-only setting without touching the database', async () => {
        const { engine, created } = sessionFor(ANONYMOUS_ID);
        await engine.SetSetting('theme', 'dark');

        await expect(engine.DeleteSetting('theme')).resolves.toBe(true);

        expect(engine.GetSetting('theme')).toBeUndefined();
        expect(created[0].Delete).not.toHaveBeenCalled();
    });

    it('keeps a session-only setting when another user\'s settings save triggers a reload', async () => {
        const { engine } = sessionFor(ANONYMOUS_ID);
        await engine.SetSetting('theme', 'dark');

        const internals = engine as unknown as EngineInternals;
        await internals.HandleIndividualBaseEntityEvent({ type: 'remote-invalidate', entityName: 'MJ: User Settings' });

        expect(engine.GetSetting('theme')).toBe('dark');
    });

    it('keeps a session-only setting across a forced reload of the engine', async () => {
        const { engine } = sessionFor(ANONYMOUS_ID);
        await engine.SetSetting('theme', 'dark');

        const internals = engine as unknown as EngineInternals;
        await internals.loadClientSensitiveEntities(mockProvider, ANONYMOUS_ID, mockProvider.CurrentUser, true);

        expect(engine.GetSetting('theme')).toBe('dark');
    });

    it('still saves settings for a named user', async () => {
        const { engine, created } = sessionFor('U0000000-0000-0000-0000-000000000001');

        await expect(engine.SetSetting('theme', 'dark')).resolves.toBe(true);

        expect(created[0].Save).toHaveBeenCalledTimes(1);
    });
});
