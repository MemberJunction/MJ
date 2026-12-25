/**
 * @fileoverview Pure plugin deep-link URL matcher and Expo Router href/path builders.
 *
 * Kept free of `mj-provider` / native Expo imports so `+native-intent.tsx` and unit tests
 * can resolve plugin deep links cleanly.
 */

import {
    MobileModulePluginRegistry,
    type MobileDeepLinkMatch,
} from '@/host/BaseMobileModulePlugin';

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

/**
 * Converts a {@link MobileDeepLinkMatch} into an Expo Router `{ pathname, params }` object.
 */
export function BuildExpoRouterHrefForPluginMatch(
    match: MobileDeepLinkMatch,
): PluginDeepLinkRouterHref {
    const params = match.Resolution.Params ? { ...match.Resolution.Params } : undefined;
    return params && Object.keys(params).length > 0
        ? { pathname: match.Resolution.Route, params }
        : { pathname: match.Resolution.Route };
}

/**
 * Converts a {@link MobileDeepLinkMatch} into a concrete Expo Router path string
 * (substituting dynamic `[param]` segments and appending remaining params as query strings)
 * for use by `app/+native-intent.tsx` (`redirectSystemPath`).
 */
export function BuildExpoRouterPathStringForPluginMatch(match: MobileDeepLinkMatch): string {
    const remainingParams: Record<string, string> = { ...(match.Resolution.Params ?? {}) };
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
 * Expo Router paths so Expo Router never falls into `+not-found`.
 */
export function RedirectPluginNativeIntentPath(
    rawPath: string,
    enabledModules?: readonly string[] | null,
): string {
    const match = MatchPluginDeepLinkUrl(rawPath, enabledModules);
    if (!match) {
        return rawPath;
    }
    return BuildExpoRouterPathStringForPluginMatch(match);
}
