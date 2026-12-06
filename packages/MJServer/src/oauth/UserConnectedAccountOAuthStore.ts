import {
    type IMetadataProvider,
    LogError,
    Metadata,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    HasDelegatedAllowlistEntries,
    IsDelegatedEmailDomainAllowed,
    IsDelegatedTenantAllowed,
    IsMultiTenantEntraAuthority,
    MapConnectedAccountProviderToCommunicationProviderName,
    RedactOAuthSecrets,
    ResolveCredentialEngineOAuthAppConfig,
    ResolveMicrosoftEntraAuthorityTenantId,
} from '@memberjunction/core-actions';
import {
    MJCommunicationProviderEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    MJWorkSurfaceTypeEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, GetGlobalObjectStore, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';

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

/** Outcome of evaluating organization connect policy at flow start or post-userinfo completion. */
export interface ConnectPolicyCheckResult {
    readonly Allowed: boolean;
    readonly ErrorCode?: 'provider_unavailable' | 'domain_not_allowed' | 'tenant_not_allowed';
    readonly ErrorMessage?: string;
}

/** Data persistence seam so unit tests can exercise OAuth flows without a live database. */
export interface IUserConnectedAccountOAuthStore {
    IsProviderEnabledForOrg(provider: ConnectedAccountProviderName): Promise<boolean>;
    ResolveCredentialAppConfig(
        descriptor: ConnectedAccountProviderDescriptor
    ): Promise<{ ClientId?: string; ClientSecret?: string; TenantId?: string } | null>;
    ValidateConnectPolicy?(params: {
        Provider: ConnectedAccountProviderName;
        Phase: 'start' | 'complete';
        ExternalEmail?: string | null;
        TenantId?: string | null;
    }): Promise<ConnectPolicyCheckResult>;
    ConsumeOAuthNonce?(nonce: string, expiresAtMs: number): Promise<boolean>;
    UpsertConnectedAccountAndToken(input: PersistedConnectedAccountTokenInput): Promise<{ ConnectedAccountId: string }>;
    ListUserTokensForRevocation?(
        userId: string,
        provider: ConnectedAccountProviderName
    ): Promise<Array<{ AccessToken?: string | null; RefreshToken?: string | null }>>;
    DisconnectUserProvider(
        userId: string,
        provider: ConnectedAccountProviderName
    ): Promise<{ DisconnectedCount: number; PurgedTokenCount: number }>;
}

/** CredentialEngine audit subsystem name for per-user OAuth app credential lookups. */
const CREDENTIAL_SUBSYSTEM = 'UserConnectedAccountOAuth';
const COMMUNICATION_PROVIDER_ENTITY_NAME = 'MJ: Communication Providers';
const OAUTH_REPLAY_STORE_KEY = '__MJ_CONNECTED_ACCOUNT_OAUTH_REPLAY_STORE__';

/** Optional cluster-wide atomic single-use nonce/ticket store (e.g. Redis `SET NX PX`) preventing cross-replica replay. */
export interface ConnectedAccountOAuthReplayStore {
    TryConsumeNonce(nonce: string, ttlMs: number): Promise<boolean>;
}

/** Registers or clears the cluster-wide replay store backing {@link DefaultUserConnectedAccountOAuthStore.ConsumeOAuthNonce}. */
export function SetConnectedAccountOAuthReplayStore(store: ConnectedAccountOAuthReplayStore | null): void {
    const globalStore = GetGlobalObjectStore();
    if (store) {
        globalStore[OAUTH_REPLAY_STORE_KEY] = store;
    } else {
        delete globalStore[OAUTH_REPLAY_STORE_KEY];
    }
}

function isUniqueConstraintError(message: string): boolean {
    return /unique key|unique constraint|duplicate key|cannot insert duplicate|duplicate entry|2627|2601|23505/i.test(
        message
    );
}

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
        // Note: Google bundles draft creation and send under gmail.compose (no draft-only scope exists in Google OAuth).
        // Provider-layer enforcement (GmailProvider `allowDelegatedSend=true`) plus policy checks prevent unapproved sends.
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
        const systemUser = await this.resolveSystemUser();
        return ResolveCredentialEngineOAuthAppConfig({
            CredentialNames: descriptor.CredentialNames,
            Subsystem: CREDENTIAL_SUBSYSTEM,
            SystemUser: systemUser,
            MetadataProvider: this.provider,
        });
    }

    public async ConsumeOAuthNonce(nonce: string, expiresAtMs: number): Promise<boolean> {
        const globalStore = GetGlobalObjectStore();
        const replayStore = globalStore[OAUTH_REPLAY_STORE_KEY] as ConnectedAccountOAuthReplayStore | undefined;
        if (!replayStore || typeof replayStore.TryConsumeNonce !== 'function') {
            return true;
        }
        const ttlMs = Math.max(1000, expiresAtMs - Date.now());
        try {
            return await replayStore.TryConsumeNonce(nonce, ttlMs);
        } catch (error) {
            LogError(
                `[UserConnectedAccountOAuthStore] Replay store failure during nonce check: ${RedactOAuthSecrets(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
            return false;
        }
    }

    public async ValidateConnectPolicy(params: {
        Provider: ConnectedAccountProviderName;
        Phase: 'start' | 'complete';
        ExternalEmail?: string | null;
        TenantId?: string | null;
    }): Promise<ConnectPolicyCheckResult> {
        const enabledForOrg = await this.IsProviderEnabledForOrg(params.Provider);
        if (!enabledForOrg) {
            return {
                Allowed: false,
                ErrorCode: 'provider_unavailable',
                ErrorMessage: 'This provider is not enabled for your organization.',
            };
        }

        const commProviderName = MapConnectedAccountProviderToCommunicationProviderName(params.Provider);
        if (!commProviderName) {
            return { Allowed: true };
        }

        const systemUser = await this.resolveSystemUser();
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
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
                `[UserConnectedAccountOAuthStore] Failed to verify Communication Provider connect policy for '${commProviderName}': ${RedactOAuthSecrets(
                    commRes.ErrorMessage ?? 'unknown error'
                )}`
            );
            return {
                Allowed: false,
                ErrorCode: 'provider_unavailable',
                ErrorMessage: 'Unable to verify organization provider policy.',
            };
        }

        if (commRes.Results.length === 0) {
            return {
                Allowed: false,
                ErrorCode: 'provider_unavailable',
                ErrorMessage: `Communication provider '${commProviderName}' is not configured.`,
            };
        }

        const commRow = commRes.Results[0];
        if (
            commRow.Status !== 'Active' ||
            commRow.AllowUserDelegatedOAuth !== true ||
            commRow.EnterpriseScopeMode === 'UtilityMailboxesOnly'
        ) {
            return {
                Allowed: false,
                ErrorCode: 'provider_unavailable',
                ErrorMessage: 'Personal delegated OAuth connections are disabled by organization policy.',
            };
        }

        if (params.Provider === 'Microsoft 365') {
            try {
                const authorityTenant = await ResolveMicrosoftEntraAuthorityTenantId({
                    Subsystem: CREDENTIAL_SUBSYSTEM,
                    SystemUser: systemUser,
                    MetadataProvider: this.provider,
                });
                if (IsMultiTenantEntraAuthority(authorityTenant) && !HasDelegatedAllowlistEntries(commRow.AllowedOAuthTenantIDs)) {
                    return {
                        Allowed: false,
                        ErrorCode: 'tenant_not_allowed',
                        ErrorMessage: 'Multi-tenant Microsoft 365 OAuth requires AllowedOAuthTenantIDs to be configured.',
                    };
                }
            } catch (error) {
                LogError(
                    `[UserConnectedAccountOAuthStore] Failed to validate Microsoft 365 authority policy: ${RedactOAuthSecrets(
                        error instanceof Error ? error.message : String(error)
                    )}`
                );
                return {
                    Allowed: false,
                    ErrorCode: 'provider_unavailable',
                    ErrorMessage: 'Unable to validate Microsoft 365 authority configuration.',
                };
            }
        }

        if (params.Phase === 'complete') {
            if (!IsDelegatedEmailDomainAllowed(params.ExternalEmail, commRow.AllowedEmailDomains)) {
                return {
                    Allowed: false,
                    ErrorCode: 'domain_not_allowed',
                    ErrorMessage: 'The external account email domain is not permitted by organization policy.',
                };
            }
            if (!IsDelegatedTenantAllowed(params.TenantId, commRow.AllowedOAuthTenantIDs)) {
                return {
                    Allowed: false,
                    ErrorCode: 'tenant_not_allowed',
                    ErrorMessage: 'The external account tenant or workspace is not permitted by organization policy.',
                };
            }
        }

        return { Allowed: true };
    }

    public async UpsertConnectedAccountAndToken(
        input: PersistedConnectedAccountTokenInput
    ): Promise<{ ConnectedAccountId: string }> {
        if (!input.UserId?.trim()) {
            throw new Error('Authenticated user ID is required to save a connected account.');
        }
        const systemUser = await this.resolveSystemUser();
        const md = this.resolveMetadataProvider(systemUser);
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const now = new Date();

        const account = await this.saveConnectedAccountWithRaceRecovery(rv, md, systemUser, input, now);

        try {
            await this.saveConnectedAccountTokenWithRaceRecovery(rv, md, systemUser, account.ID, input, now);
        } catch (tokenErr) {
            // Compensation: prevent leaving an account marked Connected without a persisted token row.
            account.Status = 'Error';
            account.LastError = 'Failed to persist OAuth token in encrypted vault.';
            try {
                const compensated = await account.Save();
                if (!compensated) {
                    LogError(
                        `[UserConnectedAccountOAuthStore] Compensation Save returned false for account ${account.ID}: ${RedactOAuthSecrets(
                            account.LatestResult?.CompleteMessage ?? 'unknown error'
                        )}`
                    );
                }
            } catch (compErr) {
                LogError(
                    `[UserConnectedAccountOAuthStore] Failed compensation Save for account ${account.ID}: ${RedactOAuthSecrets(
                        compErr instanceof Error ? compErr.message : String(compErr)
                    )}`
                );
            }
            throw tokenErr;
        }

        return { ConnectedAccountId: account.ID };
    }

    private async saveConnectedAccountWithRaceRecovery(
        rv: RunView,
        md: IMetadataProvider,
        systemUser: UserInfo,
        input: PersistedConnectedAccountTokenInput,
        now: Date
    ): Promise<MJUserConnectedAccountEntity> {
        const accountFilter = `UserID='${EscapeSQLString(input.UserId)}' AND Provider='${EscapeSQLString(input.Provider)}'`;
        const loadOrCreate = async (forceExistingOnly: boolean): Promise<{ entity: MJUserConnectedAccountEntity; isExisting: boolean }> => {
            const existingAcct = await rv.RunView<MJUserConnectedAccountEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                    ExtraFilter: accountFilter,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            if (!existingAcct.Success) {
                throw new Error(`Failed to query MJ: User Connected Accounts: ${existingAcct.ErrorMessage}`);
            }
            if (existingAcct.Results.length > 0) {
                return { entity: existingAcct.Results[0], isExisting: true };
            }
            if (forceExistingOnly) {
                throw new Error('Concurrent connected account insert collided, but winning row could not be loaded.');
            }
            const created = await md.GetEntityObject<MJUserConnectedAccountEntity>(USER_CONNECTED_ACCOUNT_ENTITY_NAME, systemUser);
            return { entity: created, isExisting: false };
        };

        const populateAccount = (account: MJUserConnectedAccountEntity): void => {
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
        };

        const initial = await loadOrCreate(false);
        populateAccount(initial.entity);
        try {
            const saved = await initial.entity.Save();
            if (saved) {
                return initial.entity;
            }
            const msg = initial.entity.LatestResult?.CompleteMessage ?? 'unknown error';
            if (initial.isExisting || !isUniqueConstraintError(msg)) {
                throw new Error(`Failed to save MJ: User Connected Accounts: ${msg}`);
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (initial.isExisting || !isUniqueConstraintError(msg)) {
                throw err;
            }
        }

        // Recover idempotently if another callback inserted `(UserID, Provider)` concurrently.
        const winner = await loadOrCreate(true);
        populateAccount(winner.entity);
        const winnerSaved = await winner.entity.Save();
        if (!winnerSaved) {
            throw new Error(
                `Failed to save MJ: User Connected Accounts: ${winner.entity.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }
        return winner.entity;
    }

    private async saveConnectedAccountTokenWithRaceRecovery(
        rv: RunView,
        md: IMetadataProvider,
        systemUser: UserInfo,
        accountId: string,
        input: PersistedConnectedAccountTokenInput,
        now: Date
    ): Promise<void> {
        const tokenFilter = `UserConnectedAccountID='${EscapeSQLString(accountId)}'`;
        const loadOrCreateToken = async (
            forceExistingOnly: boolean
        ): Promise<{ entity: MJUserConnectedAccountTokenEntity; isExisting: boolean }> => {
            const existingToken = await rv.RunView<MJUserConnectedAccountTokenEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                    ExtraFilter: tokenFilter,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            if (!existingToken.Success) {
                throw new Error(`Failed to query MJ: User Connected Account Tokens: ${existingToken.ErrorMessage}`);
            }
            if (existingToken.Results.length > 0) {
                return { entity: existingToken.Results[0], isExisting: true };
            }
            if (forceExistingOnly) {
                throw new Error('Concurrent token insert collided, but winning token row could not be loaded.');
            }
            const created = await md.GetEntityObject<MJUserConnectedAccountTokenEntity>(
                USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                systemUser
            );
            return { entity: created, isExisting: false };
        };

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
        const serializedPayload = JSON.stringify(tokenPayload);

        const populateToken = (tokenRow: MJUserConnectedAccountTokenEntity, isExisting: boolean): void => {
            tokenRow.UserConnectedAccountID = accountId;
            tokenRow.TokenType = input.TokenType;
            tokenRow.EncryptedTokenJSON = serializedPayload;
            tokenRow.LastRefreshedAt = now;
            if (isExisting) {
                tokenRow.RefreshCount = (tokenRow.RefreshCount ?? 0) + 1;
            }
        };

        const initial = await loadOrCreateToken(false);
        populateToken(initial.entity, initial.isExisting);
        try {
            const saved = await initial.entity.Save();
            if (saved) {
                return;
            }
            const msg = initial.entity.LatestResult?.CompleteMessage ?? 'unknown error';
            if (initial.isExisting || !isUniqueConstraintError(msg)) {
                throw new Error(`Failed to save MJ: User Connected Account Tokens: ${msg}`);
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (initial.isExisting || !isUniqueConstraintError(msg)) {
                throw err;
            }
        }

        const winner = await loadOrCreateToken(true);
        populateToken(winner.entity, true);
        const winnerSaved = await winner.entity.Save();
        if (!winnerSaved) {
            throw new Error(
                `Failed to save MJ: User Connected Account Tokens: ${winner.entity.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }
    }

    public async ListUserTokensForRevocation(
        userId: string,
        providerName: ConnectedAccountProviderName
    ): Promise<Array<{ AccessToken?: string | null; RefreshToken?: string | null }>> {
        if (!userId?.trim()) {
            return [];
        }
        const systemUser = await this.resolveSystemUser();
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const acctRes = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: `UserID='${EscapeSQLString(userId)}' AND Provider='${EscapeSQLString(providerName)}'`,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!acctRes.Success || acctRes.Results.length === 0) {
            return [];
        }
        const tokens: Array<{ AccessToken?: string | null; RefreshToken?: string | null }> = [];
        for (const account of acctRes.Results) {
            if (!UUIDsEqual(account.UserID, userId)) {
                continue;
            }
            const tokenRes = await rv.RunView<MJUserConnectedAccountTokenEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                    ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(account.ID)}'`,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            if (!tokenRes.Success) {
                continue;
            }
            for (const row of tokenRes.Results) {
                const parsed = SafeJSONParse<{ access_token?: string; refresh_token?: string }>(row.EncryptedTokenJSON);
                if (parsed && (parsed.access_token || parsed.refresh_token)) {
                    tokens.push({
                        AccessToken: parsed.access_token ?? null,
                        RefreshToken: parsed.refresh_token ?? null,
                    });
                }
            }
        }
        return tokens;
    }

    public async DisconnectUserProvider(
        userId: string,
        providerName: ConnectedAccountProviderName
    ): Promise<{ DisconnectedCount: number; PurgedTokenCount: number }> {
        if (!userId?.trim()) {
            throw new Error('Authenticated user ID is required to disconnect an account.');
        }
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
