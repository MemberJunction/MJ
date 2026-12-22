/**
 * MSAL (Microsoft Authentication Library) auth for the mobile app.
 *
 * Uses `expo-auth-session` to implement the OAuth Authorization Code + PKCE
 * flow against Azure AD's OIDC endpoint. We never use the native MSAL SDK
 * (which would require a custom Expo dev client). The result is a self-
 * contained OIDC flow that returns an idToken — the same token MJ Explorer
 * uses today.
 *
 * Token lifecycle:
 *   - On sign-in, exchange the auth code for an idToken + accessToken + refreshToken.
 *   - Persist the bundle in expo-secure-store (keychain on iOS).
 *   - On reload, restore the bundle and refresh if the idToken is near expiry.
 *   - On 401 from MJAPI, refresh and retry once.
 *
 * Required Azure AD setup (see src/config/env.ts for the checklist).
 */

import {
    AuthRequest,
    exchangeCodeAsync,
    makeRedirectUri,
    refreshAsync,
    ResponseType,
    type DiscoveryDocument,
    type TokenResponse,
} from 'expo-auth-session';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { AssertMsalConfigured, Env } from '@/config/env';

/** expo-secure-store key holding the persisted MSAL token bundle (JSON). */
const STORE_KEY = 'mj-msal-tokens';

/** Monotonic counter incremented when stored tokens are cleared; cancels a sign-in in flight. */
let clearEpoch = 0;

/** Monotonic counter incremented when tokens are cleared or a sign-in stores new ones; cancels a refresh in flight. */
let sessionEpoch = 0;

/** Monotonic counter incremented on every persist call to distinguish newer sign-ins. */
let writeEpoch = 0;

/** Single-flight refresh promise scoped to the active session epoch. */
let inFlightRefresh: { epoch: number; promise: Promise<MJAuthTokens> } | null = null;

/** Persisted MSAL/Azure AD token bundle. */
export type MJAuthTokens = {
    idToken: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    accessToken: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    refreshToken?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    /** Epoch ms when idToken expires (or 0 if unknown). */
    expiresAt: number;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
};

/**
 * The redirect URI is built from our app's `scheme` in app.json (`memberjunction` by default).
 * Computed from Expo config — the same value is registered in Azure AD (`memberjunction://auth`).
 */
export function GetRedirectUri(): string {
    const rawScheme = Constants.expoConfig?.scheme;
    const scheme = Array.isArray(rawScheme) ? (rawScheme[0] ?? 'memberjunction') : (rawScheme || 'memberjunction');
    return makeRedirectUri({
        scheme,
        path: 'auth',
    });
}

/** @deprecated Use {@link GetRedirectUri}. */
export function getRedirectUri(): string {
    return GetRedirectUri();
}

/**
 * Build the OIDC discovery document (authorize/token/logout endpoints) for the
 * configured Azure AD authority (`Env.msalAuthority`).
 */
export function GetDiscovery(): DiscoveryDocument {
    AssertMsalConfigured();
    return {
        authorizationEndpoint: `${Env.msalAuthority}/oauth2/v2.0/authorize`,
        tokenEndpoint: `${Env.msalAuthority}/oauth2/v2.0/token`,
        endSessionEndpoint: `${Env.msalAuthority}/oauth2/v2.0/logout`,
    };
}

/** @deprecated Use {@link GetDiscovery}. */
export function getDiscovery(): DiscoveryDocument {
    return GetDiscovery();
}

/**
 * Build the AuthRequest. PKCE is enabled by default in expo-auth-session.
 */
export function BuildAuthRequest(): AuthRequest {
    AssertMsalConfigured();
    return new AuthRequest({
        clientId: Env.msalClientId,
        scopes: [...Env.msalScopes],
        redirectUri: GetRedirectUri(),
        responseType: ResponseType.Code,
        usePKCE: true,
        // Force a fresh consent on first run to avoid silent-failure surprises.
        prompt: undefined,
    });
}

