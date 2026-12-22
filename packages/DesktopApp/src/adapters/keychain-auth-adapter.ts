/**
 * @fileoverview Keychain-backed authentication adapter (`ShellAuthAdapter`) for
 * `@memberjunction/desktop-app`.
 *
 * Persists OAuth 2.0 PKCE tokens exclusively through Electron's OS keychain
 * encryption (`safeStorage.encryptString` / `safeStorage.decryptString`) backed by
 * an isolated main-process {@link DesktopStateStore}. Zero browser WebStorage usage.
 */

import { createHash, randomBytes } from 'node:crypto';
import type { JsonObject, RuntimeValue, UpdatePlatform } from '@memberjunction/interactive-component-types';
import type { DesktopStateStore, ElectronSafeStorageHost } from '../contracts/electron-host.js';

/** Default storage key under userData for encrypted PKCE session bytes. */
export const DEFAULT_KEYCHAIN_SESSION_KEY = 'mj-desktop-auth-session';

const PKCE_VERIFIER_BYTE_LENGTH = 32; // 256 bits of CSPRNG entropy per RFC 7636 §4.1
const PKCE_STATE_BYTE_LENGTH = 16; // 128-bit CSRF state nonce for OAuth authorization redirects
const DEFAULT_CLOCK_SKEW_MS = 30_000; // 30s expiration safety buffer before treating access token as expired
const DEFAULT_PKCE_FLOW_TTL_MS = 10 * 60 * 1000; // 10-minute expiration window for in-flight OAuth PKCE redirects
const DEFAULT_PKCE_REDIRECT_URI = 'mj://auth/callback';
const DEFAULT_PKCE_SCOPE = 'openid profile email';
const VALID_PKCE_SCHEME_REGEX = /^[a-z][a-z0-9+.-]{1,63}$/;

/** Supported OIDC / OAuth2 identity providers in DesktopApp. */
export type DesktopAuthProvider = 'auth0' | 'entra' | 'oidc';

/** Strongly typed PKCE session payload persisted inside Electron safeStorage. */
export interface ShellAuthSession {
    AccessToken: string;
    RefreshToken?: string;
    IdToken?: string;
    ExpiresAtEpochMs: number;
    TokenType?: string;
    Scope?: string;
    Provider: DesktopAuthProvider;
    ServerUrl?: string;
    UserId?: string;
    Email?: string;
    IssuedAtEpochMs?: number;
}

/** Input parameters for starting a main-process OIDC + PKCE login flow. */
export interface DesktopPkceStartRequest {
    readonly ClientId: string;
    readonly ServerUrl: string;
    readonly Provider: DesktopAuthProvider;
    readonly Issuer?: string;
    readonly AuthorizationEndpoint?: string;
    readonly TokenEndpoint?: string;
    readonly RedirectUri?: string;
    readonly Scope?: string;
    readonly Audience?: string;
}

/** Callback payload parsed from an `mj://auth/callback` OS deep link. */
export interface DesktopPkceCallbackInput {
    readonly Code?: string;
    readonly State?: string;
    readonly Error?: string;
    readonly ErrorDescription?: string;
}

/** Result returned to main process when initiating an interactive PKCE browser redirect. */
export interface InteractivePkceStartResult {
    readonly AuthorizationUrl: string;
    readonly Provider: DesktopAuthProvider;
    readonly ServerUrl: string;
}

/** Input parameters for constructing an OAuth 2.0 Authorization Code + PKCE request. */
export interface PkceAuthorizationRequest {
    AuthorizationEndpoint: string;
    ClientId: string;
    RedirectUri: string;
    Scope: string;
    Provider: DesktopAuthProvider;
    Audience?: string;
}

/** Generated PKCE authorization URL and ephemeral verifier state. */
export interface PkceAuthorizationResult {
    AuthorizationUrl: string;
    State: string;
    CodeVerifier: string;
    CodeChallenge: string;
}

/** Sanitizes a workspace partition identifier into a filesystem-safe keychain scope suffix. */
export function SanitizeKeychainScopeKey(rawScopeKey: string): string {
    const trimmed = typeof rawScopeKey === 'string' ? rawScopeKey.trim() : '';
    const collapsed = trimmed.replace(/[^A-Za-z0-9_-]+/g, '-');
    let start = 0;
    let end = collapsed.length;
    while (start < end && collapsed[start] === '-') {
        start++;
    }
    while (end > start && collapsed[end - 1] === '-') {
        end--;
    }
    const sanitized = collapsed.slice(start, end);
    if (!sanitized) {
        throw new KeychainAuthError(`Invalid workspace keychain scope key "${rawScopeKey}".`);
    }
    return sanitized;
}

