import {
    ImpersonationEntityPolicy,
    IsAnonymousPrincipal,
    LogError,
    LogStatus,
    type UserInfo,
} from '@memberjunction/core';
import { RedactOAuthSecrets } from '@memberjunction/core-actions';
import {
    CanUserManageOrganizationConnectors,
    CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION,
    type ConnectedAccountAuthorizationMetadata,
} from '@memberjunction/core-entities';
import type { ConnectedAccountRevocationToken } from '@memberjunction/core-entities-server';
import type {
    ConnectedAccountTypeDescriptor,
    ConnectSecretAccountResult,
    DisconnectAccountResult,
} from './connectedAccountCatalog.js';
import {
    ConnectedAccountOAuthError,
    IsSecretFlow,
    ResolveRequestedSecretScopes,
    ValidateSecretAccountFields,
} from './UserConnectedAccountOAuthHelpers.js';
import {
    DefaultUserConnectedAccountOAuthStore,
    type IUserConnectedAccountOAuthStore,
} from './UserConnectedAccountOAuthStore.js';

/** Maximum character length matching SQL column `UserConnectedAccount.Label nvarchar(100)`. */
const MAX_ACCOUNT_LABEL_LENGTH = 100;

/**
 * Enforces an authenticated, non-anonymous, non-impersonated caller (checking both
 * `UserInfo.ImpersonationContext` and ALS via `ImpersonationEntityPolicy`) before any
 * connected-account mutation or upstream OAuth token revocation can execute.
 */
function assertNonImpersonatedConnectedAccountUser(
    user: UserInfo | null | undefined,
    actionDescription: string
): void {
    if (!user?.ID?.trim() || IsAnonymousPrincipal(user)) {
        throw new ConnectedAccountOAuthError(
            401,
            'unauthorized',
            `Authenticated user context is required to ${actionDescription}.`
        );
    }
    if (Boolean(user.ImpersonationContext) || ImpersonationEntityPolicy.Instance.IsImpersonated(user)) {
        throw new ConnectedAccountOAuthError(
            403,
            'forbidden',
            `Impersonated sessions cannot ${actionDescription}.`
        );
    }
}

/**
 * Validates `FieldSchemaJSON` credentials, enforces organization policy, and persists encrypted
 * API keys / personal access tokens into `MJ: User Connected Accounts` + token vault.
 */
