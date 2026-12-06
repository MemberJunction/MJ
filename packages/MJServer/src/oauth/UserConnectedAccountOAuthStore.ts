import {
    type IMetadataProvider,
    Metadata,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    MJWorkSurfaceTypeEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';

/** Canonical provider names derived directly from `MJ: User Connected Accounts.Provider`. */
export type ConnectedAccountProviderName = MJUserConnectedAccountEntity['Provider'];

/** URL-safe slug for each supported per-user connected account OAuth provider. */
export type ConnectedAccountProviderSlug = 'microsoft365' | 'google' | 'slack' | 'zoom';

/** Provider definition tying canonical entity value, route slug, and default delegated scopes. */
export interface ConnectedAccountProviderDescriptor {
    readonly Provider: ConnectedAccountProviderName;
    readonly Slug: ConnectedAccountProviderSlug;
    readonly DefaultScopes: string;
    readonly CredentialNames: readonly string[];
    readonly EnvPrefix: string;
}

/** Verified external profile fetched from the OAuth provider after code exchange. */
export interface VerifiedOAuthProfile {
    readonly ExternalAccountId: string;
    readonly ExternalEmail: string | null;
    readonly DisplayName: string | null;
    readonly TenantId: string | null;
}

/** Persisted token payload matching `DefaultWorkSurfaceOAuthResolver`'s `StoredOAuthTokenPayload`. */
export interface PersistedConnectedAccountTokenInput {
    readonly UserId: string;
    readonly Provider: ConnectedAccountProviderName;
    readonly Profile: VerifiedOAuthProfile;
    readonly GrantedScopes: string;
    readonly AccessToken: string;
    readonly RefreshToken: string | null;
    readonly TokenType: string;
    readonly ExpiresAt: Date | null;
}

/** Data persistence seam so unit tests can exercise OAuth flows without a live database. */
export interface IUserConnectedAccountOAuthStore {
    IsProviderEnabledForOrg(provider: ConnectedAccountProviderName): Promise<boolean>;
    ResolveCredentialAppConfig(
        descriptor: ConnectedAccountProviderDescriptor
    ): Promise<{ ClientId?: string; ClientSecret?: string; TenantId?: string } | null>;
    UpsertConnectedAccountAndToken(input: PersistedConnectedAccountTokenInput): Promise<{ ConnectedAccountId: string }>;
    DisconnectUserProvider(
        userId: string,
        provider: ConnectedAccountProviderName
    ): Promise<{ DisconnectedCount: number; PurgedTokenCount: number }>;
}

/** CredentialEngine audit subsystem name for per-user OAuth app credential lookups. */
const CREDENTIAL_SUBSYSTEM = 'UserConnectedAccountOAuth';

/** Ordered catalog of supported per-user delegated OAuth providers with safe-by-default scopes. */
export const CONNECTED_ACCOUNT_PROVIDER_CATALOG: readonly ConnectedAccountProviderDescriptor[] = Object.freeze([
    {
        Provider: 'Microsoft 365',
        Slug: 'microsoft365',
        // Draft-only safe default: NO Mail.Send scope unless an org explicitly upgrades.
        DefaultScopes: 'openid profile email offline_access User.Read Mail.ReadWrite Calendars.ReadWrite',
        CredentialNames: ['OAuth - Microsoft 365', 'ConnectedAccount:Microsoft 365', 'OAuth:microsoft365'],
        EnvPrefix: 'OAUTH_MICROSOFT365',
    },
    {
        Provider: 'Google',
        Slug: 'google',
        // Draft-only safe default: gmail.readonly + gmail.compose + calendar, NO gmail.send.
        DefaultScopes:
            'openid email profile https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/calendar',
        CredentialNames: ['OAuth - Google', 'ConnectedAccount:Google', 'OAuth:google'],
        EnvPrefix: 'OAUTH_GOOGLE',
    },
    {
        Provider: 'Slack',
        Slug: 'slack',
        DefaultScopes: 'channels:read,channels:history,users:read',
        CredentialNames: ['OAuth - Slack', 'ConnectedAccount:Slack', 'OAuth:slack'],
        EnvPrefix: 'OAUTH_SLACK',
    },
    {
        Provider: 'Zoom',
        Slug: 'zoom',
        DefaultScopes: 'meeting:read meeting:write user:read',
        CredentialNames: ['OAuth - Zoom', 'ConnectedAccount:Zoom', 'OAuth:zoom'],
        EnvPrefix: 'OAUTH_ZOOM',
    },
]);

/** Normalizes a route slug or provider label into its canonical descriptor, or `null` if unsupported. */
export function NormalizeConnectedAccountProvider(
    rawProvider: string | null | undefined
): ConnectedAccountProviderDescriptor | null {
    const normalized = (rawProvider ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
    switch (normalized) {
        case 'microsoft365':
        case 'm365':
        case 'microsoft':
            return CONNECTED_ACCOUNT_PROVIDER_CATALOG[0];
        case 'google':
        case 'gmail':
            return CONNECTED_ACCOUNT_PROVIDER_CATALOG[1];
        case 'slack':
            return CONNECTED_ACCOUNT_PROVIDER_CATALOG[2];
        case 'zoom':
            return CONNECTED_ACCOUNT_PROVIDER_CATALOG[3];
        default:
            return null;
    }
}

/**
 * Default database-backed store persisting `MJ: User Connected Accounts` and 1:1 encrypted
 * `MJ: User Connected Account Tokens` strictly under `System` authority.
 */
export class DefaultUserConnectedAccountOAuthStore implements IUserConnectedAccountOAuthStore {
    private readonly provider?: IMetadataProvider;

    constructor(provider?: IMetadataProvider) {
        this.provider = provider;
    }

    public async IsProviderEnabledForOrg(providerName: ConnectedAccountProviderName): Promise<boolean> {
        const systemUser = await this.resolveSystemUser();
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const res = await rv.RunView<MJWorkSurfaceTypeEntity>(
            {
                EntityName: WORK_SURFACE_TYPE_ENTITY_NAME,
                ExtraFilter: `IsActive=1 AND IsEnabledForOrg=1 AND ConnectedAccountProvider='${EscapeSQLString(providerName)}'`,
                ResultType: 'count_only',
            },
            systemUser
        );
        return Boolean(res.Success && res.TotalRowCount > 0);
    }

    public async ResolveCredentialAppConfig(
        descriptor: ConnectedAccountProviderDescriptor
    ): Promise<{ ClientId?: string; ClientSecret?: string; TenantId?: string } | null> {
        try {
            const systemUser = await this.resolveSystemUser();
            await CredentialEngine.Instance.Config(false, systemUser, this.provider);
            for (const credName of descriptor.CredentialNames) {
                try {
                    const resolved = await CredentialEngine.Instance.getCredential(credName, {
                        contextUser: systemUser,
                        subsystem: CREDENTIAL_SUBSYSTEM,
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
                        return { ClientId: clientId, ClientSecret: clientSecret, TenantId: tenantId || undefined };
                    }
                } catch {
                    // Credential name not present; continue to next candidate or env fallback.
                }
            }
        } catch {
            // Non-fatal: fall through to environment variable resolution.
        }
        return null;
    }

    public async UpsertConnectedAccountAndToken(
        input: PersistedConnectedAccountTokenInput
    ): Promise<{ ConnectedAccountId: string }> {
        const systemUser = await this.resolveSystemUser();
        const md = this.resolveMetadataProvider(systemUser);
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const now = new Date();

        const existingAcct = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: `UserID='${EscapeSQLString(input.UserId)}' AND Provider='${EscapeSQLString(input.Provider)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!existingAcct.Success) {
            throw new Error(`Failed to query MJ: User Connected Accounts: ${existingAcct.ErrorMessage}`);
        }

        const account =
            existingAcct.Results.length > 0
                ? existingAcct.Results[0]
                : await md.GetEntityObject<MJUserConnectedAccountEntity>(USER_CONNECTED_ACCOUNT_ENTITY_NAME, systemUser);

        account.UserID = input.UserId;
        account.Provider = input.Provider;
        account.ExternalAccountID = input.Profile.ExternalAccountId;
        account.ExternalEmail = input.Profile.ExternalEmail;
        account.DisplayName = input.Profile.DisplayName;
        account.TenantID = input.Profile.TenantId;
        account.GrantedScopes = input.GrantedScopes;
        account.Status = 'Connected';
        account.ConnectedAt = now;
        account.LastRefreshedAt = now;
        account.ExpiresAt = input.ExpiresAt;
        account.LastError = null;
        account.DisconnectedAt = null;

        const acctSaved = await account.Save();
        if (!acctSaved) {
            throw new Error(
                `Failed to save MJ: User Connected Accounts: ${account.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }

        const existingToken = await rv.RunView<MJUserConnectedAccountTokenEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(account.ID)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!existingToken.Success) {
            throw new Error(`Failed to query MJ: User Connected Account Tokens: ${existingToken.ErrorMessage}`);
        }

        const tokenRow =
            existingToken.Results.length > 0
                ? existingToken.Results[0]
                : await md.GetEntityObject<MJUserConnectedAccountTokenEntity>(
                      USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                      systemUser
                  );

        // Exact JSON schema read by DefaultWorkSurfaceOAuthResolver and DefaultUserDelegatedOAuthTokenResolver.
        const tokenPayload: Record<string, string> = {
            access_token: input.AccessToken,
            token_type: input.TokenType,
            scope: input.GrantedScopes,
        };
        if (input.RefreshToken) {
            tokenPayload['refresh_token'] = input.RefreshToken;
        }
        if (input.ExpiresAt) {
            tokenPayload['expires_at'] = input.ExpiresAt.toISOString();
        }

        tokenRow.UserConnectedAccountID = account.ID;
        tokenRow.TokenType = input.TokenType;
        tokenRow.EncryptedTokenJSON = JSON.stringify(tokenPayload);
        tokenRow.LastRefreshedAt = now;
        if (existingToken.Results.length > 0) {
            tokenRow.RefreshCount = (tokenRow.RefreshCount ?? 0) + 1;
        }

        const tokenSaved = await tokenRow.Save();
        if (!tokenSaved) {
            throw new Error(
                `Failed to save MJ: User Connected Account Tokens: ${tokenRow.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }

        return { ConnectedAccountId: account.ID };
    }

    public async DisconnectUserProvider(
        userId: string,
        providerName: ConnectedAccountProviderName
    ): Promise<{ DisconnectedCount: number; PurgedTokenCount: number }> {
        const systemUser = await this.resolveSystemUser();
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const lookup = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: `UserID='${EscapeSQLString(userId)}' AND Provider='${EscapeSQLString(providerName)}'`,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!lookup.Success) {
            throw new Error(`Failed to load connected accounts for disconnect: ${lookup.ErrorMessage}`);
        }

        let disconnectedCount = 0;
        let purgedTokenCount = 0;
        for (const account of lookup.Results) {
            if (!UUIDsEqual(account.UserID, userId)) {
                continue;
            }
            const tokenLookup = await rv.RunView<MJUserConnectedAccountTokenEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                    ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(account.ID)}'`,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            if (!tokenLookup.Success) {
                throw new Error(`Failed to query connected account tokens for purge: ${tokenLookup.ErrorMessage}`);
            }
            for (const tokenRow of tokenLookup.Results) {
                const deleted = await tokenRow.Delete();
                if (!deleted) {
                    throw new Error(
                        `Failed to delete token row ${tokenRow.ID}: ${tokenRow.LatestResult?.CompleteMessage ?? 'unknown error'}`
                    );
                }
                purgedTokenCount++;
            }

            if (account.Status !== 'Disconnected') {
                account.Status = 'Disconnected';
                account.DisconnectedAt = new Date();
                account.LastError = null;
                const saved = await account.Save();
                if (!saved) {
                    throw new Error(
                        `Failed to mark connected account ${account.ID} disconnected: ${account.LatestResult?.CompleteMessage ?? 'unknown error'}`
                    );
                }
            }
            disconnectedCount++;
        }

        return { DisconnectedCount: disconnectedCount, PurgedTokenCount: purgedTokenCount };
    }

    private resolveMetadataProvider(systemUser: UserInfo): IMetadataProvider {
        return (
            this.provider ??
            (systemUser.OwningProvider as IMetadataProvider | undefined) ??
            Metadata.Provider // global-provider-ok: server-side OAuth store fallback when no explicit provider is injected
        );
    }

    private async resolveSystemUser(): Promise<UserInfo> {
        const sys =
            (this.provider ? await WellKnownUserSource.Instance.GetSystemUser(this.provider) : null) ??
            UserCache.Instance.GetSystemUser();
        if (!sys) {
            throw new Error('System user is unavailable for connected account OAuth persistence.');
        }
        return sys;
    }
}
