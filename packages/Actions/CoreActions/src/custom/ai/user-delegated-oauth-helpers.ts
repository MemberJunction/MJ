import { type IMetadataProvider, LogError, RunView, type UserInfo, WellKnownUserSource } from '@memberjunction/core';
import {
    type ConnectedAccountOAuthConfig,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    MJUserConnectedAccountTypeEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
    ValidateConnectedAccountEnvPrefix,
    ValidateConnectedAccountOAuthUrl,
    ValidateConnectedAccountTenantId,
} from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import {
    ComputeMissingScopes,
    ParseScopeList,
    type ProviderCredentialsBase,
} from '@memberjunction/communication-types';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, GetGlobalObjectStore, IsValidUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';

/** Refresh access tokens proactively 2 minutes before expiry so in-flight requests do not fail mid-call. */
export const DEFAULT_TOKEN_REFRESH_BUFFER_MS = 2 * 60 * 1000;
/** Default Microsoft Entra ID multi-tenant authority segment when tenantId is unset. */
export const DEFAULT_OAUTH_TENANT_ID = 'common';
/** Upper bound on connected accounts inspected per user+type lookup to prevent unbounded scans. */
export const MAX_CANDIDATE_ACCOUNTS_PER_TYPE = 25;
/** HTTP timeout (ms) bounding outbound OAuth token refresh calls against stalled providers. */
export const OAUTH_REFRESH_HTTP_TIMEOUT_MS = 15_000;
/** Distributed cluster lock lease duration (ms) exceeding 15s HTTP timeout + DB persistence (L4-4). */
export const OAUTH_REFRESH_LEASE_TTL_MS = 35_000;
/** Number of short polls waiting for a peer replica holding a refresh lease to finish rotating tokens. */
export const REFRESH_LEASE_POLL_ATTEMPTS = 5;
/** Sleep delay (ms) between peer token polls while waiting on an active refresh lease. */
export const REFRESH_LEASE_POLL_DELAY_MS = 150;
/** Per-account/type single-flight refresh promise store key. */
export const REFRESH_IN_FLIGHT_STORE_KEY = '__MJ_USER_DELEGATED_OAUTH_REFRESH_FLIGHTS__';
/** Cluster-wide distributed refresh lease provider store key. */
export const DISTRIBUTED_REFRESH_LEASE_STORE_KEY = '__MJ_DELEGATED_OAUTH_REFRESH_LEASE_PROVIDER__';
/** Maximum length for normalized OAuth error codes recorded into `LastError` or logs. */
export const MAX_OAUTH_ERROR_CODE_LENGTH = 80;
/** Maximum length for redacted exception snippets recorded into `LastError`. */
export const MAX_OAUTH_ERROR_SNIPPET_LENGTH = 200;

export const MICROSOFT_CREDENTIAL_NAMES = [
    'OAuth - Microsoft 365',
    'ConnectedAccount:Microsoft 365',
    'OAuth:microsoft365',
] as const;
export const GOOGLE_CREDENTIAL_NAMES = ['OAuth - Google', 'ConnectedAccount:Google', 'OAuth:google'] as const;
export const COMMUNICATION_PROVIDER_ENTITY_NAME = 'MJ: Communication Providers';

const MULTI_TENANT_ENTRA_AUTHORITIES = new Set<string>(['common', 'organizations', 'consumers']);
const MICROSOFT_TENANT_ID_PATTERN = /^[a-zA-Z0-9.-]+$/;

/** Optional cluster-wide lease interface (e.g. Redis `SET NX PX`) preventing cross-replica refresh_token races. */
export interface DelegatedOAuthRefreshLeaseProvider {
    TryAcquireLease(name: string, ttlMs: number): Promise<boolean> | boolean;
    ReleaseLease(name: string): Promise<void> | void;
}

/** Resolved org-level OAuth client application credentials shared between connect and refresh flows. */
export interface ConnectedAccountOAuthAppCredentials {
    readonly ClientId: string;
    readonly ClientSecret: string;
    readonly TenantId: string;
}

/** Non-disconnected connected account summary returned when delegated token resolution fails and fallback must be refused (`SF-1` / `SF2`). */
export interface BrokenDelegatedConnectionInfo {
    readonly ConnectedAccountID: string;
    readonly Provider: string;
    readonly AccountTypeCode?: string | null;
    readonly TypeID?: string;
    readonly Status: Extract<MJUserConnectedAccountEntity['Status'], 'Connected' | 'Error' | 'Expired' | 'Revoked'>;
    readonly LastError: string | null;
    readonly FailureDetail?: string | null;
    readonly GrantedScopes?: readonly string[] | null;
    /** Exact denial reason that prevented delegated access (e.g. `'not_bound_or_disabled'`, `'scope_denied'`, `'type_disabled'`). */
    readonly DenialReason?: string | null;
    /** Required scopes denied by the binding or missing from the token when `DenialReason === 'scope_denied'`. */
    readonly MissingScopes?: readonly string[] | null;
}

