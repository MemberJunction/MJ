/**
 * One-shot "next sign-in must show the login form" flag.
 *
 * Auth0 keeps an SSO cookie in the system auth session (ASWebAuthenticationSession on iOS,
 * Chrome Custom Tabs on Android), so after an explicit sign-out the next `/authorize` request
 * silently completes as the departing user unless the tenant session was ended
 * (`EndAuth0Session`) or the request carries `prompt=login`. Ending the tenant session needs
 * `<scheme>://auth` listed under the Auth0 app's Allowed Logout URLs; until that is in place
 * (and as a belt-and-braces guard afterwards) `signOut()` raises this flag and Auth0 requests
 * send `prompt=login` while it is set, then clear it on a successful code exchange. Ordinary
 * launches never set it, so they keep the silent SSO path.
 */
import { MMKV } from 'react-native-mmkv';

/**
 * Dedicated MMKV store for auth-session flags (`mj-mobile-auth`), intentionally separate
 * from `mj-mobile-prefs` and `mj-mobile-cache` so clearing per-user preferences or data
 * caches during sign-out can never erase the pending fresh-login requirement.
 */
export const FreshLoginStorage = new MMKV({ id: 'mj-mobile-auth' });

/** MMKV key holding the flag. */
export const FRESH_LOGIN_KEY = 'auth.freshLoginRequired';

/** Raise the flag: the next Auth0 sign-in must present the credentials form. */
export function MarkFreshLoginRequired(): void {
    FreshLoginStorage.set(FRESH_LOGIN_KEY, true);
}

/** Whether the next Auth0 sign-in must present the credentials form. */
export function IsFreshLoginRequired(): boolean {
    return FreshLoginStorage.getBoolean(FRESH_LOGIN_KEY) === true;
}

/** Lower the flag after a sign-in that honoured it. */
export function ClearFreshLoginRequired(): void {
    FreshLoginStorage.delete(FRESH_LOGIN_KEY);
}
