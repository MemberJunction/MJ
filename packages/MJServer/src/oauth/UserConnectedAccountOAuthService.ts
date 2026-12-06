import crypto from 'node:crypto';
import { type IMetadataProvider, LogError, LogStatus, type UserInfo } from '@memberjunction/core';
import { SafeJSONParse, TrimTrailingSlashes, UUIDsEqual } from '@memberjunction/global';
import {
    CONNECTED_ACCOUNT_PROVIDER_CATALOG,
    DefaultUserConnectedAccountOAuthStore,
    NormalizeConnectedAccountProvider,
    type ConnectedAccountProviderDescriptor,
    type ConnectedAccountProviderName,
    type ConnectedAccountProviderSlug,
    type IUserConnectedAccountOAuthStore,
    type VerifiedOAuthProfile,
} from './UserConnectedAccountOAuthStore.js';

export {
    CONNECTED_ACCOUNT_PROVIDER_CATALOG,
    DefaultUserConnectedAccountOAuthStore,
    NormalizeConnectedAccountProvider,
    type ConnectedAccountProviderDescriptor,
    type ConnectedAccountProviderName,
    type ConnectedAccountProviderSlug,
    type IUserConnectedAccountOAuthStore,
    type PersistedConnectedAccountTokenInput,
    type VerifiedOAuthProfile,
} from './UserConnectedAccountOAuthStore.js';

/** Resolved org-level OAuth client application configuration for one provider. */
export interface ResolvedOAuthProviderAppConfig {
    readonly Provider: ConnectedAccountProviderName;
    readonly Slug: ConnectedAccountProviderSlug;
    readonly ClientId: string;
    readonly ClientSecret: string;
    readonly TenantId: string;
    readonly RedirectUri: string;
    readonly Scopes: string;
}

/** Public availability summary returned to Explorer UI so Connect buttons render accurately. */
export interface ConnectedAccountProviderAvailability {
    readonly Provider: ConnectedAccountProviderName;
    readonly Slug: ConnectedAccountProviderSlug;
    readonly EnabledForOrg: boolean;
    readonly Configured: boolean;
    readonly Available: boolean;
}

/** Result returned by {@link UserConnectedAccountOAuthService.StartConnectFlow}. */
export interface StartConnectFlowResult {
    readonly AuthorizeUrl: string;
    readonly Provider: ConnectedAccountProviderName;
    readonly Slug: ConnectedAccountProviderSlug;
    readonly State: string;
    readonly ExpiresAt: Date;
}

/** Result returned by {@link UserConnectedAccountOAuthService.HandleCallback}. */
export interface HandleCallbackResult {
    readonly Success: boolean;
    readonly Provider: ConnectedAccountProviderName;
    readonly Slug: ConnectedAccountProviderSlug;
    readonly ConnectedAccountId?: string;
    readonly ExternalEmail?: string | null;
    readonly TargetOrigin?: string | null;
    readonly ErrorCode?: string;
    readonly ErrorMessage?: string;
}

/** Result returned by {@link UserConnectedAccountOAuthService.DisconnectAccount}. */
export interface DisconnectAccountResult {
    readonly Success: boolean;
    readonly Provider: ConnectedAccountProviderName;
    readonly DisconnectedCount: number;
    readonly PurgedTokenCount: number;
}

/** Injectable options for {@link UserConnectedAccountOAuthService}. */
export interface UserConnectedAccountOAuthServiceOptions {
    Store?: IUserConnectedAccountOAuthStore;
    FetchFn?: typeof fetch;
    HmacSecret?: string;
    ResolveRedirectUri?: (slug: ConnectedAccountProviderSlug) => string;
    NowFn?: () => number;
    MetadataProvider?: IMetadataProvider;
}

/** 10-minute PKCE/state TTL per OAuth 2.0 authorization code flow security best practices (RFC 6749). */
const DEFAULT_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
/** 32 bytes (256 bits) of CSPRNG entropy for PKCE code_verifier per RFC 7636 §4.1. */
const PKCE_VERIFIER_BYTE_LENGTH = 32;
/** 24 bytes (192 bits) of CSPRNG entropy for single-use OAuth state nonces. */
const STATE_NONCE_BYTE_LENGTH = 24;
/** Default Microsoft Entra ID multi-tenant authority segment when OAUTH_MICROSOFT365_TENANT_ID is unset. */
const DEFAULT_MICROSOFT_TENANT_ID = 'common';

