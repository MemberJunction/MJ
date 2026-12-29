/**
 * MSAL (Microsoft Authentication Library) auth for the mobile app.
 *
 * Uses `expo-auth-session` to implement the OAuth Authorization Code + PKCE
 * flow against Azure AD / Entra ID OIDC endpoints. Supports both static
 * `Env.msal*` configuration and dynamic per-workspace configs discovered via
 * `GET /auth/providers` (Tier 1 Container builds). Persists `authority`, `clientId`,
 * `scopes`, and `serverUrl` with the tokens for accurate refresh and host binding.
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
import { AreSameMobileServerEndpoints, BuildMobileApiBaseUrl } from '@/brand/runtime-brand-hydration';
import { AssertMsalConfigured, DEFAULT_MSAL_SCOPES, Env } from '@/config/env';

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

/** OIDC scopes mandatory on native mobile so both `idToken` and rotating refresh tokens are issued. */
const MANDATORY_NATIVE_MSAL_SCOPES: readonly string[] = ['openid', 'profile', 'offline_access'];

/**
 * Unions requested MSAL/Entra scopes (from `GET /auth/providers` or `Env.msalScopes`) with
 * mandatory native mobile scopes (`openid`, `profile`, `offline_access`), de-duplicated
 * while preserving caller order and casing.
 */
export function MergeMandatoryMsalScopes(scopes?: readonly string[]): string[] {
    const base = scopes && scopes.length > 0 ? scopes : DEFAULT_MSAL_SCOPES;
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const raw of [...base, ...MANDATORY_NATIVE_MSAL_SCOPES]) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        const key = trimmed.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(trimmed);
    }
    return merged;
}

/** Runtime MSAL/Entra provider configuration (from `GET /auth/providers` or `Env`). */
export interface MsalProviderConfig {
    readonly Authority: string;
    readonly ClientId: string;
    readonly Scopes?: readonly string[];
}

/** Persisted MSAL/Azure AD token bundle. */
export type MJAuthTokens = {
    idToken: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    accessToken: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    refreshToken?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    /** Epoch ms when idToken expires (or 0 if unknown). */
    expiresAt: number;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    /** Entra ID authority URL that issued these tokens (used for refresh). */
    authority?: string;  // case-violation-ok-legacy-back-compat: persisted SecureStore JSON token shape
    /** Entra ID client ID that issued these tokens (used for refresh). */
    clientId?: string;  // case-violation-ok-legacy-back-compat: persisted SecureStore JSON token shape
    /** OAuth scopes requested when minting these tokens (used for refresh). */
    scopes?: string[];  // case-violation-ok-legacy-back-compat: persisted SecureStore JSON token shape
    /** Normalized MJAPI server base URL this token bundle is bound to. */
    serverUrl?: string;  // case-violation-ok-legacy-back-compat: persisted SecureStore JSON token shape
};

function normalizeMsalAuthority(rawAuthority: string): string {
    return rawAuthority
        .trim()
        .replace(/\/+$/, '')
        .replace(/\/oauth2\/v2\.0(?:\/(?:authorize|token|logout))?$/i, '')
        .replace(/\/v2\.0$/i, '');
}

function resolveEffectiveMsalConfig(override?: Partial<MsalProviderConfig>): MsalProviderConfig {
    if (override && (override.Authority !== undefined || override.ClientId !== undefined)) {
        const authority = normalizeMsalAuthority(override.Authority ?? '');
        const clientId = (override.ClientId ?? '').trim();
        if (!authority || !clientId) {
            throw new Error('Discovered Microsoft provider is missing required authority/issuer or clientId.');
        }
        const scopes = MergeMandatoryMsalScopes(override.Scopes);
        return { Authority: authority, ClientId: clientId, Scopes: scopes };
    }
    AssertMsalConfigured();
    return {
        Authority: normalizeMsalAuthority(Env.msalAuthority),
        ClientId: Env.msalClientId,
        Scopes: MergeMandatoryMsalScopes(Env.msalScopes),
    };
}

/**
 * The redirect URI is built from our app's `scheme` in app.json (`memberjunction` by default).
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
 * supplied Entra ID authority (or `Env.msalAuthority` when omitted).
 */
