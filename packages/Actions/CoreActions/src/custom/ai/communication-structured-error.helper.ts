import type {
    ActionableCommand,
    BindingRequestStateHint,
    InvokeUICommand,
    OpenResourceCommand,
    RequestBindingCommand,
} from '@memberjunction/ai-core-plus';
import {
    type CommunicationErrorCode,
    type CommunicationStructuredError,
    ComputeMissingScopes,
    NormalizeProviderError,
    ParseScopeList,
} from '@memberjunction/communication-types';
import {
    MapCommunicationProviderToAccountTypeCode,
    MapCommunicationProviderToConnectedAccountProvider,
} from './user-delegated-oauth-helpers';

/** Standardized operation scope requirement categories for user-scoped email and calendar actions. */
export type CommunicationScopeCategory =
    | 'MailRead'
    | 'MailOrganize'
    | 'MailSend'
    | 'CalendarRead'
    | 'CalendarWrite';

/**
 * Returns the canonical OAuth scope(s) required by `providerName` for the requested operation category.
 */
export function ResolveRequiredScopesForOperation(
    providerName: string,
    category: CommunicationScopeCategory
): string[] {
    const typeCode = MapCommunicationProviderToAccountTypeCode(providerName);
    if (typeCode === 'microsoft365') {
        switch (category) {
            case 'MailRead':
                return ['Mail.Read'];
            case 'MailOrganize':
                return ['Mail.ReadWrite'];
            case 'MailSend':
                return ['Mail.Send'];
            case 'CalendarRead':
                return ['Calendars.Read'];
            case 'CalendarWrite':
                return ['Calendars.ReadWrite'];
        }
    }
    if (typeCode === 'google') {
        switch (category) {
            case 'MailRead':
                return ['https://www.googleapis.com/auth/gmail.readonly'];
            case 'MailOrganize':
                return ['https://www.googleapis.com/auth/gmail.modify'];
            case 'MailSend':
                return ['https://www.googleapis.com/auth/gmail.send'];
            case 'CalendarRead':
                return ['https://www.googleapis.com/auth/calendar.readonly'];
            case 'CalendarWrite':
                return ['https://www.googleapis.com/auth/calendar.events'];
        }
    }
    return [];
}

/**
 * Formats a human-friendly provider display name for inline chat buttons and messages.
 */
export function ResolveProviderDisplayLabel(providerNameOrCode: string | null | undefined): string {
    const mapped = MapCommunicationProviderToConnectedAccountProvider(providerNameOrCode);
    if (mapped) {
        return mapped;
    }
    const clean = (providerNameOrCode ?? '').trim();
    return clean || 'Connected Account';
}

/**
 * Builds a domain-agnostic `invoke:handler` actionable command targeting the registered
 * `'connected-accounts:oauth-consent'` client handler whenever a structured communication error
 * can be remediated via incremental OAuth consent, re-authentication, or connecting an account.
 */
export function BuildInvokeOAuthConsentCommand(
    structuredError: CommunicationStructuredError,
    onSuccessPrompt?: string
): InvokeUICommand | null {
    const remediation = structuredError.RemediationKind;
    if (
        remediation !== 'oauth_incremental_consent' &&
        remediation !== 'reauthenticate_account' &&
        remediation !== 'connect_account'
    ) {
        return null;
    }

    const accountTypeCode =
        structuredError.AccountTypeCode?.trim() ||
        MapCommunicationProviderToAccountTypeCode(structuredError.ProviderSlug) ||
        null;
    if (!accountTypeCode) {
        return null;
    }

    const displayName = ResolveProviderDisplayLabel(structuredError.ProviderSlug ?? accountTypeCode);
    const label =
        remediation === 'oauth_incremental_consent'
            ? `Grant ${displayName} Permissions`
            : remediation === 'reauthenticate_account'
              ? `Reconnect ${displayName}`
              : `Connect ${displayName}`;

    const command: InvokeUICommand = {
        type: 'invoke:handler',
        handler: 'connected-accounts:oauth-consent',
        label,
        icon: 'fa-key',
        variant: 'primary',
        params: {
            accountTypeCode,
            providerSlug: structuredError.ProviderSlug ?? accountTypeCode,
            requestedScopes: structuredError.MissingScopes ?? [],
            remediationKind: remediation,
        },
    };
    if (onSuccessPrompt && onSuccessPrompt.trim().length > 0) {
        command.onSuccessPrompt = onSuccessPrompt.trim();
    }
    return command;
}

/**
 * Builds an in-app `open:resource` navigation command pointing the user directly to the
 * calling agent's Connected Accounts tab (`My Agents → Agents` with `tab: 'connected-accounts'`)
 * when `AgentId` is known, or to the **My Connected Accounts** app otherwise.
 */