/** Optional caller and denial context passed to {@link IUserDelegatedOAuthTokenResolver.InspectBrokenDelegatedConnection}. */
export interface InspectBrokenDelegatedConnectionOptions {
    readonly SkipMailboxScopeCheck?: boolean;
    /** Exact denial reason already determined by {@link IUserDelegatedOAuthTokenResolver.ResolveTokenDecisionForCommunicationProvider}. */
    readonly DenialReason?: string | null;
    /** Specific connected account ID selected by the preceding denial decision (prevents inspecting the wrong row on multi-account types). */
    readonly ConnectedAccountID?: string | null;
    /** Server-stamped calling agent ID so binding/scope denials can be diagnosed truthfully. */
    readonly AgentId?: string | null;
    /** Display name of the calling agent (e.g. `'Pepper'`) for clear user-facing error messages. */
    readonly AgentName?: string | null;
    /** Server-stamped calling application ID for binding diagnostics. */
    readonly ApplicationId?: string | null;
    /** Required OAuth scopes for the denied operation (surfaced on `scope_denied`). */
    readonly RequiredScopes?: readonly string[];
    /** When `true`, evaluates explicit binding access if `DenialReason` was not precomputed. */
    readonly RequireExplicitBinding?: boolean;
}

/** Shared truthful error copy when a calling agent lacks an enabled connected-account binding. */
export function FormatAgentNotBoundMessage(providerDisplayName: string, agentName?: string | null): string {
    const cleanAgent = agentName?.trim() || null;
    const subject = cleanAgent ? `Agent '${cleanAgent}'` : 'This agent';
    return `${subject} does not have access to your connected '${providerDisplayName}' account yet. Grant access in My Agents → Connected Accounts or My Connected Accounts.`;
}

/** Shared truthful error copy when a connected-account binding denies one or more required OAuth scopes. */
export function FormatScopeDeniedMessage(
    providerDisplayName: string,
    deniedScopes: readonly string[],
    agentName?: string | null,
    fallbackContext: string = 'the requested permissions'
): string {
    const cleanAgent = agentName?.trim() || null;
    const subject = cleanAgent ? `Agent '${cleanAgent}'` : 'This agent';
    const scopeText = deniedScopes.length > 0 ? deniedScopes.join(', ') : fallbackContext;
    return `${subject} is not permitted to use required '${providerDisplayName}' scope(s) (${scopeText}) on your connected account. Update the allowed scopes in My Agents → Connected Accounts or My Connected Accounts.`;
}

/** Shared truthful error copy when a connected-account binding has malformed `AllowedScopesJSON`. */
export function FormatInvalidBindingScopesMessage(providerDisplayName: string, agentName?: string | null): string {
    const cleanAgent = agentName?.trim() || null;
    const agentSuffix = cleanAgent ? ` for agent '${cleanAgent}'` : '';
    return `The scope configuration on your '${providerDisplayName}' connected account binding${agentSuffix} is invalid. Review and re-save its permissions in My Agents → Connected Accounts or My Connected Accounts.`;
}

/** Stored OAuth JSON envelope inside `MJ: User Connected Account Tokens.EncryptedTokenJSON`. */
export interface StoredOAuthTokenPayload {
    // case-violation-ok-legacy-back-compat: matches RFC 6749 OAuth token payload snake_case JSON keys
    access_token?: string;
    // case-violation-ok-legacy-back-compat: matches legacy camelCase stored token keys
    accessToken?: string;
    // case-violation-ok-legacy-back-compat: matches RFC 6749 OAuth token payload snake_case JSON keys
    refresh_token?: string;
    // case-violation-ok-legacy-back-compat: matches legacy camelCase stored token keys
    refreshToken?: string;
    // case-violation-ok-legacy-back-compat: matches RFC 6749 OAuth token payload snake_case JSON keys
    token_type?: string;
    // case-violation-ok-legacy-back-compat: matches RFC 6749 OAuth scope string
    scope?: string;
    // case-violation-ok-legacy-back-compat: matches ISO-8601 expiry metadata field
    expires_at?: string;
    // case-violation-ok-legacy-back-compat: matches legacy camelCase expiry metadata field
    expiresAt?: string;
    [key: string]: unknown;
}

/** Parsed OAuth token refresh HTTP JSON response payload. */
export interface RefreshTokenResponsePayload {
    // case-violation-ok-legacy-back-compat: matches RFC 6749 OAuth token response JSON keys
    access_token?: string;
    // case-violation-ok-legacy-back-compat: matches RFC 6749 OAuth token response JSON keys
    refresh_token?: string;
    // case-violation-ok-legacy-back-compat: matches RFC 6749 OAuth token response JSON keys
    token_type?: string;
    // case-violation-ok-legacy-back-compat: matches RFC 6749 OAuth token response JSON keys
    expires_in?: number;
    // case-violation-ok-legacy-back-compat: matches RFC 6749 OAuth token response JSON keys
    scope?: string;
    // case-violation-ok-legacy-back-compat: matches RFC 6749 OAuth error payload keys
    error?: string;
    // case-violation-ok-legacy-back-compat: matches RFC 6749 OAuth error payload keys
    error_description?: string;
}

