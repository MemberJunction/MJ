import {
    type IMetadataProvider,
    LogError,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJCommunicationProviderEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    MJWorkSurfaceTypeEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import type { ProviderCredentialsBase } from '@memberjunction/communication-types';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, GetGlobalObjectStore, NormalizeUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';

/** Refresh access tokens proactively 2 minutes before expiry so in-flight requests do not fail mid-call. */
const DEFAULT_TOKEN_REFRESH_BUFFER_MS = 2 * 60 * 1000;
/** Default Microsoft Entra ID multi-tenant authority segment when OAUTH_MICROSOFT365_TENANT_ID is unset. */
const DEFAULT_MICROSOFT_TENANT_ID = 'common';
const MULTI_TENANT_ENTRA_AUTHORITIES = new Set<string>(['common', 'organizations', 'consumers']);
const REFRESH_IN_FLIGHT_STORE_KEY = '__MJ_USER_DELEGATED_OAUTH_REFRESH_FLIGHTS__';
const DISTRIBUTED_REFRESH_LEASE_STORE_KEY = '__MJ_DELEGATED_OAUTH_REFRESH_LEASE_PROVIDER__';
const MICROSOFT_TENANT_ID_PATTERN = /^[a-zA-Z0-9.-]+$/;
const MICROSOFT_CREDENTIAL_NAMES = ['OAuth - Microsoft 365', 'ConnectedAccount:Microsoft 365', 'OAuth:microsoft365'] as const;
const GOOGLE_CREDENTIAL_NAMES = ['OAuth - Google', 'ConnectedAccount:Google', 'OAuth:google'] as const;
const REFRESH_CREDENTIAL_SUBSYSTEM = 'UserDelegatedOAuthResolver';
const COMMUNICATION_PROVIDER_ENTITY_NAME = 'MJ: Communication Providers';
/** HTTP timeout (ms) bounding outbound OAuth token refresh calls against stalled providers. */
const OAUTH_REFRESH_HTTP_TIMEOUT_MS = 15_000;
/** Distributed cluster lock lease duration (ms) exceeding 15s HTTP timeout + DB persistence (L4-4). */
const OAUTH_REFRESH_LEASE_TTL_MS = 35_000;
/** Number of short polls waiting for a peer replica holding a refresh lease to finish rotating tokens. */
const REFRESH_LEASE_POLL_ATTEMPTS = 5;
const REFRESH_LEASE_POLL_DELAY_MS = 150;

/** Optional cluster-wide lease interface (e.g. Redis `SET NX PX`) preventing cross-replica refresh_token races. */
export interface DelegatedOAuthRefreshLeaseProvider {
    TryAcquireLease(name: string, ttlMs: number): Promise<boolean> | boolean;
    ReleaseLease(name: string): Promise<void> | void;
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
    const normalized = (tenantId ?? '').trim().toLowerCase() || DEFAULT_MICROSOFT_TENANT_ID;
    return MULTI_TENANT_ENTRA_AUTHORITIES.has(normalized);
}

/** Returns `true` when `allowedRaw` contains at least one non-empty comma-delimited allowlist entry. */
export function HasDelegatedAllowlistEntries(allowedRaw: string | null | undefined): boolean {
    if (!allowedRaw) {
        return false;
    }
    return allowedRaw
        .split(',')
        .some((entry) => entry.trim().length > 0);
}

/**
 * Resolves the effective Microsoft Entra ID authority tenant segment from `MJ: Credentials` or env,
 * returning `'common'` when unset and throwing if configured to an invalid/path-traversal value.
 */
export async function ResolveMicrosoftEntraAuthorityTenantId(params: {
    Subsystem: string;
    SystemUser?: UserInfo | null;
    MetadataProvider?: IMetadataProvider;
    ResolveFromStore?: () => Promise<{ TenantId?: string } | null>;
}): Promise<string> {
    let fromStore: { TenantId?: string } | null = null;
    if (params.ResolveFromStore) {
        fromStore = await params.ResolveFromStore();
    } else if (params.SystemUser) {
        fromStore = await ResolveCredentialEngineOAuthAppConfig({
            CredentialNames: MICROSOFT_CREDENTIAL_NAMES,
            Subsystem: params.Subsystem,
            SystemUser: params.SystemUser,
            MetadataProvider: params.MetadataProvider,
        });
    }
    const rawTenantId =
        fromStore?.TenantId?.trim() ||
        process.env['OAUTH_MICROSOFT365_TENANT_ID']?.trim() ||
        DEFAULT_MICROSOFT_TENANT_ID;
    if (!IsValidMicrosoftTenantId(rawTenantId)) {
        throw new Error('Invalid Microsoft 365 Tenant ID configuration.');
    }
    return rawTenantId;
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
    readonly Provider: MJUserConnectedAccountEntity['Provider'];
    readonly Status: Extract<MJUserConnectedAccountEntity['Status'], 'Connected' | 'Error' | 'Expired' | 'Revoked'>;
    readonly LastError: string | null;
    readonly FailureDetail?: string | null;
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
    return true;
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

/** Looks up OAuth app credentials from `CredentialEngine` (`MJ: Credentials`) under `System` context. */
export async function ResolveCredentialEngineOAuthAppConfig(params: {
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

    for (const credName of params.CredentialNames) {
        try {
            const resolved = await CredentialEngine.Instance.getCredential(credName, {
                contextUser: params.SystemUser,
                subsystem: params.Subsystem,
            });
            const values = resolved?.values ?? {};
            const clientId = (values['clientId'] ?? values['ClientId'] ?? values['client_id'] ?? '').trim();
            const clientSecret = (
                values['clientSecret'] ??
                values['ClientSecret'] ??
                values['client_secret'] ??
                ''
            ).trim();
            const tenantId = (values['tenantId'] ?? values['TenantId'] ?? values['tenant_id'] ?? '').trim();
            if (clientId && clientSecret) {
                return { ClientId: clientId, ClientSecret: clientSecret, TenantId: tenantId };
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
 * Shared OAuth app client-credential resolver used identically by BOTH interactive OAuth connect
 * and headless token refresh (`MJ: Credentials` store first, then `OAUTH_*` environment fallback).
 */
export async function ResolveConnectedAccountOAuthAppCredentials(params: {
    Provider: MJUserConnectedAccountEntity['Provider'];
    CredentialNames: readonly string[];
    EnvPrefix: string;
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
            CredentialNames: params.CredentialNames,
            Subsystem: params.Subsystem,
            SystemUser: params.SystemUser,
            MetadataProvider: params.MetadataProvider,
        });
    }

    const clientId = (fromStore?.ClientId?.trim() || process.env[`${params.EnvPrefix}_CLIENT_ID`]?.trim() || '');
    const clientSecret = (
        fromStore?.ClientSecret?.trim() ||
        process.env[`${params.EnvPrefix}_CLIENT_SECRET`]?.trim() ||
        ''
    );
    const rawTenantId =
        fromStore?.TenantId?.trim() ||
        process.env[`${params.EnvPrefix}_TENANT_ID`]?.trim() ||
        DEFAULT_MICROSOFT_TENANT_ID;

    if (!clientId || !clientSecret) {
        return null;
    }

    if (params.Provider === 'Microsoft 365') {
        if (!IsValidMicrosoftTenantId(rawTenantId)) {
            throw new Error('Invalid Microsoft 365 Tenant ID configuration.');
        }
        return { ClientId: clientId, ClientSecret: clientSecret, TenantId: rawTenantId };
    }

    return { ClientId: clientId, ClientSecret: clientSecret, TenantId: DEFAULT_MICROSOFT_TENANT_ID };
}

interface StoredOAuthTokenPayload {
    access_token?: string;
    accessToken?: string;
    refresh_token?: string;
    refreshToken?: string;
    token_type?: string;
    scope?: string;
    expires_at?: string;
    expiresAt?: string;
}

interface RefreshTokenResponsePayload {
    access_token?: string;
    refresh_token?: string;
    token_type?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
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

/** Resolved active delegated OAuth token belonging strictly to the authenticated user. */
export interface UserDelegatedOAuthToken {
    readonly Provider: MJUserConnectedAccountEntity['Provider'];
    readonly ConnectedAccountID: string;
    readonly ExternalEmail: string | null;
    readonly TenantId?: string | null;
    readonly AccessToken: string;
    readonly ExpiresAt: Date | null;
}

/** Injectable resolver seam for looking up (and refreshing) a user's personal delegated OAuth token. */
export interface IUserDelegatedOAuthTokenResolver {
    ResolveTokenForCommunicationProvider(
        communicationProviderName: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<UserDelegatedOAuthToken | null>;

    InspectBrokenDelegatedConnection?(
        communicationProviderName: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<BrokenDelegatedConnectionInfo | null>;
}

/** Maps a communication provider name (`Microsoft Graph`, `Gmail`) to its `MJ: User Connected Accounts.Provider` value. */
export function MapCommunicationProviderToConnectedAccountProvider(
    communicationProviderName: string | null | undefined
): MJUserConnectedAccountEntity['Provider'] | null {
    const normalized = (communicationProviderName ?? '').trim().toLowerCase();
    if (normalized === 'microsoft graph' || normalized === 'msgraph' || normalized === 'microsoft 365') {
        return 'Microsoft 365';
    }
    if (normalized === 'gmail' || normalized === 'google') {
        return 'Google';
    }
    return null;
}

/** Maps a `MJ: User Connected Accounts.Provider` back to its canonical `MJ: Communication Providers.Name`, if applicable. */
export function MapConnectedAccountProviderToCommunicationProviderName(
    connectedProvider: MJUserConnectedAccountEntity['Provider']
): string | null {
    switch (connectedProvider) {
        case 'Microsoft 365':
            return 'Microsoft Graph';
        case 'Google':
            return 'Gmail';
        default:
            return null;
    }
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

/**
 * Default per-user delegated OAuth token resolver reading `MJ: User Connected Accounts` and its 1:1
 * encrypted `MJ: User Connected Account Tokens` vault strictly under `System` authority while
 * enforcing `UUIDsEqual(account.UserID, contextUser.ID)`, org policy gates, single-flight token
 * refresh, and persistent failure status recording.
 */
export class DefaultUserDelegatedOAuthTokenResolver implements IUserDelegatedOAuthTokenResolver {
    private readonly fetchFn: typeof fetch;
    private readonly nowFn: () => number;

    constructor(options?: { FetchFn?: typeof fetch; NowFn?: () => number }) {
        this.fetchFn = options?.FetchFn ?? globalThis.fetch.bind(globalThis);
        this.nowFn = options?.NowFn ?? (() => Date.now());
    }

    public async InspectBrokenDelegatedConnection(
        communicationProviderName: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<BrokenDelegatedConnectionInfo | null> {
        const connectedProvider = MapCommunicationProviderToConnectedAccountProvider(communicationProviderName);
        if (!connectedProvider || !contextUser?.ID?.trim()) {
            return null;
        }
        const systemUser = await this.resolveSystemUser(metadataProvider);
        if (!systemUser) {
            return {
                ConnectedAccountID: '',
                Provider: connectedProvider,
                Status: 'Error',
                LastError: null,
                FailureDetail: `Unable to verify personal '${connectedProvider}' OAuth status because the server System user is unavailable; refusing silent organization fallback.`,
            };
        }
        try {
            const rv = metadataProvider ? RunView.FromMetadataProvider(metadataProvider) : new RunView();
            // Security (SF-1): Inspect ANY non-Disconnected connected account so a connected user NEVER
            // falls back to an organization or utility mailbox when token resolution returns null
            // (policy denial, missing token row, refresh lease contention, or Error/Expired/Revoked).
            const res = await rv.RunView<MJUserConnectedAccountEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                    ExtraFilter: `UserID='${EscapeSQLString(contextUser.ID)}' AND Provider='${EscapeSQLString(connectedProvider)}' AND Status <> 'Disconnected'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            if (!res.Success) {
                return {
                    ConnectedAccountID: '',
                    Provider: connectedProvider,
                    Status: 'Error',
                    LastError: null,
                    FailureDetail: `Unable to verify personal '${connectedProvider}' OAuth connection state (${RedactOAuthSecrets(res.ErrorMessage ?? 'query failed')}); refusing silent organization fallback.`,
                };
            }
            if (res.Results.length === 0) {
                return null;
            }
            const acct = res.Results[0];
            if (!UUIDsEqual(acct.UserID, contextUser.ID) || acct.Status === 'Disconnected') {
                return null;
            }
            if (acct.Status === 'Error' || acct.Status === 'Expired' || acct.Status === 'Revoked') {
                return {
                    ConnectedAccountID: acct.ID,
                    Provider: connectedProvider,
                    Status: acct.Status,
                    LastError: acct.LastError?.trim() || null,
                    FailureDetail: null,
                };
            }

            const orgEnabledRes = await rv.RunView<MJWorkSurfaceTypeEntity>(
                {
                    EntityName: WORK_SURFACE_TYPE_ENTITY_NAME,
                    ExtraFilter: `IsActive=1 AND IsEnabledForOrg=1 AND ConnectedAccountProvider='${EscapeSQLString(connectedProvider)}'`,
                    ResultType: 'count_only',
                },
                systemUser
            );
            if (!orgEnabledRes.Success || (orgEnabledRes.TotalRowCount ?? 0) === 0) {
                return {
                    ConnectedAccountID: acct.ID,
                    Provider: connectedProvider,
                    Status: 'Connected',
                    LastError: acct.LastError?.trim() || null,
                    FailureDetail: `Use of personal '${connectedProvider}' OAuth connections is disabled for this organization.`,
                };
            }

            const policyAllowed = await this.verifyCommunicationProviderUsePolicy(
                rv,
                connectedProvider,
                acct,
                systemUser,
                metadataProvider
            );
            if (!policyAllowed) {
                return {
                    ConnectedAccountID: acct.ID,
                    Provider: connectedProvider,
                    Status: 'Connected',
                    LastError: acct.LastError?.trim() || null,
                    FailureDetail: `Your connected '${connectedProvider}' account is blocked by organization communication policy (domain, tenant, or delegated OAuth restriction).`,
                };
            }

            const tokenRes = await rv.RunView<MJUserConnectedAccountTokenEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                    ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(acct.ID)}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            const tokenRow = tokenRes.Success ? tokenRes.Results[0] : undefined;
            const parsedPayload = tokenRow ? SafeJSONParse<StoredOAuthTokenPayload>(tokenRow.EncryptedTokenJSON) : null;
            if (!tokenRow || !parsedPayload) {
                return {
                    ConnectedAccountID: acct.ID,
                    Provider: connectedProvider,
                    Status: 'Connected',
                    LastError: acct.LastError?.trim() || null,
                    FailureDetail: `Your personal '${connectedProvider}' OAuth token is missing or unreadable in the credential vault. Please reconnect your account in What Is Followed.`,
                };
            }

            return {
                ConnectedAccountID: acct.ID,
                Provider: connectedProvider,
                Status: 'Connected',
                LastError: acct.LastError?.trim() || null,
                FailureDetail: `Your personal '${connectedProvider}' OAuth token is currently refreshing or unavailable. Please retry shortly or reconnect your account in What Is Followed.`,
            };
        } catch (error) {
            LogError(
                `Failed to inspect broken delegated account status for user ${contextUser.ID}: ${RedactOAuthSecrets(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
            return {
                ConnectedAccountID: '',
                Provider: connectedProvider,
                Status: 'Error',
                LastError: null,
                FailureDetail: `Unable to verify personal '${connectedProvider}' OAuth connection status cleanly; refusing silent organization fallback.`,
            };
        }
    }

    public async ResolveTokenForCommunicationProvider(
        communicationProviderName: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<UserDelegatedOAuthToken | null> {
        const connectedProvider = MapCommunicationProviderToConnectedAccountProvider(communicationProviderName);
        if (!connectedProvider || !contextUser?.ID?.trim()) {
            return null;
        }

        const systemUser = await this.resolveSystemUser(metadataProvider);
        if (!systemUser) {
            return null;
        }

        const rv = metadataProvider ? RunView.FromMetadataProvider(metadataProvider) : new RunView();
        // Security (B3/L-1): Enforce org-level kill switch before using or refreshing any stored delegated token.
        const orgEnabledRes = await rv.RunView<MJWorkSurfaceTypeEntity>(
            {
                EntityName: WORK_SURFACE_TYPE_ENTITY_NAME,
                ExtraFilter: `IsActive=1 AND IsEnabledForOrg=1 AND ConnectedAccountProvider='${EscapeSQLString(connectedProvider)}'`,
                ResultType: 'count_only',
            },
            systemUser
        );
        if (!orgEnabledRes.Success || (orgEnabledRes.TotalRowCount ?? 0) === 0) {
            return null;
        }

        const acctRes = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: `UserID='${EscapeSQLString(contextUser.ID)}' AND Provider='${EscapeSQLString(connectedProvider)}' AND Status='Connected'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!acctRes.Success || acctRes.Results.length === 0) {
            return null;
        }

        const account = acctRes.Results[0];
        if (!UUIDsEqual(account.UserID, contextUser.ID) || account.Status !== 'Connected') {
            return null;
        }

        // Security (B3): Enforce active Communication Provider controls (AllowUserDelegatedOAuth,
        // EnterpriseScopeMode, AllowedEmailDomains, AllowedOAuthTenantIDs) on EVERY use.
        const policyAllowed = await this.verifyCommunicationProviderUsePolicy(
            rv,
            connectedProvider,
            account,
            systemUser,
            metadataProvider
        );
        if (!policyAllowed) {
            return null;
        }

        const tokenRes = await rv.RunView<MJUserConnectedAccountTokenEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(account.ID)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!tokenRes.Success || tokenRes.Results.length === 0) {
            return null;
        }

        const tokenRow = tokenRes.Results[0];
        const payload = SafeJSONParse<StoredOAuthTokenPayload>(tokenRow.EncryptedTokenJSON);
        if (!payload) {
            return null;
        }

        const accessToken = (payload.access_token ?? payload.accessToken ?? '').trim();
        const refreshToken = (payload.refresh_token ?? payload.refreshToken ?? '').trim() || null;
        const expiresAt = this.resolveExpiryDate(account.ExpiresAt, payload);
        const nowMs = this.nowFn();
        const isExpired = expiresAt !== null && expiresAt.getTime() <= nowMs;
        const needsRefresh =
            expiresAt !== null && expiresAt.getTime() <= nowMs + DEFAULT_TOKEN_REFRESH_BUFFER_MS;

        if (!needsRefresh && accessToken) {
            return {
                Provider: connectedProvider,
                ConnectedAccountID: account.ID,
                ExternalEmail: account.ExternalEmail?.trim() || null,
                TenantId: account.TenantID?.trim() || null,
                AccessToken: accessToken,
                ExpiresAt: expiresAt,
            };
        }

        let refreshTerminalFailure = false;
        if (refreshToken) {
            const initialRefreshCount = tokenRow.RefreshCount ?? 0;
            const refreshOutcome = await this.refreshWithSingleFlightLock(
                contextUser.ID,
                connectedProvider,
                () =>
                    this.tryRefreshToken(
                        connectedProvider,
                        account,
                        tokenRow,
                        payload,
                        refreshToken,
                        !isExpired && Boolean(accessToken),
                        systemUser,
                        metadataProvider
                    ),
                () => this.readUpdatedPeerToken(connectedProvider, account.ID, contextUser.ID, tokenRow.ID, initialRefreshCount, systemUser, metadataProvider)
            );
            if (refreshOutcome.Token) {
                return refreshOutcome.Token;
            }
            refreshTerminalFailure = refreshOutcome.TerminalFailure;
        }

        if (!refreshTerminalFailure && !isExpired && accessToken) {
            return {
                Provider: connectedProvider,
                ConnectedAccountID: account.ID,
                ExternalEmail: account.ExternalEmail?.trim() || null,
                TenantId: account.TenantID?.trim() || null,
                AccessToken: accessToken,
                ExpiresAt: expiresAt,
            };
        }

        if (isExpired && !refreshToken) {
            await this.recordRefreshFailure(
                account,
                'Expired',
                'OAuth access token expired and no refresh token is stored. Please reconnect your account.',
                systemUser,
                metadataProvider
            );
        }

        return null;
    }

    private async verifyCommunicationProviderUsePolicy(
        rv: RunView,
        connectedProvider: MJUserConnectedAccountEntity['Provider'],
        account: MJUserConnectedAccountEntity,
        systemUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<boolean> {
        const commProviderName = MapConnectedAccountProviderToCommunicationProviderName(connectedProvider);
        if (!commProviderName) {
            return true;
        }
        try {
            const commRes = await rv.RunView<MJCommunicationProviderEntity>(
                {
                    EntityName: COMMUNICATION_PROVIDER_ENTITY_NAME,
                    ExtraFilter: `Name='${EscapeSQLString(commProviderName)}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            if (!commRes.Success) {
                LogError(
                    `Failed to query MJ: Communication Providers policy for '${commProviderName}': ${RedactOAuthSecrets(
                        commRes.ErrorMessage ?? 'unknown error'
                    )}`
                );
                return false;
            }
            if (commRes.Results.length === 0) {
                return false;
            }
            const commRow = commRes.Results[0];
            if (
                commRow.Status !== 'Active' ||
                commRow.AllowUserDelegatedOAuth !== true ||
                commRow.EnterpriseScopeMode === 'UtilityMailboxesOnly'
            ) {
                return false;
            }
            if (!IsDelegatedEmailDomainAllowed(account.ExternalEmail, commRow.AllowedEmailDomains)) {
                return false;
            }
            if (connectedProvider === 'Microsoft 365') {
                const authorityTenant = await ResolveMicrosoftEntraAuthorityTenantId({
                    Subsystem: REFRESH_CREDENTIAL_SUBSYSTEM,
                    SystemUser: systemUser,
                    MetadataProvider: metadataProvider,
                });
                if (IsMultiTenantEntraAuthority(authorityTenant) && !HasDelegatedAllowlistEntries(commRow.AllowedOAuthTenantIDs)) {
                    return false;
                }
            }
            if (!IsDelegatedTenantAllowed(account.TenantID, commRow.AllowedOAuthTenantIDs)) {
                return false;
            }
            return true;
        } catch (error) {
            LogError(
                `Failed to evaluate Communication Provider policy for '${commProviderName}': ${RedactOAuthSecrets(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
            return false;
        }
    }

    private resolvePayloadExpiryDate(payload: StoredOAuthTokenPayload | null): Date | null {
        const raw = payload?.expires_at ?? payload?.expiresAt;
        if (raw && Number.isFinite(Date.parse(raw))) {
            return new Date(raw);
        }
        return null;
    }

    private resolveExpiryDate(accountExpiresAt: Date | null, payload: StoredOAuthTokenPayload): Date | null {
        if (accountExpiresAt instanceof Date && Number.isFinite(accountExpiresAt.getTime())) {
            return accountExpiresAt;
        }
        return this.resolvePayloadExpiryDate(payload);
    }

    private getRefreshFlightMap(): Map<string, Promise<{ Token: UserDelegatedOAuthToken | null; TerminalFailure: boolean }>> {
        const store = GetGlobalObjectStore();
        const existing = store[REFRESH_IN_FLIGHT_STORE_KEY];
        if (existing instanceof Map) {
            return existing as Map<string, Promise<{ Token: UserDelegatedOAuthToken | null; TerminalFailure: boolean }>>;
        }
        const created = new Map<string, Promise<{ Token: UserDelegatedOAuthToken | null; TerminalFailure: boolean }>>();
        store[REFRESH_IN_FLIGHT_STORE_KEY] = created;
        return created;
    }

    private getDistributedRefreshLeaseProvider(): DelegatedOAuthRefreshLeaseProvider | null {
        const store = GetGlobalObjectStore();
        const candidate = store[DISTRIBUTED_REFRESH_LEASE_STORE_KEY] as DelegatedOAuthRefreshLeaseProvider | undefined;
        if (candidate && typeof candidate.TryAcquireLease === 'function' && typeof candidate.ReleaseLease === 'function') {
            return candidate;
        }
        return null;
    }

    private async readUpdatedPeerToken(
        provider: MJUserConnectedAccountEntity['Provider'],
        accountId: string,
        expectedUserId: string,
        tokenRowId: string,
        initialRefreshCount: number,
        systemUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<UserDelegatedOAuthToken | null> {
        const rv = metadataProvider ? RunView.FromMetadataProvider(metadataProvider) : new RunView();
        const freshAcctRes = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: `ID='${EscapeSQLString(accountId)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );
        const freshAccount = freshAcctRes.Success ? freshAcctRes.Results[0] : undefined;
        if (!freshAccount || !UUIDsEqual(freshAccount.UserID, expectedUserId) || freshAccount.Status !== 'Connected') {
            return null;
        }
        const freshTokenRes = await rv.RunView<MJUserConnectedAccountTokenEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                ExtraFilter: `ID='${EscapeSQLString(tokenRowId)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );
        const freshTokenRow = freshTokenRes.Success ? freshTokenRes.Results[0] : undefined;
        if (!freshTokenRow || (freshTokenRow.RefreshCount ?? 0) <= initialRefreshCount) {
            return null;
        }
        const peerPayload = SafeJSONParse<StoredOAuthTokenPayload>(freshTokenRow.EncryptedTokenJSON);
        const peerAccess = (peerPayload?.access_token ?? peerPayload?.accessToken ?? '').trim();
        const peerExpiry =
            this.resolvePayloadExpiryDate(peerPayload) ??
            (peerPayload ? this.resolveExpiryDate(freshAccount.ExpiresAt, peerPayload) : null);
        if (!peerAccess || (peerExpiry && peerExpiry.getTime() <= this.nowFn())) {
            return null;
        }
        return {
            Provider: provider,
            ConnectedAccountID: freshAccount.ID,
            ExternalEmail: freshAccount.ExternalEmail?.trim() || null,
            TenantId: freshAccount.TenantID?.trim() || null,
            AccessToken: peerAccess,
            ExpiresAt: peerExpiry,
        };
    }

    private async refreshWithSingleFlightLock(
        userId: string,
        provider: MJUserConnectedAccountEntity['Provider'],
        work: () => Promise<{ Token: UserDelegatedOAuthToken | null; TerminalFailure: boolean }>,
        readPeerToken: () => Promise<UserDelegatedOAuthToken | null>
    ): Promise<{ Token: UserDelegatedOAuthToken | null; TerminalFailure: boolean }> {
        const key = `${NormalizeUUID(userId)}:${provider}`;
        const flights = this.getRefreshFlightMap();
        const existing = flights.get(key);
        if (existing) {
            return await existing;
        }
        const runWithClusterLease = async (): Promise<{ Token: UserDelegatedOAuthToken | null; TerminalFailure: boolean }> => {
            const leaseProvider = this.getDistributedRefreshLeaseProvider();
            const leaseKey = `oauth:refresh:${key}`;
            let acquiredLease = false;
            if (leaseProvider) {
                try {
                    acquiredLease = await leaseProvider.TryAcquireLease(leaseKey, OAUTH_REFRESH_LEASE_TTL_MS);
                    if (!acquiredLease) {
                        for (let attempt = 0; attempt < REFRESH_LEASE_POLL_ATTEMPTS; attempt++) {
                            await new Promise((resolve) => setTimeout(resolve, REFRESH_LEASE_POLL_DELAY_MS));
                            const peerToken = await readPeerToken();
                            if (peerToken) {
                                return { Token: peerToken, TerminalFailure: false };
                            }
                            if (await leaseProvider.TryAcquireLease(leaseKey, OAUTH_REFRESH_LEASE_TTL_MS)) {
                                acquiredLease = true;
                                break;
                            }
                        }
                        if (!acquiredLease) {
                            const finalPeer = await readPeerToken();
                            if (finalPeer) {
                                return { Token: finalPeer, TerminalFailure: false };
                            }
                            return { Token: null, TerminalFailure: false };
                        }
                    }
                } catch (leaseErr) {
                    LogError(
                        `Delegated OAuth distributed refresh lease warning for ${key}: ${RedactOAuthSecrets(
                            leaseErr instanceof Error ? leaseErr.message : String(leaseErr)
                        )}`
                    );
                }
            }
            try {
                return await work();
            } finally {
                if (acquiredLease && leaseProvider) {
                    try {
                        await leaseProvider.ReleaseLease(leaseKey);
                    } catch (releaseErr) {
                        LogError(
                            `Failed releasing delegated OAuth refresh lease ${leaseKey}: ${RedactOAuthSecrets(
                                releaseErr instanceof Error ? releaseErr.message : String(releaseErr)
                            )}`
                        );
                    }
                }
            }
        };

        const inFlight = runWithClusterLease();
        flights.set(key, inFlight);
        try {
            return await inFlight;
        } finally {
            flights.delete(key);
        }
    }

    private async recordRefreshFailure(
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
            const targetAccount = freshAcctRes.Success && freshAcctRes.Results.length > 0
                ? freshAcctRes.Results[0]
                : account;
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

    private async tryRefreshToken(
        provider: MJUserConnectedAccountEntity['Provider'],
        account: MJUserConnectedAccountEntity,
        tokenRow: MJUserConnectedAccountTokenEntity,
        previousPayload: StoredOAuthTokenPayload,
        refreshToken: string,
        canFallbackToUnexpiredAccessToken: boolean,
        systemUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<{ Token: UserDelegatedOAuthToken | null; TerminalFailure: boolean }> {
        const tokenEndpoint = await this.resolveRefreshEndpoint(provider, systemUser, metadataProvider);
        if (!tokenEndpoint) {
            if (!canFallbackToUnexpiredAccessToken) {
                await this.recordRefreshFailure(
                    account,
                    'Error',
                    'OAuth client credentials are unavailable for token refresh. Please ask your administrator or reconnect.',
                    systemUser,
                    metadataProvider
                );
                return { Token: null, TerminalFailure: true };
            }
            return { Token: null, TerminalFailure: false };
        }
        const initialRefreshCount = tokenRow.RefreshCount ?? 0;

        try {
            const body = new URLSearchParams({
                grant_type: 'refresh_token',
                refresh_token: refreshToken,
                client_id: tokenEndpoint.ClientId,
                client_secret: tokenEndpoint.ClientSecret,
            });
            const resp = await this.fetchFn(tokenEndpoint.Url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    Accept: 'application/json',
                },
                body: body.toString(),
                signal: AbortSignal.timeout(OAUTH_REFRESH_HTTP_TIMEOUT_MS),
            });
            const rawBody = await resp.text();
            const data = SafeJSONParse<RefreshTokenResponsePayload>(rawBody);
            if (!resp.ok || !data || data.error) {
                const rawErrorCode = data?.error?.trim() || `http_${resp.status}`;
                const safeCode = RedactOAuthSecrets(rawErrorCode).slice(0, 80);
                LogError(
                    `Delegated OAuth token refresh failed for connected account ${account.ID} (HTTP ${resp.status}, error=${safeCode})`
                );
                const isPermanentRevocation =
                    rawErrorCode === 'invalid_grant' ||
                    rawErrorCode === 'interaction_required';
                // Security (L-3): Only persist terminal account status on explicit grant revocation OR
                // when the stored access token is already expired; transient 5xx/network hiccups keep the valid token alive.
                if (isPermanentRevocation || !canFallbackToUnexpiredAccessToken) {
                    const nextStatus: Extract<MJUserConnectedAccountEntity['Status'], 'Error' | 'Revoked'> =
                        isPermanentRevocation ? 'Revoked' : 'Error';
                    await this.recordRefreshFailure(
                        account,
                        nextStatus,
                        `OAuth token refresh failed (${safeCode}). Please reconnect your account.`,
                        systemUser,
                        metadataProvider
                    );
                    return { Token: null, TerminalFailure: isPermanentRevocation };
                }
                return { Token: null, TerminalFailure: false };
            }
            const newAccessToken = data.access_token?.trim();
            if (!newAccessToken) {
                if (!canFallbackToUnexpiredAccessToken) {
                    await this.recordRefreshFailure(
                        account,
                        'Error',
                        'OAuth provider returned no access token during refresh. Please reconnect your account.',
                        systemUser,
                        metadataProvider
                    );
                }
                return { Token: null, TerminalFailure: false };
            }
            const rotatedRefreshToken = data.refresh_token?.trim();
            const newRefreshToken = rotatedRefreshToken || refreshToken;
            const now = new Date(this.nowFn());
            const newExpiresAt =
                typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) && data.expires_in > 0
                    ? new Date(now.getTime() + data.expires_in * 1000)
                    : null;

            // Security (L-2 & L-3 & L-4): Re-verify account status AND token RefreshCount after the network exchange
            // so an in-flight refresh NEVER resurrects a disconnected account or clobbers another replica's rotation.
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
            const freshAccount = freshAcctRes.Success ? freshAcctRes.Results[0] : undefined;
            if (!freshAccount || !UUIDsEqual(freshAccount.UserID, account.UserID) || freshAccount.Status !== 'Connected') {
                return { Token: null, TerminalFailure: true };
            }
            const freshTokenRes = await rv.RunView<MJUserConnectedAccountTokenEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                    ExtraFilter: `ID='${EscapeSQLString(tokenRow.ID)}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            const freshTokenRow = freshTokenRes.Success ? freshTokenRes.Results[0] : undefined;
            if (!freshTokenRow) {
                return { Token: null, TerminalFailure: true };
            }
            if ((freshTokenRow.RefreshCount ?? 0) > initialRefreshCount) {
                const peerToken = await this.readUpdatedPeerToken(
                    provider,
                    freshAccount.ID,
                    account.UserID,
                    tokenRow.ID,
                    initialRefreshCount,
                    systemUser,
                    metadataProvider
                );
                return { Token: peerToken, TerminalFailure: false };
            }

            const updatedPayload: Record<string, string> = {
                access_token: newAccessToken,
                refresh_token: newRefreshToken,
                token_type: data.token_type?.trim() || previousPayload.token_type || 'Bearer',
                scope: data.scope?.trim() || previousPayload.scope || freshAccount.GrantedScopes || '',
            };
            if (newExpiresAt) {
                updatedPayload['expires_at'] = newExpiresAt.toISOString();
            }

            freshTokenRow.EncryptedTokenJSON = JSON.stringify(updatedPayload);
            freshTokenRow.LastRefreshedAt = now;
            freshTokenRow.RefreshCount = initialRefreshCount + 1;
            const tokenSaved = await freshTokenRow.Save();
            if (!tokenSaved) {
                LogError(
                    `Failed to persist refreshed token for connected account ${freshAccount.ID}: ${RedactOAuthSecrets(freshTokenRow.LatestResult?.CompleteMessage ?? 'unknown error')}`
                );
                const peerAfterCollision = await this.readUpdatedPeerToken(
                    provider,
                    freshAccount.ID,
                    account.UserID,
                    tokenRow.ID,
                    initialRefreshCount,
                    systemUser,
                    metadataProvider
                );
                if (peerAfterCollision) {
                    return { Token: peerAfterCollision, TerminalFailure: false };
                }
                if (rotatedRefreshToken) {
                    await this.recordRefreshFailure(
                        freshAccount,
                        'Error',
                        'Failed to persist rotated refresh token in vault. Please reconnect your account.',
                        systemUser,
                        metadataProvider
                    );
                    return { Token: null, TerminalFailure: true };
                }
            }

            freshAccount.LastRefreshedAt = now;
            freshAccount.ExpiresAt = newExpiresAt;
            freshAccount.LastError = null;
            const acctSaved = await freshAccount.Save();
            if (!acctSaved) {
                LogError(
                    `Failed to update refreshed expiry on connected account ${freshAccount.ID}: ${RedactOAuthSecrets(freshAccount.LatestResult?.CompleteMessage ?? 'unknown error')}`
                );
            }

            return {
                Token: {
                    Provider: provider,
                    ConnectedAccountID: freshAccount.ID,
                    ExternalEmail: freshAccount.ExternalEmail?.trim() || null,
                    TenantId: freshAccount.TenantID?.trim() || null,
                    AccessToken: newAccessToken,
                    ExpiresAt: newExpiresAt,
                },
                TerminalFailure: false,
            };
        } catch (error) {
            const rawErr = error instanceof Error ? error.message : String(error);
            const redactedErr = RedactOAuthSecrets(rawErr);
            LogError(`Delegated OAuth token refresh failed for connected account ${account.ID}: ${redactedErr}`);
            if (!canFallbackToUnexpiredAccessToken) {
                await this.recordRefreshFailure(
                    account,
                    'Error',
                    `OAuth token refresh failed (${redactedErr.slice(0, 200)}). Please reconnect your account.`,
                    systemUser,
                    metadataProvider
                );
            }
            return { Token: null, TerminalFailure: false };
        }
    }

    private async resolveRefreshEndpoint(
        provider: MJUserConnectedAccountEntity['Provider'],
        systemUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<{ Url: string; ClientId: string; ClientSecret: string } | null> {
        if (provider !== 'Microsoft 365' && provider !== 'Google') {
            return null;
        }
        try {
            const creds = await ResolveConnectedAccountOAuthAppCredentials({
                Provider: provider,
                CredentialNames: provider === 'Microsoft 365' ? MICROSOFT_CREDENTIAL_NAMES : GOOGLE_CREDENTIAL_NAMES,
                EnvPrefix: provider === 'Microsoft 365' ? 'OAUTH_MICROSOFT365' : 'OAUTH_GOOGLE',
                Subsystem: REFRESH_CREDENTIAL_SUBSYSTEM,
                SystemUser: systemUser,
                MetadataProvider: metadataProvider,
            });
            if (!creds) {
                return null;
            }
            if (provider === 'Microsoft 365') {
                const parsedUrl = new URL(
                    `https://login.microsoftonline.com/${encodeURIComponent(creds.TenantId)}/oauth2/v2.0/token`
                );
                if (parsedUrl.hostname !== 'login.microsoftonline.com') {
                    return null;
                }
                return {
                    Url: parsedUrl.toString(),
                    ClientId: creds.ClientId,
                    ClientSecret: creds.ClientSecret,
                };
            }
            return {
                Url: 'https://oauth2.googleapis.com/token',
                ClientId: creds.ClientId,
                ClientSecret: creds.ClientSecret,
            };
        } catch (error) {
            LogError(
                `Invalid OAuth credential configuration during refresh for '${provider}': ${RedactOAuthSecrets(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
            return null;
        }
    }

    private async resolveSystemUser(metadataProvider?: IMetadataProvider): Promise<UserInfo | null> {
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
}