export async function ExecuteConnectSecretAccountFlow(params: {
    Store: IUserConnectedAccountOAuthStore;
    RawTypeCode: string;
    User: UserInfo;
    Fields: Readonly<Record<string, string>>;
    Label?: string | null;
    AccountId?: string | null;
    GrantedScopes?: string | null;
}): Promise<ConnectSecretAccountResult> {
    const { Store, RawTypeCode, User, Fields, Label, AccountId, GrantedScopes } = params;
    assertNonImpersonatedConnectedAccountUser(User, 'connect an account');
    const accountType = await Store.ResolveAccountType(RawTypeCode);
    if (!accountType || accountType.Status !== 'Active' || !accountType.IsEnabledForOrg) {
        throw new ConnectedAccountOAuthError(
            403,
            'provider_unavailable',
            `Connected account type '${RawTypeCode}' is not enabled for this organization.`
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

    const validated = ValidateSecretAccountFields(accountType.Name, schema, Fields ?? {});
    const label = Label?.trim().slice(0, MAX_ACCOUNT_LABEL_LENGTH) || null;
    const grantedScopes = ResolveRequestedSecretScopes(schema, GrantedScopes);

    if (typeof Store.ValidateConnectPolicy === 'function') {
        const policy = await Store.ValidateConnectPolicy({
            Provider: accountType.Name,
            AccountType: accountType,
            Phase: 'complete',
            ExternalEmail: validated.Profile.ExternalEmail,
            TenantId: validated.Profile.TenantId,
        });
        if (!policy.Allowed) {
            throw new ConnectedAccountOAuthError(
                403,
                policy.ErrorCode ?? 'domain_not_allowed',
                policy.ErrorMessage ?? 'Connected account is not allowed by organization policy.'
            );
        }
    }

    const saved = await Store.UpsertConnectedAccountAndToken({
        UserId: User.ID,
        TypeId: accountType.ID,
        TypeName: accountType.Name,
        TypeCode: accountType.Code,
        AllowMultiplePerUser: accountType.AllowMultiplePerUser,
        AccountId: AccountId?.trim() || null,
        Label: label,
        Profile: validated.Profile,
        GrantedScopes: grantedScopes,
        AccessToken: validated.PrimarySecret,
        RefreshToken: null,
        TokenType: schema.tokenType?.trim() || 'Bearer',
        ExpiresAt: null,
        ExtraSecretFields: validated.SecretPayload,
        IsSyntheticExternalId: !validated.HasVerifiedExternalIdentity,
    });

    LogStatus(
        `[UserConnectedAccountOAuth] Connected ${accountType.Name} (${accountType.AuthFlow}) account (${saved.ConnectedAccountId}) for user ${User.ID}`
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

/**
 * Disconnects the authenticated user's connected account(s) of the specified type, performs
 * best-effort upstream token revocation, and purges local tokens + bindings.
 */
export async function ExecuteDisconnectConnectedAccountFlow(params: {
    Store: IUserConnectedAccountOAuthStore;
    RawTypeCode: string;
    User: UserInfo;
    AccountId?: string | null;
    RevokeTokensBestEffort: (
        typeCode: string,
        tokens: ReadonlyArray<ConnectedAccountRevocationToken>
    ) => Promise<void>;
}): Promise<DisconnectAccountResult> {
    const { Store, RawTypeCode, User, RevokeTokensBestEffort } = params;
    assertNonImpersonatedConnectedAccountUser(User, 'disconnect an account');
    const accountType: ConnectedAccountTypeDescriptor | null = await Store.ResolveAccountType(RawTypeCode);
    if (!accountType) {
        throw new ConnectedAccountOAuthError(
            400,
            'unsupported_type',
            `Unsupported connected account type '${RawTypeCode}'.`
        );
    }
    const accountId = params.AccountId?.trim() || null;

    if (Store instanceof DefaultUserConnectedAccountOAuthStore) {
        const unified = await Store.DisconnectUserAccount(User.ID, {
            TypeId: accountType.ID,
            TypeName: accountType.Name,
            AccountId: accountId,
            ActingUser: User,
            RevokeAtProvider: async ({ Tokens }) => {
                await RevokeTokensBestEffort(accountType.Code, Tokens);
            },
        });
        return {
            Success: true,
            TypeId: accountType.ID,
            TypeName: accountType.Name,
            Provider: accountType.Name,
            TypeCode: accountType.Code,
            DisconnectedCount: unified.DisconnectedCount,
            PurgedTokenCount: unified.PurgedTokenCount,
        };
    }

    if (typeof Store.ListUserTokensForRevocation === 'function') {
        let storedTokens: Array<{ AccessToken?: string | null; RefreshToken?: string | null }> = [];
        try {
            storedTokens = accountId
                ? await Store.ListUserTokensForRevocation(User.ID, {
                      TypeId: accountType.ID,
                      AccountId: accountId,
                      ProviderName: accountType.Name,
                  })
                : await Store.ListUserTokensForRevocation(User.ID, accountType.Name);
        } catch (error) {
            LogError(
                `[UserConnectedAccountOAuth] Failed to list tokens for best-effort revocation (${accountType.Name}): ${RedactOAuthSecrets(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
        }
        if (storedTokens.length > 0) {
            await RevokeTokensBestEffort(accountType.Code, storedTokens);
        }
    }

    const result = await Store.DisconnectUserAccount(User.ID, {
        TypeId: accountType.ID,
        TypeName: accountType.Name,
        AccountId: accountId,
        ActingUser: User,
    });
    return {
        Success: true,
        TypeId: accountType.ID,
        TypeName: accountType.Name,
        Provider: accountType.Name,
        TypeCode: accountType.Code,
        DisconnectedCount: result.DisconnectedCount,
        PurgedTokenCount: result.PurgedTokenCount,
    };
}

/**
 * Enables or disables a connected account type organization-wide when `User` is an organization
 * `Owner` (or `System`) OR holds the active `Connected Accounts: Manage Organization Connectors` authorization.
 */
export async function ExecuteSetTypeEnabledForOrgFlow(params: {
    Store: IUserConnectedAccountOAuthStore;
    RawTypeCode: string;
    User: UserInfo;
    Enabled: boolean;
    AuthorizationMetadata?: ConnectedAccountAuthorizationMetadata | null;
}): Promise<{ TypeId: string; Name: string; Code: string; IsEnabledForOrg: boolean }> {
    const { Store, RawTypeCode, User, Enabled } = params;
    assertNonImpersonatedConnectedAccountUser(User, 'modify organization connected account settings');
    const authMetadata =
        params.AuthorizationMetadata !== undefined
            ? params.AuthorizationMetadata
            : Store.GetAuthorizationMetadata?.() ?? null;
    if (!CanUserManageOrganizationConnectors(User, authMetadata)) {
        throw new ConnectedAccountOAuthError(
            403,
            'forbidden',
            `Only organization Owners or holders of the "${CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION}" authorization may enable or disable connected account types.`
        );
    }
    const accountType = await Store.ResolveAccountType(RawTypeCode);
    if (!accountType) {
        throw new ConnectedAccountOAuthError(
            404,
            'unsupported_type',
            `Unsupported connected account type '${RawTypeCode}'.`
        );
    }
    if (typeof Store.SetTypeEnabledForOrg !== 'function') {
        throw new ConnectedAccountOAuthError(
            501,
            'not_supported',
            'Updating organization enablement is not supported by this OAuth store.'
        );
    }
    const savedEnabled = await Store.SetTypeEnabledForOrg(accountType.ID, Enabled);
    return {
        TypeId: accountType.ID,
        Name: accountType.Name,
        Code: accountType.Code,
        IsEnabledForOrg: savedEnabled,
    };
}

/** Result returned by {@link ExecuteSetInboxChannelTypeEnabledForOrgFlow}. */
export interface SetInboxChannelTypeEnabledForOrgResult {
    readonly TypeId: string;
    readonly TypeCode: string;
    readonly ChannelTypeId: string;
    readonly Name: string;
    readonly DisplayName: string;
    readonly DriverClass: string;
    readonly IsActive: boolean;
}

/**
 * Enables or disables a linked Unified Inbox channel type (e.g., Google Chat under Google Workspace)
 * organization-wide when `User` is an organization `Owner` (or `System`) OR holds the active
 * `Connected Accounts: Manage Organization Connectors` authorization.
 */
export async function ExecuteSetInboxChannelTypeEnabledForOrgFlow(params: {
    Store: IUserConnectedAccountOAuthStore;
    RawTypeCode: string;
    ChannelTypeId: string;
    User: UserInfo;
    Enabled: boolean;
    AuthorizationMetadata?: ConnectedAccountAuthorizationMetadata | null;
}): Promise<SetInboxChannelTypeEnabledForOrgResult> {
    const { Store, RawTypeCode, ChannelTypeId, User, Enabled } = params;
    assertNonImpersonatedConnectedAccountUser(User, 'modify organization Inbox channel settings');
    const authMetadata =
        params.AuthorizationMetadata !== undefined
            ? params.AuthorizationMetadata
            : Store.GetAuthorizationMetadata?.() ?? null;
    if (!CanUserManageOrganizationConnectors(User, authMetadata)) {
        throw new ConnectedAccountOAuthError(
            403,
            'forbidden',
            `Only organization Owners or holders of the "${CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION}" authorization may enable or disable organization Inbox channels.`
        );
    }
    const accountType = await Store.ResolveAccountType(RawTypeCode);
    if (!accountType) {
        throw new ConnectedAccountOAuthError(
            404,
            'unsupported_type',
            `Unsupported connected account type '${RawTypeCode}'.`
        );
    }
    if (typeof Store.SetInboxChannelTypeEnabledForOrg !== 'function') {
        throw new ConnectedAccountOAuthError(
            501,
            'not_supported',
            'Updating organization Inbox channel enablement is not supported by this OAuth store.'
        );
    }
    const saved = await Store.SetInboxChannelTypeEnabledForOrg(accountType.ID, ChannelTypeId, Enabled, User.ID);
    LogStatus(
        `[UserConnectedAccountOAuth] User ${User.ID} ${Enabled ? 'enabled' : 'disabled'} opt-in Inbox channel '${saved.DisplayName}' (${saved.DriverClass}, ID=${saved.ChannelTypeId}) for organization.`
    );
    return {
        TypeId: accountType.ID,
        TypeCode: accountType.Code,
        ChannelTypeId: saved.ChannelTypeId,
        Name: saved.Name,
        DisplayName: saved.DisplayName,
        DriverClass: saved.DriverClass,
        IsActive: saved.IsActive,
    };
}
