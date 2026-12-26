/**
 * Auth0 OAuth integration for the mobile app.
 *
 * Mirrors src/auth/msal.ts but targets the Auth0 OIDC endpoints rather than
 * Azure AD. Uses `expo-auth-session` for the in-app browser flow + PKCE.
 *
 * Required Auth0 setup (one-time, in Auth0 dashboard):
 *   1. Application type: Native
 *   2. Allowed Callback URLs: add `memberjunction://auth`
 *   3. Allowed Logout URLs (optional): add `memberjunction://auth`
 *   4. Refresh Token Rotation: enabled (Token Settings)
 *
 * Note on the ID token: Auth0's default flow returns an idToken with
 * aud = clientId. MJAPI validates this token against the configured Auth0
 * tenant. We pass the idToken (not accessToken) to the GraphQL provider —
 * matches the behavior of MJ Explorer's Auth0 provider.
 */

import {
    exchangeCodeAsync,
    makeRedirectUri,
    refreshAsync,
    type DiscoveryDocument,
    type TokenResponse,
} from 'expo-auth-session';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { AssertAuth0Configured, Env } from '@/config/env';

/** expo-secure-store key holding the persisted Auth0 token bundle (JSON). */
const STORE_KEY = 'mj-auth0-tokens';

/** Monotonic counter incremented when stored tokens are cleared; cancels a sign-in in flight. */
let clearEpoch = 0;

/** Monotonic counter incremented when tokens are cleared or a sign-in stores new ones; cancels a refresh in flight. */
let sessionEpoch = 0;

/** Monotonic counter incremented on every persist call to distinguish newer sign-ins. */
let writeEpoch = 0;

/** Single-flight refresh promise scoped to the active session epoch. */
let inFlightRefresh: { epoch: number; promise: Promise<Auth0Tokens> } | null = null;

/** Persisted Auth0 token bundle. `expiresAt` is epoch-ms of the idToken's `exp` (0 if unknown). */
export type Auth0Tokens = {
    idToken: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    accessToken: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    refreshToken?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    expiresAt: number;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
};

/**
 * The OAuth redirect URI for the native flow, built from the app's configured
 * URL scheme (`memberjunction` by default). Must match the "Allowed Callback URLs"
 * entry in Auth0 (`memberjunction://auth`).
 */
export function GetAuth0RedirectUri(): string {
    const rawScheme = Constants.expoConfig?.scheme;
    const scheme = Array.isArray(rawScheme) ? (rawScheme[0] ?? 'memberjunction') : (rawScheme || 'memberjunction');
    return makeRedirectUri({ scheme, path: 'auth' });
}

/** @deprecated Use {@link GetAuth0RedirectUri}. */
export function getAuth0RedirectUri(): string {
    return GetAuth0RedirectUri();
}

/**
 * Build the OIDC discovery document (authorize/token/logout endpoints) for the
 * configured Auth0 tenant (`Env.auth0Domain`).
 */
export function GetAuth0Discovery(): DiscoveryDocument {
    AssertAuth0Configured();
    const domain = Env.auth0Domain;
    return {
        authorizationEndpoint: `https://${domain}/authorize`,
        tokenEndpoint: `https://${domain}/oauth/token`,
        endSessionEndpoint: `https://${domain}/v2/logout`,
    };
}

/** @deprecated Use {@link GetAuth0Discovery}. */
export function getAuth0Discovery(): DiscoveryDocument {
    return GetAuth0Discovery();
}

/**
 * Best-effort decode of a JWT's `exp` claim to epoch-ms (base64url payload,
 * no signature check — MJAPI validates the signature server-side).
 * @param jwt The idToken to inspect.
 * @returns Expiry in epoch-ms, or 0 if it can't be determined.
 */
function readJwtExp(jwt: string): number {
    try {
        const [, payloadB64] = jwt.split('.');
        if (!payloadB64) return 0;
        const b64 = payloadB64.replace(/-/g, '+').replace(/_/g, '/');
        const padded = b64 + '='.repeat((4 - b64.length % 4) % 4);
        const decoded = globalThis.atob ? globalThis.atob(padded) : Buffer.from(padded, 'base64').toString('binary');
        const json = JSON.parse(decoded) as { exp?: number };
        if (typeof json.exp === 'number') return json.exp * 1000;
    } catch {
        // fall through
    }
    return 0;
}

