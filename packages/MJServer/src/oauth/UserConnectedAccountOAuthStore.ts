import {
    type IMetadataProvider,
    IsUniqueViolation,
    LogError,
    Metadata,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    AreScopesNonMailboxOnly,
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
    type ConnectedAccountAuthorizationMetadata,
    FORBIDDEN_PROTOTYPE_KEYS,
    MJApplicationSettingEntity,
    MJCommunicationProviderEntity,
    MJInboxChannelTypeEntity,
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    MJUserConnectedAccountTypeEntity,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import {
    type ConnectedAccountProviderRevoker,
    DisconnectUserConnectedAccounts,
} from '@memberjunction/core-entities-server';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, GetGlobalObjectStore, IsValidUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    type ConnectedAccountOAuthReplayStore,
    type ConnectedAccountProviderDescriptor,
    type ConnectedAccountProviderName,
    type ConnectedAccountTypeDescriptor,
    MapAccountTypeEntityToDescriptor,
    NormalizeConnectedAccountProvider,
    NormalizeTypeLookupKey,
    OAUTH_REPLAY_STORE_KEY,
} from './connectedAccountCatalog.js';
import { ConnectedAccountOAuthError } from './UserConnectedAccountOAuthHelpers.js';
import { IsUniqueConstraintError } from '../generic/uniqueConstraint.js';

export * from './connectedAccountCatalog.js';

/** Verified external profile fetched from an OAuth provider or non-OAuth identity form fields. */
export interface VerifiedOAuthProfile {
    readonly ExternalAccountId: string;
    readonly ExternalEmail: string | null;
    readonly DisplayName: string | null;
    readonly TenantId: string | null;
}

/** Persisted token/secret input written into `MJ: User Connected Accounts` + encrypted token vault. */
export interface PersistedConnectedAccountTokenInput {
    readonly UserId: string;
    readonly TypeId?: string;
    readonly TypeName?: string;
    readonly TypeCode?: string;
    /** Optional fallback provider name for legacy callers omitting `TypeId`. */
    readonly Provider?: string;
    readonly AllowMultiplePerUser?: boolean;
    readonly AccountId?: string | null;
    readonly Label?: string | null;
    readonly Profile: VerifiedOAuthProfile;
    readonly GrantedScopes: string;
    readonly AccessToken: string;
    readonly RefreshToken: string | null;
    readonly TokenType: string;
    readonly ExpiresAt: Date | null;
    readonly ExtraSecretFields?: Readonly<Record<string, string>>;
    /** Set when `Profile.ExternalAccountId` is an opaque random fallback ID (key rotation preserves prior ID). */
    readonly IsSyntheticExternalId?: boolean;
}

/** Outcome of evaluating organization connect policy at flow start or post-userinfo completion. */
export interface ConnectPolicyCheckResult {
    readonly Allowed: boolean;
    readonly ErrorCode?: 'provider_unavailable' | 'domain_not_allowed' | 'tenant_not_allowed';
    readonly ErrorMessage?: string;
}

/** Data persistence seam so unit tests can exercise connected account OAuth & secret flows without a live database. */
export interface IUserConnectedAccountOAuthStore {
    ListAccountTypes(): Promise<ConnectedAccountTypeDescriptor[]>;
    ResolveAccountType(codeOrNameOrId: string): Promise<ConnectedAccountTypeDescriptor | null>;
    ResolveCredentialAppConfig(
        accountType: ConnectedAccountTypeDescriptor | ConnectedAccountProviderDescriptor
    ): Promise<{ ClientId?: string; ClientSecret?: string; TenantId?: string } | null>;
    IsProviderEnabledForOrg?(providerName: string): Promise<boolean>;
    ValidateConnectPolicy?(params: {
        Provider: string;
        AccountType?: ConnectedAccountTypeDescriptor;
        Phase: 'start' | 'complete';
        ExternalEmail?: string | null;
        TenantId?: string | null;
        RequestedScopes?: string | readonly string[] | null;
    }): Promise<ConnectPolicyCheckResult>;
    ConsumeOAuthNonce?(nonce: string, expiresAtMs: number): Promise<boolean>;
    GetExistingGrantedScopes?(userId: string, typeId: string, accountId?: string | null): Promise<string | null>;
    UpsertConnectedAccountAndToken(
        input: PersistedConnectedAccountTokenInput
    ): Promise<{ ConnectedAccountId: string }>;
    ListUserTokensForRevocation?(
        userId: string,
        optionsOrProvider:
            | string
            | { TypeId?: string | null; AccountId?: string | null; ProviderName?: string }
    ): Promise<Array<{ AccessToken?: string | null; RefreshToken?: string | null }>>;
    DisconnectUserAccount(
        userId: string,
        options: {
            TypeId?: string | null;
            TypeName?: string | null;
            AccountId?: string | null;
            ActingUser?: UserInfo | null;
            RevokeAtProvider?: ConnectedAccountProviderRevoker | null;
        }
    ): Promise<{ DisconnectedCount: number; PurgedTokenCount: number; RevocationHandledByStore?: boolean }>;
    DisconnectUserProvider?(
        userId: string,
        provider: ConnectedAccountProviderName,
        revokeAtProvider?: ConnectedAccountProviderRevoker | null
    ): Promise<{ DisconnectedCount: number; PurgedTokenCount: number; RevocationHandledByStore?: boolean }>;
    SetTypeEnabledForOrg?(typeId: string, enabled: boolean): Promise<boolean>;
    GetOptInInboxChannelOrgSettings?(): Promise<Record<string, boolean>>;
    SetInboxChannelTypeEnabledForOrg?(
        accountTypeId: string,
        channelTypeId: string,
        enabled: boolean,
        actingUserId?: string
    ): Promise<{ ChannelTypeId: string; Name: string; DisplayName: string; DriverClass: string; IsActive: boolean }>;
    GetAuthorizationMetadata?(): ConnectedAccountAuthorizationMetadata | null;
}