/** @deprecated Use {@link BuildAuthRequest}. */
export function buildAuthRequest(): AuthRequest {
    return BuildAuthRequest();
}

/**
 * Decode the JWT idToken to find its expiry. Strictly informational —
 * not a signature check (MJAPI validates that server-side).
 */
function readJwtExp(jwt: string): number {
    try {
        const [, payloadB64] = jwt.split('.');
        if (!payloadB64) return 0;
        // expo-crypto doesn't ship atob; do a minimal base64url decode ourselves.
        const b64 = payloadB64.replace(/-/g, '+').replace(/_/g, '/');
        const padded = b64 + '='.repeat((4 - b64.length % 4) % 4);
        const decoded = globalThis.atob ? globalThis.atob(padded) : Buffer.from(padded, 'base64').toString('binary');
        const json = JSON.parse(decoded) as { exp?: number };
        if (typeof json.exp === 'number') return json.exp * 1000;
    } catch {
        // ignore — fall back to 0 (treat as "unknown expiry")
    }
    return 0;
}

/** Normalize an expo-auth-session token response into an {@link MJAuthTokens} bundle. */
function bundleFromResponse(resp: TokenResponse): MJAuthTokens {
    const idToken = resp.idToken ?? '';
    return {
        idToken,
        accessToken: resp.accessToken,
        refreshToken: resp.refreshToken,
        expiresAt: readJwtExp(idToken),
    };
}

/**
 * Complete the OAuth flow: exchange the auth code for tokens and persist them.
 * Called from the React UI after `request.promptAsync()` resolves with a code.
 * @param code The authorization code from the redirect.
 * @param codeVerifier The PKCE verifier generated for this request.
 * @returns The exchanged (and persisted) {@link MJAuthTokens}.
 * @throws If the token endpoint rejects the exchange.
 */
export async function ExchangeCodeForTokens(code: string, codeVerifier: string): Promise<MJAuthTokens> {
    AssertMsalConfigured();
    const epoch = clearEpoch;
    const resp = await exchangeCodeAsync(
        {
            clientId: Env.msalClientId,
            code,
            redirectUri: GetRedirectUri(),
            extraParams: { code_verifier: codeVerifier },
        },
        GetDiscovery(),
    );
    if (clearEpoch !== epoch) {
        throw new Error('MSAL sign-in cancelled because credentials were cleared.');
    }
    const tokens = bundleFromResponse(resp);
    startNewSession();
    const myWriteEpoch = writeEpoch + 1;
    await PersistTokens(tokens);
    if (clearEpoch !== epoch) {
        if (writeEpoch === myWriteEpoch) {
            await SecureStore.deleteItemAsync(STORE_KEY).catch(() => undefined);
        }
        throw new Error('MSAL sign-in cancelled because credentials were cleared.');
    }
    return tokens;
}

/** @deprecated Use {@link ExchangeCodeForTokens}. */
export async function exchangeCodeForTokens(code: string, codeVerifier: string): Promise<MJAuthTokens> {
    return ExchangeCodeForTokens(code, codeVerifier);
}

/** Detaches any refresh in flight from the stored credentials, which now belong to a new session or to none. */
function startNewSession(): void {
    sessionEpoch += 1;
    inFlightRefresh = null;
}

/** Persist the token bundle to expo-secure-store (keychain on iOS). */
export async function PersistTokens(tokens: MJAuthTokens): Promise<void> {
    writeEpoch += 1;
    await SecureStore.setItemAsync(STORE_KEY, JSON.stringify(tokens));
}

/** @deprecated Use {@link PersistTokens}. */
export async function persistTokens(tokens: MJAuthTokens): Promise<void> {
    return PersistTokens(tokens);
}

/**
 * Load the persisted token bundle from secure-store.
 * @returns The stored {@link MJAuthTokens}, or `null` if absent/unreadable.
 */
export async function LoadStoredTokens(): Promise<MJAuthTokens | null> {
    try {
        const raw = await SecureStore.getItemAsync(STORE_KEY);
        if (!raw) return null;
        return JSON.parse(raw) as MJAuthTokens;
    } catch {
        return null;
    }
}

