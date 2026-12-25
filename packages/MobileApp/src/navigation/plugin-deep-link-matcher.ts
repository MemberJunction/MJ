/**
 * @fileoverview Pure plugin deep-link URL matcher and Expo Router href/path builders.
 *
 * Kept free of `mj-provider` / native Expo imports so `+native-intent.tsx` and unit tests
 * can resolve plugin deep links cleanly.
 */

import { BaseSingleton } from '@memberjunction/global';
import {
    MobileModulePluginRegistry,
    type MobileDeepLinkMatch,
} from '@/host/BaseMobileModulePlugin';

/** Session lifecycle status observed by {@link PluginDeepLinkCoordinator}. */
export type PluginDeepLinkSessionStatus = 'loading' | 'no-token' | 'ready' | 'error';

interface PendingDeepLinkCandidate {
    readonly Url: string;
    readonly Match: MobileDeepLinkMatch;
    readonly FromNativeIntent: boolean;
}

/**
 * Single-owner coordinator preventing duplicate plugin deep-link navigations between
 * `app/+native-intent.tsx` (`redirectSystemPath`), `UsePluginDeepLinks`, and `app/login.tsx`.
 *
 * Ownership contract:
 * - Ready session (warm start) & authenticated cold start (`loading -> ready`):
 *   `+native-intent` rewrites the path and Expo Router navigates ONCE. `UsePluginDeepLinks`
 *   does NOT push a second time.
 * - Unauthenticated / sign-in-interrupted links (`loading -> no-token -> ready` or warm link
 *   while on `/login`): the link is promoted to `PendingAuthReplay` and replayed ONCE on
 *   `ready` (with `login.tsx` honoring it instead of overwriting with the default tab route).
 */
export class PluginDeepLinkCoordinator extends BaseSingleton<PluginDeepLinkCoordinator> {
    private sessionReady = false;
    private authInterrupted = false;
    private pendingCandidate: PendingDeepLinkCandidate | null = null;
    private pendingAuthReplay: MobileDeepLinkMatch | null = null;

    public constructor() {
        super();
    }

    /** Process-wide singleton instance. */
    public static get Instance(): PluginDeepLinkCoordinator {
        return PluginDeepLinkCoordinator.getInstance<PluginDeepLinkCoordinator>();
    }

    /** Updates session lifecycle status and promotes/drops pending deep links deterministically. */
    public SetSessionStatus(status: PluginDeepLinkSessionStatus): void {
        if (status === 'no-token') {
            this.sessionReady = false;
            this.authInterrupted = true;
            if (this.pendingCandidate) {
                this.pendingAuthReplay = this.pendingCandidate.Match;
                this.pendingCandidate = null;
            }
            return;
        }
        if (status === 'ready') {
            this.sessionReady = true;
            if (this.pendingCandidate) {
                if (this.authInterrupted || !this.pendingCandidate.FromNativeIntent) {
                    this.pendingAuthReplay = this.pendingCandidate.Match;
                }
                // When FromNativeIntent && !authInterrupted, Expo Router already opened the rewritten
                // initial route without sign-in interruption — drop candidate to prevent duplicate push.
                this.pendingCandidate = null;
            }
            this.authInterrupted = false;
            return;
        }
        this.sessionReady = false;
    }

    /**
     * Records a plugin deep link handled by `app/+native-intent.tsx` (`redirectSystemPath`).
     * When the session is already ready, Expo Router handles the rewritten path directly so
     * nothing is queued for replay.
     */
    public RecordNativeIntentRedirect(url: string, match: MobileDeepLinkMatch): void {
        if (this.sessionReady) {
            this.pendingCandidate = null;
            return;
        }
        if (this.authInterrupted) {
            this.pendingAuthReplay = match;
            this.pendingCandidate = null;
            return;
        }
        this.pendingCandidate = {
            Url: url.trim(),
            Match: match,
            FromNativeIntent: true,
        };
    }

    /**
     * Records a plugin deep link observed via `Linking.getInitialURL` or `Linking` `'url'` events.
     * Ignored when the session is already `ready` (owned by `+native-intent` + Expo Router)
     * and never overwrites a `+native-intent` record for the same cold-start URL.
     */
    public RecordLinkingUrl(url: string, match: MobileDeepLinkMatch): void {
        if (this.sessionReady) {
            return;
        }
        const normalizedUrl = url.trim();
        if (this.pendingCandidate?.FromNativeIntent && this.pendingCandidate.Url === normalizedUrl) {
            return;
        }
        if (this.authInterrupted) {
            this.pendingAuthReplay = match;
            this.pendingCandidate = null;
            return;
        }
        this.pendingCandidate = {
            Url: normalizedUrl,
            Match: match,
            FromNativeIntent: false,
        };
    }

