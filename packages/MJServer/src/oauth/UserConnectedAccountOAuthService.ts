import crypto from 'node:crypto';
import { type IMetadataProvider, LogError, LogStatus, type UserInfo } from '@memberjunction/core';
import {
    type ConnectedAccountRevocationToken,
    RegisterConnectedAccountProviderRevoker,
} from '@memberjunction/core-entities-server';
import {
    IsMultiTenantEntraAuthority,
    IsValidMicrosoftTenantId,
    RedactOAuthSecrets,
    ResolveConnectedAccountOAuthAppCredentials,
} from '@memberjunction/core-actions';
import { SafeJSONParse, TrimTrailingSlashes, UUIDsEqual } from '@memberjunction/global';
import {
    AssertOAuthStateSecretConfigured,
    BuildSanitizedProviderAuthorizeRedirectUrl,
    FLOW_EXPIRATION_WINDOW_MS,
    GenerateBrowserBindingNonce,
    GeneratePkcePair,
    LAUNCH_TICKET_TTL_MS,
    OpenAndVerifySignedLaunchTicket,
    OpenAndVerifySignedOAuthState,
    SealSignedLaunchTicket,
    SealSignedOAuthState,
    STATE_NONCE_BYTE_LENGTH,
    VerifyBrowserBindingNonce,
} from './connectedAccountStateCrypto.js';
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
    AssertOAuthStateSecretConfigured,
    BuildSanitizedProviderAuthorizeRedirectUrl,
    COOKIE_EXPIRATION_SECONDS,
    GenerateBrowserBindingNonce,
    GeneratePkcePair,
    IsNonLoopbackPublicUrl,
    RequiresConfiguredOAuthStateSecret,
    VerifyBrowserBindingNonce,
} from './connectedAccountStateCrypto.js';
export {
    CONNECTED_ACCOUNT_PROVIDER_CATALOG,
    DefaultUserConnectedAccountOAuthStore,
    NormalizeConnectedAccountProvider,
    ValidateConnectedAccountClusterConfiguration,
    type ConnectedAccountProviderDescriptor,
    type ConnectedAccountProviderName,
    type ConnectedAccountProviderSlug,
    type ConnectPolicyCheckResult,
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
    readonly LaunchUrl: string;
    readonly Provider: ConnectedAccountProviderName;
    readonly Slug: ConnectedAccountProviderSlug;
    readonly State: string;
    readonly BrowserBindingNonce: string;
    readonly ExpiresAt: Date;
}

/** Result returned by {@link UserConnectedAccountOAuthService.RedeemLaunchTicket} (`M-1`). */
export interface RedeemLaunchTicketResult {
    readonly Ok: boolean;
    readonly Provider: ConnectedAccountProviderName;
    readonly Slug: ConnectedAccountProviderSlug;
    readonly AuthorizeUrl?: string;
    readonly BrowserBindingNonce?: string;
    readonly CallbackPath?: string;
    readonly ErrorCode?: string;
    readonly ErrorMessage?: string;
}

/** Result returned by {@link UserConnectedAccountOAuthService.VerifyCallbackState}. */
export interface VerifyCallbackStateResult {
    readonly Ok: boolean;
    readonly Provider: ConnectedAccountProviderName;
    readonly Slug: ConnectedAccountProviderSlug;
    readonly Origin: string | null;
    readonly ErrorCode?: string;
    readonly ErrorMessage?: string;
}

/** Result returned by {@link UserConnectedAccountOAuthService.CompleteConnectFlow}. */
export interface CompleteConnectFlowResult {
    readonly Success: boolean;
    readonly Provider: ConnectedAccountProviderName;
    readonly Slug: ConnectedAccountProviderSlug;
    readonly ConnectedAccountId?: string;
    readonly ExternalEmail?: string | null;
    readonly TargetOrigin?: string | null;
    readonly ErrorCode?: string;
    readonly ErrorMessage?: string;
    readonly StatusCode?: number;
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

/** Default Microsoft Entra ID multi-tenant segment when OAUTH_MICROSOFT365_TENANT_ID is unset. */
const DEFAULT_MICROSOFT_TENANT_ID = 'common';
const CREDENTIAL_SUBSYSTEM = 'UserConnectedAccountOAuth';
// ResourceGuard: Per-user active pending flow cap preventing single-user state flood without evicting other users.
const MAX_PENDING_FLOWS_PER_USER = 10;
// ResourceGuard: Global in-memory pending state ceiling preventing heap exhaustion under distributed floods.
const MAX_PENDING_OAUTH_FLOWS = 10_000;
// ResourceGuard: Bounded 10-minute replay-cache ceiling aligned with FLOW_EXPIRATION_WINDOW_MS.
const MAX_CONSUMED_NONCES = 50_000;
// ResourceGuard: Bounded 60-second single-use launch-ticket replay cache ceiling aligned with LAUNCH_TICKET_TTL_MS.
const LAUNCH_TICKET_REPLAY_CEILING = 50_000;
/** Timeout (ms) applied to all outbound OAuth token, revoke, and profile fetches (L-6). */
const OAUTH_HTTP_TIMEOUT_MS = 15_000;

interface PendingPkceEntry {
    CodeVerifier: string;
    CodeChallenge: string;
    UserId: string;
    Provider: ConnectedAccountProviderName;
    Slug: ConnectedAccountProviderSlug;
    Origin: string | null;
    ExpiresAtMs: number;
}

interface RawTokenExchangeResponse {
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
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

/** Redacts tokens, secrets, and auth headers before writing OAuth errors or messages to logs/responses. */
export function RedactSensitiveOAuthText(raw: string): string {
    return RedactOAuthSecrets(raw);
}

function validateMicrosoftTenantId(rawTenantId: string): string {
    const trimmed = rawTenantId.trim() || DEFAULT_MICROSOFT_TENANT_ID;
    if (!IsValidMicrosoftTenantId(trimmed)) {
        throw new Error('Invalid Microsoft 365 Tenant ID configuration.');
    }
    return trimmed;
}

/**
 * Per-user delegated OAuth 2.0 service (Calendly-style connect/callback/disconnect) supporting
 * Microsoft 365, Google, Slack, and Zoom with PKCE (S256), stateless HKDF/AES-256-GCM state across
 * MJServer replicas, browser-binding cookie verification (B1), org policy gates (B3), and
 * `System`-only encrypted vault storage.
 */
export class UserConnectedAccountOAuthService {
    private readonly store: IUserConnectedAccountOAuthStore;
    private readonly fetchFn: typeof fetch;
    private readonly hmacSecretOverride?: string;
    private readonly resolveRedirectUriFn: (slug: ConnectedAccountProviderSlug) => string;
    private readonly nowFn: () => number;
    private readonly metadataProvider?: IMetadataProvider;
    private readonly pendingFlows = new Map<string, PendingPkceEntry>();
    private readonly consumedNonces = new Map<string, number>();
    private readonly consumedLaunchTickets = new Map<string, number>();