/** Provider credentials payload carrying a per-user delegated OAuth Bearer token. */
export interface DelegatedCommunicationProviderCredentials extends ProviderCredentialsBase {
    // case-violation-ok-legacy-back-compat: matches MSGraphCredentials & GmailCredentials property names
    accessToken: string;
    // case-violation-ok-legacy-back-compat: matches MSGraphCredentials & GmailCredentials property names
    delegatedAccessToken: string;
    // case-violation-ok-legacy-back-compat: matches MSGraphCredentials property name
    useDelegatedMeEndpoint?: boolean;
    // case-violation-ok-legacy-back-compat: matches MSGraphCredentials & GmailCredentials property names
    allowDelegatedSend?: boolean;
}

/** Optional binding and scope constraints enforced against `MJ: User Connected Account Bindings`. */
export interface DelegatedOAuthResolveOptions {
    readonly AgentId?: string | null;
    readonly ApplicationId?: string | null;
    readonly RequiredScopes?: readonly string[];
    readonly RequireExplicitBinding?: boolean;
    /** Optional specific `MJ: User Connected Accounts.ID` to bind resolution to (never falls back to another account). */
    readonly ConnectedAccountID?: string | null;
    /**
     * When `true`, skips the mailbox-only `EnterpriseScopeMode === 'UtilityMailboxesOnly'` gate
     * on `MJ: Communication Providers` while still enforcing `Status`, `AllowUserDelegatedOAuth`,
     * `AllowedEmailDomains`, and `AllowedOAuthTenantIDs`. Set by non-mailbox surfaces such as
     * Microsoft Teams chat where Exchange mailbox posture does not govern delegated chat access.
     */
    readonly SkipMailboxScopeCheck?: boolean;
}

/** Resolved active delegated OAuth token belonging strictly to the authenticated user. */
export interface UserDelegatedOAuthToken {
    /** Display name of the resolved `MJ: User Connected Account Types` record (e.g. `'Microsoft 365'`, `'Google'`). */
    readonly Provider: string;
    /** Canonical `Code` of the connected account type (e.g. `'microsoft365'`, `'google'`). */
    readonly AccountTypeCode?: string | null;
    readonly TypeID: string;
    readonly ConnectedAccountID: string;
    readonly ExternalEmail: string | null;
    readonly TenantId?: string | null;
    readonly AccessToken: string;
    readonly ExpiresAt: Date | null;
    readonly AllowedScopes?: readonly string[] | null;
    /** Scopes granted by the OAuth provider on this connected account / token. */
    readonly GrantedScopes?: readonly string[] | null;
}

/** Discriminated resolution outcome preventing silent escalation to org credentials when a user account is denied or expired. */
export type DelegatedOAuthResolutionDecision =
    | { readonly Status: 'resolved'; readonly Token: UserDelegatedOAuthToken }
    | {
          readonly Status: 'denied';
          readonly Reason: string;
          readonly ConnectedAccountID?: string;
          readonly Provider?: string;
          readonly AccountTypeCode?: string | null;
          readonly GrantedScopes?: readonly string[] | null;
          readonly RequiredScopes?: readonly string[];
          readonly MissingScopes?: readonly string[];
      }
    | { readonly Status: 'no_account' };

/** Injectable resolver seam for looking up (and refreshing) a user's personal delegated OAuth token. */
export interface IUserDelegatedOAuthTokenResolver {
    ResolveTokenForCommunicationProvider(
        communicationProviderName: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider,
        options?: DelegatedOAuthResolveOptions
    ): Promise<UserDelegatedOAuthToken | null>;
    ResolveTokenDecisionForCommunicationProvider?(
        communicationProviderName: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider,
        options?: DelegatedOAuthResolveOptions
    ): Promise<DelegatedOAuthResolutionDecision>;
    InspectBrokenDelegatedConnection?(
        communicationProviderName: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider,
        options?: InspectBrokenDelegatedConnectionOptions
    ): Promise<BrokenDelegatedConnectionInfo | null>;
}

/** Registers or clears a cluster-wide distributed lease provider for delegated OAuth token refreshes. */
export function SetDelegatedOAuthRefreshLeaseProvider(provider: DelegatedOAuthRefreshLeaseProvider | null): void {
    const store = GetGlobalObjectStore();
    if (provider) {
        store[DISTRIBUTED_REFRESH_LEASE_STORE_KEY] = provider;
    } else {
        delete store[DISTRIBUTED_REFRESH_LEASE_STORE_KEY];
    }
}

/** Returns `true` when the Entra ID authority segment is a multi-tenant public endpoint (`common`, `organizations`, `consumers`). */
export function IsMultiTenantEntraAuthority(tenantId: string | null | undefined): boolean {
    const normalized = (tenantId ?? '').trim().toLowerCase() || DEFAULT_OAUTH_TENANT_ID;
    return MULTI_TENANT_ENTRA_AUTHORITIES.has(normalized);
}

/** Returns `true` when `allowedRaw` contains at least one non-empty comma-delimited allowlist entry. */
export function HasDelegatedAllowlistEntries(allowedRaw: string | null | undefined): boolean {
    if (!allowedRaw) {
        return false;
    }
    return allowedRaw.split(',').some((entry) => entry.trim().length > 0);
}