/** Builds the deterministic workspace-scoped state-store key for encrypted keychain sessions. */
export function BuildScopedKeychainSessionKey(
    scopeKey: string,
    baseKey: string = DEFAULT_KEYCHAIN_SESSION_KEY
): string {
    return `${baseKey}.${SanitizeKeychainScopeKey(scopeKey)}`;
}

/** Callback parameters for completing an OAuth 2.0 PKCE code exchange. */
export interface PkceExchangeParams {
    TokenEndpoint: string;
    ClientId: string;
    RedirectUri: string;
    Code: string;
    CodeVerifier: string;
    ExpectedState: string;
    ReceivedState: string;
    Provider: DesktopAuthProvider;
    ServerUrl?: string;
    /** Optional workspace partition scope key captured in main process (never renderer input). */
    ScopeKey?: string | null;
}

/** Minimal fetch seam for PKCE token exchange without requiring live network calls in tests. */
export interface AuthHttpResponse {
    readonly Ok: boolean;
    readonly Status: number;
    Json(): Promise<JsonObject>;
}

/** Injectable HTTP transport used by {@link KeychainAuthAdapter.CompletePkceExchange}. */
export type AuthHttpClient = (url: string, init: { Method: 'POST'; Headers: Record<string, string>; Body: string }) => Promise<AuthHttpResponse>;

/** Injectable HTTP GET transport used for OIDC discovery (`/.well-known/openid-configuration`). */
export type AuthDiscoveryHttpClient = (url: string) => Promise<AuthHttpResponse>;

/** Unified cross-shell authentication session adapter contract. */
export interface ShellAuthAdapter {
    readonly Platform: UpdatePlatform;
    GetSession(): Promise<ShellAuthSession | null>;
    SaveSession(session: ShellAuthSession): Promise<void>;
    ClearSession(): Promise<void>;
    IsAuthenticated(): Promise<boolean>;
    StartPkceLogin(request: PkceAuthorizationRequest): Promise<PkceAuthorizationResult>;
    CompletePkceExchange(params: PkceExchangeParams): Promise<ShellAuthSession>;
}

/** Configuration options for {@link KeychainAuthAdapter}. */
export interface KeychainAuthAdapterOptions {
    readonly SafeStorage: ElectronSafeStorageHost;
    readonly StateStore: DesktopStateStore;
    readonly StorageKey?: string;
    /** Optional initial workspace partition scope key for credential isolation. */
    readonly InitialScopeKey?: string | null;
    /** Active brand URL protocol scheme for OAuth 2.0 PKCE callbacks (`<scheme>://auth/callback`); defaults to `'mj'`. */
    readonly ProtocolScheme?: string;
    readonly Now?: () => number;
    readonly HttpClient?: AuthHttpClient;
    readonly DiscoveryHttpClient?: AuthDiscoveryHttpClient;
}

/** Error raised when OS keychain encryption is unavailable or a session payload fails validation. */
export class KeychainAuthError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'KeychainAuthError';
    }
}

/** Computes a URL-safe RFC 7636 base64url digest from raw bytes. */
export function EncodeBase64Url(bytes: Uint8Array): string {
    const encoded = Buffer.from(bytes)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
    let end = encoded.length;
    while (end > 0 && encoded[end - 1] === '=') {
        end--;
    }
    return end === encoded.length ? encoded : encoded.slice(0, end);
}

/** Generates a 43-character RFC 7636 PKCE code_verifier and matching S256 code_challenge. */
export function CreatePkcePair(): { CodeVerifier: string; CodeChallenge: string } {
    const codeVerifier = EncodeBase64Url(randomBytes(PKCE_VERIFIER_BYTE_LENGTH));
    const challengeDigest = createHash('sha256').update(codeVerifier, 'ascii').digest();
    const codeChallenge = EncodeBase64Url(challengeDigest);
    return { CodeVerifier: codeVerifier, CodeChallenge: codeChallenge };
}

