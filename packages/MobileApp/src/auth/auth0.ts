/**
 * Auth0 OAuth integration for the mobile app.
 *
 * Supports both static build-time `Env.auth0*` configuration AND dynamic per-workspace
 * Auth0 provider configs discovered via `GET /auth/providers` (Tier 1 Container builds).
 * Persists the provider's `domain`, `clientId`, `scopes`, and bound `serverUrl` alongside
 * the tokens so token refresh targets the exact workspace tenant and tokens are never sent
 * to a different MJAPI host after switching servers or restarting.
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
import { ClearFreshLoginRequired, IsFreshLoginRequired } from '@/auth/fresh-login';
import { AssertAuth0Configured, DEFAULT_AUTH0_SCOPES, Env } from '@/config/env';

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

/** OIDC scopes mandatory on native mobile so both `idToken` and rotating refresh tokens are issued. */
const MANDATORY_NATIVE_AUTH0_SCOPES: readonly string[] = ['openid', 'profile', 'offline_access'];

/**
 * Unions requested Auth0 scopes (from `GET /auth/providers` or `Env.auth0Scopes`) with
 * mandatory native mobile scopes (`openid`, `profile`, `offline_access`), de-duplicated
 * while preserving caller order and casing.
 */
export function MergeMandatoryAuth0Scopes(scopes?: readonly string[]): string[] {
    const base = scopes && scopes.length > 0 ? scopes : DEFAULT_AUTH0_SCOPES;
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const raw of [...base, ...MANDATORY_NATIVE_AUTH0_SCOPES]) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        const key = trimmed.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(trimmed);
    }
    return merged;
}

/** Runtime Auth0 tenant configuration (from `GET /auth/providers` or `Env`). */
export interface Auth0ProviderConfig {
    readonly Domain: string;
    readonly ClientId: string;
    readonly Scopes?: readonly string[];
}

/** Persisted Auth0 token bundle. `expiresAt` is epoch-ms of the idToken's `exp` (0 if unknown). */
export type Auth0Tokens = {
    idToken: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    accessToken: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    refreshToken?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    expiresAt: number;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    /** Auth0 tenant domain that issued these tokens (used for refresh). */
    domain?: string;  // case-violation-ok-legacy-back-compat: persisted SecureStore JSON token shape
    /** Auth0 client ID that issued these tokens (used for refresh). */
    clientId?: string;  // case-violation-ok-legacy-back-compat: persisted SecureStore JSON token shape
    /** OAuth scopes requested when minting these tokens (used for refresh). */
    scopes?: string[];  // case-violation-ok-legacy-back-compat: persisted SecureStore JSON token shape
    /** Normalized MJAPI server base URL this token bundle is bound to. */
    serverUrl?: string;  // case-violation-ok-legacy-back-compat: persisted SecureStore JSON token shape
};