export function BuildOpenConnectedAccountsCommand(options?: {
    AgentId?: string | null;
    AgentName?: string | null;
    ProviderDisplayName?: string | null;
    Purpose?: 'grant_access' | 'update_scopes' | 'manage';
}): OpenResourceCommand {
    const cleanAgentId = options?.AgentId?.trim() || null;
    const cleanAgentName = options?.AgentName?.trim() || null;
    const cleanProvider = options?.ProviderDisplayName?.trim() || null;
    const purpose = options?.Purpose ?? 'manage';

    if (cleanAgentId) {
        let label: string;
        if (purpose === 'grant_access') {
            label = cleanAgentName && cleanProvider
                ? `Grant ${cleanAgentName} Access to ${cleanProvider}`
                : cleanProvider
                  ? `Grant Access to ${cleanProvider}`
                  : 'Grant Connected Account Access';
        } else if (purpose === 'update_scopes') {
            label = cleanAgentName && cleanProvider
                ? `Update ${cleanAgentName} ${cleanProvider} Permissions`
                : cleanProvider
                  ? `Update ${cleanProvider} Permissions`
                  : 'Update Connected Account Permissions';
        } else {
            label = cleanAgentName ? `Open ${cleanAgentName} Connected Accounts` : 'Open Connected Accounts';
        }
        return {
            type: 'open:resource',
            label,
            icon: 'fa-plug-circle-bolt',
            resourceType: 'NavItem',
            entityName: 'My Agents',
            resourceId: 'Agents',
            parameters: {
                agent: cleanAgentId,
                tab: 'connected-accounts',
            },
        };
    }

    return {
        type: 'open:resource',
        label: cleanProvider ? `Open My Connected Accounts (${cleanProvider})` : 'Open My Connected Accounts',
        icon: 'fa-plug-circle-bolt',
        resourceType: 'App',
        resourceId: 'My Connected Accounts',
    };
}

/**
 * Builds an in-app `open:resource` navigation command pointing to the agent's Governance tab
 * inside **My Agents → Agents** (`tab: 'governance'`).
 */
export function BuildOpenAgentGovernanceCommand(options?: {
    AgentId?: string | null;
    AgentName?: string | null;
    Label?: string;
}): OpenResourceCommand {
    const cleanAgentId = options?.AgentId?.trim() || null;
    const cleanAgentName = options?.AgentName?.trim() || null;
    const parameters: Record<string, string> = { tab: 'governance' };
    if (cleanAgentId) {
        parameters['agent'] = cleanAgentId;
    }
    return {
        type: 'open:resource',
        label:
            options?.Label?.trim() ||
            (cleanAgentName ? `Open ${cleanAgentName} Governance` : 'Open My Agents Governance'),
        icon: 'fa-shield-halved',
        resourceType: 'NavItem',
        entityName: 'My Agents',
        resourceId: 'Agents',
        parameters,
    };
}

const NON_USER_POLICY_FIELDS = new Set<string>(['CommunicationProviderPolicy', 'ConnectedAccountAccess']);

/**
 * Resolves the best 1-click {@link ActionableCommand} for a structured communication error:
 * - OAuth consent/reconnect/connect -> `invoke:handler` (`connected-accounts:oauth-consent`)
 * - Connected account binding denial -> `open:resource` (`My Agents → Agents` `tab: 'connected-accounts'` or `My Connected Accounts`)
 * - Agent governance policy denial -> `open:resource` (`My Agents → Agents` `tab: 'governance'`)
 */
export function BuildActionableCommandForStructuredError(
    structuredError: CommunicationStructuredError,
    options?: {
        OnSuccessPrompt?: string;
        AgentId?: string | null;
        AgentName?: string | null;
    }
): ActionableCommand | null {
    const oauthCmd = BuildInvokeOAuthConsentCommand(structuredError, options?.OnSuccessPrompt);
    if (oauthCmd) {
        return oauthCmd;
    }
    if (structuredError.RemediationKind !== 'update_agent_policy') {
        return null;
    }
    if (structuredError.PolicyField === 'ConnectedAccountBinding') {
        return BuildOpenConnectedAccountsCommand({
            AgentId: options?.AgentId,
            AgentName: options?.AgentName,
            ProviderDisplayName: structuredError.ProviderSlug
                ? ResolveProviderDisplayLabel(structuredError.ProviderSlug)
                : null,
            Purpose: structuredError.Code === 'INSUFFICIENT_PROVIDER_SCOPES' ? 'update_scopes' : 'grant_access',
        });
    }
    if (structuredError.PolicyField && NON_USER_POLICY_FIELDS.has(structuredError.PolicyField)) {
        return null;
    }
    return BuildOpenAgentGovernanceCommand({
        AgentId: options?.AgentId,
        AgentName: options?.AgentName,
    });
}

