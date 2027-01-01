import { Metadata, RunView, type UserInfo } from '@memberjunction/core';
import { UserInfoEngine, type MJUserPushDeviceEntity } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';

/**
 * @fileoverview Where a user's push device registrations live (`MJ: User Push Devices`,
 * shipped in Slice 0B) with graceful transitional fallback to legacy `MJ: User Settings`
 * (`mobile.pushDeviceToken`) when connected to an older server lacking the entity.
 *
 * Deliberately free of any Expo notification hardware imports so storage behavior is
 * directly unit-testable in Node.
 */

/** Entity name for first-class user push device registrations (Slice 0B). */
export const USER_PUSH_DEVICES_ENTITY = 'MJ: User Push Devices';

/** Legacy `MJ: User Settings` key retained for backward compatibility & cleanup. */
export const PUSH_TOKEN_SETTING_KEY = 'mobile.pushDeviceToken';

/** Canonical Platform value-list union derived directly from `MJUserPushDeviceEntity`. */
export type PushDevicePlatform = MJUserPushDeviceEntity['Platform'];

/** One device's registration (legacy map shape). */
export type StoredPushToken = {
    /** The Expo push token to send to. */
    token: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    /** Platform the token belongs to, for diagnostics and per-platform payload shaping. */
    platform: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    /** ISO timestamp of the last registration, so stale entries are identifiable. */
    updatedAt: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
};

/** Every device a user has registered, keyed by a stable per-installation id. */
export type StoredPushTokenMap = Record<string, StoredPushToken>;

/** Maps a React Native / runtime platform string to `MJUserPushDeviceEntity['Platform']`. */
export function NormalizePushPlatform(platform: string): PushDevicePlatform {
    const clean = platform.trim().toLowerCase();
    if (clean === 'ios') return 'iOS';
    if (clean === 'android') return 'Android';
    if (clean === 'web') return 'Web';
    return 'Desktop';
}

/** Whether a parsed value is a well-formed legacy device registration. */
function isStoredPushToken(value: unknown): value is StoredPushToken {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as Record<string, unknown>;
    return (
        typeof candidate.token === 'string' &&
        typeof candidate.platform === 'string' &&
        typeof candidate.updatedAt === 'string'
    );
}

/**
 * Parses a legacy `MJ: User Settings` value into a token map.
 * Tolerant of malformed JSON and migrates legacy single-token values under `installationId`.
 */
export function ParsePushTokenMap(raw: string | null | undefined, installationId: string): StoredPushTokenMap {
    if (!raw) return {};
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        if (isStoredPushToken(parsed)) {
            return { [installationId]: parsed };
        }
        const result: StoredPushTokenMap = {};
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (isStoredPushToken(value)) {
                result[key] = value;
            }
        }
        return result;
    } catch {
        return {};
    }
}

function hasPushDevicesEntity(md: Metadata): boolean {
    if (typeof md.EntityByName !== 'function') {
        return false;
    }
    return Boolean(md.EntityByName(USER_PUSH_DEVICES_ENTITY));
}

async function resolveUser(contextUser?: UserInfo): Promise<{ md: Metadata; user: UserInfo } | null> {
    const md = new Metadata();  // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ()); no per-provider threading
    const currentUser = contextUser ?? md.CurrentUser;
    if (!currentUser?.ID) return null;
    return { md, user: currentUser };
}

async function findExistingPushDevices(
    userId: string,
    installationId: string,
    token: string | null,
    currentUser: UserInfo,
): Promise<MJUserPushDeviceEntity[]> {
    const rv = new RunView();
    const filterParts = [
        `UserID='${EscapeSQLString(userId)}'`,
        token
            ? `(InstallationID='${EscapeSQLString(installationId)}' OR DeviceToken='${EscapeSQLString(token)}')`
            : `InstallationID='${EscapeSQLString(installationId)}'`,
    ];
    const result = await rv.RunView<MJUserPushDeviceEntity>(
        {
            EntityName: USER_PUSH_DEVICES_ENTITY,
            ExtraFilter: filterParts.join(' AND '),
            OrderBy: '__mj_UpdatedAt DESC',
            ResultType: 'entity_object',
        },
        currentUser,
    );
    if (!result.Success || !result.Results || result.Results.length === 0) {
        return [];
    }
    return result.Results;
}

