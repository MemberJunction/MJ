import {
    type IMetadataProvider,
    LogError,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    type ConnectedAccountOAuthConfig,
    EvaluateConnectedAccountAccess,
    FORBIDDEN_PROTOTYPE_KEYS,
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
import { SafeOAuthHttpsFetch } from '@memberjunction/core-entities-server/safe-oauth-fetch';
import { CredentialEngine } from '@memberjunction/credentials';
import type { ProviderCredentialsBase } from '@memberjunction/communication-types';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, SafeJSONParse, UUIDMap } from '@memberjunction/global';

/** Refresh access tokens proactively 2 minutes before expiry so in-flight requests do not fail mid-call. */
const DEFAULT_TOKEN_REFRESH_BUFFER_MS = 2 * 60 * 1000;
/** Default Microsoft Entra ID multi-tenant authority segment when tenantId is unset. */
const DEFAULT_OAUTH_TENANT_ID = 'common';
/** Upper bound on connected accounts inspected per user+type lookup to prevent unbounded scans. */
const MAX_CANDIDATE_ACCOUNTS_PER_TYPE = 25;

interface StoredOAuthTokenPayload {
    access_token?: string;
    accessToken?: string;
    refresh_token?: string;
    refreshToken?: string;
    token_type?: string;
    scope?: string;
    expires_at?: string;
    expiresAt?: string;
    [key: string]: unknown;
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
}

/** Optional binding and scope constraints enforced against `MJ: User Connected Account Bindings`. */
export interface DelegatedOAuthResolveOptions {
    readonly AgentId?: string | null;
    readonly ApplicationId?: string | null;
    readonly RequiredScopes?: readonly string[];
    readonly RequireExplicitBinding?: boolean;
}

/** Resolved active delegated OAuth token belonging strictly to the authenticated user. */
export interface UserDelegatedOAuthToken {
    /** Display name of the resolved `MJ: User Connected Account Types` record (e.g. `'Microsoft 365'`, `'Google'`). */
    readonly Provider: string;
    readonly TypeID: string;
    readonly ConnectedAccountID: string;
    readonly ExternalEmail: string | null;
    readonly AccessToken: string;
    readonly ExpiresAt: Date | null;
    readonly AllowedScopes?: readonly string[] | null;
}

/** Discriminated resolution outcome preventing silent escalation to org credentials when a user account is denied or expired. */
export type DelegatedOAuthResolutionDecision =
    | { readonly Status: 'resolved'; readonly Token: UserDelegatedOAuthToken }
    | { readonly Status: 'denied'; readonly Reason: string }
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

/** Builds per-request provider credentials carrying the user's delegated Bearer token with env fallback disabled. */
export function BuildDelegatedProviderCredentials(
    token: UserDelegatedOAuthToken
): DelegatedCommunicationProviderCredentials {
    return {
        accessToken: token.AccessToken,
        delegatedAccessToken: token.AccessToken,
        useDelegatedMeEndpoint: true,
        disableEnvironmentFallback: true,
    };
}

/** Per-account in-flight refresh promises so concurrent callers never race rotating refresh tokens. */
const inFlightRefreshes = new UUIDMap<Promise<UserDelegatedOAuthToken | null>>();

/**
 * Default per-user delegated OAuth token resolver reading `MJ: User Connected Accounts`,
 * `MJ: User Connected Account Types`, `MJ: User Connected Account Bindings`, and the 1:1
 * encrypted `MJ: User Connected Account Tokens` vault strictly under `System` authority while
 * enforcing owner match, type active+enabled check, fail-closed polymorphic bindings, and
 * SSRF-guarded serialized transparent token refresh.
 */
export class DefaultUserDelegatedOAuthTokenResolver implements IUserDelegatedOAuthTokenResolver {
    private readonly customFetchFn?: typeof fetch;
    private readonly nowFn: () => number;

    constructor(options?: { FetchFn?: typeof fetch; NowFn?: () => number }) {
        this.customFetchFn = options?.FetchFn;
        this.nowFn = options?.NowFn ?? (() => Date.now());
    }

