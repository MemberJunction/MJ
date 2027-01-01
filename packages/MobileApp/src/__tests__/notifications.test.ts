import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for the push-notification service and the token store beneath it.
 *
 * `expo-notifications` and MJ's `UserInfoEngine` are mocked; the mutable `state` drives permission,
 * token, and persistence outcomes so we can assert the graceful-degradation paths a simulator hits
 * as well as the multi-device merge rules.
 */
type UserOrNull = { ID: string } | null;

const state = vi.hoisted(() => ({
    perm: { granted: true, ios: { status: 2 } } as { granted: boolean; ios?: { status: number } },
    requestPerm: { granted: true } as { granted: boolean; ios?: { status: number } },
    token: 'ExponentPushToken[abc]' as string | null,
    tokenThrows: false,
    saveResult: true,
    currentUser: { ID: 'user-1' } as UserOrNull,
    /** Whether `MJ: User Push Devices` exists in server metadata (Slice 0B). */
    hasPushDevicesEntity: false,
    /** Saved `MJ: User Push Devices` mock records. */
    pushDevices: [] as Array<Record<string, unknown>>,
    /** What `UserInfoEngine.GetSetting` returns — i.e. what is already stored for this user. */
    storedValue: null as string | null,
    /** What `UserInfoEngine.SetSetting` was last asked to write. */
    lastSavedValue: null as string | null,
    /** Keys any code under test tried to DELETE — must stay empty; the UI role cannot delete. */
    deletedKeys: [] as string[],
}));

const notifMocks = vi.hoisted(() => ({
    setNotificationChannelAsync: vi.fn().mockResolvedValue(undefined),
    setBadgeCountAsync: vi.fn().mockResolvedValue(true),
    getPresentedNotificationsAsync: vi.fn().mockResolvedValue([]),
    dismissNotificationAsync: vi.fn().mockResolvedValue(undefined),
    registerTaskAsync: vi.fn().mockResolvedValue(null),
}));

const taskManagerMocks = vi.hoisted(() => ({
    defineTask: vi.fn(),
    isTaskDefined: vi.fn().mockReturnValue(false),
    isAvailableAsync: vi.fn().mockResolvedValue(true),
    isTaskRegisteredAsync: vi.fn().mockResolvedValue(false),
}));

vi.mock('expo-task-manager', () => ({
    defineTask: taskManagerMocks.defineTask,
    isTaskDefined: taskManagerMocks.isTaskDefined,
    isAvailableAsync: taskManagerMocks.isAvailableAsync,
    isTaskRegisteredAsync: taskManagerMocks.isTaskRegisteredAsync,
}));

vi.mock('expo-constants', () => ({
    default: {
        deviceName: "Amith's iPhone 16 Pro",
        expoConfig: {
            slug: 'mj-mobile',
            version: '6.3.0',
        },
    },
}));

vi.mock('@/data/preferences', () => {
    const store = new Map<string, string>();
    return {
        PrefsStorage: {
            getString: (k: string) => store.get(k),
            set: (k: string, v: string) => { store.set(k, v); },
        },
    };
});

vi.mock('expo-notifications', () => ({
    IosAuthorizationStatus: { NOT_DETERMINED: 0, DENIED: 1, AUTHORIZED: 2, PROVISIONAL: 3, EPHEMERAL: 4 },
    AndroidImportance: { LOW: 2, DEFAULT: 3, HIGH: 4 },
    setNotificationHandler: vi.fn(),
    setNotificationChannelAsync: notifMocks.setNotificationChannelAsync,
    setBadgeCountAsync: notifMocks.setBadgeCountAsync,
    getPresentedNotificationsAsync: notifMocks.getPresentedNotificationsAsync,
    dismissNotificationAsync: notifMocks.dismissNotificationAsync,
    registerTaskAsync: notifMocks.registerTaskAsync,
    getPermissionsAsync: () => Promise.resolve(state.perm),
    requestPermissionsAsync: () => Promise.resolve(state.requestPerm),
    getExpoPushTokenAsync: () =>
        state.tokenThrows ? Promise.reject(new Error('no APNs')) : Promise.resolve({ data: state.token }),
    unregisterForNotificationsAsync: () => Promise.resolve(),
}));