/** CredentialEngine audit subsystem name for per-user OAuth app credential lookups. */
const CREDENTIAL_SUBSYSTEM = 'UserConnectedAccountOAuth';
const COMMUNICATION_PROVIDER_ENTITY_NAME = 'MJ: Communication Providers';
const APPLICATION_SETTING_ENTITY_NAME = 'MJ: Application Settings';

/**
 * Runtime-only `MJ: Application Settings` keys (never owned by `metadata/` sync files) governing
 * opt-in Unified Inbox channel types. Missing rows default fail-closed to `false`.
 */
export const OPT_IN_INBOX_CHANNEL_SETTING_BY_DRIVER: Readonly<Record<string, string>> = Object.freeze({
    GoogleChat: 'Inbox.GoogleChatEnabled',
});
/** Keys excluded when copying `ExtraSecretFields` into the OAuth token vault JSON envelope. */
const RESERVED_TOKEN_ENVELOPE_KEYS: ReadonlySet<string> = new Set([
    'accessToken',
    'refresh_token',
    'refreshToken',
    'expires_at',
    'expiresAt',
    'expires_in',
    'token_type',
    'tokenType',
    'id_token',
    'scope',
]);

/**
 * Default database-backed store reading `MJ: User Connected Account Types` dynamically and
 * persisting `MJ: User Connected Accounts` + 1:1 encrypted `MJ: User Connected Account Tokens`
 * strictly under `System` authority, with identity-mismatch protection and binding purge on disconnect.
 */
export class DefaultUserConnectedAccountOAuthStore implements IUserConnectedAccountOAuthStore {
    private readonly provider?: IMetadataProvider;

    constructor(provider?: IMetadataProvider) {
        this.provider = provider;
    }