    public async ResolveTokenForCommunicationProvider(
        communicationProviderName: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider,
        options?: DelegatedOAuthResolveOptions
    ): Promise<UserDelegatedOAuthToken | null> {
        const decision = await this.ResolveTokenDecisionForCommunicationProvider(
            communicationProviderName,
            contextUser,
            metadataProvider,
            options
        );
        return decision.Status === 'resolved' ? decision.Token : null;
    }

    /** Distinguishes missing user connection (`no_account`) from an existing denied/revoked/expired connection (`denied`). */
    public async ResolveTokenDecisionForCommunicationProvider(
        communicationProviderName: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider,
        options?: DelegatedOAuthResolveOptions
    ): Promise<DelegatedOAuthResolutionDecision> {
        const connectedType = MapCommunicationProviderToConnectedAccountProvider(communicationProviderName);
        if (!connectedType) {
            return { Status: 'no_account' };
        }
        return this.ResolveTokenDecisionForAccountType(connectedType, contextUser, metadataProvider, options);
    }

    /** Resolves an active connected account token for ANY metadata-driven account type name, code, or ID. */
    public async ResolveTokenForAccountType(
        typeIdentifier: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider,
        options?: DelegatedOAuthResolveOptions
    ): Promise<UserDelegatedOAuthToken | null> {
        const decision = await this.ResolveTokenDecisionForAccountType(
            typeIdentifier,
            contextUser,
            metadataProvider,
            options
        );
        return decision.Status === 'resolved' ? decision.Token : null;
    }

    /** Resolves an active connected account token OR an explicit fail-closed denial outcome for `typeIdentifier`. */
    public async ResolveTokenDecisionForAccountType(
        typeIdentifier: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider,
        options?: DelegatedOAuthResolveOptions
    ): Promise<DelegatedOAuthResolutionDecision> {
        const cleanType = (typeIdentifier ?? '').trim();
        if (!cleanType || !contextUser?.ID?.trim()) {
            return { Status: 'no_account' };
        }

        const systemUser = await this.resolveSystemUser(metadataProvider);
        if (!systemUser) {
            return { Status: 'denied', Reason: 'system_user_unavailable' };
        }

        const rv = metadataProvider ? RunView.FromMetadataProvider(metadataProvider) : new RunView();
        const accountType = await this.resolveAccountTypeEntity(rv, cleanType, systemUser);
        if (!accountType) {
            // Fail closed when the type record cannot be verified in MJ: User Connected Account Types.
            return { Status: 'denied', Reason: 'type_not_found' };
        }
        if (accountType.Status !== 'Active' || !accountType.IsEnabledForOrg) {
            return { Status: 'denied', Reason: 'type_disabled' };
        }

        const acctRes = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: `UserID='${EscapeSQLString(contextUser.ID)}' AND TypeID='${EscapeSQLString(accountType.ID)}' AND Status<>'Disconnected'`,
                MaxRows: MAX_CANDIDATE_ACCOUNTS_PER_TYPE,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!acctRes.Success) {
            return { Status: 'denied', Reason: 'account_lookup_failed' };
        }
        const candidates = acctRes.Results.filter((a) => a.Status !== 'Disconnected');
        if (candidates.length === 0) {
            return { Status: 'no_account' };
        }

        let anyDenied = false;
        let lastDenialReason = 'denied';

        for (const account of candidates) {
            if (account.Status !== 'Connected') {
                anyDenied = true;
                lastDenialReason = account.Status.toLowerCase();
                continue;
            }
            const access = await EvaluateConnectedAccountAccess({
                Account: account,
                OwnerUserId: contextUser.ID,
                SystemUser: systemUser,
                AgentId: options?.AgentId,
                ApplicationId: options?.ApplicationId,
                RequiredScopes: options?.RequiredScopes,
                RequireExplicitBinding: options?.RequireExplicitBinding,
                AccountTypeOverride: accountType,
                MetadataProvider: metadataProvider,
            });
            if (access.Allowed === false) {
                anyDenied = true;
                lastDenialReason = 'Reason' in access ? access.Reason : 'denied';
                continue;
            }

            const token = await this.resolveAccountToken(
                rv,
                account,
                access.AccountType,
                cleanType,
                systemUser,
                metadataProvider,
                access.AllowedScopes
            );
            if (token) {
                return { Status: 'resolved', Token: token };
            }
            anyDenied = true;
            lastDenialReason = 'token_unavailable_or_expired';
        }