interface SignedStatePayload {
    userId: string;
    provider: ConnectedAccountProviderName;
    slug: ConnectedAccountProviderSlug;
    nonce: string;
    exp: number;
    origin: string | null;
}

interface PendingPkceEntry {
    CodeVerifier: string;
    UserId: string;
    Provider: ConnectedAccountProviderName;
    Slug: ConnectedAccountProviderSlug;
    Origin: string | null;
    ExpiresAtMs: number;
}

interface RawTokenExchangeResponse {
    access_token?: string;
    refresh_token?: string;
    token_type?: string;
    expires_in?: number;
    scope?: string;
    ok?: boolean;
    error?: string;
    error_description?: string;
    authed_user?: {
        id?: string;
        access_token?: string;
        refresh_token?: string;
        token_type?: string;
        expires_in?: number;
        scope?: string;
    };
    team?: {
        id?: string;
        name?: string;
    };
}

let ephemeralFallbackSecret: string | null = null;
let warnedEphemeralSecret = false;

/** Generates a cryptographic RFC 7636 PKCE `S256` verifier/challenge pair. */
export function GeneratePkcePair(): { CodeVerifier: string; CodeChallenge: string } {
    const codeVerifier = crypto.randomBytes(PKCE_VERIFIER_BYTE_LENGTH).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    return { CodeVerifier: codeVerifier, CodeChallenge: codeChallenge };
}

function resolveDefaultHmacSecret(): string {
    const configured =
        process.env['MJ_OAUTH_STATE_HMAC_SECRET']?.trim() ||
        process.env['MJ_COMMS_HMAC_SECRET']?.trim();
    if (configured) {
        return configured;
    }
    if (!ephemeralFallbackSecret) {
        ephemeralFallbackSecret = crypto.randomBytes(PKCE_VERIFIER_BYTE_LENGTH).toString('hex');
    }
    if (!warnedEphemeralSecret) {
        warnedEphemeralSecret = true;
        LogError(
            '[UserConnectedAccountOAuth] MJ_OAUTH_STATE_HMAC_SECRET is not set; using an ephemeral per-process fallback secret. Configure MJ_OAUTH_STATE_HMAC_SECRET in production.'
        );
    }
    return ephemeralFallbackSecret;
}

/**
 * Per-user delegated OAuth 2.0 service (Calendly-style connect/callback/disconnect) supporting
 * Microsoft 365, Google, Slack, and Zoom with PKCE (S256), HMAC-SHA256 signed single-use state,
 * org-level availability gating, and `System`-only encrypted vault storage.
 */
export class UserConnectedAccountOAuthService {
    private readonly store: IUserConnectedAccountOAuthStore;
    private readonly fetchFn: typeof fetch;
    private readonly hmacSecretOverride?: string;
    private readonly resolveRedirectUriFn: (slug: ConnectedAccountProviderSlug) => string;
    private readonly nowFn: () => number;
    private readonly pendingFlows = new Map<string, PendingPkceEntry>();

    constructor(options?: UserConnectedAccountOAuthServiceOptions) {
        this.store = options?.Store ?? new DefaultUserConnectedAccountOAuthStore(options?.MetadataProvider);
        this.fetchFn = options?.FetchFn ?? globalThis.fetch.bind(globalThis);
        this.hmacSecretOverride = options?.HmacSecret;
        this.resolveRedirectUriFn =
            options?.ResolveRedirectUri ??
            ((slug) => {
                const base = TrimTrailingSlashes(process.env['MJAPI_PUBLIC_URL']?.trim() || 'http://localhost:4000');
                return `${base}/oauth/connected-accounts/${slug}/callback`;
            });
        this.nowFn = options?.NowFn ?? (() => Date.now());
    }

