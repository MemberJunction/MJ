import { ReadExpoStampedMobileBrandConfig } from '@/brand/expo-brand-config';
import { LoadHostedMobileResources } from '@/host/registry';
import { RedirectPluginNativeIntentPath } from '@/navigation/plugin-deep-link-matcher';

/**
 * Returns `true` when an incoming native intent path is an OAuth PKCE callback
 * (`<scheme>://auth?...`, `<scheme>:///auth?...`, or `/auth?...`).
 *
 * On iOS, `ASWebAuthenticationSession` intercepts the redirect privately inside the
 * modal browser sheet without firing a system URL event to Expo Router. On Android,
 * Chrome Custom Tabs returns to `MainActivity` via a standard `ACTION_VIEW` Intent.
 * Without intercepting `/auth` here, Expo Router tries to match `/auth` as a screen,
 * lands on `+not-found`, and can unmount `/login` before `expo-auth-session` finishes
 * exchanging the PKCE code.
 */
export function IsOAuthCallbackPath(path: string): boolean {
    return (
        /^\/?auth(\/|\?|$)/i.test(path) ||
        /^[a-z][a-z0-9+.-]*:\/\/\/?auth(\/|\?|$)/i.test(path)
    );
}

/**
 * Expo Router `+native-intent` hook intercepting:
 * 1. Android OAuth callback Intents (`<scheme>://auth?code=...&state=...`) so Expo
 *    Router stays on `/login` (or `'/'` on cold start) while `expo-auth-session` extracts
 *    the PKCE code via React Native's `Linking` listener.
 * 2. OS custom-scheme and Universal Link deep links (e.g. `memberjunction://inbox/<key>`,
 *    `memberjunction://approval/<id>`, `morecheese://events/session/<id>`), rewriting
 *    enabled plugin URLs to valid Expo Router routes before route resolution runs.
 */
// case-violation-ok-legacy-back-compat: Expo Router +native-intent framework export name
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
    try {
        if (IsOAuthCallbackPath(path)) {
            return initial ? '/' : '/login';
        }
    } catch {
        // Fall through to plugin deep-link matching / default Expo Router resolution.
    }
    LoadHostedMobileResources();
    const stampedBrand = ReadExpoStampedMobileBrandConfig();
    return RedirectPluginNativeIntentPath(path, stampedBrand.Capabilities.EnabledModules ?? null, initial);
}