    /** Returns `true` when an auth-interrupted plugin deep link is awaiting single-shot replay. */
    public HasPendingAuthReplay(): boolean {
        return this.pendingAuthReplay !== null;
    }

    /** Atomically consumes and clears the pending replay target so it can never fire twice. */
    public ConsumePendingAuthReplay(): MobileDeepLinkMatch | null {
        const match = this.pendingAuthReplay;
        this.pendingAuthReplay = null;
        return match;
    }

    /** Resets all coordinator state (for tests and sign-out). */
    public Reset(): void {
        this.sessionReady = false;
        this.authInterrupted = false;
        this.pendingCandidate = null;
        this.pendingAuthReplay = null;
    }
}

/** Normalized Expo Router href object built from a plugin {@link MobileDeepLinkMatch}. */
export interface PluginDeepLinkRouterHref {
    readonly pathname: string; // case-violation-ok-legacy-back-compat: Expo Router Href object contract
    readonly params?: Record<string, string>; // case-violation-ok-legacy-back-compat: Expo Router Href object contract
}

/**
 * Matches a raw incoming URL against enabled plugins in {@link MobileModulePluginRegistry}.
 */
export function MatchPluginDeepLinkUrl(
    url: string | null | undefined,
    enabledModules?: readonly string[] | null,
): MobileDeepLinkMatch | null {
    if (!url || !url.trim()) {
        return null;
    }
    return MobileModulePluginRegistry.Instance.MatchDeepLink(url, enabledModules);
}

function buildNormalizedPluginParams(match: MobileDeepLinkMatch): Record<string, string> | undefined {
    const baseParams: Record<string, string> = match.Resolution.Params ? { ...match.Resolution.Params } : {};
    const driverClass = match.Resolution.DriverClass?.trim();
    if (driverClass && match.Resolution.Route === '/plugin/[slug]') {
        const slug = baseParams['slug']?.trim();
        const plugin = MobileModulePluginRegistry.Instance.ResolveEnabledPlugins([match.PluginModuleKey])[0];
        const matchingTab = slug
            ? plugin?.TabContributions.find((tab) => tab.RouteSlug.trim().toLowerCase() === slug.toLowerCase())
            : undefined;
        // Forward explicit `driverClass` whenever the deep-link target differs from the tab's default driver.
        if (!matchingTab || matchingTab.ResourceDriverClass.trim() !== driverClass) {
            baseParams['driverClass'] = driverClass;
        }
    }
    return Object.keys(baseParams).length > 0 ? baseParams : undefined;
}

/**
 * Converts a {@link MobileDeepLinkMatch} into an Expo Router `{ pathname, params }` object.
 */
export function BuildExpoRouterHrefForPluginMatch(
    match: MobileDeepLinkMatch,
): PluginDeepLinkRouterHref {
    const params = buildNormalizedPluginParams(match);
    return params
        ? { pathname: match.Resolution.Route, params }
        : { pathname: match.Resolution.Route };
}

/**
 * Converts a {@link MobileDeepLinkMatch} into a concrete Expo Router path string
 * (substituting dynamic `[param]` segments and appending remaining params as query strings)
 * for use by `app/+native-intent.tsx` (`redirectSystemPath`).
 */
export function BuildExpoRouterPathStringForPluginMatch(match: MobileDeepLinkMatch): string {
    const remainingParams: Record<string, string> = { ...(buildNormalizedPluginParams(match) ?? {}) };
    const concretePath = match.Resolution.Route.replace(/\[([^\]]+)\]/g, (_full, paramName: string) => {
        const val = remainingParams[paramName];
        if (val !== undefined) {
            delete remainingParams[paramName];
            return encodeURIComponent(val);
        }
        return '';
    });
    const normalizedPath = concretePath.startsWith('/') ? concretePath : `/${concretePath}`;
    const entries = Object.entries(remainingParams).filter(([, v]) => v.trim().length > 0);
    if (entries.length === 0) {
        return normalizedPath;
    }
    const query = entries
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');
    return `${normalizedPath}?${query}`;
}

/**
 * Resolves an incoming URL for Expo Router's `+native-intent` `redirectSystemPath`.
 * Rewrites recognized plugin URLs (when enabled in the stamped brand manifest) into valid
 * Expo Router paths so Expo Router never falls into `+not-found`, and registers ownership
 * with {@link PluginDeepLinkCoordinator} so `UsePluginDeepLinks` never navigates a second time.
 */
export function RedirectPluginNativeIntentPath(
    rawPath: string,
    enabledModules?: readonly string[] | null,
): string {
    const match = MatchPluginDeepLinkUrl(rawPath, enabledModules);
    if (!match) {
        return rawPath;
    }
    PluginDeepLinkCoordinator.Instance.RecordNativeIntentRedirect(rawPath, match);
    return BuildExpoRouterPathStringForPluginMatch(match);
}
