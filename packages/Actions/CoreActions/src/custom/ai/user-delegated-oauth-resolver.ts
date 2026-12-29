import {
    type IMetadataProvider,
    LogError,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import {
    EvaluateConnectedAccountAccess,
    FORBIDDEN_PROTOTYPE_KEYS,
    MJCommunicationProviderEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    MJUserConnectedAccountTypeEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { SafeOAuthHttpsFetch } from '@memberjunction/core-entities-server/safe-oauth-fetch';
import { EscapeSQLString, GetGlobalObjectStore, NormalizeUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { ParseScopeList } from '@memberjunction/communication-types';
import {
    type BrokenDelegatedConnectionInfo,
    COMMUNICATION_PROVIDER_ENTITY_NAME,
    DEFAULT_TOKEN_REFRESH_BUFFER_MS,
    type DelegatedOAuthRefreshLeaseProvider,
    type DelegatedOAuthResolutionDecision,
    type DelegatedOAuthResolveOptions,
    DISTRIBUTED_REFRESH_LEASE_STORE_KEY,
    FormatAgentNotBoundMessage,
    FormatInvalidBindingScopesMessage,
    FormatScopeDeniedMessage,
    HasDelegatedAllowlistEntries,
    type InspectBrokenDelegatedConnectionOptions,
    InspectDelegatedAccountScopes,
    IsDelegatedEmailDomainAllowed,
    IsDelegatedTenantAllowed,
    IsMultiTenantEntraAuthority,
    type IUserDelegatedOAuthTokenResolver,
    MapCommunicationProviderToAccountTypeCode,
    MapCommunicationProviderToConnectedAccountProvider,
    MapConnectedAccountProviderToCommunicationProviderName,
    MAX_CANDIDATE_ACCOUNTS_PER_TYPE,
    MAX_OAUTH_ERROR_CODE_LENGTH,
    MAX_OAUTH_ERROR_SNIPPET_LENGTH,
    MICROSOFT_CREDENTIAL_NAMES,
    OAUTH_REFRESH_LEASE_TTL_MS,
    ReadUpdatedPeerConnectedToken,
    RecordConnectedAccountRefreshFailure,
    RedactOAuthSecrets,
    REFRESH_IN_FLIGHT_STORE_KEY,
    REFRESH_LEASE_POLL_ATTEMPTS,
    REFRESH_LEASE_POLL_DELAY_MS,
    type RefreshTokenResponsePayload,
    ResolveAccountTypeEntityForOAuth,
    ResolveMicrosoftEntraAuthorityTenantId,
    ResolveRefreshEndpointFromAccountType,
    ResolveSystemUserForOAuthResolver,
    type StoredOAuthTokenPayload,
    type UserDelegatedOAuthToken,
} from './user-delegated-oauth-helpers';

export * from './user-delegated-oauth-helpers';

const REFRESH_CREDENTIAL_SUBSYSTEM = 'UserDelegatedOAuthResolver';

/**
 * Default per-user delegated OAuth token resolver reading `MJ: User Connected Accounts`,
 * `MJ: User Connected Account Types`, `MJ: User Connected Account Bindings`, `MJ: Communication Providers`,
 * and the 1:1 encrypted `MJ: User Connected Account Tokens` vault strictly under `System` authority while
 * enforcing owner match, type active+enabled check, fail-closed polymorphic bindings, communication provider
 * policy gates, SSRF-guarded single-flight/distributed-lease refresh, and persistent redacted error recording.
 */
export class DefaultUserDelegatedOAuthTokenResolver implements IUserDelegatedOAuthTokenResolver {
    private readonly customFetchFn?: typeof fetch;
    private readonly nowFn: () => number;

    constructor(options?: { FetchFn?: typeof fetch; NowFn?: () => number }) {
        this.customFetchFn = options?.FetchFn;
        this.nowFn = options?.NowFn ?? (() => Date.now());
    }

    public async InspectBrokenDelegatedConnection(
        communicationProviderName: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider,
        options?: InspectBrokenDelegatedConnectionOptions
    ): Promise<BrokenDelegatedConnectionInfo | null> {
        const connectedProvider = MapCommunicationProviderToConnectedAccountProvider(communicationProviderName);
        if (!connectedProvider || !contextUser?.ID?.trim()) {
            return null;
        }
        const systemUser = await ResolveSystemUserForOAuthResolver(metadataProvider);
        if (!systemUser) {
            return {
                ConnectedAccountID: '',
                Provider: connectedProvider,
                Status: 'Error',
                LastError: null,
                DenialReason: 'system_user_unavailable',
                FailureDetail: `Unable to verify personal '${connectedProvider}' OAuth status because the server System user is unavailable; refusing silent organization fallback.`,
            };
        }
        try {
            const rv = metadataProvider ? RunView.FromMetadataProvider(metadataProvider) : new RunView();
            const accountType = await ResolveAccountTypeEntityForOAuth(rv, connectedProvider, systemUser);
            const accountFilter = accountType
                ? `UserID='${EscapeSQLString(contextUser.ID)}' AND TypeID='${EscapeSQLString(accountType.ID)}' AND Status <> 'Disconnected'`
                : `UserID='${EscapeSQLString(contextUser.ID)}' AND Type='${EscapeSQLString(connectedProvider)}' AND Status <> 'Disconnected'`;

            // Security (SF-1): Inspect ANY non-Disconnected connected account so a connected user NEVER
            // falls back to an organization or utility mailbox when token resolution returns null.
            const res = await rv.RunView<MJUserConnectedAccountEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                    ExtraFilter: accountFilter,
                    OrderBy: '__mj_CreatedAt ASC, ID ASC',
                    MaxRows: MAX_CANDIDATE_ACCOUNTS_PER_TYPE,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            if (!res.Success) {
                return {
                    ConnectedAccountID: '',
                    Provider: connectedProvider,
                    Status: 'Error',
                    LastError: null,
                    DenialReason: 'account_lookup_failed',
                    FailureDetail: `Unable to verify personal '${connectedProvider}' OAuth connection state (${RedactOAuthSecrets(res.ErrorMessage ?? 'query failed')}); refusing silent organization fallback.`,
                };
            }
            const candidates = res.Results.filter(
                (acct) => UUIDsEqual(acct.UserID, contextUser.ID) && acct.Status !== 'Disconnected'
            );
            if (candidates.length === 0) {
                return null;
            }
            const requestedAccountId = options?.ConnectedAccountID?.trim() || null;
            const acct =
                (requestedAccountId ? candidates.find((c) => UUIDsEqual(c.ID, requestedAccountId)) : undefined) ??
                candidates[0];
            const providerLabel = accountType?.Name ?? connectedProvider;
            const accountTypeCode = accountType?.Code?.trim() || MapCommunicationProviderToAccountTypeCode(providerLabel);
            const parsedGrantedScopes = ParseScopeList(acct.GrantedScopes);
            const brokenGrantedScopes = parsedGrantedScopes.length > 0 ? parsedGrantedScopes : null;

            if (acct.Status === 'Error' || acct.Status === 'Expired' || acct.Status === 'Revoked') {
                return {
                    ConnectedAccountID: acct.ID,
                    Provider: providerLabel,
                    AccountTypeCode: accountTypeCode,
                    TypeID: acct.TypeID,
                    Status: acct.Status,
                    LastError: acct.LastError?.trim() || null,
                    FailureDetail: null,
                    GrantedScopes: brokenGrantedScopes,
                    DenialReason: acct.Status.toLowerCase(),
                };
            }

            if (!accountType || accountType.Status !== 'Active' || !accountType.IsEnabledForOrg) {
                return {
                    ConnectedAccountID: acct.ID,
                    Provider: providerLabel,
                    AccountTypeCode: accountTypeCode,
                    TypeID: acct.TypeID,
                    Status: 'Connected',
                    LastError: acct.LastError?.trim() || null,
                    FailureDetail: `Use of personal '${providerLabel}' OAuth connections is disabled for this organization.`,
                    GrantedScopes: brokenGrantedScopes,
                    DenialReason: 'type_disabled',
                };
            }

            const effectiveDenialReason = await this.resolveEffectiveDenialReasonForInspection(
                acct,
                accountType,
                contextUser,
                systemUser,
                metadataProvider,
                options
            );
            const bindingDenialInfo = this.buildBindingOrCallerDenialInfo({
                Account: acct,
                ProviderLabel: providerLabel,
                AccountTypeCode: accountTypeCode,
                GrantedScopes: brokenGrantedScopes,
                DenialReason: effectiveDenialReason,
                AgentName: options?.AgentName ?? null,
                RequiredScopes: options?.RequiredScopes,
            });
            if (bindingDenialInfo) {
                return bindingDenialInfo;
            }

            const policyAllowed =
                effectiveDenialReason === 'communication_provider_policy_denied'
                    ? false
                    : await this.verifyCommunicationProviderUsePolicy(
                          rv,
                          providerLabel,
                          acct,
                          accountType,
                          systemUser,
                          metadataProvider,
                          options?.SkipMailboxScopeCheck === true
                      );
            if (!policyAllowed) {
                return {
                    ConnectedAccountID: acct.ID,
                    Provider: providerLabel,
                    AccountTypeCode: accountTypeCode,
                    TypeID: acct.TypeID,
                    Status: 'Connected',
                    LastError: acct.LastError?.trim() || null,
                    FailureDetail: `Your connected '${providerLabel}' account is blocked by organization communication policy (domain, tenant, or delegated OAuth restriction).`,
                    GrantedScopes: brokenGrantedScopes,
                    DenialReason: 'communication_provider_policy_denied',
                };
            }

            const tokenRes = await rv.RunView<MJUserConnectedAccountTokenEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                    ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(acct.ID)}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            const tokenRow = tokenRes.Success ? tokenRes.Results[0] : undefined;
            const parsedPayload = tokenRow ? SafeJSONParse<StoredOAuthTokenPayload>(tokenRow.EncryptedTokenJSON) : null;
            if (!tokenRow || !parsedPayload) {
                return {
                    ConnectedAccountID: acct.ID,
                    Provider: providerLabel,
                    AccountTypeCode: accountTypeCode,
                    TypeID: acct.TypeID,
                    Status: 'Connected',
                    LastError: acct.LastError?.trim() || null,
                    FailureDetail: `Your personal '${providerLabel}' OAuth token is missing or unreadable in the credential vault. Please reconnect your account in My Connected Accounts.`,
                    GrantedScopes: brokenGrantedScopes,
                    DenialReason: 'token_unavailable_or_expired',
                };
            }

            // ONLY report "currently refreshing or unavailable" when the failure actually came from token refresh / availability.
            if (effectiveDenialReason && effectiveDenialReason !== 'token_unavailable_or_expired' && effectiveDenialReason !== 'delegated_oauth_denied') {
                return {
                    ConnectedAccountID: acct.ID,
                    Provider: providerLabel,
                    AccountTypeCode: accountTypeCode,
                    TypeID: acct.TypeID,
                    Status: 'Connected',
                    LastError: acct.LastError?.trim() || null,
                    FailureDetail: `Access to your connected '${providerLabel}' account was denied (${effectiveDenialReason}). Review your connection and agent bindings in My Connected Accounts.`,
                    GrantedScopes: brokenGrantedScopes,
                    DenialReason: effectiveDenialReason,
                };
            }

            return {
                ConnectedAccountID: acct.ID,
                Provider: providerLabel,
                AccountTypeCode: accountTypeCode,
                TypeID: acct.TypeID,
                Status: 'Connected',
                LastError: acct.LastError?.trim() || null,
                FailureDetail: `Your personal '${providerLabel}' OAuth token is currently refreshing or unavailable. Please retry shortly or reconnect your account in My Connected Accounts.`,
                GrantedScopes: brokenGrantedScopes,
                DenialReason: 'token_unavailable_or_expired',
            };
        } catch (error) {
            LogError(
                `Failed to inspect broken delegated account status for user ${contextUser.ID}: ${RedactOAuthSecrets(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
            return {
                ConnectedAccountID: '',
                Provider: connectedProvider,
                Status: 'Error',
                LastError: null,
                FailureDetail: `Unable to verify personal '${connectedProvider}' OAuth connection status cleanly; refusing silent organization fallback.`,
            };
        }
    }

    private async resolveEffectiveDenialReasonForInspection(
        account: MJUserConnectedAccountEntity,
        accountType: MJUserConnectedAccountTypeEntity,
        contextUser: UserInfo,
        systemUser: UserInfo,
        metadataProvider: IMetadataProvider | undefined,
        options: InspectBrokenDelegatedConnectionOptions | undefined
    ): Promise<string | null> {
        const precomputed = options?.DenialReason?.trim() || null;
        if (precomputed && precomputed !== 'delegated_oauth_denied') {
            return precomputed;
        }
        const hasCallerBindingCheck = Boolean(
            options?.AgentId?.trim() || options?.ApplicationId?.trim() || options?.RequireExplicitBinding
        );
        if (!hasCallerBindingCheck) {
            return precomputed;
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
        return access.Allowed === false ? access.Reason : precomputed;
    }

    private computeDeniedScopesList(
        grantedScopes: readonly string[] | null,
        requiredScopes: readonly string[] | undefined
    ): string[] {
        const required = (requiredScopes ?? []).map((s) => s.trim()).filter((s) => s.length > 0);
        if (required.length === 0) {
            return [];
        }
        if (grantedScopes && grantedScopes.length > 0) {
            const missingFromGrant = InspectDelegatedAccountScopes(grantedScopes, required).MissingScopes;
            if (missingFromGrant.length > 0) {
                return missingFromGrant;
            }
        }
        return required;
    }

    private buildBindingOrCallerDenialInfo(params: {
        Account: MJUserConnectedAccountEntity;
        ProviderLabel: string;
        AccountTypeCode: string | null;
        GrantedScopes: readonly string[] | null;
        DenialReason: string | null;
        AgentName: string | null;
        RequiredScopes: readonly string[] | undefined;
    }): BrokenDelegatedConnectionInfo | null {
        const reason = params.DenialReason;
        if (!reason) {
            return null;
        }
        const baseInfo = {
            ConnectedAccountID: params.Account.ID,
            Provider: params.ProviderLabel,
            AccountTypeCode: params.AccountTypeCode,
            TypeID: params.Account.TypeID,
            Status: 'Connected' as const,
            LastError: params.Account.LastError?.trim() || null,
            GrantedScopes: params.GrantedScopes,
            DenialReason: reason,
        };

        switch (reason) {
            case 'not_bound_or_disabled':
            case 'binding_required':
                return {
                    ...baseInfo,
                    FailureDetail: FormatAgentNotBoundMessage(params.ProviderLabel, params.AgentName),
                };
            case 'scope_denied': {
                const deniedScopes = this.computeDeniedScopesList(params.GrantedScopes, params.RequiredScopes);
                return {
                    ...baseInfo,
                    MissingScopes: deniedScopes.length > 0 ? deniedScopes : null,
                    FailureDetail: FormatScopeDeniedMessage(params.ProviderLabel, deniedScopes, params.AgentName),
                };
            }
            case 'invalid_binding_scopes':
                return {
                    ...baseInfo,
                    FailureDetail: FormatInvalidBindingScopesMessage(params.ProviderLabel, params.AgentName),
                };
            case 'binding_lookup_failed':
                return {
                    ...baseInfo,
                    FailureDetail: `Unable to verify agent access bindings for your connected '${params.ProviderLabel}' account; refusing silent organization fallback.`,
                };
            case 'missing_caller_identity':
            case 'owner_mismatch':
                return {
                    ...baseInfo,
                    FailureDetail: `Access to your connected '${params.ProviderLabel}' account was denied (${reason}); enterprise credential fallback is blocked.`,
                };
            default:
                return null;
        }
    }

    /**
     * Ranks denial reasons when a user holds multiple connected accounts of the same type so
     * the most specific, actionable failure (e.g. a bound account with an expired/unavailable token
     * over a separate unbound account) always wins regardless of row order.
     */
    private rankDenialReasonPriority(reason: string): number {
        switch (reason) {
            case 'token_unavailable_or_expired':
            case 'expired':
            case 'revoked':
            case 'error':
                return 50;
            case 'scope_denied':
            case 'invalid_binding_scopes':
                return 40;
            case 'communication_provider_policy_denied':
            case 'type_disabled':
                return 30;
            case 'not_bound_or_disabled':
            case 'binding_required':
                return 20;
            default:
                return 10;
        }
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

        const systemUser = await ResolveSystemUserForOAuthResolver(metadataProvider);
        if (!systemUser) {
            return { Status: 'denied', Reason: 'system_user_unavailable' };
        }

        const rv = metadataProvider ? RunView.FromMetadataProvider(metadataProvider) : new RunView();
        const accountType = await ResolveAccountTypeEntityForOAuth(rv, cleanType, systemUser);
        if (!accountType) {
            // Fail closed when the type record cannot be verified in MJ: User Connected Account Types.
            return { Status: 'denied', Reason: 'type_not_found' };
        }
        if (accountType.Status !== 'Active' || !accountType.IsEnabledForOrg) {
            // If the user holds an existing non-Disconnected account of this disabled type (or lookup fails),
            // fail closed with `denied` so callers NEVER fall back silently to org credentials. Only return
            // `no_account` when the user has zero personal connections of this disabled type.
            const acctCheck = await rv.RunView<MJUserConnectedAccountEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                    ExtraFilter: `UserID='${EscapeSQLString(contextUser.ID)}' AND TypeID='${EscapeSQLString(accountType.ID)}' AND Status<>'Disconnected'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                systemUser
            );
            if (!acctCheck.Success || acctCheck.Results.some((a) => a.Status !== 'Disconnected')) {
                return { Status: 'denied', Reason: 'type_disabled' };
            }
            return { Status: 'no_account' };
        }

        const requestedAccountId = options?.ConnectedAccountID?.trim() || null;
        const accountFilter = requestedAccountId
            ? `UserID='${EscapeSQLString(contextUser.ID)}' AND TypeID='${EscapeSQLString(accountType.ID)}' AND ID='${EscapeSQLString(requestedAccountId)}' AND Status<>'Disconnected'`
            : `UserID='${EscapeSQLString(contextUser.ID)}' AND TypeID='${EscapeSQLString(accountType.ID)}' AND Status<>'Disconnected'`;

        const acctRes = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: accountFilter,
                OrderBy: '__mj_CreatedAt ASC, ID ASC',
                MaxRows: requestedAccountId ? 1 : MAX_CANDIDATE_ACCOUNTS_PER_TYPE,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!acctRes.Success) {
            return { Status: 'denied', Reason: 'account_lookup_failed' };
        }
        const candidates = acctRes.Results.filter(
            (a) =>
                a.Status !== 'Disconnected' &&
                (!requestedAccountId || UUIDsEqual(a.ID, requestedAccountId))
        );
        if (candidates.length === 0) {
            return requestedAccountId
                ? { Status: 'denied', Reason: 'connected_account_not_found' }
                : { Status: 'no_account' };
        }

        let anyDenied = false;
        let bestDenialReason = 'denied';
        let bestDenialPriority = -1;
        let bestDeniedAccount: MJUserConnectedAccountEntity | null = null;
        const recordDenial = (reason: string, account: MJUserConnectedAccountEntity): void => {
            anyDenied = true;
            const priority = this.rankDenialReasonPriority(reason);
            if (priority > bestDenialPriority) {
                bestDenialPriority = priority;
                bestDenialReason = reason;
                bestDeniedAccount = account;
            }
        };

        for (const account of candidates) {
            if (account.Status !== 'Connected') {
                recordDenial(account.Status.toLowerCase(), account);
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
                recordDenial('Reason' in access ? access.Reason : 'denied', account);
                continue;
            }

            // Security (B3): Enforce active Communication Provider controls (AllowUserDelegatedOAuth,
            // EnterpriseScopeMode, AllowedEmailDomains, AllowedOAuthTenantIDs) on EVERY use.
            const policyAllowed = await this.verifyCommunicationProviderUsePolicy(
                rv,
                access.AccountType.Name ?? cleanType,
                account,
                access.AccountType,
                systemUser,
                metadataProvider,
                options?.SkipMailboxScopeCheck === true
            );
            if (!policyAllowed) {
                recordDenial('communication_provider_policy_denied', account);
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
            recordDenial('token_unavailable_or_expired', account);
        }

        if (!anyDenied) {
            return { Status: 'no_account' };
        }
        const winningAccount: MJUserConnectedAccountEntity | null = bestDeniedAccount;
        const providerName = accountType.Name ?? cleanType;
        const accountTypeCode = accountType.Code?.trim() || MapCommunicationProviderToAccountTypeCode(providerName);
        const parsedGranted = winningAccount ? ParseScopeList(winningAccount.GrantedScopes) : [];
        const grantedScopes = parsedGranted.length > 0 ? parsedGranted : null;
        const requiredScopes = options?.RequiredScopes ? [...options.RequiredScopes] : undefined;
        const missingScopes =
            bestDenialReason === 'scope_denied'
                ? this.computeDeniedScopesList(grantedScopes, requiredScopes)
                : undefined;
        return {
            Status: 'denied',
            Reason: bestDenialReason,
            ConnectedAccountID: winningAccount?.ID,
            Provider: providerName,
            AccountTypeCode: accountTypeCode,
            GrantedScopes: grantedScopes,
            RequiredScopes: requiredScopes,
            MissingScopes: missingScopes && missingScopes.length > 0 ? missingScopes : undefined,
        };
    }

    private async verifyCommunicationProviderUsePolicy(
        rv: RunView,
        connectedProvider: string,
        account: MJUserConnectedAccountEntity,
        accountType: MJUserConnectedAccountTypeEntity,
        systemUser: UserInfo,
        metadataProvider?: IMetadataProvider,
        skipMailboxScopeCheck: boolean = false
    ): Promise<boolean> {
        const commProviderName = MapConnectedAccountProviderToCommunicationProviderName(connectedProvider);
        if (!commProviderName) {
            return true;
        }
        try {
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
                    `Failed to query MJ: Communication Providers policy for '${commProviderName}': ${RedactOAuthSecrets(
                        commRes.ErrorMessage ?? 'unknown error'
                    )}`
                );
                return false;
            }
            if (commRes.Results.length === 0) {
                return false;
            }
            const commRow = commRes.Results[0];
            const mailboxScopeBlocked = !skipMailboxScopeCheck && commRow.EnterpriseScopeMode === 'UtilityMailboxesOnly';
            if (
                commRow.Status !== 'Active' ||
                commRow.AllowUserDelegatedOAuth !== true ||
                mailboxScopeBlocked
            ) {
                return false;
            }
            if (!IsDelegatedEmailDomainAllowed(account.ExternalEmail, commRow.AllowedEmailDomains)) {
                return false;
            }
            if (connectedProvider === 'Microsoft 365') {
                const authorityTenant = await ResolveMicrosoftEntraAuthorityTenantId({
                    Subsystem: REFRESH_CREDENTIAL_SUBSYSTEM,
                    SystemUser: systemUser,
                    MetadataProvider: metadataProvider,
                    CredentialId: accountType.OrgAppCredentialID,
                    CredentialNames: MICROSOFT_CREDENTIAL_NAMES,
                });
                if (IsMultiTenantEntraAuthority(authorityTenant) && !HasDelegatedAllowlistEntries(commRow.AllowedOAuthTenantIDs)) {
                    return false;
                }
            }
            if (!IsDelegatedTenantAllowed(account.TenantID, commRow.AllowedOAuthTenantIDs)) {
                return false;
            }
            return true;
        } catch (error) {
            LogError(
                `Failed to evaluate Communication Provider policy for '${commProviderName}': ${RedactOAuthSecrets(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
            return false;
        }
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
        const accountTypeCode = accountType.Code?.trim() || MapCommunicationProviderToAccountTypeCode(typeName);
        const parsedGrantedScopes = ParseScopeList(account.GrantedScopes || payload.scope);
        const grantedScopes = parsedGrantedScopes.length > 0 ? parsedGrantedScopes : null;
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
                AccountTypeCode: accountTypeCode,
                TypeID: account.TypeID,
                ConnectedAccountID: account.ID,
                ExternalEmail: account.ExternalEmail?.trim() || null,
                TenantId: account.TenantID?.trim() || null,
                AccessToken: accessToken,
                ExpiresAt: expiresAt,
                AllowedScopes: allowedScopes,
                GrantedScopes: grantedScopes,
            };
        }

        let refreshTerminalFailure = false;
        if (refreshToken) {
            const initialRefreshCount = tokenRow.RefreshCount ?? 0;
            const lockScope = accountType.AllowMultiplePerUser
                ? `${typeName}:${NormalizeUUID(account.ID)}`
                : typeName;
            const refreshOutcome = await this.refreshWithSingleFlightLock(
                account.UserID,
                lockScope,
                () =>
                    this.tryRefreshToken(
                        typeName,
                        account,
                        accountType,
                        tokenRow,
                        payload,
                        refreshToken,
                        !isExpired && Boolean(accessToken),
                        systemUser,
                        metadataProvider,
                        allowedScopes
                    ),
                () =>
                    ReadUpdatedPeerConnectedToken({
                        TypeName: typeName,
                        TypeId: accountType.ID,
                        AccountId: account.ID,
                        ExpectedUserId: account.UserID,
                        TokenRowId: tokenRow.ID,
                        InitialRefreshCount: initialRefreshCount,
                        SystemUser: systemUser,
                        NowMs: this.nowFn(),
                        MetadataProvider: metadataProvider,
                        AllowedScopes: allowedScopes,
                    })
            );
            if (refreshOutcome.Token) {
                return refreshOutcome.Token;
            }
            refreshTerminalFailure = refreshOutcome.TerminalFailure;
        }

        if (!refreshTerminalFailure && !isExpired && accessToken) {
            return {
                Provider: typeName,
                AccountTypeCode: accountTypeCode,
                TypeID: account.TypeID,
                ConnectedAccountID: account.ID,
                ExternalEmail: account.ExternalEmail?.trim() || null,
                TenantId: account.TenantID?.trim() || null,
                AccessToken: accessToken,
                ExpiresAt: expiresAt,
                AllowedScopes: allowedScopes,
                GrantedScopes: grantedScopes,
            };
        }

        if (isExpired && !refreshToken) {
            await RecordConnectedAccountRefreshFailure(
                account,
                'Expired',
                'OAuth access token expired and no refresh token is stored. Please reconnect your account.',
                systemUser,
                metadataProvider
            );
        }

        return null;
    }

    private resolvePayloadExpiryDate(payload: StoredOAuthTokenPayload | null): Date | null {
        const raw = payload?.expires_at ?? payload?.expiresAt;
        if (raw && Number.isFinite(Date.parse(raw))) {
            return new Date(raw);
        }
        return null;
    }

    private resolveExpiryDate(accountExpiresAt: Date | null, payload: StoredOAuthTokenPayload): Date | null {
        if (accountExpiresAt instanceof Date && Number.isFinite(accountExpiresAt.getTime())) {
            return accountExpiresAt;
        }
        return this.resolvePayloadExpiryDate(payload);
    }

    private getRefreshFlightMap(): Map<string, Promise<{ Token: UserDelegatedOAuthToken | null; TerminalFailure: boolean }>> {
        const store = GetGlobalObjectStore();
        const existing = store[REFRESH_IN_FLIGHT_STORE_KEY];
        if (existing instanceof Map) {
            return existing as Map<string, Promise<{ Token: UserDelegatedOAuthToken | null; TerminalFailure: boolean }>>;
        }
        const created = new Map<string, Promise<{ Token: UserDelegatedOAuthToken | null; TerminalFailure: boolean }>>();
        store[REFRESH_IN_FLIGHT_STORE_KEY] = created;
        return created;
    }

    private getDistributedRefreshLeaseProvider(): DelegatedOAuthRefreshLeaseProvider | null {
        const store = GetGlobalObjectStore();
        const candidate = store[DISTRIBUTED_REFRESH_LEASE_STORE_KEY] as DelegatedOAuthRefreshLeaseProvider | undefined;
        if (candidate && typeof candidate.TryAcquireLease === 'function' && typeof candidate.ReleaseLease === 'function') {
            return candidate;
        }
        return null;
    }

    private async refreshWithSingleFlightLock(
        userId: string,
        lockScope: string,
        work: () => Promise<{ Token: UserDelegatedOAuthToken | null; TerminalFailure: boolean }>,
        readPeerToken: () => Promise<UserDelegatedOAuthToken | null>
    ): Promise<{ Token: UserDelegatedOAuthToken | null; TerminalFailure: boolean }> {
        const key = `${NormalizeUUID(userId)}:${lockScope}`;
        const flights = this.getRefreshFlightMap();
        const existing = flights.get(key);
        if (existing) {
            return await existing;
        }
        const runWithClusterLease = async (): Promise<{ Token: UserDelegatedOAuthToken | null; TerminalFailure: boolean }> => {
            const leaseProvider = this.getDistributedRefreshLeaseProvider();
            const leaseKey = `oauth:refresh:${key}`;
            let acquiredLease = false;
            if (leaseProvider) {
                try {
                    acquiredLease = await leaseProvider.TryAcquireLease(leaseKey, OAUTH_REFRESH_LEASE_TTL_MS);
                    if (!acquiredLease) {
                        for (let attempt = 0; attempt < REFRESH_LEASE_POLL_ATTEMPTS; attempt++) {
                            await new Promise((resolve) => setTimeout(resolve, REFRESH_LEASE_POLL_DELAY_MS));
                            const peerToken = await readPeerToken();
                            if (peerToken) {
                                return { Token: peerToken, TerminalFailure: false };
                            }
                            if (await leaseProvider.TryAcquireLease(leaseKey, OAUTH_REFRESH_LEASE_TTL_MS)) {
                                acquiredLease = true;
                                break;
                            }
                        }
                        if (!acquiredLease) {
                            const finalPeer = await readPeerToken();
                            if (finalPeer) {
                                return { Token: finalPeer, TerminalFailure: false };
                            }
                            return { Token: null, TerminalFailure: false };
                        }
                    }
                } catch (leaseErr) {
                    LogError(
                        `Delegated OAuth distributed refresh lease warning for ${key}: ${RedactOAuthSecrets(
                            leaseErr instanceof Error ? leaseErr.message : String(leaseErr)
                        )}`
                    );
                }
            }
            try {
                return await work();
            } finally {
                if (acquiredLease && leaseProvider) {
                    try {
                        await leaseProvider.ReleaseLease(leaseKey);
                    } catch (releaseErr) {
                        LogError(
                            `Failed releasing delegated OAuth refresh lease ${leaseKey}: ${RedactOAuthSecrets(
                                releaseErr instanceof Error ? releaseErr.message : String(releaseErr)
                            )}`
                        );
                    }
                }
            }
        };

        const inFlight = runWithClusterLease();
        flights.set(key, inFlight);
        try {
            return await inFlight;
        } finally {
            flights.delete(key);
        }
    }

    private async tryRefreshToken(
        typeName: string,
        account: MJUserConnectedAccountEntity,
        accountType: MJUserConnectedAccountTypeEntity,
        tokenRow: MJUserConnectedAccountTokenEntity,
        previousPayload: StoredOAuthTokenPayload,
        refreshToken: string,
        canFallbackToUnexpiredAccessToken: boolean,
        systemUser: UserInfo,
        metadataProvider: IMetadataProvider | undefined,
        allowedScopes: readonly string[] | null
    ): Promise<{ Token: UserDelegatedOAuthToken | null; TerminalFailure: boolean }> {
        let tokenEndpoint: { Url: string; ClientId: string; ClientSecret: string; UseBasicAuth: boolean } | null = null;
        try {
            tokenEndpoint = await ResolveRefreshEndpointFromAccountType(
                accountType,
                systemUser,
                metadataProvider,
                REFRESH_CREDENTIAL_SUBSYSTEM
            );
        } catch (error) {
            LogError(
                `Invalid OAuth credential configuration during refresh for '${typeName}': ${RedactOAuthSecrets(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
        }
        if (!tokenEndpoint) {
            if (!canFallbackToUnexpiredAccessToken) {
                await RecordConnectedAccountRefreshFailure(
                    account,
                    'Error',
                    'OAuth client credentials are unavailable for token refresh. Please ask your administrator or reconnect.',
                    systemUser,
                    metadataProvider
                );
                return { Token: null, TerminalFailure: true };
            }
            return { Token: null, TerminalFailure: false };
        }
        const initialRefreshCount = tokenRow.RefreshCount ?? 0;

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
            const rawBody = await resp.text();
            const data = SafeJSONParse<RefreshTokenResponsePayload>(rawBody);
            if (!resp.ok || !data || data.error) {
                const rawErrorCode = data?.error?.trim() || `http_${resp.status}`;
                const safeCode = RedactOAuthSecrets(rawErrorCode).slice(0, MAX_OAUTH_ERROR_CODE_LENGTH);
                LogError(
                    `Delegated OAuth token refresh failed for connected account ${account.ID} (HTTP ${resp.status}, error=${safeCode})`
                );
                const isPermanentRevocation =
                    rawErrorCode === 'invalid_grant' || rawErrorCode === 'interaction_required';
                // Security (L-3): Only persist terminal account status on explicit grant revocation OR
                // when the stored access token is already expired; transient 5xx/network hiccups keep the valid token alive.
                if (isPermanentRevocation || !canFallbackToUnexpiredAccessToken) {
                    const nextStatus: Extract<MJUserConnectedAccountEntity['Status'], 'Error' | 'Revoked'> =
                        isPermanentRevocation ? 'Revoked' : 'Error';
                    await RecordConnectedAccountRefreshFailure(
                        account,
                        nextStatus,
                        `OAuth token refresh failed (${safeCode}). Please reconnect your account.`,
                        systemUser,
                        metadataProvider
                    );
                    return { Token: null, TerminalFailure: isPermanentRevocation };
                }
                return { Token: null, TerminalFailure: false };
            }

            const newAccessToken = data.access_token?.trim();
            if (!newAccessToken) {
                if (!canFallbackToUnexpiredAccessToken) {
                    await RecordConnectedAccountRefreshFailure(
                        account,
                        'Error',
                        'OAuth provider returned no access token during refresh. Please reconnect your account.',
                        systemUser,
                        metadataProvider
                    );
                }
                return { Token: null, TerminalFailure: false };
            }

            const rotatedRefreshToken = data.refresh_token?.trim();
            const newRefreshToken = rotatedRefreshToken || refreshToken;
            const now = new Date(this.nowFn());
            const newExpiresAt =
                typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) && data.expires_in > 0
                    ? new Date(now.getTime() + data.expires_in * 1000)
                    : null;

            // Security (L-2 & L-3 & L-4): Re-verify account status AND token RefreshCount after the network exchange
            // so an in-flight refresh NEVER resurrects a disconnected account or clobbers another replica's rotation.
            const rv = metadataProvider ? RunView.FromMetadataProvider(metadataProvider) : new RunView();
            const freshAcctRes = await rv.RunView<MJUserConnectedAccountEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                    ExtraFilter: `ID='${EscapeSQLString(account.ID)}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            const freshAccount = freshAcctRes.Success ? freshAcctRes.Results[0] : undefined;
            if (!freshAccount || !UUIDsEqual(freshAccount.UserID, account.UserID) || freshAccount.Status !== 'Connected') {
                return { Token: null, TerminalFailure: true };
            }
            const freshTokenRes = await rv.RunView<MJUserConnectedAccountTokenEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                    ExtraFilter: `ID='${EscapeSQLString(tokenRow.ID)}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            const freshTokenRow = freshTokenRes.Success ? freshTokenRes.Results[0] : undefined;
            if (!freshTokenRow) {
                return { Token: null, TerminalFailure: true };
            }
            if ((freshTokenRow.RefreshCount ?? 0) > initialRefreshCount) {
                const peerToken = await ReadUpdatedPeerConnectedToken({
                    TypeName: typeName,
                    TypeId: accountType.ID,
                    AccountId: freshAccount.ID,
                    ExpectedUserId: account.UserID,
                    TokenRowId: tokenRow.ID,
                    InitialRefreshCount: initialRefreshCount,
                    SystemUser: systemUser,
                    NowMs: this.nowFn(),
                    MetadataProvider: metadataProvider,
                    AllowedScopes: allowedScopes,
                });
                return { Token: peerToken, TerminalFailure: false };
            }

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
            updatedPayload['scope'] = data.scope?.trim() || previousPayload.scope || freshAccount.GrantedScopes || '';
            if (newExpiresAt) {
                updatedPayload['expires_at'] = newExpiresAt.toISOString();
            }

            freshTokenRow.EncryptedTokenJSON = JSON.stringify(updatedPayload);
            freshTokenRow.LastRefreshedAt = now;
            freshTokenRow.RefreshCount = initialRefreshCount + 1;
            const tokenSaved = await freshTokenRow.Save();
            if (!tokenSaved) {
                LogError(
                    `Failed to persist refreshed token for connected account ${freshAccount.ID}: ${RedactOAuthSecrets(
                        freshTokenRow.LatestResult?.CompleteMessage ?? 'unknown error'
                    )}`
                );
                const peerAfterCollision = await ReadUpdatedPeerConnectedToken({
                    TypeName: typeName,
                    TypeId: accountType.ID,
                    AccountId: freshAccount.ID,
                    ExpectedUserId: account.UserID,
                    TokenRowId: tokenRow.ID,
                    InitialRefreshCount: initialRefreshCount,
                    SystemUser: systemUser,
                    NowMs: this.nowFn(),
                    MetadataProvider: metadataProvider,
                    AllowedScopes: allowedScopes,
                });
                if (peerAfterCollision) {
                    return { Token: peerAfterCollision, TerminalFailure: false };
                }
                if (rotatedRefreshToken) {
                    await RecordConnectedAccountRefreshFailure(
                        freshAccount,
                        'Error',
                        'Failed to persist rotated refresh token in vault. Please reconnect your account.',
                        systemUser,
                        metadataProvider
                    );
                    return { Token: null, TerminalFailure: true };
                }
            }

            freshAccount.LastRefreshedAt = now;
            freshAccount.ExpiresAt = newExpiresAt;
            freshAccount.LastError = null;
            const acctSaved = await freshAccount.Save();
            if (!acctSaved) {
                LogError(
                    `Failed to update refreshed expiry on connected account ${freshAccount.ID}: ${RedactOAuthSecrets(
                        freshAccount.LatestResult?.CompleteMessage ?? 'unknown error'
                    )}`
                );
            }

            const refreshedGrantedScopes = ParseScopeList(
                data.scope?.trim() || previousPayload.scope || freshAccount.GrantedScopes
            );
            return {
                Token: {
                    Provider: typeName,
                    AccountTypeCode: accountType.Code?.trim() || MapCommunicationProviderToAccountTypeCode(typeName),
                    TypeID: freshAccount.TypeID,
                    ConnectedAccountID: freshAccount.ID,
                    ExternalEmail: freshAccount.ExternalEmail?.trim() || null,
                    TenantId: freshAccount.TenantID?.trim() || null,
                    AccessToken: newAccessToken,
                    ExpiresAt: newExpiresAt,
                    AllowedScopes: allowedScopes,
                    GrantedScopes: refreshedGrantedScopes.length > 0 ? refreshedGrantedScopes : null,
                },
                TerminalFailure: false,
            };
        } catch (error) {
            const rawErr = error instanceof Error ? error.message : String(error);
            const redactedErr = RedactOAuthSecrets(rawErr);
            LogError(`Delegated OAuth token refresh failed for connected account ${account.ID}: ${redactedErr}`);
            if (!canFallbackToUnexpiredAccessToken) {
                await RecordConnectedAccountRefreshFailure(
                    account,
                    'Error',
                    `OAuth token refresh failed (${redactedErr.slice(0, MAX_OAUTH_ERROR_SNIPPET_LENGTH)}). Please reconnect your account.`,
                    systemUser,
                    metadataProvider
                );
            }
            return { Token: null, TerminalFailure: false };
        }
    }
}