/** Normalize an expo-auth-session token response into an {@link Auth0Tokens} bundle. */
function bundleFromResponse(resp: TokenResponse): Auth0Tokens {
    const idToken = resp.idToken ?? '';
    return {
        idToken,
        accessToken: resp.accessToken,
        refreshToken: resp.refreshToken,
        expiresAt: readJwtExp(idToken),
    };
}

/**
 * Complete the Authorization Code + PKCE flow: exchange the returned `code`
 * for tokens and persist the bundle to secure-store.
 * @param code The authorization code from the redirect.
 * @param codeVerifier The PKCE verifier generated for this request.
 * @returns The exchanged (and persisted) {@link Auth0Tokens}.
 * @throws If the token endpoint rejects the exchange.
 */
export async function ExchangeAuth0Code(code: string, codeVerifier: string): Promise<Auth0Tokens> {
    AssertAuth0Configured();
    const epoch = clearEpoch;
    const resp = await exchangeCodeAsync(
        {
            clientId: Env.auth0ClientId,
            code,
            redirectUri: GetAuth0RedirectUri(),
            extraParams: { code_verifier: codeVerifier },
        },
        GetAuth0Discovery(),
    );
    if (clearEpoch !== epoch) {
        throw new Error('Auth0 sign-in cancelled because credentials were cleared.');
    }
    const tokens = bundleFromResponse(resp);
    startNewSession();
    const myWriteEpoch = writeEpoch + 1;
    await PersistAuth0Tokens(tokens);
    if (clearEpoch !== epoch) {
        if (writeEpoch === myWriteEpoch) {
            await SecureStore.deleteItemAsync(STORE_KEY).catch(() => undefined);
        }
        throw new Error('Auth0 sign-in cancelled because credentials were cleared.');
    }
    return tokens;
}

/** @deprecated Use {@link ExchangeAuth0Code}. */
export async function exchangeAuth0Code(code: string, codeVerifier: string): Promise<Auth0Tokens> {
    return ExchangeAuth0Code(code, codeVerifier);
}

/** Detaches any refresh in flight from the stored credentials, which now belong to a new session or to none. */
function startNewSession(): void {
    sessionEpoch += 1;
    inFlightRefresh = null;
}

/** Persist the token bundle to expo-secure-store (keychain on iOS). */
export async function PersistAuth0Tokens(tokens: Auth0Tokens): Promise<void> {
    writeEpoch += 1;
    await SecureStore.setItemAsync(STORE_KEY, JSON.stringify(tokens));
}

/** @deprecated Use {@link PersistAuth0Tokens}. */
export async function persistAuth0Tokens(tokens: Auth0Tokens): Promise<void> {
    return PersistAuth0Tokens(tokens);
}

/**
 * Load the persisted token bundle from secure-store.
 * @returns The stored {@link Auth0Tokens}, or `null` if absent/unreadable.
 */
export async function LoadAuth0Tokens(): Promise<Auth0Tokens | null> {
    try {
        const raw = await SecureStore.getItemAsync(STORE_KEY);
        return raw ? JSON.parse(raw) as Auth0Tokens : null;
    } catch {
        return null;
    }
}

/** @deprecated Use {@link LoadAuth0Tokens}. */
export async function loadAuth0Tokens(): Promise<Auth0Tokens | null> {
    return LoadAuth0Tokens();
}

/** Delete the persisted token bundle from secure-store (best-effort; swallows errors). */
export async function ClearAuth0Tokens(): Promise<void> {
    clearEpoch += 1;
    startNewSession();
    await SecureStore.deleteItemAsync(STORE_KEY).catch(() => undefined);
}

/** @deprecated Use {@link ClearAuth0Tokens}. */
export async function clearAuth0Tokens(): Promise<void> {
    return ClearAuth0Tokens();
}

