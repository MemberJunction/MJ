import crypto from 'node:crypto';
import { type IMetadataProvider, LogError, LogStatus, type UserInfo } from '@memberjunction/core';
import {
    type ConnectedAccountAuthFlow,
    type ConnectedAccountFieldSchema,
    type ConnectedAccountOAuthConfig,
    type ConnectedAccountScopeOption,
    type ConnectedAccountTypeCategory,
    ValidateConnectedAccountEnvPrefix,
    ValidateConnectedAccountOAuthUrl,
} from '@memberjunction/core-entities';
import { SafeJSONParse, TrimTrailingSlashes, UUIDsEqual } from '@memberjunction/global';
import {
    DefaultUserConnectedAccountOAuthStore,
    type ConnectedAccountTypeDescriptor,
    type IUserConnectedAccountOAuthStore,
    type VerifiedOAuthProfile,
} from './UserConnectedAccountOAuthStore.js';
import {
    ConnectedAccountOAuthError,
    GeneratePkcePair,
    InterpolateTenantUrlTemplate,
    IsOAuthFlow,
    IsSecretFlow,
    type OAuthJsonObject,
    ReadFirstMappedValue,
    ReadNestedString,
    ValidateSecretAccountFields,
} from './UserConnectedAccountOAuthHelpers.js';

/** Resolved org-level OAuth client application configuration for one metadata-driven account type. */
export interface ResolvedOAuthTypeAppConfig {
    readonly AccountType: ConnectedAccountTypeDescriptor;
    readonly OAuthConfig: ConnectedAccountOAuthConfig;
    readonly ClientId: string;
    readonly ClientSecret: string;
    readonly TenantId: string;
    readonly RedirectUri: string;
    readonly Scopes: string;
}

/** Public availability summary returned to Explorer UI so Connect actions render dynamically. */
export interface ConnectedAccountTypeAvailability {
    readonly TypeId: string;
    readonly Name: string;
    readonly Code: string;
    readonly Category: ConnectedAccountTypeCategory;
    readonly Description: string | null;
    readonly IconClass: string | null;
    readonly LogoURL: string | null;
    readonly AuthFlow: ConnectedAccountAuthFlow;
    readonly AllowMultiplePerUser: boolean;
    readonly EnabledForOrg: boolean;
    readonly Configured: boolean;
    readonly Available: boolean;
    readonly FieldSchema: ConnectedAccountFieldSchema | null;
    readonly AvailableScopes: readonly ConnectedAccountScopeOption[];
}

/** Result returned by {@link UserConnectedAccountOAuthService.StartConnectFlow}. */
export interface StartConnectFlowResult {
    readonly AuthorizeUrl: string;
    readonly TypeId: string;
    readonly TypeName: string;
    readonly TypeCode: string;
    readonly State: string;
    /** Random opaque session-binding token stored in an HttpOnly SameSite=Lax cookie on `/start` and verified on `/callback` (H3). */
    readonly BrowserSessionNonce: string;
    readonly ExpiresAt: Date;
}

/** Result returned by {@link UserConnectedAccountOAuthService.HandleCallback}. */
export interface HandleCallbackResult {
    readonly Success: boolean;
    readonly TypeId?: string;
    readonly TypeName: string;
    readonly TypeCode: string;
    readonly ConnectedAccountId?: string;
    readonly ExternalEmail?: string | null;
    readonly TargetOrigin?: string | null;
    readonly ErrorCode?: string;
    readonly ErrorMessage?: string;
}

/** Result returned by {@link UserConnectedAccountOAuthService.ConnectSecretAccount} (never includes secret values). */
export interface ConnectSecretAccountResult {
    readonly Success: boolean;
    readonly TypeId: string;
    readonly TypeName: string;
    readonly TypeCode: string;
    readonly ConnectedAccountId: string;
    readonly ExternalAccountId: string;
    readonly ExternalEmail: string | null;
    readonly DisplayName: string | null;
    readonly Label: string | null;
}

/** Result returned by {@link UserConnectedAccountOAuthService.DisconnectAccount}. */
export interface DisconnectAccountResult {
    readonly Success: boolean;
    readonly TypeId: string;
    readonly TypeName: string;
    readonly TypeCode: string;
    readonly DisconnectedCount: number;
    readonly PurgedTokenCount: number;
}

