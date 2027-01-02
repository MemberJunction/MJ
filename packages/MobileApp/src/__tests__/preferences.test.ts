import { describe, it, expect, beforeEach, vi } from 'vitest';

const userSettingsState = vi.hoisted(() => ({
    currentUser: null as { ID: string } | null,
    settings: new Map<string, string>(),
    setCalls: [] as Array<{ key: string; value: string }>,
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        Metadata: {
            get Provider() {
                return userSettingsState.currentUser
                    ? { CurrentUser: userSettingsState.currentUser }
                    : null;
            },
        },
    };
});

vi.mock('@memberjunction/conversations-runtime', () => ({
    DefaultAgentResolver: {
        SETTING_NAME: 'Conversations.DefaultAgentID',
        LEGACY_USER_SETTING_NAME: 'chat.defaultAgentId',
    },
}));

vi.mock('@memberjunction/core-entities', () => ({
    UserInfoEngine: {
        Instance: {
            Config: async () => undefined,
            GetSetting: (key: string) => userSettingsState.settings.get(key),
            SetSetting: async (key: string, value: string) => {
                userSettingsState.settings.set(key, value);
                userSettingsState.setCalls.push({ key, value });
                return true;
            },
        },
    },
}));

import type { UserInfo } from '@memberjunction/core';
import {
    PrefsStorage,
    PrefKeys,
    APPEARANCE_CYCLE,
    USER_SETTING_KEYS,
    ClearUserScopedPreferences,
    GetAppearance,
    SetAppearance,
    CycleAppearance,
    GetVoiceResponses,
    SetVoiceResponses,
    GetShowChatThreadSwitcher,
    SetShowChatThreadSwitcher,
    ShouldShowChatQuickThreadSwitcher,
    SetDefaultAgent,
    GetDefaultAgentId,
    GetDefaultAgentName,
    HydratePreferencesFromUserSettings,
    SyncPreferenceToUserSettings,
} from '@/data/preferences';

beforeEach(() => {
    PrefsStorage.clearAll();
    userSettingsState.currentUser = null;
    userSettingsState.settings.clear();
    userSettingsState.setCalls = [];
});

