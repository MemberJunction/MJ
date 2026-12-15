import { InjectionToken } from '@angular/core';

/**
 * Optional configuration for {@link SwUpdateHostAdapter} and custom
 * {@link UpdateHostAdapter} providers.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface UpdateHostAdapterConfig {
    /**
     * Currently running client version (SemVer string, e.g. `'6.3.0-edge.2'`).
     * Defaults to `'0.0.0'` when omitted.
     */
    currentVersion?: string;

    /**
     * Minimum supported client version enforced by server/release policy.
     * When `currentVersion < minSupportedClientVersion`, the adapter transitions
     * to `'store-upgrade-required'`.
     */
    minSupportedClientVersion?: string;

    /**
     * Optional release-notes or store upgrade URL surfaced in update prompts.
     */
    releaseNotesUrl?: string;

    /**
     * Optional reload hook used instead of `DOCUMENT.defaultView?.location.reload()`.
     * Primarily intended as a clean injection seam for tests and custom shells.
     */
    reloadHandler?: () => void;
}

/**
 * Optional DI token providing version policy and reload configuration to
 * {@link SwUpdateHostAdapter}.
 */
export const UPDATE_HOST_ADAPTER_CONFIG = new InjectionToken<UpdateHostAdapterConfig>(
    'MJ_UPDATE_HOST_ADAPTER_CONFIG'
);
