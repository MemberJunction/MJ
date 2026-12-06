import {
    type IMetadataProvider,
    LogError,
    Metadata,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    type ConnectedAccountAuthFlow,
    type ConnectedAccountFieldSchema,
    type ConnectedAccountOAuthConfig,
    type ConnectedAccountTypeCategory,
    type ConnectedAccountTypeStatus,
    FORBIDDEN_PROTOTYPE_KEYS,
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    MJUserConnectedAccountTypeEntity,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { ConnectedAccountOAuthError } from './UserConnectedAccountOAuthHelpers.js';

/** Metadata-driven connected account type record loaded from `MJ: User Connected Account Types`. */
export interface ConnectedAccountTypeDescriptor {
    readonly ID: string;
    readonly Name: string;
    readonly Code: string;
    readonly Category: ConnectedAccountTypeCategory;
    readonly Description: string | null;
    readonly IconClass: string | null;
    readonly LogoURL: string | null;
    readonly AuthFlow: ConnectedAccountAuthFlow;
    readonly OAuthConfig: ConnectedAccountOAuthConfig | null;
    readonly FieldSchema: ConnectedAccountFieldSchema | null;
    readonly OrgAppCredentialID: string | null;
    readonly DriverClass: string | null;
    readonly IsEnabledForOrg: boolean;
    readonly AllowMultiplePerUser: boolean;
    readonly Status: ConnectedAccountTypeStatus;
}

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
    readonly TypeId: string;
    readonly TypeName: string;
    readonly TypeCode: string;
    readonly AllowMultiplePerUser: boolean;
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

/** Data persistence seam so unit tests can exercise connected account flows without a live database. */
export interface IUserConnectedAccountOAuthStore {
    ListAccountTypes(): Promise<ConnectedAccountTypeDescriptor[]>;
    ResolveAccountType(codeOrNameOrId: string): Promise<ConnectedAccountTypeDescriptor | null>;
    ResolveCredentialAppConfig(
        accountType: ConnectedAccountTypeDescriptor
    ): Promise<{ ClientId?: string; ClientSecret?: string; TenantId?: string } | null>;
    UpsertConnectedAccountAndToken(
        input: PersistedConnectedAccountTokenInput
    ): Promise<{ ConnectedAccountId: string }>;
    DisconnectUserAccount(
        userId: string,
        options: { TypeId?: string | null; AccountId?: string | null }
    ): Promise<{ DisconnectedCount: number; PurgedTokenCount: number }>;
    SetTypeEnabledForOrg?(typeId: string, enabled: boolean): Promise<boolean>;
}

/** CredentialEngine audit subsystem name for per-user OAuth app credential lookups. */
const CREDENTIAL_SUBSYSTEM = 'UserConnectedAccountOAuth';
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

/** Common human aliases mapped to canonical `UserConnectedAccountType.Code` values. */
const LEGACY_CODE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
    m365: 'microsoft365',
    microsoft: 'microsoft365',
    microsoft365: 'microsoft365',
    microsoftgraph: 'microsoft365',
    msgraph: 'microsoft365',
    gmail: 'google',
    google: 'google',
    slack: 'slack',
    zoom: 'zoom',
});

