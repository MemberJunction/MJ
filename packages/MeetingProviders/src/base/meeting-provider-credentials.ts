import { type IMetadataProvider, RunView, type UserInfo, WellKnownUserSource } from '@memberjunction/core';
import {
    EvaluateConnectedAccountAccess,
    type MJMeetingProviderAccountEntity,
    type MJMeetingProviderEntity,
    type MJUserConnectedAccountEntity,
    type MJUserConnectedAccountTokenEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { MEETING_PROVIDER_ACCOUNT_ENTITY_NAME } from '../engine/meeting-provider-engine.js';

/**
 * Non-logged server-only OAuth token payload decrypted from
 * `MJ: User Connected Account Tokens.EncryptedTokenJSON`.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface StoredUserOAuthTokenPayload {
    access_token?: string;
    accessToken?: string;
    refresh_token?: string;
    refreshToken?: string;
    token_type?: string;
    tokenType?: string;
    expires_at?: string;
    expiresAt?: string;
    scope?: string;
    tenant_id?: string;
    tenantId?: string;
}

export type ResolvedCredentialMode = 'UserOAuth' | 'OrgCredential' | 'Native';

/**
 * Resolved credential bundle passed from `BaseTranscriptSource` / `BaseMeetingProvider` to concrete drivers.
 *
 * Security contract:
 * - `Mode === 'UserOAuth'` means tokens came from `contextUser`'s own `Connected` account in
 *   `MJ: User Connected Accounts` + `MJ: User Connected Account Tokens`.
 * - `Mode === 'OrgCredential'` means credentials came from an active `MJ: Meeting Provider Accounts`
 *   row (explicit or default) or legacy `MeetingProvider.OrgCredentialID` via `CredentialEngine`,
 *   which REQUIRES base-class host/attendee authorization BEFORE any transcript or recording access.
 */
export interface ResolvedMeetingCredential {
    Mode: ResolvedCredentialMode;
    Provider: MJMeetingProviderEntity;
    /** Active `MJ: Meeting Provider Accounts` row when resolved via an account (explicit or default). */
    ProviderAccount?: MJMeetingProviderAccountEntity;
    ConnectedAccount?: MJUserConnectedAccountEntity;
    UserAccessToken?: string;
    UserTokenPayload?: StoredUserOAuthTokenPayload;
    OrgCredentialValues?: Readonly<Record<string, string>>;
    /**
     * Server-verified external email addresses (e.g. OAuth `ExternalEmail` / UPN from
     * `MJ: User Connected Accounts`, non-user-editable) associated with `contextUser` for this provider.
     */
    VerifiedExternalEmails?: readonly string[];
    /**
     * Server-verified external account IDs (e.g. Azure AD OID, Google sub, Zoom user ID from
     * `MJ: User Connected Accounts`, non-user-editable) associated with `contextUser` for this provider.
     */
    VerifiedExternalAccountIDs?: readonly string[];
}

/** Optional binding, scope, account, and provider context when resolving meeting credentials. */
export interface MeetingCredentialResolveOptions {
    AgentId?: string | null;
    ApplicationId?: string | null;
    RequiredScopes?: readonly string[];
    RequireExplicitBinding?: boolean;
    /** Optional explicit `MJ: Meeting Provider Accounts.ID` overriding the provider's default account. */
    MeetingProviderAccountID?: string | null;
    Provider?: IMetadataProvider;
}

/**
 * Seam for resolving per-user OAuth tokens (preferred) and org-wide credentials (fallback)
 * for a {@link MJMeetingProviderEntity}. Injectable for unit testing.
 */
export interface IMeetingCredentialResolver {
    ResolveForProvider(
        provider: MJMeetingProviderEntity,
        contextUser: UserInfo,
        options?: MeetingCredentialResolveOptions
    ): Promise<ResolvedMeetingCredential | null>;
}

/** Upper bound on connected accounts checked per user+type lookup. */
const MAX_MEETING_CONNECTED_ACCOUNTS = 25;
/** Upper bound on active provider accounts inspected when selecting a default org account. */
const MAX_MEETING_PROVIDER_ACCOUNTS = 50;

function extractAccessToken(payload: StoredUserOAuthTokenPayload | null): string | null {
    if (!payload) {
        return null;
    }
    const candidate = (payload.access_token ?? payload.accessToken ?? '').trim();
    return candidate.length > 0 ? candidate : null;
}

function isTokenExpired(
    account: MJUserConnectedAccountEntity,
    payload: StoredUserOAuthTokenPayload | null,
    nowMs: number = Date.now()
): boolean {
    if (account.ExpiresAt instanceof Date && Number.isFinite(account.ExpiresAt.getTime())) {
        return account.ExpiresAt.getTime() <= nowMs;
    }
    const payloadExpiry = payload?.expires_at ?? payload?.expiresAt;
    if (typeof payloadExpiry === 'string' && payloadExpiry.trim().length > 0) {
        const parsedMs = Date.parse(payloadExpiry);
        if (Number.isFinite(parsedMs)) {
            return parsedMs <= nowMs;
        }
    }
    return false;
}

type UserOAuthResolutionOutcome =
    | { Status: 'resolved'; Credential: ResolvedMeetingCredential }
    | { Status: 'denied' }
    | { Status: 'no_account' };

/**
 * Default credential resolver for `BaseTranscriptSource` and `BaseMeetingProvider`.
 *
 * Strict 4-tier credential resolution precedence:
 * 1. **Per-user OAuth FIRST:** Queries `MJ: User Connected Accounts` for `contextUser.ID` +
 *    `provider.ConnectedAccountProvider`. If the user has a non-`Disconnected` account that is
 *    denied, revoked, errored, or expired, fails closed (`null`) without escalating to org credentials.
 * 2. **Explicit `MeetingProviderAccountID` SECOND:** When `options.MeetingProviderAccountID` is
 *    supplied, loads that active `MJ: Meeting Provider Accounts` row, verifies it belongs to
 *    `provider.ID`, and resolves its `CredentialID` via `CredentialEngine` (fails closed if invalid
 *    or inactive).
 * 3. **Default active `MJ: Meeting Provider Accounts` row THIRD:** Resolves the active `IsDefault = 1`
 *    account for `provider.ID` and loads its `CredentialID` via `CredentialEngine`.
 * 4. **Legacy `MeetingProvider.OrgCredentialID` FOURTH:** Falls back to `provider.OrgCredentialID`
 *    for backward compatibility with pre-account configurations.
 */
export class DefaultMeetingCredentialResolver implements IMeetingCredentialResolver {
    private readonly subsystem: string;

    constructor(subsystem: string = 'MeetingTranscriptSource') {
        this.subsystem = subsystem;
    }

    public async ResolveForProvider(
        provider: MJMeetingProviderEntity,
        contextUser: UserInfo,
        options?: MeetingCredentialResolveOptions
    ): Promise<ResolvedMeetingCredential | null> {
        const systemUser =
            (options?.Provider ? await WellKnownUserSource.Instance.GetSystemUser(options.Provider) : null) ??
            UserCache.Instance.GetSystemUser();
        if (!systemUser) {
            throw new Error(
                'Cannot resolve meeting provider credentials because System user is unavailable in UserCache.'
            );
        }

        // 1. Per-user OAuth connection FIRST
        const userOutcome = await this.tryResolveUserOAuth(provider, contextUser, systemUser, options);
        if (userOutcome.Status === 'resolved') {
            return userOutcome.Credential;
        }
        if (userOutcome.Status === 'denied') {
            // Denied, revoked, errored, or expired user account MUST NOT silently escalate to OrgCredential.
            return null;
        }

        // 2. Explicit MeetingProviderAccountID SECOND (fail closed if explicitly requested account is invalid/inactive)
        const explicitAccountId = options?.MeetingProviderAccountID?.trim() || null;
        if (explicitAccountId) {
            return this.tryResolveExplicitProviderAccount(
                provider,
                explicitAccountId,
                systemUser,
                options?.Provider
            );
        }

        // 3. Default active MJ: Meeting Provider Accounts row THIRD
        const defaultAccountCred = await this.tryResolveDefaultProviderAccount(
            provider,
            systemUser,
            options?.Provider
        );
        if (defaultAccountCred) {
            return defaultAccountCred;
        }

        // 4. Legacy MeetingProvider.OrgCredentialID FOURTH
        return this.tryResolveOrgCredentialById(
            provider,
            provider.OrgCredentialID,
            undefined,
            systemUser,
            options?.Provider
        );
    }

    private async tryResolveUserOAuth(
        provider: MJMeetingProviderEntity,
        contextUser: UserInfo,
        systemUser: UserInfo,
        options?: MeetingCredentialResolveOptions
    ): Promise<UserOAuthResolutionOutcome> {
        const connectedProvider = provider.ConnectedAccountProvider;
        if (!connectedProvider || !contextUser.ID?.trim()) {
            return { Status: 'no_account' };
        }

        const rv = options?.Provider ? RunView.FromMetadataProvider(options.Provider) : new RunView();
        const accountFilter = `UserID = '${EscapeSQLString(contextUser.ID)}' AND Type = '${EscapeSQLString(connectedProvider)}' AND Status <> 'Disconnected'`;
        const accountResult = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: accountFilter,
                MaxRows: MAX_MEETING_CONNECTED_ACCOUNTS,
                ResultType: 'entity_object',
            },
            systemUser
        );

        if (!accountResult.Success) {
            return { Status: 'denied' };
        }
        const candidateAccounts = accountResult.Results.filter((acct) => acct.Status !== 'Disconnected');
        if (candidateAccounts.length === 0) {
            return { Status: 'no_account' };
        }

        let anyAccessDenied = false;

        for (const account of candidateAccounts) {
            if (account.Status !== 'Connected') {
                anyAccessDenied = true;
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
                MetadataProvider: options?.Provider,
            });
            if (!access.Allowed) {
                anyAccessDenied = true;
                continue;
            }

            const tokenResult = await rv.RunView<MJUserConnectedAccountTokenEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                    ExtraFilter: `UserConnectedAccountID = '${EscapeSQLString(account.ID)}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );

            if (!tokenResult.Success || tokenResult.Results.length === 0) {
                anyAccessDenied = true;
                continue;
            }

            const tokenRow = tokenResult.Results[0];
            const parsedPayload = SafeJSONParse<StoredUserOAuthTokenPayload>(tokenRow.EncryptedTokenJSON);
            const accessToken = extractAccessToken(parsedPayload);
            if (!accessToken || isTokenExpired(account, parsedPayload)) {
                anyAccessDenied = true;
                continue;
            }

            const verifiedExternalEmails: string[] = [];
            const verifiedExternalAccountIds: string[] = [];
            const externalEmail = account.ExternalEmail?.trim();
            if (externalEmail && externalEmail.includes('@')) {
                verifiedExternalEmails.push(externalEmail);
            }
            const externalAccountId = account.ExternalAccountID?.trim();
            if (externalAccountId) {
                verifiedExternalAccountIds.push(externalAccountId);
            }

            return {
                Status: 'resolved',
                Credential: {
                    Mode: 'UserOAuth',
                    Provider: provider,
                    ConnectedAccount: account,
                    UserAccessToken: accessToken,
                    UserTokenPayload: parsedPayload ?? undefined,
                    ...(verifiedExternalEmails.length > 0 ? { VerifiedExternalEmails: verifiedExternalEmails } : {}),
                    ...(verifiedExternalAccountIds.length > 0
                        ? { VerifiedExternalAccountIDs: verifiedExternalAccountIds }
                        : {}),
                },
            };
        }

        return anyAccessDenied ? { Status: 'denied' } : { Status: 'no_account' };
    }

    private async tryResolveExplicitProviderAccount(
        provider: MJMeetingProviderEntity,
        accountId: string,
        systemUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<ResolvedMeetingCredential | null> {
        const rv = metadataProvider ? RunView.FromMetadataProvider(metadataProvider) : new RunView();
        const result = await rv.RunView<MJMeetingProviderAccountEntity>(
            {
                EntityName: MEETING_PROVIDER_ACCOUNT_ENTITY_NAME,
                ExtraFilter: `ID = '${EscapeSQLString(accountId)}' AND Status = 'Active'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!result.Success || result.Results.length === 0) {
            return null;
        }
        const account = result.Results[0];
        if (!UUIDsEqual(account.MeetingProviderID, provider.ID) || account.Status !== 'Active') {
            return null;
        }
        return this.tryResolveOrgCredentialById(
            provider,
            account.CredentialID,
            account,
            systemUser,
            metadataProvider
        );
    }

    private async tryResolveDefaultProviderAccount(
        provider: MJMeetingProviderEntity,
        systemUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<ResolvedMeetingCredential | null> {
        const rv = metadataProvider ? RunView.FromMetadataProvider(metadataProvider) : new RunView();
        const result = await rv.RunView<MJMeetingProviderAccountEntity>(
            {
                EntityName: MEETING_PROVIDER_ACCOUNT_ENTITY_NAME,
                ExtraFilter: `MeetingProviderID = '${EscapeSQLString(provider.ID)}' AND Status = 'Active' AND IsDefault = 1`,
                MaxRows: MAX_MEETING_PROVIDER_ACCOUNTS,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!result.Success || result.Results.length === 0) {
            return null;
        }
        const defaultAccount = result.Results.find(
            (a) =>
                UUIDsEqual(a.MeetingProviderID, provider.ID) &&
                a.Status === 'Active' &&
                a.IsDefault === true &&
                Boolean(a.CredentialID?.trim())
        );
        if (!defaultAccount) {
            return null;
        }
        return this.tryResolveOrgCredentialById(
            provider,
            defaultAccount.CredentialID,
            defaultAccount,
            systemUser,
            metadataProvider
        );
    }

    private async tryResolveOrgCredentialById(
        provider: MJMeetingProviderEntity,
        credentialId: string | null | undefined,
        providerAccount: MJMeetingProviderAccountEntity | undefined,
        systemUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<ResolvedMeetingCredential | null> {
        const trimmedCredId = credentialId?.trim();
        if (!trimmedCredId) {
            return null;
        }

        await CredentialEngine.Instance.Config(false, systemUser, metadataProvider);
        const resolved = await CredentialEngine.Instance.GetCredential<Record<string, string>>('', {
            credentialId: trimmedCredId,
            contextUser: systemUser,
            subsystem: this.subsystem,
        });

        const values = resolved?.values;
        if (!values || Object.keys(values).length === 0) {
            return null;
        }

        return {
            Mode: 'OrgCredential',
            Provider: provider,
            ...(providerAccount ? { ProviderAccount: providerAccount } : {}),
            OrgCredentialValues: values,
        };
    }
}