interface PendingPkceFlow {
    readonly State: string;
    readonly CodeVerifier: string;
    readonly TokenEndpoint: string;
    readonly ClientId: string;
    readonly RedirectUri: string;
    readonly Provider: DesktopAuthProvider;
    readonly ServerUrl: string;
    readonly ScopeKey: string | null;
    readonly CreatedAtEpochMs: number;
}

/** Validates and normalizes an MJAPI server URL (`https://` or loopback `http://`). */
export function ValidateDesktopServerUrl(rawUrl: string): string {
    return parseHttpsOrLoopbackUrl(rawUrl, 'ServerUrl').toString();
}

/**
 * Electron OS Keychain implementation of {@link ShellAuthAdapter} (`Platform: 'desktop'`).
 *
 * Encrypts serialized PKCE tokens with `safeStorage.encryptString(...)` prior to storing
 * base64 ciphertext in `StateStore` (userData), and fails closed if OS keychain encryption
 * is unavailable.
 */
export class KeychainAuthAdapter implements ShellAuthAdapter {
    public readonly Platform: UpdatePlatform = 'desktop';

    private readonly safeStorage: ElectronSafeStorageHost;
    private readonly stateStore: DesktopStateStore;
    private readonly storageKey: string;
    private readonly expectedPkceRedirectUri: string;
    private readonly now: () => number;
    private readonly httpClient: AuthHttpClient;
    private readonly discoveryHttpClient: AuthDiscoveryHttpClient;
    private readonly pendingPkceFlows = new Map<string, PendingPkceFlow>();
    private activeScopeKey: string | null = null;

    constructor(options: KeychainAuthAdapterOptions) {
        this.safeStorage = options.SafeStorage;
        this.stateStore = options.StateStore;
        this.storageKey = options.StorageKey ?? DEFAULT_KEYCHAIN_SESSION_KEY;
        this.expectedPkceRedirectUri = buildExpectedPkceRedirectUri(options.ProtocolScheme);
        this.now = options.Now ?? (() => Date.now());
        this.httpClient = options.HttpClient ?? defaultAuthHttpClient;
        this.discoveryHttpClient = options.DiscoveryHttpClient ?? defaultAuthDiscoveryHttpClient;
        if (options.InitialScopeKey !== undefined) {
            this.SetActiveScope(options.InitialScopeKey);
        }
    }

    /** Active workspace partition scope key currently isolating keychain reads/writes, or `null` for the legacy unscoped key. */
    public get ActiveScope(): string | null {
        return this.activeScopeKey;
    }

    /** Sets the active workspace partition scope key in main process (never accepts untrusted renderer keys). */
    public SetActiveScope(scopeKey: string | null): void {
        if (scopeKey === null) {
            this.activeScopeKey = null;
            return;
        }
        const trimmed = scopeKey.trim();
        this.activeScopeKey = trimmed.length > 0 ? SanitizeKeychainScopeKey(trimmed) : null;
    }

    /** Active OAuth 2.0 PKCE callback URI expected for this desktop shell build (`<scheme>://auth/callback`). */
    public get ExpectedPkceRedirectUri(): string {
        return this.expectedPkceRedirectUri;
    }

    /** Decrypts and validates the persisted PKCE session from OS keychain storage for the active or explicit workspace scope. */
    public async GetSession(scopeKey?: string | null): Promise<ShellAuthSession | null> {
        const key = this.resolveStorageKey(scopeKey);
        const encodedCiphertext = await this.stateStore.ReadItem(key);
        if (!encodedCiphertext) {
            return null;
        }
        this.assertEncryptionAvailable();
        const encryptedBytes = Uint8Array.from(Buffer.from(encodedCiphertext, 'base64'));
        let decryptedJson: string;
        try {
            decryptedJson = this.safeStorage.DecryptString(encryptedBytes);
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'safeStorage decryption failed';
            throw new KeychainAuthError(`Failed to decrypt keychain session: ${msg}`);
        }
        const parsed = parseSessionJson(decryptedJson);
        if (!parsed) {
            return null;
        }
        if (parsed.ExpiresAtEpochMs <= this.now() + DEFAULT_CLOCK_SKEW_MS) {
            await this.ClearSession(scopeKey);
            return null;
        }
        return parsed;
    }