/** Injectable options for {@link UserConnectedAccountOAuthService}. */
export interface UserConnectedAccountOAuthServiceOptions {
    Store?: IUserConnectedAccountOAuthStore;
    FetchFn?: typeof fetch;
    HmacSecret?: string;
    ResolveRedirectUri?: (typeCode: string) => string;
    NowFn?: () => number;
    MetadataProvider?: IMetadataProvider;
}

/** Maximum number of concurrent pending OAuth PKCE flows held in memory to prevent memory exhaustion. */
const MAX_PENDING_OAUTH_FLOWS = 10000;
/** 10-minute PKCE/state TTL per OAuth 2.0 authorization code flow security best practices (RFC 6749). */
const DEFAULT_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
/** 32 bytes (256 bits) of CSPRNG entropy for ephemeral per-process fallback HMAC key. */
const EPHEMERAL_HMAC_BYTE_LENGTH = 32;
/** 24 bytes (192 bits) of CSPRNG entropy for single-use OAuth state and browser-session binding nonces. */
const STATE_NONCE_BYTE_LENGTH = 24;
/** Maximum character length matching SQL column `UserConnectedAccount.Label nvarchar(100)`. */
const MAX_ACCOUNT_LABEL_LENGTH = 100;

interface SignedStatePayload {
    userId: string;
    typeId: string;
    typeName: string;
    typeCode: string;
    nonce: string;
    sessionHash: string;
    exp: number;
    origin: string | null;
    label: string | null;
    accountId: string | null;
}

interface PendingPkceEntry {
    CodeVerifier: string | null;
    SessionHash: string;
    UserId: string;
    TypeId: string;
    TypeName: string;
    TypeCode: string;
    Origin: string | null;
    Label: string | null;
    AccountId: string | null;
    RequestedScopes: string;
    ExpiresAtMs: number;
}

let ephemeralFallbackSecret: string | null = null;
let warnedEphemeralSecret = false;

function hashSessionNonce(nonce: string): string {
    return crypto.createHash('sha256').update(nonce, 'utf8').digest('base64url');
}

