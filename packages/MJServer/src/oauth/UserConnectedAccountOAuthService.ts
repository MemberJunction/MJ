import crypto from 'node:crypto';
import { type IMetadataProvider, LogError, LogStatus, type UserInfo } from '@memberjunction/core';
import {
    AreScopesNonMailboxOnly,
    FilterNonMailboxScopes,
    IsNonMailboxOrIdentityScope,
    RedactOAuthSecrets,
} from '@memberjunction/core-actions';
import {
    type ConnectedAccountRevocationToken,
    RegisterConnectedAccountProviderRevoker,
} from '@memberjunction/core-entities-server';
import { TrimTrailingSlashes, UUIDsEqual } from '@memberjunction/global';
import {
    ExecuteConnectSecretAccountFlow,
    ExecuteDisconnectConnectedAccountFlow,
    ExecuteSetInboxChannelTypeEnabledForOrgFlow,
    ExecuteSetTypeEnabledForOrgFlow,
    type SetInboxChannelTypeEnabledForOrgResult,
} from './connectedAccountOperations.js';
import {
    AssertOAuthStateSecretConfigured,
    BuildSanitizedProviderAuthorizeRedirectUrl,
    BuildStartRedirectUrl,
    EvictExpiredOAuthEntries,
    FLOW_EXPIRATION_WINDOW_MS,
    GenerateBrowserBindingNonce,
    GeneratePkcePair,
    InspectPendingOAuthState,
    LAUNCH_TICKET_TTL_MS,
    OpenAndVerifySignedLaunchTicket,
    SealSignedLaunchTicket,
    SealSignedOAuthState,
    STATE_NONCE_BYTE_LENGTH,
    StoreBoundedPendingFlow,
    VerifyBrowserBindingNonce,
} from './connectedAccountStateCrypto.js';
import {
    type CompleteConnectFlowResult,
    type ConnectedAccountTypeAvailability,
    type ConnectedAccountTypeDescriptor,
    type ConnectSecretAccountResult,
    type DisconnectAccountResult,
    type PendingPkceEntry,
    type RedeemLaunchTicketResult,
    type ResolvedOAuthTypeAppConfig,
    type StartConnectFlowResult,
    type UserConnectedAccountOAuthServiceOptions,
    type VerifyCallbackStateResult,
} from './connectedAccountCatalog.js';
import {
    CONNECTED_ACCOUNT_PROVIDER_CATALOG,
    DefaultUserConnectedAccountOAuthStore,
    NormalizeConnectedAccountProvider,
    NormalizeTypeLookupKey,
    ValidateConnectedAccountClusterConfiguration,
    type ConnectedAccountProviderDescriptor,
    type ConnectedAccountProviderName,
    type ConnectedAccountProviderSlug,
    type ConnectPolicyCheckResult,
    type IUserConnectedAccountOAuthStore,
    type PersistedConnectedAccountTokenInput,
    type VerifiedOAuthProfile,
} from './UserConnectedAccountOAuthStore.js';
import {
    BuildOAuthAuthorizeUrl,
    ConnectedAccountOAuthError,
    ExchangeOAuthAuthorizationCode,
    FetchAndVerifyOAuthProfile,
    HasScopesBeyondDefaults,
    IsOAuthConfigSafe,
    IsOAuthFlow,
    IsSecretFlow,
    MergeGrantedScopeStrings,
    ResolveIncrementalOAuthScopes,
    ResolveOAuthCredentialsForType,
    ResolveRequestedOAuthScopes,
    ResolveRequestedSecretScopes,
    RevokeOAuthTokensBestEffort,
    ValidateSecretAccountFields,
} from './UserConnectedAccountOAuthHelpers.js';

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
    NormalizeTypeLookupKey,
    ValidateConnectedAccountClusterConfiguration,
    type CompleteConnectFlowResult,
    type ConnectedAccountProviderDescriptor,
    type ConnectedAccountProviderName,
    type ConnectedAccountProviderSlug,
    type ConnectedAccountTypeAvailability,
    type ConnectedAccountTypeDescriptor,
    type ConnectPolicyCheckResult,
    type ConnectSecretAccountResult,
    type DisconnectAccountResult,
    type IUserConnectedAccountOAuthStore,
    type PersistedConnectedAccountTokenInput,
    type RedeemLaunchTicketResult,
    type ResolvedOAuthTypeAppConfig,
    type StartConnectFlowResult,
    type UserConnectedAccountOAuthServiceOptions,
    type VerifiedOAuthProfile,
    type VerifyCallbackStateResult,
} from './UserConnectedAccountOAuthStore.js';

/** Redacts tokens, secrets, and auth headers before writing OAuth errors or messages to logs/responses. */
export function RedactSensitiveOAuthText(raw: string): string {
    return RedactOAuthSecrets(raw);
}

// ResourceGuard: Bounded 10-minute replay-cache ceiling aligned with FLOW_EXPIRATION_WINDOW_MS.
const MAX_CONSUMED_NONCES = 50_000;
// ResourceGuard: Bounded 60-second single-use launch-ticket replay cache ceiling aligned with LAUNCH_TICKET_TTL_MS.
const LAUNCH_TICKET_REPLAY_CEILING = 50_000;
/** Maximum character length matching SQL column `UserConnectedAccount.Label nvarchar(100)`. */
const MAX_ACCOUNT_LABEL_LENGTH = 100;

/**
 * Unified per-user connected account service supporting BOTH:
 * 1. Metadata-driven OAuth 2.0 / OAuth 2.0 PKCE (`MJ: User Connected Account Types`) with
 *    HKDF/AES-256-GCM stateless sealed state, short-lived `start-redirect` launch tickets (`M-1`),
 *    browser-binding HttpOnly cookie check (`B1`), authenticated `/complete` code exchange (`H-1`),
 *    and SSRF-guarded `SafeOAuthHttpsFetch`.
 * 2. Direct API Key / Personal Access Token validation (`FieldSchemaJSON`) encrypted under `System`.
 */