/** @deprecated Use {@link LoadStoredTokens}. */
export async function loadStoredTokens(): Promise<MJAuthTokens | null> {
    return LoadStoredTokens();
}

/** Delete the persisted token bundle from secure-store (best-effort; swallows errors). */
export async function ClearStoredTokens(): Promise<void> {
    clearEpoch += 1;
    startNewSession();
    await SecureStore.deleteItemAsync(STORE_KEY).catch(() => undefined);
}

/** @deprecated Use {@link ClearStoredTokens}. */
export async function clearStoredTokens(): Promise<void> {
    return ClearStoredTokens();
}

/**
 * Use the refresh token to get a fresh idToken/accessToken. Concurrent calls
 * within the same session share one refresh request; clearing credentials or
 * signing in again cancels it. Throws if it is cancelled, or the refresh token is missing or rejected.
 */
export async function RefreshTokens(): Promise<MJAuthTokens> {
    AssertMsalConfigured();
    const epoch = sessionEpoch;
    if (inFlightRefresh && inFlightRefresh.epoch === epoch) {
        return inFlightRefresh.promise;
    }
    let entry: { epoch: number; promise: Promise<MJAuthTokens> } | null = null;
    const run = (async (): Promise<MJAuthTokens> => {
        try {
            const current = await LoadStoredTokens();
            if (sessionEpoch !== epoch) {
                throw new Error('MSAL token refresh cancelled because credentials were cleared or replaced.');
            }
            if (!current?.refreshToken) {
                throw new Error('No refresh token stored — user must re-authenticate.');
            }
            const resp = await refreshAsync(
                {
                    clientId: Env.msalClientId,
                    refreshToken: current.refreshToken,
                    scopes: [...Env.msalScopes],
                },
                GetDiscovery(),
            );
            if (sessionEpoch !== epoch) {
                throw new Error('MSAL token refresh cancelled because credentials were cleared or replaced.');
            }
            const tokens = bundleFromResponse(resp);
            const myWriteEpoch = writeEpoch + 1;
            await PersistTokens(tokens);
            if (sessionEpoch !== epoch) {
                if (writeEpoch === myWriteEpoch) {
                    await SecureStore.deleteItemAsync(STORE_KEY).catch(() => undefined);
                }
                throw new Error('MSAL token refresh cancelled because credentials were cleared or replaced.');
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

/** @deprecated Use {@link RefreshTokens}. */
export async function refreshTokens(): Promise<MJAuthTokens> {
    return RefreshTokens();
}

/**
 * Returns a usable idToken — refreshes if expired or near-expiry.
 * Throws if no tokens are stored or refresh fails.
 */
export async function GetValidIdToken(): Promise<string> {
    const current = await LoadStoredTokens();
    if (!current) throw new Error('No tokens stored.');
    const nowMs = Date.now();
    // Refresh if expired or within 60s of expiry
    if (!current.expiresAt || current.expiresAt - nowMs < 60_000) {
        const refreshed = await RefreshTokens();
        return refreshed.idToken;
    }
    return current.idToken;
}

/** @deprecated Use {@link GetValidIdToken}. */
export async function getValidIdToken(): Promise<string> {
    return GetValidIdToken();
}

/**
 * Whether a bundle should be treated as expired (missing, or within 60s of
 * `expiresAt`). Unknown expiry (`expiresAt === 0`) is treated as NOT expired —
 * defer to the server.
 * @param tokens The bundle to test (or `null`).
 * @returns `true` when the caller should refresh / re-authenticate.
 */
export function IsExpired(tokens: MJAuthTokens | null): boolean {
    if (!tokens) return true;
    if (!tokens.expiresAt) return false; // unknown expiry — let server tell us
    return tokens.expiresAt - Date.now() < 60_000;
}

/** @deprecated Use {@link IsExpired}. */
export function isExpired(tokens: MJAuthTokens | null): boolean {
    return IsExpired(tokens);
}