function normalizeAuth0Domain(rawDomain: string): string {
    return rawDomain.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

function resolveEffectiveAuth0Config(override?: Partial<Auth0ProviderConfig>): Auth0ProviderConfig {
    if (override && (override.Domain !== undefined || override.ClientId !== undefined)) {
        const domain = normalizeAuth0Domain(override.Domain ?? '');
        const clientId = (override.ClientId ?? '').trim();
        if (!domain || !clientId) {
            throw new Error('Discovered Auth0 provider is missing required domain or clientId.');
        }
        const scopes = MergeMandatoryAuth0Scopes(override.Scopes);
        return { Domain: domain, ClientId: clientId, Scopes: scopes };
    }
    AssertAuth0Configured();
    return {
        Domain: normalizeAuth0Domain(Env.auth0Domain),
        ClientId: Env.auth0ClientId,
        Scopes: MergeMandatoryAuth0Scopes(Env.auth0Scopes),
    };
}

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
 * supplied Auth0 tenant domain (or `Env.auth0Domain` when omitted).
 */
export function GetAuth0Discovery(domainOverride?: string): DiscoveryDocument {
    const domain = domainOverride ? normalizeAuth0Domain(domainOverride) : (AssertAuth0Configured(), normalizeAuth0Domain(Env.auth0Domain));
    if (!domain) {
        throw new Error('Auth0 domain is required.');
    }
    return {
        authorizationEndpoint: `https://${domain}/authorize`,
        tokenEndpoint: `https://${domain}/oauth/token`,
        endSessionEndpoint: `https://${domain}/v2/logout`,
    };
}

/** @deprecated Use {@link GetAuth0Discovery}. */
export function getAuth0Discovery(domainOverride?: string): DiscoveryDocument {
    return GetAuth0Discovery(domainOverride);
}

/**
 * Constructs a PKCE Authorization Code {@link AuthRequest} for the supplied Auth0
 * provider config (or `Env.auth0*` defaults when omitted).
 */
export function BuildAuth0AuthRequest(config?: Partial<Auth0ProviderConfig>): AuthRequest {
    const resolved = resolveEffectiveAuth0Config(config);
    return new AuthRequest({
        clientId: resolved.ClientId,
        scopes: [...(resolved.Scopes ?? DEFAULT_AUTH0_SCOPES)],
        redirectUri: GetAuth0RedirectUri(),
        responseType: ResponseType.Code,
        usePKCE: true,
        extraParams: IsFreshLoginRequired() ? { prompt: 'login' } : undefined,
    });
}

/**
 * Best-effort decode of a JWT's `exp` claim to epoch-ms (base64url payload,
 * no signature check — MJAPI validates the signature server-side).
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
function bundleFromResponse(
    resp: TokenResponse,
    meta: { readonly Domain: string; readonly ClientId: string; readonly Scopes: readonly string[]; readonly ServerUrl?: string },
): Auth0Tokens {
    const idToken = resp.idToken ?? '';
    const normalizedServer = meta.ServerUrl ? BuildMobileApiBaseUrl(meta.ServerUrl) : undefined;
    return {
        idToken,
        accessToken: resp.accessToken,
        refreshToken: resp.refreshToken,
        expiresAt: readJwtExp(idToken),
        domain: meta.Domain,
        clientId: meta.ClientId,
        scopes: [...meta.Scopes],
        ...(normalizedServer ? { serverUrl: normalizedServer } : {}),
    };
}

/**
 * Complete the Authorization Code + PKCE flow: exchange the returned `code`
 * for tokens against the selected Auth0 tenant and persist the bundle (including
 * provider metadata and bound `serverUrl`) to secure-store.
 */
export async function ExchangeAuth0Code(
    code: string,
    codeVerifier: string,
    config?: Partial<Auth0ProviderConfig>,
    serverUrl?: string,
): Promise<Auth0Tokens> {
    const resolved = resolveEffectiveAuth0Config(config);
    const epoch = clearEpoch;
    const resp = await exchangeCodeAsync(
        {
            clientId: resolved.ClientId,
            code,
            redirectUri: GetAuth0RedirectUri(),
            extraParams: { code_verifier: codeVerifier },
        },
        GetAuth0Discovery(resolved.Domain),
    );
    if (clearEpoch !== epoch) {
        throw new Error('Auth0 sign-in cancelled because credentials were cleared.');
    }
    const tokens = bundleFromResponse(resp, {
        Domain: resolved.Domain,
        ClientId: resolved.ClientId,
        Scopes: resolved.Scopes ?? MergeMandatoryAuth0Scopes(DEFAULT_AUTH0_SCOPES),
        ServerUrl: serverUrl,
    });
    startNewSession();
    const myWriteEpoch = writeEpoch + 1;
    await PersistAuth0Tokens(tokens);
    if (clearEpoch !== epoch) {
        if (writeEpoch === myWriteEpoch) {
            await SecureStore.deleteItemAsync(STORE_KEY).catch(() => undefined);
        }
        throw new Error('Auth0 sign-in cancelled because credentials were cleared.');
    }
    ClearFreshLoginRequired();
    return tokens;
}

/** @deprecated Use {@link ExchangeAuth0Code}. */
export async function exchangeAuth0Code(
    code: string,
    codeVerifier: string,
    config?: Partial<Auth0ProviderConfig>,
    serverUrl?: string,
): Promise<Auth0Tokens> {
    return ExchangeAuth0Code(code, codeVerifier, config, serverUrl);
}

/**
 * Executes a full Auth0 PKCE sign-in flow using the provided runtime config
 * (e.g. from `GET /auth/providers`) and binds the resulting tokens to `serverUrl`.
 */
export async function SignInWithAuth0Provider(
    config?: Partial<Auth0ProviderConfig>,
    serverUrl?: string,
): Promise<Auth0Tokens> {
    const resolved = resolveEffectiveAuth0Config(config);
    const discovery = GetAuth0Discovery(resolved.Domain);
    const request = BuildAuth0AuthRequest(resolved);
    const result = await request.promptAsync(discovery);
    if (result.type !== 'success') {
        const reason = result.type === 'error' ? result.error?.message : result.type;
        throw new Error(`Sign-in cancelled or failed: ${reason ?? 'unknown'}`);
    }
    const code = result.params.code;
    if (!code) throw new Error('No auth code returned by Auth0.');
    const verifier = request.codeVerifier;
    if (!verifier) throw new Error('PKCE code verifier missing.');
    return ExchangeAuth0Code(code, verifier, resolved, serverUrl);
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
 * Checks whether stored Auth0 tokens belong to the active MJAPI server URL.
 * Prevents a token obtained for Workspace B from ever being sent to Workspace A.
 */
export function DoesAuth0TokenMatchServer(
    tokens: Auth0Tokens | null,
    activeServerUrl: string,
): boolean {
    if (!tokens) return false;
    if (!tokens.serverUrl) return true; // Legacy pre-binding token
    return AreSameMobileServerEndpoints(tokens.serverUrl, activeServerUrl);
}

/**
 * Exchange the stored refresh token for a fresh bundle (rotating refresh
 * tokens) using the stored provider's `domain`/`clientId`/`scopes` (or `Env` fallback)
 * and persist the refreshed bundle while preserving its server binding. Concurrent calls
 * within the same session share one refresh request; clearing credentials or signing in
 * again cancels it.
 * @returns The refreshed (and persisted) {@link Auth0Tokens}.
 * @throws If no refresh token is stored, credentials were cleared or replaced, or the refresh is rejected.
 */
export async function RefreshAuth0Tokens(): Promise<Auth0Tokens> {
    const epoch = sessionEpoch;
    if (inFlightRefresh && inFlightRefresh.epoch === epoch) {
        return inFlightRefresh.promise;
    }
    let entry: { epoch: number; promise: Promise<Auth0Tokens> } | null = null;
    const run = (async (): Promise<Auth0Tokens> => {
        try {
            const current = await LoadAuth0Tokens();
            if (sessionEpoch !== epoch) {
                throw new Error('Auth0 credentials were cleared during token refresh (cancelled or replaced).');
            }
            if (!current?.refreshToken) {
                throw new Error('No Auth0 refresh token — re-authentication required.');
            }
            const resolved =
                current.domain && current.clientId
                    ? resolveEffectiveAuth0Config({
                          Domain: current.domain,
                          ClientId: current.clientId,
                          Scopes: current.scopes,
                      })
                    : resolveEffectiveAuth0Config();

            const mergedScopes = resolved.Scopes ?? MergeMandatoryAuth0Scopes(DEFAULT_AUTH0_SCOPES);
            const resp = await refreshAsync(
                {
                    clientId: resolved.ClientId,
                    refreshToken: current.refreshToken,
                    scopes: [...mergedScopes],
                },
                GetAuth0Discovery(resolved.Domain),
            );
            if (sessionEpoch !== epoch) {
                throw new Error('Auth0 credentials were cleared during token refresh (cancelled or replaced).');
            }
            const tokens = bundleFromResponse(resp, {
                Domain: resolved.Domain,
                ClientId: resolved.ClientId,
                Scopes: mergedScopes,
                ServerUrl: current.serverUrl,
            });
            if (!tokens.refreshToken && current.refreshToken) {
                tokens.refreshToken = current.refreshToken;
            }
            const myWriteEpoch = writeEpoch + 1;
            await PersistAuth0Tokens(tokens);
            if (sessionEpoch !== epoch) {
                if (writeEpoch === myWriteEpoch) {
                    await SecureStore.deleteItemAsync(STORE_KEY).catch(() => undefined);
                }
                throw new Error('Auth0 credentials were cleared during token refresh (cancelled or replaced).');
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
 * stored token is expired or within 60s of expiry.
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