    constructor(options?: UserConnectedAccountOAuthServiceOptions) {
        this.store = options?.Store ?? new DefaultUserConnectedAccountOAuthStore(options?.MetadataProvider);
        this.fetchFn = options?.FetchFn ?? globalThis.fetch.bind(globalThis);
        this.hmacSecretOverride = options?.HmacSecret;
        this.metadataProvider = options?.MetadataProvider;
        this.resolveRedirectUriFn =
            options?.ResolveRedirectUri ??
            ((slug) => {
                const base = TrimTrailingSlashes(process.env['MJAPI_PUBLIC_URL']?.trim() || 'http://localhost:4000');
                return `${base}/oauth/connected-accounts/${slug}/callback`;
            });
        this.nowFn = options?.NowFn ?? (() => Date.now());
    }

    /** Returns the callback URL pathname (`Path` scope for the `B1` browser-binding cookie). */
    public GetCallbackPath(slug: ConnectedAccountProviderSlug): string {
        try {
            return new URL(this.resolveRedirectUriFn(slug)).pathname || `/oauth/connected-accounts/${slug}/callback`;
        } catch (error) {
            LogError(
                `[UserConnectedAccountOAuth] Failed to parse redirect URI for cookie path (${slug}): ${RedactSensitiveOAuthText(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
            return `/oauth/connected-accounts/${slug}/callback`;
        }
    }

    /** Returns org enablement and client-credential readiness for every supported provider. */
    public async ListProviderAvailability(): Promise<ConnectedAccountProviderAvailability[]> {
        const results: ConnectedAccountProviderAvailability[] = [];
        for (const descriptor of CONNECTED_ACCOUNT_PROVIDER_CATALOG) {
            const enabledForOrg = await this.isProviderAllowedAtStart(descriptor.Provider);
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
        const enabledForOrg = await this.isProviderAllowedAtStart(descriptor.Provider);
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

    /** Starts an authenticated per-user delegated OAuth flow with PKCE S256, signed stateless state, and B1 browser-binding nonce. */
    public async StartConnectFlow(
        rawProvider: string,
        user: UserInfo,
        options?: { Origin?: string | null; Scopes?: string | null }
    ): Promise<StartConnectFlowResult> {
        if (!user?.ID?.trim()) {
            throw new Error('Authenticated user context is required to start OAuth connection flow.');
        }
        const descriptor = NormalizeConnectedAccountProvider(rawProvider);
        const appConfig = descriptor ? await this.ResolveOAuthProviderAppConfig(descriptor.Slug) : null;
        if (!descriptor || !appConfig) {
            throw new Error(
                `OAuth provider '${rawProvider}' is not enabled for this organization or is missing OAuth client credentials.`
            );
        }

        const nowMs = this.nowFn();
        this.evictExpiredFlowsAndNonces(nowMs);

        const { CodeVerifier, CodeChallenge } = GeneratePkcePair();
        const { Nonce: browserBindingNonce, Digest: browserBindingHash } = GenerateBrowserBindingNonce(
            this.hmacSecretOverride
        );
        const nonce = crypto.randomBytes(STATE_NONCE_BYTE_LENGTH).toString('base64url');
        const expiresAtMs = nowMs + FLOW_EXPIRATION_WINDOW_MS;
        const origin = options?.Origin?.trim() || null;

        // Build state exclusively from verified descriptor & CSPRNG values (never secret-bearing appConfig).
        const state = SealSignedOAuthState({
            HmacSecretOverride: this.hmacSecretOverride,
            UserId: user.ID,
            Provider: descriptor.Provider,
            Slug: descriptor.Slug,
            Nonce: nonce,
            ExpiresAtMs: expiresAtMs,
            Origin: origin,
            PkceValue: CodeVerifier,
            PkceChallenge: CodeChallenge,
            BrowserBindingHash: browserBindingHash,
        });
        const scopes = options?.Scopes?.trim() || descriptor.DefaultScopes;
        const authorizeUrl = this.buildAuthorizeUrl(appConfig, scopes, state, CodeChallenge);
        const launchNonce = crypto.randomBytes(STATE_NONCE_BYTE_LENGTH).toString('base64url');
        const launchTicket = SealSignedLaunchTicket({
            HmacSecretOverride: this.hmacSecretOverride,
            UserId: user.ID,
            Slug: descriptor.Slug,
            Nonce: launchNonce,
            ExpiresAtMs: nowMs + LAUNCH_TICKET_TTL_MS,
            AuthorizeUrl: authorizeUrl,
            BrowserBindingValue: browserBindingNonce,
        });
        const launchUrl = this.resolveStartRedirectUrl(descriptor.Slug, launchTicket);

        this.storePendingFlow(nonce, {
            CodeVerifier: CodeVerifier,
            CodeChallenge: CodeChallenge,
            UserId: user.ID,
            Provider: descriptor.Provider,
            Slug: descriptor.Slug,
            Origin: origin,
            ExpiresAtMs: expiresAtMs,
        });

        return {
            AuthorizeUrl: authorizeUrl,
            LaunchUrl: launchUrl,
            Provider: descriptor.Provider,
            Slug: descriptor.Slug,
            State: state,
            BrowserBindingNonce: browserBindingNonce,
            ExpiresAt: new Date(expiresAtMs),
        };
    }

    /**
     * Redeems a single-use short-lived popup launch ticket (`GET /:provider/start-redirect`) so the
     * `mj_oauth_cb` `SameSite=Lax` cookie is set on a first-party top-level navigation (M-1).
     */
    public async RedeemLaunchTicket(
        rawProvider: string,
        rawTicket: string
    ): Promise<RedeemLaunchTicketResult> {
        const descriptor = NormalizeConnectedAccountProvider(rawProvider);
        if (!descriptor) {
            return {
                Ok: false,
                Provider: 'Microsoft 365',
                Slug: 'microsoft365',
                ErrorCode: 'unsupported_provider',
                ErrorMessage: 'Unsupported OAuth provider.',
            };
        }

        const nowMs = this.nowFn();
        this.evictExpiredFlowsAndNonces(nowMs);

        const verified = OpenAndVerifySignedLaunchTicket({
            HmacSecretOverride: this.hmacSecretOverride,
            RawTicket: rawTicket,
            ExpectedSlug: descriptor.Slug,
            NowMs: nowMs,
        });
        if (!verified.Ok || !verified.Nonce || !verified.ExpiresAtMs || !verified.AuthorizeUrl || !verified.BrowserBindingValue) {
            return {
                Ok: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                ErrorCode: verified.ErrorCode ?? 'invalid_ticket',
                ErrorMessage: verified.ErrorMessage ?? 'Invalid OAuth launch ticket.',
            };
        }

        const sanitizedAuthorizeUrl = BuildSanitizedProviderAuthorizeRedirectUrl(descriptor.Slug, verified.AuthorizeUrl);
        if (!sanitizedAuthorizeUrl) {
            return {
                Ok: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                ErrorCode: 'invalid_ticket',
                ErrorMessage: 'Untrusted OAuth launch target host.',
            };
        }

        if (this.consumedLaunchTickets.has(verified.Nonce)) {
            return {
                Ok: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                ErrorCode: 'ticket_replayed',
                ErrorMessage: 'OAuth launch ticket was already used.',
            };
        }
        if (this.consumedLaunchTickets.size >= LAUNCH_TICKET_REPLAY_CEILING) {
            return {
                Ok: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                ErrorCode: 'too_many_active_flows',
                ErrorMessage: 'Server OAuth replay cache is temporarily full. Please try again shortly.',
            };
        }
        this.consumedLaunchTickets.set(verified.Nonce, verified.ExpiresAtMs);
        if (typeof this.store.ConsumeOAuthNonce === 'function') {
            const clusterAccepted = await this.store.ConsumeOAuthNonce(`launch:${verified.Nonce}`, verified.ExpiresAtMs);
            if (!clusterAccepted) {
                return {
                    Ok: false,
                    Provider: descriptor.Provider,
                    Slug: descriptor.Slug,
                    ErrorCode: 'ticket_replayed',
                    ErrorMessage: 'OAuth launch ticket was already used.',
                };
            }
        }

        return {
            Ok: true,
            Provider: descriptor.Provider,
            Slug: descriptor.Slug,
            AuthorizeUrl: verified.AuthorizeUrl,
            BrowserBindingNonce: verified.BrowserBindingValue,
            CallbackPath: this.GetCallbackPath(descriptor.Slug),
        };
    }

    private resolveStartRedirectUrl(slug: ConnectedAccountProviderSlug, ticket: string): string {
        const url = new URL(this.resolveRedirectUriFn(slug));
        const replaced = url.pathname.replace(/\/callback\/?$/i, '/start-redirect');
        url.pathname = replaced === url.pathname ? `${TrimTrailingSlashes(url.pathname)}/start-redirect` : replaced;
        url.search = '';
        url.hash = '';
        url.searchParams.set('ticket', ticket);
        return url.toString();
    }

    /**
     * Validates an OAuth callback's HMAC-signed state AND B1 browser-binding cookie (`mj_oauth_cb`)
     * statelessly across replicas WITHOUT consuming the nonce or exchanging the authorization code.
     */
    public async VerifyCallbackState(
        rawProvider: string,
        state: string,
        browserBindingNonce?: string | null
    ): Promise<VerifyCallbackStateResult> {
        const descriptor = NormalizeConnectedAccountProvider(rawProvider);
        if (!descriptor) {
            return {
                Ok: false,
                Provider: 'Microsoft 365',
                Slug: 'microsoft365',
                Origin: null,
                ErrorCode: 'unsupported_provider',
                ErrorMessage: 'Unsupported OAuth provider.',
            };
        }

        const verified = this.inspectState(state, descriptor);
        if (!verified.Ok || !verified.BrowserBindingHash) {
            return {
                Ok: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                Origin: verified.Origin ?? null,
                ErrorCode: verified.ErrorCode ?? 'invalid_state',
                ErrorMessage: verified.ErrorMessage ?? 'Invalid OAuth state.',
            };
        }

        // Security (B1): Tie callback strictly to the initiating browser's HttpOnly cookie.
        if (!VerifyBrowserBindingNonce(browserBindingNonce, verified.BrowserBindingHash, this.hmacSecretOverride)) {
            return {
                Ok: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                Origin: verified.Origin,
                ErrorCode: 'cookie_binding_mismatch',
                ErrorMessage:
                    'Authorization session cookie was missing or did not match the browser that started this flow.',
            };
        }

        const appConfig = await this.ResolveOAuthProviderAppConfig(descriptor.Slug);
        if (!appConfig) {
            return {
                Ok: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                Origin: verified.Origin,
                ErrorCode: 'provider_unavailable',
                ErrorMessage: 'This provider is disabled for your organization or unconfigured.',
            };
        }

        return {
            Ok: true,
            Provider: descriptor.Provider,
            Slug: descriptor.Slug,
            Origin: verified.Origin,
        };
    }

    /**
     * Completes a delegated OAuth connection inside an authenticated user session: validates HMAC
     * signature, AES-256-GCM PKCE box, expiry, provider match, and `UUIDsEqual(state.userId, user.ID)`
     * BEFORE consuming the single-use nonce, enforcing org domain/tenant policy, and saving to vault.
     */
    public async CompleteConnectFlow(
        rawProvider: string,
        user: UserInfo,
        code: string,
        state: string
    ): Promise<CompleteConnectFlowResult> {
        if (!user?.ID?.trim()) {
            return {
                Success: false,
                Provider: 'Microsoft 365',
                Slug: 'microsoft365',
                StatusCode: 401,
                ErrorCode: 'unauthorized',
                ErrorMessage: 'Authenticated user context is required to complete OAuth connection.',
            };
        }
        const descriptor = NormalizeConnectedAccountProvider(rawProvider);
        if (!descriptor) {
            return {
                Success: false,
                Provider: 'Microsoft 365',
                Slug: 'microsoft365',
                StatusCode: 400,
                ErrorCode: 'unsupported_provider',
                ErrorMessage: 'Unsupported OAuth provider.',
            };
        }
        const cleanCode = (code ?? '').trim();
        if (!cleanCode) {
            return {
                Success: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                StatusCode: 400,
                ErrorCode: 'invalid_request',
                ErrorMessage: 'Authorization code is required.',
            };
        }

        const verified = this.inspectState(state, descriptor);
        if (!verified.Ok || !verified.Nonce || !verified.UserId || !verified.CodeVerifier || !verified.ExpiresAtMs) {
            return {
                Success: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                StatusCode: 400,
                TargetOrigin: verified.Origin ?? null,
                ErrorCode: verified.ErrorCode ?? 'invalid_state',
                ErrorMessage: verified.ErrorMessage ?? 'Invalid OAuth state.',
            };
        }

        // Security (H-1): Bind completion strictly to the initiating MJ user session BEFORE consuming nonce or calling token endpoint.
        if (!UUIDsEqual(verified.UserId, user.ID)) {
            return {
                Success: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                StatusCode: 403,
                TargetOrigin: verified.Origin,
                ErrorCode: 'state_user_mismatch',
                ErrorMessage: 'OAuth authorization state does not belong to the signed-in user.',
            };
        }

        // Consume single-use nonce atomically BEFORE any external HTTP call or database write.
        const consumedOk = await this.consumeNonceAtomically(verified.Nonce, verified.ExpiresAtMs);
        if (!consumedOk) {
            return {
                Success: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                StatusCode: 400,
                TargetOrigin: verified.Origin,
                ErrorCode: 'state_replayed_or_unknown',
                ErrorMessage: 'OAuth authorization state was already used or is unknown.',
            };
        }

        const appConfig = await this.ResolveOAuthProviderAppConfig(descriptor.Slug);
        if (!appConfig) {
            return {
                Success: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                StatusCode: 403,
                TargetOrigin: verified.Origin,
                ErrorCode: 'provider_unavailable',
                ErrorMessage: 'This provider is disabled for your organization or unconfigured.',
            };
        }

        try {
            const exchanged = await this.exchangeAuthorizationCode(appConfig, cleanCode, verified.CodeVerifier);
            const profile = await this.fetchVerifiedProfile(appConfig, exchanged.AccessToken, exchanged.RawResponse);

            // Security (B3): Enforce org email-domain & tenant policy at connect time before persisting vault tokens.
            if (typeof this.store.ValidateConnectPolicy === 'function') {
                const policy = await this.store.ValidateConnectPolicy({
                    Provider: descriptor.Provider,
                    Phase: 'complete',
                    ExternalEmail: profile.ExternalEmail,
                    TenantId: profile.TenantId,
                });
                if (!policy.Allowed) {
                    await this.revokeProviderTokensBestEffort(
                        descriptor,
                        [{ AccessToken: exchanged.AccessToken, RefreshToken: exchanged.RefreshToken }],
                        { ClientId: appConfig.ClientId, ClientSecret: appConfig.ClientSecret, TenantId: appConfig.TenantId }
                    );
                    return {
                        Success: false,
                        Provider: descriptor.Provider,
                        Slug: descriptor.Slug,
                        StatusCode: 403,
                        TargetOrigin: verified.Origin,
                        ErrorCode: policy.ErrorCode ?? 'domain_not_allowed',
                        ErrorMessage: policy.ErrorMessage ?? 'Connected account is not allowed by organization policy.',
                    };
                }
            }

            const saved = await this.store.UpsertConnectedAccountAndToken({
                UserId: user.ID,
                Provider: descriptor.Provider,
                Profile: profile,
                GrantedScopes: exchanged.GrantedScopes || appConfig.Scopes,
                AccessToken: exchanged.AccessToken,
                RefreshToken: exchanged.RefreshToken,
                TokenType: exchanged.TokenType,
                ExpiresAt: exchanged.ExpiresAt,
            });
            LogStatus(
                `[UserConnectedAccountOAuth] Connected ${descriptor.Provider} account (${saved.ConnectedAccountId}) for user ${user.ID}`
            );
            return {
                Success: true,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                ConnectedAccountId: saved.ConnectedAccountId,
                ExternalEmail: profile.ExternalEmail,
                TargetOrigin: verified.Origin,
                StatusCode: 200,
            };
        } catch (error) {
            const msg = RedactSensitiveOAuthText(error instanceof Error ? error.message : String(error));
            LogError(`[UserConnectedAccountOAuth] Completion failed for ${descriptor.Provider}: ${msg}`);
            return {
                Success: false,
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                StatusCode: 400,
                TargetOrigin: verified.Origin,
                ErrorCode: 'token_exchange_failed',
                ErrorMessage: 'Authorization with the provider could not be completed. Please try again.',
            };
        }
    }

    /** Registers this service's provider-revocation callback as the canonical server-side handler for `MJCoreEntitiesServer` (`N2`). */
    public RegisterServerProviderRevoker(): void {
        RegisterConnectedAccountProviderRevoker(async ({ Provider, Tokens }) => {
            await this.RevokeTokensForProviderBestEffort(Provider, Tokens);
        });
    }

    /** Best-effort upstream revocation for `providerName` across Google, Slack, and Zoom (non-blocking on failure). */
    public async RevokeTokensForProviderBestEffort(
        providerName: ConnectedAccountProviderName,
        tokens: ReadonlyArray<ConnectedAccountRevocationToken>
    ): Promise<void> {
        const descriptor = NormalizeConnectedAccountProvider(providerName);
        if (!descriptor || tokens.length === 0) {
            return;
        }
        let creds: { ClientId: string; ClientSecret: string; TenantId: string } | null = null;
        if (descriptor.Provider === 'Zoom') {
            try {
                creds = await this.resolveProviderCredentialsOnly(descriptor);
            } catch (error) {
                LogError(
                    `[UserConnectedAccountOAuth] Failed to resolve credentials for revocation (${descriptor.Provider}): ${RedactSensitiveOAuthText(
                        error instanceof Error ? error.message : String(error)
                    )}`
                );
            }
        }
        await this.revokeProviderTokensBestEffort(descriptor, tokens, creds);
    }

    /** Disconnects the authenticated user's own connected account through the unified server disconnect operation (`N2`). */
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

        if (this.store instanceof DefaultUserConnectedAccountOAuthStore) {
            const unified = await this.store.DisconnectUserProvider(user.ID, descriptor.Provider, async ({ Tokens }) => {
                await this.RevokeTokensForProviderBestEffort(descriptor.Provider, Tokens);
            });
            return {
                Success: true,
                Provider: descriptor.Provider,
                DisconnectedCount: unified.DisconnectedCount,
                PurgedTokenCount: unified.PurgedTokenCount,
            };
        }

        if (typeof this.store.ListUserTokensForRevocation === 'function') {
            let storedTokens: Array<{ AccessToken?: string | null; RefreshToken?: string | null }> = [];
            try {
                storedTokens = await this.store.ListUserTokensForRevocation(user.ID, descriptor.Provider);
            } catch (error) {
                LogError(
                    `[UserConnectedAccountOAuth] Failed to list tokens for best-effort revocation (${descriptor.Provider}): ${RedactSensitiveOAuthText(
                        error instanceof Error ? error.message : String(error)
                    )}`
                );
            }
            if (storedTokens.length > 0) {
                await this.RevokeTokensForProviderBestEffort(descriptor.Provider, storedTokens);
            }
        }

        const result = await this.store.DisconnectUserProvider(user.ID, descriptor.Provider);
        return {
            Success: true,
            Provider: descriptor.Provider,
            DisconnectedCount: result.DisconnectedCount,
            PurgedTokenCount: result.PurgedTokenCount,
        };
    }

    private async isProviderAllowedAtStart(provider: ConnectedAccountProviderName): Promise<boolean> {
        if (typeof this.store.ValidateConnectPolicy === 'function') {
            const policy = await this.store.ValidateConnectPolicy({ Provider: provider, Phase: 'start' });
            return policy.Allowed;
        }
        return this.store.IsProviderEnabledForOrg(provider);
    }

    private async consumeNonceAtomically(nonce: string, expiresAtMs: number): Promise<boolean> {
        this.evictExpiredFlowsAndNonces(this.nowFn());
        if (this.consumedNonces.has(nonce)) {
            return false;
        }
        if (this.consumedNonces.size >= MAX_CONSUMED_NONCES) {
            return false;
        }
        this.consumedNonces.set(nonce, expiresAtMs);
        this.pendingFlows.delete(nonce);

        if (typeof this.store.ConsumeOAuthNonce === 'function') {
            return this.store.ConsumeOAuthNonce(nonce, expiresAtMs);
        }
        return true;
    }

    private async revokeProviderTokensBestEffort(
        descriptor: ConnectedAccountProviderDescriptor,
        tokens: ReadonlyArray<{ AccessToken?: string | null; RefreshToken?: string | null }>,
        creds: { ClientId: string; ClientSecret: string; TenantId: string } | null
    ): Promise<void> {
        // Entra v2 does not offer an unprivileged individual-token revocation endpoint; local purge clears vault access immediately.
        if (descriptor.Provider === 'Microsoft 365') {
            return;
        }
        for (const item of tokens) {
            const refreshOrAccess = (item.RefreshToken || item.AccessToken || '').trim();
            const accessOnly = (item.AccessToken || '').trim();
            try {
                if (descriptor.Provider === 'Google' && refreshOrAccess) {
                    const body = new URLSearchParams({ token: refreshOrAccess });
                    await this.fetchFn('https://oauth2.googleapis.com/revoke', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                        body: body.toString(),
                        signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
                    });
                } else if (descriptor.Provider === 'Slack' && accessOnly) {
                    await this.fetchFn('https://slack.com/api/auth.revoke', {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${accessOnly}` },
                        signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
                    });
                } else if (descriptor.Provider === 'Zoom' && refreshOrAccess && creds) {
                    const basic = Buffer.from(`${creds.ClientId}:${creds.ClientSecret}`, 'utf8').toString('base64');
                    const body = new URLSearchParams({ token: refreshOrAccess });
                    await this.fetchFn('https://zoom.us/oauth/revoke', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/x-www-form-urlencoded',
                            Authorization: `Basic ${basic}`,
                        },
                        body: body.toString(),
                        signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
                    });
                }
            } catch (error) {
                // Best-effort upstream revocation MUST NEVER block local token purge and account disconnect.
                LogError(
                    `[UserConnectedAccountOAuth] Best-effort provider revocation failed (${descriptor.Provider}): ${RedactSensitiveOAuthText(
                        error instanceof Error ? error.message : String(error)
                    )}`
                );
            }
        }
    }

    private inspectState(
        rawState: string,
        expectedDescriptor: ConnectedAccountProviderDescriptor
    ): {
        Ok: boolean;
        Nonce?: string;
        UserId?: string;
        CodeVerifier?: string;
        ExpiresAtMs?: number;
        BrowserBindingHash?: string;
        Origin: string | null;
        ErrorCode?: string;
        ErrorMessage?: string;
    } {
        const nowMs = this.nowFn();
        this.evictExpiredFlowsAndNonces(nowMs);

        const verified = OpenAndVerifySignedOAuthState({
            HmacSecretOverride: this.hmacSecretOverride,
            RawState: rawState,
            ExpectedProvider: expectedDescriptor.Provider,
            ExpectedSlug: expectedDescriptor.Slug,
            NowMs: nowMs,
        });
        if (!verified.Ok || !verified.Nonce || !verified.UserId || !verified.CodeVerifier || !verified.BrowserBindingHash) {
            if (verified.Nonce && verified.ErrorCode === 'state_expired') {
                this.pendingFlows.delete(verified.Nonce);
            }
            return {
                Ok: false,
                Origin: verified.Origin,
                ErrorCode: verified.ErrorCode,
                ErrorMessage: verified.ErrorMessage,
            };
        }

        if (this.consumedNonces.has(verified.Nonce)) {
            return {
                Ok: false,
                Origin: verified.Origin,
                ErrorCode: 'state_replayed_or_unknown',
                ErrorMessage: 'OAuth authorization state was already used or is unknown.',
            };
        }

        const localPending = this.pendingFlows.get(verified.Nonce);
        if (localPending) {
            const localChalBuf = Buffer.from(localPending.CodeChallenge, 'utf8');
            const stateChalBuf = Buffer.from(verified.PkceChallenge ?? '', 'utf8');
            const chalMatch =
                localChalBuf.length === stateChalBuf.length && crypto.timingSafeEqual(localChalBuf, stateChalBuf);
            if (
                localPending.ExpiresAtMs <= nowMs ||
                !UUIDsEqual(localPending.UserId, verified.UserId) ||
                localPending.Provider !== expectedDescriptor.Provider ||
                localPending.Slug !== expectedDescriptor.Slug ||
                localPending.Origin !== verified.Origin ||
                !chalMatch
            ) {
                return {
                    Ok: false,
                    Origin: localPending.Origin,
                    ErrorCode: 'state_context_mismatch',
                    ErrorMessage: 'OAuth state context mismatch.',
                };
            }
        }

        return {
            Ok: true,
            Nonce: verified.Nonce,
            UserId: verified.UserId,
            CodeVerifier: verified.CodeVerifier,
            ExpiresAtMs: verified.ExpiresAtMs,
            BrowserBindingHash: verified.BrowserBindingHash,
            Origin: verified.Origin,
        };
    }

    private storePendingFlow(nonce: string, entry: PendingPkceEntry): void {
        const userEntries: string[] = [];
        for (const [existingNonce, existing] of this.pendingFlows.entries()) {
            if (UUIDsEqual(existing.UserId, entry.UserId)) {
                userEntries.push(existingNonce);
            }
        }
        while (userEntries.length >= MAX_PENDING_FLOWS_PER_USER) {
            const oldestForUser = userEntries.shift();
            if (oldestForUser) {
                this.pendingFlows.delete(oldestForUser);
            }
        }
        if (this.pendingFlows.size >= MAX_PENDING_OAUTH_FLOWS) {
            throw new Error('Too many active OAuth connection flows. Please try again shortly.');
        }
        this.pendingFlows.set(nonce, entry);
    }

    private evictExpiredFlowsAndNonces(nowMs: number): void {
        for (const [nonce, entry] of this.pendingFlows.entries()) {
            if (entry.ExpiresAtMs <= nowMs) {
                this.pendingFlows.delete(nonce);
            }
        }
        for (const [nonce, expMs] of this.consumedNonces.entries()) {
            if (expMs <= nowMs) {
                this.consumedNonces.delete(nonce);
            }
        }
        for (const [ticketNonce, expMs] of this.consumedLaunchTickets.entries()) {
            if (expMs <= nowMs) {
                this.consumedLaunchTickets.delete(ticketNonce);
            }
        }
    }

    private async resolveProviderCredentialsOnly(
        descriptor: ConnectedAccountProviderDescriptor
    ): Promise<{ ClientId: string; ClientSecret: string; TenantId: string } | null> {
        return ResolveConnectedAccountOAuthAppCredentials({
            Provider: descriptor.Provider,
            CredentialNames: descriptor.CredentialNames,
            EnvPrefix: descriptor.EnvPrefix,
            Subsystem: CREDENTIAL_SUBSYSTEM,
            MetadataProvider: this.metadataProvider,
            ResolveFromStore: () => this.store.ResolveCredentialAppConfig(descriptor),
        });
    }

    private buildAuthorizeUrl(
        config: ResolvedOAuthProviderAppConfig,
        scopes: string,
        state: string,
        codeChallenge: string
    ): string {
        switch (config.Provider) {
            case 'Microsoft 365': {
                const safeTenant = validateMicrosoftTenantId(config.TenantId);
                const url = new URL(
                    `https://login.microsoftonline.com/${encodeURIComponent(safeTenant)}/oauth2/v2.0/authorize`
                );
                if (url.hostname !== 'login.microsoftonline.com') {
                    throw new Error('Invalid Microsoft 365 authorization endpoint host.');
                }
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
            const safeTenant = validateMicrosoftTenantId(config.TenantId);
            const parsedUrl = new URL(
                `https://login.microsoftonline.com/${encodeURIComponent(safeTenant)}/oauth2/v2.0/token`
            );
            if (parsedUrl.hostname !== 'login.microsoftonline.com') {
                throw new Error('Invalid Microsoft 365 token endpoint host.');
            }
            tokenUrl = parsedUrl.toString();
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

        const resp = await this.fetchFn(tokenUrl, {
            method: 'POST',
            headers,
            body: body.toString(),
            signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
        });
        const rawBody = await resp.text();
        const data = SafeJSONParse<RawTokenExchangeResponse>(rawBody);
        if (!resp.ok || !data || data.ok === false || data.error) {
            const safeDetail = RedactSensitiveOAuthText(data?.error || 'invalid_response');
            throw new Error(`OAuth token exchange failed (${resp.status}): ${safeDetail}`);
        }

        // Security (L-5): For Slack user-scoped OAuth, strictly use authed_user tokens with NO bot-token fallback.
        const accessToken = (
            config.Provider === 'Slack' ? data.authed_user?.access_token : data.access_token
        )?.trim();
        if (!accessToken) {
            throw new Error(`OAuth token exchange for ${config.Provider} returned no access_token.`);
        }
        const refreshToken =
            (config.Provider === 'Slack'
                ? data.authed_user?.refresh_token
                : data.refresh_token
            )?.trim() || null;
        const tokenType =
            (config.Provider === 'Slack' ? data.authed_user?.token_type : data.token_type)?.trim() ||
            'Bearer';
        const grantedScopes =
            (config.Provider === 'Slack' ? data.authed_user?.scope : data.scope)?.trim() || '';
        const expiresInSec =
            config.Provider === 'Slack' ? data.authed_user?.expires_in : data.expires_in;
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

    private parseAndValidateMicrosoftIdToken(
        rawIdToken: string | undefined,
        expectedClientId: string
    ): { TenantId: string; Upn: string | null; PreferredUsername: string | null } | null {
        const trimmed = rawIdToken?.trim();
        if (!trimmed) {
            return null;
        }
        const parts = trimmed.split('.');
        if (parts.length !== 3 || !parts[1]) {
            throw new Error('Microsoft Entra id_token format is invalid.');
        }
        const claims = SafeJSONParse<{
            aud?: string | string[];
            iss?: string;
            tid?: string;
            upn?: string;
            preferred_username?: string;
        }>(Buffer.from(parts[1], 'base64url').toString('utf8'));
        if (!claims) {
            throw new Error('Microsoft Entra id_token claims could not be parsed.');
        }
        const audMatches = Array.isArray(claims.aud)
            ? claims.aud.some((a) => String(a).trim() === expectedClientId)
            : typeof claims.aud === 'string' && claims.aud.trim() === expectedClientId;
        if (!audMatches) {
            throw new Error('Microsoft Entra id_token audience mismatch.');
        }
        const tid = claims.tid?.trim() ?? '';
        if (!tid || !IsValidMicrosoftTenantId(tid)) {
            throw new Error('Microsoft Entra id_token missing valid tenant id.');
        }
        const issNormalized = (claims.iss ?? '').trim().toLowerCase();
        const tidLower = tid.toLowerCase();
        const expectedV2Issuer = `https://login.microsoftonline.com/${tidLower}/v2.0`;
        const expectedV1Issuer = `https://sts.windows.net/${tidLower}/`;
        if (issNormalized !== expectedV2Issuer && issNormalized !== expectedV1Issuer) {
            throw new Error('Microsoft Entra id_token issuer mismatch.');
        }
        return {
            TenantId: tid,
            Upn: claims.upn?.trim() || null,
            PreferredUsername: claims.preferred_username?.trim() || null,
        };
    }

    private async fetchVerifiedProfile(
        config: ResolvedOAuthProviderAppConfig,
        accessToken: string,
        rawTokenResponse: RawTokenExchangeResponse
    ): Promise<VerifiedOAuthProfile> {
        const authHeaders = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };

        if (config.Provider === 'Microsoft 365') {
            const idClaims = this.parseAndValidateMicrosoftIdToken(rawTokenResponse.id_token, config.ClientId);
            const resp = await this.fetchFn('https://graph.microsoft.com/v1.0/me', {
                headers: authHeaders,
                signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
            });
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
            // Security (M-2): NEVER trust admin-editable me.mail; use verified userPrincipalName / id_token upn and reject B2B #EXT# guests.
            const verifiedUpn = (
                me.userPrincipalName?.trim() ||
                idClaims?.Upn ||
                idClaims?.PreferredUsername ||
                ''
            ).trim();
            const externalEmail =
                verifiedUpn && !verifiedUpn.toLowerCase().includes('#ext#') ? verifiedUpn : null;

            let resolvedTenantId = idClaims?.TenantId ?? null;
            if (!resolvedTenantId) {
                try {
                    const orgResp = await this.fetchFn('https://graph.microsoft.com/v1.0/organization?$select=id', {
                        headers: authHeaders,
                        signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
                    });
                    if (orgResp.ok) {
                        const orgBody = SafeJSONParse<{ value?: Array<{ id?: string }> }>(await orgResp.text());
                        const orgTid = orgBody?.value?.[0]?.id?.trim() ?? '';
                        if (orgTid && IsValidMicrosoftTenantId(orgTid)) {
                            resolvedTenantId = orgTid;
                        }
                    }
                } catch (orgErr) {
                    LogError(
                        `[UserConnectedAccountOAuth] Failed reading Graph /v1.0/organization tenant id: ${RedactSensitiveOAuthText(
                            orgErr instanceof Error ? orgErr.message : String(orgErr)
                        )}`
                    );
                }
            }
            if (!resolvedTenantId && !IsMultiTenantEntraAuthority(config.TenantId)) {
                resolvedTenantId = config.TenantId;
            }

            return {
                ExternalAccountId: externalId,
                ExternalEmail: externalEmail,
                DisplayName: me.displayName?.trim() || null,
                TenantId: resolvedTenantId,
            };
        }

        if (config.Provider === 'Google') {
            const resp = await this.fetchFn('https://www.googleapis.com/oauth2/v2/userinfo', {
                headers: authHeaders,
                signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
            });
            if (!resp.ok) {
                throw new Error(`Google userinfo failed with HTTP ${resp.status}.`);
            }
            const info = SafeJSONParse<{
                id?: string;
                sub?: string;
                email?: string;
                verified_email?: boolean;
                name?: string;
                hd?: string;
            }>(await resp.text());
            const externalId = (info?.id || info?.sub || '').trim();
            if (!externalId) {
                throw new Error('Google userinfo returned no subject id.');
            }
            const verifiedEmail = info?.verified_email === true ? (info?.email?.trim() || null) : null;
            return {
                ExternalAccountId: externalId,
                ExternalEmail: verifiedEmail,
                DisplayName: info?.name?.trim() || null,
                TenantId: info?.hd?.trim() || null,
            };
        }

        if (config.Provider === 'Slack') {
            const resp = await this.fetchFn('https://slack.com/api/auth.test', {
                headers: authHeaders,
                signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
            });
            if (!resp.ok) {
                throw new Error(`Slack auth.test failed with HTTP ${resp.status}.`);
            }
            const info = SafeJSONParse<{
                ok?: boolean;
                user_id?: string;
                user?: string;
                team_id?: string;
                team?: string;
            }>(await resp.text());
            const externalId = info?.ok === true ? info.user_id?.trim() : '';
            if (!externalId) {
                throw new Error('Slack OAuth identity verification failed (auth.test did not succeed).');
            }
            const tokenUserId = rawTokenResponse.authed_user?.id?.trim();
            if (!tokenUserId || tokenUserId !== externalId) {
                throw new Error('Slack auth.test user mismatch.');
            }
            return {
                ExternalAccountId: externalId,
                ExternalEmail: null,
                DisplayName: (info?.user || rawTokenResponse.team?.name || '').trim() || null,
                TenantId: (info?.team_id || rawTokenResponse.team?.id || '').trim() || null,
            };
        }

        // Zoom
        const resp = await this.fetchFn('https://api.zoom.us/v2/users/me', {
            headers: authHeaders,
            signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
        });
        if (!resp.ok) {
            throw new Error(`Zoom /v2/users/me failed with HTTP ${resp.status}.`);
        }
        const zoomUser = (await resp.json()) as {
            id?: string;
            email?: string;
            verified?: number | boolean;
            first_name?: string;
            last_name?: string;
            account_id?: string;
        };
        const externalId = zoomUser.id?.trim();
        if (!externalId) {
            throw new Error('Zoom /v2/users/me returned no user id.');
        }
        const isEmailVerified = zoomUser.verified === 1 || zoomUser.verified === true;
        const fullName = [zoomUser.first_name, zoomUser.last_name].filter(Boolean).join(' ').trim();
        return {
            ExternalAccountId: externalId,
            ExternalEmail: isEmailVerified ? (zoomUser.email?.trim() || null) : null,
            DisplayName: fullName || null,
            TenantId: zoomUser.account_id?.trim() || null,
        };
    }
}
