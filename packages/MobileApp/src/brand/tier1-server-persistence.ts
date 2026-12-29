/**
 * @fileoverview Persistence helper for Tier 1 Container runtime workspace server switching.
 *
 * Stores the validated workspace server URL override in MMKV (`PrefsStorage`) so relaunching
 * a Tier 1 Container app restores the user's chosen workspace BEFORE stored auth tokens are
 * loaded and prevents bearer tokens from being sent to the wrong host.
 *
 * Strictly ignored on Tier 3 locked builds (`allowServerSwitching === false`).
 */

import { ValidateServerSwitchUrl } from '@/auth/auth-provider-catalog';
import { PrefsStorage } from '@/data/preferences';

/** MMKV key persisting the Tier 1 Container workspace server URL override. */
export const TIER1_SERVER_URL_PREF_KEY = 'pref.tier1ServerUrl';

/**
 * Loads the persisted Tier 1 workspace server override URL.
 * Always returns `null` when `allowServerSwitching` is `false` (Tier 3 locked builds).
 */
export function LoadPersistedTier1ServerOverride(allowServerSwitching: boolean): string | null {
    if (!allowServerSwitching) {
        return null;
    }
    const raw = PrefsStorage.getString(TIER1_SERVER_URL_PREF_KEY)?.trim() ?? '';
    if (!raw) {
        return null;
    }
    const validation = ValidateServerSwitchUrl(raw);
    return validation.Valid ? validation.NormalizedUrl : null;
}

/**
 * Persists (or clears) a validated Tier 1 workspace server override URL.
 * No-ops when `allowServerSwitching` is `false` (Tier 3 locked builds).
 */
export function SavePersistedTier1ServerOverride(
    serverUrl: string | null | undefined,
    allowServerSwitching: boolean,
): void {
    if (!allowServerSwitching) {
        return;
    }
    const trimmed = serverUrl?.trim() ?? '';
    if (!trimmed) {
        PrefsStorage.delete(TIER1_SERVER_URL_PREF_KEY);
        return;
    }
    const validation = ValidateServerSwitchUrl(trimmed);
    if (validation.Valid) {
        PrefsStorage.set(TIER1_SERVER_URL_PREF_KEY, validation.NormalizedUrl);
    }
}

/** Clears any persisted Tier 1 server override (e.g. for tests or explicit reset). */
export function ClearPersistedTier1ServerOverride(): void {
    PrefsStorage.delete(TIER1_SERVER_URL_PREF_KEY);
}