vi.mock('@memberjunction/core', () => {
    class FakePushDevice {
        ID = `dev-${state.pushDevices.length + 1}`;
        UserID = '';
        Platform = 'iOS';
        Provider = 'Expo';
        DeviceToken = '';
        InstallationID: string | null = null;
        AppSlug: string | null = null;
        IsActive = true;
        LastSeenAt = new Date();
        LastError: string | null = null;
        LatestResult = { CompleteMessage: 'push device save failed' };
        NewRecord(): void {}
        async Save(): Promise<boolean> {
            if (!state.saveResult) return false;
            const existingIdx = state.pushDevices.findIndex((d) => d.ID === this.ID);
            if (existingIdx >= 0) {
                state.pushDevices[existingIdx] = this as unknown as Record<string, unknown>;
            } else {
                state.pushDevices.push(this as unknown as Record<string, unknown>);
            }
            return true;
        }
    }
    class Metadata {
        get CurrentUser(): UserOrNull {
            return state.currentUser;
        }
        EntityByName(name: string) {
            if (name === 'MJ: User Push Devices' && state.hasPushDevicesEntity) {
                return { Name: name };
            }
            return undefined;
        }
        async GetEntityObject() {
            return new FakePushDevice();
        }
    }
    class RunView {
        async RunView(params: { EntityName: string; ExtraFilter?: string }) {
            if (params.EntityName === 'MJ: User Push Devices') {
                const matched = state.pushDevices.filter((d) => {
                    const inst = String(d.InstallationID ?? '');
                    return params.ExtraFilter ? params.ExtraFilter.includes(inst) : true;
                });
                return { Success: true, Results: matched };
            }
            return { Success: true, Results: [] };
        }
    }
    return { Metadata, RunView };
});

vi.mock('@memberjunction/core-entities', () => {
    const instance = {
        Config: async () => undefined,
        GetSetting: () => state.storedValue ?? undefined,
        SetSetting: async (_key: string, value: string) => {
            state.lastSavedValue = value;
            return state.saveResult;
        },
        DeleteSetting: async (key: string) => {
            state.deletedKeys.push(key);
            return true;
        },
    };
    return { UserInfoEngine: { Instance: instance } };
});

import {
    ANDROID_CHANNEL_DEFAULT,
    ANDROID_CHANNEL_HIGH,
    ANDROID_CHANNEL_LOW,
    EnsureAndroidNotificationChannels,
    GetExpoPushToken,
    HandleSilentNotificationSync,
    RegisterDeviceToken,
    RegisterForPushNotifications,
    RequestNotificationPermission,
    SetAppBadgeCount,
    SILENT_NOTIFICATION_SYNC_TYPE,
    UnregisterDeviceToken,
} from '@/data/services/notifications';
import {
    BACKGROUND_NOTIFICATION_SYNC_TASK,
    ExtractSilentSyncDataFromBackgroundTaskPayload,
    HandleBackgroundNotificationTaskPayload,
    RegisterBackgroundNotificationSyncTask,
    ResetBackgroundNotificationSyncRegistrationForTests,
} from '@/data/services/background-notification-task';
import { ParsePushTokenMap } from '@/data/services/push-token-store';

beforeEach(() => {
    state.perm = { granted: true, ios: { status: 2 } };
    state.requestPerm = { granted: true };
    state.token = 'ExponentPushToken[abc]';
    state.tokenThrows = false;
    state.saveResult = true;
    state.currentUser = { ID: 'user-1' };
    state.hasPushDevicesEntity = false;
    state.pushDevices = [];
    state.storedValue = null;
    state.lastSavedValue = null;
    state.deletedKeys = [];
});

/** Reads the map the code under test last wrote. */
function savedMap(): Record<string, { token: string }> {
    expect(state.lastSavedValue).not.toBeNull();
    return JSON.parse(state.lastSavedValue as string) as Record<string, { token: string }>;
}