export function GetDiscovery(authorityOverride?: string): DiscoveryDocument {
    const authority = authorityOverride
        ? normalizeMsalAuthority(authorityOverride)
        : (AssertMsalConfigured(), normalizeMsalAuthority(Env.msalAuthority));
    if (!authority) {
        throw new Error('Microsoft authority is required.');
    }
    return {
        authorizationEndpoint: `${authority}/oauth2/v2.0/authorize`,
        tokenEndpoint: `${authority}/oauth2/v2.0/token`,
        endSessionEndpoint: `${authority}/oauth2/v2.0/logout`,
    };
}

/** @deprecated Use {@link GetDiscovery}. */
export function getDiscovery(authorityOverride?: string): DiscoveryDocument {
    return GetDiscovery(authorityOverride);
}

/**
 * Build the AuthRequest. PKCE is enabled by default in expo-auth-session.
 */
export function BuildAuthRequest(config?: Partial<MsalProviderConfig>): AuthRequest {
    const resolved = resolveEffectiveMsalConfig(config);
    return new AuthRequest({
        clientId: resolved.ClientId,
        scopes: [...(resolved.Scopes ?? DEFAULT_MSAL_SCOPES)],
        redirectUri: GetRedirectUri(),
        responseType: ResponseType.Code,
        usePKCE: true,
        prompt: undefined,
    });
}

/** @deprecated Use {@link BuildAuthRequest}. */
export function buildAuthRequest(config?: Partial<MsalProviderConfig>): AuthRequest {
    return BuildAuthRequest(config);
}

/**
 * Decode the JWT idToken to find its expiry. Strictly informational —
 * not a signature check (MJAPI validates that server-side).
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
        // ignore — fall back to 0 (treat as "unknown expiry")
    }
    return 0;
}

/** Normalize an expo-auth-session token response into an {@link MJAuthTokens} bundle. */
function bundleFromResponse(
    resp: TokenResponse,
    meta: { readonly Authority: string; readonly ClientId: string; readonly Scopes: readonly string[]; readonly ServerUrl?: string },
): MJAuthTokens {
    const idToken = resp.idToken ?? '';
    const normalizedServer = meta.ServerUrl ? BuildMobileApiBaseUrl(meta.ServerUrl) : undefined;
    return {
        idToken,
        accessToken: resp.accessToken,
        refreshToken: resp.refreshToken,
        expiresAt: readJwtExp(idToken),
        authority: meta.Authority,
        clientId: meta.ClientId,
        scopes: [...meta.Scopes],
        ...(normalizedServer ? { serverUrl: normalizedServer } : {}),
    };
}

/**
 * Complete the OAuth flow: exchange the auth code for tokens and persist them
 * along with the provider's authority/clientId/scopes and bound `serverUrl`.
 */
