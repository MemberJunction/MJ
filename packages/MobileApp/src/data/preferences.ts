import { Metadata, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { DefaultAgentResolver } from '@memberjunction/conversations-runtime';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MMKV } from 'react-native-mmkv';

/**
 * App-level user preferences backed by `UserInfoEngine.Instance` (`MJ: User Settings`)
 * for cross-device sync, with MMKV (`mj-mobile-prefs`) acting as the synchronous
 * local cache so React Native components render without first-frame flicker.
 *
 * This MMKV instance is intentionally separate from `mj-mobile-cache` used by
 * {@link MMKVStorageProvider} so clearing the data cache never wipes local UI prefs.
 */
export const PrefsStorage = new MMKV({ id: 'mj-mobile-prefs' });

/** The three appearance choices a user can select (`'system'` follows the OS). */
export type AppearanceMode = 'light' | 'dark' | 'system';

/** Canonical MMKV key names for each locally cached preference. */
export const PrefKeys = {
  appearance: 'pref.appearance',
  defaultAgentId: 'pref.defaultAgentId',
  defaultAgentName: 'pref.defaultAgentName',
  voiceResponses: 'pref.voiceResponses',
  pushNotifications: 'pref.pushNotifications',
  faceIdLock: 'pref.faceIdLock',
} as const;

/**
 * Canonical `MJ: User Settings` keys synced across MobileApp, MJExplorer, and DesktopApp
 * via `UserInfoEngine.Instance`.
 */
export const USER_SETTING_KEYS = {
  defaultAgentId: DefaultAgentResolver.SETTING_NAME,
  appearance: 'mobile.appearance',
  voiceResponses: 'mobile.voiceResponses',
} as const;

/** Order the appearance toggle advances through: System → Light → Dark → (wrap). */
export const APPEARANCE_CYCLE: AppearanceMode[] = ['system', 'light', 'dark'];

/** Human-readable label for each appearance mode. */
export const APPEARANCE_LABEL: Record<AppearanceMode, string> = {
  system: 'System',
  light: 'Light',
  dark: 'Dark',
};

function parseAppearanceMode(raw: string | null | undefined): AppearanceMode | null {
  return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : null;
}

function resolveSignedInUser(contextUser?: UserInfo, provider?: IMetadataProvider): UserInfo | null {
  if (contextUser?.ID) return contextUser;
  const md = provider ?? Metadata.Provider;
  const providerUser = md?.CurrentUser;
  return providerUser?.ID ? providerUser : null;
}

/**
 * Persists a single user setting into `MJ: User Settings` via `UserInfoEngine.Instance`.
 * Safe to invoke when signed out or offline (returns `false` without throwing).
 */
export async function SyncPreferenceToUserSettings(
  settingKey: string,
  value: string,
  contextUser?: UserInfo,
): Promise<boolean> {
  const user = resolveSignedInUser(contextUser);
  if (!user) return false;
  try {
    await UserInfoEngine.Instance.Config(false, user);
    return await UserInfoEngine.Instance.SetSetting(settingKey, value, user);
  } catch (error) {
    console.warn(`[preferences] failed to sync "${settingKey}" to MJ: User Settings:`, error);
    return false;
  }
}

/**
 * Hydrates locally cached preferences (`defaultAgentId`, `appearance`, `voiceResponses`)
 * from `UserInfoEngine.Instance` (`MJ: User Settings`) after sign-in / provider boot.
 */
export async function HydratePreferencesFromUserSettings(
  contextUser?: UserInfo,
  resolveAgentName?: (agentId: string) => string | undefined,
): Promise<void> {
  const user = resolveSignedInUser(contextUser);
  if (!user) return;
  try {
    await UserInfoEngine.Instance.Config(false, user);

    const serverDefaultAgentId =
      UserInfoEngine.Instance.GetSetting(USER_SETTING_KEYS.defaultAgentId)?.trim() ||
      UserInfoEngine.Instance.GetSetting(DefaultAgentResolver.LEGACY_USER_SETTING_NAME)?.trim();
    if (serverDefaultAgentId) {
      PrefsStorage.set(PrefKeys.defaultAgentId, serverDefaultAgentId);
      const resolvedName = resolveAgentName?.(serverDefaultAgentId)?.trim();
      if (resolvedName) {
        PrefsStorage.set(PrefKeys.defaultAgentName, resolvedName);
      }
    }

    const serverAppearance = parseAppearanceMode(
      UserInfoEngine.Instance.GetSetting(USER_SETTING_KEYS.appearance)?.trim(),
    );
    if (serverAppearance) {
      PrefsStorage.set(PrefKeys.appearance, serverAppearance);
    }

    const serverVoice = UserInfoEngine.Instance.GetSetting(USER_SETTING_KEYS.voiceResponses)?.trim().toLowerCase();
    if (serverVoice === 'true' || serverVoice === 'false') {
      PrefsStorage.set(PrefKeys.voiceResponses, serverVoice === 'true');
    }
  } catch (error) {
    console.warn('[preferences] failed to hydrate preferences from MJ: User Settings:', error);
  }
}

/** Read the current appearance mode (defaults to `'system'`). */
export function GetAppearance(): AppearanceMode {
  return parseAppearanceMode(PrefsStorage.getString(PrefKeys.appearance)) ?? 'system';
}

/** Persist the chosen appearance mode locally and sync to `MJ: User Settings`. */
export function SetAppearance(mode: AppearanceMode, contextUser?: UserInfo): AppearanceMode {
  PrefsStorage.set(PrefKeys.appearance, mode);
  void SyncPreferenceToUserSettings(USER_SETTING_KEYS.appearance, mode, contextUser);
  return mode;
}

/** Advance appearance System → Light → Dark → System, persist locally, and sync to `MJ: User Settings`. */
export function CycleAppearance(contextUser?: UserInfo): AppearanceMode {
  const current = GetAppearance();
  const next = APPEARANCE_CYCLE[(APPEARANCE_CYCLE.indexOf(current) + 1) % APPEARANCE_CYCLE.length];
  return SetAppearance(next, contextUser);
}

/** Read whether voice responses are enabled (defaults to `false`). */
export function GetVoiceResponses(): boolean {
  return PrefsStorage.getBoolean(PrefKeys.voiceResponses) ?? false;
}

/** Persist voice-responses preference locally and sync to `MJ: User Settings`. */
export function SetVoiceResponses(enabled: boolean, contextUser?: UserInfo): void {
  PrefsStorage.set(PrefKeys.voiceResponses, enabled);
  void SyncPreferenceToUserSettings(USER_SETTING_KEYS.voiceResponses, String(enabled), contextUser);
}

/**
 * Persist the chosen default agent locally and sync `Conversations.DefaultAgentID`
 * to `MJ: User Settings` via `UserInfoEngine.Instance`.
 */
export function SetDefaultAgent(id: string, name: string, contextUser?: UserInfo): void {
  PrefsStorage.set(PrefKeys.defaultAgentId, id);
  PrefsStorage.set(PrefKeys.defaultAgentName, name);
  void SyncPreferenceToUserSettings(USER_SETTING_KEYS.defaultAgentId, id, contextUser);
}

/** Read the persisted default-agent display name, or `undefined` if unset. */
export function GetDefaultAgentName(): string | undefined {
  return PrefsStorage.getString(PrefKeys.defaultAgentName);
}

/** Read the persisted default-agent id, or `undefined` if unset. */
export function GetDefaultAgentId(): string | undefined {
  return PrefsStorage.getString(PrefKeys.defaultAgentId);
}