describe('RequestNotificationPermission', () => {
    it('is true when already granted (no re-prompt)', async () => {
        expect(await RequestNotificationPermission()).toBe(true);
    });

    it('prompts and honors the request result when undecided', async () => {
        state.perm = { granted: false, ios: { status: 0 } };
        state.requestPerm = { granted: true };
        expect(await RequestNotificationPermission()).toBe(true);
    });

    it('treats iOS provisional authorization as granted', async () => {
        state.perm = { granted: false, ios: { status: 3 } };
        expect(await RequestNotificationPermission()).toBe(true);
    });

    it('is false when denied both times', async () => {
        state.perm = { granted: false, ios: { status: 1 } };
        state.requestPerm = { granted: false, ios: { status: 1 } };
        expect(await RequestNotificationPermission()).toBe(false);
    });
});

describe('GetExpoPushToken', () => {
    it('returns the token data when available', async () => {
        expect(await GetExpoPushToken()).toBe('ExponentPushToken[abc]');
    });

    it('returns null (no throw) when the token cannot be minted', async () => {
        state.tokenThrows = true;
        expect(await GetExpoPushToken()).toBeNull();
    });
});

describe('ParsePushTokenMap', () => {
    it('drops entries that are not well-formed registrations', () => {
        // The stored value is user-writable JSON, so "it parsed" is not the same as "it is a map of
        // registrations". Asserting the shape is what keeps a bad entry out of the type.
        const raw = JSON.stringify({
            good: { token: 't', platform: 'ios', updatedAt: 'x' },
            bad: { token: 42 },
            alsoBad: 'not-an-object',
        });
        expect(Object.keys(ParsePushTokenMap(raw, 'this-device'))).toEqual(['good']);
    });

    it('returns an empty map for an array, rather than one keyed "0", "1"', () => {
        expect(ParsePushTokenMap(JSON.stringify([{ token: 't', platform: 'ios', updatedAt: 'x' }]), 'd')).toEqual({});
    });

    it('returns an empty map for malformed JSON', () => {
        expect(ParsePushTokenMap('{not json', 'd')).toEqual({});
        expect(ParsePushTokenMap(null, 'd')).toEqual({});
    });
});

describe('RegisterDeviceToken', () => {
    it("persists the token under this device's slot", async () => {
        expect(await RegisterDeviceToken('tok-1')).toBe(true);
        const slots = Object.values(savedMap());
        expect(slots).toHaveLength(1);
        expect(slots[0].token).toBe('tok-1');
    });

    it('keeps other devices when a second one registers', async () => {
        // The single-token shape this replaces meant signing in on a tablet silently stopped the
        // phone receiving notifications, with nothing to indicate why.
        state.storedValue = JSON.stringify({
            'other-device': { token: 'tok-other', platform: 'android', updatedAt: '2026-01-01T00:00:00.000Z' },
        });
        expect(await RegisterDeviceToken('tok-mine')).toBe(true);
        expect(Object.values(savedMap()).map((t) => t.token).sort()).toEqual(['tok-mine', 'tok-other']);
    });

    it('migrates a legacy single-token value instead of discarding it', async () => {
        state.storedValue = JSON.stringify({ token: 'legacy', platform: 'ios', updatedAt: 'x' });
        expect(await RegisterDeviceToken('tok-new')).toBe(true);
        // Same installation, so the legacy entry is replaced rather than duplicated.
        expect(Object.values(savedMap()).map((t) => t.token)).toEqual(['tok-new']);
    });

    it('reports failure when the setting could not be written', async () => {
        state.saveResult = false;
        expect(await RegisterDeviceToken('tok-1')).toBe(false);
    });

    it('no-ops (false) when there is no current user', async () => {
        state.currentUser = null;
        expect(await RegisterDeviceToken('tok-1')).toBe(false);
    });
});

describe('RegisterForPushNotifications', () => {
    it('reports not-granted when permission is denied', async () => {
        state.perm = { granted: false, ios: { status: 1 } };
        state.requestPerm = { granted: false, ios: { status: 1 } };
        const result = await RegisterForPushNotifications();
        expect(result).toMatchObject({ granted: false, token: null, persisted: false });
    });

    it('degrades gracefully when granted but no token (simulator)', async () => {
        state.tokenThrows = true;
        const result = await RegisterForPushNotifications();
        expect(result).toMatchObject({ granted: true, token: null, persisted: false });
        expect(result.reason).toMatch(/simulator|APNs/i);
    });

    it('persists the token on the happy path', async () => {
        const result = await RegisterForPushNotifications();
        expect(result).toMatchObject({ granted: true, token: 'ExponentPushToken[abc]', persisted: true });
    });
});