    public async ListAccountTypes(): Promise<ConnectedAccountTypeDescriptor[]> {
        const systemUser = await this.resolveSystemUser();
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const res = await rv.RunView<MJUserConnectedAccountTypeEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
                ExtraFilter: `Status='Active'`,
                OrderBy: 'Category ASC, Name ASC',
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!res.Success) {
            throw new Error(`Failed to load MJ: User Connected Account Types: ${res.ErrorMessage}`);
        }
        return res.Results.map(MapAccountTypeEntityToDescriptor);
    }

    public async ResolveAccountType(codeOrNameOrId: string): Promise<ConnectedAccountTypeDescriptor | null> {
        const raw = (codeOrNameOrId ?? '').trim();
        if (!raw) {
            return null;
        }
        const types = await this.ListAccountTypes();
        const normalizedKey = NormalizeTypeLookupKey(raw);
        for (const item of types) {
            if (
                UUIDsEqual(item.ID, raw) ||
                item.Code.toLowerCase() === raw.toLowerCase() ||
                item.Name.toLowerCase() === raw.toLowerCase() ||
                NormalizeTypeLookupKey(item.Code) === normalizedKey ||
                NormalizeTypeLookupKey(item.Name) === normalizedKey
            ) {
                return item;
            }
        }
        return null;
    }

    public async ResolveCredentialAppConfig(
        accountTypeOrDescriptor: ConnectedAccountTypeDescriptor | ConnectedAccountProviderDescriptor
    ): Promise<{ ClientId?: string; ClientSecret?: string; TenantId?: string } | null> {
        const systemUser = await this.resolveSystemUser();
        const isDescriptor = 'OAuthConfig' in accountTypeOrDescriptor;
        const credentialId = isDescriptor ? accountTypeOrDescriptor.OrgAppCredentialID : null;
        const defaultCatalog = !isDescriptor
            ? accountTypeOrDescriptor
            : NormalizeConnectedAccountProvider(accountTypeOrDescriptor.Code) ??
              NormalizeConnectedAccountProvider(accountTypeOrDescriptor.Name);
        const credentialNames = isDescriptor
            ? (accountTypeOrDescriptor.OAuthConfig?.credentialNames ?? defaultCatalog?.CredentialNames ?? [])
            : accountTypeOrDescriptor.CredentialNames;

        return ResolveCredentialEngineOAuthAppConfig({
            CredentialId: credentialId,
            CredentialNames: credentialNames,
            Subsystem: CREDENTIAL_SUBSYSTEM,
            SystemUser: systemUser,
            MetadataProvider: this.provider,
        });
    }

    public async IsProviderEnabledForOrg(providerName: string): Promise<boolean> {
        const accountType = await this.ResolveAccountType(providerName);
        return Boolean(accountType && accountType.Status === 'Active' && accountType.IsEnabledForOrg);
    }

    public async GetExistingGrantedScopes(
        userId: string,
        typeId: string,
        accountId?: string | null
    ): Promise<string | null> {
        try {
            const systemUser = await this.resolveSystemUser();
            const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
            const filterParts = [
                `UserID='${EscapeSQLString(userId)}'`,
                `TypeID='${EscapeSQLString(typeId)}'`,
                `Status <> 'Disconnected'`,
            ];
            if (accountId?.trim()) {
                filterParts.push(`ID='${EscapeSQLString(accountId.trim())}'`);
            }
            const res = await rv.RunView<{ GrantedScopes?: string | null }>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                    ExtraFilter: filterParts.join(' AND '),
                    Fields: ['GrantedScopes'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                systemUser
            );
            if (!res.Success || res.Results.length === 0) {
                return null;
            }
            const raw = res.Results[0]?.GrantedScopes;
            return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
        } catch (error) {
            LogError(
                `[UserConnectedAccountOAuthStore] Non-fatal error reading existing GrantedScopes: ${RedactOAuthSecrets(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
            return null;
        }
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
        Provider: string;
        AccountType?: ConnectedAccountTypeDescriptor;
        Phase: 'start' | 'complete';
        ExternalEmail?: string | null;
        TenantId?: string | null;
        RequestedScopes?: string | readonly string[] | null;
    }): Promise<ConnectPolicyCheckResult> {
        const accountType = params.AccountType ?? (await this.ResolveAccountType(params.Provider));
        if (!accountType || accountType.Status !== 'Active' || !accountType.IsEnabledForOrg) {
            return {
                Allowed: false,
                ErrorCode: 'provider_unavailable',
                ErrorMessage: 'This connected account type is not enabled for your organization.',
            };
        }

        const commProviderName = MapConnectedAccountProviderToCommunicationProviderName(accountType.Name);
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
        const mailboxScopeBlocked =
            commRow.EnterpriseScopeMode === 'UtilityMailboxesOnly' &&
            !AreScopesNonMailboxOnly(params.RequestedScopes);
        if (
            commRow.Status !== 'Active' ||
            commRow.AllowUserDelegatedOAuth !== true ||
            mailboxScopeBlocked
        ) {
            return {
                Allowed: false,
                ErrorCode: 'provider_unavailable',
                ErrorMessage: 'Personal delegated OAuth connections are disabled by organization policy.',
            };
        }

        if (accountType.Name === 'Microsoft 365') {
            try {
                const m365Creds =
                    accountType.OAuthConfig?.credentialNames ??
                    NormalizeConnectedAccountProvider('Microsoft 365')?.CredentialNames;
                const authorityTenant = await ResolveMicrosoftEntraAuthorityTenantId({
                    Subsystem: CREDENTIAL_SUBSYSTEM,
                    SystemUser: systemUser,
                    MetadataProvider: this.provider,
                    CredentialId: accountType.OrgAppCredentialID,
                    CredentialNames: m365Creds,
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
        const resolvedTypeId = input.TypeId?.trim() || (await this.resolveTypeIdFromInput(input));
        const systemUser = await this.resolveSystemUser();
        const md = this.resolveMetadataProvider(systemUser);
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const now = new Date();

        const { Account: account, WasSaved: wasSaved, PreviousStatus: previousStatus, IdentityChanged: identityChanged } =
            await this.saveConnectedAccountWithRaceRecovery(rv, md, systemUser, resolvedTypeId, input, now);

        // H4: If external identity changed on a single-account type, purge any bindings from the old identity.
        if (identityChanged) {
            await this.purgeAccountBindings(rv, systemUser, account.ID);
        }

        // M1: Compensate fail-closed if encrypted token vault save fails so account never shows Connected without a token row.
        try {
            await this.saveConnectedAccountTokenWithRaceRecovery(rv, md, systemUser, account.ID, input, now);
        } catch (tokenErr) {
            account.Status = wasSaved && previousStatus === 'Disconnected' ? 'Disconnected' : 'Error';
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
            } catch (rollbackErr) {
                LogError(
                    `[UserConnectedAccountOAuthStore] Compensation after token save failure failed for account ${account.ID}: ${RedactOAuthSecrets(
                        rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
                    )}`
                );
            }
            throw tokenErr;
        }

        return { ConnectedAccountId: account.ID };
    }

    private async resolveTypeIdFromInput(input: PersistedConnectedAccountTokenInput): Promise<string> {
        const lookup = input.TypeCode?.trim() || input.TypeName?.trim() || input.Provider?.trim() || '';
        const accountType = lookup ? await this.ResolveAccountType(lookup) : null;
        if (!accountType) {
            throw new Error(`Unable to resolve MJ: User Connected Account Type for '${lookup || 'unknown'}'.`);
        }
        return accountType.ID;
    }

    private async saveConnectedAccountWithRaceRecovery(
        rv: RunView,
        md: IMetadataProvider,
        systemUser: UserInfo,
        typeId: string,
        input: PersistedConnectedAccountTokenInput,
        now: Date
    ): Promise<{
        Account: MJUserConnectedAccountEntity;
        WasSaved: boolean;
        PreviousStatus: MJUserConnectedAccountEntity['Status'];
        IdentityChanged: boolean;
    }> {
        const safeUserId = EscapeSQLString(input.UserId);
        const safeTypeId = EscapeSQLString(typeId);

        const loadExistingAccount = async (): Promise<MJUserConnectedAccountEntity | null> => {
            if (input.AccountId) {
                if (!IsValidUUID(input.AccountId)) {
                    throw new ConnectedAccountOAuthError(400, 'invalid_request', 'AccountId must be a valid UUID.');
                }
                const byId = await rv.RunView<MJUserConnectedAccountEntity>(
                    {
                        EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                        ExtraFilter: `ID='${EscapeSQLString(input.AccountId)}' AND UserID='${safeUserId}' AND TypeID='${safeTypeId}'`,
                        MaxRows: 1,
                        ResultType: 'entity_object',
                    },
                    systemUser
                );
                if (!byId.Success) {
                    throw new Error(`Failed to query MJ: User Connected Accounts: ${byId.ErrorMessage}`);
                }
                if (byId.Results.length > 0) {
                    return byId.Results[0];
                }
                throw new ConnectedAccountOAuthError(
                    404,
                    'account_not_found',
                    'The target connected account was not found for this user.'
                );
            }

            if (input.AllowMultiplePerUser) {
                if (input.Profile.ExternalAccountId) {
                    const byExt = await rv.RunView<MJUserConnectedAccountEntity>(
                        {
                            EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                            ExtraFilter: `UserID='${safeUserId}' AND TypeID='${safeTypeId}' AND ExternalAccountID='${EscapeSQLString(input.Profile.ExternalAccountId)}'`,
                            MaxRows: 1,
                            ResultType: 'entity_object',
                        },
                        systemUser
                    );
                    if (!byExt.Success) {
                        throw new Error(`Failed to query MJ: User Connected Accounts: ${byExt.ErrorMessage}`);
                    }
                    if (byExt.Results.length > 0) {
                        return byExt.Results[0];
                    }
                }
                return null;
            }

            const existingAcct = await rv.RunView<MJUserConnectedAccountEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                    ExtraFilter: `UserID='${safeUserId}' AND TypeID='${safeTypeId}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            if (!existingAcct.Success) {
                throw new Error(`Failed to query MJ: User Connected Accounts: ${existingAcct.ErrorMessage}`);
            }
            return existingAcct.Results[0] ?? null;
        };

        const prepareAccountState = (
            account: MJUserConnectedAccountEntity,
            wasSaved: boolean
        ): { PreviousStatus: MJUserConnectedAccountEntity['Status']; IdentityChanged: boolean } => {
            const previousExternalId = account.ExternalAccountID?.trim() || '';
            const previousStatus = account.Status;
            const preservingSyntheticId =
                wasSaved && Boolean(input.IsSyntheticExternalId) && previousExternalId.length > 0;

            // H4: Reject re-auth targeting a specific AccountId when the provider returns a DIFFERENT external identity.
            if (
                input.AccountId &&
                wasSaved &&
                previousExternalId &&
                input.Profile.ExternalAccountId &&
                !preservingSyntheticId &&
                previousExternalId !== input.Profile.ExternalAccountId
            ) {
                throw new ConnectedAccountOAuthError(
                    409,
                    'identity_mismatch',
                    'Reconnection returned a different external account identity than the existing connected account.'
                );
            }

            const identityChanged =
                !preservingSyntheticId &&
                wasSaved &&
                previousExternalId.length > 0 &&
                input.Profile.ExternalAccountId.length > 0 &&
                previousExternalId !== input.Profile.ExternalAccountId;

            account.UserID = input.UserId;
            account.TypeID = typeId;
            if (input.Label !== undefined) {
                account.Label = input.Label?.trim() || null;
            }
            account.ExternalAccountID = preservingSyntheticId ? previousExternalId : input.Profile.ExternalAccountId;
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
            return { PreviousStatus: previousStatus, IdentityChanged: identityChanged };
        };

        const existing = await loadExistingAccount();
        const initialAccount =
            existing ?? (await md.GetEntityObject<MJUserConnectedAccountEntity>(USER_CONNECTED_ACCOUNT_ENTITY_NAME, systemUser));
        const initialWasSaved = Boolean(existing || initialAccount.IsSaved);
        const initialMeta = prepareAccountState(initialAccount, initialWasSaved);

        try {
            const saved = await initialAccount.Save();
            if (saved) {
                return {
                    Account: initialAccount,
                    WasSaved: initialWasSaved,
                    PreviousStatus: initialMeta.PreviousStatus,
                    IdentityChanged: initialMeta.IdentityChanged,
                };
            }
            if (initialWasSaved || !IsUniqueViolation(initialAccount.LatestResult)) {
                const msg = initialAccount.LatestResult?.CompleteMessage ?? 'unknown error';
                throw new Error(`Failed to save MJ: User Connected Accounts: ${msg}`);
            }
        } catch (err) {
            if (err instanceof ConnectedAccountOAuthError) {
                throw err;
            }
            const msg = err instanceof Error ? err.message : String(err);
            if (initialWasSaved || !IsUniqueConstraintError(msg)) {
                throw err;
            }
        }

        // Recover idempotently if another callback inserted `(UserID, TypeID)` concurrently.
        const winner = await loadExistingAccount();
        if (!winner) {
            throw new Error('Concurrent connected account insert collided, but winning row could not be loaded.');
        }
        const winnerMeta = prepareAccountState(winner, true);
        const winnerSaved = await winner.Save();
        if (!winnerSaved) {
            throw new Error(
                `Failed to save MJ: User Connected Accounts: ${winner.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }
        return {
            Account: winner,
            WasSaved: true,
            PreviousStatus: winnerMeta.PreviousStatus,
            IdentityChanged: winnerMeta.IdentityChanged,
        };
    }

    public async DisconnectUserAccount(
        userId: string,
        options: {
            TypeId?: string | null;
            TypeName?: string | null;
            AccountId?: string | null;
            ActingUser?: UserInfo | null;
            RevokeAtProvider?: ConnectedAccountProviderRevoker | null;
        }
    ): Promise<{ DisconnectedCount: number; PurgedTokenCount: number; RevocationHandledByStore?: boolean }> {
        if (!userId?.trim()) {
            throw new Error('Authenticated user ID is required to disconnect an account.');
        }
        const accountId = options.AccountId?.trim() || null;
        const typeId = options.TypeId?.trim() || null;
        const typeName = options.TypeName?.trim() || null;

        if (accountId && !IsValidUUID(accountId)) {
            throw new ConnectedAccountOAuthError(400, 'invalid_request', 'AccountId must be a valid UUID.');
        }
        if (typeId && !IsValidUUID(typeId)) {
            throw new ConnectedAccountOAuthError(400, 'invalid_request', 'TypeId must be a valid UUID.');
        }
        if (!accountId && !typeId && !typeName) {
            throw new ConnectedAccountOAuthError(
                400,
                'invalid_request',
                'Either TypeId or AccountId is required to disconnect a connected account.'
            );
        }

        const systemUser = await this.resolveSystemUser();
        const md = this.resolveMetadataProvider(systemUser);
        const actingUser = options.ActingUser ?? systemUser;
        const isSystemActing =
            WellKnownUserSource.Instance.IsSystemUser(actingUser) || UUIDsEqual(actingUser.ID, systemUser.ID);
        if (!isSystemActing && !UUIDsEqual(actingUser.ID, userId)) {
            throw new ConnectedAccountOAuthError(
                403,
                'forbidden',
                'You can only disconnect your own connected accounts.'
            );
        }

        // H1 defense-in-depth: when disconnecting by specific AccountId, strictly verify BOTH
        // UserID ownership AND TypeID/Type match BEFORE calling DisconnectUserConnectedAccounts
        // (and BEFORE any upstream token revocation can execute).
        if (accountId) {
            await this.assertOwnedAccountForDisconnect(md, systemUser, {
                UserId: userId,
                AccountId: accountId,
                TypeId: typeId,
                TypeName: typeName,
            });
        }

        const result = await DisconnectUserConnectedAccounts(md, actingUser, {
            UserID: userId,
            ConnectedAccountID: accountId || undefined,
            TypeID: typeId || undefined,
            Type: typeName || undefined,
            RevokeAtProvider: options.RevokeAtProvider,
        });
        if (!result.Success) {
            if (result.ErrorMessage && /not found|access denied/i.test(result.ErrorMessage)) {
                throw new ConnectedAccountOAuthError(404, 'not_found', result.ErrorMessage);
            }
            throw new Error(result.ErrorMessage ?? 'Failed to disconnect connected account.');
        }
        return {
            DisconnectedCount: result.DisconnectedCount,
            PurgedTokenCount: result.PurgedTokenCount,
            RevocationHandledByStore: true,
        };
    }

    /**
     * Verifies that `target.AccountId` exists, belongs to `target.UserId`, and matches the
     * requested `TypeId` / `TypeName`. Throws an opaque 404 on any mismatch.
     */
    private async assertOwnedAccountForDisconnect(
        md: IMetadataProvider,
        systemUser: UserInfo,
        target: {
            UserId: string;
            AccountId: string;
            TypeId: string | null;
            TypeName: string | null;
        }
    ): Promise<void> {
        const rv = RunView.FromMetadataProvider(md);
        const filters = [
            `ID='${EscapeSQLString(target.AccountId)}'`,
            `UserID='${EscapeSQLString(target.UserId)}'`,
        ];
        if (target.TypeId) {
            filters.push(`TypeID='${EscapeSQLString(target.TypeId)}'`);
        } else if (target.TypeName) {
            filters.push(`Type='${EscapeSQLString(target.TypeName)}'`);
        }

        const lookup = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: filters.join(' AND '),
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!lookup.Success) {
            throw new Error(`Failed to verify connected account ownership: ${lookup.ErrorMessage}`);
        }
        const match = lookup.Results[0];
        if (
            !match ||
            !UUIDsEqual(match.UserID, target.UserId) ||
            (target.TypeId && !UUIDsEqual(match.TypeID, target.TypeId)) ||
            (!target.TypeId &&
                target.TypeName &&
                (match.Type ?? '').trim().toLowerCase() !== target.TypeName.trim().toLowerCase())
        ) {
            throw new ConnectedAccountOAuthError(
                404,
                'not_found',
                'Connected account not found or access denied.'
            );
        }
    }

    public async DisconnectUserProvider(
        userId: string,
        providerName: ConnectedAccountProviderName,
        revokeAtProvider?: ConnectedAccountProviderRevoker | null
    ): Promise<{ DisconnectedCount: number; PurgedTokenCount: number; RevocationHandledByStore?: boolean }> {
        if (!userId?.trim()) {
            throw new Error('Authenticated user ID is required to disconnect an account.');
        }
        const accountType = await this.ResolveAccountType(providerName);
        return this.DisconnectUserAccount(userId, {
            TypeId: accountType?.ID ?? null,
            TypeName: accountType?.Name ?? providerName,
            RevokeAtProvider: revokeAtProvider,
        });
    }

    public async SetTypeEnabledForOrg(typeId: string, enabled: boolean): Promise<boolean> {
        if (!IsValidUUID(typeId)) {
            throw new ConnectedAccountOAuthError(400, 'invalid_request', 'TypeId must be a valid UUID.');
        }
        const systemUser = await this.resolveSystemUser();
        const md = this.resolveMetadataProvider(systemUser);
        const typeEntity = await md.GetEntityObject<MJUserConnectedAccountTypeEntity>(
            USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
            systemUser
        );
        const loaded = await typeEntity.Load(typeId);
        if (!loaded) {
            throw new ConnectedAccountOAuthError(404, 'unsupported_type', 'Connected account type not found.');
        }
        typeEntity.IsEnabledForOrg = enabled;
        const saved = await typeEntity.Save();
        if (!saved) {
            throw new Error(
                `Failed to update IsEnabledForOrg on connected account type ${typeId}: ${
                    typeEntity.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
        return Boolean(typeEntity.IsEnabledForOrg);
    }

    public async GetOptInInboxChannelOrgSettings(): Promise<Record<string, boolean>> {
        const result: Record<string, boolean> = {};
        for (const driver of Object.keys(OPT_IN_INBOX_CHANNEL_SETTING_BY_DRIVER)) {
            result[driver] = false;
        }
        try {
            const systemUser = await this.resolveSystemUser();
            const md = this.resolveMetadataProvider(systemUser);
            if (!md.EntityByName(APPLICATION_SETTING_ENTITY_NAME)) {
                return result;
            }
            const settingNames = Object.values(OPT_IN_INBOX_CHANNEL_SETTING_BY_DRIVER);
            const inClause = settingNames.map((n) => `'${EscapeSQLString(n)}'`).join(',');
            const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
            const res = await rv.RunView<{ Name: string; Value: string | null }>(
                {
                    EntityName: APPLICATION_SETTING_ENTITY_NAME,
                    ExtraFilter: `ApplicationID IS NULL AND Name IN (${inClause})`,
                    OrderBy: '__mj_UpdatedAt DESC',
                    Fields: ['Name', 'Value'],
                    BypassCache: true,
                    ResultType: 'simple',
                },
                systemUser
            );
            if (!res.Success) {
                return result;
            }
            const valueByLowerName = new Map<string, boolean>();
            for (const row of res.Results) {
                const key = (row.Name ?? '').trim().toLowerCase();
                if (!key || valueByLowerName.has(key)) continue;
                const norm = (row.Value ?? '').trim().toLowerCase();
                valueByLowerName.set(key, norm === 'true' || norm === '1');
            }
            for (const [driver, settingName] of Object.entries(OPT_IN_INBOX_CHANNEL_SETTING_BY_DRIVER)) {
                result[driver] = valueByLowerName.get(settingName.toLowerCase()) === true;
            }
            return result;
        } catch (error) {
            LogError(
                `[UserConnectedAccountOAuthStore] Non-fatal error loading opt-in Inbox channel org settings: ${RedactOAuthSecrets(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
            return result;
        }
    }

    public async SetInboxChannelTypeEnabledForOrg(
        accountTypeId: string,
        channelTypeId: string,
        enabled: boolean,
        actingUserId?: string
    ): Promise<{ ChannelTypeId: string; Name: string; DisplayName: string; DriverClass: string; IsActive: boolean }> {
        if (!IsValidUUID(accountTypeId) || !IsValidUUID(channelTypeId)) {
            throw new ConnectedAccountOAuthError(
                400,
                'invalid_request',
                'AccountTypeId and ChannelTypeId must be valid UUIDs.'
            );
        }
        const systemUser = await this.resolveSystemUser();
        const md = this.resolveMetadataProvider(systemUser);
        if (!md.EntityByName('MJ: Inbox Channel Types')) {
            throw new ConnectedAccountOAuthError(
                404,
                'unsupported_channel_type',
                'Unified Inbox channel types are not installed in this environment.'
            );
        }
        const channelEntity = await md.GetEntityObject<MJInboxChannelTypeEntity>(
            'MJ: Inbox Channel Types',
            systemUser
        );
        const loaded = await channelEntity.Load(channelTypeId);
        if (!loaded) {
            throw new ConnectedAccountOAuthError(
                404,
                'unsupported_channel_type',
                'Inbox channel type not found.'
            );
        }
        if (
            !channelEntity.UserConnectedAccountTypeID ||
            !UUIDsEqual(channelEntity.UserConnectedAccountTypeID, accountTypeId)
        ) {
            throw new ConnectedAccountOAuthError(
                400,
                'channel_type_mismatch',
                `Inbox channel '${channelEntity.DisplayName || channelEntity.Name}' is not linked to this connected account type.`
            );
        }
        const settingName = OPT_IN_INBOX_CHANNEL_SETTING_BY_DRIVER[channelEntity.DriverClass];
        if (!settingName) {
            throw new ConnectedAccountOAuthError(
                400,
                'channel_not_opt_in',
                `Inbox channel '${channelEntity.DisplayName || channelEntity.Name}' is not an org opt-in channel and cannot be toggled here.`
            );
        }
        if (!md.EntityByName(APPLICATION_SETTING_ENTITY_NAME)) {
            throw new ConnectedAccountOAuthError(
                500,
                'settings_unavailable',
                'Application Settings entity is unavailable in this environment.'
            );
        }
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const existingRes = await rv.RunView<MJApplicationSettingEntity>(
            {
                EntityName: APPLICATION_SETTING_ENTITY_NAME,
                ExtraFilter: `ApplicationID IS NULL AND Name='${EscapeSQLString(settingName)}'`,
                OrderBy: '__mj_UpdatedAt DESC',
                BypassCache: true,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!existingRes.Success) {
            throw new Error(
                `Failed to load application setting '${settingName}': ${existingRes.ErrorMessage ?? 'unknown error'}`
            );
        }
        const targets =
            existingRes.Results.length > 0
                ? existingRes.Results
                : [await md.GetEntityObject<MJApplicationSettingEntity>(APPLICATION_SETTING_ENTITY_NAME, systemUser)];
        const actorNote = actingUserId?.trim() ? ` Updated by user ${actingUserId.trim()}.` : '';
        const comments = `Organization opt-in toggle for ${channelEntity.DisplayName || channelEntity.Name} in Unified Inbox.${actorNote}`;
        for (const settingEntity of targets) {
            settingEntity.ApplicationID = null;
            settingEntity.Name = settingName;
            settingEntity.Value = enabled ? 'true' : 'false';
            settingEntity.Comments = comments;
            const saved = await settingEntity.Save();
            if (!saved) {
                throw new Error(
                    `Failed to update organization setting '${settingName}' for inbox channel type ${channelTypeId}: ${
                        settingEntity.LatestResult?.CompleteMessage ?? 'unknown error'
                    }`
                );
            }
        }
        return {
            ChannelTypeId: channelEntity.ID,
            Name: channelEntity.Name,
            DisplayName: channelEntity.DisplayName || channelEntity.Name,
            DriverClass: channelEntity.DriverClass,
            IsActive: Boolean(channelEntity.IsActive) && enabled,
        };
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

        const tokenPayloadMap = new Map<string, string>();
        if (input.ExtraSecretFields) {
            for (const [key, value] of Object.entries(input.ExtraSecretFields)) {
                if (
                    !FORBIDDEN_PROTOTYPE_KEYS.has(key) &&
                    !RESERVED_TOKEN_ENVELOPE_KEYS.has(key) &&
                    typeof value === 'string'
                ) {
                    tokenPayloadMap.set(key, value);
                }
            }
        }
        tokenPayloadMap.set('access_token', input.AccessToken);
        tokenPayloadMap.set('token_type', input.TokenType);
        tokenPayloadMap.set('scope', input.GrantedScopes);
        if (input.RefreshToken) {
            tokenPayloadMap.set('refresh_token', input.RefreshToken);
        }
        if (input.ExpiresAt) {
            tokenPayloadMap.set('expires_at', input.ExpiresAt.toISOString());
        }
        const serializedPayload = JSON.stringify(Object.fromEntries(tokenPayloadMap));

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
            if (initial.isExisting || !IsUniqueViolation(initial.entity.LatestResult)) {
                const msg = initial.entity.LatestResult?.CompleteMessage ?? 'unknown error';
                throw new Error(`Failed to save MJ: User Connected Account Tokens: ${msg}`);
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (initial.isExisting || !IsUniqueConstraintError(msg)) {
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
        optionsOrProvider:
            | string
            | { TypeId?: string | null; AccountId?: string | null; ProviderName?: string }
    ): Promise<Array<{ AccessToken?: string | null; RefreshToken?: string | null }>> {
        if (!userId?.trim()) {
            return [];
        }
        const systemUser = await this.resolveSystemUser();
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const opts =
            typeof optionsOrProvider === 'string' ? { ProviderName: optionsOrProvider } : optionsOrProvider;

        const filters = [`UserID='${EscapeSQLString(userId)}'`];
        if (opts.AccountId) {
            if (!IsValidUUID(opts.AccountId)) {
                return [];
            }
            filters.push(`ID='${EscapeSQLString(opts.AccountId)}'`);
        }
        if (opts.TypeId) {
            if (!IsValidUUID(opts.TypeId)) {
                return [];
            }
            filters.push(`TypeID='${EscapeSQLString(opts.TypeId)}'`);
        } else if (!opts.AccountId && opts.ProviderName) {
            const resolvedType = await this.ResolveAccountType(opts.ProviderName);
            if (resolvedType) {
                filters.push(`TypeID='${EscapeSQLString(resolvedType.ID)}'`);
            } else {
                filters.push(`Type='${EscapeSQLString(opts.ProviderName)}'`);
            }
        }

        const acctRes = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: filters.join(' AND '),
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
            if (opts.TypeId && !UUIDsEqual(account.TypeID, opts.TypeId)) {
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

    private async purgeAccountBindings(rv: RunView, systemUser: UserInfo, accountId: string): Promise<number> {
        const bindingLookup = await rv.RunView<MJUserConnectedAccountBindingEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
                ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(accountId)}'`,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!bindingLookup.Success) {
            throw new Error(`Failed to query connected account bindings for purge: ${bindingLookup.ErrorMessage}`);
        }
        let purged = 0;
        for (const binding of bindingLookup.Results) {
            const deleted = await binding.Delete();
            if (!deleted) {
                throw new Error(
                    `Failed to delete binding ${binding.ID}: ${binding.LatestResult?.CompleteMessage ?? 'unknown error'}`
                );
            }
            purged++;
        }
        return purged;
    }

    private resolveMetadataProvider(systemUser: UserInfo): IMetadataProvider {
        return (
            this.provider ??
            (systemUser.OwningProvider as IMetadataProvider | undefined) ??
            Metadata.Provider // global-provider-ok: server-side OAuth store fallback when no explicit provider is injected
        );
    }

    public GetAuthorizationMetadata(): ConnectedAccountAuthorizationMetadata | null {
        return (
            this.provider ??
            Metadata.Provider // global-provider-ok: server-side OAuth store authorization metadata lookup when no explicit provider is injected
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