/**
 * Builds a standardized `CHANNEL_POLICY_BLOCKED` structured error for agent user policy denials.
 */
export function BuildPolicyBlockedStructuredError(params: {
    Message: string;
    PolicyField: string;
    CurrentPolicyMode?: string;
    RequiredPolicyMode?: string;
    UserActionMessage?: string;
}): CommunicationStructuredError {
    return {
        Code: 'CHANNEL_POLICY_BLOCKED',
        Message: params.Message,
        UserActionMessage:
            params.UserActionMessage ??
            `${params.Message} Update this setting in My Agents -> Governance if you want to permit it.`,
        RemediationKind: 'update_agent_policy',
        PolicyField: params.PolicyField,
        CurrentPolicyMode: params.CurrentPolicyMode,
        RequiredPolicyMode: params.RequiredPolicyMode,
    };
}

/**
 * Builds a standardized `INSUFFICIENT_PROVIDER_SCOPES` structured error when a preflight
 * or provider check detects missing OAuth write/read scopes on the user's connected account.
 */
export function BuildInsufficientScopesStructuredError(params: {
    ProviderName: string;
    AccountTypeCode?: string | null;
    GrantedScopes?: readonly string[] | null;
    MissingScopes: readonly string[];
    ActionDescription: string;
}): CommunicationStructuredError {
    const accountTypeCode =
        params.AccountTypeCode?.trim() || MapCommunicationProviderToAccountTypeCode(params.ProviderName) || undefined;
    const displayName = ResolveProviderDisplayLabel(params.ProviderName);
    const missing = [...params.MissingScopes];
    const granted = ParseScopeList(params.GrantedScopes);
    const scopeSummary = missing.length > 0 ? missing.join(', ') : 'required permissions';
    return {
        Code: 'INSUFFICIENT_PROVIDER_SCOPES',
        Message: `${displayName} OAuth connection is missing required scope(s) (${scopeSummary}) to ${params.ActionDescription}.`,
        UserActionMessage: `Grant additional ${displayName} permissions (${scopeSummary}) so I can ${params.ActionDescription}.`,
        ProviderSlug: accountTypeCode,
        AccountTypeCode: accountTypeCode,
        MissingScopes: missing,
        GrantedScopes: granted.length > 0 ? granted : undefined,
        RemediationKind: 'oauth_incremental_consent',
    };
}

/**
 * Normalizes and enriches a provider error result with known `AccountTypeCode`, `GrantedScopes`,
 * and computed `MissingScopes` so actions always emit actionable structured errors.
 */
export function EnrichProviderStructuredError(params: {
    ProviderName: string;
    ProviderStructuredError?: CommunicationStructuredError;
    RawErrorMessage?: string;
    AccountTypeCode?: string | null;
    GrantedScopes?: readonly string[] | null;
    RequiredScopes?: readonly string[];
    FallbackCode?: CommunicationErrorCode;
}): CommunicationStructuredError {
    const accountTypeCode =
        params.AccountTypeCode?.trim() || MapCommunicationProviderToAccountTypeCode(params.ProviderName) || undefined;
    const granted = ParseScopeList(params.GrantedScopes);
    const required = params.RequiredScopes ?? [];

    if (params.ProviderStructuredError) {
        const base = params.ProviderStructuredError;
        const effectiveGranted = base.GrantedScopes && base.GrantedScopes.length > 0 ? base.GrantedScopes : granted;
        let effectiveMissing = base.MissingScopes && base.MissingScopes.length > 0 ? base.MissingScopes : undefined;
        if (base.Code === 'INSUFFICIENT_PROVIDER_SCOPES' && required.length > 0) {
            const computed = ComputeMissingScopes(required, effectiveGranted);
            if (computed.length > 0) {
                effectiveMissing = computed;
            } else if (!effectiveMissing || effectiveMissing.length === 0) {
                effectiveMissing = [...required];
            }
        }
        return {
            ...base,
            ProviderSlug: base.ProviderSlug ?? accountTypeCode,
            AccountTypeCode: base.AccountTypeCode ?? accountTypeCode,
            GrantedScopes: effectiveGranted.length > 0 ? effectiveGranted : undefined,
            MissingScopes: effectiveMissing,
        };
    }

    const providerSlug =
        accountTypeCode === 'microsoft365'
            ? 'microsoft-graph'
            : accountTypeCode === 'google'
              ? 'gmail'
              : accountTypeCode ?? params.ProviderName.toLowerCase();

    const normalized = NormalizeProviderError({
        ProviderSlug: providerSlug,
        AccountTypeCode: accountTypeCode,
        Operation: 'CommunicationOperation',
        Channel: required.some((s) => /calendar/i.test(s)) ? 'Calendar' : 'Mail',
        Error: params.RawErrorMessage ?? 'Communication provider operation failed.',
        RequiredScopes: required,
        GrantedScopes: granted,
    });
    return {
        ...normalized,
        ProviderSlug: accountTypeCode ?? normalized.ProviderSlug,
        AccountTypeCode: accountTypeCode ?? normalized.AccountTypeCode,
    };
}