describe('UnregisterDeviceToken', () => {
    it('is a no-op (true) when there is no stored token', async () => {
        expect(await UnregisterDeviceToken()).toBe(true);
        expect(state.lastSavedValue).toBeNull();
    });

    it('empties the stored map rather than deleting the row', async () => {
        // The standard UI role has Update but deliberately NOT Delete on MJ: User Settings, so
        // removing the last device has to clear the value — deleting would fail for the very
        // people the setting belongs to. Registering first means the stored key is this device's,
        // which is the whole point: seeding a key the code never computes would make this pass
        // while removing nothing.
        await RegisterDeviceToken('tok-1');
        state.storedValue = state.lastSavedValue;
        state.lastSavedValue = null;

        expect(await UnregisterDeviceToken()).toBe(true);
        expect(savedMap()).toEqual({});
        expect(state.deletedKeys).toEqual([]);
    });

    it('leaves other devices registered when one unregisters', async () => {
        await RegisterDeviceToken('tok-mine');
        const mine = JSON.parse(state.lastSavedValue as string) as Record<string, unknown>;
        state.storedValue = JSON.stringify({
            ...mine,
            'other-device': { token: 'keep-me', platform: 'android', updatedAt: 'x' },
        });
        state.lastSavedValue = null;

        expect(await UnregisterDeviceToken()).toBe(true);
        const map = savedMap();
        expect(map['other-device'].token).toBe('keep-me');
        expect(Object.keys(map)).toHaveLength(1);
    });
});

