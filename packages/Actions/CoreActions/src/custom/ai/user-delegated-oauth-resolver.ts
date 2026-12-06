import {
    type IMetadataProvider,
    LogError,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
} from '@memberjunction/core-entities';
import type { ProviderCredentialsBase } from '@memberjunction/communication-types';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';

/** Refresh access tokens proactively 2 minutes before expiry so in-flight requests do not fail mid-call. */
const DEFAULT_TOKEN_REFRESH_BUFFER_MS = 2 * 60 * 1000;
/** Default Microsoft Entra ID multi-tenant authority segment when OAUTH_MICROSOFT365_TENANT_ID is unset. */
const DEFAULT_MICROSOFT_TENANT_ID = 'common';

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
}

/** Resolved active delegated OAuth token belonging strictly to the authenticated user. */
export interface UserDelegatedOAuthToken {
    readonly Provider: MJUserConnectedAccountEntity['Provider'];
    readonly ConnectedAccountID: string;
    readonly ExternalEmail: string | null;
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

/**
 * Default per-user delegated OAuth token resolver reading `MJ: User Connected Accounts` and its 1:1
 * encrypted `MJ: User Connected Account Tokens` vault strictly under `System` authority while
 * enforcing `UUIDsEqual(account.UserID, contextUser.ID)` and transparently refreshing tokens when
 * near expiry.
 */
export class DefaultUserDelegatedOAuthTokenResolver implements IUserDelegatedOAuthTokenResolver {
    private readonly fetchFn: typeof fetch;
    private readonly nowFn: () => number;

    constructor(options?: { FetchFn?: typeof fetch; NowFn?: () => number }) {
        this.fetchFn = options?.FetchFn ?? globalThis.fetch.bind(globalThis);
        this.nowFn = options?.NowFn ?? (() => Date.now());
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
                AccessToken: accessToken,
                ExpiresAt: expiresAt,
            };
        }

        if (refreshToken) {
            const refreshed = await this.tryRefreshToken(connectedProvider, account, tokenRow, payload, refreshToken);
            if (refreshed) {
                return refreshed;
            }
        }

        if (!isExpired && accessToken) {
            return {
                Provider: connectedProvider,
                ConnectedAccountID: account.ID,
                ExternalEmail: account.ExternalEmail?.trim() || null,
                AccessToken: accessToken,
                ExpiresAt: expiresAt,
            };
        }

        return null;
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
        provider: MJUserConnectedAccountEntity['Provider'],
        account: MJUserConnectedAccountEntity,
        tokenRow: MJUserConnectedAccountTokenEntity,
        previousPayload: StoredOAuthTokenPayload,
        refreshToken: string
    ): Promise<UserDelegatedOAuthToken | null> {
        const tokenEndpoint = this.resolveRefreshEndpoint(provider);
        if (!tokenEndpoint) {
            return null;
        }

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
            });
            if (!resp.ok) {
                return null;
            }
            const data = (await resp.json()) as RefreshTokenResponsePayload;
            const newAccessToken = data.access_token?.trim();
            if (!newAccessToken) {
                return null;
            }
            const newRefreshToken = data.refresh_token?.trim() || refreshToken;
            const now = new Date(this.nowFn());
            const newExpiresAt =
                typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) && data.expires_in > 0
                    ? new Date(now.getTime() + data.expires_in * 1000)
                    : null;

            const updatedPayload: Record<string, string> = {
                access_token: newAccessToken,
                refresh_token: newRefreshToken,
                token_type: data.token_type?.trim() || previousPayload.token_type || 'Bearer',
                scope: data.scope?.trim() || previousPayload.scope || account.GrantedScopes || '',
            };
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
                Provider: provider,
                ConnectedAccountID: account.ID,
                ExternalEmail: account.ExternalEmail?.trim() || null,
                AccessToken: newAccessToken,
                ExpiresAt: newExpiresAt,
            };
        } catch (error) {
            LogError(
                `Delegated OAuth token refresh failed for connected account ${account.ID}: ${error instanceof Error ? error.message : String(error)}`
            );
            return null;
        }
    }

    private resolveRefreshEndpoint(
        provider: MJUserConnectedAccountEntity['Provider']
    ): { Url: string; ClientId: string; ClientSecret: string } | null {
        if (provider === 'Microsoft 365') {
            const clientId = process.env['OAUTH_MICROSOFT365_CLIENT_ID']?.trim();
            const clientSecret = process.env['OAUTH_MICROSOFT365_CLIENT_SECRET']?.trim();
            const tenantId = process.env['OAUTH_MICROSOFT365_TENANT_ID']?.trim() || DEFAULT_MICROSOFT_TENANT_ID;
            if (!clientId || !clientSecret) {
                return null;
            }
            return {
                Url: `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
                ClientId: clientId,
                ClientSecret: clientSecret,
            };
        }
        if (provider === 'Google') {
            const clientId = process.env['OAUTH_GOOGLE_CLIENT_ID']?.trim();
            const clientSecret = process.env['OAUTH_GOOGLE_CLIENT_SECRET']?.trim();
            if (!clientId || !clientSecret) {
                return null;
            }
            return {
                Url: 'https://oauth2.googleapis.com/token',
                ClientId: clientId,
                ClientSecret: clientSecret,
            };
        }
        return null;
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