function resolveDefaultHmacSecret(): string {
    const configured =
        process.env['MJ_OAUTH_STATE_HMAC_SECRET']?.trim() ||
        process.env['MJ_COMMS_HMAC_SECRET']?.trim();
    if (configured) {
        return configured;
    }
    if (!ephemeralFallbackSecret) {
        ephemeralFallbackSecret = crypto.randomBytes(EPHEMERAL_HMAC_BYTE_LENGTH).toString('hex');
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
 * Metadata-driven per-user connected account service supporting BOTH:
 * 1. OAuth 2.0 / OAuth 2.0 PKCE (`OAuth2 PKCE`, `OAuth2`) with HMAC-SHA256 signed single-use state,
 *    browser-session cookie binding (anti-login-CSRF), and HTTPS/non-private SSRF URL validation.
 * 2. User-supplied API Keys & Personal Access Tokens (`API Key`, `Personal Access Token`) validated
 *    against `FieldSchemaJSON` and encrypted straight into `MJ: User Connected Account Tokens` under `System`.
 */
export class UserConnectedAccountOAuthService {
    private readonly store: IUserConnectedAccountOAuthStore;
    private readonly fetchFn: typeof fetch;
    private readonly hmacSecretOverride?: string;
    private readonly resolveRedirectUriFn: (typeCode: string) => string;
    private readonly nowFn: () => number;
    private readonly pendingFlows = new Map<string, PendingPkceEntry>();

    constructor(options?: UserConnectedAccountOAuthServiceOptions) {
        this.store = options?.Store ?? new DefaultUserConnectedAccountOAuthStore(options?.MetadataProvider);
        this.fetchFn = options?.FetchFn ?? globalThis.fetch.bind(globalThis);
        this.hmacSecretOverride = options?.HmacSecret;
        this.resolveRedirectUriFn =
            options?.ResolveRedirectUri ??
            ((typeCode) => {
                const base = TrimTrailingSlashes(process.env['MJAPI_PUBLIC_URL']?.trim() || 'http://localhost:4000');
                return `${base}/oauth/connected-accounts/${encodeURIComponent(typeCode)}/callback`;
            });
        this.nowFn = options?.NowFn ?? (() => Date.now());
    }

    /** Lists all active `MJ: User Connected Account Types` with org enablement and credential readiness. */
    public async ListProviderAvailability(): Promise<ConnectedAccountTypeAvailability[]> {
        const types = await this.store.ListAccountTypes();
        const results: ConnectedAccountTypeAvailability[] = [];

        for (const accountType of types) {
            if (accountType.Status !== 'Active') {
                continue;
            }
            const configured = await this.isTypeConfigured(accountType);
            const availableScopes =
                accountType.OAuthConfig?.availableScopes ?? accountType.FieldSchema?.availableScopes ?? [];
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
                Configured: configured,
                Available: accountType.IsEnabledForOrg && configured,
                FieldSchema: accountType.FieldSchema,
                AvailableScopes: availableScopes,
            });
        }
        return results;
    }

    /**
     * Resolves org-level OAuth client credentials and validated HTTPS endpoints for a metadata-driven account type.
     * Fails closed (returns `null`) when disabled for org, non-OAuth, failing SSRF/envPrefix checks, or missing credentials.
     */
    public async ResolveOAuthTypeAppConfig(
        rawTypeCode: string
    ): Promise<ResolvedOAuthTypeAppConfig | null> {
        const accountType = await this.store.ResolveAccountType(rawTypeCode);
        if (!accountType || accountType.Status !== 'Active' || !accountType.IsEnabledForOrg) {
            return null;
        }
        if (!IsOAuthFlow(accountType.AuthFlow) || !accountType.OAuthConfig) {
            return null;
        }
        if (!this.isOAuthConfigSafe(accountType.OAuthConfig)) {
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

    /** Starts an authenticated per-user OAuth 2.0 / PKCE flow bound to a browser-session nonce. */
    public async StartConnectFlow(
        rawTypeCode: string,
        user: UserInfo,
        options?: { Origin?: string | null; Scopes?: string | null; Label?: string | null; AccountId?: string | null }
    ): Promise<StartConnectFlowResult> {
        if (!user?.ID?.trim()) {
            throw new ConnectedAccountOAuthError(
                401,
                'unauthorized',
                'Authenticated user context is required to start OAuth connection flow.'
            );
        }
        const appConfig = await this.ResolveOAuthTypeAppConfig(rawTypeCode);
        if (!appConfig) {
            throw new ConnectedAccountOAuthError(
                403,
                'provider_unavailable',
                `Connected account type '${rawTypeCode}' is not enabled for this organization, does not use OAuth, or is missing OAuth client credentials.`
            );
        }

        const scopes = this.resolveRequestedScopes(appConfig, options?.Scopes);
        const nowMs = this.nowFn();
        this.evictExpiredPendingFlows(nowMs);
        if (this.pendingFlows.size >= MAX_PENDING_OAUTH_FLOWS) {
            throw new ConnectedAccountOAuthError(
                503,
                'oauth_capacity_exceeded',
                'Too many pending authorization flows are currently in progress. Please try again shortly.'
            );
        }

        const usePkce = appConfig.AccountType.AuthFlow === 'OAuth2 PKCE';
        const pkce = usePkce ? GeneratePkcePair() : null;
        const nonce = crypto.randomBytes(STATE_NONCE_BYTE_LENGTH).toString('base64url');
        const browserSessionNonce = crypto.randomBytes(STATE_NONCE_BYTE_LENGTH).toString('base64url');
        const sessionHash = hashSessionNonce(browserSessionNonce);
        const expiresAtMs = nowMs + DEFAULT_OAUTH_STATE_TTL_MS;
        const origin = options?.Origin?.trim() || null;
        const label = options?.Label?.trim().slice(0, MAX_ACCOUNT_LABEL_LENGTH) || null;
        const accountId = options?.AccountId?.trim() || null;

        const payload: SignedStatePayload = {
            userId: user.ID,
            typeId: appConfig.AccountType.ID,
            typeName: appConfig.AccountType.Name,
            typeCode: appConfig.AccountType.Code,
            nonce,
            sessionHash,
            exp: expiresAtMs,
            origin,
            label,
            accountId,
        };
        const state = this.signState(payload);

        this.pendingFlows.set(nonce, {
            CodeVerifier: pkce?.CodeVerifier ?? null,
            SessionHash: sessionHash,
            UserId: user.ID,
            TypeId: appConfig.AccountType.ID,
            TypeName: appConfig.AccountType.Name,
            TypeCode: appConfig.AccountType.Code,
            Origin: origin,
            Label: label,
            AccountId: accountId,
            RequestedScopes: scopes,
            ExpiresAtMs: expiresAtMs,
        });

        const authorizeUrl = this.buildAuthorizeUrl(appConfig, scopes, state, pkce?.CodeChallenge ?? null);

        return {
            AuthorizeUrl: authorizeUrl,
            TypeId: appConfig.AccountType.ID,
            TypeName: appConfig.AccountType.Name,
            TypeCode: appConfig.AccountType.Code,
            State: state,
            BrowserSessionNonce: browserSessionNonce,
            ExpiresAt: new Date(expiresAtMs),
        };
    }

    /**
     * Handles the OAuth callback: verifies state signature, single-use nonce, browser-session binding
     * cookie (`browserSessionNonce`), exchanges code, fetches profile, persists vault, and maps any
     * internal failure to a fixed generic error message (never leaking DB internals to unauthenticated HTML).
     */
    public async HandleCallback(
        rawTypeCode: string,
        code: string,
        state: string,
        browserSessionNonce: string | null
    ): Promise<HandleCallbackResult> {
        const accountType = await this.store.ResolveAccountType(rawTypeCode);
        if (!accountType) {
            return {
                Success: false,
                TypeName: rawTypeCode,
                TypeCode: rawTypeCode,
                ErrorCode: 'unsupported_type',
                ErrorMessage: 'Unsupported connected account type.',
            };
        }

        const verified = this.verifyAndConsumeState(state, accountType, browserSessionNonce);
        if (!verified.Ok || !verified.Entry) {
            return {
                Success: false,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                TypeCode: accountType.Code,
                TargetOrigin: verified.Origin ?? null,
                ErrorCode: verified.ErrorCode ?? 'invalid_state',
                ErrorMessage: verified.ErrorMessage ?? 'Invalid OAuth state.',
            };
        }

        const appConfig = await this.ResolveOAuthTypeAppConfig(accountType.Code);
        if (!appConfig) {
            return {
                Success: false,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                TypeCode: accountType.Code,
                TargetOrigin: verified.Entry.Origin,
                ErrorCode: 'provider_unavailable',
                ErrorMessage: 'This account type is currently unavailable. Please contact your administrator.',
            };
        }

        try {
            const exchanged = await this.exchangeAuthorizationCode(appConfig, code, verified.Entry.CodeVerifier);
            const profile = await this.fetchVerifiedProfile(appConfig, exchanged.AccessToken, exchanged.RawResponse);
            const saved = await this.store.UpsertConnectedAccountAndToken({
                UserId: verified.Entry.UserId,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                TypeCode: accountType.Code,
                AllowMultiplePerUser: accountType.AllowMultiplePerUser,
                AccountId: verified.Entry.AccountId,
                Label: verified.Entry.Label,
                Profile: profile,
                GrantedScopes: exchanged.GrantedScopes || verified.Entry.RequestedScopes,
                AccessToken: exchanged.AccessToken,
                RefreshToken: exchanged.RefreshToken,
                TokenType: exchanged.TokenType,
                ExpiresAt: exchanged.ExpiresAt,
            });
            LogStatus(
                `[UserConnectedAccountOAuth] Connected ${accountType.Name} account (${saved.ConnectedAccountId}) for user ${verified.Entry.UserId}`
            );
            return {
                Success: true,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                TypeCode: accountType.Code,
                ConnectedAccountId: saved.ConnectedAccountId,
                ExternalEmail: profile.ExternalEmail,
                TargetOrigin: verified.Entry.Origin,
            };
        } catch (error) {
            const rawMsg = error instanceof Error ? error.message : String(error);
            LogError(`[UserConnectedAccountOAuth] Callback failed for ${accountType.Name}: ${rawMsg}`);
            if (error instanceof ConnectedAccountOAuthError && error.ErrorCode === 'identity_mismatch') {
                return {
                    Success: false,
                    TypeId: accountType.ID,
                    TypeName: accountType.Name,
                    TypeCode: accountType.Code,
                    TargetOrigin: verified.Entry.Origin,
                    ErrorCode: 'identity_mismatch',
                    ErrorMessage: 'Reconnection used a different external account than the existing connection.',
                };
            }
            return {
                Success: false,
                TypeId: accountType.ID,
                TypeName: accountType.Name,
                TypeCode: accountType.Code,
                TargetOrigin: verified.Entry.Origin,
                ErrorCode: 'token_exchange_failed',
                ErrorMessage: 'Authorization could not be completed. Please close this window and try again.',
            };
        }
    }

    /**
     * Connects a non-OAuth user account (`API Key` or `Personal Access Token`), validating input fields
     * strictly against `FieldSchemaJSON`, deriving scopes strictly from configured `availableScopes`,
     * encrypting secrets straight into `MJ: User Connected Account Tokens` under `System`, and NEVER echoing secrets.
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
        if (!user?.ID?.trim()) {
            throw new ConnectedAccountOAuthError(
                401,
                'unauthorized',
                'Authenticated user context is required to connect an account.'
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
        if (!IsSecretFlow(accountType.AuthFlow)) {
            throw new ConnectedAccountOAuthError(
                403,
                'provider_unavailable',
                `Connected account type '${accountType.Name}' uses '${accountType.AuthFlow}' and cannot be connected via direct secret entry.`
            );
        }
        const schema = accountType.FieldSchema;
        if (!schema || !Array.isArray(schema.fields) || schema.fields.length === 0) {
            throw new ConnectedAccountOAuthError(
                403,
                'provider_unavailable',
                `Connected account type '${accountType.Name}' is missing a valid FieldSchemaJSON definition.`
            );
        }

        const validated = ValidateSecretAccountFields(accountType.Name, schema, input.Fields ?? {});
        const label = input.Label?.trim().slice(0, MAX_ACCOUNT_LABEL_LENGTH) || null;
        const allowedScopeNames = new Set((schema.availableScopes ?? []).map((s) => s.scope.trim()).filter(Boolean));
        const requestedSecretScopes = (input.GrantedScopes ?? '')
            .split(/[\s,]+/)
            .map((s) => s.trim())
            .filter((s) => s.length > 0 && allowedScopeNames.has(s));

        const saved = await this.store.UpsertConnectedAccountAndToken({
            UserId: user.ID,
            TypeId: accountType.ID,
            TypeName: accountType.Name,
            TypeCode: accountType.Code,
            AllowMultiplePerUser: accountType.AllowMultiplePerUser,
            AccountId: input.AccountId?.trim() || null,
            Label: label,
            Profile: validated.Profile,
            GrantedScopes: requestedSecretScopes.join(' '),
            AccessToken: validated.PrimarySecret,
            RefreshToken: null,
            TokenType: schema.tokenType?.trim() || 'Bearer',
            ExpiresAt: null,
            ExtraSecretFields: validated.SecretPayload,
        });

        LogStatus(
            `[UserConnectedAccountOAuth] Connected ${accountType.Name} (${accountType.AuthFlow}) account (${saved.ConnectedAccountId}) for user ${user.ID}`
        );

        return {
            Success: true,
            TypeId: accountType.ID,
            TypeName: accountType.Name,
            TypeCode: accountType.Code,
            ConnectedAccountId: saved.ConnectedAccountId,
            ExternalAccountId: validated.Profile.ExternalAccountId,
            ExternalEmail: validated.Profile.ExternalEmail,
            DisplayName: validated.Profile.DisplayName,
            Label: label,
        };
    }

    /** Disconnects the authenticated user's own connected account(s) for `rawTypeCode` and purges tokens & bindings. */
    public async DisconnectAccount(
        rawTypeCode: string,
        user: UserInfo,
        options?: { AccountId?: string | null }
    ): Promise<DisconnectAccountResult> {
        if (!user?.ID?.trim()) {
            throw new ConnectedAccountOAuthError(
                401,
                'unauthorized',
                'Authenticated user context is required to disconnect an account.'
            );
        }
        const accountType = await this.store.ResolveAccountType(rawTypeCode);
        if (!accountType) {
            throw new ConnectedAccountOAuthError(
                400,
                'unsupported_type',
                `Unsupported connected account type '${rawTypeCode}'.`
            );
        }
        const result = await this.store.DisconnectUserAccount(user.ID, {
            TypeId: accountType.ID,
            AccountId: options?.AccountId?.trim() || null,
        });
        return {
            Success: true,
            TypeId: accountType.ID,
            TypeName: accountType.Name,
            TypeCode: accountType.Code,
            DisconnectedCount: result.DisconnectedCount,
            PurgedTokenCount: result.PurgedTokenCount,
        };
    }

    private isOAuthConfigSafe(cfg: ConnectedAccountOAuthConfig): boolean {
        if (ValidateConnectedAccountOAuthUrl(cfg.authorizeUrl, 'authorizeUrl')) {
            return false;
        }
        if (ValidateConnectedAccountOAuthUrl(cfg.tokenUrl, 'tokenUrl')) {
            return false;
        }
        if (cfg.userInfoUrl && ValidateConnectedAccountOAuthUrl(cfg.userInfoUrl, 'userInfoUrl')) {
            return false;
        }
        if (ValidateConnectedAccountEnvPrefix(cfg.envPrefix)) {
            return false;
        }
        return true;
    }

    private async isTypeConfigured(accountType: ConnectedAccountTypeDescriptor): Promise<boolean> {
        if (IsSecretFlow(accountType.AuthFlow)) {
            return Boolean(accountType.FieldSchema && accountType.FieldSchema.fields?.length > 0);
        }
        if (!accountType.OAuthConfig || !this.isOAuthConfigSafe(accountType.OAuthConfig)) {
            return false;
        }
        const creds = await this.resolveOAuthCredentials(accountType);
        return Boolean(creds);
    }

    private async resolveOAuthCredentials(
        accountType: ConnectedAccountTypeDescriptor
    ): Promise<{ ClientId: string; ClientSecret: string; TenantId: string } | null> {
        const defaultTenant = accountType.OAuthConfig?.defaultTenantId?.trim() || 'common';
        const fromCreds = await this.store.ResolveCredentialAppConfig(accountType);
        if (fromCreds?.ClientId && fromCreds?.ClientSecret) {
            return {
                ClientId: fromCreds.ClientId,
                ClientSecret: fromCreds.ClientSecret,
                TenantId: fromCreds.TenantId || defaultTenant,
            };
        }
        const rawPrefix = accountType.OAuthConfig?.envPrefix?.trim();
        if (rawPrefix && ValidateConnectedAccountEnvPrefix(rawPrefix)) {
            return null;
        }
        const envPrefix =
            rawPrefix || `OAUTH_${accountType.Code.toUpperCase().replace(/[^A-Z0-9]/g, '')}`;
        if (ValidateConnectedAccountEnvPrefix(envPrefix)) {
            return null;
        }
        const clientId = process.env[`${envPrefix}_CLIENT_ID`]?.trim() ?? '';
        const clientSecret = process.env[`${envPrefix}_CLIENT_SECRET`]?.trim() ?? '';
        const tenantId = process.env[`${envPrefix}_TENANT_ID`]?.trim() || defaultTenant;
        if (!clientId || !clientSecret) {
            return null;
        }
        return { ClientId: clientId, ClientSecret: clientSecret, TenantId: tenantId };
    }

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
        expectedType: ConnectedAccountTypeDescriptor,
        browserSessionNonce: string | null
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
            return {
                Ok: false,
                ErrorCode: 'invalid_state_signature',
                ErrorMessage: 'OAuth state signature verification failed.',
                Origin: null,
            };
        }

        const decodedJson = Buffer.from(encoded, 'base64url').toString('utf8');
        const payload = SafeJSONParse<SignedStatePayload>(decodedJson);
        if (!payload || !payload.nonce || !payload.userId || !payload.typeId || !payload.sessionHash) {
            return {
                Ok: false,
                ErrorCode: 'invalid_state_payload',
                ErrorMessage: 'OAuth state payload is invalid.',
                Origin: null,
            };
        }
        if (!UUIDsEqual(payload.typeId, expectedType.ID) || payload.typeCode !== expectedType.Code) {
            return {
                Ok: false,
                ErrorCode: 'provider_mismatch',
                ErrorMessage: 'OAuth state account type does not match callback route.',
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

        // H3: Verify browser-session binding cookie BEFORE consuming pending state (prevents login-CSRF).
        const candidateNonce = browserSessionNonce?.trim() ?? '';
        if (!candidateNonce) {
            return {
                Ok: false,
                ErrorCode: 'session_binding_mismatch',
                ErrorMessage: 'OAuth session verification failed. Please initiate the connection from the same browser.',
                Origin: payload.origin ?? null,
            };
        }
        const providedSessionHash = Buffer.from(hashSessionNonce(candidateNonce), 'utf8');
        const expectedSessionHash = Buffer.from(payload.sessionHash, 'utf8');
        if (
            providedSessionHash.length !== expectedSessionHash.length ||
            !crypto.timingSafeEqual(providedSessionHash, expectedSessionHash)
        ) {
            return {
                Ok: false,
                ErrorCode: 'session_binding_mismatch',
                ErrorMessage: 'OAuth session verification failed. Please initiate the connection from the same browser.',
                Origin: payload.origin ?? null,
            };
        }

        const pending = this.pendingFlows.get(payload.nonce);
        this.pendingFlows.delete(payload.nonce);
        if (!pending || pending.ExpiresAtMs <= nowMs) {
            return {
                Ok: false,
                ErrorCode: 'state_replayed_or_unknown',
                ErrorMessage: 'OAuth authorization state was already used or is unknown.',
                Origin: payload.origin ?? null,
            };
        }
        if (
            !UUIDsEqual(pending.UserId, payload.userId) ||
            !UUIDsEqual(pending.TypeId, expectedType.ID) ||
            pending.SessionHash !== payload.sessionHash
        ) {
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

    private resolveRequestedScopes(config: ResolvedOAuthTypeAppConfig, requested?: string | null): string {
        const trimmed = (requested ?? '').trim();
        if (!trimmed) {
            return config.Scopes;
        }
        const delimiter = config.OAuthConfig.scopeParam === 'user_scope' ? ',' : ' ';
        const allowed = new Set<string>();
        for (const s of config.Scopes.split(/[\s,]+/).filter(Boolean)) {
            allowed.add(s);
        }
        for (const opt of config.OAuthConfig.availableScopes ?? []) {
            if (opt.scope?.trim()) {
                allowed.add(opt.scope.trim());
            }
        }
        const filtered = trimmed.split(/[\s,]+/).filter((s) => s && allowed.has(s));
        if (filtered.length === 0) {
            // M4: Never silently broaden back to defaults when every requested scope was disallowed.
            throw new ConnectedAccountOAuthError(
                400,
                'invalid_scopes',
                'None of the requested OAuth scopes are permitted for this connected account type.'
            );
        }
        return filtered.join(delimiter);
    }

    private getHmacSecret(): string {
        return this.hmacSecretOverride?.trim() || resolveDefaultHmacSecret();
    }

    private buildAuthorizeUrl(
        config: ResolvedOAuthTypeAppConfig,
        scopes: string,
        state: string,
        codeChallenge: string | null
    ): string {
        const authorizeEndpoint = InterpolateTenantUrlTemplate(config.OAuthConfig.authorizeUrl, config.TenantId);
        const url = new URL(authorizeEndpoint);
        url.searchParams.set('client_id', config.ClientId);
        if (config.OAuthConfig.scopeParam !== 'user_scope') {
            url.searchParams.set('response_type', 'code');
        }
        url.searchParams.set('redirect_uri', config.RedirectUri);
        if (scopes) {
            url.searchParams.set(config.OAuthConfig.scopeParam || 'scope', scopes);
        }
        url.searchParams.set('state', state);
        if (codeChallenge) {
            url.searchParams.set('code_challenge', codeChallenge);
            url.searchParams.set('code_challenge_method', 'S256');
        }
        const extras = config.OAuthConfig.extraAuthorizeParams ?? {};
        for (const [k, v] of Object.entries(extras)) {
            url.searchParams.set(k, v);
        }
        return url.toString();
    }

    private async exchangeAuthorizationCode(
        config: ResolvedOAuthTypeAppConfig,
        code: string,
        codeVerifier: string | null
    ): Promise<{
        AccessToken: string;
        RefreshToken: string | null;
        TokenType: string;
        GrantedScopes: string;
        ExpiresAt: Date | null;
        RawResponse: OAuthJsonObject;
    }> {
        const body = new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: config.RedirectUri,
        });
        if (codeVerifier) {
            body.set('code_verifier', codeVerifier);
        }
        const headers: Record<string, string> = {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
        };

        if (config.OAuthConfig.tokenAuthMethod === 'basic') {
            const basic = Buffer.from(`${config.ClientId}:${config.ClientSecret}`, 'utf8').toString('base64');
            headers['Authorization'] = `Basic ${basic}`;
        } else {
            body.set('client_id', config.ClientId);
            body.set('client_secret', config.ClientSecret);
        }

        const tokenUrl = InterpolateTenantUrlTemplate(config.OAuthConfig.tokenUrl, config.TenantId);
        const resp = await this.fetchFn(tokenUrl, { method: 'POST', headers, body: body.toString() });
        const data = (await resp.json()) as OAuthJsonObject;
        if (!resp.ok || data['ok'] === false || typeof data['error'] === 'string') {
            const errDesc =
                (typeof data['error_description'] === 'string' && data['error_description']) ||
                (typeof data['error'] === 'string' && data['error']) ||
                'unknown error';
            throw new Error(`OAuth token exchange failed (${resp.status}): ${errDesc}`);
        }

        const rootKey = config.OAuthConfig.tokenResponseRoot?.trim();
        const nested =
            rootKey && data[rootKey] && typeof data[rootKey] === 'object'
                ? (data[rootKey] as OAuthJsonObject)
                : null;

        const accessToken = (ReadNestedString(nested, 'access_token') ?? ReadNestedString(data, 'access_token')) ?? '';
        if (!accessToken) {
            throw new Error(`OAuth token exchange for ${config.AccountType.Name} returned no access_token.`);
        }
        const refreshToken = ReadNestedString(nested, 'refresh_token') ?? ReadNestedString(data, 'refresh_token');
        const tokenType = ReadNestedString(nested, 'token_type') ?? ReadNestedString(data, 'token_type') ?? 'Bearer';
        const grantedScopes = ReadNestedString(nested, 'scope') ?? ReadNestedString(data, 'scope') ?? '';
        const rawExpires = (nested?.['expires_in'] ?? data['expires_in']) as number | undefined;
        const expiresAt =
            typeof rawExpires === 'number' && Number.isFinite(rawExpires) && rawExpires > 0
                ? new Date(this.nowFn() + rawExpires * 1000)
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
        config: ResolvedOAuthTypeAppConfig,
        accessToken: string,
        rawTokenResponse: OAuthJsonObject
    ): Promise<VerifiedOAuthProfile> {
        let userInfoJson: OAuthJsonObject | null = null;
        const userInfoUrlTemplate = config.OAuthConfig.userInfoUrl?.trim();
        if (userInfoUrlTemplate) {
            const userInfoUrl = InterpolateTenantUrlTemplate(userInfoUrlTemplate, config.TenantId);
            const resp = await this.fetchFn(userInfoUrl, {
                headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
            });
            if (resp.ok) {
                userInfoJson = (await resp.json()) as OAuthJsonObject;
            } else if (!config.OAuthConfig.tokenResponseRoot) {
                throw new Error(`${config.AccountType.Name} user profile lookup failed with HTTP ${resp.status}.`);
            }
        }

        const mapping = config.OAuthConfig.profileMapping;
        const externalAccountId =
            ReadFirstMappedValue(mapping?.externalAccountId ?? ['id', 'sub', 'user_id'], userInfoJson, rawTokenResponse);
        if (!externalAccountId) {
            throw new Error(`${config.AccountType.Name} profile verification returned no external account id.`);
        }
        const externalEmail = ReadFirstMappedValue(
            mapping?.externalEmail ?? ['email', 'mail', 'userPrincipalName'],
            userInfoJson,
            rawTokenResponse
        );
        const displayName = ReadFirstMappedValue(
            mapping?.displayName ?? ['displayName', 'name', 'user'],
            userInfoJson,
            rawTokenResponse
        );
        const mappedTenant = ReadFirstMappedValue(mapping?.tenantId, userInfoJson, rawTokenResponse);
        const defaultTenant = config.OAuthConfig.defaultTenantId?.trim() || 'common';
        const tenantId = mappedTenant ?? (config.TenantId !== defaultTenant ? config.TenantId : null);

        return {
            ExternalAccountId: externalAccountId,
            ExternalEmail: externalEmail,
            DisplayName: displayName,
            TenantId: tenantId,
        };
    }
}