    /** Returns org enablement and client-credential readiness for every supported provider. */
    public async ListProviderAvailability(): Promise<ConnectedAccountProviderAvailability[]> {
        const results: ConnectedAccountProviderAvailability[] = [];
        for (const descriptor of CONNECTED_ACCOUNT_PROVIDER_CATALOG) {
            const enabledForOrg = await this.store.IsProviderEnabledForOrg(descriptor.Provider);
            const appConfig = await this.resolveProviderCredentialsOnly(descriptor);
            const configured = Boolean(appConfig);
            results.push({
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                EnabledForOrg: enabledForOrg,
                Configured: configured,
                Available: enabledForOrg && configured,
            });
        }
        return results;
    }

    /**
     * Resolves org-level OAuth client credentials and redirect URI for a provider.
     * Fails closed (returns `null`) when disabled for org or missing client credentials.
     */
    public async ResolveOAuthProviderAppConfig(
        rawProvider: string
    ): Promise<ResolvedOAuthProviderAppConfig | null> {
        const descriptor = NormalizeConnectedAccountProvider(rawProvider);
        if (!descriptor) {
            return null;
        }
        const enabledForOrg = await this.store.IsProviderEnabledForOrg(descriptor.Provider);
        if (!enabledForOrg) {
            return null;
        }
        const creds = await this.resolveProviderCredentialsOnly(descriptor);
        if (!creds) {
            return null;
        }
        return {
            Provider: descriptor.Provider,
            Slug: descriptor.Slug,
            ClientId: creds.ClientId,
            ClientSecret: creds.ClientSecret,
            TenantId: creds.TenantId,
            RedirectUri: this.resolveRedirectUriFn(descriptor.Slug),
            Scopes: descriptor.DefaultScopes,
        };
    }

    /** Starts an authenticated per-user delegated OAuth flow with PKCE S256 and signed single-use state. */
    public async StartConnectFlow(
        rawProvider: string,
        user: UserInfo,
        options?: { Origin?: string | null; Scopes?: string | null }
    ): Promise<StartConnectFlowResult> {
        if (!user?.ID?.trim()) {
            throw new Error('Authenticated user context is required to start OAuth connection flow.');
        }
        const appConfig = await this.ResolveOAuthProviderAppConfig(rawProvider);
        if (!appConfig) {
            throw new Error(
                `OAuth provider '${rawProvider}' is not enabled for this organization or is missing OAuth client credentials.`
            );
        }

        const nowMs = this.nowFn();
        this.evictExpiredPendingFlows(nowMs);

        const { CodeVerifier, CodeChallenge } = GeneratePkcePair();
        const nonce = crypto.randomBytes(STATE_NONCE_BYTE_LENGTH).toString('base64url');
        const expiresAtMs = nowMs + DEFAULT_OAUTH_STATE_TTL_MS;
        const origin = options?.Origin?.trim() || null;

        const payload: SignedStatePayload = {
            userId: user.ID,
            provider: appConfig.Provider,
            slug: appConfig.Slug,
            nonce,
            exp: expiresAtMs,
            origin,
        };
        const state = this.signState(payload);

        this.pendingFlows.set(nonce, {
            CodeVerifier: CodeVerifier,
            UserId: user.ID,
            Provider: appConfig.Provider,
            Slug: appConfig.Slug,
            Origin: origin,
            ExpiresAtMs: expiresAtMs,
        });

        const scopes = options?.Scopes?.trim() || appConfig.Scopes;
        const authorizeUrl = this.buildAuthorizeUrl(appConfig, scopes, state, CodeChallenge);

        return {
            AuthorizeUrl: authorizeUrl,
            Provider: appConfig.Provider,
            Slug: appConfig.Slug,
            State: state,
            ExpiresAt: new Date(expiresAtMs),
        };
    }