export async function ExchangeCodeForTokens(
    code: string,
    codeVerifier: string,
    config?: Partial<MsalProviderConfig>,
    serverUrl?: string,
): Promise<MJAuthTokens> {
    const resolved = resolveEffectiveMsalConfig(config);
    const epoch = clearEpoch;
    const resp = await exchangeCodeAsync(
        {
            clientId: resolved.ClientId,
            code,
            redirectUri: GetRedirectUri(),
            extraParams: { code_verifier: codeVerifier },
        },
        GetDiscovery(resolved.Authority),
    );
    if (clearEpoch !== epoch) {
        throw new Error('MSAL sign-in cancelled because credentials were cleared.');
    }
    const tokens = bundleFromResponse(resp, {
        Authority: resolved.Authority,
        ClientId: resolved.ClientId,
        Scopes: resolved.Scopes ?? MergeMandatoryMsalScopes(DEFAULT_MSAL_SCOPES),
        ServerUrl: serverUrl,
    });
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
export async function exchangeCodeForTokens(
    code: string,
    codeVerifier: string,
    config?: Partial<MsalProviderConfig>,
    serverUrl?: string,
): Promise<MJAuthTokens> {
    return ExchangeCodeForTokens(code, codeVerifier, config, serverUrl);
}

/**
 * Executes a full MSAL/Entra PKCE sign-in flow using the provided runtime config
 * (e.g. from `GET /auth/providers`) and binds the resulting tokens to `serverUrl`.
 */
export async function SignInWithMsalProvider(
    config?: Partial<MsalProviderConfig>,
    serverUrl?: string,
): Promise<MJAuthTokens> {
    const resolved = resolveEffectiveMsalConfig(config);
    const discovery = GetDiscovery(resolved.Authority);
    const request = BuildAuthRequest(resolved);
    const result = await request.promptAsync(discovery);
    if (result.type !== 'success') {
        const reason = result.type === 'error' ? result.error?.message : result.type;
        throw new Error(`Sign-in cancelled or failed: ${reason ?? 'unknown'}`);
    }
    const code = result.params.code;
    if (!code) throw new Error('No auth code returned by the provider.');
    const verifier = request.codeVerifier;
    if (!verifier) throw new Error('PKCE code verifier missing — auth request not configured correctly.');
    return ExchangeCodeForTokens(code, verifier, resolved, serverUrl);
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
 * Checks whether stored MSAL tokens belong to the active MJAPI server URL.
 */
export function DoesMsalTokenMatchServer(
    tokens: MJAuthTokens | null,
    activeServerUrl: string,
): boolean {
    if (!tokens) return false;
    if (!tokens.serverUrl) return true; // Legacy pre-binding token
    return AreSameMobileServerEndpoints(tokens.serverUrl, activeServerUrl);
}

/**
 * Use the refresh token to get a fresh idToken/accessToken using the stored provider's
 * authority/clientId/scopes (or `Env` fallback), preserving its server binding. Concurrent
 * calls within the same session share one refresh request; clearing credentials or signing
 * in again cancels it. Throws if it is cancelled, or the refresh token is missing or rejected.
 */
export async function RefreshTokens(): Promise<MJAuthTokens> {
    const epoch = sessionEpoch;
    if (inFlightRefresh && inFlightRefresh.epoch === epoch) {
        return inFlightRefresh.promise;
    }
    let entry: { epoch: number; promise: Promise<MJAuthTokens> } | null = null;
    const run = (async (): Promise<MJAuthTokens> => {
        try {
            const current = await LoadStoredTokens();
            if (sessionEpoch !== epoch) {
                throw new Error('MSAL credentials were cleared during token refresh (cancelled or replaced).');
            }
            if (!current?.refreshToken) {
                throw new Error('No refresh token stored — user must re-authenticate.');
            }
            const resolved =
                current.authority && current.clientId
                    ? resolveEffectiveMsalConfig({
                          Authority: current.authority,
                          ClientId: current.clientId,
                          Scopes: current.scopes,
                      })
                    : resolveEffectiveMsalConfig();

            const mergedScopes = resolved.Scopes ?? MergeMandatoryMsalScopes(DEFAULT_MSAL_SCOPES);
            const resp = await refreshAsync(
                {
                    clientId: resolved.ClientId,
                    refreshToken: current.refreshToken,
                    scopes: [...mergedScopes],
                },
                GetDiscovery(resolved.Authority),
            );
            if (sessionEpoch !== epoch) {
                throw new Error('MSAL credentials were cleared during token refresh (cancelled or replaced).');
            }
            const tokens = bundleFromResponse(resp, {
                Authority: resolved.Authority,
                ClientId: resolved.ClientId,
                Scopes: mergedScopes,
                ServerUrl: current.serverUrl,
            });
            if (!tokens.refreshToken && current.refreshToken) {
                tokens.refreshToken = current.refreshToken;
            }
            const myWriteEpoch = writeEpoch + 1;
            await PersistTokens(tokens);
            if (sessionEpoch !== epoch) {
                if (writeEpoch === myWriteEpoch) {
                    await SecureStore.deleteItemAsync(STORE_KEY).catch(() => undefined);
                }
                throw new Error('MSAL credentials were cleared during token refresh (cancelled or replaced).');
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
 */
export async function GetValidIdToken(): Promise<string> {
    const current = await LoadStoredTokens();
    if (!current) throw new Error('No tokens stored.');
    const nowMs = Date.now();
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
 * Whether a bundle should be treated as expired (missing, or within 60s of `expiresAt`).
 */
export function IsExpired(tokens: MJAuthTokens | null): boolean {
    if (!tokens) return true;
    if (!tokens.expiresAt) return false;
    return tokens.expiresAt - Date.now() < 60_000;
}

/** @deprecated Use {@link IsExpired}. */
export function isExpired(tokens: MJAuthTokens | null): boolean {
    return IsExpired(tokens);
}