/**
 * Returns the standardized action `ResultCode` to expose for a structured provider error,
 * surfacing specific remediation codes while keeping `'PROVIDER_ERROR'` for generic failures.
 */
export function ResolveActionResultCodeForStructuredError(
    structuredError: CommunicationStructuredError
): string {
    switch (structuredError.Code) {
        case 'INSUFFICIENT_PROVIDER_SCOPES':
        case 'TOKEN_EXPIRED_REAUTH_REQUIRED':
        case 'ACCOUNT_NOT_CONNECTED':
        case 'CHANNEL_POLICY_BLOCKED':
        case 'FOLDER_NOT_FOUND':
        case 'APPROVAL_REQUIRED':
            return structuredError.Code;
        default:
            return 'PROVIDER_ERROR';
    }
}


/**
 * Builds a structured `request:binding` {@link RequestBindingCommand} from a
 * {@link CommunicationStructuredError} whenever the error can be self-remediated by the user
 * (unbound agent, missing OAuth scopes, expired/revoked token, or unconnected account).
 *
 * Returns `null` for organization/governance policy blocks (`CommunicationProviderPolicy`,
 * `ConnectedAccountAccess`, or non-binding `CHANNEL_POLICY_BLOCKED`) that a user cannot
 * self-approve via an inline binding card.
 */
export function BuildRequestBindingCommandForStructuredError(
    structuredError: CommunicationStructuredError,
    options?: {
        PrincipalId?: string;
        PrincipalName?: string;
        ConnectedAccountId?: string;
        OnSuccessPrompt?: string;
    }
): RequestBindingCommand | null {
    const isBindingDenial = structuredError.PolicyField === 'ConnectedAccountBinding';
    const isOAuthRemediable =
        structuredError.Code === 'INSUFFICIENT_PROVIDER_SCOPES' ||
        structuredError.Code === 'TOKEN_EXPIRED_REAUTH_REQUIRED' ||
        structuredError.Code === 'ACCOUNT_NOT_CONNECTED' ||
        structuredError.RemediationKind === 'oauth_incremental_consent' ||
        structuredError.RemediationKind === 'reauthenticate_account' ||
        structuredError.RemediationKind === 'connect_account';

    if (!isBindingDenial && !isOAuthRemediable) {
        return null;
    }

    const accountTypeCode =
        structuredError.AccountTypeCode?.trim() ||
        MapCommunicationProviderToAccountTypeCode(structuredError.ProviderSlug) ||
        null;
    if (!accountTypeCode) {
        return null;
    }

    const displayName = ResolveProviderDisplayLabel(structuredError.ProviderSlug ?? accountTypeCode);
    let stateHint: BindingRequestStateHint = 'ready_to_bind';
    if (isBindingDenial) {
        stateHint = 'ready_to_bind';
    } else if (
        structuredError.Code === 'INSUFFICIENT_PROVIDER_SCOPES' ||
        structuredError.RemediationKind === 'oauth_incremental_consent'
    ) {
        stateHint = 'expand_scopes';
    } else if (
        structuredError.Code === 'TOKEN_EXPIRED_REAUTH_REQUIRED' ||
        structuredError.RemediationKind === 'reauthenticate_account'
    ) {
        stateHint = 'reconnect_required';
    } else if (
        structuredError.Code === 'ACCOUNT_NOT_CONNECTED' ||
        structuredError.RemediationKind === 'connect_account'
    ) {
        stateHint = 'connect_and_bind';
    }

    const principalLabel = options?.PrincipalName?.trim();
    const label = principalLabel
        ? `Allow ${principalLabel} to access ${displayName}`
        : `Connect ${displayName}`;

    const requiredScopes = [...(structuredError.MissingScopes ?? [])];

    const cmd: RequestBindingCommand = {
        type: 'request:binding',
        label,
        provider: accountTypeCode,
        requiredScopes,
        reason: structuredError.UserActionMessage ?? structuredError.Message,
        principalType: 'agent',
        ...(options?.PrincipalId ? { principalId: options.PrincipalId } : {}),
        ...(principalLabel ? { principalName: principalLabel } : {}),
        ...(options?.ConnectedAccountId ? { connectedAccountId: options.ConnectedAccountId } : {}),
        detectedStateHint: stateHint,
        ...(options?.OnSuccessPrompt?.trim()
            ? { onSuccessPrompt: options.OnSuccessPrompt.trim() }
            : {}),
        origin: 'tool_error',
    };
    return cmd;
}
