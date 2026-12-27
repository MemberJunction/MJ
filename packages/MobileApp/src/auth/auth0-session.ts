/**
 * Auth0 browser-session teardown.
 *
 * Native login runs in the system auth session (ASWebAuthenticationSession on iOS,
 * Chrome Custom Tabs on Android), and that session keeps Auth0's SSO cookie after a
 * successful sign-in. Clearing the app's stored tokens does not touch that cookie, so the
 * next Auth0 sign-in silently completes as the previous user. On a shared device that means
 * sign-out never actually hands the phone over. `EndAuth0Session` opens Auth0's `/v2/logout`
 * endpoint in the same auth session so the cookie is cleared, then returns control to the
 * app via the configured redirect URI (`<scheme>://auth`).
 *
 * Auth0 setup: `<scheme>://auth` must be listed under the application's
 * **Allowed Logout URLs**, or Auth0 renders an error page instead of redirecting back.
 */
import * as WebBrowser from 'expo-web-browser';
import { Env } from '@/config/env';
import {
    GetAuth0Discovery,
    GetAuth0RedirectUri,
    type Auth0ProviderConfig,
} from '@/auth/auth0';

/**
 * Build the Auth0 logout URL that clears the tenant session and returns to `returnTo`.
 *
 * Supports both static build-time `Env.auth0*` configuration and dynamic per-workspace
 * Auth0 configs persisted alongside the active token bundle.
 *
 * @param returnTo The app URL Auth0 redirects to once the session is cleared.
 * @param config Optional Auth0 tenant override (`Domain` + `ClientId`).
 * @returns The fully-qualified `/v2/logout` URL.
 */
export function BuildAuth0LogoutUrl(
    returnTo: string,
    config?: Partial<Auth0ProviderConfig>,
): string {
    const domain = config?.Domain?.trim() || undefined;
    const clientId = config?.ClientId?.trim() || Env.auth0ClientId;
    if (!clientId) {
        throw new Error('Auth0 clientId is required to build a logout URL.');
    }
    const endpoint = GetAuth0Discovery(domain).endSessionEndpoint;
    if (!endpoint) {
        throw new Error('Auth0 discovery has no endSessionEndpoint.');
    }
    const params = new URLSearchParams({ client_id: clientId, returnTo });
    return `${endpoint}?${params.toString()}`;
}

/**
 * Clear the Auth0 SSO session in the system auth session. Best-effort: resolves `true` when
 * Auth0 redirected back to the app, `false` when the user dismissed the sheet or the
 * browser could not be opened. Never throws; callers continue local sign-out regardless.
 */
export async function EndAuth0Session(
    config?: Partial<Auth0ProviderConfig>,
): Promise<boolean> {
    const returnTo = GetAuth0RedirectUri();
    try {
        const logoutUrl = BuildAuth0LogoutUrl(returnTo, config);
        const result = await WebBrowser.openAuthSessionAsync(logoutUrl, returnTo);
        return result.type === 'success';
    } catch (e) {
        console.warn('[auth0] logout session could not be opened; local sign-out continues:', e);
        return false;
    }
}