    /**
     * Handles the OAuth provider callback: verifies HMAC signature, expiry, provider match, and
     * single-use nonce; exchanges authorization code + PKCE verifier; fetches verified external
     * profile; and persists account + encrypted token vault strictly under `System`.
     */
    public async HandleCallback(
        rawProvider: string,
        code: string,
        state: string
    ): Promise<HandleCallbackResult> {
        const descriptor = NormalizeConnectedAccountProvider(rawProvider);
        if (!descriptor) {
            return {
                Success: false,
                Provider: 'Microsoft 365',
                Slug: 'microsoft365',
                ErrorCode: 'unsupported_provider',
                ErrorMessage: `Unsupported OAuth provider '${rawProvider}'.`,
            };
        }

        const verified = this.verifyAndConsumeState(state, descriptor);
        if (!verified.Ok || !verified.Entry) {
            return {
                Success: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                TargetOrigin: verified.Origin ?? null,
                ErrorCode: verified.ErrorCode ?? 'invalid_state',
                ErrorMessage: verified.ErrorMessage ?? 'Invalid OAuth state.',
            };
        }

        const appConfig = await this.ResolveOAuthProviderAppConfig(descriptor.Slug);
        if (!appConfig) {
            return {
                Success: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                TargetOrigin: verified.Entry.Origin,
                ErrorCode: 'provider_unavailable',
                ErrorMessage: `Provider '${descriptor.Provider}' is disabled for this organization or unconfigured.`,
            };
        }

        try {
            const exchanged = await this.exchangeAuthorizationCode(appConfig, code, verified.Entry.CodeVerifier);
            const profile = await this.fetchVerifiedProfile(appConfig, exchanged.AccessToken, exchanged.RawResponse);
            const saved = await this.store.UpsertConnectedAccountAndToken({
                UserId: verified.Entry.UserId,
                Provider: descriptor.Provider,
                Profile: profile,
                GrantedScopes: exchanged.GrantedScopes || appConfig.Scopes,
                AccessToken: exchanged.AccessToken,
                RefreshToken: exchanged.RefreshToken,
                TokenType: exchanged.TokenType,
                ExpiresAt: exchanged.ExpiresAt,
            });
            LogStatus(
                `[UserConnectedAccountOAuth] Connected ${descriptor.Provider} account (${saved.ConnectedAccountId}) for user ${verified.Entry.UserId}`
            );
            return {
                Success: true,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                ConnectedAccountId: saved.ConnectedAccountId,
                ExternalEmail: profile.ExternalEmail,
                TargetOrigin: verified.Entry.Origin,
            };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`[UserConnectedAccountOAuth] Callback failed for ${descriptor.Provider}: ${msg}`);
            return {
                Success: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                TargetOrigin: verified.Entry.Origin,
                ErrorCode: 'token_exchange_failed',
                ErrorMessage: msg,
            };
        }
    }

    /** Disconnects the authenticated user's own connected account for `rawProvider` and purges tokens. */
    public async DisconnectAccount(
        rawProvider: string,
        user: UserInfo
    ): Promise<DisconnectAccountResult> {
        if (!user?.ID?.trim()) {
            throw new Error('Authenticated user context is required to disconnect an account.');
        }
        const descriptor = NormalizeConnectedAccountProvider(rawProvider);
        if (!descriptor) {
            throw new Error(`Unsupported OAuth provider '${rawProvider}'.`);
        }
        const result = await this.store.DisconnectUserProvider(user.ID, descriptor.Provider);
        return {
            Success: true,
            Provider: descriptor.Provider,
            DisconnectedCount: result.DisconnectedCount,
            PurgedTokenCount: result.PurgedTokenCount,
        };
    }

    /** Signs a state payload using HMAC-SHA256. */
    private signState(payload: SignedStatePayload): string {
        const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
        const sig = crypto
            .createHmac('sha256', this.getHmacSecret())
            .update(encoded)
            .digest('base64url');
        return `${encoded}.${sig}`;
    }

    private verifyAndConsumeState(
        rawState: string,
        expectedDescriptor: ConnectedAccountProviderDescriptor
    ): {
        Ok: boolean;
        Entry?: PendingPkceEntry;
        ErrorCode?: string;
        ErrorMessage?: string;
        Origin?: string | null;
    } {
        const nowMs = this.nowFn();
        this.evictExpiredPendingFlows(nowMs);

        const parts = (rawState ?? '').split('.');
        if (parts.length !== 2 || !parts[0] || !parts[1]) {
            return { Ok: false, ErrorCode: 'invalid_state', ErrorMessage: 'Malformed OAuth state parameter.', Origin: null };
        }
        const [encoded, providedSig] = parts;
        const expectedSig = crypto
            .createHmac('sha256', this.getHmacSecret())
            .update(encoded)
            .digest('base64url');

        const providedBuf = Buffer.from(providedSig, 'utf8');
        const expectedBuf = Buffer.from(expectedSig, 'utf8');
        if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
            return { Ok: false, ErrorCode: 'invalid_state_signature', ErrorMessage: 'OAuth state signature verification failed.', Origin: null };
        }

        const decodedJson = Buffer.from(encoded, 'base64url').toString('utf8');
        const payload = SafeJSONParse<SignedStatePayload>(decodedJson);
        if (!payload || !payload.nonce || !payload.userId || !payload.provider) {
            return { Ok: false, ErrorCode: 'invalid_state_payload', ErrorMessage: 'OAuth state payload is invalid.', Origin: null };
        }
        if (payload.provider !== expectedDescriptor.Provider || payload.slug !== expectedDescriptor.Slug) {
            return {
                Ok: false,
                ErrorCode: 'provider_mismatch',
                ErrorMessage: 'OAuth state provider does not match callback route.',
                Origin: payload.origin ?? null,
            };
        }
        if (typeof payload.exp !== 'number' || payload.exp <= nowMs) {
            this.pendingFlows.delete(payload.nonce);
            return {
                Ok: false,
                ErrorCode: 'state_expired',
                ErrorMessage: 'OAuth authorization session has expired. Please try connecting again.',
                Origin: payload.origin ?? null,
            };
        }

        const pending = this.pendingFlows.get(payload.nonce);
        // Consume immediately (single-use) so replayed callbacks are rejected fail-closed.
        this.pendingFlows.delete(payload.nonce);
        if (!pending || pending.ExpiresAtMs <= nowMs) {
            return {
                Ok: false,
                ErrorCode: 'state_replayed_or_unknown',
                ErrorMessage: 'OAuth authorization state was already used or is unknown.',
                Origin: payload.origin ?? null,
            };
        }
        if (!UUIDsEqual(pending.UserId, payload.userId) || pending.Provider !== expectedDescriptor.Provider) {
            return {
                Ok: false,
                ErrorCode: 'state_context_mismatch',
                ErrorMessage: 'OAuth state context mismatch.',
                Origin: payload.origin ?? null,
            };
        }
        return { Ok: true, Entry: pending };
    }

    private evictExpiredPendingFlows(nowMs: number): void {
        for (const [nonce, entry] of this.pendingFlows.entries()) {
            if (entry.ExpiresAtMs <= nowMs) {
                this.pendingFlows.delete(nonce);
            }
        }
    }

    private getHmacSecret(): string {
        return this.hmacSecretOverride?.trim() || resolveDefaultHmacSecret();
    }

    private async resolveProviderCredentialsOnly(
        descriptor: ConnectedAccountProviderDescriptor
    ): Promise<{ ClientId: string; ClientSecret: string; TenantId: string } | null> {
        const fromCreds = await this.store.ResolveCredentialAppConfig(descriptor);
        if (fromCreds?.ClientId && fromCreds?.ClientSecret) {
            return {
                ClientId: fromCreds.ClientId,
                ClientSecret: fromCreds.ClientSecret,
                TenantId: fromCreds.TenantId || DEFAULT_MICROSOFT_TENANT_ID,
            };
        }
        const clientId = process.env[`${descriptor.EnvPrefix}_CLIENT_ID`]?.trim() ?? '';
        const clientSecret = process.env[`${descriptor.EnvPrefix}_CLIENT_SECRET`]?.trim() ?? '';
        const tenantId =
            process.env[`${descriptor.EnvPrefix}_TENANT_ID`]?.trim() || DEFAULT_MICROSOFT_TENANT_ID;
        if (!clientId || !clientSecret) {
            return null;
        }
        return { ClientId: clientId, ClientSecret: clientSecret, TenantId: tenantId };
    }

    private buildAuthorizeUrl(
        config: ResolvedOAuthProviderAppConfig,
        scopes: string,
        state: string,
        codeChallenge: string
    ): string {
        switch (config.Provider) {
            case 'Microsoft 365': {
                const url = new URL(
                    `https://login.microsoftonline.com/${encodeURIComponent(config.TenantId)}/oauth2/v2.0/authorize`
                );
                url.searchParams.set('client_id', config.ClientId);
                url.searchParams.set('response_type', 'code');
                url.searchParams.set('redirect_uri', config.RedirectUri);
                url.searchParams.set('response_mode', 'query');
                url.searchParams.set('scope', scopes);
                url.searchParams.set('state', state);
                url.searchParams.set('code_challenge', codeChallenge);
                url.searchParams.set('code_challenge_method', 'S256');
                url.searchParams.set('prompt', 'select_account');
                return url.toString();
            }
            case 'Google': {
                const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
                url.searchParams.set('client_id', config.ClientId);
                url.searchParams.set('response_type', 'code');
                url.searchParams.set('redirect_uri', config.RedirectUri);
                url.searchParams.set('scope', scopes);
                url.searchParams.set('state', state);
                url.searchParams.set('code_challenge', codeChallenge);
                url.searchParams.set('code_challenge_method', 'S256');
                url.searchParams.set('access_type', 'offline');
                url.searchParams.set('prompt', 'consent');
                return url.toString();
            }
            case 'Slack': {
                const url = new URL('https://slack.com/oauth/v2/authorize');
                url.searchParams.set('client_id', config.ClientId);
                url.searchParams.set('redirect_uri', config.RedirectUri);
                url.searchParams.set('user_scope', scopes);
                url.searchParams.set('state', state);
                url.searchParams.set('code_challenge', codeChallenge);
                url.searchParams.set('code_challenge_method', 'S256');
                return url.toString();
            }
            case 'Zoom': {
                const url = new URL('https://zoom.us/oauth/authorize');
                url.searchParams.set('client_id', config.ClientId);
                url.searchParams.set('response_type', 'code');
                url.searchParams.set('redirect_uri', config.RedirectUri);
                url.searchParams.set('scope', scopes);
                url.searchParams.set('state', state);
                url.searchParams.set('code_challenge', codeChallenge);
                url.searchParams.set('code_challenge_method', 'S256');
                return url.toString();
            }
        }
    }

    private async exchangeAuthorizationCode(
        config: ResolvedOAuthProviderAppConfig,
        code: string,
        codeVerifier: string
    ): Promise<{
        AccessToken: string;
        RefreshToken: string | null;
        TokenType: string;
        GrantedScopes: string;
        ExpiresAt: Date | null;
        RawResponse: RawTokenExchangeResponse;
    }> {
        const body = new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: config.RedirectUri,
            code_verifier: codeVerifier,
        });
        const headers: Record<string, string> = {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
        };

        let tokenUrl: string;
        if (config.Provider === 'Microsoft 365') {
            tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(config.TenantId)}/oauth2/v2.0/token`;
            body.set('client_id', config.ClientId);
            body.set('client_secret', config.ClientSecret);
        } else if (config.Provider === 'Google') {
            tokenUrl = 'https://oauth2.googleapis.com/token';
            body.set('client_id', config.ClientId);
            body.set('client_secret', config.ClientSecret);
        } else if (config.Provider === 'Slack') {
            tokenUrl = 'https://slack.com/api/oauth.v2.access';
            body.set('client_id', config.ClientId);
            body.set('client_secret', config.ClientSecret);
        } else {
            tokenUrl = 'https://zoom.us/oauth/token';
            const basic = Buffer.from(`${config.ClientId}:${config.ClientSecret}`, 'utf8').toString('base64');
            headers['Authorization'] = `Basic ${basic}`;
        }

        const resp = await this.fetchFn(tokenUrl, { method: 'POST', headers, body: body.toString() });
        const data = (await resp.json()) as RawTokenExchangeResponse;
        if (!resp.ok || data.ok === false || data.error) {
            throw new Error(
                `OAuth token exchange failed (${resp.status}): ${data.error_description || data.error || 'unknown error'}`
            );
        }

        const accessToken = (
            config.Provider === 'Slack' ? data.authed_user?.access_token ?? data.access_token : data.access_token
        )?.trim();
        if (!accessToken) {
            throw new Error(`OAuth token exchange for ${config.Provider} returned no access_token.`);
        }
        const refreshToken =
            (config.Provider === 'Slack'
                ? data.authed_user?.refresh_token ?? data.refresh_token
                : data.refresh_token
            )?.trim() || null;
        const tokenType =
            (config.Provider === 'Slack' ? data.authed_user?.token_type ?? data.token_type : data.token_type)?.trim() ||
            'Bearer';
        const grantedScopes =
            (config.Provider === 'Slack' ? data.authed_user?.scope ?? data.scope : data.scope)?.trim() || '';
        const expiresInSec =
            config.Provider === 'Slack' ? data.authed_user?.expires_in ?? data.expires_in : data.expires_in;
        const expiresAt =
            typeof expiresInSec === 'number' && Number.isFinite(expiresInSec) && expiresInSec > 0
                ? new Date(this.nowFn() + expiresInSec * 1000)
                : null;

        return {
            AccessToken: accessToken,
            RefreshToken: refreshToken,
            TokenType: tokenType,
            GrantedScopes: grantedScopes,
            ExpiresAt: expiresAt,
            RawResponse: data,
        };
    }

    private async fetchVerifiedProfile(
        config: ResolvedOAuthProviderAppConfig,
        accessToken: string,
        rawTokenResponse: RawTokenExchangeResponse
    ): Promise<VerifiedOAuthProfile> {
        const authHeaders = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };

        if (config.Provider === 'Microsoft 365') {
            const resp = await this.fetchFn('https://graph.microsoft.com/v1.0/me', { headers: authHeaders });
            if (!resp.ok) {
                throw new Error(`Microsoft Graph /v1.0/me failed with HTTP ${resp.status}.`);
            }
            const me = (await resp.json()) as {
                id?: string;
                mail?: string | null;
                userPrincipalName?: string | null;
                displayName?: string | null;
            };
            const externalId = me.id?.trim();
            if (!externalId) {
                throw new Error('Microsoft Graph /v1.0/me returned no user id.');
            }
            return {
                ExternalAccountId: externalId,
                ExternalEmail: (me.mail || me.userPrincipalName || '').trim() || null,
                DisplayName: me.displayName?.trim() || null,
                TenantId: config.TenantId !== DEFAULT_MICROSOFT_TENANT_ID ? config.TenantId : null,
            };
        }

        if (config.Provider === 'Google') {
            const resp = await this.fetchFn('https://www.googleapis.com/oauth2/v2/userinfo', { headers: authHeaders });
            if (!resp.ok) {
                throw new Error(`Google userinfo failed with HTTP ${resp.status}.`);
            }
            const info = (await resp.json()) as {
                id?: string;
                sub?: string;
                email?: string;
                name?: string;
                hd?: string;
            };
            const externalId = (info.id || info.sub || '').trim();
            if (!externalId) {
                throw new Error('Google userinfo returned no subject id.');
            }
            return {
                ExternalAccountId: externalId,
                ExternalEmail: info.email?.trim() || null,
                DisplayName: info.name?.trim() || null,
                TenantId: info.hd?.trim() || null,
            };
        }

        if (config.Provider === 'Slack') {
            const resp = await this.fetchFn('https://slack.com/api/auth.test', { headers: authHeaders });
            const info = resp.ok
                ? ((await resp.json()) as {
                      ok?: boolean;
                      user_id?: string;
                      user?: string;
                      team_id?: string;
                      team?: string;
                  })
                : {};
            const externalId = (info.user_id || rawTokenResponse.authed_user?.id || '').trim();
            if (!externalId) {
                throw new Error('Slack OAuth verification returned no user_id.');
            }
            return {
                ExternalAccountId: externalId,
                ExternalEmail: null,
                DisplayName: (info.user || rawTokenResponse.team?.name || '').trim() || null,
                TenantId: (info.team_id || rawTokenResponse.team?.id || '').trim() || null,
            };
        }

        // Zoom
        const resp = await this.fetchFn('https://api.zoom.us/v2/users/me', { headers: authHeaders });
        if (!resp.ok) {
            throw new Error(`Zoom /v2/users/me failed with HTTP ${resp.status}.`);
        }
        const zoomUser = (await resp.json()) as {
            id?: string;
            email?: string;
            first_name?: string;
            last_name?: string;
            account_id?: string;
        };
        const externalId = zoomUser.id?.trim();
        if (!externalId) {
            throw new Error('Zoom /v2/users/me returned no user id.');
        }
        const fullName = [zoomUser.first_name, zoomUser.last_name].filter(Boolean).join(' ').trim();
        return {
            ExternalAccountId: externalId,
            ExternalEmail: zoomUser.email?.trim() || null,
            DisplayName: fullName || null,
            TenantId: zoomUser.account_id?.trim() || null,
        };
    }
}