    /** Encrypts and persists a PKCE session exclusively via Electron `safeStorage` under the active or explicit workspace scope. */
    public async SaveSession(session: ShellAuthSession, scopeKey?: string | null): Promise<void> {
        if (!isValidShellAuthSession(session)) {
            throw new KeychainAuthError('Cannot persist malformed ShellAuthSession.');
        }
        this.assertEncryptionAvailable();
        const serialized = JSON.stringify(session);
        const encryptedBytes = this.safeStorage.EncryptString(serialized);
        const encodedCiphertext = Buffer.from(encryptedBytes).toString('base64');
        await this.stateStore.WriteItem(this.resolveStorageKey(scopeKey), encodedCiphertext);
    }

    /** Removes any persisted session from keychain storage for the active or explicit workspace scope. */
    public async ClearSession(scopeKey?: string | null): Promise<void> {
        await this.stateStore.DeleteItem(this.resolveStorageKey(scopeKey));
    }

    /** Returns `true` iff a non-expired encrypted PKCE session exists in keychain storage for the active or explicit workspace scope. */
    public async IsAuthenticated(scopeKey?: string | null): Promise<boolean> {
        const session = await this.GetSession(scopeKey);
        return session !== null;
    }

    /** Builds an OAuth 2.0 Authorization Code + PKCE S256 URL and ephemeral verifier pair. */
    public async StartPkceLogin(request: PkceAuthorizationRequest): Promise<PkceAuthorizationResult> {
        const parsedEndpoint = parseHttpsOrLoopbackUrl(request.AuthorizationEndpoint, 'AuthorizationEndpoint');
        const { CodeVerifier, CodeChallenge } = CreatePkcePair();
        const state = EncodeBase64Url(randomBytes(PKCE_STATE_BYTE_LENGTH));

        parsedEndpoint.searchParams.set('response_type', 'code');
        parsedEndpoint.searchParams.set('client_id', request.ClientId);
        parsedEndpoint.searchParams.set('redirect_uri', request.RedirectUri);
        parsedEndpoint.searchParams.set('scope', request.Scope);
        parsedEndpoint.searchParams.set('state', state);
        parsedEndpoint.searchParams.set('code_challenge', CodeChallenge);
        parsedEndpoint.searchParams.set('code_challenge_method', 'S256');
        if (request.Audience) {
            parsedEndpoint.searchParams.set('audience', request.Audience);
        }

        return {
            AuthorizationUrl: parsedEndpoint.toString(),
            State: state,
            CodeVerifier,
            CodeChallenge,
        };
    }

    /**
     * Resolves OIDC authorization & token endpoints, generates RFC 7636 PKCE S256 + CSRF `state`,
     * and retains the ephemeral `CodeVerifier` strictly inside main-process memory until
     * {@link HandleAuthCallback} completes the code exchange.
     */
    public async BeginInteractivePkceLogin(
        request: DesktopPkceStartRequest,
        scopeKey?: string | null
    ): Promise<InteractivePkceStartResult> {
        this.pruneExpiredPkceFlows();
        const clientId = request.ClientId.trim();
        if (!clientId) {
            throw new KeychainAuthError('ClientId is required to start OAuth PKCE login.');
        }
        const serverUrl = ValidateDesktopServerUrl(request.ServerUrl);
        const redirectUri = validatePkceRedirectUri(
            request.RedirectUri ?? this.expectedPkceRedirectUri,
            this.expectedPkceRedirectUri
        );
        const scope = request.Scope?.trim() || DEFAULT_PKCE_SCOPE;
        const endpoints = await this.resolveOidcEndpoints(request);

        const pkce = await this.StartPkceLogin({
            AuthorizationEndpoint: endpoints.AuthorizationEndpoint,
            ClientId: clientId,
            RedirectUri: redirectUri,
            Scope: scope,
            Provider: request.Provider,
            Audience: request.Audience,
        });

        const resolvedScope = this.normalizeEffectiveScope(scopeKey);
        this.pendingPkceFlows.set(pkce.State, {
            State: pkce.State,
            CodeVerifier: pkce.CodeVerifier,
            TokenEndpoint: endpoints.TokenEndpoint,
            ClientId: clientId,
            RedirectUri: redirectUri,
            Provider: request.Provider,
            ServerUrl: serverUrl,
            ScopeKey: resolvedScope,
            CreatedAtEpochMs: this.now(),
        });

        return {
            AuthorizationUrl: pkce.AuthorizationUrl,
            Provider: request.Provider,
            ServerUrl: serverUrl,
        };
    }