        return anyDenied ? { Status: 'denied', Reason: lastDenialReason } : { Status: 'no_account' };
    }

    private async resolveAccountTypeEntity(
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
        if (res.Success && res.Results.length > 0) {
            return res.Results[0];
        }
        return null;
    }

    private async resolveAccountToken(
        rv: RunView,
        account: MJUserConnectedAccountEntity,
        accountType: MJUserConnectedAccountTypeEntity,
        fallbackTypeName: string,
        systemUser: UserInfo,
        metadataProvider: IMetadataProvider | undefined,
        allowedScopes: readonly string[] | null
    ): Promise<UserDelegatedOAuthToken | null> {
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

        const typeName = accountType.Name ?? account.Type ?? fallbackTypeName;
        const accessToken = (payload.access_token ?? payload.accessToken ?? '').trim();
        const refreshToken = (payload.refresh_token ?? payload.refreshToken ?? '').trim() || null;
        const expiresAt = this.resolveExpiryDate(account.ExpiresAt, payload);
        const nowMs = this.nowFn();
        const isExpired = expiresAt !== null && expiresAt.getTime() <= nowMs;
        const needsRefresh =
            expiresAt !== null && expiresAt.getTime() <= nowMs + DEFAULT_TOKEN_REFRESH_BUFFER_MS;

        if (!needsRefresh && accessToken) {
            return {
                Provider: typeName,
                TypeID: account.TypeID,
                ConnectedAccountID: account.ID,
                ExternalEmail: account.ExternalEmail?.trim() || null,
                AccessToken: accessToken,
                ExpiresAt: expiresAt,
                AllowedScopes: allowedScopes,
            };
        }

        if (refreshToken) {
            const refreshed = await this.runSerializedRefresh(account.ID, () =>
                this.tryRefreshToken(
                    typeName,
                    account,
                    accountType,
                    tokenRow,
                    payload,
                    refreshToken,
                    systemUser,
                    metadataProvider,
                    allowedScopes
                )
            );
            if (refreshed) {
                return refreshed;
            }
        }

        if (!isExpired && accessToken) {
            return {
                Provider: typeName,
                TypeID: account.TypeID,
                ConnectedAccountID: account.ID,
                ExternalEmail: account.ExternalEmail?.trim() || null,
                AccessToken: accessToken,
                ExpiresAt: expiresAt,
                AllowedScopes: allowedScopes,
            };
        }

        return null;
    }

    private async runSerializedRefresh(
        accountId: string,
        fn: () => Promise<UserDelegatedOAuthToken | null>
    ): Promise<UserDelegatedOAuthToken | null> {
        const existing = inFlightRefreshes.Get(accountId);
        if (existing) {
            return existing;
        }
        const pending = fn().finally(() => {
            inFlightRefreshes.Delete(accountId);
        });
        inFlightRefreshes.Set(accountId, pending);
        return pending;
    }

    private resolveExpiryDate(accountExpiresAt: Date | null, payload: StoredOAuthTokenPayload): Date | null {
        if (accountExpiresAt instanceof Date && Number.isFinite(accountExpiresAt.getTime())) {
            return accountExpiresAt;
        }
        const raw = payload.expires_at ?? payload.expiresAt;
        if (raw && Number.isFinite(Date.parse(raw))) {
            return new Date(raw);
        }
        return null;
    }

    private async tryRefreshToken(
        typeName: string,
        account: MJUserConnectedAccountEntity,
        accountType: MJUserConnectedAccountTypeEntity,
        tokenRow: MJUserConnectedAccountTokenEntity,
        previousPayload: StoredOAuthTokenPayload,
        refreshToken: string,
        systemUser: UserInfo,
        metadataProvider: IMetadataProvider | undefined,
        allowedScopes: readonly string[] | null
    ): Promise<UserDelegatedOAuthToken | null> {
        const tokenEndpoint = await this.resolveRefreshEndpoint(accountType, systemUser, metadataProvider);
        if (!tokenEndpoint) {
            return null;
        }

        try {
            const body = new URLSearchParams({
                grant_type: 'refresh_token',
                refresh_token: refreshToken,
            });
            const headers: Record<string, string> = {
                'Content-Type': 'application/x-www-form-urlencoded',
                Accept: 'application/json',
            };
            if (tokenEndpoint.UseBasicAuth) {
                const basic = Buffer.from(`${tokenEndpoint.ClientId}:${tokenEndpoint.ClientSecret}`, 'utf8').toString('base64');
                headers['Authorization'] = `Basic ${basic}`;
            } else {
                body.set('client_id', tokenEndpoint.ClientId);
                body.set('client_secret', tokenEndpoint.ClientSecret);
            }

            const resp = await SafeOAuthHttpsFetch(
                tokenEndpoint.Url,
                { method: 'POST', headers, body: body.toString() },
                { FetchFn: this.customFetchFn }
            );
            if (!resp.ok) {
                return null;
            }
            const data = (await resp.json()) as RefreshTokenResponsePayload;
            const newAccessToken = data.access_token?.trim();
            if (!newAccessToken) {
                return null;
            }
            const newRefreshToken = data.refresh_token?.trim() || refreshToken;
            const rotatedRefreshToken = newRefreshToken !== refreshToken;
            const now = new Date(this.nowFn());
            const newExpiresAt =
                typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) && data.expires_in > 0
                    ? new Date(now.getTime() + data.expires_in * 1000)
                    : null;

            // Preserve non-OAuth metadata fields safely without copying prototype-polluting keys
            const updatedPayload: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
            for (const [k, v] of Object.entries(previousPayload)) {
                if (
                    !FORBIDDEN_PROTOTYPE_KEYS.has(k) &&
                    k !== 'accessToken' &&
                    k !== 'refreshToken' &&
                    k !== 'expiresAt'
                ) {
                    updatedPayload[k] = v;
                }
            }
            updatedPayload['access_token'] = newAccessToken;
            updatedPayload['refresh_token'] = newRefreshToken;
            updatedPayload['token_type'] = data.token_type?.trim() || previousPayload.token_type || 'Bearer';
            updatedPayload['scope'] = data.scope?.trim() || previousPayload.scope || account.GrantedScopes || '';
            if (newExpiresAt) {
                updatedPayload['expires_at'] = newExpiresAt.toISOString();
            }

            tokenRow.EncryptedTokenJSON = JSON.stringify(updatedPayload);
            tokenRow.LastRefreshedAt = now;
            tokenRow.RefreshCount = (tokenRow.RefreshCount ?? 0) + 1;
            const tokenSaved = await tokenRow.Save();
            if (!tokenSaved) {
                LogError(
                    `Failed to persist refreshed token for connected account ${account.ID}: ${tokenRow.LatestResult?.CompleteMessage ?? 'unknown error'}`
                );
                if (rotatedRefreshToken) {
                    return null;
                }
            }

            account.LastRefreshedAt = now;
            account.ExpiresAt = newExpiresAt;
            account.LastError = null;
            const acctSaved = await account.Save();
            if (!acctSaved) {
                LogError(
                    `Failed to update refreshed expiry on connected account ${account.ID}: ${account.LatestResult?.CompleteMessage ?? 'unknown error'}`
                );
            }

            return {
                Provider: typeName,
                TypeID: account.TypeID,
                ConnectedAccountID: account.ID,
                ExternalEmail: account.ExternalEmail?.trim() || null,
                AccessToken: newAccessToken,
                ExpiresAt: newExpiresAt,
                AllowedScopes: allowedScopes,
            };
        } catch (error) {
            LogError(
                `Delegated OAuth token refresh failed for connected account ${account.ID}: ${error instanceof Error ? error.message : String(error)}`
            );
            return null;
        }
    }

    private async resolveRefreshEndpoint(
        accountType: MJUserConnectedAccountTypeEntity,
        systemUser: UserInfo,
        metadataProvider?: IMetadataProvider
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
        const defaultTenant = oauthCfg.defaultTenantId?.trim() || DEFAULT_OAUTH_TENANT_ID;
        const creds = await this.resolveOAuthClientCredentials(
            accountType,
            oauthCfg,
            defaultTenant,
            systemUser,
            metadataProvider
        );
        if (!creds) {
            return null;
        }
        const tenantErr = ValidateConnectedAccountTenantId(creds.TenantId);
        if (tenantErr) {
            LogError(`Blocked unsafe OAuth refresh tenantId for type '${accountType.Name}': ${tenantErr}`);
            return null;
        }
        const url = oauthCfg.tokenUrl.replace(/\{tenantId\}/g, encodeURIComponent(creds.TenantId));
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

    private async resolveOAuthClientCredentials(
        accountType: MJUserConnectedAccountTypeEntity,
        oauthCfg: ConnectedAccountOAuthConfig,
        defaultTenant: string,
        systemUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<{ ClientId: string; ClientSecret: string; TenantId: string } | null> {
        const extractCreds = (values: Record<string, string> | undefined) => {
            if (!values) {
                return null;
            }
            const clientId = (values['clientId'] ?? values['ClientId'] ?? values['client_id'] ?? '').trim();
            const clientSecret = (values['clientSecret'] ?? values['ClientSecret'] ?? values['client_secret'] ?? '').trim();
            const tenantId = (values['tenantId'] ?? values['TenantId'] ?? values['tenant_id'] ?? '').trim() || defaultTenant;
            return clientId && clientSecret ? { ClientId: clientId, ClientSecret: clientSecret, TenantId: tenantId } : null;
        };

        if (accountType.OrgAppCredentialID) {
            try {
                await CredentialEngine.Instance.Config(false, systemUser, metadataProvider);
                const resolved = await CredentialEngine.Instance.getCredential('', {
                    credentialId: accountType.OrgAppCredentialID,
                    contextUser: systemUser,
                    subsystem: 'UserDelegatedOAuthResolver',
                });
                const creds = extractCreds(resolved?.values);
                if (creds) {
                    return creds;
                }
            } catch (err) {
                LogError(
                    `Failed to load OrgAppCredentialID ${accountType.OrgAppCredentialID} for '${accountType.Name}': ${err instanceof Error ? err.message : String(err)}`
                );
            }
        }

        if (Array.isArray(oauthCfg.credentialNames) && oauthCfg.credentialNames.length > 0) {
            try {
                await CredentialEngine.Instance.Config(false, systemUser, metadataProvider);
                for (const credName of oauthCfg.credentialNames) {
                    const cleanName = credName?.trim();
                    if (!cleanName) {
                        continue;
                    }
                    const resolved = await CredentialEngine.Instance.getCredential(cleanName, {
                        contextUser: systemUser,
                        subsystem: 'UserDelegatedOAuthResolver',
                    });
                    const creds = extractCreds(resolved?.values);
                    if (creds) {
                        return creds;
                    }
                }
            } catch (err) {
                LogError(
                    `Failed to load named OAuth credential for '${accountType.Name}': ${err instanceof Error ? err.message : String(err)}`
                );
            }
        }

        const prefixErr = ValidateConnectedAccountEnvPrefix(oauthCfg.envPrefix);
        if (prefixErr) {
            LogError(`Rejected invalid OAuth envPrefix for '${accountType.Name}': ${prefixErr}`);
            return null;
        }
        const envPrefix =
            oauthCfg.envPrefix?.trim() ||
            `OAUTH_${(accountType.Code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')}`;
        if (!/^OAUTH_[A-Z0-9_]+$/.test(envPrefix)) {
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

    private async resolveSystemUser(metadataProvider?: IMetadataProvider): Promise<UserInfo | null> {
        try {
            return (
                (metadataProvider ? await WellKnownUserSource.Instance.GetSystemUser(metadataProvider) : null) ??
                UserCache.Instance.GetSystemUser() ??
                null
            );
        } catch {
            return null;
        }
    }
}
