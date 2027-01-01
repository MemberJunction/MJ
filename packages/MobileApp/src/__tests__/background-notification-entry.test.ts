import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const events = vi.hoisted(() => [] as string[]);
const defineTaskMock = vi.hoisted(() =>
    vi.fn((taskName: string) => {
        events.push(`defineTask:${taskName}`);
    }),
);

vi.mock('expo-router/entry', () => {
    events.push('expo-router/entry');
    return {};
});

vi.mock('expo-task-manager', () => ({
    defineTask: defineTaskMock,
    isTaskDefined: vi.fn().mockReturnValue(false),
    isAvailableAsync: vi.fn().mockResolvedValue(true),
    isTaskRegisteredAsync: vi.fn().mockResolvedValue(false),
}));

vi.mock('expo-notifications', () => ({
    IosAuthorizationStatus: { NOT_DETERMINED: 0, DENIED: 1, AUTHORIZED: 2, PROVISIONAL: 3, EPHEMERAL: 4 },
    AndroidImportance: { LOW: 2, DEFAULT: 3, HIGH: 4 },
    setNotificationHandler: vi.fn(),
    setNotificationChannelAsync: vi.fn().mockResolvedValue(undefined),
    setBadgeCountAsync: vi.fn().mockResolvedValue(true),
    getPresentedNotificationsAsync: vi.fn().mockResolvedValue([]),
    dismissNotificationAsync: vi.fn().mockResolvedValue(undefined),
    registerTaskAsync: vi.fn().mockResolvedValue(null),
    getPermissionsAsync: vi.fn().mockResolvedValue({ granted: true }),
    requestPermissionsAsync: vi.fn().mockResolvedValue({ granted: true }),
    getExpoPushTokenAsync: vi.fn().mockResolvedValue({ data: null }),
    unregisterForNotificationsAsync: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('expo-constants', () => ({
    default: {
        deviceName: 'Pixel 9',
        expoConfig: { slug: 'mj-mobile' },
    },
}));

vi.mock('@/data/preferences', () => ({
    PrefsStorage: {
        getString: () => undefined,
        set: () => undefined,
    },
}));

describe('MobileApp custom entry point (N1 / P1-2 Android headless wake)', () => {
    it('defines MJ_BACKGROUND_NOTIFICATION_SYNC at global scope before expo-router/entry executes', async () => {
        const pkgPath = path.resolve(__dirname, '../../package.json');
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { main?: string };
        expect(pkg.main).toBe('index.ts');

        await import('../../index');

        expect(defineTaskMock).toHaveBeenCalledWith(
            'MJ_BACKGROUND_NOTIFICATION_SYNC',
            expect.any(Function),
        );
        expect(events).toEqual([
            'defineTask:MJ_BACKGROUND_NOTIFICATION_SYNC',
            'expo-router/entry',
        ]);
    });
});
