import { RunView, type UserInfo } from '@memberjunction/core';
import {
    MJMeetingProviderEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { UserCache } from '@memberjunction/generic-database-provider';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';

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
}

/**
 * Seam for resolving per-user OAuth tokens (preferred) and org-wide credentials (fallback)
 * for a {@link MJMeetingProviderEntity}. Injectable for unit testing.
 */
export interface IMeetingCredentialResolver {
    ResolveForProvider(
        provider: MJMeetingProviderEntity,
        contextUser: UserInfo
    ): Promise<ResolvedMeetingCredential | null>;
}

function escapeSqlStringLiteral(value: string): string {
    return value.replace(/'/g, "''");
}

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

/**
 * Default credential resolver for {@link BaseTranscriptSource}:
 *
 * 1. **Per-user OAuth FIRST:** Queries `MJ: User Connected Accounts` for `contextUser.ID` +
 *    `provider.ConnectedAccountProvider` with `Status = 'Connected'` and loads the encrypted
 *    1:1 token vault row from `MJ: User Connected Account Tokens` strictly under `System`
 *    authority (the token vault has zero non-System permissions).
 * 2. **Org-wide fallback SECOND:** Only when no active, non-expired per-user token exists,
 *    resolves `provider.OrgCredentialID` via `CredentialEngine.Instance.GetCredential(...)`
 *    under `System` authority.
 */
export class DefaultMeetingCredentialResolver implements IMeetingCredentialResolver {
    private readonly subsystem: string;

    constructor(subsystem: string = 'MeetingTranscriptSource') {
        this.subsystem = subsystem;
    }

    public async ResolveForProvider(
        provider: MJMeetingProviderEntity,
        contextUser: UserInfo
    ): Promise<ResolvedMeetingCredential | null> {
        const systemUser = UserCache.Instance.GetSystemUser();
        if (!systemUser) {
            throw new Error(
                'Cannot resolve meeting provider credentials because System user is unavailable in UserCache.'
            );
        }

        // 1. Per-user OAuth connection FIRST
        const userCred = await this.tryResolveUserOAuth(provider, contextUser, systemUser);
        if (userCred) {
            return userCred;
        }

        // 2. Organization-wide credential FALLBACK
        const orgCred = await this.tryResolveOrgCredential(provider, systemUser);
        if (orgCred) {
            return orgCred;
        }

        return null;
    }

    private async tryResolveUserOAuth(
        provider: MJMeetingProviderEntity,
        contextUser: UserInfo,
        systemUser: UserInfo
    ): Promise<ResolvedMeetingCredential | null> {
        const connectedProvider = provider.ConnectedAccountProvider;
        if (!connectedProvider || !contextUser.ID?.trim()) {
            return null;
        }

        const rv = new RunView();
        const accountFilter = `UserID = '${escapeSqlStringLiteral(contextUser.ID)}' AND Provider = '${escapeSqlStringLiteral(connectedProvider)}' AND Status = 'Connected'`;
        const accountResult = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: accountFilter,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );

        if (!accountResult.Success || accountResult.Results.length === 0) {
            return null;
        }

        const account = accountResult.Results[0];
        if (!UUIDsEqual(account.UserID, contextUser.ID) || account.Status !== 'Connected') {
            return null;
        }

        const tokenResult = await rv.RunView<MJUserConnectedAccountTokenEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                ExtraFilter: `UserConnectedAccountID = '${escapeSqlStringLiteral(account.ID)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );

        if (!tokenResult.Success || tokenResult.Results.length === 0) {
            return null;
        }

        const tokenRow = tokenResult.Results[0];
        const parsedPayload = SafeJSONParse<StoredUserOAuthTokenPayload>(tokenRow.EncryptedTokenJSON);
        const accessToken = extractAccessToken(parsedPayload);
        if (!accessToken) {
            return null;
        }

        if (isTokenExpired(account, parsedPayload)) {
            return null;
        }

        return {
            Mode: 'UserOAuth',
            Provider: provider,
            ConnectedAccount: account,
            UserAccessToken: accessToken,
            UserTokenPayload: parsedPayload ?? undefined,
        };
    }

    private async tryResolveOrgCredential(
        provider: MJMeetingProviderEntity,
        systemUser: UserInfo
    ): Promise<ResolvedMeetingCredential | null> {
        const orgCredentialId = provider.OrgCredentialID?.trim();
        if (!orgCredentialId) {
            return null;
        }

        await CredentialEngine.Instance.Config(false, systemUser);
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