export class UserConnectedAccountOAuthService {
    private readonly store: IUserConnectedAccountOAuthStore;
    private readonly customFetchFn?: typeof fetch;
    private readonly hmacSecretOverride?: string;
    private readonly resolveRedirectUriFn: (typeCode: string) => string;
    private readonly nowFn: () => number;
    private readonly metadataProvider?: IMetadataProvider;
    private readonly pendingFlows = new Map<string, PendingPkceEntry>();
    private readonly consumedNonces = new Map<string, number>();
    private readonly consumedLaunchTickets = new Map<string, number>();

    constructor(options?: UserConnectedAccountOAuthServiceOptions) {
        this.store = options?.Store ?? new DefaultUserConnectedAccountOAuthStore(options?.MetadataProvider);
        this.customFetchFn = options?.FetchFn;
        this.hmacSecretOverride = options?.HmacSecret;
        this.metadataProvider = options?.MetadataProvider;
        this.resolveRedirectUriFn =
            options?.ResolveRedirectUri ??
            ((typeCode) => {
                const base = TrimTrailingSlashes(process.env['MJAPI_PUBLIC_URL']?.trim() || 'http://localhost:4000');
                return `${base}/oauth/connected-accounts/${encodeURIComponent(typeCode)}/callback`;
            });
        this.nowFn = options?.NowFn ?? (() => Date.now());
    }