/** Redacts tokens, client secrets, passwords, query secrets (raw & URL-encoded), JWTs, and Authorization headers before logging or saving `LastError`. */
export function RedactOAuthSecrets(raw: string): string {
    return raw
        .replace(
            /((?:access_token|refresh_token|client_secret|client_id|code_verifier|id_token|password|secret|token|code|key|api_key|apikey|client_assertion|assertion)(?:=|%3d))[^\s&"'#%]+/gi,
            '$1[REDACTED]'
        )
        .replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
        .replace(
            /("(?:access_token|refresh_token|client_secret|client_id|code_verifier|id_token|password|secret|token|code|key|api_key|apikey|client_assertion|assertion)"\s*:\s*")[^"]*(")/gi,
            '$1[REDACTED]$2'
        )
        .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?\b/g, '[REDACTED_JWT]');
}

/** Validates Microsoft Entra ID authority tenant segments (`common`, `organizations`, domain, or tenant GUID) against SSRF/path traversal. */
export function IsValidMicrosoftTenantId(rawTenantId: string): boolean {
    const trimmed = rawTenantId.trim();
    if (
        !trimmed ||
        !MICROSOFT_TENANT_ID_PATTERN.test(trimmed) ||
        trimmed === '.' ||
        trimmed === '..' ||
        trimmed.includes('..') ||
        trimmed.startsWith('.') ||
        trimmed.endsWith('.') ||
        trimmed.startsWith('-') ||
        trimmed.endsWith('-')
    ) {
        return false;
    }
    return ValidateConnectedAccountTenantId(trimmed) === null;
}

/**
 * Checks whether an email address matches a provider's comma-separated `AllowedEmailDomains` allowlist.
 * Fail-closed: when `allowedDomainsRaw` contains at least one domain, missing/empty/invalid emails are denied.
 */
export function IsDelegatedEmailDomainAllowed(
    email: string | null | undefined,
    allowedDomainsRaw: string | null | undefined
): boolean {
    if (!allowedDomainsRaw || allowedDomainsRaw.trim().length === 0) {
        return true;
    }
    const allowedDomains = allowedDomainsRaw
        .split(',')
        .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
        .filter((d) => d.length > 0);
    if (allowedDomains.length === 0) {
        return true;
    }
    const normalizedEmail = (email ?? '').trim().toLowerCase();
    const atIdx = normalizedEmail.lastIndexOf('@');
    if (atIdx < 0) {
        return false;
    }
    const userDomain = normalizedEmail.slice(atIdx + 1).trim();
    return userDomain.length > 0 && allowedDomains.includes(userDomain);
}

/**
 * Checks whether an identity tenant/workspace ID (`tid` or `hd`) matches `AllowedOAuthTenantIDs`.
 * Fail-closed: when `allowedTenantsRaw` contains at least one entry, missing/mismatched tenants are denied.
 */
export function IsDelegatedTenantAllowed(
    tenantId: string | null | undefined,
    allowedTenantsRaw: string | null | undefined
): boolean {
    if (!allowedTenantsRaw || allowedTenantsRaw.trim().length === 0) {
        return true;
    }
    const allowedTenants = allowedTenantsRaw
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter((t) => t.length > 0);
    if (allowedTenants.length === 0) {
        return true;
    }
    const normalizedTenant = (tenantId ?? '').trim().toLowerCase();
    return normalizedTenant.length > 0 && allowedTenants.includes(normalizedTenant);
}

function extractCredentialValues(
    values: Record<string, string> | undefined
): { ClientId: string; ClientSecret: string; TenantId: string } | null {
    if (!values) {
        return null;
    }
    const clientId = (values['clientId'] ?? values['ClientId'] ?? values['client_id'] ?? '').trim();
    const clientSecret = (values['clientSecret'] ?? values['ClientSecret'] ?? values['client_secret'] ?? '').trim();
    const tenantId = (values['tenantId'] ?? values['TenantId'] ?? values['tenant_id'] ?? '').trim();
    return clientId && clientSecret ? { ClientId: clientId, ClientSecret: clientSecret, TenantId: tenantId } : null;
}

/** Looks up OAuth app credentials from `CredentialEngine` (`MJ: Credentials`) by ID or name under `System` context. */
export async function ResolveCredentialEngineOAuthAppConfig(params: {
    CredentialId?: string | null;
    CredentialNames: readonly string[];
    Subsystem: string;
    SystemUser: UserInfo;
    MetadataProvider?: IMetadataProvider;
}): Promise<{ ClientId: string; ClientSecret: string; TenantId: string } | null> {
    try {
        await CredentialEngine.Instance.Config(false, params.SystemUser, params.MetadataProvider);
    } catch (error) {
        const msg = RedactOAuthSecrets(error instanceof Error ? error.message : String(error));
        LogError(`[${params.Subsystem}] CredentialEngine.Config failed during OAuth credential lookup: ${msg}`);
        return null;
    }

    if (params.CredentialId?.trim()) {
        try {
            const byId = await CredentialEngine.Instance.getCredential('', {
                credentialId: params.CredentialId.trim(),
                contextUser: params.SystemUser,
                subsystem: params.Subsystem,
            });
            const extracted = extractCredentialValues(byId?.values);
            if (extracted) {
                return extracted;
            }
        } catch (error) {
            const rawMsg = error instanceof Error ? error.message : String(error);
            if (!/not found|no_cred|does not exist|no credential/i.test(rawMsg)) {
                LogError(
                    `[${params.Subsystem}] Unexpected error reading credential ID '${params.CredentialId}': ${RedactOAuthSecrets(rawMsg)}`
                );
            }
        }
    }

    for (const rawName of params.CredentialNames) {
        const credName = rawName?.trim();
        if (!credName) {
            continue;
        }
        try {
            const resolved = await CredentialEngine.Instance.getCredential(credName, {
                contextUser: params.SystemUser,
                subsystem: params.Subsystem,
            });
            const extracted = extractCredentialValues(resolved?.values);
            if (extracted) {
                return extracted;
            }
        } catch (error) {
            const rawMsg = error instanceof Error ? error.message : String(error);
            if (!/not found|no_cred|does not exist|no credential/i.test(rawMsg)) {
                LogError(
                    `[${params.Subsystem}] Unexpected error reading credential '${credName}': ${RedactOAuthSecrets(rawMsg)}`
                );
            }
        }
    }
    return null;
}

/**
 * Resolves the effective Microsoft Entra ID authority tenant segment from `MJ: Credentials` or env,
 * returning `'common'` when unset and throwing if configured to an invalid/path-traversal value.
 */
export async function ResolveMicrosoftEntraAuthorityTenantId(params: {
    Subsystem: string;
    SystemUser?: UserInfo | null;
    MetadataProvider?: IMetadataProvider;
    CredentialId?: string | null;
    CredentialNames?: readonly string[];
    ResolveFromStore?: () => Promise<{ TenantId?: string } | null>;
}): Promise<string> {
    let fromStore: { TenantId?: string } | null = null;
    if (params.ResolveFromStore) {
        fromStore = await params.ResolveFromStore();
    } else if (params.SystemUser) {
        fromStore = await ResolveCredentialEngineOAuthAppConfig({
            CredentialId: params.CredentialId,
            CredentialNames: params.CredentialNames ?? MICROSOFT_CREDENTIAL_NAMES,
            Subsystem: params.Subsystem,
            SystemUser: params.SystemUser,
            MetadataProvider: params.MetadataProvider,
        });
    }
    const rawTenantId =
        fromStore?.TenantId?.trim() ||
        process.env['OAUTH_MICROSOFT365_TENANT_ID']?.trim() ||
        DEFAULT_OAUTH_TENANT_ID;
    if (!IsValidMicrosoftTenantId(rawTenantId)) {
        throw new Error('Invalid Microsoft 365 Tenant ID configuration.');
    }
    return rawTenantId;
}

/**
 * Shared OAuth app client-credential resolver used identically by BOTH interactive OAuth connect
 * and headless token refresh (`MJ: Credentials` store first, then validated `OAUTH_*` environment fallback).
 */
export async function ResolveConnectedAccountOAuthAppCredentials(params: {
    Provider: string;
    CredentialId?: string | null;
    CredentialNames: readonly string[];
    EnvPrefix: string;
    DefaultTenantId?: string | null;
    Subsystem: string;
    SystemUser?: UserInfo | null;
    MetadataProvider?: IMetadataProvider;
    ResolveFromStore?: () => Promise<{ ClientId?: string; ClientSecret?: string; TenantId?: string } | null>;
}): Promise<ConnectedAccountOAuthAppCredentials | null> {
    let fromStore: { ClientId?: string; ClientSecret?: string; TenantId?: string } | null = null;
    if (params.ResolveFromStore) {
        fromStore = await params.ResolveFromStore();
    } else if (params.SystemUser) {
        fromStore = await ResolveCredentialEngineOAuthAppConfig({
            CredentialId: params.CredentialId,
            CredentialNames: params.CredentialNames,
            Subsystem: params.Subsystem,
            SystemUser: params.SystemUser,
            MetadataProvider: params.MetadataProvider,
        });
    }

    const prefixErr = ValidateConnectedAccountEnvPrefix(params.EnvPrefix);
    const safePrefix = !prefixErr ? params.EnvPrefix.trim() : null;
    const defaultTenant = params.DefaultTenantId?.trim() || DEFAULT_OAUTH_TENANT_ID;

    const clientId =
        fromStore?.ClientId?.trim() ||
        (safePrefix ? process.env[`${safePrefix}_CLIENT_ID`]?.trim() : '') ||
        '';
    const clientSecret =
        fromStore?.ClientSecret?.trim() ||
        (safePrefix ? process.env[`${safePrefix}_CLIENT_SECRET`]?.trim() : '') ||
        '';
    const rawTenantId =
        fromStore?.TenantId?.trim() ||
        (safePrefix ? process.env[`${safePrefix}_TENANT_ID`]?.trim() : '') ||
        defaultTenant;

    if (!clientId || !clientSecret) {
        return null;
    }

    const tenantErr = ValidateConnectedAccountTenantId(rawTenantId);
    if (tenantErr) {
        throw new Error(`Invalid Tenant ID configuration: ${tenantErr}`);
    }
    if (params.Provider === 'Microsoft 365' && !IsValidMicrosoftTenantId(rawTenantId)) {
        throw new Error('Invalid Microsoft 365 Tenant ID configuration.');
    }

    return { ClientId: clientId, ClientSecret: clientSecret, TenantId: rawTenantId };
}

/** Maps a communication provider name (`Microsoft Graph`, `Gmail`) or type alias to its `MJ: User Connected Account Types.Name`. */
export function MapCommunicationProviderToConnectedAccountProvider(
    communicationProviderName: string | null | undefined
): string | null {
    const normalized = (communicationProviderName ?? '').trim().toLowerCase();
    if (!normalized) {
        return null;
    }
    if (normalized === 'microsoft graph' || normalized === 'msgraph' || normalized === 'microsoft 365' || normalized === 'microsoft365') {
        return 'Microsoft 365';
    }
    if (normalized === 'gmail' || normalized === 'google') {
        return 'Google';
    }
    if (normalized === 'slack') {
        return 'Slack';
    }
    if (normalized === 'zoom') {
        return 'Zoom';
    }
    return null;
}

/** Maps a `MJ: User Connected Account Types.Name` back to its canonical `MJ: Communication Providers.Name`, if applicable. */
export function MapConnectedAccountProviderToCommunicationProviderName(
    connectedProvider: string | null | undefined
): string | null {
    switch ((connectedProvider ?? '').trim()) {
        case 'Microsoft 365':
            return 'Microsoft Graph';
        case 'Google':
            return 'Gmail';
        default:
            return null;
    }
}

/** Maps a communication provider or connected account name to its canonical `MJ: User Connected Account Types.Code`. */
export function MapCommunicationProviderToAccountTypeCode(
    providerName: string | null | undefined
): string | null {
    const normalized = (providerName ?? '').trim().toLowerCase();
    if (!normalized) {
        return null;
    }
    if (
        normalized === 'microsoft graph' ||
        normalized === 'msgraph' ||
        normalized === 'microsoft 365' ||
        normalized === 'microsoft365'
    ) {
        return 'microsoft365';
    }
    if (normalized === 'gmail' || normalized === 'google') {
        return 'google';
    }
    if (normalized === 'slack') {
        return 'slack';
    }
    if (normalized === 'zoom') {
        return 'zoom';
    }
    return null;
}

const NON_MAILBOX_IDENTITY_SCOPES = new Set<string>([
    'openid',
    'profile',
    'email',
    'offline_access',
    'user.read',
    'user.readbasic.all',
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/userinfo.profile',
]);

const NON_MAILBOX_CHAT_OR_MEETING_PREFIXES: readonly string[] = [
    'team.',
    'channel.',
    'channelmessage.',
    'chat.',
    'chatmessage.',
    'onlinemeetings.',
    'onlinemeetingtranscript.',
    'https://www.googleapis.com/auth/chat.',
    'https://www.googleapis.com/auth/meetings.',
];

/**
 * Returns `true` when a single OAuth scope token is a non-mailbox identity, team chat,
 * or online-meeting scope permitted even under `EnterpriseScopeMode = 'UtilityMailboxesOnly'`.
 */
export function IsNonMailboxOrIdentityScope(rawScope: string): boolean {
    const lower = rawScope.trim().toLowerCase();
    if (!lower) {
        return false;
    }
    return (
        NON_MAILBOX_IDENTITY_SCOPES.has(lower) ||
        NON_MAILBOX_CHAT_OR_MEETING_PREFIXES.some((prefix) => lower.startsWith(prefix))
    );
}

/**
 * Filters a delimited or array OAuth scope list down to strictly non-mailbox identity,
 * team chat, and online-meeting scopes (stripping any `Mail.*`, `Calendars.*`, `gmail.*`, etc.).
 */
export function FilterNonMailboxScopes(
    scopes: string | readonly string[] | null | undefined,
    delimiter: string = ' '
): string {
    return ParseScopeList(scopes)
        .filter((scope) => IsNonMailboxOrIdentityScope(scope))
        .join(delimiter);
}

/**
 * Returns `true` when `scopes` is non-empty and EVERY scope is strictly a non-mailbox identity,
 * team chat, or online-meeting scope (no Mail / Calendar / Gmail scopes). Used so organizations
 * with `EnterpriseScopeMode = 'UtilityMailboxesOnly'` for email mailboxes can still connect
 * delegated Microsoft Teams / Google Chat accounts without weakening mailbox restrictions.
 */
export function AreScopesNonMailboxOnly(scopes: string | readonly string[] | null | undefined): boolean {
    const parsed = ParseScopeList(scopes);
    if (parsed.length === 0) {
        return false;
    }
    let hasNonIdentityScope = false;
    for (const rawScope of parsed) {
        const lower = rawScope.trim().toLowerCase();
        if (!lower) {
            continue;
        }
        if (NON_MAILBOX_IDENTITY_SCOPES.has(lower)) {
            continue;
        }
        if (NON_MAILBOX_CHAT_OR_MEETING_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
            hasNonIdentityScope = true;
            continue;
        }
        return false;
    }
    return hasNonIdentityScope;
}

/**
 * Inspects already-granted OAuth scopes on a connected account / token against the scopes
 * required for an operation so callers know the exact `MissingScopes` before or after failure.
 */
export function InspectDelegatedAccountScopes(
    grantedScopes: string | readonly string[] | null | undefined,
    requiredScopes: readonly string[]
): {
    readonly HasAllRequired: boolean;
    readonly GrantedScopes: string[];
    readonly MissingScopes: string[];
} {
    const parsedGranted = ParseScopeList(grantedScopes);
    const missing = ComputeMissingScopes(requiredScopes, parsedGranted);
    return {
        HasAllRequired: missing.length === 0,
        GrantedScopes: parsedGranted,
        MissingScopes: missing,
    };
}

/** Builds per-request provider credentials carrying the user's delegated Bearer token with env fallback disabled. */
export function BuildDelegatedProviderCredentials(
    token: UserDelegatedOAuthToken,
    options?: { AllowSend?: boolean }
): DelegatedCommunicationProviderCredentials {
    return {
        accessToken: token.AccessToken,
        delegatedAccessToken: token.AccessToken,
        useDelegatedMeEndpoint: true,
        allowDelegatedSend: Boolean(options?.AllowSend),
        disableEnvironmentFallback: true,
    };
}

/** Resolves token endpoint URL, client credentials, and auth method from `MJ: User Connected Account Types` metadata. */
export async function ResolveRefreshEndpointFromAccountType(
    accountType: MJUserConnectedAccountTypeEntity,
    systemUser: UserInfo,
    metadataProvider?: IMetadataProvider,
    subsystem: string = 'UserDelegatedOAuthResolver'
): Promise<{ Url: string; ClientId: string; ClientSecret: string; UseBasicAuth: boolean } | null> {
    const oauthCfg = accountType.OAuthConfigJSON
        ? SafeJSONParse<ConnectedAccountOAuthConfig>(accountType.OAuthConfigJSON)
        : null;
    if (!oauthCfg?.tokenUrl) {
        return null;
    }
    const urlErr = ValidateConnectedAccountOAuthUrl(oauthCfg.tokenUrl, 'tokenUrl');
    if (urlErr) {
        LogError(`Blocked unsafe OAuth refresh tokenUrl for type '${accountType.Name}': ${urlErr}`);
        return null;
    }
    if (oauthCfg.envPrefix) {
        const prefixErr = ValidateConnectedAccountEnvPrefix(oauthCfg.envPrefix);
        if (prefixErr) {
            LogError(`Rejected invalid OAuth envPrefix for '${accountType.Name}': ${prefixErr}`);
            return null;
        }
    }
    const envPrefix =
        oauthCfg.envPrefix?.trim() ||
        `OAUTH_${(accountType.Code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')}`;
    const defaultNames =
        accountType.Name === 'Microsoft 365'
            ? MICROSOFT_CREDENTIAL_NAMES
            : accountType.Name === 'Google'
              ? GOOGLE_CREDENTIAL_NAMES
              : [];

    const creds = await ResolveConnectedAccountOAuthAppCredentials({
        Provider: accountType.Name,
        CredentialId: accountType.OrgAppCredentialID,
        CredentialNames: oauthCfg.credentialNames ?? defaultNames,
        EnvPrefix: envPrefix,
        DefaultTenantId: oauthCfg.defaultTenantId,
        Subsystem: subsystem,
        SystemUser: systemUser,
        MetadataProvider: metadataProvider,
    });
    if (!creds) {
        return null;
    }

    const url = oauthCfg.tokenUrl.replace(/\{tenantId\}/g, () => encodeURIComponent(creds.TenantId));
    const interpolatedErr = ValidateConnectedAccountOAuthUrl(url, 'interpolated tokenUrl');
    if (interpolatedErr) {
        LogError(`Blocked unsafe interpolated OAuth refresh tokenUrl for type '${accountType.Name}': ${interpolatedErr}`);
        return null;
    }
    return {
        Url: url,
        ClientId: creds.ClientId,
        ClientSecret: creds.ClientSecret,
        UseBasicAuth: oauthCfg.tokenAuthMethod === 'basic',
    };
}

/** Resolves the system authority `UserInfo` used by background connected-account vault queries. */
export async function ResolveSystemUserForOAuthResolver(metadataProvider?: IMetadataProvider): Promise<UserInfo | null> {
    try {
        return (
            (metadataProvider ? await WellKnownUserSource.Instance.GetSystemUser(metadataProvider) : null) ??
            UserCache.Instance.GetSystemUser() ??
            null
        );
    } catch (error) {
        LogError(
            `Failed to resolve System user in UserDelegatedOAuthResolver: ${RedactOAuthSecrets(
                error instanceof Error ? error.message : String(error)
            )}`
        );
        return null;
    }
}

/** Resolves an active `MJ: User Connected Account Types` metadata record by UUID, Name, or Code. */
export async function ResolveAccountTypeEntityForOAuth(
    rv: RunView,
    identifier: string,
    systemUser: UserInfo
): Promise<MJUserConnectedAccountTypeEntity | null> {
    const safe = EscapeSQLString(identifier);
    const filter = IsValidUUID(identifier)
        ? `ID='${safe}' OR Name='${safe}' OR Code='${safe}'`
        : `Name='${safe}' OR Code='${safe}'`;
    const res = await rv.RunView<MJUserConnectedAccountTypeEntity>(
        {
            EntityName: USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
            ExtraFilter: filter,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        systemUser
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
}

/** Persists a terminal OAuth refresh failure state and redacted `LastError` without resurrecting `Disconnected` rows. */
export async function RecordConnectedAccountRefreshFailure(
    account: MJUserConnectedAccountEntity,
    nextStatus: Extract<MJUserConnectedAccountEntity['Status'], 'Error' | 'Expired' | 'Revoked'>,
    sanitizedMessage: string,
    systemUser: UserInfo,
    metadataProvider?: IMetadataProvider
): Promise<void> {
    try {
        const rv = metadataProvider ? RunView.FromMetadataProvider(metadataProvider) : new RunView();
        const freshAcctRes = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: `ID='${EscapeSQLString(account.ID)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );
        const targetAccount =
            freshAcctRes.Success && freshAcctRes.Results.length > 0 ? freshAcctRes.Results[0] : account;
        if (!UUIDsEqual(targetAccount.UserID, account.UserID) || targetAccount.Status === 'Disconnected') {
            return;
        }
        targetAccount.Status = nextStatus;
        targetAccount.LastError = RedactOAuthSecrets(sanitizedMessage);
        const saved = await targetAccount.Save();
        if (!saved) {
            LogError(
                `Failed to persist '${nextStatus}' status on connected account ${targetAccount.ID}: ${RedactOAuthSecrets(
                    targetAccount.LatestResult?.CompleteMessage ?? 'unknown error'
                )}`
            );
        }
    } catch (error) {
        LogError(
            `Failed to record refresh failure for connected account ${account.ID}: ${RedactOAuthSecrets(
                error instanceof Error ? error.message : String(error)
            )}`
        );
    }
}

/** Reads an already-rotated token saved by a racing peer instance (`RefreshCount > initialRefreshCount`). */
export async function ReadUpdatedPeerConnectedToken(params: {
    TypeName: string;
    TypeId: string;
    AccountId: string;
    ExpectedUserId: string;
    TokenRowId: string;
    InitialRefreshCount: number;
    SystemUser: UserInfo;
    NowMs: number;
    MetadataProvider?: IMetadataProvider;
    AllowedScopes?: readonly string[] | null;
}): Promise<UserDelegatedOAuthToken | null> {
    const rv = params.MetadataProvider ? RunView.FromMetadataProvider(params.MetadataProvider) : new RunView();
    const freshAcctRes = await rv.RunView<MJUserConnectedAccountEntity>(
        {
            EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
            ExtraFilter: `ID='${EscapeSQLString(params.AccountId)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        params.SystemUser
    );
    const freshAccount = freshAcctRes.Success ? freshAcctRes.Results[0] : undefined;
    if (!freshAccount || !UUIDsEqual(freshAccount.UserID, params.ExpectedUserId) || freshAccount.Status !== 'Connected') {
        return null;
    }
    const freshTokenRes = await rv.RunView<MJUserConnectedAccountTokenEntity>(
        {
            EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
            ExtraFilter: `ID='${EscapeSQLString(params.TokenRowId)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        params.SystemUser
    );
    const freshTokenRow = freshTokenRes.Success ? freshTokenRes.Results[0] : undefined;
    if (!freshTokenRow || (freshTokenRow.RefreshCount ?? 0) <= params.InitialRefreshCount) {
        return null;
    }
    const peerPayload = SafeJSONParse<StoredOAuthTokenPayload>(freshTokenRow.EncryptedTokenJSON);
    const peerAccess = (peerPayload?.access_token ?? peerPayload?.accessToken ?? '').trim();
    const rawExpiry = peerPayload?.expires_at ?? peerPayload?.expiresAt;
    const payloadExpiry = rawExpiry && Number.isFinite(Date.parse(rawExpiry)) ? new Date(rawExpiry) : null;
    const peerExpiry =
        payloadExpiry ??
        (freshAccount.ExpiresAt instanceof Date && Number.isFinite(freshAccount.ExpiresAt.getTime())
            ? freshAccount.ExpiresAt
            : null);
    if (!peerAccess || (peerExpiry && peerExpiry.getTime() <= params.NowMs)) {
        return null;
    }
    const peerGrantedScopes = ParseScopeList(freshAccount.GrantedScopes || peerPayload?.scope);
    return {
        Provider: params.TypeName,
        AccountTypeCode: MapCommunicationProviderToAccountTypeCode(params.TypeName),
        TypeID: freshAccount.TypeID ?? params.TypeId,
        ConnectedAccountID: freshAccount.ID,
        ExternalEmail: freshAccount.ExternalEmail?.trim() || null,
        TenantId: freshAccount.TenantID?.trim() || null,
        AccessToken: peerAccess,
        ExpiresAt: peerExpiry,
        AllowedScopes: params.AllowedScopes,
        GrantedScopes: peerGrantedScopes.length > 0 ? peerGrantedScopes : null,
    };
}