    /**
     * Completes an in-flight interactive PKCE flow upon receiving an `mj://auth/callback` deep link.
     * Consumes the pending CSRF `State` entry (single-use), exchanges the code with `code_verifier`,
     * and persists the resulting session + `ServerUrl` in Electron `safeStorage`.
     */
    public async HandleAuthCallback(callback: DesktopPkceCallbackInput): Promise<ShellAuthSession> {
        this.pruneExpiredPkceFlows();
        const state = callback.State?.trim() ?? '';
        if (callback.Error) {
            if (state) {
                this.pendingPkceFlows.delete(state);
            }
            const desc = callback.ErrorDescription ? `: ${callback.ErrorDescription}` : '';
            throw new KeychainAuthError(`OAuth provider rejected sign-in (${callback.Error}${desc}).`);
        }
        if (!state) {
            throw new KeychainAuthError('OAuth callback is missing required CSRF state parameter.');
        }
        const pending = this.pendingPkceFlows.get(state);
        if (!pending) {
            throw new KeychainAuthError('OAuth callback state is unknown or expired; rejecting exchange.');
        }
        this.pendingPkceFlows.delete(state);

        const code = callback.Code?.trim() ?? '';
        if (!code) {
            throw new KeychainAuthError('OAuth callback is missing required authorization code.');
        }

        return this.CompletePkceExchange({
            TokenEndpoint: pending.TokenEndpoint,
            ClientId: pending.ClientId,
            RedirectUri: pending.RedirectUri,
            Code: code,
            CodeVerifier: pending.CodeVerifier,
            ExpectedState: pending.State,
            ReceivedState: state,
            Provider: pending.Provider,
            ServerUrl: pending.ServerUrl,
            ScopeKey: pending.ScopeKey,
        });
    }