    /** Returns the callback URL pathname (`Path` scope for the `B1` browser-binding cookie). */
    public GetCallbackPath(typeCode: string): string {
        try {
            return new URL(this.resolveRedirectUriFn(typeCode)).pathname || `/oauth/connected-accounts/${typeCode}/callback`;
        } catch (error) {
            LogError(
                `[UserConnectedAccountOAuth] Failed to parse redirect URI for cookie path (${typeCode}): ${RedactSensitiveOAuthText(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
            return `/oauth/connected-accounts/${typeCode}/callback`;
        }
    }

    /** Lists all active `MJ: User Connected Account Types` with org enablement, policy, and credential readiness. */
    public async ListProviderAvailability(): Promise<ConnectedAccountTypeAvailability[]> {
        const types = await this.store.ListAccountTypes();
        const results: ConnectedAccountTypeAvailability[] = [];

        for (const accountType of types) {
            if (accountType.Status !== 'Active') {
                continue;
            }
            const configured = await this.isTypeConfigured(accountType);
            let policyAllowed = true;
            let policyBlockedReason: string | null = null;
            let availableScopes =
                accountType.OAuthConfig?.availableScopes ?? accountType.FieldSchema?.availableScopes ?? [];
            let defaultScopes = accountType.OAuthConfig?.defaultScopes ?? null;

            // Only evaluate communication-provider connect policy when the connector itself is enabled
            // for the org; otherwise ValidateConnectPolicy short-circuits on !IsEnabledForOrg and would
            // falsely report a separate policy block on every disabled connector.
            if (accountType.IsEnabledForOrg) {
                const fullConnectPolicy = await this.evaluateConnectPolicyAtStart(accountType);
                policyAllowed = fullConnectPolicy.Allowed;
                policyBlockedReason = fullConnectPolicy.Allowed ? null : fullConnectPolicy.Reason;

                // Under UtilityMailboxesOnly, full mailbox connect is denied, but non-mailbox chat/meeting
                // scopes (e.g. Microsoft Teams, Google Chat/Meet) may still be permitted. Probe policy with
                // the non-mailbox subset of availableScopes and expose ONLY those permitted scopes to the wizard.
                if (
                    !fullConnectPolicy.Allowed &&
                    IsOAuthFlow(accountType.AuthFlow) &&
                    accountType.OAuthConfig
                ) {
                    const nonMailboxAvailableScopes = availableScopes.filter((opt) =>
                        IsNonMailboxOrIdentityScope(opt.scope)
                    );
                    const nonMailboxTokens = nonMailboxAvailableScopes.map((opt) => opt.scope);
                    if (AreScopesNonMailboxOnly(nonMailboxTokens)) {
                        const nonMailboxPolicy = await this.evaluateConnectPolicyAtStart(accountType, nonMailboxTokens);
                        if (nonMailboxPolicy.Allowed) {
                            const scopeDelimiter = accountType.OAuthConfig.scopeParam === 'user_scope' ? ',' : ' ';
                            policyAllowed = true;
                            policyBlockedReason = null;
                            availableScopes = nonMailboxAvailableScopes;
                            defaultScopes = FilterNonMailboxScopes(accountType.OAuthConfig.defaultScopes, scopeDelimiter);
                        } else if (nonMailboxPolicy.Reason) {
                            policyBlockedReason = nonMailboxPolicy.Reason;
                        }
                    }
                }
            }

            results.push({
                TypeId: accountType.ID,
                Name: accountType.Name,
                Code: accountType.Code,
                Category: accountType.Category,
                Description: accountType.Description,
                IconClass: accountType.IconClass,
                LogoURL: accountType.LogoURL,
                AuthFlow: accountType.AuthFlow,
                AllowMultiplePerUser: accountType.AllowMultiplePerUser,
                EnabledForOrg: accountType.IsEnabledForOrg,
                PolicyAllowed: policyAllowed,
                PolicyBlockedReason: accountType.IsEnabledForOrg && !policyAllowed ? policyBlockedReason : null,
                Configured: configured,
                Available: accountType.IsEnabledForOrg && policyAllowed && configured,
                FieldSchema: accountType.FieldSchema,
                DefaultScopes: defaultScopes,
                AvailableScopes: availableScopes,
            });
        }
        return results;
    }

    /**
     * Resolves org-level OAuth client credentials and validated HTTPS endpoints for a metadata-driven account type.
     * Fails closed (`null`) when disabled for org/policy, non-OAuth, failing SSRF/envPrefix checks, or missing creds.
     */
    public async ResolveOAuthTypeAppConfig(
        rawTypeCode: string,
        requestedScopes?: string | readonly string[] | null
    ): Promise<ResolvedOAuthTypeAppConfig | null> {
        const accountType = await this.store.ResolveAccountType(rawTypeCode);
        if (!accountType || accountType.Status !== 'Active' || !accountType.IsEnabledForOrg) {
            return null;
        }
        const allowed = await this.isTypeEnabledAtStart(accountType, requestedScopes);
        if (!allowed || !IsOAuthFlow(accountType.AuthFlow) || !accountType.OAuthConfig) {
            return null;
        }
        if (!IsOAuthConfigSafe(accountType.OAuthConfig)) {
            return null;
        }
        const creds = await this.resolveOAuthCredentials(accountType);
        if (!creds) {
            return null;
        }
        return {
            AccountType: accountType,
            OAuthConfig: accountType.OAuthConfig,
            ClientId: creds.ClientId,
            ClientSecret: creds.ClientSecret,
            TenantId: creds.TenantId,
            RedirectUri: this.resolveRedirectUriFn(accountType.Code),
            Scopes: accountType.OAuthConfig.defaultScopes ?? '',
        };
    }

    /** Starts an authenticated per-user delegated OAuth flow with sealed AES-256-GCM state & single-use launch ticket. */
    public async StartConnectFlow(
        rawTypeCode: string,
        user: UserInfo,
        options?: {
            Origin?: string | null;
            Scopes?: string | null;
            RequestedScopes?: readonly string[] | null;
            Label?: string | null;
            AccountId?: string | null;
        }
    ): Promise<StartConnectFlowResult> {
        if (!user?.ID?.trim()) {
            throw new ConnectedAccountOAuthError(
                401,
                'unauthorized',
                'Authenticated user context is required to start OAuth connection flow.'
            );
        }
        const accountType = await this.store.ResolveAccountType(rawTypeCode);
        if (!accountType || accountType.Status !== 'Active' || !accountType.IsEnabledForOrg) {
            throw new ConnectedAccountOAuthError(
                403,
                'provider_unavailable',
                `Connected account type '${rawTypeCode}' is not enabled for this organization.`
            );
        }
        const requestedScopesForPolicy =
            options?.RequestedScopes && options.RequestedScopes.length > 0
                ? options.RequestedScopes
                : options?.Scopes?.trim() || null;
        if (!(await this.isTypeEnabledAtStart(accountType, requestedScopesForPolicy))) {
            throw new ConnectedAccountOAuthError(
                403,
                'provider_unavailable',
                `Connected account type '${accountType.Name}' is not enabled for this organization.`
            );
        }
        // When org policy denies full (mailbox) connect (e.g. UtilityMailboxesOnly) and only permitted
        // this start because RequestedScopes/Scopes are strictly non-mailbox chat/meeting scopes,
        // strip mailbox defaults and any legacy mailbox granted scopes before building the authorize URL.
        const restrictToNonMailboxScopes =
            requestedScopesForPolicy != null &&
            AreScopesNonMailboxOnly(requestedScopesForPolicy) &&
            !(await this.isTypeEnabledAtStart(accountType));
        if (!IsOAuthFlow(accountType.AuthFlow) || !accountType.OAuthConfig) {
            throw new ConnectedAccountOAuthError(
                403,
                'provider_unavailable',
                `Connected account type '${accountType.Name}' uses '${accountType.AuthFlow}' and does not use OAuth.`
            );
        }
        if (!IsOAuthConfigSafe(accountType.OAuthConfig)) {
            throw new ConnectedAccountOAuthError(
                403,
                'provider_unavailable',
                `Connected account type '${accountType.Name}' has unsafe OAuth endpoint configuration.`
            );
        }
        const creds = await this.resolveOAuthCredentials(accountType);
        if (!creds) {
            throw new ConnectedAccountOAuthError(
                403,
                'provider_unavailable',
                `Connected account type '${accountType.Name}' is missing OAuth client credentials.`
            );
        }
        const appConfig: ResolvedOAuthTypeAppConfig = {
            AccountType: accountType,
            OAuthConfig: accountType.OAuthConfig,
            ClientId: creds.ClientId,
            ClientSecret: creds.ClientSecret,
            TenantId: creds.TenantId,
            RedirectUri: this.resolveRedirectUriFn(accountType.Code),
            Scopes: accountType.OAuthConfig.defaultScopes ?? '',
        };

        const nowMs = this.nowFn();
        this.evictExpiredFlowsAndNonces(nowMs);

        const usePkce = accountType.AuthFlow === 'OAuth2 PKCE';
        const pkce = usePkce ? GeneratePkcePair() : { CodeVerifier: null, CodeChallenge: null };
        const { Nonce: browserBindingNonce, Digest: browserBindingHash } = GenerateBrowserBindingNonce(
            this.hmacSecretOverride
        );
        const nonce = crypto.randomBytes(STATE_NONCE_BYTE_LENGTH).toString('base64url');
        const expiresAtMs = nowMs + FLOW_EXPIRATION_WINDOW_MS;
        const origin = options?.Origin?.trim() || null;
        const label = options?.Label?.trim().slice(0, MAX_ACCOUNT_LABEL_LENGTH) || null;
        const accountId = options?.AccountId?.trim() || null;

        const isIncrementalConsent = Boolean(options?.RequestedScopes && options.RequestedScopes.length > 0);
        const isExplicitScopeSelection = !isIncrementalConsent && Boolean(options?.Scopes?.trim());
        const existingGrantedScopes =
            isIncrementalConsent && typeof this.store.GetExistingGrantedScopes === 'function'
                ? await this.store.GetExistingGrantedScopes(user.ID, accountType.ID, accountId)
                : null;
        const scopeDelimiter = appConfig.OAuthConfig.scopeParam === 'user_scope' ? ',' : ' ';
        const effectiveDefaultScopes = restrictToNonMailboxScopes
            ? FilterNonMailboxScopes(appConfig.OAuthConfig.defaultScopes, scopeDelimiter)
            : appConfig.OAuthConfig.defaultScopes;
        const effectiveExistingGrantedScopes = restrictToNonMailboxScopes
            ? FilterNonMailboxScopes(existingGrantedScopes, scopeDelimiter)
            : existingGrantedScopes;
        const effectiveAvailableScopes = restrictToNonMailboxScopes
            ? appConfig.OAuthConfig.availableScopes?.filter((opt) => IsNonMailboxOrIdentityScope(opt.scope))
            : appConfig.OAuthConfig.availableScopes;
        const scopes = isIncrementalConsent
            ? ResolveIncrementalOAuthScopes({
                  TypeCode: accountType.Code,
                  DefaultScopes: effectiveDefaultScopes,
                  ScopeParam: appConfig.OAuthConfig.scopeParam,
                  AvailableScopes: effectiveAvailableScopes,
                  ExistingGrantedScopes: effectiveExistingGrantedScopes,
                  RequestedScopes: options!.RequestedScopes!,
              })
            : ResolveRequestedOAuthScopes(
                  {
                      TypeCode: accountType.Code,
                      DefaultScopes: effectiveDefaultScopes,
                      ScopeParam: appConfig.OAuthConfig.scopeParam,
                      AvailableScopes: effectiveAvailableScopes,
                  },
                  options?.Scopes
              );
        if (restrictToNonMailboxScopes && !AreScopesNonMailboxOnly(scopes)) {
            throw new ConnectedAccountOAuthError(
                403,
                'provider_unavailable',
                `Connected account type '${accountType.Name}' is restricted to non-mailbox scopes by organization policy.`
            );
        }

        // Build state exclusively from verified descriptor & CSPRNG values (never secret-bearing appConfig or OAuthConfig).
        const state = SealSignedOAuthState({
            HmacSecretOverride: this.hmacSecretOverride,
            UserId: user.ID,
            TypeId: accountType.ID,
            Provider: accountType.Name,
            Slug: accountType.Code,
            Nonce: nonce,
            ExpiresAtMs: expiresAtMs,
            Origin: origin,
            Label: label,
            AccountId: accountId,
            RequestedScopes: scopes,
            ExplicitScopeReplace: isExplicitScopeSelection,
            PkceValue: pkce.CodeVerifier,
            PkceChallenge: pkce.CodeChallenge,
            BrowserBindingHash: browserBindingHash,
        });

        const extraAuthorizeParams = this.buildExtraAuthorizeParams({
            BaseParams: appConfig.OAuthConfig.extraAuthorizeParams,
            TypeCode: accountType.Code,
            IsIncrementalConsent: isIncrementalConsent,
            IsReconnect: Boolean(accountId),
            HasScopesBeyondDefaults:
                isExplicitScopeSelection && HasScopesBeyondDefaults(scopes, effectiveDefaultScopes),
        });

        const authorizeUrl = BuildOAuthAuthorizeUrl({
            AuthorizeEndpointTemplate: appConfig.OAuthConfig.authorizeUrl,
            ScopeParam: appConfig.OAuthConfig.scopeParam,
            ExtraAuthorizeParams: extraAuthorizeParams,
            ClientId: appConfig.ClientId,
            TenantId: appConfig.TenantId,
            RedirectUri: appConfig.RedirectUri,
            Scopes: scopes,
            State: state,
            CodeChallenge: pkce.CodeChallenge,
        });
        const launchNonce = crypto.randomBytes(STATE_NONCE_BYTE_LENGTH).toString('base64url');
        const launchTicket = SealSignedLaunchTicket({
            HmacSecretOverride: this.hmacSecretOverride,
            UserId: user.ID,
            Slug: accountType.Code,
            Nonce: launchNonce,
            ExpiresAtMs: nowMs + LAUNCH_TICKET_TTL_MS,
            AuthorizeUrl: authorizeUrl,
            ExpectedAuthorizeTemplate: appConfig.OAuthConfig.authorizeUrl,
            BrowserBindingValue: browserBindingNonce,
        });
        const launchUrl = BuildStartRedirectUrl(this.resolveRedirectUriFn(accountType.Code), launchTicket);

        StoreBoundedPendingFlow(
            this.pendingFlows,
            nonce,
            {
                CodeVerifier: pkce.CodeVerifier,
                CodeChallenge: pkce.CodeChallenge,
                UserId: user.ID,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                TypeCode: accountType.Code,
                Origin: origin,
                Label: label,
                AccountId: accountId,
                RequestedScopes: scopes,
                ExplicitScopeReplace: isExplicitScopeSelection,
                ExpiresAtMs: expiresAtMs,
            },
            () => {
                throw new ConnectedAccountOAuthError(
                    503,
                    'oauth_capacity_exceeded',
                    'Too many active OAuth connection flows. Please try again shortly.'
                );
            }
        );

        return {
            AuthorizeUrl: authorizeUrl,
            LaunchUrl: launchUrl,
            TypeId: accountType.ID,
            TypeName: accountType.Name,
            Provider: accountType.Name,
            TypeCode: accountType.Code,
            Slug: accountType.Code,
            State: state,
            BrowserBindingNonce: browserBindingNonce,
            ExpiresAt: new Date(expiresAtMs),
        };
    }

    /**
     * Redeems a single-use short-lived popup launch ticket (`GET /:typeCode/start-redirect`) so the
     * `mj_oauth_cb` `SameSite=Lax` cookie is set on a first-party top-level navigation (`M-1`).
     */
    public async RedeemLaunchTicket(rawTypeCode: string, rawTicket: string): Promise<RedeemLaunchTicketResult> {
        const accountType = await this.store.ResolveAccountType(rawTypeCode);
        if (!accountType || !IsOAuthFlow(accountType.AuthFlow) || !accountType.OAuthConfig) {
            return {
                Ok: false,
                Provider: rawTypeCode,
                Slug: rawTypeCode,
                ErrorCode: 'unsupported_provider',
                ErrorMessage: 'Unsupported OAuth connected account type.',
            };
        }

        const nowMs = this.nowFn();
        this.evictExpiredFlowsAndNonces(nowMs);

        const verified = OpenAndVerifySignedLaunchTicket({
            HmacSecretOverride: this.hmacSecretOverride,
            RawTicket: rawTicket,
            ExpectedSlug: accountType.Code,
            ExpectedAuthorizeTemplate: accountType.OAuthConfig.authorizeUrl,
            NowMs: nowMs,
        });
        if (!verified.Ok || !verified.Nonce || !verified.ExpiresAtMs || !verified.AuthorizeUrl || !verified.BrowserBindingValue) {
            return {
                Ok: false,
                TypeId: accountType.ID,
                Provider: accountType.Name,
                Slug: accountType.Code,
                ErrorCode: verified.ErrorCode ?? 'invalid_ticket',
                ErrorMessage: verified.ErrorMessage ?? 'Invalid OAuth launch ticket.',
            };
        }

        const sanitizedAuthorizeUrl = BuildSanitizedProviderAuthorizeRedirectUrl(
            accountType.Code,
            verified.AuthorizeUrl,
            accountType.OAuthConfig.authorizeUrl
        );
        if (!sanitizedAuthorizeUrl) {
            return {
                Ok: false,
                TypeId: accountType.ID,
                Provider: accountType.Name,
                Slug: accountType.Code,
                ErrorCode: 'invalid_ticket',
                ErrorMessage: 'Untrusted OAuth launch target host.',
            };
        }

        if (this.consumedLaunchTickets.has(verified.Nonce)) {
            return {
                Ok: false,
                TypeId: accountType.ID,
                Provider: accountType.Name,
                Slug: accountType.Code,
                ErrorCode: 'ticket_replayed',
                ErrorMessage: 'OAuth launch ticket was already used.',
            };
        }
        if (this.consumedLaunchTickets.size >= LAUNCH_TICKET_REPLAY_CEILING) {
            return {
                Ok: false,
                TypeId: accountType.ID,
                Provider: accountType.Name,
                Slug: accountType.Code,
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
                    TypeId: accountType.ID,
                    Provider: accountType.Name,
                    Slug: accountType.Code,
                    ErrorCode: 'ticket_replayed',
                    ErrorMessage: 'OAuth launch ticket was already used.',
                };
            }
        }

        return {
            Ok: true,
            TypeId: accountType.ID,
            Provider: accountType.Name,
            Slug: accountType.Code,
            AuthorizeUrl: sanitizedAuthorizeUrl,
            ExpectedAuthorizeTemplate: accountType.OAuthConfig.authorizeUrl,
            BrowserBindingNonce: verified.BrowserBindingValue,
            CallbackPath: this.GetCallbackPath(accountType.Code),
        };
    }

    /**
     * Validates an OAuth callback's HMAC-signed state AND B1 browser-binding cookie (`mj_oauth_cb`)
     * statelessly across replicas WITHOUT consuming the nonce or exchanging the authorization code.
     */
    public async VerifyCallbackState(
        rawTypeCode: string,
        state: string,
        browserBindingNonce?: string | null
    ): Promise<VerifyCallbackStateResult> {
        const accountType = await this.store.ResolveAccountType(rawTypeCode);
        if (!accountType || !IsOAuthFlow(accountType.AuthFlow)) {
            return {
                Ok: false,
                TypeName: rawTypeCode,
                Provider: rawTypeCode,
                TypeCode: rawTypeCode,
                Slug: rawTypeCode,
                Origin: null,
                ErrorCode: 'unsupported_type',
                ErrorMessage: 'Unsupported OAuth connected account type.',
            };
        }

        const verified = this.inspectState(state, accountType);
        if (!verified.Ok || !verified.BrowserBindingHash) {
            return {
                Ok: false,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                Provider: accountType.Name,
                TypeCode: accountType.Code,
                Slug: accountType.Code,
                Origin: verified.Origin ?? null,
                ErrorCode: verified.ErrorCode ?? 'invalid_state',
                ErrorMessage: verified.ErrorMessage ?? 'Invalid OAuth state.',
            };
        }

        // Security (B1): Tie callback strictly to the initiating browser's HttpOnly cookie.
        if (!VerifyBrowserBindingNonce(browserBindingNonce, verified.BrowserBindingHash, this.hmacSecretOverride)) {
            return {
                Ok: false,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                Provider: accountType.Name,
                TypeCode: accountType.Code,
                Slug: accountType.Code,
                Origin: verified.Origin,
                ErrorCode: 'cookie_binding_mismatch',
                ErrorMessage:
                    'Authorization session cookie was missing or did not match the browser that started this flow.',
            };
        }

        const appConfig = await this.ResolveOAuthTypeAppConfig(accountType.Code, verified.RequestedScopes);
        if (!appConfig) {
            return {
                Ok: false,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                Provider: accountType.Name,
                TypeCode: accountType.Code,
                Slug: accountType.Code,
                Origin: verified.Origin,
                ErrorCode: 'provider_unavailable',
                ErrorMessage: 'This provider is disabled for your organization or unconfigured.',
            };
        }

        return {
            Ok: true,
            TypeId: accountType.ID,
            TypeName: accountType.Name,
            Provider: accountType.Name,
            TypeCode: accountType.Code,
            Slug: accountType.Code,
            Origin: verified.Origin,
        };
    }

    /**
     * Completes a delegated OAuth connection inside an authenticated user session: validates HMAC
     * signature, AES-256-GCM PKCE box, expiry, type binding, and `UUIDsEqual(state.userId, user.ID)`
     * BEFORE consuming the single-use nonce, enforcing org policy & identity verification, and saving to vault.
     */
    public async CompleteConnectFlow(
        rawTypeCode: string,
        user: UserInfo,
        code: string,
        state: string
    ): Promise<CompleteConnectFlowResult> {
        if (!user?.ID?.trim()) {
            return {
                Success: false,
                TypeName: rawTypeCode,
                Provider: rawTypeCode,
                TypeCode: rawTypeCode,
                Slug: rawTypeCode,
                StatusCode: 401,
                ErrorCode: 'unauthorized',
                ErrorMessage: 'Authenticated user context is required to complete OAuth connection.',
            };
        }
        const accountType = await this.store.ResolveAccountType(rawTypeCode);
        if (!accountType || !IsOAuthFlow(accountType.AuthFlow)) {
            return {
                Success: false,
                TypeName: rawTypeCode,
                Provider: rawTypeCode,
                TypeCode: rawTypeCode,
                Slug: rawTypeCode,
                StatusCode: 400,
                ErrorCode: 'unsupported_type',
                ErrorMessage: 'Unsupported OAuth connected account type.',
            };
        }
        const cleanCode = (code ?? '').trim();
        if (!cleanCode) {
            return {
                Success: false,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                Provider: accountType.Name,
                TypeCode: accountType.Code,
                Slug: accountType.Code,
                StatusCode: 400,
                ErrorCode: 'invalid_request',
                ErrorMessage: 'Authorization code is required.',
            };
        }

        const verified = this.inspectState(state, accountType);
        if (!verified.Ok || !verified.Nonce || !verified.UserId || !verified.ExpiresAtMs) {
            return {
                Success: false,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                Provider: accountType.Name,
                TypeCode: accountType.Code,
                Slug: accountType.Code,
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
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                Provider: accountType.Name,
                TypeCode: accountType.Code,
                Slug: accountType.Code,
                StatusCode: 403,
                TargetOrigin: verified.Origin,
                ErrorCode: 'state_user_mismatch',
                ErrorMessage: 'OAuth authorization state does not belong to the signed-in user.',
            };
        }

        const consumedOk = await this.consumeNonceAtomically(verified.Nonce, verified.ExpiresAtMs);
        if (!consumedOk) {
            return {
                Success: false,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                Provider: accountType.Name,
                TypeCode: accountType.Code,
                Slug: accountType.Code,
                StatusCode: 400,
                TargetOrigin: verified.Origin,
                ErrorCode: 'state_replayed_or_unknown',
                ErrorMessage: 'OAuth authorization state was already used or is unknown.',
            };
        }

        const appConfig = await this.ResolveOAuthTypeAppConfig(accountType.Code, verified.RequestedScopes);
        if (!appConfig) {
            return {
                Success: false,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                Provider: accountType.Name,
                TypeCode: accountType.Code,
                Slug: accountType.Code,
                StatusCode: 403,
                TargetOrigin: verified.Origin,
                ErrorCode: 'provider_unavailable',
                ErrorMessage: 'This account type is disabled for your organization or unconfigured.',
            };
        }

        try {
            const exchanged = await ExchangeOAuthAuthorizationCode({
                Config: appConfig,
                Code: cleanCode,
                CodeVerifier: verified.CodeVerifier ?? null,
                NowMs: this.nowFn(),
                FetchFn: this.customFetchFn,
            });
            const profile = await FetchAndVerifyOAuthProfile({
                AccountType: appConfig.AccountType,
                OAuthConfig: appConfig.OAuthConfig,
                ClientId: appConfig.ClientId,
                TenantId: appConfig.TenantId,
                AccessToken: exchanged.AccessToken,
                RawTokenResponse: exchanged.RawResponse,
                FetchFn: this.customFetchFn,
            });

            const scopeDelimiter = appConfig.OAuthConfig.scopeParam === 'user_scope' ? ',' : ' ';
            const restrictCompletedToNonMailbox =
                AreScopesNonMailboxOnly(exchanged.GrantedScopes || verified.RequestedScopes) &&
                !(await this.isTypeEnabledAtStart(accountType));
            const fallbackAppScopes = restrictCompletedToNonMailbox
                ? FilterNonMailboxScopes(appConfig.Scopes, scopeDelimiter)
                : appConfig.Scopes;
            const resolvedFlowScopes = exchanged.GrantedScopes || verified.RequestedScopes || fallbackAppScopes;
            let effectiveGrantedScopes: string;
            if (verified.ExplicitScopeReplace) {
                effectiveGrantedScopes = resolvedFlowScopes;
            } else {
                const rawExistingGrantedForCompletion =
                    typeof this.store.GetExistingGrantedScopes === 'function'
                        ? await this.store.GetExistingGrantedScopes(user.ID, accountType.ID, verified.AccountId ?? null)
                        : null;
                const existingGrantedForCompletion = restrictCompletedToNonMailbox
                    ? FilterNonMailboxScopes(rawExistingGrantedForCompletion, scopeDelimiter)
                    : rawExistingGrantedForCompletion;
                effectiveGrantedScopes = MergeGrantedScopeStrings(
                    existingGrantedForCompletion,
                    resolvedFlowScopes,
                    scopeDelimiter
                );
            }

            if (typeof this.store.ValidateConnectPolicy === 'function') {
                const policy = await this.store.ValidateConnectPolicy({
                    Provider: accountType.Name,
                    AccountType: accountType,
                    Phase: 'complete',
                    ExternalEmail: profile.ExternalEmail,
                    TenantId: profile.TenantId,
                    RequestedScopes: effectiveGrantedScopes,
                });
                if (!policy.Allowed) {
                    await RevokeOAuthTokensBestEffort({
                        TypeCode: accountType.Code,
                        TypeName: accountType.Name,
                        RevokeUrlTemplate: appConfig.OAuthConfig.revokeUrl,
                        Tokens: [{ AccessToken: exchanged.AccessToken, RefreshToken: exchanged.RefreshToken }],
                        Creds: { ClientId: appConfig.ClientId, ClientSecret: appConfig.ClientSecret, TenantId: appConfig.TenantId },
                        FetchFn: this.customFetchFn,
                    });
                    return {
                        Success: false,
                        TypeId: accountType.ID,
                        TypeName: accountType.Name,
                        Provider: accountType.Name,
                        TypeCode: accountType.Code,
                        Slug: accountType.Code,
                        StatusCode: 403,
                        TargetOrigin: verified.Origin,
                        ErrorCode: policy.ErrorCode ?? 'domain_not_allowed',
                        ErrorMessage: policy.ErrorMessage ?? 'Connected account is not allowed by organization policy.',
                    };
                }
            }
            const saved = await this.store.UpsertConnectedAccountAndToken({
                UserId: user.ID,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                TypeCode: accountType.Code,
                AllowMultiplePerUser: accountType.AllowMultiplePerUser,
                AccountId: verified.AccountId ?? null,
                Label: verified.Label ?? null,
                Profile: profile,
                GrantedScopes: effectiveGrantedScopes,
                AccessToken: exchanged.AccessToken,
                RefreshToken: exchanged.RefreshToken,
                TokenType: exchanged.TokenType,
                ExpiresAt: exchanged.ExpiresAt,
            });
            LogStatus(
                `[UserConnectedAccountOAuth] Connected ${accountType.Name} account (${saved.ConnectedAccountId}) for user ${user.ID}`
            );
            return {
                Success: true,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                Provider: accountType.Name,
                TypeCode: accountType.Code,
                Slug: accountType.Code,
                ConnectedAccountId: saved.ConnectedAccountId,
                ExternalEmail: profile.ExternalEmail,
                GrantedScopes: effectiveGrantedScopes,
                TargetOrigin: verified.Origin,
                StatusCode: 200,
            };
        } catch (error) {
            const rawMsg = RedactSensitiveOAuthText(error instanceof Error ? error.message : String(error));
            LogError(`[UserConnectedAccountOAuth] Completion failed for ${accountType.Name}: ${rawMsg}`);
            if (error instanceof ConnectedAccountOAuthError && error.ErrorCode === 'identity_mismatch') {
                return {
                    Success: false,
                    TypeId: accountType.ID,
                    TypeName: accountType.Name,
                    Provider: accountType.Name,
                    TypeCode: accountType.Code,
                    Slug: accountType.Code,
                    StatusCode: 409,
                    TargetOrigin: verified.Origin,
                    ErrorCode: 'identity_mismatch',
                    ErrorMessage: 'Reconnection used a different external account than the existing connection.',
                };
            }
            return {
                Success: false,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                Provider: accountType.Name,
                TypeCode: accountType.Code,
                Slug: accountType.Code,
                StatusCode: 400,
                TargetOrigin: verified.Origin,
                ErrorCode: 'token_exchange_failed',
                ErrorMessage: 'Authorization with the provider could not be completed. Please try again.',
            };
        }
    }

    /**
     * Connects a non-OAuth user account (`API Key` or `Personal Access Token`), validating input fields
     * strictly against `FieldSchemaJSON` and encrypting secrets straight into `MJ: User Connected Account Tokens` under `System`.
     */
    public async ConnectSecretAccount(
        rawTypeCode: string,
        user: UserInfo,
        input: {
            Fields: Readonly<Record<string, string>>;
            Label?: string | null;
            AccountId?: string | null;
            GrantedScopes?: string | null;
        }
    ): Promise<ConnectSecretAccountResult> {
        return ExecuteConnectSecretAccountFlow({
            Store: this.store,
            RawTypeCode: rawTypeCode,
            User: user,
            Fields: input.Fields,
            Label: input.Label,
            AccountId: input.AccountId,
            GrantedScopes: input.GrantedScopes,
        });
    }

    /** Registers this service's provider-revocation callback as the canonical server-side handler for `MJCoreEntitiesServer` (`N2`). */
    public RegisterServerProviderRevoker(): void {
        RegisterConnectedAccountProviderRevoker(async ({ Provider, Type, TypeID, Tokens }) => {
            const identifier = TypeID ?? Type ?? Provider ?? '';
            if (identifier) {
                await this.RevokeTokensForProviderBestEffort(identifier, Tokens);
            }
        });
    }

    /** Best-effort upstream revocation for `typeIdentifier` (Google, Slack, Zoom, or custom `revokeUrl`). */
    public async RevokeTokensForProviderBestEffort(
        typeIdentifier: string,
        tokens: ReadonlyArray<ConnectedAccountRevocationToken>
    ): Promise<void> {
        if (!typeIdentifier.trim() || tokens.length === 0) {
            return;
        }
        const accountType = await this.store.ResolveAccountType(typeIdentifier).catch(() => null);
        const typeCode = accountType?.Code ?? NormalizeConnectedAccountProvider(typeIdentifier)?.Slug ?? typeIdentifier.trim().toLowerCase();
        const typeName = accountType?.Name ?? NormalizeConnectedAccountProvider(typeIdentifier)?.Provider ?? typeIdentifier.trim();
        let creds: { ClientId: string; ClientSecret: string; TenantId: string } | null = null;
        if (accountType && (typeCode === 'zoom' || Boolean(accountType.OAuthConfig?.revokeUrl))) {
            creds = await this.resolveOAuthCredentials(accountType).catch(() => null);
        }
        await RevokeOAuthTokensBestEffort({
            TypeCode: typeCode,
            TypeName: typeName,
            RevokeUrlTemplate: accountType?.OAuthConfig?.revokeUrl ?? null,
            Tokens: tokens,
            Creds: creds,
            FetchFn: this.customFetchFn,
        });
    }

    /** Disconnects the authenticated user's own connected account(s), best-effort revokes tokens upstream, and purges tokens + bindings. */
    public async DisconnectAccount(
        rawTypeCode: string,
        user: UserInfo,
        options?: { AccountId?: string | null }
    ): Promise<DisconnectAccountResult> {
        return ExecuteDisconnectConnectedAccountFlow({
            Store: this.store,
            RawTypeCode: rawTypeCode,
            User: user,
            AccountId: options?.AccountId,
            RevokeTokensBestEffort: (typeCode, tokens) => this.RevokeTokensForProviderBestEffort(typeCode, tokens),
        });
    }

    /**
     * Enables or disables a connected account type organization-wide for organization Owners
     * or holders of the `Connected Accounts: Manage Organization Connectors` authorization.
     */
    public async SetTypeEnabledForOrg(
        rawTypeCode: string,
        user: UserInfo,
        enabled: boolean,
        options?: { AuthorizationMetadata?: Parameters<typeof ExecuteSetTypeEnabledForOrgFlow>[0]['AuthorizationMetadata'] }
    ): Promise<{ TypeId: string; Name: string; Code: string; IsEnabledForOrg: boolean }> {
        return ExecuteSetTypeEnabledForOrgFlow({
            Store: this.store,
            RawTypeCode: rawTypeCode,
            User: user,
            Enabled: enabled,
            AuthorizationMetadata: options?.AuthorizationMetadata,
        });
    }

    /**
     * Returns runtime org-level enablement flags for opt-in Unified Inbox channel drivers
     * (e.g. `{ GoogleChat: false }`), stored in `MJ: Application Settings` so metadata sync never clobbers them.
     */
    public async GetOptInInboxChannelOrgSettings(): Promise<Record<string, boolean>> {
        if (typeof this.store.GetOptInInboxChannelOrgSettings !== 'function') {
            return { GoogleChat: false };
        }
        return this.store.GetOptInInboxChannelOrgSettings();
    }

    /**
     * Enables or disables a linked opt-in Unified Inbox channel type (e.g., Google Chat) organization-wide.
     */
    public async SetInboxChannelTypeEnabledForOrg(
        rawTypeCode: string,
        channelTypeId: string,
        user: UserInfo,
        enabled: boolean,
        options?: {
            AuthorizationMetadata?: Parameters<
                typeof ExecuteSetInboxChannelTypeEnabledForOrgFlow
            >[0]['AuthorizationMetadata'];
        }
    ): Promise<SetInboxChannelTypeEnabledForOrgResult> {
        return ExecuteSetInboxChannelTypeEnabledForOrgFlow({
            Store: this.store,
            RawTypeCode: rawTypeCode,
            ChannelTypeId: channelTypeId,
            User: user,
            Enabled: enabled,
            AuthorizationMetadata: options?.AuthorizationMetadata,
        });
    }

    private async evaluateConnectPolicyAtStart(
        accountType: ConnectedAccountTypeDescriptor,
        requestedScopes?: string | readonly string[] | null
    ): Promise<{ Allowed: boolean; Reason: string | null }> {
        if (typeof this.store.ValidateConnectPolicy === 'function') {
            const policy = await this.store.ValidateConnectPolicy({
                Provider: accountType.Name,
                AccountType: accountType,
                Phase: 'start',
                ...(requestedScopes != null ? { RequestedScopes: requestedScopes } : {}),
            });
            if (policy.Allowed) {
                return { Allowed: true, Reason: null };
            }
            const rawReason = policy.ErrorMessage?.trim();
            return {
                Allowed: false,
                Reason: rawReason ? RedactSensitiveOAuthText(rawReason) : null,
            };
        }
        if (typeof this.store.IsProviderEnabledForOrg === 'function') {
            const allowed = await this.store.IsProviderEnabledForOrg(accountType.Name);
            return {
                Allowed: allowed,
                Reason: allowed ? null : `Organization policy does not allow '${accountType.Name}' connected accounts.`,
            };
        }
        return { Allowed: accountType.IsEnabledForOrg, Reason: null };
    }

    private async isTypeEnabledAtStart(
        accountType: ConnectedAccountTypeDescriptor,
        requestedScopes?: string | readonly string[] | null
    ): Promise<boolean> {
        const evaluated = await this.evaluateConnectPolicyAtStart(accountType, requestedScopes);
        return evaluated.Allowed;
    }

    private async isTypeConfigured(accountType: ConnectedAccountTypeDescriptor): Promise<boolean> {
        if (IsSecretFlow(accountType.AuthFlow)) {
            return Boolean(accountType.FieldSchema && accountType.FieldSchema.fields?.length > 0);
        }
        if (!accountType.OAuthConfig || !IsOAuthConfigSafe(accountType.OAuthConfig)) {
            return false;
        }
        const creds = await this.resolveOAuthCredentials(accountType);
        return Boolean(creds);
    }

    private async resolveOAuthCredentials(
        accountType: ConnectedAccountTypeDescriptor
    ): Promise<{ ClientId: string; ClientSecret: string; TenantId: string } | null> {
        return ResolveOAuthCredentialsForType({
            AccountType: accountType,
            MetadataProvider: this.metadataProvider,
            ResolveFromStore: () => this.store.ResolveCredentialAppConfig(accountType),
        });
    }

    private async consumeNonceAtomically(nonce: string, expiresAtMs: number): Promise<boolean> {
        this.evictExpiredFlowsAndNonces(this.nowFn());
        if (this.consumedNonces.has(nonce) || this.consumedNonces.size >= MAX_CONSUMED_NONCES) {
            return false;
        }
        this.consumedNonces.set(nonce, expiresAtMs);
        this.pendingFlows.delete(nonce);
        if (typeof this.store.ConsumeOAuthNonce === 'function') {
            return this.store.ConsumeOAuthNonce(nonce, expiresAtMs);
        }
        return true;
    }

    private inspectState(rawState: string, expectedType: ConnectedAccountTypeDescriptor) {
        const nowMs = this.nowFn();
        this.evictExpiredFlowsAndNonces(nowMs);
        return InspectPendingOAuthState({
            HmacSecretOverride: this.hmacSecretOverride,
            RawState: rawState,
            ExpectedType: expectedType,
            NowMs: nowMs,
            PendingFlows: this.pendingFlows,
            ConsumedNonces: this.consumedNonces,
        });
    }

    private buildExtraAuthorizeParams(params: {
        BaseParams?: Readonly<Record<string, string>>;
        TypeCode: string;
        IsIncrementalConsent: boolean;
        IsReconnect: boolean;
        HasScopesBeyondDefaults: boolean;
    }): Record<string, string> {
        const extraAuthorizeParams: Record<string, string> = {
            ...(params.BaseParams ?? {}),
        };
        const normalizedType = NormalizeTypeLookupKey(params.TypeCode);
        // Google requires `prompt=consent` to re-issue a refresh_token and pick up updated scopes.
        // Never force `prompt=consent` on Microsoft Entra ID (`microsoft365`): in tenants with
        // user-consent restrictions or unverified app registrations, `prompt=consent` forces
        // interactive user consent and hits Entra's "Approval required" wall even after an Entra
        // admin has granted tenant-wide admin consent for every requested scope. Keeping the
        // metadata default (`prompt=select_account`) lets Entra v2 silently issue tokens carrying
        // all already/admin-consented scopes and prompt only when a scope genuinely lacks consent.
        if (normalizedType === 'google') {
            if (params.IsIncrementalConsent) {
                extraAuthorizeParams['include_granted_scopes'] = 'true';
                extraAuthorizeParams['prompt'] = 'consent';
            } else if (params.IsReconnect || params.HasScopesBeyondDefaults) {
                extraAuthorizeParams['prompt'] = 'consent';
            }
        }
        return extraAuthorizeParams;
    }

    private evictExpiredFlowsAndNonces(nowMs: number): void {
        EvictExpiredOAuthEntries(nowMs, this.pendingFlows, this.consumedNonces, this.consumedLaunchTickets);
    }
}