describe('MJ: User Push Devices persistence (Slice 0B + 2B)', () => {
    beforeEach(() => {
        state.hasPushDevicesEntity = true;
    });

    it('creates an active MJ: User Push Devices row with Expo provider and normalized platform', async () => {
        expect(await RegisterDeviceToken('ExponentPushToken[new-device]')).toBe(true);
        expect(state.pushDevices).toHaveLength(1);
        expect(state.pushDevices[0]).toMatchObject({
            UserID: 'user-1',
            Platform: 'iOS',
            Provider: 'Expo',
            DeviceToken: 'ExponentPushToken[new-device]',
            AppSlug: 'mj-mobile',
            IsActive: true,
        });
        expect(state.lastSavedValue).toBeNull();
    });

    it('upserts the same installation row on token refresh instead of creating duplicates', async () => {
        expect(await RegisterDeviceToken('ExponentPushToken[v1]')).toBe(true);
        expect(await RegisterDeviceToken('ExponentPushToken[v2]')).toBe(true);
        expect(state.pushDevices).toHaveLength(1);
        expect(state.pushDevices[0].DeviceToken).toBe('ExponentPushToken[v2]');
        expect(state.pushDevices[0].IsActive).toBe(true);
    });

    it('soft-deactivates (IsActive=false) this device on UnregisterDeviceToken', async () => {
        expect(await RegisterDeviceToken('ExponentPushToken[active]')).toBe(true);
        expect(state.pushDevices[0].IsActive).toBe(true);

        expect(await UnregisterDeviceToken()).toBe(true);
        expect(state.pushDevices[0].IsActive).toBe(false);
    });

    it('stamps DeviceName, updates app badge count, and handles silent notification sync dismissal (PR 4)', async () => {
        notifMocks.setBadgeCountAsync.mockClear();
        notifMocks.dismissNotificationAsync.mockClear();
        expect(await RegisterDeviceToken('ExponentPushToken[named]')).toBe(true);
        expect(state.pushDevices[0].DeviceName).toBe("Amith's iPhone 16 Pro");

        await SetAppBadgeCount(5);
        expect(notifMocks.setBadgeCountAsync).toHaveBeenCalledWith(5);

        notifMocks.getPresentedNotificationsAsync.mockResolvedValueOnce([
            {
                request: {
                    identifier: 'os-req-1',
                    content: { data: { notificationId: '11111111-1111-4111-8111-111111111111' } },
                },
            },
            {
                request: {
                    identifier: 'os-req-2',
                    content: { data: { notificationId: '22222222-2222-4222-8222-222222222222' } },
                },
            },
        ]);

        const handled = await HandleSilentNotificationSync({
            type: SILENT_NOTIFICATION_SYNC_TYPE,
            clearNotificationId: '11111111-1111-4111-8111-111111111111',
            unreadCount: 1,
        });
        expect(handled).toBe(true);
        expect(notifMocks.setBadgeCountAsync).toHaveBeenLastCalledWith(1);
        expect(notifMocks.dismissNotificationAsync).toHaveBeenCalledTimes(1);
        expect(notifMocks.dismissNotificationAsync).toHaveBeenCalledWith('os-req-1');

        // Constants verified for Android channel registration
        expect([ANDROID_CHANNEL_HIGH, ANDROID_CHANNEL_DEFAULT, ANDROID_CHANNEL_LOW]).toEqual([
            'mj-high',
            'mj-default',
            'mj-low',
        ]);
        await EnsureAndroidNotificationChannels();
    });

    it('P2-1 & P1-2: dismisses coalesced clearNotificationIds arrays and handles Android/iOS background notification tasks', async () => {
        notifMocks.setBadgeCountAsync.mockClear();
        notifMocks.dismissNotificationAsync.mockClear();
        notifMocks.registerTaskAsync.mockClear();
        ResetBackgroundNotificationSyncRegistrationForTests();

        // Background task registration defines task with TaskManager and registers with expo-notifications
        const registered = await RegisterBackgroundNotificationSyncTask();
        expect(registered).toBe(true);
        expect(taskManagerMocks.defineTask).toHaveBeenCalledWith(
            BACKGROUND_NOTIFICATION_SYNC_TASK,
            expect.any(Function),
        );
        expect(notifMocks.registerTaskAsync).toHaveBeenCalledWith(BACKGROUND_NOTIFICATION_SYNC_TASK);

        // Android headless FCM dataString shape carrying multiple coalesced clearNotificationIds
        notifMocks.getPresentedNotificationsAsync.mockResolvedValueOnce([
            {
                request: {
                    identifier: 'os-1',
                    content: { data: { notificationId: '11111111-1111-4111-8111-111111111111' } },
                },
            },
            {
                request: {
                    identifier: 'os-2',
                    content: { data: { tag: 'mj-notif:22222222-2222-4222-8222-222222222222' } },
                },
            },
            {
                request: {
                    identifier: 'os-3',
                    content: { data: { notificationId: '33333333-3333-4333-8333-333333333333' } },
                },
            },
        ]);

        const handledAndroid = await HandleBackgroundNotificationTaskPayload({
            data: {
                notification: null,
                data: {
                    dataString: JSON.stringify({
                        type: SILENT_NOTIFICATION_SYNC_TYPE,
                        clearNotificationId: '22222222-2222-4222-8222-222222222222',
                        clearNotificationIds: [
                            '11111111-1111-4111-8111-111111111111',
                            '22222222-2222-4222-8222-222222222222',
                        ],
                        unreadCount: 1,
                    }),
                },
            },
        });
        expect(handledAndroid).toBe(true);
        expect(notifMocks.setBadgeCountAsync).toHaveBeenLastCalledWith(1);
        expect(notifMocks.dismissNotificationAsync).toHaveBeenCalledTimes(2);
        expect(notifMocks.dismissNotificationAsync).toHaveBeenCalledWith('os-1');
        expect(notifMocks.dismissNotificationAsync).toHaveBeenCalledWith('os-2');

        // iOS APNs userInfo body shape + ignoring NotificationResponse tap events
        expect(
            ExtractSilentSyncDataFromBackgroundTaskPayload({
                data: {
                    body: {
                        type: SILENT_NOTIFICATION_SYNC_TYPE,
                        clearNotificationIds: ['44444444-4444-4444-8444-444444444444'],
                        unreadCount: 0,
                    },
                },
            }),
        ).toEqual({
            type: SILENT_NOTIFICATION_SYNC_TYPE,
            clearNotificationIds: ['44444444-4444-4444-8444-444444444444'],
            unreadCount: 0,
        });
        expect(
            ExtractSilentSyncDataFromBackgroundTaskPayload({
                actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
                notification: { request: { identifier: 'tap-1' } },
            }),
        ).toBeNull();
    });
});
