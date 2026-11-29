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
    UserId?: string;
    Email?: string;
    IssuedAtEpochMs?: number;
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
}

/** Minimal fetch seam for PKCE token exchange without requiring live network calls in tests. */
export interface AuthHttpResponse {
    readonly Ok: boolean;
    readonly Status: number;
    Json(): Promise<JsonObject>;
}

/** Injectable HTTP transport used by {@link KeychainAuthAdapter.CompletePkceExchange}. */
export type AuthHttpClient = (url: string, init: { Method: 'POST'; Headers: Record<string, string>; Body: string }) => Promise<AuthHttpResponse>;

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
    readonly Now?: () => number;
    readonly HttpClient?: AuthHttpClient;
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
    private readonly now: () => number;
    private readonly httpClient: AuthHttpClient;

    constructor(options: KeychainAuthAdapterOptions) {
        this.safeStorage = options.SafeStorage;
        this.stateStore = options.StateStore;
        this.storageKey = options.StorageKey ?? DEFAULT_KEYCHAIN_SESSION_KEY;
        this.now = options.Now ?? (() => Date.now());
        this.httpClient = options.HttpClient ?? defaultAuthHttpClient;
    }

    /** Decrypts and validates the persisted PKCE session from OS keychain storage. */
    public async GetSession(): Promise<ShellAuthSession | null> {
        const encodedCiphertext = await this.stateStore.ReadItem(this.storageKey);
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
            await this.ClearSession();
            return null;
        }
        return parsed;
    }

    /** Encrypts and persists a PKCE session exclusively via Electron `safeStorage`. */
    public async SaveSession(session: ShellAuthSession): Promise<void> {
        if (!isValidShellAuthSession(session)) {
            throw new KeychainAuthError('Cannot persist malformed ShellAuthSession.');
        }
        this.assertEncryptionAvailable();
        const serialized = JSON.stringify(session);
        const encryptedBytes = this.safeStorage.EncryptString(serialized);
        const encodedCiphertext = Buffer.from(encryptedBytes).toString('base64');
        await this.stateStore.WriteItem(this.storageKey, encodedCiphertext);
    }

    /** Removes any persisted session from keychain storage. */
    public async ClearSession(): Promise<void> {
        await this.stateStore.DeleteItem(this.storageKey);
    }

    /** Returns `true` iff a non-expired encrypted PKCE session exists in keychain storage. */
    public async IsAuthenticated(): Promise<boolean> {
        const session = await this.GetSession();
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

    /** Validates OAuth state, exchanges the authorization code with PKCE verifier, and persists via safeStorage. */
    public async CompletePkceExchange(params: PkceExchangeParams): Promise<ShellAuthSession> {
        if (!params.ExpectedState || params.ExpectedState !== params.ReceivedState) {
            throw new KeychainAuthError('PKCE OAuth state mismatch; rejecting token exchange.');
        }
        if (!params.Code.trim() || !params.CodeVerifier.trim()) {
            throw new KeychainAuthError('PKCE authorization code and codeVerifier are required.');
        }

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
            IssuedAtEpochMs: issuedAt,
        };
        await this.SaveSession(session);
        return session;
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

function parseHttpsOrLoopbackUrl(raw: string, label: string): URL {
    let parsed: URL;
    try {
        parsed = new URL(raw.trim());
    } catch {
        throw new KeychainAuthError(`Invalid ${label} URL "${raw}".`);
    }
    const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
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
    return (
        typeof accessToken === 'string' &&
        accessToken.trim().length > 0 &&
        typeof expiresAt === 'number' &&
        Number.isFinite(expiresAt) &&
        (provider === 'auth0' || provider === 'entra' || provider === 'oidc')
    );
}

function parseSessionJson(rawJson: string): ShellAuthSession | null {
    try {
        const parsed = JSON.parse(rawJson) as RuntimeValue;
        return isValidShellAuthSession(parsed) ? parsed : null;
    } catch {
        return null;
    }
}