    /** Validates OAuth state, exchanges the authorization code with PKCE verifier, and persists via safeStorage. */
    public async CompletePkceExchange(params: PkceExchangeParams): Promise<ShellAuthSession> {
        if (!params.ExpectedState || params.ExpectedState !== params.ReceivedState) {
            throw new KeychainAuthError('PKCE OAuth state mismatch; rejecting token exchange.');
        }
        if (!params.Code.trim() || !params.CodeVerifier.trim()) {
            throw new KeychainAuthError('PKCE authorization code and codeVerifier are required.');
        }
        const validatedServerUrl = params.ServerUrl ? ValidateDesktopServerUrl(params.ServerUrl) : undefined;

        const tokenUrl = parseHttpsOrLoopbackUrl(params.TokenEndpoint, 'TokenEndpoint');
        const body = new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: params.ClientId,
            redirect_uri: params.RedirectUri,
            code: params.Code,
            code_verifier: params.CodeVerifier,
        }).toString();

        const response = await this.httpClient(tokenUrl.toString(), {
            Method: 'POST',
            Headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            Body: body,
        });
        if (!response.Ok) {
            throw new KeychainAuthError(`PKCE token exchange failed with HTTP ${response.Status}.`);
        }

        const tokenJson = await response.Json();
        const accessToken = Reflect.get(tokenJson, 'access_token');
        if (typeof accessToken !== 'string' || accessToken.trim().length === 0) {
            throw new KeychainAuthError('PKCE token endpoint response omitted access_token.');
        }
        const expiresInRaw = Reflect.get(tokenJson, 'expires_in');
        const expiresInSec = typeof expiresInRaw === 'number' && Number.isFinite(expiresInRaw) && expiresInRaw > 0 ? expiresInRaw : 3600;
        const refreshTokenRaw = Reflect.get(tokenJson, 'refresh_token');
        const idTokenRaw = Reflect.get(tokenJson, 'id_token');
        const scopeRaw = Reflect.get(tokenJson, 'scope');
        const tokenTypeRaw = Reflect.get(tokenJson, 'token_type');

        const issuedAt = this.now();
        const session: ShellAuthSession = {
            AccessToken: accessToken,
            RefreshToken: typeof refreshTokenRaw === 'string' ? refreshTokenRaw : undefined,
            IdToken: typeof idTokenRaw === 'string' ? idTokenRaw : undefined,
            ExpiresAtEpochMs: issuedAt + expiresInSec * 1000,
            TokenType: typeof tokenTypeRaw === 'string' ? tokenTypeRaw : 'Bearer',
            Scope: typeof scopeRaw === 'string' ? scopeRaw : undefined,
            Provider: params.Provider,
            ...(validatedServerUrl ? { ServerUrl: validatedServerUrl } : {}),
            IssuedAtEpochMs: issuedAt,
        };
        await this.SaveSession(session, params.ScopeKey);
        return session;
    }

    private normalizeEffectiveScope(scopeKey?: string | null): string | null {
        if (scopeKey === null) {
            return null;
        }
        if (scopeKey !== undefined) {
            const trimmed = scopeKey.trim();
            return trimmed.length > 0 ? SanitizeKeychainScopeKey(trimmed) : null;
        }
        return this.activeScopeKey;
    }

    private resolveStorageKey(scopeKey?: string | null): string {
        const effectiveScope = this.normalizeEffectiveScope(scopeKey);
        return effectiveScope ? BuildScopedKeychainSessionKey(effectiveScope, this.storageKey) : this.storageKey;
    }

    private async resolveOidcEndpoints(
        request: DesktopPkceStartRequest
    ): Promise<{ AuthorizationEndpoint: string; TokenEndpoint: string }> {
        if (request.AuthorizationEndpoint && request.TokenEndpoint) {
            return {
                AuthorizationEndpoint: parseHttpsOrLoopbackUrl(request.AuthorizationEndpoint, 'AuthorizationEndpoint').toString(),
                TokenEndpoint: parseHttpsOrLoopbackUrl(request.TokenEndpoint, 'TokenEndpoint').toString(),
            };
        }
        const rawIssuer = request.Issuer?.trim();
        if (!rawIssuer) {
            throw new KeychainAuthError('OAuth PKCE login requires either Issuer or explicit AuthorizationEndpoint and TokenEndpoint.');
        }
        const issuerUrl = parseHttpsOrLoopbackUrl(rawIssuer, 'Issuer');
        const baseIssuer = issuerUrl.toString().replace(/\/+$/, '');
        const discovered = await this.tryDiscoverOidcEndpoints(baseIssuer);
        if (discovered) {
            return {
                AuthorizationEndpoint: request.AuthorizationEndpoint
                    ? parseHttpsOrLoopbackUrl(request.AuthorizationEndpoint, 'AuthorizationEndpoint').toString()
                    : discovered.AuthorizationEndpoint,
                TokenEndpoint: request.TokenEndpoint
                    ? parseHttpsOrLoopbackUrl(request.TokenEndpoint, 'TokenEndpoint').toString()
                    : discovered.TokenEndpoint,
            };
        }
        return deriveFallbackProviderEndpoints(baseIssuer, request.Provider);
    }

    private async tryDiscoverOidcEndpoints(
        baseIssuer: string
    ): Promise<{ AuthorizationEndpoint: string; TokenEndpoint: string } | null> {
        const discoveryUrl = `${baseIssuer}/.well-known/openid-configuration`;
        try {
            const response = await this.discoveryHttpClient(discoveryUrl);
            if (!response.Ok) {
                return null;
            }
            const doc = await response.Json();
            const authEp = Reflect.get(doc, 'authorization_endpoint');
            const tokenEp = Reflect.get(doc, 'token_endpoint');
            if (typeof authEp === 'string' && typeof tokenEp === 'string') {
                return {
                    AuthorizationEndpoint: parseHttpsOrLoopbackUrl(authEp, 'authorization_endpoint').toString(),
                    TokenEndpoint: parseHttpsOrLoopbackUrl(tokenEp, 'token_endpoint').toString(),
                };
            }
            return null;
        } catch {
            return null;
        }
    }

    private pruneExpiredPkceFlows(): void {
        const cutoff = this.now() - DEFAULT_PKCE_FLOW_TTL_MS;
        for (const [state, flow] of this.pendingPkceFlows.entries()) {
            if (flow.CreatedAtEpochMs < cutoff) {
                this.pendingPkceFlows.delete(state);
            }
        }
    }

    private assertEncryptionAvailable(): void {
        if (!this.safeStorage.IsEncryptionAvailable()) {
            throw new KeychainAuthError(
                'Electron safeStorage encryption is unavailable; refusing to persist unencrypted tokens.'
            );
        }
    }
}

