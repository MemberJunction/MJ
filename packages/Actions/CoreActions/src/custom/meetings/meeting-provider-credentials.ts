import { type IMetadataProvider, RunView, type UserInfo, WellKnownUserSource } from '@memberjunction/core';
import {
    EvaluateConnectedAccountAccess,
    MJMeetingProviderEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, SafeJSONParse } from '@memberjunction/global';

/**
 * Non-logged server-only OAuth token payload decrypted from
 * `MJ: User Connected Account Tokens.EncryptedTokenJSON`.
 */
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

export type ResolvedCredentialMode = 'UserOAuth' | 'OrgCredential';

/**
 * Resolved credential bundle passed from {@link BaseTranscriptSource} to concrete platform drivers.
 *
 * Security contract:
 * - `Mode === 'UserOAuth'` means tokens came from `contextUser`'s own `Connected` account in
 *   `MJ: User Connected Accounts` + `MJ: User Connected Account Tokens`.
 * - `Mode === 'OrgCredential'` means credentials came from the administrator-configured
 *   `MeetingProvider.OrgCredentialID` via `CredentialEngine`, which REQUIRES base-class
 *   host/attendee authorization BEFORE any transcript download or persistence.
 */
export interface ResolvedMeetingCredential {
    Mode: ResolvedCredentialMode;
    Provider: MJMeetingProviderEntity;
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

/** Optional binding, scope, and provider context when resolving meeting credentials on behalf of an agent or application. */
export interface MeetingCredentialResolveOptions {
    AgentId?: string | null;
    ApplicationId?: string | null;
    RequiredScopes?: readonly string[];
    RequireExplicitBinding?: boolean;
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
 * Default credential resolver for {@link BaseTranscriptSource} and {@link BaseMeetingProvider}:
 *
 * 1. **Per-user OAuth FIRST:** Queries `MJ: User Connected Accounts` for `contextUser.ID` +
 *    `provider.ConnectedAccountProvider` (all non-`Disconnected` accounts), enforces type enablement
 *    and fail-closed polymorphic bindings via {@link EvaluateConnectedAccountAccess}, and loads
 *    the encrypted 1:1 token vault row strictly under `System` authority.
 * 2. **No silent escalation on denial, revocation, or expiry:** When the user HAS a non-`Disconnected`
 *    connected account for the provider that is denied (unbound agent/app, disabled binding, disabled
 *    account type, insufficient scope), revoked, errored, or expired (or missing token), fails closed
 *    (`null`) instead of silently falling back to the broader `OrgCredential`.
 * 3. **Org-wide fallback SECOND:** Only when the user has zero non-`Disconnected` connected accounts for
 *    the provider, resolves `provider.OrgCredentialID` via `CredentialEngine.Instance.GetCredential(...)`
 *    under `System` authority.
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

        // 1. Per-user OAuth connection FIRST (also captures server-verified external identity if connected)
        const userOutcome = await this.tryResolveUserOAuth(provider, contextUser, systemUser, options);
        if (userOutcome.Status === 'resolved') {
            return userOutcome.Credential;
        }
        if (userOutcome.Status === 'denied') {
            // Denied, revoked, errored, or expired user account MUST NOT silently escalate to OrgCredential.
            return null;
        }

        // 2. Organization-wide credential FALLBACK (only when no non-Disconnected user account exists)
        const orgCred = await this.tryResolveOrgCredential(provider, systemUser, options?.Provider);
        if (orgCred) {
            return orgCred;
        }

        return null;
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
                // Expired or missing token on a connected account must fail closed rather than silently escalating to OrgCredential.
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

    private async tryResolveOrgCredential(
        provider: MJMeetingProviderEntity,
        systemUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<ResolvedMeetingCredential | null> {
        const orgCredentialId = provider.OrgCredentialID?.trim();
        if (!orgCredentialId) {
            return null;
        }

        await CredentialEngine.Instance.Config(false, systemUser, metadataProvider);
        const resolved = await CredentialEngine.Instance.GetCredential<Record<string, string>>('', {
            credentialId: orgCredentialId,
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
            OrgCredentialValues: values,
        };
    }
}