async function savePushTokenToEntity(
    md: Metadata,
    currentUser: UserInfo,
    installationId: string,
    token: string,
    platform: string,
    appSlug?: string | null,
    deviceName?: string | null,
): Promise<boolean> {
    const candidates = await findExistingPushDevices(currentUser.ID, installationId, token, currentUser);
    // Prefer exact DeviceToken match first to avoid UQ_UserPushDevice_User_Provider_Token
    // collisions when an app reinstall generates a new InstallationID for the same Expo token.
    const existing =
        candidates.find((row) => row.Provider === 'Expo' && row.DeviceToken === token) ??
        candidates.find((row) => row.DeviceToken === token) ??
        candidates.find((row) => row.InstallationID === installationId) ??
        candidates[0] ??
        null;
    const device = existing ?? (await md.GetEntityObject<MJUserPushDeviceEntity>(USER_PUSH_DEVICES_ENTITY, currentUser));
    if (!existing) {
        device.NewRecord();
        device.UserID = currentUser.ID;
    }
    device.Platform = NormalizePushPlatform(platform);
    device.Provider = 'Expo';
    device.DeviceToken = token;
    device.InstallationID = installationId;
    device.AppSlug = appSlug?.trim() || null;
    if (typeof deviceName === 'string' && deviceName.trim().length > 0) {
        device.DeviceName = deviceName.trim().slice(0, 200);
    }
    device.IsActive = true;
    device.LastSeenAt = new Date();
    device.LastError = null;
    device.LastErrorAt = null;

    const saved = await device.Save();
    if (!saved) {
        console.warn(
            `[push-token-store] failed to save MJ: User Push Devices row: ${device.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    return saved;
}

async function deactivatePushDeviceEntity(
    currentUser: UserInfo,
    installationId: string,
): Promise<boolean> {
    const candidates = await findExistingPushDevices(currentUser.ID, installationId, null, currentUser);
    const activeRows = candidates.filter((row) => row.IsActive);
    if (activeRows.length === 0) {
        return true;
    }
    let allOk = true;
    for (const row of activeRows) {
        row.IsActive = false;
        const saved = await row.Save();
        if (!saved) {
            allOk = false;
            console.warn(
                `[push-token-store] failed to deactivate MJ: User Push Devices row: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
    }
    return allOk;
}

async function saveLegacyPushToken(
    currentUser: UserInfo,
    installationId: string,
    token: string,
    platform: string,
): Promise<boolean> {
    await UserInfoEngine.Instance.Config(false, currentUser);
    const tokens = ParsePushTokenMap(UserInfoEngine.Instance.GetSetting(PUSH_TOKEN_SETTING_KEY), installationId);
    tokens[installationId] = { token, platform, updatedAt: new Date().toISOString() };
    const saved = await UserInfoEngine.Instance.SetSetting(
        PUSH_TOKEN_SETTING_KEY,
        JSON.stringify(tokens),
        currentUser,
    );
    if (!saved) {
        console.warn('[push-token-store] failed to persist legacy device token');
    }
    return saved;
}

async function removeLegacyPushToken(
    currentUser: UserInfo,
    installationId: string,
): Promise<boolean> {
    await UserInfoEngine.Instance.Config(false, currentUser);
    const raw = UserInfoEngine.Instance.GetSetting(PUSH_TOKEN_SETTING_KEY);
    if (!raw) return true;
    const tokens = ParsePushTokenMap(raw, installationId);
    if (!(installationId in tokens)) return true;
    delete tokens[installationId];
    const saved = await UserInfoEngine.Instance.SetSetting(
        PUSH_TOKEN_SETTING_KEY,
        JSON.stringify(tokens),
        currentUser,
    );
    if (!saved) {
        console.warn('[push-token-store] failed to remove legacy device token');
    }
    return saved;
}

/**
 * Records this device's push token in `MJ: User Push Devices` (Slice 0B), upserting by
 * `(UserID, InstallationID)` so multiple devices per user coexist cleanly. Falls back to
 * legacy `MJ: User Settings` (`mobile.pushDeviceToken`) only if the server metadata does not
 * yet expose `MJ: User Push Devices`.
 */
export async function SavePushToken(
    installationId: string,
    token: string,
    platform: string,
    contextUser?: UserInfo,
    appSlug?: string | null,
    deviceName?: string | null,
): Promise<boolean> {
    const resolved = await resolveUser(contextUser);
    if (!resolved) {
        console.warn('[push-token-store] no current user; cannot register device token');
        return false;
    }

    if (hasPushDevicesEntity(resolved.md)) {
        return savePushTokenToEntity(
            resolved.md,
            resolved.user,
            installationId,
            token,
            platform,
            appSlug,
            deviceName,
        );
    }

    return saveLegacyPushToken(resolved.user, installationId, token, platform);
}

/**
 * Deactivates this device's `MJ: User Push Devices` record (`IsActive = false`) and clears
 * any transitional `MJ: User Settings` slot for this installation, leaving the user's other
 * devices untouched. Called on toggle-off and sign-out.
 */
export async function RemovePushToken(installationId: string, contextUser?: UserInfo): Promise<boolean> {
    const resolved = await resolveUser(contextUser);
    if (!resolved) return true;

    let entityOk = true;
    if (hasPushDevicesEntity(resolved.md)) {
        entityOk = await deactivatePushDeviceEntity(resolved.user, installationId);
    }

    const legacyOk = await removeLegacyPushToken(resolved.user, installationId).catch(() => true);
    return entityOk && legacyOk;
}