/**
 * Exchange the stored refresh token for a fresh bundle (rotating refresh
 * tokens) and persist it. Concurrent calls within the same session share one
 * refresh request; clearing credentials or signing in again cancels it.
 * @returns The refreshed (and persisted) {@link Auth0Tokens}.
 * @throws If no refresh token is stored, credentials were cleared or replaced, or the refresh is rejected.
 */
export async function RefreshAuth0Tokens(): Promise<Auth0Tokens> {
    AssertAuth0Configured();
    const epoch = sessionEpoch;
    if (inFlightRefresh && inFlightRefresh.epoch === epoch) {
        return inFlightRefresh.promise;
    }
    let entry: { epoch: number; promise: Promise<Auth0Tokens> } | null = null;
    const run = (async (): Promise<Auth0Tokens> => {
        try {
            const current = await LoadAuth0Tokens();
            if (sessionEpoch !== epoch) {
                throw new Error('Auth0 token refresh cancelled because credentials were cleared or replaced.');
            }
            if (!current?.refreshToken) {
                throw new Error('No Auth0 refresh token — re-authentication required.');
            }
            const resp = await refreshAsync(
                {
                    clientId: Env.auth0ClientId,
                    refreshToken: current.refreshToken,
                    scopes: [...Env.auth0Scopes],
                },
                GetAuth0Discovery(),
            );
            if (sessionEpoch !== epoch) {
                throw new Error('Auth0 token refresh cancelled because credentials were cleared or replaced.');
            }
            const tokens = bundleFromResponse(resp);
            const myWriteEpoch = writeEpoch + 1;
            await PersistAuth0Tokens(tokens);
            if (sessionEpoch !== epoch) {
                if (writeEpoch === myWriteEpoch) {
                    await SecureStore.deleteItemAsync(STORE_KEY).catch(() => undefined);
                }
                throw new Error('Auth0 token refresh cancelled because credentials were cleared or replaced.');
            }
            return tokens;
        } finally {
            if (entry && inFlightRefresh === entry) {
                inFlightRefresh = null;
            }
        }
    })();
    entry = { epoch, promise: run };
    inFlightRefresh = entry;
    return run;
}

/** @deprecated Use {@link RefreshAuth0Tokens}. */
export async function refreshAuth0Tokens(): Promise<Auth0Tokens> {
    return RefreshAuth0Tokens();
}

/**
 * Return a currently-valid Auth0 idToken, transparently refreshing if the
 * stored token is expired or within 60s of expiry. This is the function wired
 * into the GraphQL client's `refreshTokenFunction` for the `auth0` method.
 * @returns A usable idToken string.
 * @throws If no tokens are stored, or a required refresh fails.
 */
export async function GetValidAuth0IdToken(): Promise<string> {
    const current = await LoadAuth0Tokens();
    if (!current) throw new Error('No Auth0 tokens stored.');
    const nowMs = Date.now();
    if (!current.expiresAt || current.expiresAt - nowMs < 60_000) {
        const refreshed = await RefreshAuth0Tokens();
        return refreshed.idToken;
    }
    return current.idToken;
}

/** @deprecated Use {@link GetValidAuth0IdToken}. */
export async function getValidAuth0IdToken(): Promise<string> {
    return GetValidAuth0IdToken();
}

/**
 * Whether a bundle should be treated as expired (missing, or within 60s of
 * `expiresAt`). Unknown expiry (`expiresAt === 0`) is treated as NOT expired —
 * the server is the final authority.
 * @param tokens The bundle to test (or `null`).
 * @returns `true` when the caller should refresh / re-authenticate.
 */
export function IsAuth0Expired(tokens: Auth0Tokens | null): boolean {
    if (!tokens) return true;
    if (!tokens.expiresAt) return false;
    return tokens.expiresAt - Date.now() < 60_000;
}

/** @deprecated Use {@link IsAuth0Expired}. */
export function isAuth0Expired(tokens: Auth0Tokens | null): boolean {
    return IsAuth0Expired(tokens);
}