async function defaultAuthHttpClient(
    url: string,
    init: { Method: 'POST'; Headers: Record<string, string>; Body: string }
): Promise<AuthHttpResponse> {
    const res = await fetch(url, {
        method: init.Method,
        headers: init.Headers,
        body: init.Body,
    });
    return {
        Ok: res.ok,
        Status: res.status,
        Json: async () => (await res.json()) as JsonObject,
    };
}

async function defaultAuthDiscoveryHttpClient(url: string): Promise<AuthHttpResponse> {
    const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
    });
    return {
        Ok: res.ok,
        Status: res.status,
        Json: async () => (await res.json()) as JsonObject,
    };
}

function stripTrailingChar(value: string, char: string): string {
    let end = value.length;
    while (end > 0 && value[end - 1] === char) {
        end--;
    }
    return value.slice(0, end);
}

function buildExpectedPkceRedirectUri(rawScheme?: string): string {
    const cleaned = typeof rawScheme === 'string' ? stripTrailingChar(rawScheme.trim().toLowerCase(), ':') : '';
    if (cleaned && VALID_PKCE_SCHEME_REGEX.test(cleaned)) {
        return `${cleaned}://auth/callback`;
    }
    return DEFAULT_PKCE_REDIRECT_URI;
}

function validatePkceRedirectUri(rawRedirect: string, expectedRedirectUri: string): string {
    const trimmed = rawRedirect.trim();
    if (trimmed !== expectedRedirectUri) {
        throw new KeychainAuthError(`Unsupported desktop PKCE RedirectUri "${rawRedirect}"; expected "${expectedRedirectUri}".`);
    }
    return trimmed;
}

function deriveFallbackProviderEndpoints(
    baseIssuer: string,
    provider: DesktopAuthProvider
): { AuthorizationEndpoint: string; TokenEndpoint: string } {
    if (provider === 'entra' || /\/v2\.0$/i.test(baseIssuer)) {
        const tenantBase = baseIssuer.replace(/\/v2\.0$/i, '');
        return {
            AuthorizationEndpoint: `${tenantBase}/oauth2/v2.0/authorize`,
            TokenEndpoint: `${tenantBase}/oauth2/v2.0/token`,
        };
    }
    if (provider === 'auth0') {
        return {
            AuthorizationEndpoint: `${baseIssuer}/authorize`,
            TokenEndpoint: `${baseIssuer}/oauth/token`,
        };
    }
    throw new KeychainAuthError(
        `OIDC discovery failed for issuer "${baseIssuer}" and explicit AuthorizationEndpoint/TokenEndpoint were not provided.`
    );
}

function parseHttpsOrLoopbackUrl(raw: string, label: string): URL {
    let parsed: URL;
    try {
        parsed = new URL(raw.trim());
    } catch {
        throw new KeychainAuthError(`Invalid ${label} URL "${raw}".`);
    }
    const isLoopback =
        parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
        throw new KeychainAuthError(`${label} must use https:// (or loopback http://localhost).`);
    }
    return parsed;
}

function isValidShellAuthSession(value: RuntimeValue): value is ShellAuthSession {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const accessToken = Reflect.get(value, 'AccessToken');
    const expiresAt = Reflect.get(value, 'ExpiresAtEpochMs');
    const provider = Reflect.get(value, 'Provider');
    const serverUrl = Reflect.get(value, 'ServerUrl');
    if (serverUrl !== undefined) {
        if (typeof serverUrl !== 'string' || !isValidHttpsOrLoopbackUrl(serverUrl)) {
            return false;
        }
    }
    return (
        typeof accessToken === 'string' &&
        accessToken.trim().length > 0 &&
        typeof expiresAt === 'number' &&
        Number.isFinite(expiresAt) &&
        (provider === 'auth0' || provider === 'entra' || provider === 'oidc')
    );
}

function isValidHttpsOrLoopbackUrl(raw: string): boolean {
    try {
        parseHttpsOrLoopbackUrl(raw, 'ServerUrl');
        return true;
    } catch {
        return false;
    }
}

function parseSessionJson(rawJson: string): ShellAuthSession | null {
    try {
        const parsed = JSON.parse(rawJson) as RuntimeValue;
        return isValidShellAuthSession(parsed) ? parsed : null;
    } catch {
        return null;
    }
}