/** Normalizes any user/route code or provider name into a lowercase compact token for matching. */
export function NormalizeTypeLookupKey(raw: string | null | undefined): string {
    const compact = (raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
    return LEGACY_CODE_ALIASES[compact] ?? compact;
}

/** Maps a generated `MJUserConnectedAccountTypeEntity` row to a typed descriptor. */
export function MapAccountTypeEntityToDescriptor(
    entity: MJUserConnectedAccountTypeEntity
): ConnectedAccountTypeDescriptor {
    return {
        ID: entity.ID,
        Name: entity.Name,
        Code: entity.Code,
        Category: entity.Category,
        Description: entity.Description ?? null,
        IconClass: entity.IconClass ?? null,
        LogoURL: entity.LogoURL ?? null,
        AuthFlow: entity.AuthFlow,
        OAuthConfig: entity.OAuthConfigJSON
            ? SafeJSONParse<ConnectedAccountOAuthConfig>(entity.OAuthConfigJSON) ?? null
            : null,
        FieldSchema: entity.FieldSchemaJSON
            ? SafeJSONParse<ConnectedAccountFieldSchema>(entity.FieldSchemaJSON) ?? null
            : null,
        OrgAppCredentialID: entity.OrgAppCredentialID ?? null,
        DriverClass: entity.DriverClass ?? null,
        IsEnabledForOrg: Boolean(entity.IsEnabledForOrg),
        AllowMultiplePerUser: Boolean(entity.AllowMultiplePerUser),
        Status: entity.Status,
    };
}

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
        accountType: ConnectedAccountTypeDescriptor
    ): Promise<{ ClientId?: string; ClientSecret?: string; TenantId?: string } | null> {
        const systemUser = await this.resolveSystemUser();
        try {
            await CredentialEngine.Instance.Config(false, systemUser, this.provider);
        } catch (error) {
            LogError(
                `[UserConnectedAccountOAuthStore] CredentialEngine.Config failed for ${accountType.Code}: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            return null;
        }

        if (accountType.OrgAppCredentialID) {
            const byId = await this.extractOAuthValuesFromCredential('', systemUser, accountType.OrgAppCredentialID);
            if (byId) {
                return byId;
            }
        }

        const candidateNames = accountType.OAuthConfig?.credentialNames ?? [];
        for (const credName of candidateNames) {
            const byName = await this.extractOAuthValuesFromCredential(credName, systemUser);
            if (byName) {
                return byName;
            }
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

        const account = await this.findOrCreateAccountRecord(rv, md, systemUser, input);
        const wasSaved = account.IsSaved;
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
        account.TypeID = input.TypeId;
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

        const acctSaved = await account.Save();
        if (!acctSaved) {
            throw new Error(
                `Failed to save MJ: User Connected Accounts: ${account.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }

        // H4: If external identity changed on a single-account type, purge any bindings from the old identity.
        if (identityChanged) {
            await this.purgeAccountBindings(rv, systemUser, account.ID);
        }

        // M1: Compensate fail-closed if encrypted token vault save fails so account never shows Connected with stale/missing token.
        try {
            await this.upsertEncryptedTokenRecord(rv, md, systemUser, account.ID, input, now);
        } catch (tokenErr) {
            try {
                if (!wasSaved) {
                    await account.Delete();
                } else {
                    account.Status = previousStatus === 'Disconnected' ? 'Disconnected' : 'Error';
                    account.LastError = 'Encrypted credential vault save failed; please reconnect.';
                    await account.Save();
                }
            } catch (rollbackErr) {
                LogError(
                    `[UserConnectedAccountOAuthStore] Rollback after token save failure failed for account ${account.ID}: ${
                        rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
                    }`
                );
            }
            throw tokenErr;
        }

        return { ConnectedAccountId: account.ID };
    }

    public async DisconnectUserAccount(
        userId: string,
        options: { TypeId?: string | null; AccountId?: string | null }
    ): Promise<{ DisconnectedCount: number; PurgedTokenCount: number }> {
        const systemUser = await this.resolveSystemUser();
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const filters = [`UserID='${EscapeSQLString(userId)}'`];
        if (options.AccountId) {
            if (!IsValidUUID(options.AccountId)) {
                throw new ConnectedAccountOAuthError(400, 'invalid_request', 'AccountId must be a valid UUID.');
            }
            filters.push(`ID='${EscapeSQLString(options.AccountId)}'`);
        }
        if (options.TypeId) {
            filters.push(`TypeID='${EscapeSQLString(options.TypeId)}'`);
        }
        if (filters.length < 2) {
            throw new ConnectedAccountOAuthError(
                400,
                'invalid_request',
                'Either TypeId or AccountId is required to disconnect a connected account.'
            );
        }

        const lookup = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: filters.join(' AND '),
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
            purgedTokenCount += await this.purgeAccountTokens(rv, systemUser, account.ID);
            await this.purgeAccountBindings(rv, systemUser, account.ID);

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

    private async findOrCreateAccountRecord(
        rv: RunView,
        md: IMetadataProvider,
        systemUser: UserInfo,
        input: PersistedConnectedAccountTokenInput
    ): Promise<MJUserConnectedAccountEntity> {
        const safeUserId = EscapeSQLString(input.UserId);
        const safeTypeId = EscapeSQLString(input.TypeId);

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
            return md.GetEntityObject<MJUserConnectedAccountEntity>(USER_CONNECTED_ACCOUNT_ENTITY_NAME, systemUser);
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
        if (existingAcct.Results.length > 0) {
            return existingAcct.Results[0];
        }
        return md.GetEntityObject<MJUserConnectedAccountEntity>(USER_CONNECTED_ACCOUNT_ENTITY_NAME, systemUser);
    }

    private async upsertEncryptedTokenRecord(
        rv: RunView,
        md: IMetadataProvider,
        systemUser: UserInfo,
        accountId: string,
        input: PersistedConnectedAccountTokenInput,
        now: Date
    ): Promise<void> {
        const existingToken = await rv.RunView<MJUserConnectedAccountTokenEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(accountId)}'`,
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

        const tokenPayload = Object.create(null) as Record<string, string>;
        if (input.ExtraSecretFields) {
            for (const [key, value] of Object.entries(input.ExtraSecretFields)) {
                if (
                    !FORBIDDEN_PROTOTYPE_KEYS.has(key) &&
                    !RESERVED_TOKEN_ENVELOPE_KEYS.has(key) &&
                    typeof value === 'string'
                ) {
                    tokenPayload[key] = value;
                }
            }
        }
        tokenPayload['access_token'] = input.AccessToken;
        tokenPayload['token_type'] = input.TokenType;
        tokenPayload['scope'] = input.GrantedScopes;
        if (input.RefreshToken) {
            tokenPayload['refresh_token'] = input.RefreshToken;
        }
        if (input.ExpiresAt) {
            tokenPayload['expires_at'] = input.ExpiresAt.toISOString();
        }

        tokenRow.UserConnectedAccountID = accountId;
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
    }

    private async purgeAccountTokens(rv: RunView, systemUser: UserInfo, accountId: string): Promise<number> {
        const tokenLookup = await rv.RunView<MJUserConnectedAccountTokenEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(accountId)}'`,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!tokenLookup.Success) {
            throw new Error(`Failed to query connected account tokens for purge: ${tokenLookup.ErrorMessage}`);
        }
        let purged = 0;
        for (const tokenRow of tokenLookup.Results) {
            const deleted = await tokenRow.Delete();
            if (!deleted) {
                throw new Error(
                    `Failed to delete token row ${tokenRow.ID}: ${tokenRow.LatestResult?.CompleteMessage ?? 'unknown error'}`
                );
            }
            purged++;
        }
        return purged;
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

    private async extractOAuthValuesFromCredential(
        credName: string,
        systemUser: UserInfo,
        credentialId?: string
    ): Promise<{ ClientId: string; ClientSecret: string; TenantId?: string } | null> {
        try {
            const resolved = await CredentialEngine.Instance.getCredential(credName, {
                credentialId,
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
        } catch (error) {
            if (credentialId) {
                LogError(
                    `[UserConnectedAccountOAuthStore] Failed to load explicit OrgAppCredentialID ${credentialId}: ${
                        error instanceof Error ? error.message : String(error)
                    }`
                );
            }
        }
        return null;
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