describe('preferences (MMKV cache + UserInfoEngine sync)', () => {
    describe('GetAppearance', () => {
        it('defaults to "system" when unset', () => {
            expect(GetAppearance()).toBe('system');
        });

        it('returns a persisted valid value', () => {
            PrefsStorage.set(PrefKeys.appearance, 'dark');
            expect(GetAppearance()).toBe('dark');
        });

        it('falls back to "system" for an invalid persisted value', () => {
            PrefsStorage.set(PrefKeys.appearance, 'chartreuse');
            expect(GetAppearance()).toBe('system');
        });
    });

    describe('CycleAppearance', () => {
        it('advances System -> Light -> Dark -> System and persists each step', () => {
            expect(GetAppearance()).toBe('system');
            expect(CycleAppearance()).toBe('light');
            expect(GetAppearance()).toBe('light');
            expect(CycleAppearance()).toBe('dark');
            expect(GetAppearance()).toBe('dark');
            expect(CycleAppearance()).toBe('system');
            expect(GetAppearance()).toBe('system');
        });

        it('follows the declared APPEARANCE_CYCLE order', () => {
            const seen: string[] = [GetAppearance()];
            for (let i = 0; i < APPEARANCE_CYCLE.length; i++) seen.push(CycleAppearance());
            expect(seen[0]).toBe(seen[seen.length - 1]);
            expect(new Set(seen)).toEqual(new Set(APPEARANCE_CYCLE));
        });
    });

    describe('default agent', () => {
        it('returns undefined for both id and name when unset', () => {
            expect(GetDefaultAgentId()).toBeUndefined();
            expect(GetDefaultAgentName()).toBeUndefined();
        });

        it('persists and reads back the default agent id + name', () => {
            SetDefaultAgent('agent-123', 'Sage');
            expect(GetDefaultAgentId()).toBe('agent-123');
            expect(GetDefaultAgentName()).toBe('Sage');
        });

        it('overwrites a previously set default agent', () => {
            SetDefaultAgent('agent-123', 'Sage');
            SetDefaultAgent('agent-456', 'Research');
            expect(GetDefaultAgentId()).toBe('agent-456');
            expect(GetDefaultAgentName()).toBe('Research');
        });
    });

    describe('UserInfoEngine (MJ: User Settings) sync', () => {
        it('syncs defaultAgentId, appearance, and voiceResponses to MJ: User Settings when signed in', async () => {
            userSettingsState.currentUser = { ID: 'user-sync-1' };

            SetDefaultAgent('agent-999', 'Analyst');
            SetAppearance('dark');
            SetVoiceResponses(true);

            // Allow fire-and-forget async UserInfoEngine writes to settle
            await Promise.resolve();
            await Promise.resolve();

            expect(userSettingsState.settings.get(USER_SETTING_KEYS.defaultAgentId)).toBe('agent-999');
            expect(userSettingsState.settings.get(USER_SETTING_KEYS.appearance)).toBe('dark');
            expect(userSettingsState.settings.get(USER_SETTING_KEYS.voiceResponses)).toBe('true');
            expect(GetVoiceResponses()).toBe(true);
        });

        it('hydrates local MMKV preferences from MJ: User Settings on boot', async () => {
            userSettingsState.currentUser = { ID: 'user-sync-2' };
            userSettingsState.settings.set(USER_SETTING_KEYS.defaultAgentId, 'agent-from-server');
            userSettingsState.settings.set(USER_SETTING_KEYS.appearance, 'dark');
            userSettingsState.settings.set(USER_SETTING_KEYS.voiceResponses, 'true');

            await HydratePreferencesFromUserSettings(undefined, (id) =>
                id === 'agent-from-server' ? 'Server Agent' : undefined,
            );

            expect(GetDefaultAgentId()).toBe('agent-from-server');
            expect(GetDefaultAgentName()).toBe('Server Agent');
            expect(GetAppearance()).toBe('dark');
            expect(GetVoiceResponses()).toBe(true);
        });

        it('returns false gracefully when signed out', async () => {
            expect(await SyncPreferenceToUserSettings(USER_SETTING_KEYS.appearance, 'dark')).toBe(false);
        });
    });

    describe('P1-3 cross-user preference isolation on sign-out / user switch', () => {
        it('does not leak User A default agent into User B session when User B has no server setting', async () => {
            SetDefaultAgent('agent-user-a', 'Restricted Agent A');
            SetAppearance('dark');
            SetVoiceResponses(true);

            // User B signs in with empty MJ: User Settings (exact 1-arg call from mj-provider.tsx):
            await HydratePreferencesFromUserSettings({ ID: 'user-b' } as UserInfo);

            expect(GetDefaultAgentId()).toBeUndefined();
            expect(GetDefaultAgentName()).toBeUndefined();
            expect(GetAppearance()).toBe('system');
            expect(GetVoiceResponses()).toBe(false);
        });

        it('hydrates defaultAgentName asynchronously and clears stale agent name if unresolved', async () => {
            SetDefaultAgent('agent-old', 'Old Agent');
            userSettingsState.settings.set(USER_SETTING_KEYS.defaultAgentId, 'agent-new');

            await HydratePreferencesFromUserSettings(
                { ID: 'user-c' } as UserInfo,
                async (id) => (id === 'agent-new' ? 'Async Resolved Agent' : undefined),
            );
            expect(GetDefaultAgentId()).toBe('agent-new');
            expect(GetDefaultAgentName()).toBe('Async Resolved Agent');

            // If a subsequent user has an ID whose name cannot be resolved, never retain prior name:
            userSettingsState.settings.set(USER_SETTING_KEYS.defaultAgentId, 'agent-unknown');
            await HydratePreferencesFromUserSettings({ ID: 'user-d' } as UserInfo, async () => undefined);
            expect(GetDefaultAgentId()).toBe('agent-unknown');
            expect(GetDefaultAgentName()).toBeUndefined();
        });

        it('ClearUserScopedPreferences wipes user prefs while preserving device-level prefs', () => {
            PrefsStorage.set(PrefKeys.pushNotifications, true);
            PrefsStorage.set(PrefKeys.faceIdLock, true);
            SetDefaultAgent('agent-x', 'Agent X');
            SetAppearance('dark');
            SetVoiceResponses(true);

            ClearUserScopedPreferences();

            expect(GetDefaultAgentId()).toBeUndefined();
            expect(GetDefaultAgentName()).toBeUndefined();
            expect(GetAppearance()).toBe('system');
            expect(GetVoiceResponses()).toBe(false);
            expect(PrefsStorage.getBoolean(PrefKeys.pushNotifications)).toBe(true);
            expect(PrefsStorage.getBoolean(PrefKeys.faceIdLock)).toBe(true);
        });
    });

    describe('showChatThreadSwitcher', () => {
        it('defaults to false, syncs via UserInfoEngine, and auto-hides in landscape', async () => {
            userSettingsState.currentUser = { ID: 'user-thread-strip-1' };
            expect(GetShowChatThreadSwitcher()).toBe(false);
            expect(
                ShouldShowChatQuickThreadSwitcher({
                    PreferenceEnabled: GetShowChatThreadSwitcher(),
                    IsLandscape: false,
                    ChipCount: 3,
                }),
            ).toBe(false);

            SetShowChatThreadSwitcher(true);
            await Promise.resolve();
            await Promise.resolve();

            expect(GetShowChatThreadSwitcher()).toBe(true);
            expect(userSettingsState.settings.get(USER_SETTING_KEYS.showChatThreadSwitcher)).toBe('true');
            expect(
                ShouldShowChatQuickThreadSwitcher({
                    PreferenceEnabled: true,
                    IsLandscape: false,
                    ChipCount: 3,
                }),
            ).toBe(true);
            expect(
                ShouldShowChatQuickThreadSwitcher({
                    PreferenceEnabled: true,
                    IsLandscape: true,
                    ChipCount: 3,
                }),
            ).toBe(false);

            ClearUserScopedPreferences();
            userSettingsState.settings.delete(USER_SETTING_KEYS.showChatThreadSwitcher);
            expect(GetShowChatThreadSwitcher()).toBe(false);
        });
    });

    describe('voiceResponses', () => {
        it('defaults to false when unset and persists explicit boolean toggling through PrefKeys.voiceResponses', () => {
            expect(GetVoiceResponses()).toBe(false);

            SetVoiceResponses(true);
            expect(GetVoiceResponses()).toBe(true);
            expect(PrefsStorage.getBoolean(PrefKeys.voiceResponses)).toBe(true);

            SetVoiceResponses(false);
            expect(GetVoiceResponses()).toBe(false);
            expect(PrefsStorage.getBoolean(PrefKeys.voiceResponses)).toBe(false);
        });
    });
});
