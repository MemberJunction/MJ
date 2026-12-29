import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { EscapeSQLString, IndexByUUID, RegisterClass, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { IMetadataProvider, LogError, Metadata, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import {
    MJAIAgentRequestEntity,
    MJAIAgentUserPolicyEntity,
    MJAIBridgeAgentIdentityEntity,
    MJCommunicationProviderEntity,
    ResolveRequiredScopesForCommunicationChannel,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    type ActionableCommand,
    AgentUserPolicyEngine,
    COMMUNICATION_BASE_MESSAGE_TYPE_IDS,
    LoadAndResolveEffectiveChannelPolicy,
} from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import {
    ArchiveMessageParams,
    BaseCommunicationProvider,
    type CommunicationStructuredError,
    CreateCalendarEventParams,
    CreateFolderParams,
    DeleteMessageParams,
    FindMeetingTimesParams,
    GetEventsParams,
    GetFreeBusyParams,
    GetMessagesParams,
    ListFoldersParams,
    MarkAsReadParams,
    MoveMessageParams,
    ProcessedMessage,
    ResolveBatchMessageIDs,
    RespondToCalendarEventParams,
    UpdateCalendarEventParams,
    type VerifyMailboxAccessResult,
} from '@memberjunction/communication-types';
import {
    type BrokenDelegatedConnectionInfo,
    BuildDelegatedProviderCredentials,
    DefaultUserDelegatedOAuthTokenResolver,
    type DelegatedCommunicationProviderCredentials,
    type DelegatedOAuthResolutionDecision,
    FormatAgentNotBoundMessage,
    FormatInvalidBindingScopesMessage,
    FormatScopeDeniedMessage,
    type InspectBrokenDelegatedConnectionOptions,
    InspectDelegatedAccountScopes,
    IsDelegatedEmailDomainAllowed,
    type IUserDelegatedOAuthTokenResolver,
    MapCommunicationProviderToAccountTypeCode,
    MapCommunicationProviderToConnectedAccountProvider,
    RedactOAuthSecrets,
    type UserDelegatedOAuthToken,
} from './user-delegated-oauth-resolver';
import {
    BuildActionableCommandForStructuredError,
    BuildInsufficientScopesStructuredError,
    BuildOpenConnectedAccountsCommand,
    BuildPolicyBlockedStructuredError,
    type CommunicationScopeCategory,
    EnrichProviderStructuredError,
    ResolveActionResultCodeForStructuredError,
    ResolveProviderDisplayLabel,
    ResolveRequiredScopesForOperation,
} from './communication-structured-error.helper';
import { ReadProviderUserOAuthGates } from './communication-oauth-service';
import {
    type ApprovalBindingRecord,
    BuildApprovalBindingRecord,
    type CalendarApprovalBindingInput,
    type CommunicationApprovalBindingInput,
    type EmailApprovalBindingInput,
    type EmailApprovalOperation,
    FormatApprovalBindingTag,
    GetSafeActiveExecutingAgentID,
    ResolveAllowedApprovalAgentIds,
    ResolveCallerAnchoredTargetAgent,
    RunInBoundApprovalCreateScope,
    VerifyAndConsumeBoundApprovalRequest,
    type VerifyBoundApprovalResult,
} from './chief-of-staff-approval-helper';


/**
 * Result of evaluating whether the enterprise communication provider is permitted
 * and able to access a user's personal mailbox or utility agent inbox.
 */
export interface MailboxGateDecision {
    Allowed: boolean;
    TargetMailbox: string;
    UsingUtilityMailbox: boolean;
    UsingDelegatedOAuth?: boolean;
    ScopeMode: MJCommunicationProviderEntity['EnterpriseScopeMode'];
    ReasonCode:
        | 'ALLOWED_USER_DELEGATED_OAUTH'
        | 'ALLOWED_PERSONAL_MAILBOX'
        | 'ALLOWED_UTILITY_MAILBOX'
        | 'MISSING_USER_EMAIL'
        | 'DOMAIN_MISMATCH'
        | 'UTILITY_MAILBOXES_ONLY'
        | 'UTILITY_MAILBOX_NOT_CONFIGURED'
        | 'MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY'
        | 'AGENT_NOT_BOUND'
        | 'TOKEN_EXPIRED_REAUTH_REQUIRED'
        | 'INSUFFICIENT_PROVIDER_SCOPES'
        | 'ACCOUNT_NOT_CONNECTED'
        | 'PROVIDER_NOT_SUPPORTED';
    Message: string;
    CanReadMail: boolean;
    CanReadCalendar: boolean;
    /**
     * Per-request delegated credentials carrying the user's own OAuth access token.
     * Internal to execution; NEVER serialize into tool/action output reports.
     */
    DelegatedCredentials?: DelegatedCommunicationProviderCredentials;
    /** Canonical connected account type code (`'microsoft365'`, `'google'`) when delegated OAuth is active. */
    AccountTypeCode?: string | null;
    /** Non-secret granted OAuth scope list from the user's connected account / token. */
    GrantedScopes?: readonly string[] | null;
    /** Optional standardized structured error when the gate denies access. */
    StructuredError?: CommunicationStructuredError;
    /** Optional 1-click UI command emitted as `ActionableCommandJSON` so chat renders an inline CTA button. */
    ActionableCommand?: ActionableCommand;
}

/**
 * Normalized external scheduling availability slot from HubSpot Meetings API v3 or Calendly API v2.
 */
export interface ExternalSchedulingAvailabilitySlot {
    Source: 'HubSpot' | 'Calendly';
    StartTimeISO: string;
    EndTimeISO?: string;
    DurationMinutes?: number;
    BookingUrl?: string;
    EventTypeName?: string;
}

/**
 * Shared security gate and helper methods for Chief of Staff user-scoped Email, Calendar,
 * and External Scheduling actions.
 *
 * Security Invariants:
 * 1. User-scoped actions NEVER accept an arbitrary mailbox/email address from the LLM to act as.
 *    Personal mailbox operations are always hard-pinned to `params.ContextUser.Email`.
 * 2. Before accessing a personal mailbox via an enterprise provider (`Microsoft Graph` or `Gmail`),
 *    `EnterpriseMailboxSecurityGate` verifies:
 *    - `contextUser.Email` domain matches `provider.AllowedEmailDomains` (when configured)
 *    - `provider.EnterpriseScopeMode` allows personal mailboxes (`SecurityGroupScoped` or `TenantWide`),
 *      or falls back to the user's dedicated `MJ: AI Bridge Agent Identities` utility inbox when
 *      `EnterpriseScopeMode === 'UtilityMailboxesOnly'`
 *    - `provider.VerifyMailboxAccess` preflight succeeds for the requested channel (`Mail` or `Calendar`).
 */
const FORBIDDEN_CREDENTIAL_OVERRIDE_PARAM_NAMES = new Set<string>([
    'accesstoken',
    'delegatedaccesstoken',
    'delegatedcredentials',
    'credentials',
    'usedelegatedmeendpoint',
    'disableenvironmentfallback',
    'refreshtoken',
    'clientsecret',
    'clientid',
    'tenantid',
    'serviceaccountemail',
    'targetmailbox',
    'mailbox',
    'from',
]);

export abstract class BaseUserScopedCommunicationAction extends BaseAction {
    protected validateNoForbiddenOverrideParams(params: RunActionParams): ActionResultSimple | null {
        for (const param of params.Params) {
            const key = param.Name.trim().toLowerCase();
            if (!FORBIDDEN_CREDENTIAL_OVERRIDE_PARAM_NAMES.has(key)) {
                continue;
            }
            const hasValue =
                param.Value != null &&
                (typeof param.Value !== 'string' || param.Value.trim().length > 0);
            if (hasValue) {
                return {
                    Success: false,
                    ResultCode: 'FORBIDDEN_PARAMETER_OVERRIDE',
                    Message: `Parameter '${param.Name}' is rejected because user-scoped actions cannot accept caller-supplied credentials or mailbox overrides.`,
                    Params: params.Params,
                };
            }
        }
        return null;
    }
    protected getParamValue(params: RunActionParams, name: string): unknown {
        const found = params.Params.find((p) => p.Name.trim().toLowerCase() === name.trim().toLowerCase());
        return found?.Value;
    }

    protected getStringParam(params: RunActionParams, name: string): string | null {
        const val = this.getParamValue(params, name);
        if (val == null) return null;
        const str = String(val).trim();
        return str.length > 0 ? str : null;
    }

    protected getBooleanParam(params: RunActionParams, name: string): boolean | null {
        const val = this.getParamValue(params, name);
        if (val == null || val === '') return null;
        if (typeof val === 'boolean') return val;
        if (typeof val === 'string') {
            const lower = val.trim().toLowerCase();
            if (lower === 'true' || lower === '1' || lower === 'yes') return true;
            if (lower === 'false' || lower === '0' || lower === 'no') return false;
        }
        return null;
    }

    protected getNumericParam(params: RunActionParams, name: string): number | null {
        const val = this.getParamValue(params, name);
        if (val == null || val === '') return null;
        const num = Number(val);
        return Number.isFinite(num) ? num : null;
    }

    protected parseStringArrayParam(params: RunActionParams, name: string): string[] {
        const val = this.getParamValue(params, name);
        if (Array.isArray(val)) {
            return val.map((v) => String(v).trim()).filter((v) => v.length > 0);
        }
        if (typeof val === 'string' && val.trim().length > 0) {
            const parsed = SafeJSONParse<unknown>(val);
            if (Array.isArray(parsed)) {
                return parsed.map((v) => String(v).trim()).filter((v) => v.length > 0);
            }
            return val
                .split(',')
                .map((s) => s.trim())
                .filter((s) => s.length > 0);
        }
        return [];
    }

    protected setOutputParam(params: RunActionParams, name: string, value: unknown): void {
        const existing = params.Params.find((p) => p.Name.trim().toLowerCase() === name.trim().toLowerCase());
        if (existing) {
            existing.Value = value;
        } else {
            params.Params.push({
                Name: name,
                Value: value,
                Type: 'Output',
            });
        }
    }

    /**
     * Attaches standardized structured error metadata (`ErrorCode`, `StructuredErrorJSON`, and
     * when remediable via OAuth consent/reconnect or in-app navigation, `ActionableCommandJSON`)
     * onto action output params.
     */
    protected attachStructuredError(
        params: RunActionParams,
        structuredError: CommunicationStructuredError,
        onSuccessPrompt?: string,
        commandOverride?: ActionableCommand
    ): void {
        this.setOutputParam(params, 'ErrorCode', structuredError.Code);
        this.setOutputParam(params, 'StructuredErrorJSON', JSON.stringify(structuredError));
        const callingAgentId = this.resolveCallingAgentId(params);
        const command =
            commandOverride ??
            BuildActionableCommandForStructuredError(structuredError, {
                OnSuccessPrompt: onSuccessPrompt,
                AgentId: callingAgentId,
                AgentName: this.resolveAgentDisplayName(callingAgentId),
            });
        if (command) {
            this.setOutputParam(params, 'ActionableCommandJSON', JSON.stringify(command));
        }
    }

    /**
     * Builds a failed `ActionResultSimple` enriched with standardized structured error outputs
     * (`ErrorCode`, `StructuredErrorJSON`, and optional `ActionableCommandJSON`).
     */
    protected buildStructuredFailureResult(
        params: RunActionParams,
        structuredError: CommunicationStructuredError,
        options?: {
            ResultCodeOverride?: string;
            MessageOverride?: string;
            OnSuccessPrompt?: string;
            ActionableCommandOverride?: ActionableCommand;
        }
    ): ActionResultSimple {
        this.attachStructuredError(
            params,
            structuredError,
            options?.OnSuccessPrompt,
            options?.ActionableCommandOverride
        );
        return {
            Success: false,
            ResultCode: options?.ResultCodeOverride ?? ResolveActionResultCodeForStructuredError(structuredError),
            Message: options?.MessageOverride ?? structuredError.UserActionMessage ?? structuredError.Message,
            Params: params.Params,
        };
    }

    /**
     * Converts a denied {@link MailboxGateDecision} into an {@link ActionResultSimple}, surfacing
     * structured OAuth/auth/binding/connection ResultCodes (`AGENT_NOT_BOUND`,
     * `INSUFFICIENT_PROVIDER_SCOPES`, `TOKEN_EXPIRED_REAUTH_REQUIRED`, `ACCOUNT_NOT_CONNECTED`)
     * instead of masking them as tenant policy denials while preserving `gate.ReasonCode` for true
     * tenant/policy blocks.
     */
    protected buildGateFailureResult(
        params: RunActionParams,
        gate: MailboxGateDecision,
        onSuccessPrompt: string
    ): ActionResultSimple {
        if (gate.StructuredError) {
            this.attachStructuredError(params, gate.StructuredError, onSuccessPrompt, gate.ActionableCommand);
        } else if (gate.ActionableCommand) {
            this.setOutputParam(params, 'ActionableCommandJSON', JSON.stringify(gate.ActionableCommand));
        }
        if (gate.ReasonCode === 'AGENT_NOT_BOUND') {
            return {
                Success: false,
                ResultCode: 'AGENT_NOT_BOUND',
                Message: gate.Message,
                Params: params.Params,
            };
        }
        const structuredCode = gate.StructuredError?.Code;
        const useStructuredResultCode =
            structuredCode === 'INSUFFICIENT_PROVIDER_SCOPES' ||
            structuredCode === 'TOKEN_EXPIRED_REAUTH_REQUIRED' ||
            structuredCode === 'ACCOUNT_NOT_CONNECTED';
        return {
            Success: false,
            ResultCode:
                useStructuredResultCode && gate.StructuredError
                    ? ResolveActionResultCodeForStructuredError(gate.StructuredError)
                    : gate.ReasonCode,
            Message: gate.Message,
            Params: params.Params,
        };
    }

    /**
     * Pre-checks known granted OAuth scopes on a delegated connected account before executing
     * a write operation so missing scopes fail fast with an inline incremental-consent command.
     */
    protected checkDelegatedScopesBeforeOperation(
        params: RunActionParams,
        gate: MailboxGateDecision,
        providerName: string,
        scopeCategory: CommunicationScopeCategory,
        actionDescription: string,
        onSuccessPrompt: string
    ): ActionResultSimple | null {
        if (!gate.UsingDelegatedOAuth || !gate.GrantedScopes || gate.GrantedScopes.length === 0) {
            return null;
        }
        const requiredScopes = ResolveRequiredScopesForOperation(providerName, scopeCategory);
        if (requiredScopes.length === 0) {
            return null;
        }
        const inspection = InspectDelegatedAccountScopes(gate.GrantedScopes, requiredScopes);
        if (inspection.HasAllRequired) {
            return null;
        }
        const structuredError = BuildInsufficientScopesStructuredError({
            ProviderName: providerName,
            AccountTypeCode: gate.AccountTypeCode,
            GrantedScopes: inspection.GrantedScopes,
            MissingScopes: inspection.MissingScopes,
            ActionDescription: actionDescription,
        });
        return this.buildStructuredFailureResult(params, structuredError, {
            OnSuccessPrompt: onSuccessPrompt,
        });
    }

    /**
     * Extracts trusted runtime caller identity (`AgentID` / `ApplicationID`) exclusively from
     * server-stamped `params.Context` — NEVER from LLM-supplied `params.Params`.
     */
    protected resolveTrustedCallerIdentity(params: RunActionParams): {
        AgentId: string | null;
        ApplicationId: string | null;
    } {
        const ctx = params.Context as { AgentID?: unknown; ApplicationID?: unknown } | undefined;
        const ctxAgentId = typeof ctx?.AgentID === 'string' && ctx.AgentID.trim().length > 0 ? ctx.AgentID.trim() : null;
        const activeEngineAgentId = GetSafeActiveExecutingAgentID();
        const appId =
            typeof ctx?.ApplicationID === 'string' && ctx.ApplicationID.trim().length > 0
                ? ctx.ApplicationID.trim()
                : null;
        return { AgentId: ctxAgentId ?? activeEngineAgentId, ApplicationId: appId };
    }

    protected async resolveAgentAndUserPolicy(
        params: RunActionParams,
        contextUser: UserInfo
    ): Promise<{ agentId: string | null; policy: MJAIAgentUserPolicyEntity | null; errorResult?: ActionResultSimple }> {
        await AIEngine.Instance.Config(false, contextUser);
        const callingAgentId = this.resolveCallingAgentId(params);
        const allAgents = AIEngine.Instance.Agents ?? [];
        const resolution = ResolveCallerAnchoredTargetAgent({
            Agents: allAgents,
            CallingAgentId: callingAgentId,
            ExplicitAgentId: this.getStringParam(params, 'AgentID'),
            ExplicitAgentName: this.getStringParam(params, 'AgentName'),
            DefaultAgentName: 'Chief of Staff',
            ResolveByName:
                typeof AIEngine.Instance.ResolveAgentForUser === 'function'
                    ? (name) => AIEngine.Instance.ResolveAgentForUser(name, contextUser)
                    : undefined,
        });
        if (resolution.Status === 'denied') {
            return {
                agentId: null,
                policy: null,
                errorResult: {
                    Success: false,
                    ResultCode: resolution.ResultCode,
                    Message: resolution.Message,
                    Params: params.Params,
                },
            };
        }
        if (resolution.Status !== 'resolved') {
            return { agentId: null, policy: null };
        }
        const agent = resolution.Agent;

        // Resolve the full BaseAgentID prototype inheritance chain (root -> ... -> leaf) so derived
        // instances like Pepper, Jarvis, and Cato enforce ancestor policy ceilings AND their own policy.
        const chainIds = this.resolveAgentChainIds(agent.ID);
        const engine = AgentUserPolicyEngine.Instance;
        const policies: MJAIAgentUserPolicyEntity[] = [];

        for (const chainAgentId of chainIds) {
            const lookup = await engine.ResolvePolicyForAgentAndUser(chainAgentId, contextUser.ID, contextUser, {
                provider: params.Provider,
            });
            if (lookup.status === 'error') {
                throw new Error(`Failed to verify user communication policy: ${lookup.errorMessage}`);
            }
            if (lookup.status === 'found' && lookup.policy) {
                policies.push(lookup.policy);
            }
        }

        const effectivePolicy =
            policies.length === 0
                ? null
                : policies.length === 1
                  ? policies[0]
                  : engine.IntersectPolicies(policies);
        return { agentId: agent.ID, policy: effectivePolicy };
    }

    /**
     * Resolves the ordered `[rootAgentId, ..., leafAgentId]` inheritance chain for `agentId`.
     * Uses `AIEngine.Instance.GetAgentInheritanceChain` when available, falling back to a direct
     * `BaseAgentID` walk over `AIEngine.Instance.Agents` for lightweight test mocks.
     */
    private resolveAgentChainIds(agentId: string): string[] {
        if (typeof AIEngine.Instance.GetAgentInheritanceChain === 'function') {
            const chain = AIEngine.Instance.GetAgentInheritanceChain(agentId);
            if (Array.isArray(chain) && chain.length > 0) {
                return chain.map((a) => a.ID);
            }
        }

        const allAgents = AIEngine.Instance.Agents ?? [];
        const agentsById = IndexByUUID(allAgents);
        const orderedFromLeaf: string[] = [];
        const visited = new UUIDSet();
        let currentId: string | null | undefined = agentId;

        while (currentId) {
            if (visited.Has(currentId)) {
                break;
            }
            visited.Add(currentId);
            orderedFromLeaf.push(currentId);
            const current = agentsById.Get(currentId);
            currentId = current?.BaseAgentID ?? null;
        }

        return orderedFromLeaf.reverse();
    }

    protected async findUserUtilityMailbox(
        contextUser: UserInfo,
        agentId: string | null,
        provider?: IMetadataProvider
    ): Promise<MJAIBridgeAgentIdentityEntity | null> {
        try {
            const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
            const safeUserId = EscapeSQLString(contextUser.ID);
            const filterParts = [
                `UserID='${safeUserId}'`,
                `IdentityType='Email'`,
                `IsActive=1`,
            ];
            if (agentId) {
                const safeAgentId = EscapeSQLString(agentId);
                filterParts.push(`AgentID='${safeAgentId}'`);
            }
            const res = await rv.RunView<MJAIBridgeAgentIdentityEntity>(
                {
                    EntityName: 'MJ: AI Bridge Agent Identities',
                    ExtraFilter: filterParts.join(' AND '),
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'entity_object',
                },
                contextUser
            );
            if (res.Success && res.Results.length > 0) {
                return res.Results[0];
            }
        } catch (error) {
            LogError(
                `Non-fatal failure querying MJ: AI Bridge Agent Identities for user ${contextUser.ID}: ${RedactOAuthSecrets(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
        }
        return null;
    }

    public static IsEmailDomainAllowed(email: string, allowedDomainsRaw: string | null | undefined): boolean {
        return IsDelegatedEmailDomainAllowed(email, allowedDomainsRaw);
    }

    /**
     * Optional injectable resolver for looking up a user's personal delegated OAuth token
     * (used by tests or host overrides; defaults to {@link DefaultUserDelegatedOAuthTokenResolver}).
     */
    public static DelegatedOAuthResolver: IUserDelegatedOAuthTokenResolver | null = null;

    protected resolveCallingAgentId(params: RunActionParams): string | null {
        return this.resolveTrustedCallerIdentity(params).AgentId;
    }

    protected async resolveDelegatedOAuthToken(
        providerName: string,
        contextUser: UserInfo,
        channel: 'Mail' | 'Calendar',
        metadataProvider?: IMetadataProvider,
        trustedCaller?: { AgentId?: string | null; ApplicationId?: string | null }
    ): Promise<UserDelegatedOAuthToken | null> {
        const decision = await this.resolveDelegatedOAuthDecision(
            providerName,
            contextUser,
            channel,
            metadataProvider,
            trustedCaller
        );
        return decision.Status === 'resolved' ? decision.Token : null;
    }

    protected async resolveDelegatedOAuthDecision(
        providerName: string,
        contextUser: UserInfo,
        channel: 'Mail' | 'Calendar',
        metadataProvider?: IMetadataProvider,
        trustedCaller?: { AgentId?: string | null; ApplicationId?: string | null }
    ): Promise<DelegatedOAuthResolutionDecision> {
        const trustedAgentId = trustedCaller?.AgentId?.trim() || null;
        const trustedAppId = trustedCaller?.ApplicationId?.trim() || null;
        // Fail closed when no server-stamped caller identity is present: LLM tool inputs cannot choose a binding.
        if (!trustedAgentId && !trustedAppId) {
            const hasAccount = await this.hasNonDisconnectedPersonalAccount(
                providerName,
                contextUser,
                metadataProvider
            );
            return hasAccount
                ? { Status: 'denied', Reason: 'missing_caller_identity' }
                : { Status: 'no_account' };
        }
        const resolver =
            BaseUserScopedCommunicationAction.DelegatedOAuthResolver ??
            new DefaultUserDelegatedOAuthTokenResolver();
        const opts = {
            AgentId: trustedAgentId,
            ApplicationId: trustedAppId,
            RequiredScopes: ResolveRequiredScopesForCommunicationChannel(providerName, channel),
            RequireExplicitBinding: true,
        };
        if (typeof resolver.ResolveTokenDecisionForCommunicationProvider === 'function') {
            return resolver.ResolveTokenDecisionForCommunicationProvider(
                providerName,
                contextUser,
                metadataProvider,
                opts
            );
        }
        const token = await resolver.ResolveTokenForCommunicationProvider(
            providerName,
            contextUser,
            metadataProvider,
            opts
        );
        if (token) {
            return { Status: 'resolved', Token: token };
        }
        const hasAccount = await this.hasNonDisconnectedPersonalAccount(
            providerName,
            contextUser,
            metadataProvider
        );
        return hasAccount
            ? { Status: 'denied', Reason: 'delegated_oauth_denied' }
            : { Status: 'no_account' };
    }

    private async hasNonDisconnectedPersonalAccount(
        providerName: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<boolean> {
        const connectedType = MapCommunicationProviderToConnectedAccountProvider(providerName);
        if (!connectedType || !contextUser?.ID?.trim()) {
            return false;
        }
        try {
            const systemUser =
                (metadataProvider ? await WellKnownUserSource.Instance.GetSystemUser(metadataProvider) : null) ??
                UserCache.Instance.GetSystemUser() ??
                null;
            if (!systemUser) {
                return false;
            }
            const rv = metadataProvider ? RunView.FromMetadataProvider(metadataProvider) : new RunView();
            const res = await rv.RunView<{ ID: string; Status?: string }>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                    ExtraFilter: `UserID='${EscapeSQLString(contextUser.ID)}' AND Type='${EscapeSQLString(connectedType)}' AND Status<>'Disconnected'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                systemUser
            );
            return Boolean(
                res.Success &&
                    res.Results.some(
                        (acct) =>
                            typeof acct.Status === 'string' &&
                            acct.Status.trim().length > 0 &&
                            acct.Status !== 'Disconnected'
                    )
            );
        } catch {
            return false;
        }
    }

    protected resolveAgentDisplayName(agentId: string | null | undefined): string | null {
        const cleanId = agentId?.trim();
        if (!cleanId) {
            return null;
        }
        const agents = AIEngine.Instance?.Agents;
        if (!Array.isArray(agents)) {
            return null;
        }
        const match = agents.find((a) => UUIDsEqual(a.ID, cleanId));
        return match?.Name?.trim() || null;
    }

    protected async inspectBrokenDelegatedConnection(
        providerName: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider,
        options?: InspectBrokenDelegatedConnectionOptions
    ): Promise<BrokenDelegatedConnectionInfo | null> {
        const resolver =
            BaseUserScopedCommunicationAction.DelegatedOAuthResolver ??
            new DefaultUserDelegatedOAuthTokenResolver();
        if (typeof resolver.InspectBrokenDelegatedConnection !== 'function') {
            return null;
        }
        return resolver.InspectBrokenDelegatedConnection(providerName, contextUser, metadataProvider, options);
    }

    /** Strips sensitive delegated credentials before exposing a gate decision in action output reports. */
    protected sanitizeGateForReport(gate: MailboxGateDecision): Omit<MailboxGateDecision, 'DelegatedCredentials'> {
        return {
            Allowed: gate.Allowed,
            TargetMailbox: gate.TargetMailbox,
            UsingUtilityMailbox: gate.UsingUtilityMailbox,
            UsingDelegatedOAuth: Boolean(gate.UsingDelegatedOAuth),
            ScopeMode: gate.ScopeMode,
            ReasonCode: gate.ReasonCode,
            Message: gate.Message,
            CanReadMail: gate.CanReadMail,
            CanReadCalendar: gate.CanReadCalendar,
            ...(gate.ActionableCommand ? { ActionableCommand: gate.ActionableCommand } : {}),
        };
    }

    /**
     * Converts a non-resolved {@link DelegatedOAuthResolutionDecision} into a truthful fail-closed
     * {@link MailboxGateDecision}, ensuring binding/scope/policy denials NEVER fall through to
     * misleading `"token is currently refreshing or unavailable"` errors.
     */
    private async buildDeniedDelegatedOAuthGate(params: {
        ProviderName: string;
        Channel: 'Mail' | 'Calendar';
        ContextUser: UserInfo;
        UserEmail: string;
        ScopeMode: MJCommunicationProviderEntity['EnterpriseScopeMode'];
        DelegatedDecision: Exclude<DelegatedOAuthResolutionDecision, { readonly Status: 'resolved' }>;
        TargetAgentId: string | null;
        TrustedCaller?: { AgentId?: string | null; ApplicationId?: string | null };
        MetadataProvider?: IMetadataProvider;
    }): Promise<MailboxGateDecision | null> {
        const {
            ProviderName,
            Channel,
            ContextUser,
            UserEmail,
            ScopeMode,
            DelegatedDecision,
            TargetAgentId,
            TrustedCaller,
            MetadataProvider,
        } = params;
        const agentName = this.resolveAgentDisplayName(TargetAgentId);
        const requiredScopes = ResolveRequiredScopesForCommunicationChannel(ProviderName, Channel);

        if (DelegatedDecision.Status === 'denied') {
            const directGate = this.buildDirectDeniedReasonGate({
                ProviderName,
                ProviderDisplayName: ResolveProviderDisplayLabel(DelegatedDecision.Provider ?? ProviderName),
                AccountTypeCode:
                    DelegatedDecision.AccountTypeCode?.trim() ||
                    MapCommunicationProviderToAccountTypeCode(ProviderName) ||
                    null,
                Channel,
                UserEmail,
                ScopeMode,
                DenialReason: DelegatedDecision.Reason,
                TargetAgentId,
                AgentName: agentName,
                GrantedScopes: DelegatedDecision.GrantedScopes ?? null,
                MissingScopes: DelegatedDecision.MissingScopes ?? null,
                RequiredScopes: DelegatedDecision.RequiredScopes ?? requiredScopes,
            });
            if (directGate) {
                return directGate;
            }
        }

        const broken = await this.inspectBrokenDelegatedConnection(ProviderName, ContextUser, MetadataProvider, {
            DenialReason: DelegatedDecision.Status === 'denied' ? DelegatedDecision.Reason : null,
            ConnectedAccountID: DelegatedDecision.Status === 'denied' ? (DelegatedDecision.ConnectedAccountID ?? null) : null,
            AgentId: TrustedCaller?.AgentId ?? TargetAgentId,
            AgentName: agentName,
            ApplicationId: TrustedCaller?.ApplicationId ?? null,
            RequiredScopes: requiredScopes,
            RequireExplicitBinding: true,
        });
        if (broken) {
            return this.buildBrokenConnectionGate({
                ProviderName,
                Channel,
                UserEmail,
                ScopeMode,
                Broken: broken,
                WasExplicitlyDenied: DelegatedDecision.Status === 'denied',
                TargetAgentId,
                AgentName: agentName,
                RequiredScopes: requiredScopes,
            });
        }

        if (DelegatedDecision.Status === 'denied') {
            return this.buildFallbackDeniedGate({
                ProviderName,
                UserEmail,
                ScopeMode,
                Reason: DelegatedDecision.Reason,
            });
        }

        return null;
    }

    /**
     * Handles binding, scope, and org-policy denial reasons directly without re-running token vault
     * inspection so truthful errors and 1-click navigation CTAs are emitted immediately.
     */
    private buildDirectDeniedReasonGate(params: {
        ProviderName: string;
        ProviderDisplayName: string;
        AccountTypeCode: string | null;
        Channel: 'Mail' | 'Calendar';
        UserEmail: string;
        ScopeMode: MJCommunicationProviderEntity['EnterpriseScopeMode'];
        DenialReason: string;
        TargetAgentId: string | null;
        AgentName: string | null;
        GrantedScopes: readonly string[] | null;
        MissingScopes: readonly string[] | null;
        RequiredScopes: readonly string[];
    }): MailboxGateDecision | null {
        const base = {
            Allowed: false as const,
            TargetMailbox: params.UserEmail,
            UsingUtilityMailbox: false,
            UsingDelegatedOAuth: true,
            ScopeMode: params.ScopeMode,
            CanReadMail: false,
            CanReadCalendar: false,
            AccountTypeCode: params.AccountTypeCode,
            GrantedScopes: params.GrantedScopes,
        };

        if (
            params.DenialReason === 'not_bound_or_disabled' ||
            params.DenialReason === 'binding_required' ||
            params.DenialReason === 'invalid_binding_scopes' ||
            params.DenialReason === 'scope_denied'
        ) {
            return this.buildBindingOrScopeDeniedGate(base, params);
        }
        return this.buildOrgOrCallerPolicyDeniedGate(base, params.ProviderDisplayName, params.DenialReason);
    }

    private buildBindingOrScopeDeniedGate(
        base: Omit<MailboxGateDecision, 'ReasonCode' | 'Message' | 'StructuredError' | 'ActionableCommand'>,
        params: {
            ProviderDisplayName: string;
            AccountTypeCode: string | null;
            Channel: 'Mail' | 'Calendar';
            DenialReason: string;
            TargetAgentId: string | null;
            AgentName: string | null;
            GrantedScopes: readonly string[] | null;
            MissingScopes: readonly string[] | null;
            RequiredScopes: readonly string[];
        }
    ): MailboxGateDecision {
        const { ProviderDisplayName, AccountTypeCode, Channel, DenialReason, TargetAgentId, AgentName, GrantedScopes } = params;
        if (DenialReason === 'scope_denied') {
            const reportedScopes =
                params.MissingScopes && params.MissingScopes.length > 0
                    ? [...params.MissingScopes]
                    : params.RequiredScopes.length > 0
                      ? [...params.RequiredScopes]
                      : [];
            const message = FormatScopeDeniedMessage(ProviderDisplayName, reportedScopes, AgentName, Channel.toLowerCase());
            return {
                ...base,
                ReasonCode: 'INSUFFICIENT_PROVIDER_SCOPES',
                Message: message,
                StructuredError: {
                    Code: 'INSUFFICIENT_PROVIDER_SCOPES',
                    Message: message,
                    UserActionMessage: message,
                    ProviderSlug: AccountTypeCode ?? undefined,
                    AccountTypeCode: AccountTypeCode ?? undefined,
                    MissingScopes: reportedScopes,
                    GrantedScopes: GrantedScopes ? [...GrantedScopes] : undefined,
                    RemediationKind: 'update_agent_policy',
                    PolicyField: 'ConnectedAccountBinding',
                },
                ActionableCommand: BuildOpenConnectedAccountsCommand({
                    AgentId: TargetAgentId,
                    AgentName,
                    ProviderDisplayName,
                    Purpose: 'update_scopes',
                }),
            };
        }

        const isInvalidScopes = DenialReason === 'invalid_binding_scopes';
        const message = isInvalidScopes
            ? FormatInvalidBindingScopesMessage(ProviderDisplayName, AgentName)
            : FormatAgentNotBoundMessage(ProviderDisplayName, AgentName);
        return {
            ...base,
            ReasonCode: 'AGENT_NOT_BOUND',
            Message: message,
            StructuredError: {
                ...BuildPolicyBlockedStructuredError({
                    Message: message,
                    PolicyField: 'ConnectedAccountBinding',
                    UserActionMessage: message,
                }),
                ProviderSlug: AccountTypeCode ?? undefined,
                AccountTypeCode: AccountTypeCode ?? undefined,
            },
            ActionableCommand: BuildOpenConnectedAccountsCommand({
                AgentId: TargetAgentId,
                AgentName,
                ProviderDisplayName,
                Purpose: isInvalidScopes ? 'update_scopes' : 'grant_access',
            }),
        };
    }

    private buildOrgOrCallerPolicyDeniedGate(
        base: Omit<MailboxGateDecision, 'ReasonCode' | 'Message' | 'StructuredError' | 'ActionableCommand'>,
        providerDisplayName: string,
        denialReason: string
    ): MailboxGateDecision | null {
        const orgPolicyGate = (message: string, policyField: string): MailboxGateDecision => ({
            ...base,
            ReasonCode: 'MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY',
            Message: message,
            StructuredError: BuildPolicyBlockedStructuredError({
                Message: message,
                PolicyField: policyField,
                UserActionMessage: message,
            }),
        });

        switch (denialReason) {
            case 'type_disabled':
                return orgPolicyGate(
                    `Use of personal '${providerDisplayName}' OAuth connections is disabled for this organization.`,
                    'CommunicationProviderPolicy'
                );
            case 'communication_provider_policy_denied':
                return orgPolicyGate(
                    `Your connected '${providerDisplayName}' account is blocked by organization communication policy (domain, tenant, or delegated OAuth restriction).`,
                    'CommunicationProviderPolicy'
                );
            case 'missing_caller_identity':
            case 'owner_mismatch':
                return orgPolicyGate(
                    `Access to your connected '${providerDisplayName}' account was denied (${denialReason}); enterprise credential fallback is blocked.`,
                    'ConnectedAccountAccess'
                );
            case 'binding_lookup_failed':
            case 'account_lookup_failed':
            case 'system_user_unavailable':
            case 'type_not_found':
                return orgPolicyGate(
                    `Unable to verify personal '${providerDisplayName}' OAuth access (${denialReason}); refusing silent organization fallback.`,
                    'CommunicationProviderPolicy'
                );
            default:
                return null;
        }
    }

    private buildBrokenConnectionGate(params: {
        ProviderName: string;
        Channel: 'Mail' | 'Calendar';
        UserEmail: string;
        ScopeMode: MJCommunicationProviderEntity['EnterpriseScopeMode'];
        Broken: BrokenDelegatedConnectionInfo;
        WasExplicitlyDenied: boolean;
        TargetAgentId: string | null;
        AgentName: string | null;
        RequiredScopes: readonly string[];
    }): MailboxGateDecision {
        const {
            ProviderName,
            Channel,
            UserEmail,
            ScopeMode,
            Broken,
            WasExplicitlyDenied,
            TargetAgentId,
            AgentName,
            RequiredScopes,
        } = params;
        const brokenTypeCode =
            Broken.AccountTypeCode?.trim() ||
            MapCommunicationProviderToAccountTypeCode(ProviderName) ||
            undefined;

        if (Broken.DenialReason) {
            const directFromBroken = this.buildDirectDeniedReasonGate({
                ProviderName,
                ProviderDisplayName: ResolveProviderDisplayLabel(Broken.Provider ?? ProviderName),
                AccountTypeCode: brokenTypeCode ?? null,
                Channel,
                UserEmail,
                ScopeMode,
                DenialReason: Broken.DenialReason,
                TargetAgentId,
                AgentName,
                GrantedScopes: Broken.GrantedScopes ?? null,
                MissingScopes: Broken.MissingScopes ?? null,
                RequiredScopes,
            });
            if (directFromBroken) {
                return directFromBroken;
            }
        }

        const brokenMessage =
            Broken.FailureDetail?.trim() ||
            `Your personal '${ProviderName}' OAuth connection is in '${Broken.Status}' state and could not be refreshed${Broken.LastError ? ` (${Broken.LastError})` : ''}. Please reconnect your account in My Connected Accounts.`;
        const isPolicyBlocked =
            Broken.Status === 'Connected' &&
            Boolean(Broken.FailureDetail) &&
            /disabled for this organization|organization communication policy/i.test(Broken.FailureDetail ?? '');
        const isTransientInfra =
            Boolean(Broken.FailureDetail) &&
            ((Broken.Status === 'Connected' && /currently refreshing|\blease\b/i.test(Broken.FailureDetail ?? '')) ||
                /unable to verify personal/i.test(Broken.FailureDetail ?? ''));
        const brokenStructuredError: CommunicationStructuredError =
            isPolicyBlocked || isTransientInfra
                ? BuildPolicyBlockedStructuredError({
                      Message: brokenMessage,
                      PolicyField: 'CommunicationProviderPolicy',
                      UserActionMessage: brokenMessage,
                  })
                : {
                      Code: 'TOKEN_EXPIRED_REAUTH_REQUIRED',
                      Message: brokenMessage,
                      UserActionMessage: `Your ${ResolveProviderDisplayLabel(ProviderName)} connection has expired or needs re-authentication. Reconnect your account to continue.`,
                      ProviderSlug: brokenTypeCode,
                      AccountTypeCode: brokenTypeCode,
                      GrantedScopes: Broken.GrantedScopes ? [...Broken.GrantedScopes] : undefined,
                      RemediationKind: 'reauthenticate_account',
                  };
        return {
            Allowed: false,
            TargetMailbox: UserEmail,
            UsingUtilityMailbox: false,
            UsingDelegatedOAuth: WasExplicitlyDenied,
            ScopeMode,
            ReasonCode:
                brokenStructuredError.Code === 'TOKEN_EXPIRED_REAUTH_REQUIRED'
                    ? 'TOKEN_EXPIRED_REAUTH_REQUIRED'
                    : 'MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY',
            Message: brokenMessage,
            CanReadMail: false,
            CanReadCalendar: false,
            AccountTypeCode: brokenTypeCode ?? null,
            GrantedScopes: Broken.GrantedScopes ?? null,
            StructuredError: brokenStructuredError,
        };
    }

    private buildFallbackDeniedGate(params: {
        ProviderName: string;
        UserEmail: string;
        ScopeMode: MJCommunicationProviderEntity['EnterpriseScopeMode'];
        Reason: string;
    }): MailboxGateDecision {
        const deniedTypeCode = MapCommunicationProviderToAccountTypeCode(params.ProviderName) || undefined;
        const isTokenIssue = /expired|revoked|token_unavailable/i.test(params.Reason);
        const isBindingDenial = /not_bound|binding_disabled|binding_scope/i.test(params.Reason);
        const deniedMessage = `Personal delegated OAuth connection for '${params.ProviderName}' was denied (${params.Reason}); enterprise credential fallback is blocked.`;
        return {
            Allowed: false,
            TargetMailbox: params.UserEmail,
            UsingUtilityMailbox: false,
            UsingDelegatedOAuth: true,
            ScopeMode: params.ScopeMode,
            ReasonCode: isTokenIssue
                ? 'TOKEN_EXPIRED_REAUTH_REQUIRED'
                : 'MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY',
            Message: deniedMessage,
            CanReadMail: false,
            CanReadCalendar: false,
            AccountTypeCode: deniedTypeCode ?? null,
            StructuredError: isTokenIssue
                ? {
                      Code: 'TOKEN_EXPIRED_REAUTH_REQUIRED',
                      Message: deniedMessage,
                      UserActionMessage: `Your ${ResolveProviderDisplayLabel(params.ProviderName)} connection requires re-authentication before continuing.`,
                      ProviderSlug: deniedTypeCode,
                      AccountTypeCode: deniedTypeCode,
                      RemediationKind: 'reauthenticate_account',
                  }
                : isBindingDenial
                  ? {
                        ...BuildPolicyBlockedStructuredError({
                            Message: deniedMessage,
                            PolicyField: 'ConnectedAccountBinding',
                            UserActionMessage: `Grant this agent access to your ${ResolveProviderDisplayLabel(params.ProviderName)} account to continue.`,
                        }),
                        ProviderSlug: deniedTypeCode,
                        AccountTypeCode: deniedTypeCode,
                    }
                  : BuildPolicyBlockedStructuredError({
                        Message: deniedMessage,
                        PolicyField: 'ConnectedAccountAccess',
                        UserActionMessage: deniedMessage,
                    }),
        };
    }

    protected async evaluateEnterpriseMailboxGate(
        providerEntity: MJCommunicationProviderEntity,
        providerInstance: BaseCommunicationProvider,
        contextUser: UserInfo,
        channel: 'Mail' | 'Calendar',
        preferUtilityMailbox: boolean,
        agentId: string | null,
        metadataProvider?: IMetadataProvider,
        trustedCaller?: { AgentId?: string | null; ApplicationId?: string | null }
    ): Promise<MailboxGateDecision> {
        const scopeMode: MJCommunicationProviderEntity['EnterpriseScopeMode'] =
            providerEntity.EnterpriseScopeMode ?? 'UtilityMailboxesOnly';
        const userEmail = contextUser.Email?.trim().toLowerCase() ?? '';

        // Resolve any configured agent utility mailbox before deciding how to route `SendAsAgent`
        // outbound operations. When `EmailChannelMode === 'SendAsAgent'` (`preferUtilityMailbox=true`)
        // and NO dedicated agent utility mailbox exists, fail closed rather than silently sending as
        // the user's personal OAuth identity.
        let utilityAddress: string | null = null;
        if (channel === 'Mail' && (preferUtilityMailbox || scopeMode === 'UtilityMailboxesOnly')) {
            const utilityIdentity = await this.findUserUtilityMailbox(contextUser, agentId, metadataProvider);
            utilityAddress = utilityIdentity?.IdentityValue?.trim().toLowerCase() ?? null;
        }
        if (preferUtilityMailbox && channel === 'Mail') {
            if (utilityAddress) {
                return {
                    Allowed: true,
                    TargetMailbox: utilityAddress,
                    UsingUtilityMailbox: true,
                    ScopeMode: scopeMode,
                    ReasonCode: 'ALLOWED_UTILITY_MAILBOX',
                    Message: `Using dedicated agent utility mailbox '${utilityAddress}' under EmailChannelMode='SendAsAgent'.`,
                    CanReadMail: true,
                    CanReadCalendar: false,
                };
            }
            const missingUtilityMessage =
                "Email Channel Mode is set to 'Send as Agent', but this agent does not have a dedicated utility mailbox configured for outbound email. Configure an agent utility mailbox or switch Email Channel Mode to 'Draft Only' or 'Send as User' in Governance. (This only governs outbound email — reading email, calendar, and Microsoft Teams use your connected account directly.)";
            return {
                Allowed: false,
                TargetMailbox: userEmail,
                UsingUtilityMailbox: false,
                UsingDelegatedOAuth: false,
                ScopeMode: scopeMode,
                ReasonCode: 'UTILITY_MAILBOX_NOT_CONFIGURED',
                Message: missingUtilityMessage,
                CanReadMail: false,
                CanReadCalendar: false,
                StructuredError: BuildPolicyBlockedStructuredError({
                    Message: missingUtilityMessage,
                    PolicyField: 'EmailChannelMode',
                    CurrentPolicyMode: 'SendAsAgent',
                    RequiredPolicyMode: 'DraftOnly or SendAsUser (or configure an agent utility mailbox)',
                }),
            };
        }

        // User-token-first: ONLY active when EnterpriseScopeMode permits personal mailboxes AND
        // AllowUserDelegatedOAuth === true, enforcing server-stamped caller bindings, AllowedEmailDomains,
        // and AllowedOAuthTenantIDs BEFORE granting delegated access. Refuses silent org fallback if the
        // user's connected account is denied, revoked, expired, or blocked (SF-1 / SF2).
        const oauthGates = ReadProviderUserOAuthGates(providerEntity);
        if (scopeMode !== 'UtilityMailboxesOnly' && oauthGates.AllowUserDelegatedOAuth) {
            const delegatedDecision = await this.resolveDelegatedOAuthDecision(
                providerEntity.Name,
                contextUser,
                channel,
                metadataProvider,
                trustedCaller
            );
            if (delegatedDecision.Status !== 'resolved') {
                const deniedGate = await this.buildDeniedDelegatedOAuthGate({
                    ProviderName: providerEntity.Name,
                    Channel: channel,
                    ContextUser: contextUser,
                    UserEmail: userEmail,
                    ScopeMode: scopeMode,
                    DelegatedDecision: delegatedDecision,
                    TargetAgentId: trustedCaller?.AgentId?.trim() || agentId?.trim() || null,
                    TrustedCaller: trustedCaller,
                    MetadataProvider: metadataProvider,
                });
                if (deniedGate) {
                    return deniedGate;
                }
            } else {
                const delegated = delegatedDecision.Token;
                const delegatedTypeCode =
                    delegated.AccountTypeCode?.trim() ||
                    MapCommunicationProviderToAccountTypeCode(providerEntity.Name) ||
                    null;
                const delegatedEmail = delegated.ExternalEmail?.trim().toLowerCase() ?? '';
                if (
                    oauthGates.AllowedEmailDomains &&
                    oauthGates.AllowedEmailDomains.trim().length > 0 &&
                    (!delegatedEmail || !BaseUserScopedCommunicationAction.IsEmailDomainAllowed(delegatedEmail, oauthGates.AllowedEmailDomains))
                ) {
                    return {
                        Allowed: false,
                        TargetMailbox: delegatedEmail || userEmail,
                        UsingUtilityMailbox: false,
                        UsingDelegatedOAuth: true,
                        ScopeMode: scopeMode,
                        ReasonCode: 'DOMAIN_MISMATCH',
                        Message: `Personal delegated OAuth email '${delegatedEmail || 'unverified'}' does not match provider '${providerEntity.Name}' AllowedEmailDomains (${oauthGates.AllowedEmailDomains}).`,
                        CanReadMail: false,
                        CanReadCalendar: false,
                        AccountTypeCode: delegatedTypeCode,
                        GrantedScopes: delegated.GrantedScopes ?? null,
                    };
                }
                if (oauthGates.AllowedOAuthTenantIDs && oauthGates.AllowedOAuthTenantIDs.length > 0) {
                    const normalizedTenantId = delegated.TenantId?.trim().toLowerCase() ?? '';
                    const tenantAllowed =
                        normalizedTenantId.length > 0 &&
                        oauthGates.AllowedOAuthTenantIDs.some(
                            (allowedTenant) => allowedTenant.trim().toLowerCase() === normalizedTenantId
                        );
                    if (!tenantAllowed) {
                        return {
                            Allowed: false,
                            TargetMailbox: delegatedEmail || userEmail,
                            UsingUtilityMailbox: false,
                            UsingDelegatedOAuth: true,
                            ScopeMode: scopeMode,
                            ReasonCode: 'MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY',
                            Message: `Personal delegated OAuth tenant '${delegated.TenantId ?? 'unknown'}' does not match provider '${providerEntity.Name}' AllowedOAuthTenantIDs policy.`,
                            CanReadMail: false,
                            CanReadCalendar: false,
                            AccountTypeCode: delegatedTypeCode,
                            GrantedScopes: delegated.GrantedScopes ?? null,
                        };
                    }
                }
                const targetMailbox = delegatedEmail || userEmail || 'me';
                const delegatedCredentials = BuildDelegatedProviderCredentials(delegated, { AllowSend: false });
                if (providerInstance.supportsOperation('VerifyMailboxAccess')) {
                    const preflight = await providerInstance.VerifyMailboxAccess(
                        {
                            Identifier: targetMailbox,
                            CheckMailRead: channel === 'Mail',
                            CheckCalendarRead: channel === 'Calendar',
                        },
                        delegatedCredentials
                    );
                    const channelAllowed = channel === 'Mail' ? preflight.CanReadMail : preflight.CanReadCalendar;
                    if (!channelAllowed) {
                        const requiredReadScopes = ResolveRequiredScopesForOperation(
                            providerEntity.Name,
                            channel === 'Mail' ? 'MailRead' : 'CalendarRead'
                        );
                        const scopeCheck = InspectDelegatedAccountScopes(delegated.GrantedScopes, requiredReadScopes);
                        const missingReadScopes =
                            scopeCheck.MissingScopes.length > 0 ? scopeCheck.MissingScopes : requiredReadScopes;
                        return {
                            Allowed: false,
                            TargetMailbox: targetMailbox,
                            UsingUtilityMailbox: false,
                            UsingDelegatedOAuth: true,
                            ScopeMode: scopeMode,
                            ReasonCode: 'INSUFFICIENT_PROVIDER_SCOPES',
                            Message: `Personal delegated OAuth connection for '${providerEntity.Name}' cannot access ${channel.toLowerCase()} for '${targetMailbox}' (${preflight.ErrorMessage ?? 'Required OAuth scope missing or revoked'}).`,
                            CanReadMail: preflight.CanReadMail,
                            CanReadCalendar: preflight.CanReadCalendar,
                            AccountTypeCode: delegatedTypeCode,
                            GrantedScopes: delegated.GrantedScopes ?? null,
                            StructuredError: BuildInsufficientScopesStructuredError({
                                ProviderName: providerEntity.Name,
                                AccountTypeCode: delegatedTypeCode,
                                GrantedScopes: delegated.GrantedScopes,
                                MissingScopes: missingReadScopes,
                                ActionDescription: `access your ${channel.toLowerCase()}`,
                            }),
                        };
                    }
                    return {
                        Allowed: true,
                        TargetMailbox: targetMailbox,
                        UsingUtilityMailbox: false,
                        UsingDelegatedOAuth: true,
                        ScopeMode: scopeMode,
                        ReasonCode: 'ALLOWED_USER_DELEGATED_OAUTH',
                        Message: `Using personal delegated OAuth connection for '${targetMailbox}' (${channel}) via '${providerEntity.Name}'.`,
                        CanReadMail: preflight.CanReadMail,
                        CanReadCalendar: preflight.CanReadCalendar,
                        DelegatedCredentials: delegatedCredentials,
                        AccountTypeCode: delegatedTypeCode,
                        GrantedScopes: delegated.GrantedScopes ?? null,
                    };
                }

                return {
                    Allowed: true,
                    TargetMailbox: targetMailbox,
                    UsingUtilityMailbox: false,
                    UsingDelegatedOAuth: true,
                    ScopeMode: scopeMode,
                    ReasonCode: 'ALLOWED_USER_DELEGATED_OAUTH',
                    Message: `Using personal delegated OAuth connection for '${targetMailbox}' (${channel}) via '${providerEntity.Name}'.`,
                    CanReadMail: true,
                    CanReadCalendar: Boolean(providerEntity.SupportsCalendar),
                    DelegatedCredentials: delegatedCredentials,
                    AccountTypeCode: delegatedTypeCode,
                    GrantedScopes: delegated.GrantedScopes ?? null,
                };
            }
        } else {
            const hasAccount = await this.hasNonDisconnectedPersonalAccount(
                providerEntity.Name,
                contextUser,
                metadataProvider
            );
            if (hasAccount) {
                return {
                    Allowed: false,
                    TargetMailbox: userEmail,
                    UsingUtilityMailbox: false,
                    UsingDelegatedOAuth: false,
                    ScopeMode: scopeMode,
                    ReasonCode: 'MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY',
                    Message: `Personal delegated OAuth connection exists for '${providerEntity.Name}', but delegated OAuth or enterprise scope forbids access; enterprise credential fallback is blocked.`,
                    CanReadMail: false,
                    CanReadCalendar: false,
                };
            }
        }

        if (scopeMode === 'UtilityMailboxesOnly' && channel === 'Mail' && utilityAddress) {
            return {
                Allowed: true,
                TargetMailbox: utilityAddress,
                UsingUtilityMailbox: true,
                ScopeMode: scopeMode,
                ReasonCode: 'ALLOWED_UTILITY_MAILBOX',
                Message: `Using dedicated agent utility mailbox '${utilityAddress}' under EnterpriseScopeMode='${scopeMode}'.`,
                CanReadMail: true,
                CanReadCalendar: false,
            };
        }

        if (!userEmail) {
            return {
                Allowed: false,
                TargetMailbox: '',
                UsingUtilityMailbox: false,
                ScopeMode: scopeMode,
                ReasonCode: 'MISSING_USER_EMAIL',
                Message: 'Authenticated user does not have an email address on their MJ User profile.',
                CanReadMail: false,
                CanReadCalendar: false,
            };
        }

        if (!BaseUserScopedCommunicationAction.IsEmailDomainAllowed(userEmail, providerEntity.AllowedEmailDomains)) {
            return {
                Allowed: false,
                TargetMailbox: userEmail,
                UsingUtilityMailbox: false,
                ScopeMode: scopeMode,
                ReasonCode: 'DOMAIN_MISMATCH',
                Message: `User email '${userEmail}' does not match provider '${providerEntity.Name}' AllowedEmailDomains (${providerEntity.AllowedEmailDomains}). Personal mailbox access is blocked.`,
                CanReadMail: false,
                CanReadCalendar: false,
            };
        }

        if (scopeMode === 'UtilityMailboxesOnly') {
            return {
                Allowed: false,
                TargetMailbox: userEmail,
                UsingUtilityMailbox: false,
                ScopeMode: scopeMode,
                ReasonCode: 'UTILITY_MAILBOXES_ONLY',
                Message: `Provider '${providerEntity.Name}' is configured with EnterpriseScopeMode='UtilityMailboxesOnly'. Personal user mailbox/calendar access (${userEmail}) is disabled by enterprise policy.`,
                CanReadMail: false,
                CanReadCalendar: false,
            };
        }

        if (!providerInstance.supportsOperation('VerifyMailboxAccess')) {
            return {
                Allowed: true,
                TargetMailbox: userEmail,
                UsingUtilityMailbox: false,
                ScopeMode: scopeMode,
                ReasonCode: 'ALLOWED_PERSONAL_MAILBOX',
                Message: `Personal mailbox '${userEmail}' permitted under EnterpriseScopeMode='${scopeMode}'.`,
                CanReadMail: true,
                CanReadCalendar: Boolean(providerEntity.SupportsCalendar),
            };
        }

        const buildMissingEnterpriseCredentialsDecision = (rawReason: string): MailboxGateDecision => {
            const providerLabel = ResolveProviderDisplayLabel(providerEntity.Name);
            const accountTypeCode = MapCommunicationProviderToAccountTypeCode(providerEntity.Name) || undefined;
            if (oauthGates.AllowUserDelegatedOAuth) {
                const requiredScopes = ResolveRequiredScopesForOperation(
                    providerEntity.Name,
                    channel === 'Mail' ? 'MailRead' : 'CalendarRead'
                );
                const connectMessage = `Your ${providerLabel} account is not connected yet, and no organization-wide ${providerLabel} enterprise credentials are configured. Connect your ${providerLabel} account to access your ${channel.toLowerCase()}.`;
                return {
                    Allowed: false,
                    TargetMailbox: userEmail,
                    UsingUtilityMailbox: false,
                    UsingDelegatedOAuth: false,
                    ScopeMode: scopeMode,
                    ReasonCode: 'ACCOUNT_NOT_CONNECTED',
                    Message: connectMessage,
                    CanReadMail: false,
                    CanReadCalendar: false,
                    AccountTypeCode: accountTypeCode ?? null,
                    StructuredError: {
                        Code: 'ACCOUNT_NOT_CONNECTED',
                        Message: `${connectMessage} (${rawReason})`,
                        UserActionMessage: connectMessage,
                        ProviderSlug: accountTypeCode,
                        AccountTypeCode: accountTypeCode,
                        MissingScopes: requiredScopes.length > 0 ? requiredScopes : undefined,
                        RemediationKind: 'connect_account',
                    },
                };
            }
            return {
                Allowed: false,
                TargetMailbox: userEmail,
                UsingUtilityMailbox: false,
                UsingDelegatedOAuth: false,
                ScopeMode: scopeMode,
                ReasonCode: 'PROVIDER_NOT_SUPPORTED',
                Message: `Enterprise credentials for '${providerEntity.Name}' are not configured (${rawReason}).`,
                CanReadMail: false,
                CanReadCalendar: false,
            };
        };

        const isMissingCredentialsText = (text: string | undefined | null): boolean =>
            Boolean(text && /missing required credential|tenantid.*clientid|clientsecret|service account|credentials.*not configured/i.test(text));

        let preflight: VerifyMailboxAccessResult;
        try {
            preflight = await providerInstance.VerifyMailboxAccess({
                Identifier: userEmail,
                CheckMailRead: channel === 'Mail',
                CheckCalendarRead: channel === 'Calendar',
            });
        } catch (preflightErr) {
            const rawErr = preflightErr instanceof Error ? preflightErr.message : String(preflightErr);
            if (isMissingCredentialsText(rawErr)) {
                return buildMissingEnterpriseCredentialsDecision(rawErr);
            }
            return {
                Allowed: false,
                TargetMailbox: userEmail,
                UsingUtilityMailbox: false,
                ScopeMode: scopeMode,
                ReasonCode: 'MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY',
                Message: `Enterprise credential for '${providerEntity.Name}' failed verifying ${channel.toLowerCase()} access for '${userEmail}': ${rawErr}`,
                CanReadMail: false,
                CanReadCalendar: false,
            };
        }

        const channelAllowed = channel === 'Mail' ? preflight.CanReadMail : preflight.CanReadCalendar;
        if (!channelAllowed) {
            if (isMissingCredentialsText(preflight.ErrorMessage)) {
                return buildMissingEnterpriseCredentialsDecision(preflight.ErrorMessage ?? 'Missing enterprise credentials');
            }
            return {
                Allowed: false,
                TargetMailbox: userEmail,
                UsingUtilityMailbox: false,
                ScopeMode: scopeMode,
                ReasonCode: 'MAILBOX_ACCESS_DENIED_BY_TENANT_POLICY',
                Message: `Enterprise credential for '${providerEntity.Name}' cannot access ${channel.toLowerCase()} for '${userEmail}' (${preflight.ErrorMessage ?? 'Access denied by Exchange Application Access Policy or Workspace scope'}).`,
                CanReadMail: preflight.CanReadMail,
                CanReadCalendar: preflight.CanReadCalendar,
            };
        }

        return {
            Allowed: true,
            TargetMailbox: userEmail,
            UsingUtilityMailbox: false,
            ScopeMode: scopeMode,
            ReasonCode: 'ALLOWED_PERSONAL_MAILBOX',
            Message: `Verified enterprise access to '${userEmail}' (${channel}) via '${providerEntity.Name}'.`,
            CanReadMail: preflight.CanReadMail,
            CanReadCalendar: preflight.CanReadCalendar,
        };
    }

    protected isLocalJsonMockEnabled(): boolean {
        return Boolean(process.env['MJ_MOCK_COMM_DIR']?.trim());
    }

    protected getLocalJsonMockProviderName(): string {
        return 'Local JSON Mock';
    }

    /**
     * Builds an active virtual view of the `'Local JSON Mock'` provider entity when
     * `MJ_MOCK_COMM_DIR` is configured, ensuring `EnterpriseScopeMode = 'TenantWide'` and
     * full calendar/free-busy/draft capabilities without mutating cached metadata rows.
     */
    protected buildVirtualLocalJsonProviderEntity(
        existing?: MJCommunicationProviderEntity
    ): MJCommunicationProviderEntity {
        const providerName = this.getLocalJsonMockProviderName();
        return Object.assign(Object.create(existing ?? Object.prototype), {
            ID: existing?.ID ?? '693125EC-88F8-4594-B0C7-D0120A09688D',
            Name: providerName,
            Status: 'Active' as const,
            SupportsSending: true,
            SupportsReceiving: true,
            SupportsScheduledSending: false,
            SupportsForwarding: true,
            SupportsReplying: true,
            SupportsDrafts: true,
            SupportsCalendar: true,
            SupportsFreeBusy: true,
            EnterpriseScopeMode: 'TenantWide' as const,
            AllowedEmailDomains: existing?.AllowedEmailDomains ?? null,
            AllowUserDelegatedOAuth: existing?.AllowUserDelegatedOAuth ?? false,
        }) as MJCommunicationProviderEntity;
    }

    /**
     * Returns active communication providers for this environment, automatically activating
     * `'Local JSON Mock'` whenever `MJ_MOCK_COMM_DIR` is non-empty.
     */
    protected getEffectiveActiveProviders(requireCalendar: boolean): MJCommunicationProviderEntity[] {
        const allProviders = CommunicationEngine.Instance.Providers ?? [];
        const mockName = this.getLocalJsonMockProviderName();
        const mockEnabled = this.isLocalJsonMockEnabled();

        const active: MJCommunicationProviderEntity[] = allProviders.filter(
            (p) =>
                p.Status === 'Active' &&
                (!requireCalendar || p.SupportsCalendar) &&
                (!mockEnabled || p.Name.trim().toLowerCase() !== mockName.toLowerCase())
        );

        if (mockEnabled) {
            const existingMock = allProviders.find(
                (p) => p.Name.trim().toLowerCase() === mockName.toLowerCase()
            );
            active.push(this.buildVirtualLocalJsonProviderEntity(existingMock));
        }

        return active;
    }

    protected resolveProviderInstanceByName(providerName: string): BaseCommunicationProvider {
        return CommunicationEngine.Instance.GetProvider(providerName);
    }

    protected async resolveActiveProvider(
        params: RunActionParams,
        contextUser: UserInfo,
        requireCalendar: boolean
    ): Promise<{
        providerEntity: MJCommunicationProviderEntity;
        providerInstance: BaseCommunicationProvider;
    } | null> {
        await CommunicationEngine.Instance.Config(false, contextUser);
        const requestedName = this.getStringParam(params, 'ProviderName');
        const activeProviders = this.getEffectiveActiveProviders(requireCalendar);
        const mockName = this.getLocalJsonMockProviderName();
        const mockEnabled = this.isLocalJsonMockEnabled();

        // Candidates in preference order. When MJ_MOCK_COMM_DIR is explicitly set in local dev/CI,
        // prefer Local JSON Mock unless the caller named another provider. Otherwise prefer MS Graph > Gmail.
        const byPreference = (p: MJCommunicationProviderEntity): number => {
            if (mockEnabled && p.Name.trim().toLowerCase() === mockName.toLowerCase()) return -1;
            if (p.Name === 'Microsoft Graph') return 0;
            if (p.Name === 'Gmail') return 1;
            return 2;
        };
        const candidates = requestedName
            ? activeProviders.filter((p) => p.Name.trim().toLowerCase() === requestedName.trim().toLowerCase())
            : [...activeProviders].sort((a, b) => byPreference(a) - byPreference(b));

        const unloadable: string[] = [];
        for (const candidate of candidates) {
            try {
                const instance = this.resolveProviderInstanceByName(candidate.Name);
                this.lastProviderResolutionNote = null;
                return { providerEntity: candidate, providerInstance: instance };
            } catch (error) {
                LogError(
                    `Communication provider '${candidate.Name}' could not be loaded: ${RedactOAuthSecrets(
                        error instanceof Error ? error.message : String(error)
                    )}`
                );
                unloadable.push(candidate.Name);
            }
        }
        this.lastProviderResolutionNote =
            candidates.length === 0
                ? (requestedName ? `No active provider named '${requestedName}'.` : 'No communication provider is Active.')
                : `Active provider(s) ${unloadable.join(', ')} have no class loaded in this server.`;
        return null;
    }

    /** Why the last {@link resolveActiveProvider} returned null, for the user-facing message. */
    protected lastProviderResolutionNote: string | null = null;

    /** The NO_EMAIL_PROVIDER / NO_CALENDAR_PROVIDER message, naming what was tried. */
    protected noProviderMessage(): string {
        const note = this.lastProviderResolutionNote ? ` ${this.lastProviderResolutionNote}` : '';
        return `No active communication provider is configured.${note}`;
    }

    protected resolveApprovalMetadataProvider(
        params: RunActionParams,
        contextUser: UserInfo
    ): IMetadataProvider | undefined {
        return (
            params.Provider ??
            (contextUser.OwningProvider as IMetadataProvider | undefined) ??
            Metadata.Provider // global-provider-ok: action runner fallback when RunActionParams.Provider is unset
        );
    }

    protected buildApprovalVerificationFailureResult(
        params: RunActionParams,
        result: VerifyBoundApprovalResult
    ): ActionResultSimple {
        const resultCode =
            result.Status === 'already_consumed'
                ? 'APPROVAL_ALREADY_CONSUMED'
                : result.Status === 'binding_missing' || result.Status === 'binding_mismatch'
                  ? 'APPROVAL_BINDING_MISMATCH'
                  : result.Status === 'consume_save_failed'
                    ? 'APPROVAL_CONSUME_FAILED'
                    : 'APPROVAL_REQUIRED';
        return {
            Success: false,
            ResultCode: resultCode,
            Message: result.Message,
            Params: params.Params,
        };
    }

    /**
     * Persists a server-bound pending `MJ: AI Agent Requests` row carrying the canonical SHA-256
     * content-binding digest and returns `APPROVAL_REQUIRED` with its `ApprovalRequestID`.
     * During an active agent turn (`callingAgentId` set), `AgentFeedbackCoordinator` attaches the
     * inline approval card to this exact server-bound row so no duplicate unbound row is created.
     */
    protected async buildApprovalRequiredResult(
        params: RunActionParams,
        contextUser: UserInfo,
        agentId: string | null,
        callingAgentId: string | null,
        summary: string,
        payloadDetails: Record<string, unknown>,
        binding: CommunicationApprovalBindingInput,
        buildLegacyMessage: (reqId: string | null) => string,
        agentTurnMessage: string,
        extraOutputs?: Array<{ Name: string; Value: unknown }>
    ): Promise<ActionResultSimple> {
        const bindingRecord = BuildApprovalBindingRecord(binding);
        this.setOutputParam(params, 'ApprovalBindingDigest', bindingRecord.Digest);
        for (const extra of extraOutputs ?? []) {
            this.setOutputParam(params, extra.Name, extra.Value);
        }
        const reqId = await this.createApprovalRequest(
            contextUser,
            agentId,
            summary,
            payloadDetails,
            bindingRecord,
            params.Provider
        );
        if (!reqId) {
            this.setOutputParam(params, 'ApprovalRequestID', null);
            return {
                Success: false,
                ResultCode: 'APPROVAL_REQUEST_CREATE_FAILED',
                Message: 'Failed to create a server-bound MJ: AI Agent Requests record for approval.',
                Params: params.Params,
            };
        }
        this.setOutputParam(params, 'ApprovalRequestID', reqId);
        return {
            Success: true,
            ResultCode: 'APPROVAL_REQUIRED',
            Message: callingAgentId ? agentTurnMessage : buildLegacyMessage(reqId),
            Params: params.Params,
        };
    }

    protected async createApprovalRequest(
        contextUser: UserInfo,
        agentId: string | null,
        summary: string,
        payloadDetails: Record<string, unknown>,
        bindingRecord: ApprovalBindingRecord,
        provider?: IMetadataProvider
    ): Promise<string | null> {
        try {
            const approvalTypeId = await AIEngine.Instance.ResolveAgentRequestTypeID('Approval', contextUser);
            if (!approvalTypeId) {
                LogError('Agent request type "Approval" is not in metadata; cannot create an approval request.');
                return null;
            }
            const md = provider ?? new Metadata();
            const req = await md.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', contextUser);
            req.RequestForUserID = contextUser.ID;
            if (agentId) {
                req.AgentID = agentId;
            }
            req.RequestTypeID = approvalTypeId;
            req.RequestedAt = new Date();
            req.Status = 'Requested';
            req.Priority = 50;
            req.Request = `${summary}\n\n${FormatApprovalBindingTag(bindingRecord.Digest)}`;
            req.Comments = JSON.stringify(
                {
                    ...payloadDetails,
                    ApprovalBinding: bindingRecord,
                },
                null,
                2
            );
            const saved = await RunInBoundApprovalCreateScope(contextUser.ID, () => req.Save());
            return saved ? req.ID : null;
        } catch (error) {
            LogError(
                `Failed to create approval request for user ${contextUser.ID}: ${RedactOAuthSecrets(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
            return null;
        }
    }
}

/**
 * Preflight action that inspects the enterprise communication posture, active providers,
 * the calling user's `MJ: AI Agent User Policies` channel permissions, utility mailboxes,
 * and external scheduling connectors (HubSpot Meetings API v3 / Calendly API v2).
 */
@RegisterClass(BaseAction, '__VerifyMyCommunicationCapabilities')
@RegisterClass(BaseAction, 'Verify My Communication Capabilities')
export class VerifyMyCommunicationCapabilitiesAction extends BaseUserScopedCommunicationAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const contextUser = params.ContextUser;
        if (!contextUser?.ID) {
            return {
                Success: false,
                ResultCode: 'MISSING_USER_CONTEXT',
                Message: 'Verify My Communication Capabilities requires a valid ContextUser.',
                Params: params.Params,
            };
        }
        const overrideRejection = this.validateNoForbiddenOverrideParams(params);
        if (overrideRejection) {
            return overrideRejection;
        }

        try {
            await CommunicationEngine.Instance.Config(false, contextUser);
            const { agentId, policy, errorResult } = await this.resolveAgentAndUserPolicy(params, contextUser);
            if (errorResult) {
                return errorResult;
            }
            const trustedCaller = this.resolveTrustedCallerIdentity(params);
            const utilityIdentity = await this.findUserUtilityMailbox(contextUser, agentId, params.Provider);

            const providerReports: Array<{
                ProviderName: string;
                EnterpriseScopeMode: MJCommunicationProviderEntity['EnterpriseScopeMode'];
                AllowedEmailDomains: string | null;
                SupportsCalendar: boolean;
                SupportsFreeBusy: boolean;
                MailGate: MailboxGateDecision;
                MailReadGate: MailboxGateDecision;
                MailOutboundGate: MailboxGateDecision;
                CalendarGate: MailboxGateDecision | null;
            }> = [];

            const activeProviders = this.getEffectiveActiveProviders(false);
            const isSendAsAgentMode = policy?.EmailChannelMode === 'SendAsAgent';
            for (const prov of activeProviders) {
                let instance: BaseCommunicationProvider | null = null;
                try {
                    instance = this.resolveProviderInstanceByName(prov.Name);
                } catch (error) {
                    LogError(
                        `VerifyMyCommunicationCapabilities skipping unloadable provider '${prov.Name}': ${RedactOAuthSecrets(
                            error instanceof Error ? error.message : String(error)
                        )}`
                    );
                    instance = null;
                }
                if (!instance) continue;

                // Under EmailChannelMode='SendAsAgent', outbound email send/draft requires a dedicated utility mailbox,
                // while inbox reads (and calendar / Microsoft Teams) still use the user's delegated OAuth account.
                // Report MailReadGate and MailOutboundGate explicitly alongside MailGate so callers never conflate
                // outbound utility-mailbox requirements with delegated read or chat access.
                const mailOutboundGate = isSendAsAgentMode
                    ? await this.evaluateEnterpriseMailboxGate(
                          prov,
                          instance,
                          contextUser,
                          'Mail',
                          true,
                          agentId,
                          params.Provider,
                          trustedCaller
                      )
                    : null;
                const mailReadGate = await this.evaluateEnterpriseMailboxGate(
                    prov,
                    instance,
                    contextUser,
                    'Mail',
                    false,
                    agentId,
                    params.Provider,
                    trustedCaller
                );
                const effectiveOutboundGate = mailOutboundGate ?? mailReadGate;
                const mailGate = effectiveOutboundGate;

                const calendarGate = prov.SupportsCalendar
                    ? await this.evaluateEnterpriseMailboxGate(
                          prov,
                          instance,
                          contextUser,
                          'Calendar',
                          false,
                          agentId,
                          params.Provider,
                          trustedCaller
                      )
                    : null;

                providerReports.push({
                    ProviderName: prov.Name,
                    EnterpriseScopeMode: prov.EnterpriseScopeMode,
                    AllowedEmailDomains: prov.AllowedEmailDomains,
                    SupportsCalendar: prov.SupportsCalendar,
                    SupportsFreeBusy: prov.SupportsFreeBusy,
                    MailGate: this.sanitizeGateForReport(mailGate),
                    MailReadGate: this.sanitizeGateForReport(mailReadGate),
                    MailOutboundGate: this.sanitizeGateForReport(effectiveOutboundGate),
                    CalendarGate: calendarGate ? this.sanitizeGateForReport(calendarGate) : null,
                });
            }

            const hubspotConfigured = Boolean(
                this.getStringParam(params, 'HubSpotAccessToken') ?? process.env['HUBSPOT_ACCESS_TOKEN']
            );
            const calendlyConfigured = Boolean(
                this.getStringParam(params, 'CalendlyAccessToken') ?? process.env['CALENDLY_ACCESS_TOKEN']
            );

            const report = {
                User: {
                    ID: contextUser.ID,
                    Name: contextUser.Name,
                    Email: contextUser.Email,
                },
                UserPolicy: {
                    EmailChannelMode: policy?.EmailChannelMode ?? 'DraftOnly',
                    CalendarChannelMode: policy?.CalendarChannelMode ?? 'ProposeWithApproval',
                    PhoneChannelMode: policy?.PhoneChannelMode ?? 'Disabled',
                    MessagingChannelMode: policy?.MessagingChannelMode ?? 'Enabled',
                },
                AgentUtilityMailbox: utilityIdentity
                    ? {
                          ID: utilityIdentity.ID,
                          Address: utilityIdentity.IdentityValue,
                          DisplayName: utilityIdentity.DisplayName,
                      }
                    : null,
                EnterpriseProviders: providerReports,
                ExternalSchedulingConnectors: {
                    HubSpotMeetingsAvailable: hubspotConfigured,
                    CalendlyAvailable: calendlyConfigured,
                },
            };

            this.setOutputParam(params, 'CapabilitiesReport', report);

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Verified communication capabilities for ${contextUser.Email}: ${providerReports.length} active provider(s), EmailChannelMode=${report.UserPolicy.EmailChannelMode}, CalendarChannelMode=${report.UserPolicy.CalendarChannelMode}.`,
                Params: params.Params,
            };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`VerifyMyCommunicationCapabilitiesAction error: ${msg}`);
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: `Error verifying communication capabilities: ${msg}`,
                Params: params.Params,
            };
        }
    }
}

/**
 * User-scoped action to read the calling user's calendar events, query free/busy schedules,
 * find optimal meeting times across attendees, or check external scheduling availability
 * in HubSpot Meetings API v3 and Calendly API v2.
 */
@RegisterClass(BaseAction, '__GetMyCalendarAndAvailability')
@RegisterClass(BaseAction, 'Get My Calendar Events and Availability')
export class GetMyCalendarAndAvailabilityAction extends BaseUserScopedCommunicationAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const contextUser = params.ContextUser;
        if (!contextUser?.ID) {
            return {
                Success: false,
                ResultCode: 'MISSING_USER_CONTEXT',
                Message: 'Get My Calendar Events and Availability requires a valid ContextUser.',
                Params: params.Params,
            };
        }
        const overrideRejection = this.validateNoForbiddenOverrideParams(params);
        if (overrideRejection) {
            return overrideRejection;
        }

        try {
            const { agentId, policy, errorResult } = await this.resolveAgentAndUserPolicy(params, contextUser);
            if (errorResult) {
                return errorResult;
            }
            const calPolicy = AgentUserPolicyEngine.Instance.EvaluateCalendarOperation(policy, false);
            if (calPolicy.verdict === 'Deny') {
                return {
                    Success: false,
                    ResultCode: 'POLICY_DENIED',
                    Message: calPolicy.reason,
                    Params: params.Params,
                };
            }

            const operation =
                (this.getStringParam(params, 'Operation') as
                    | 'GetEvents'
                    | 'GetFreeBusy'
                    | 'FindMeetingTimes'
                    | 'CheckExternalSchedulingAvailability'
                    | null) ?? 'GetEvents';

            const startIso = this.getStringParam(params, 'StartDateTime');
            const endIso = this.getStringParam(params, 'EndDateTime');
            const startTime = startIso ? new Date(startIso) : new Date();
            const endTime = endIso ? new Date(endIso) : new Date(startTime.getTime() + 7 * 24 * 60 * 60 * 1000);

            if (operation === 'CheckExternalSchedulingAvailability') {
                return await this.runExternalSchedulingCheck(params, contextUser, startTime, endTime);
            }

            const resolved = await this.resolveActiveProvider(params, contextUser, true);
            if (!resolved) {
                return {
                    Success: false,
                    ResultCode: 'NO_CALENDAR_PROVIDER',
                    Message: 'No active communication provider with SupportsCalendar=true is configured.',
                    Params: params.Params,
                };
            }

            const gate = await this.evaluateEnterpriseMailboxGate(
                resolved.providerEntity,
                resolved.providerInstance,
                contextUser,
                'Calendar',
                false,
                agentId,
                params.Provider,
                this.resolveTrustedCallerIdentity(params)
            );
            if (!gate.Allowed) {
                return this.buildGateFailureResult(
                    params,
                    gate,
                    'Permissions granted — please retry checking my calendar.'
                );
            }

            if (operation === 'GetEvents') {
                const getEventsParams: GetEventsParams = {
                    Identifier: gate.TargetMailbox,
                    NumEvents: this.getNumericParam(params, 'MaxEvents') ?? 25,
                    StartDateTime: startTime,
                    EndDateTime: endTime,
                    IncludeCancelled: this.getBooleanParam(params, 'IncludeCancelled') ?? false,
                };
                const res = gate.DelegatedCredentials
                    ? await resolved.providerInstance.GetEvents(getEventsParams, gate.DelegatedCredentials)
                    : await resolved.providerInstance.GetEvents(getEventsParams);
                if (!res.Success) {
                    const enriched = EnrichProviderStructuredError({
                        ProviderName: resolved.providerEntity.Name,
                        ProviderStructuredError: res.StructuredError,
                        RawErrorMessage: res.ErrorMessage ?? 'Failed to retrieve calendar events.',
                        AccountTypeCode: gate.AccountTypeCode,
                        GrantedScopes: gate.GrantedScopes,
                        RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'CalendarRead'),
                    });
                    return this.buildStructuredFailureResult(params, enriched, {
                        MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                        OnSuccessPrompt: 'Permissions granted — please retry checking my calendar events.',
                    });
                }
                this.setOutputParam(params, 'Events', res.Events);
                this.setOutputParam(params, 'TargetMailbox', gate.TargetMailbox);
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: `Retrieved ${res.Events.length} calendar event(s) for ${gate.TargetMailbox}.`,
                    Params: params.Params,
                };
            }

            if (operation === 'GetFreeBusy') {
                const extraSchedules = this.parseStringArrayParam(params, 'AttendeeEmails');
                const schedules = Array.from(new Set([gate.TargetMailbox, ...extraSchedules]));
                const fbParams: GetFreeBusyParams = {
                    Identifier: gate.TargetMailbox,
                    Schedules: schedules,
                    StartDateTime: startTime,
                    EndDateTime: endTime,
                    AvailabilityViewIntervalMinutes: this.getNumericParam(params, 'IntervalMinutes') ?? 30,
                };
                const res = gate.DelegatedCredentials
                    ? await resolved.providerInstance.GetFreeBusy(fbParams, gate.DelegatedCredentials)
                    : await resolved.providerInstance.GetFreeBusy(fbParams);
                if (!res.Success) {
                    const enriched = EnrichProviderStructuredError({
                        ProviderName: resolved.providerEntity.Name,
                        ProviderStructuredError: res.StructuredError,
                        RawErrorMessage: res.ErrorMessage ?? 'Failed to retrieve free/busy schedules.',
                        AccountTypeCode: gate.AccountTypeCode,
                        GrantedScopes: gate.GrantedScopes,
                        RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'CalendarRead'),
                    });
                    return this.buildStructuredFailureResult(params, enriched, {
                        MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                        OnSuccessPrompt: 'Permissions granted — please retry checking my calendar availability.',
                    });
                }
                this.setOutputParam(params, 'Schedules', res.Schedules);
                this.setOutputParam(params, 'TargetMailbox', gate.TargetMailbox);
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: `Retrieved free/busy availability for ${res.Schedules.length} schedule(s).`,
                    Params: params.Params,
                };
            }

            // FindMeetingTimes
            const attendeeEmails = this.parseStringArrayParam(params, 'AttendeeEmails');
            const findParams: FindMeetingTimesParams = {
                Identifier: gate.TargetMailbox,
                Attendees: attendeeEmails.map((email) => ({ Email: email, Required: true })),
                StartDateTime: startTime,
                EndDateTime: endTime,
                DurationMinutes: this.getNumericParam(params, 'DurationMinutes') ?? 30,
                MaxCandidates: this.getNumericParam(params, 'MaxCandidates') ?? 5,
            };
            const res = gate.DelegatedCredentials
                ? await resolved.providerInstance.FindMeetingTimes(findParams, gate.DelegatedCredentials)
                : await resolved.providerInstance.FindMeetingTimes(findParams);
            if (!res.Success) {
                const enriched = EnrichProviderStructuredError({
                    ProviderName: resolved.providerEntity.Name,
                    ProviderStructuredError: res.StructuredError,
                    RawErrorMessage: res.ErrorMessage ?? 'Failed to find meeting times.',
                    AccountTypeCode: gate.AccountTypeCode,
                    GrantedScopes: gate.GrantedScopes,
                    RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'CalendarRead'),
                });
                return this.buildStructuredFailureResult(params, enriched, {
                    MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                    OnSuccessPrompt: 'Permissions granted — please retry finding meeting times.',
                });
            }
            this.setOutputParam(params, 'Suggestions', res.Suggestions);
            this.setOutputParam(params, 'TargetMailbox', gate.TargetMailbox);
            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Found ${res.Suggestions.length} candidate meeting slot(s) for ${gate.TargetMailbox}.`,
                Params: params.Params,
            };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`GetMyCalendarAndAvailabilityAction error: ${msg}`);
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: `Error querying calendar/availability: ${msg}`,
                Params: params.Params,
            };
        }
    }

    /**
     * Queries HubSpot Meetings API v3 and/or Calendly API v2 for the calling user's
     * external scheduling links and open availability slots.
     */
    private async runExternalSchedulingCheck(
        params: RunActionParams,
        contextUser: UserInfo,
        startTime: Date,
        endTime: Date
    ): Promise<ActionResultSimple> {
        const externalSystem = (this.getStringParam(params, 'ExternalSchedulingSystem') ?? 'All').toLowerCase();
        const userEmail = contextUser.Email?.trim().toLowerCase() ?? '';
        const timezone = this.getStringParam(params, 'TimeZone') ?? 'UTC';
        const slots: ExternalSchedulingAvailabilitySlot[] = [];
        const meetingLinks: Array<{ Source: 'HubSpot' | 'Calendly'; Name: string; Url: string; Slug?: string }> = [];
        const errors: string[] = [];

        // 1. HubSpot Meetings API v3 (`/scheduler/v3/meetings/meeting-links`)
        if (externalSystem === 'all' || externalSystem === 'hubspot') {
            const hubspotToken =
                this.getStringParam(params, 'HubSpotAccessToken') ?? process.env['HUBSPOT_ACCESS_TOKEN'];
            if (hubspotToken) {
                try {
                    const linksResp = await fetch(
                        'https://api.hubapi.com/scheduler/v3/meetings/meeting-links',
                        {
                            method: 'GET',
                            headers: {
                                Authorization: `Bearer ${hubspotToken}`,
                                Accept: 'application/json',
                            },
                        }
                    );
                    if (linksResp.ok) {
                        const linksData = (await linksResp.json()) as {
                            results?: Array<{
                                id?: string;
                                slug?: string;
                                name?: string;
                                link?: string;
                                organizerUserId?: string;
                            }>;
                        };
                        const allLinks = linksData.results ?? [];
                        const requestedSlug = this.getStringParam(params, 'MeetingSlug');
                        const targetLinks = requestedSlug
                            ? allLinks.filter((l) => l.slug === requestedSlug)
                            : allLinks;

                        for (const linkItem of targetLinks) {
                            if (linkItem.link) {
                                meetingLinks.push({
                                    Source: 'HubSpot',
                                    Name: linkItem.name ?? linkItem.slug ?? 'HubSpot Meeting',
                                    Url: linkItem.link,
                                    Slug: linkItem.slug,
                                });
                            }
                            if (linkItem.slug) {
                                const availUrl = `https://api.hubapi.com/scheduler/v3/meetings/meeting-links/book/availability-page/${encodeURIComponent(
                                    linkItem.slug
                                )}?timezone=${encodeURIComponent(timezone)}`;
                                const availResp = await fetch(availUrl, {
                                    method: 'GET',
                                    headers: {
                                        Authorization: `Bearer ${hubspotToken}`,
                                        Accept: 'application/json',
                                    },
                                });
                                if (availResp.ok) {
                                    const availData = (await availResp.json()) as {
                                        linkAvailability?: {
                                            linkAvailabilityByDuration?: Record<
                                                string,
                                                {
                                                    availabilities?: Array<{
                                                        startMillisUtc?: number;
                                                        endMillisUtc?: number;
                                                    }>;
                                                }
                                            >;
                                        };
                                    };
                                    const byDuration =
                                        availData.linkAvailability?.linkAvailabilityByDuration ?? {};
                                    for (const [durationKey, bucket] of Object.entries(byDuration)) {
                                        const durMinutes = Math.round(Number(durationKey) / 60000) || 30;
                                        for (const slot of bucket.availabilities ?? []) {
                                            if (slot.startMillisUtc) {
                                                slots.push({
                                                    Source: 'HubSpot',
                                                    StartTimeISO: new Date(slot.startMillisUtc).toISOString(),
                                                    EndTimeISO: slot.endMillisUtc
                                                        ? new Date(slot.endMillisUtc).toISOString()
                                                        : undefined,
                                                    DurationMinutes: durMinutes,
                                                    BookingUrl: linkItem.link,
                                                    EventTypeName: linkItem.name,
                                                });
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    } else {
                        errors.push(`HubSpot Meetings API returned HTTP ${linksResp.status}`);
                    }
                } catch (hsErr) {
                    errors.push(
                        `HubSpot Meetings API error: ${hsErr instanceof Error ? hsErr.message : String(hsErr)}`
                    );
                }
            }
        }

        // 2. Calendly API v2 (`/users/me`, `/event_types`, `/event_type_available_times`)
        if (externalSystem === 'all' || externalSystem === 'calendly') {
            const calendlyToken =
                this.getStringParam(params, 'CalendlyAccessToken') ?? process.env['CALENDLY_ACCESS_TOKEN'];
            if (calendlyToken) {
                try {
                    const meResp = await fetch('https://api.calendly.com/users/me', {
                        method: 'GET',
                        headers: {
                            Authorization: `Bearer ${calendlyToken}`,
                            Accept: 'application/json',
                        },
                    });
                    if (meResp.ok) {
                        const meData = (await meResp.json()) as {
                            resource?: { uri?: string; email?: string; scheduling_url?: string; name?: string };
                        };
                        const calUserUri = meData.resource?.uri;
                        const calEmail = meData.resource?.email?.trim().toLowerCase();

                        if (calEmail && userEmail && calEmail !== userEmail) {
                            errors.push(
                                `Calendly token belongs to '${calEmail}', which does not match authenticated user '${userEmail}'. Blocked by identity lock.`
                            );
                        } else if (calUserUri) {
                            const etResp = await fetch(
                                `https://api.calendly.com/event_types?user=${encodeURIComponent(calUserUri)}&active=true`,
                                {
                                    method: 'GET',
                                    headers: {
                                        Authorization: `Bearer ${calendlyToken}`,
                                        Accept: 'application/json',
                                    },
                                }
                            );
                            if (etResp.ok) {
                                const etData = (await etResp.json()) as {
                                    collection?: Array<{
                                        uri?: string;
                                        name?: string;
                                        scheduling_url?: string;
                                        duration?: number;
                                    }>;
                                };
                                for (const et of etData.collection ?? []) {
                                    if (et.scheduling_url) {
                                        meetingLinks.push({
                                            Source: 'Calendly',
                                            Name: et.name ?? 'Calendly Event',
                                            Url: et.scheduling_url,
                                        });
                                    }
                                    if (et.uri) {
                                        const availUrl = `https://api.calendly.com/event_type_available_times?event_type=${encodeURIComponent(
                                            et.uri
                                        )}&start_time=${encodeURIComponent(
                                            startTime.toISOString()
                                        )}&end_time=${encodeURIComponent(endTime.toISOString())}`;
                                        const availResp = await fetch(availUrl, {
                                            method: 'GET',
                                            headers: {
                                                Authorization: `Bearer ${calendlyToken}`,
                                                Accept: 'application/json',
                                            },
                                        });
                                        if (availResp.ok) {
                                            const availData = (await availResp.json()) as {
                                                collection?: Array<{
                                                    start_time?: string;
                                                    scheduling_url?: string;
                                                }>;
                                            };
                                            for (const item of availData.collection ?? []) {
                                                if (item.start_time) {
                                                    slots.push({
                                                        Source: 'Calendly',
                                                        StartTimeISO: item.start_time,
                                                        DurationMinutes: et.duration,
                                                        BookingUrl: item.scheduling_url ?? et.scheduling_url,
                                                        EventTypeName: et.name,
                                                    });
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    } else {
                        errors.push(`Calendly API returned HTTP ${meResp.status}`);
                    }
                } catch (calErr) {
                    errors.push(
                        `Calendly API error: ${calErr instanceof Error ? calErr.message : String(calErr)}`
                    );
                }
            }
        }

        this.setOutputParam(params, 'ExternalAvailabilitySlots', slots);
        this.setOutputParam(params, 'MeetingLinks', meetingLinks);
        if (errors.length > 0) {
            this.setOutputParam(params, 'Warnings', errors);
        }

        return {
            Success: errors.length === 0 || slots.length > 0 || meetingLinks.length > 0,
            ResultCode: errors.length > 0 && slots.length === 0 ? 'EXTERNAL_SCHEDULING_ERROR' : 'SUCCESS',
            Message:
                slots.length > 0 || meetingLinks.length > 0
                    ? `Found ${meetingLinks.length} scheduling link(s) and ${slots.length} open slot(s) across external scheduling systems.`
                    : errors.join('; ') || 'No external scheduling credentials (HubSpot/Calendly) configured.',
            Params: params.Params,
        };
    }
}

/**
 * User-scoped action to create, update, respond to (accept/tentativelyAccept/decline), or cancel
 * a calendar event on the calling user's calendar, or generate a single-use Calendly scheduling link.
 *
 * Enforces `CalendarChannelMode` (`Disabled` | `ReadOnly` | `ProposeWithApproval` | `Autonomous`)
 * and `EnterpriseMailboxSecurityGate`.
 */
@RegisterClass(BaseAction, '__ManageMyCalendarEvent')
@RegisterClass(BaseAction, 'Manage My Calendar Event')
export class ManageMyCalendarEventAction extends BaseUserScopedCommunicationAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const contextUser = params.ContextUser;
        if (!contextUser?.ID) {
            return {
                Success: false,
                ResultCode: 'MISSING_USER_CONTEXT',
                Message: 'Manage My Calendar Event requires a valid ContextUser.',
                Params: params.Params,
            };
        }
        const overrideRejection = this.validateNoForbiddenOverrideParams(params);
        if (overrideRejection) {
            return overrideRejection;
        }

        try {
            const { agentId, policy, errorResult } = await this.resolveAgentAndUserPolicy(params, contextUser);
            if (errorResult) {
                return errorResult;
            }
            const calEval = AgentUserPolicyEngine.Instance.EvaluateCalendarOperation(policy, true);
            if (calEval.verdict === 'Deny') {
                return this.buildStructuredFailureResult(
                    params,
                    BuildPolicyBlockedStructuredError({
                        Message: calEval.reason,
                        PolicyField: 'CalendarChannelMode',
                        CurrentPolicyMode: calEval.mode,
                        RequiredPolicyMode: 'ProposeWithApproval or Autonomous',
                    }),
                    {
                        ResultCodeOverride: 'POLICY_DENIED',
                        MessageOverride: calEval.reason,
                    }
                );
            }

            const operation =
                (this.getStringParam(params, 'Operation') as
                    | 'Create'
                    | 'Update'
                    | 'Respond'
                    | 'Cancel'
                    | 'CreateCalendlySingleUseLink'
                    | null) ?? 'Create';

            if (operation === 'CreateCalendlySingleUseLink') {
                return await this.createCalendlySingleUseLink(params);
            }

            const resolved = await this.resolveActiveProvider(params, contextUser, true);
            if (!resolved) {
                return {
                    Success: false,
                    ResultCode: 'NO_CALENDAR_PROVIDER',
                    Message: 'No active communication provider with SupportsCalendar=true is configured.',
                    Params: params.Params,
                };
            }

            const gate = await this.evaluateEnterpriseMailboxGate(
                resolved.providerEntity,
                resolved.providerInstance,
                contextUser,
                'Calendar',
                false,
                agentId,
                params.Provider,
                this.resolveTrustedCallerIdentity(params)
            );
            if (!gate.Allowed) {
                return this.buildGateFailureResult(
                    params,
                    gate,
                    'Permissions granted — please retry managing my calendar event.'
                );
            }

            const calendarBindingResult = this.buildCalendarBinding(
                params,
                operation,
                gate.TargetMailbox,
                resolved.providerEntity.Name
            );
            if ('errorResult' in calendarBindingResult) {
                return calendarBindingResult.errorResult;
            }
            const calendarBinding = calendarBindingResult.binding;

            const callingAgentId = this.resolveCallingAgentId(params);
            const confirmedApprovalId = this.getStringParam(params, 'ConfirmedApprovalRequestID');
            let approvalVerified = false;
            if (calEval.verdict === 'RequireApproval' && confirmedApprovalId) {
                const allowedAgentIds = ResolveAllowedApprovalAgentIds(agentId, callingAgentId);
                const approvalMd = this.resolveApprovalMetadataProvider(params, contextUser);
                const verification = await VerifyAndConsumeBoundApprovalRequest({
                    ApprovalRequestId: confirmedApprovalId,
                    OwnerUserId: contextUser.ID,
                    AllowedAgentIds: allowedAgentIds,
                    CallingAgentId: callingAgentId,
                    ExpectedBinding: calendarBinding,
                    ContextUser: contextUser,
                    Provider: approvalMd,
                });
                if (verification.Status !== 'approved_and_consumed') {
                    return this.buildApprovalVerificationFailureResult(params, verification);
                }
                approvalVerified = true;
            }
            const explicitDryRun = this.getBooleanParam(params, 'DryRun') ?? false;
            const requiresApproval = calEval.verdict === 'RequireApproval' && !approvalVerified;
            const isDryRun = explicitDryRun || requiresApproval;

            if (!isDryRun) {
                const scopeFailure = this.checkDelegatedScopesBeforeOperation(
                    params,
                    gate,
                    resolved.providerEntity.Name,
                    'CalendarWrite',
                    'create or update calendar events',
                    'Permissions granted — please retry managing my calendar event.'
                );
                if (scopeFailure) {
                    return scopeFailure;
                }
            }

            if (operation === 'Create') {
                const subject = this.getStringParam(params, 'Subject') ?? 'Meeting';
                const startIso = this.getStringParam(params, 'StartTime')!;
                const endIso = this.getStringParam(params, 'EndTime')!;
                const attendeeEmails = this.parseStringArrayParam(params, 'AttendeeEmails');
                const createParams: CreateCalendarEventParams = {
                    Identifier: gate.TargetMailbox,
                    Subject: subject,
                    Body: this.getStringParam(params, 'Body') ?? undefined,
                    IsHTML: this.getBooleanParam(params, 'IsHTML') ?? false,
                    StartTime: new Date(startIso),
                    EndTime: new Date(endIso),
                    TimeZone: this.getStringParam(params, 'TimeZone') ?? 'UTC',
                    Location: this.getStringParam(params, 'Location') ?? undefined,
                    Attendees: attendeeEmails.map((email) => ({ Email: email, Required: true })),
                    IsOnlineMeeting: this.getBooleanParam(params, 'IsOnlineMeeting') ?? true,
                    DryRun: isDryRun,
                };

                const res = gate.DelegatedCredentials
                    ? await resolved.providerInstance.CreateCalendarEvent(createParams, gate.DelegatedCredentials)
                    : await resolved.providerInstance.CreateCalendarEvent(createParams);
                if (!res.Success) {
                    const enriched = EnrichProviderStructuredError({
                        ProviderName: resolved.providerEntity.Name,
                        ProviderStructuredError: res.StructuredError,
                        RawErrorMessage: res.ErrorMessage ?? 'Failed to create calendar event.',
                        AccountTypeCode: gate.AccountTypeCode,
                        GrantedScopes: gate.GrantedScopes,
                        RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'CalendarWrite'),
                    });
                    return this.buildStructuredFailureResult(params, enriched, {
                        MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                        OnSuccessPrompt: 'Permissions granted — please retry creating the calendar event.',
                    });
                }

                if (requiresApproval) {
                    return await this.buildApprovalRequiredResult(
                        params,
                        contextUser,
                        agentId,
                        callingAgentId,
                        `Approve calendar invite: "${subject}" (${startIso} - ${endIso})`,
                        {
                            Operation: 'CreateCalendarEvent',
                            TargetMailbox: gate.TargetMailbox,
                            EventPreview: res.Event,
                            AttendeeEmails: attendeeEmails,
                        },
                        calendarBinding,
                        (reqId) =>
                            `CalendarChannelMode is 'ProposeWithApproval'. Created dry-run preview for '${subject}' and queued approval request${reqId ? ` (${reqId})` : ''}.`,
                        `CalendarChannelMode is 'ProposeWithApproval'. Created dry-run preview for '${subject}'. ` +
                            `Present an inline approval card (responseForm with variant: "approval") summarizing the event title, time, and attendees; ` +
                            `once approved, re-invoke with ConfirmedApprovalRequestID.`,
                        [{ Name: 'EventPreview', Value: res.Event }]
                    );
                }

                this.setOutputParam(params, 'Event', res.Event);
                this.setOutputParam(params, 'OnlineMeetingUrl', res.OnlineMeetingUrl);
                return {
                    Success: true,
                    ResultCode: isDryRun ? 'DRY_RUN_SUCCESS' : 'SUCCESS',
                    Message: `Created calendar event '${subject}' on ${gate.TargetMailbox}.`,
                    Params: params.Params,
                };
            }

            const eventId = this.getStringParam(params, 'EventID')!;

            if (operation === 'Update') {
                const startIso = this.getStringParam(params, 'StartTime');
                const endIso = this.getStringParam(params, 'EndTime');
                const attendeeEmails = this.parseStringArrayParam(params, 'AttendeeEmails');
                const updateParams: UpdateCalendarEventParams = {
                    Identifier: gate.TargetMailbox,
                    EventID: eventId,
                    Subject: this.getStringParam(params, 'Subject') ?? undefined,
                    Body: this.getStringParam(params, 'Body') ?? undefined,
                    StartTime: startIso ? new Date(startIso) : undefined,
                    EndTime: endIso ? new Date(endIso) : undefined,
                    TimeZone: this.getStringParam(params, 'TimeZone') ?? undefined,
                    Location: this.getStringParam(params, 'Location') ?? undefined,
                    Attendees:
                        attendeeEmails.length > 0
                            ? attendeeEmails.map((email) => ({ Email: email, Required: true }))
                            : undefined,
                    DryRun: isDryRun,
                };
                const res = gate.DelegatedCredentials
                    ? await resolved.providerInstance.UpdateCalendarEvent(updateParams, gate.DelegatedCredentials)
                    : await resolved.providerInstance.UpdateCalendarEvent(updateParams);
                if (!res.Success) {
                    const enriched = EnrichProviderStructuredError({
                        ProviderName: resolved.providerEntity.Name,
                        ProviderStructuredError: res.StructuredError,
                        RawErrorMessage: res.ErrorMessage ?? 'Failed to update calendar event.',
                        AccountTypeCode: gate.AccountTypeCode,
                        GrantedScopes: gate.GrantedScopes,
                        RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'CalendarWrite'),
                    });
                    return this.buildStructuredFailureResult(params, enriched, {
                        MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                        OnSuccessPrompt: 'Permissions granted — please retry updating the calendar event.',
                    });
                }
                if (requiresApproval) {
                    return await this.buildApprovalRequiredResult(
                        params,
                        contextUser,
                        agentId,
                        callingAgentId,
                        `Approve calendar update for event ${eventId}`,
                        { Operation: 'UpdateCalendarEvent', EventID: eventId, Updates: updateParams },
                        calendarBinding,
                        (reqId) => `Queued approval request${reqId ? ` (${reqId})` : ''} to update calendar event '${eventId}'.`,
                        `Approval is required before updating calendar event '${eventId}'. Present an inline approval card (responseForm with variant: "approval") and re-invoke with ConfirmedApprovalRequestID once approved.`
                    );
                }
                this.setOutputParam(params, 'Event', res.Event);
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: `Updated calendar event '${eventId}' on ${gate.TargetMailbox}.`,
                    Params: params.Params,
                };
            }

            if (operation === 'Respond') {
                const responseType =
                    (this.getStringParam(params, 'Response') as RespondToCalendarEventParams['Response'] | null) ??
                    'Accept';
                const comment = this.getStringParam(params, 'Comment') ?? undefined;
                const rsvpParams: RespondToCalendarEventParams = {
                    Identifier: gate.TargetMailbox,
                    EventID: eventId,
                    Response: responseType,
                    Comment: comment,
                    SendResponse: this.getBooleanParam(params, 'SendResponse') ?? true,
                    DryRun: isDryRun,
                };
                const res = gate.DelegatedCredentials
                    ? await resolved.providerInstance.RespondToCalendarEvent(rsvpParams, gate.DelegatedCredentials)
                    : await resolved.providerInstance.RespondToCalendarEvent(rsvpParams);
                if (!res.Success) {
                    const enriched = EnrichProviderStructuredError({
                        ProviderName: resolved.providerEntity.Name,
                        ProviderStructuredError: res.StructuredError,
                        RawErrorMessage: res.ErrorMessage ?? 'Failed to respond to calendar event.',
                        AccountTypeCode: gate.AccountTypeCode,
                        GrantedScopes: gate.GrantedScopes,
                        RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'CalendarWrite'),
                    });
                    return this.buildStructuredFailureResult(params, enriched, {
                        MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                        OnSuccessPrompt: 'Permissions granted — please retry responding to the calendar event.',
                    });
                }
                if (requiresApproval) {
                    return await this.buildApprovalRequiredResult(
                        params,
                        contextUser,
                        agentId,
                        callingAgentId,
                        `Approve RSVP '${responseType}' for event ${eventId}`,
                        { Operation: 'RespondToCalendarEvent', EventID: eventId, Response: responseType, Comment: comment ?? null },
                        calendarBinding,
                        (reqId) => `Queued approval request${reqId ? ` (${reqId})` : ''} to RSVP '${responseType}' to event '${eventId}'.`,
                        `Approval is required before responding '${responseType}' to calendar event '${eventId}'. Present an inline approval card (responseForm with variant: "approval") and re-invoke with ConfirmedApprovalRequestID once approved.`
                    );
                }
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: `Responded '${responseType}' to calendar event '${eventId}'.`,
                    Params: params.Params,
                };
            }

            // Cancel
            const cancelComment = this.getStringParam(params, 'Comment') ?? undefined;
            const cancelParams = {
                Identifier: gate.TargetMailbox,
                EventID: eventId,
                Comment: cancelComment,
                DryRun: isDryRun,
            };
            const cancelRes = gate.DelegatedCredentials
                ? await resolved.providerInstance.CancelCalendarEvent(cancelParams, gate.DelegatedCredentials)
                : await resolved.providerInstance.CancelCalendarEvent(cancelParams);
            if (!cancelRes.Success) {
                const enriched = EnrichProviderStructuredError({
                    ProviderName: resolved.providerEntity.Name,
                    ProviderStructuredError: cancelRes.StructuredError,
                    RawErrorMessage: cancelRes.ErrorMessage ?? 'Failed to cancel calendar event.',
                    AccountTypeCode: gate.AccountTypeCode,
                    GrantedScopes: gate.GrantedScopes,
                    RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'CalendarWrite'),
                });
                return this.buildStructuredFailureResult(params, enriched, {
                    MessageOverride: cancelRes.ErrorMessage ?? enriched.UserActionMessage,
                    OnSuccessPrompt: 'Permissions granted — please retry cancelling the calendar event.',
                });
            }
            if (requiresApproval) {
                return await this.buildApprovalRequiredResult(
                    params,
                    contextUser,
                    agentId,
                    callingAgentId,
                    `Approve cancellation of calendar event ${eventId}`,
                    { Operation: 'CancelCalendarEvent', EventID: eventId, Comment: cancelComment ?? null },
                    calendarBinding,
                    (reqId) => `Queued approval request${reqId ? ` (${reqId})` : ''} to cancel event '${eventId}'.`,
                    `Approval is required before cancelling calendar event '${eventId}'. Present an inline approval card (responseForm with variant: "approval") and re-invoke with ConfirmedApprovalRequestID once approved.`
                );
            }
            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Cancelled calendar event '${eventId}' on ${gate.TargetMailbox}.`,
                Params: params.Params,
            };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`ManageMyCalendarEventAction error: ${msg}`);
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: `Error managing calendar event: ${msg}`,
                Params: params.Params,
            };
        }
    }

    private buildCalendarBinding(
        params: RunActionParams,
        operation: 'Create' | 'Update' | 'Respond' | 'Cancel',
        targetMailbox: string,
        providerName: string
    ): { binding: CalendarApprovalBindingInput } | { errorResult: ActionResultSimple } {
        if (operation === 'Create') {
            const startIso = this.getStringParam(params, 'StartTime');
            const endIso = this.getStringParam(params, 'EndTime');
            if (!startIso || !endIso) {
                return {
                    errorResult: {
                        Success: false,
                        ResultCode: 'MISSING_PARAMETERS',
                        Message: 'Create calendar event requires StartTime and EndTime (ISO-8601).',
                        Params: params.Params,
                    },
                };
            }
            return {
                binding: {
                    Channel: 'Calendar',
                    Operation: 'CreateEvent',
                    TargetMailbox: targetMailbox,
                    ProviderName: providerName,
                    Subject: this.getStringParam(params, 'Subject') ?? 'Meeting',
                    Body: this.getStringParam(params, 'Body') ?? '',
                    IsHTML: this.getBooleanParam(params, 'IsHTML') ?? false,
                    Location: this.getStringParam(params, 'Location') ?? '',
                    StartTime: startIso,
                    EndTime: endIso,
                    TimeZone: this.getStringParam(params, 'TimeZone') ?? 'UTC',
                    Attendees: this.parseStringArrayParam(params, 'AttendeeEmails'),
                    IsOnlineMeeting: this.getBooleanParam(params, 'IsOnlineMeeting') ?? true,
                },
            };
        }

        const eventId = this.getStringParam(params, 'EventID');
        if (!eventId) {
            return {
                errorResult: {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETERS',
                    Message: `Calendar operation '${operation}' requires EventID.`,
                    Params: params.Params,
                },
            };
        }

        if (operation === 'Update') {
            return {
                binding: {
                    Channel: 'Calendar',
                    Operation: 'UpdateEvent',
                    TargetMailbox: targetMailbox,
                    ProviderName: providerName,
                    EventID: eventId,
                    Subject: this.getStringParam(params, 'Subject') ?? '',
                    Body: this.getStringParam(params, 'Body') ?? '',
                    Location: this.getStringParam(params, 'Location') ?? '',
                    StartTime: this.getStringParam(params, 'StartTime') ?? '',
                    EndTime: this.getStringParam(params, 'EndTime') ?? '',
                    TimeZone: this.getStringParam(params, 'TimeZone') ?? '',
                    Attendees: this.parseStringArrayParam(params, 'AttendeeEmails'),
                },
            };
        }

        if (operation === 'Respond') {
            return {
                binding: {
                    Channel: 'Calendar',
                    Operation: 'RespondToEvent',
                    TargetMailbox: targetMailbox,
                    ProviderName: providerName,
                    EventID: eventId,
                    Response: this.getStringParam(params, 'Response') ?? 'Accept',
                    Comment: this.getStringParam(params, 'Comment') ?? '',
                    SendResponse: this.getBooleanParam(params, 'SendResponse') ?? true,
                },
            };
        }

        return {
            binding: {
                Channel: 'Calendar',
                Operation: 'CancelEvent',
                TargetMailbox: targetMailbox,
                ProviderName: providerName,
                EventID: eventId,
                Comment: this.getStringParam(params, 'Comment') ?? '',
            },
        };
    }

    private async createCalendlySingleUseLink(params: RunActionParams): Promise<ActionResultSimple> {
        const calendlyToken =
            this.getStringParam(params, 'CalendlyAccessToken') ?? process.env['CALENDLY_ACCESS_TOKEN'];
        const eventTypeUri = this.getStringParam(params, 'CalendlyEventTypeUri');
        if (!calendlyToken || !eventTypeUri) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMETERS',
                Message:
                    'CreateCalendlySingleUseLink requires CalendlyEventTypeUri and a configured Calendly access token.',
                Params: params.Params,
            };
        }

        const resp = await fetch('https://api.calendly.com/scheduling_links', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${calendlyToken}`,
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: JSON.stringify({
                max_event_count: 1,
                owner: eventTypeUri,
                owner_type: 'EventType',
            }),
        });

        if (!resp.ok) {
            return {
                Success: false,
                ResultCode: 'CALENDLY_ERROR',
                Message: `Calendly scheduling_links returned HTTP ${resp.status}`,
                Params: params.Params,
            };
        }

        const data = (await resp.json()) as { resource?: { booking_url?: string } };
        const bookingUrl = data.resource?.booking_url ?? null;
        this.setOutputParam(params, 'BookingUrl', bookingUrl);
        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Generated single-use Calendly booking link: ${bookingUrl}`,
            Params: params.Params,
        };
    }
}

/**
 * User-scoped action to read messages, search threads, or create/reply/forward drafts
 * in the calling user's personal mailbox or dedicated agent utility mailbox.
 *
 * Security Invariant:
 * - Never accepts an arbitrary `From` or `Mailbox` parameter from the LLM.
 * - Enforces `EmailChannelMode` and `EnterpriseMailboxSecurityGate`.
 */
@RegisterClass(BaseAction, '__ManageMyEmailInbox')
@RegisterClass(BaseAction, 'Manage My Email Inbox and Drafts')
export class ManageMyEmailInboxAction extends BaseUserScopedCommunicationAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const contextUser = params.ContextUser;
        if (!contextUser?.ID) {
            return {
                Success: false,
                ResultCode: 'MISSING_USER_CONTEXT',
                Message: 'Manage My Email Inbox and Drafts requires a valid ContextUser.',
                Params: params.Params,
            };
        }
        const overrideRejection = this.validateNoForbiddenOverrideParams(params);
        if (overrideRejection) {
            return overrideRejection;
        }

        try {
            const { agentId, policy, errorResult } = await this.resolveAgentAndUserPolicy(params, contextUser);
            if (errorResult) {
                return errorResult;
            }
            const rawOperation = this.getStringParam(params, 'Operation');
            const operation = this.normalizeEmailOperation(rawOperation);
            if (!operation) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_OPERATION',
                    Message: `Unknown Operation '${rawOperation}'. Use one of: ListMessages, SearchMessages, GetSingleMessage, ListFolders, CreateFolder, MoveMessage, ArchiveMessage, MarkAsRead, DeleteMessage, CreateDraft, Send, Reply, Forward.`,
                    Params: params.Params,
                };
            }

            const isOrganizeOp =
                operation === 'CreateFolder' ||
                operation === 'MoveMessage' ||
                operation === 'ArchiveMessage' ||
                operation === 'MarkAsRead';
            const isDeleteOp = operation === 'DeleteMessage';

            let requiresApproval = false;
            if (isOrganizeOp || isDeleteOp) {
                const emailChannelPolicy = await LoadAndResolveEffectiveChannelPolicy(
                    policy,
                    COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                    undefined,
                    contextUser,
                    { provider: params.Provider }
                );
                const orgEval = AgentUserPolicyEngine.Instance.EvaluateEmailInboxOrganization(
                    policy,
                    emailChannelPolicy.Settings,
                    isDeleteOp ? 'Delete' : 'Organize'
                );
                if (orgEval.verdict === 'Deny') {
                    return this.buildStructuredFailureResult(
                        params,
                        BuildPolicyBlockedStructuredError({
                            Message: orgEval.reason,
                            PolicyField: orgEval.policyField,
                            CurrentPolicyMode: orgEval.mode,
                            RequiredPolicyMode: isDeleteOp ? 'allowInboxDelete=true' : 'allowInboxOrganization=true',
                        }),
                        {
                            MessageOverride: orgEval.reason,
                        }
                    );
                }
                requiresApproval = orgEval.verdict === 'RequireApproval';
            } else {
                const opCategory: 'Read' | 'Draft' | 'Send' =
                    operation === 'ListMessages' ||
                    operation === 'SearchMessages' ||
                    operation === 'GetSingleMessage' ||
                    operation === 'ListFolders'
                        ? 'Read'
                        : operation === 'CreateDraft'
                        ? 'Draft'
                        : 'Send';

                const emailEval = AgentUserPolicyEngine.Instance.EvaluateEmailOperation(policy, opCategory);
                if (emailEval.verdict === 'Deny') {
                    return this.buildStructuredFailureResult(
                        params,
                        BuildPolicyBlockedStructuredError({
                            Message: emailEval.reason,
                            PolicyField: 'EmailChannelMode',
                            CurrentPolicyMode: emailEval.mode,
                            RequiredPolicyMode: opCategory === 'Send' ? 'SendAsUser or SendAsAgent' : 'DraftOnly',
                        }),
                        {
                            ResultCodeOverride: 'POLICY_DENIED',
                            MessageOverride: emailEval.reason,
                        }
                    );
                }
                requiresApproval = emailEval.verdict === 'RequireApproval';
            }

            const to = this.getStringParam(params, 'To') ?? '';
            const subject = this.getStringParam(params, 'Subject') ?? '';
            const body = this.getStringParam(params, 'Body') ?? '';
            const cc = this.parseStringArrayParam(params, 'CCRecipients');
            const messageId = this.getStringParam(params, 'MessageID') ?? '';
            const messageIds = ResolveBatchMessageIDs(messageId || undefined, this.parseStringArrayParam(params, 'MessageIDs'));
            const isHtml = this.getBooleanParam(params, 'IsHTML') ?? false;

            const callingAgentId = this.resolveCallingAgentId(params);
            const confirmedApprovalId = this.getStringParam(params, 'ConfirmedApprovalRequestID');
            const approvalMd = this.resolveApprovalMetadataProvider(params, contextUser);
            let approvalVerified = false;

            // Approval comes BEFORE transport. The approval is about the content and the intent; whether
            // a provider can deliver it is a separate question answered after the user has said yes.
            // Checking the provider first meant a blocked mailbox silently prevented the approval from
            // ever being raised, and the agent fell back to pasting a draft into the chat.
            if (requiresApproval) {
                if (isDeleteOp && messageIds.length === 0) {
                    return {
                        Success: false,
                        ResultCode: 'MISSING_PARAMETERS',
                        Message: 'DeleteMessage requires MessageID or MessageIDs.',
                        Params: params.Params,
                    };
                }
                const fromLabel = this.describeIntendedSender(policy, contextUser);
                const requestedProviderName = this.getStringParam(params, 'ProviderName') ?? '';
                const emailBinding: EmailApprovalBindingInput = isDeleteOp
                    ? {
                          Channel: 'Email',
                          Operation: 'DeleteMessage',
                          TargetMailbox: fromLabel,
                          ProviderName: requestedProviderName,
                          MessageID: messageIds.length === 1 ? messageIds[0] : '',
                          MessageIDs: messageIds,
                      }
                    : {
                          Channel: 'Email',
                          Operation: operation as EmailApprovalOperation,
                          TargetMailbox: fromLabel,
                          ProviderName: requestedProviderName,
                          To: to,
                          CCRecipients: cc,
                          Subject: subject,
                          Body: body,
                          IsHTML: isHtml,
                          MessageID: messageId,
                      };
                if (!confirmedApprovalId) {
                    const summary = isDeleteOp
                        ? `Approve moving ${messageIds.length} email message(s) to Trash in ${fromLabel}`
                        : `Approve outbound email (${operation}) from ${fromLabel} to ${to}: ${subject}`;
                    const payloadDetails: Record<string, unknown> = isDeleteOp
                        ? {
                              Operation: 'DeleteMessage',
                              TargetMailbox: fromLabel,
                              MessageIDs: messageIds,
                              PermanentDelete: false,
                          }
                        : {
                              Operation: operation,
                              From: fromLabel,
                              To: to,
                              CCRecipients: cc,
                              Subject: subject,
                              Body: body,
                              IsHTML: isHtml,
                              MessageID: messageId || null,
                          };
                    return await this.buildApprovalRequiredResult(
                        params,
                        contextUser,
                        agentId,
                        callingAgentId,
                        summary,
                        payloadDetails,
                        emailBinding,
                        (reqId) =>
                            isDeleteOp
                                ? `Queued approval request${reqId ? ` (${reqId})` : ''} to move ${messageIds.length} message(s) to Trash. Nothing has been deleted. Once approved, call this action again with ConfirmedApprovalRequestID='${reqId ?? '<request id>'}'.`
                                : `Queued approval request${reqId ? ` (${reqId})` : ''} for ${operation} to ${to}. ` +
                                  `Nothing has been sent. When it is approved, call this action again with the same ` +
                                  `parameters plus ConfirmedApprovalRequestID='${reqId ?? '<request id>'}' to deliver it.`,
                        isDeleteOp
                            ? `Approval is required before moving ${messageIds.length} message(s) to Trash. Nothing has been deleted. Present an inline approval card (responseForm with variant: "approval") and re-invoke with ConfirmedApprovalRequestID once approved.`
                            : `Approval is required for ${operation} to ${to}. Nothing has been sent. ` +
                              `Present an inline approval card (responseForm with variant: "approval") summarizing the recipient, subject, and message; ` +
                              `once approved, re-invoke this action with the same parameters plus ConfirmedApprovalRequestID.`
                    );
                }

                const allowedAgentIds = ResolveAllowedApprovalAgentIds(agentId, callingAgentId);
                const verification = await VerifyAndConsumeBoundApprovalRequest({
                    ApprovalRequestId: confirmedApprovalId,
                    OwnerUserId: contextUser.ID,
                    AllowedAgentIds: allowedAgentIds,
                    CallingAgentId: callingAgentId,
                    ExpectedBinding: emailBinding,
                    ContextUser: contextUser,
                    Provider: approvalMd,
                });
                if (verification.Status !== 'approved_and_consumed') {
                    return this.buildApprovalVerificationFailureResult(params, verification);
                }
                approvalVerified = true;
            }

            const resolved = await this.resolveActiveProvider(params, contextUser, false);
            if (!resolved) {
                return {
                    Success: false,
                    ResultCode: 'NO_EMAIL_PROVIDER',
                    Message: this.noProviderMessage(),
                    Params: params.Params,
                };
            }

            const isOutboundSendOrDraft =
                operation === 'Send' ||
                operation === 'Reply' ||
                operation === 'Forward' ||
                operation === 'CreateDraft';
            const preferUtility = policy?.EmailChannelMode === 'SendAsAgent' && isOutboundSendOrDraft;
            const gate = await this.evaluateEnterpriseMailboxGate(
                resolved.providerEntity,
                resolved.providerInstance,
                contextUser,
                'Mail',
                preferUtility,
                agentId,
                params.Provider,
                this.resolveTrustedCallerIdentity(params)
            );
            if (!gate.Allowed) {
                return this.buildGateFailureResult(
                    params,
                    gate,
                    'Permissions granted — please retry accessing my email inbox.'
                );
            }

            if (requiresApproval && !approvalVerified) {
                return {
                    Success: false,
                    ResultCode: 'APPROVAL_REQUIRED',
                    Message: isDeleteOp
                        ? 'Moving messages to Trash requires a verified approval request.'
                        : 'Outbound email requires a verified approval request before delivery.',
                    Params: params.Params,
                };
            }

            if (operation === 'CreateFolder') {
                return await this.runCreateFolder(params, gate, resolved.providerEntity.Name, resolved.providerInstance);
            }
            if (operation === 'MoveMessage') {
                return await this.runMoveMessage(params, gate, resolved.providerEntity.Name, resolved.providerInstance, messageIds);
            }
            if (operation === 'ArchiveMessage') {
                return await this.runArchiveMessage(params, gate, resolved.providerEntity.Name, resolved.providerInstance, messageIds);
            }
            if (operation === 'MarkAsRead') {
                return await this.runMarkAsRead(
                    params,
                    gate,
                    resolved.providerEntity.Name,
                    resolved.providerInstance,
                    messageIds,
                    rawOperation
                );
            }
            if (operation === 'DeleteMessage') {
                return await this.runDeleteMessage(params, gate, resolved.providerEntity.Name, resolved.providerInstance, messageIds);
            }

            if (operation === 'ListFolders') {
                const parentFolderId = this.getStringParam(params, 'ParentFolderID') ?? undefined;
                const listFoldersParams: ListFoldersParams = {
                    ParentFolderID: parentFolderId,
                    ContextData: { Email: gate.TargetMailbox },
                };
                const res = gate.DelegatedCredentials
                    ? await resolved.providerInstance.ListFolders(listFoldersParams, gate.DelegatedCredentials)
                    : await resolved.providerInstance.ListFolders(listFoldersParams);
                if (!res.Success) {
                    const enriched = EnrichProviderStructuredError({
                        ProviderName: resolved.providerEntity.Name,
                        ProviderStructuredError: res.StructuredError,
                        RawErrorMessage: res.ErrorMessage ?? 'Failed to list mail folders.',
                        AccountTypeCode: gate.AccountTypeCode,
                        GrantedScopes: gate.GrantedScopes,
                        RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'MailRead'),
                    });
                    return this.buildStructuredFailureResult(params, enriched, {
                        MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                        OnSuccessPrompt: 'Permissions granted — please retry listing my mail folders.',
                    });
                }
                const folders = res.Folders ?? [];
                this.setOutputParam(params, 'Folders', folders);
                this.setOutputParam(params, 'TargetMailbox', gate.TargetMailbox);
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: `Retrieved ${folders.length} mail folder(s) for ${gate.TargetMailbox}${parentFolderId ? ` under '${parentFolderId}'` : ''}.`,
                    Params: params.Params,
                };
            }

            if (operation === 'ListMessages') {
                const includeFolders = this.parseStringArrayParam(params, 'IncludeFolders');
                const excludeFolders = this.parseStringArrayParam(params, 'ExcludeFolders');
                const listParams: GetMessagesParams = {
                    Identifier: gate.TargetMailbox,
                    NumMessages: this.getNumericParam(params, 'MaxMessages') ?? 20,
                    UnreadOnly: this.getBooleanParam(params, 'UnreadOnly') ?? false,
                    ...(includeFolders.length > 0 ? { IncludeFolders: includeFolders } : {}),
                    ...(excludeFolders.length > 0 ? { ExcludeFolders: excludeFolders } : {}),
                    ContextData: { Email: gate.TargetMailbox },
                };
                const res = gate.DelegatedCredentials
                    ? await resolved.providerInstance.GetMessages(listParams, gate.DelegatedCredentials)
                    : await resolved.providerInstance.GetMessages(listParams);
                if (!res.Success) {
                    const enriched = EnrichProviderStructuredError({
                        ProviderName: resolved.providerEntity.Name,
                        ProviderStructuredError: res.StructuredError,
                        RawErrorMessage: res.ErrorMessage ?? 'Failed to list messages.',
                        AccountTypeCode: gate.AccountTypeCode,
                        GrantedScopes: gate.GrantedScopes,
                        RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'MailRead'),
                    });
                    return this.buildStructuredFailureResult(params, enriched, {
                        MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                        OnSuccessPrompt: 'Permissions granted — please retry checking my email messages.',
                    });
                }
                this.setOutputParam(params, 'Messages', res.Messages);
                this.setOutputParam(params, 'TargetMailbox', gate.TargetMailbox);
                const filterDetails: string[] = [];
                if (includeFolders.length > 0) {
                    filterDetails.push(`IncludeFolders=[${includeFolders.join(', ')}]`);
                }
                if (excludeFolders.length > 0) {
                    filterDetails.push(`ExcludeFolders=[${excludeFolders.join(', ')}]`);
                }
                const filterSuffix = filterDetails.length > 0 ? ` (${filterDetails.join('; ')})` : '';
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: `Retrieved ${res.Messages.length} message(s) for ${gate.TargetMailbox}${filterSuffix}.`,
                    Params: params.Params,
                };
            }

            if (operation === 'SearchMessages') {
                const query = this.getStringParam(params, 'Query') ?? '';
                const searchParams = {
                    Query: query,
                    MaxResults: this.getNumericParam(params, 'MaxMessages') ?? 20,
                    ContextData: { Email: gate.TargetMailbox },
                };
                const res = gate.DelegatedCredentials
                    ? await resolved.providerInstance.SearchMessages(searchParams, gate.DelegatedCredentials)
                    : await resolved.providerInstance.SearchMessages(searchParams);
                if (!res.Success) {
                    const enriched = EnrichProviderStructuredError({
                        ProviderName: resolved.providerEntity.Name,
                        ProviderStructuredError: res.StructuredError,
                        RawErrorMessage: res.ErrorMessage ?? 'Failed to search messages.',
                        AccountTypeCode: gate.AccountTypeCode,
                        GrantedScopes: gate.GrantedScopes,
                        RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'MailRead'),
                    });
                    return this.buildStructuredFailureResult(params, enriched, {
                        MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                        OnSuccessPrompt: 'Permissions granted — please retry searching my email messages.',
                    });
                }
                this.setOutputParam(params, 'Messages', res.Messages ?? []);
                this.setOutputParam(params, 'TargetMailbox', gate.TargetMailbox);
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: `Found ${res.Messages?.length ?? 0} message(s) matching '${query}' in ${gate.TargetMailbox}.`,
                    Params: params.Params,
                };
            }

            if (operation === 'GetSingleMessage') {
                const singleMessageId = this.getStringParam(params, 'MessageID');
                if (!singleMessageId) {
                    return {
                        Success: false,
                        ResultCode: 'MISSING_PARAMETERS',
                        Message: 'GetSingleMessage requires MessageID.',
                        Params: params.Params,
                    };
                }
                const singleParams = {
                    MessageID: singleMessageId,
                    ContextData: { Email: gate.TargetMailbox },
                };
                const res = gate.DelegatedCredentials
                    ? await resolved.providerInstance.GetSingleMessage(singleParams, gate.DelegatedCredentials)
                    : await resolved.providerInstance.GetSingleMessage(singleParams);
                if (!res.Success) {
                    const enriched = EnrichProviderStructuredError({
                        ProviderName: resolved.providerEntity.Name,
                        ProviderStructuredError: res.StructuredError,
                        RawErrorMessage: res.ErrorMessage ?? 'Failed to get message.',
                        AccountTypeCode: gate.AccountTypeCode,
                        GrantedScopes: gate.GrantedScopes,
                        RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'MailRead'),
                    });
                    return this.buildStructuredFailureResult(params, enriched, {
                        MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                        OnSuccessPrompt: 'Permissions granted — please retry reading that email message.',
                    });
                }
                this.setOutputParam(params, 'Message', res.Message);
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: `Retrieved message '${singleMessageId}' from ${gate.TargetMailbox}.`,
                    Params: params.Params,
                };
            }

            // CreateDraft / Send / Reply / Forward
            const draftMessage = {
                From: gate.TargetMailbox,
                To: to,
                Subject: subject,
                ProcessedSubject: subject,
                Body: body,
                ProcessedBody: body,
                HTMLBody: this.getBooleanParam(params, 'IsHTML') ? body : '',
                ProcessedHTMLBody: this.getBooleanParam(params, 'IsHTML') ? body : '',
                CCRecipients: cc,
                BCCRecipients: [],
                ContextData: { Email: gate.TargetMailbox },
            } as unknown as ProcessedMessage;

            if (operation === 'CreateDraft') {
                const draftParams = {
                    Message: draftMessage,
                    ContextData: { Email: gate.TargetMailbox },
                };
                const draftRes = gate.DelegatedCredentials
                    ? await resolved.providerInstance.CreateDraft(draftParams, gate.DelegatedCredentials)
                    : await resolved.providerInstance.CreateDraft(draftParams);
                if (!draftRes.Success) {
                    const enriched = EnrichProviderStructuredError({
                        ProviderName: resolved.providerEntity.Name,
                        ProviderStructuredError: draftRes.StructuredError,
                        RawErrorMessage: draftRes.ErrorMessage ?? 'Failed to create draft.',
                        AccountTypeCode: gate.AccountTypeCode,
                        GrantedScopes: gate.GrantedScopes,
                        RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'MailOrganize'),
                    });
                    return this.buildStructuredFailureResult(params, enriched, {
                        MessageOverride: draftRes.ErrorMessage ?? enriched.UserActionMessage,
                        OnSuccessPrompt: 'Permissions granted — please retry creating the email draft.',
                    });
                }
                this.setOutputParam(params, 'DraftID', draftRes.DraftID);
                this.setOutputParam(params, 'TargetMailbox', gate.TargetMailbox);
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: `Created email draft (${draftRes.DraftID ?? 'saved'}) in ${gate.TargetMailbox}.`,
                    Params: params.Params,
                };
            }

            const delegatedSendCreds = gate.DelegatedCredentials
                ? { ...gate.DelegatedCredentials, allowDelegatedSend: true }
                : undefined;

            if (operation === 'Send') {
                if (!to) {
                    return {
                        Success: false,
                        ResultCode: 'MISSING_PARAMETERS',
                        Message: 'Send requires To.',
                        Params: params.Params,
                    };
                }
                const channelID = draftMessage.MessageType?.CommunicationBaseMessageTypeID;
                if (channelID && process.env.MJ_COMMS_COMPLIANCE_GATE === 'true') {
                    const recipientsToGate = [to, ...(cc ?? [])].filter(Boolean);
                    const complianceCheck = await CommunicationEngine.Instance.CheckComplianceGateBatch(
                        channelID,
                        recipientsToGate,
                        'Transactional',
                        params.ContextUser,
                    );
                    if (!complianceCheck.Allowed) {
                        return {
                            Success: false,
                            ResultCode: 'COMPLIANCE_BLOCKED',
                            Message: complianceCheck.Detail ?? complianceCheck.Reason ?? 'Recipient blocked by compliance gate.',
                            Params: params.Params,
                        };
                    }
                }
                const sendRes = delegatedSendCreds
                    ? await resolved.providerInstance.SendSingleMessage(draftMessage, delegatedSendCreds)
                    : await resolved.providerInstance.SendSingleMessage(draftMessage);
                if (!sendRes.Success) {
                    const enriched = EnrichProviderStructuredError({
                        ProviderName: resolved.providerEntity.Name,
                        ProviderStructuredError: sendRes.StructuredError,
                        RawErrorMessage: sendRes.Error || 'Failed to send email.',
                        AccountTypeCode: gate.AccountTypeCode,
                        GrantedScopes: gate.GrantedScopes,
                        RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'MailSend'),
                    });
                    return this.buildStructuredFailureResult(params, enriched, {
                        MessageOverride: sendRes.Error || enriched.UserActionMessage,
                        OnSuccessPrompt: 'Permissions granted — please retry sending the email.',
                    });
                }
                this.setOutputParam(params, 'TargetMailbox', gate.TargetMailbox);
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: `Sent email '${subject}' to ${to} from ${gate.TargetMailbox}.`,
                    Params: params.Params,
                };
            }

            if (operation === 'Reply') {
                const replyParams = {
                    MessageID: messageId,
                    Message: draftMessage,
                    ContextData: { Email: gate.TargetMailbox },
                };
                const replyRes = delegatedSendCreds
                    ? await resolved.providerInstance.ReplyToMessage(replyParams, delegatedSendCreds)
                    : await resolved.providerInstance.ReplyToMessage(replyParams);
                if (!replyRes.Success) {
                    const enriched = EnrichProviderStructuredError({
                        ProviderName: resolved.providerEntity.Name,
                        ProviderStructuredError: replyRes.StructuredError,
                        RawErrorMessage: replyRes.ErrorMessage ?? 'Failed to reply to message.',
                        AccountTypeCode: gate.AccountTypeCode,
                        GrantedScopes: gate.GrantedScopes,
                        RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'MailSend'),
                    });
                    return this.buildStructuredFailureResult(params, enriched, {
                        MessageOverride: replyRes.ErrorMessage ?? enriched.UserActionMessage,
                        OnSuccessPrompt: 'Permissions granted — please retry replying to the email.',
                    });
                }
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: `Replied to message '${messageId}' from ${gate.TargetMailbox}.`,
                    Params: params.Params,
                };
            }

            // Forward
            const fwdParams = {
                MessageID: messageId,
                Message: body,
                ToRecipients: [to].filter(Boolean),
                CCRecipients: cc,
                ContextData: { Email: gate.TargetMailbox },
            };
            const fwdRes = delegatedSendCreds
                ? await resolved.providerInstance.ForwardMessage(fwdParams, delegatedSendCreds)
                : await resolved.providerInstance.ForwardMessage(fwdParams);
            if (!fwdRes.Success) {
                const enriched = EnrichProviderStructuredError({
                    ProviderName: resolved.providerEntity.Name,
                    ProviderStructuredError: fwdRes.StructuredError,
                    RawErrorMessage: fwdRes.ErrorMessage ?? 'Failed to forward message.',
                    AccountTypeCode: gate.AccountTypeCode,
                    GrantedScopes: gate.GrantedScopes,
                    RequiredScopes: ResolveRequiredScopesForOperation(resolved.providerEntity.Name, 'MailSend'),
                });
                return this.buildStructuredFailureResult(params, enriched, {
                    MessageOverride: fwdRes.ErrorMessage ?? enriched.UserActionMessage,
                    OnSuccessPrompt: 'Permissions granted — please retry forwarding the email.',
                });
            }
            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Forwarded message '${messageId}' to ${to} from ${gate.TargetMailbox}.`,
                Params: params.Params,
            };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`ManageMyEmailInboxAction error: ${msg}`);
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: `Error managing email inbox: ${msg}`,
                Params: params.Params,
            };
        }
    }

    private async runCreateFolder(
        params: RunActionParams,
        gate: MailboxGateDecision,
        providerName: string,
        providerInstance: BaseCommunicationProvider
    ): Promise<ActionResultSimple> {
        const folderName = this.getStringParam(params, 'FolderName');
        if (!folderName) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMETERS',
                Message: 'CreateFolder requires FolderName.',
                Params: params.Params,
            };
        }
        const scopeFailure = this.checkDelegatedScopesBeforeOperation(
            params,
            gate,
            providerName,
            'MailOrganize',
            'create mail folders or labels',
            `Permissions granted — please retry creating the "${folderName}" folder.`
        );
        if (scopeFailure) {
            return scopeFailure;
        }
        const createParams: CreateFolderParams = {
            FolderName: folderName,
            ParentFolderID: this.getStringParam(params, 'ParentFolderID') ?? undefined,
            ParentFolderName: this.getStringParam(params, 'ParentFolderName') ?? undefined,
            IfNotExists: this.getBooleanParam(params, 'IfNotExists') ?? true,
            MailboxEmail: gate.TargetMailbox,
            ContextData: { Email: gate.TargetMailbox },
        };
        const res = gate.DelegatedCredentials
            ? await providerInstance.CreateFolder(createParams, gate.DelegatedCredentials)
            : await providerInstance.CreateFolder(createParams);
        if (!res.Success) {
            const enriched = EnrichProviderStructuredError({
                ProviderName: providerName,
                ProviderStructuredError: res.StructuredError,
                RawErrorMessage: res.ErrorMessage ?? 'Failed to create mail folder.',
                AccountTypeCode: gate.AccountTypeCode,
                GrantedScopes: gate.GrantedScopes,
                RequiredScopes: ResolveRequiredScopesForOperation(providerName, 'MailOrganize'),
            });
            return this.buildStructuredFailureResult(params, enriched, {
                MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                OnSuccessPrompt: `Permissions granted — please retry creating the "${folderName}" folder.`,
            });
        }
        this.setOutputParam(params, 'Folder', res.Folder ?? null);
        this.setOutputParam(params, 'AlreadyExisted', Boolean(res.AlreadyExisted));
        this.setOutputParam(params, 'TargetMailbox', gate.TargetMailbox);
        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: res.AlreadyExisted
                ? `Mail folder '${folderName}' already exists in ${gate.TargetMailbox}.`
                : `Created mail folder '${folderName}' in ${gate.TargetMailbox}.`,
            Params: params.Params,
        };
    }

    private async runMoveMessage(
        params: RunActionParams,
        gate: MailboxGateDecision,
        providerName: string,
        providerInstance: BaseCommunicationProvider,
        messageIds: string[]
    ): Promise<ActionResultSimple> {
        const destinationFolderId = this.getStringParam(params, 'DestinationFolderID') ?? undefined;
        const destinationFolderName = this.getStringParam(params, 'DestinationFolderName') ?? undefined;
        if (messageIds.length === 0 || (!destinationFolderId && !destinationFolderName)) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMETERS',
                Message: 'MoveMessage requires MessageID (or MessageIDs) and DestinationFolderID (or DestinationFolderName).',
                Params: params.Params,
            };
        }
        const scopeFailure = this.checkDelegatedScopesBeforeOperation(
            params,
            gate,
            providerName,
            'MailOrganize',
            'move emails into folders or labels',
            'Permissions granted — please retry moving my emails.'
        );
        if (scopeFailure) {
            return scopeFailure;
        }
        const moveParams: MoveMessageParams = {
            MessageID: messageIds[0],
            MessageIDs: messageIds.length > 1 ? messageIds : undefined,
            DestinationFolderID: destinationFolderId,
            DestinationFolderName: destinationFolderName,
            CreateFolderIfMissing: this.getBooleanParam(params, 'CreateFolderIfMissing') ?? false,
            ContextData: { Email: gate.TargetMailbox },
        };
        const res = gate.DelegatedCredentials
            ? await providerInstance.MoveMessage(moveParams, gate.DelegatedCredentials)
            : await providerInstance.MoveMessage(moveParams);
        if (!res.Success) {
            const enriched = EnrichProviderStructuredError({
                ProviderName: providerName,
                ProviderStructuredError: res.StructuredError,
                RawErrorMessage: res.ErrorMessage ?? 'Failed to move message(s).',
                AccountTypeCode: gate.AccountTypeCode,
                GrantedScopes: gate.GrantedScopes,
                RequiredScopes: ResolveRequiredScopesForOperation(providerName, 'MailOrganize'),
            });
            return this.buildStructuredFailureResult(params, enriched, {
                MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                OnSuccessPrompt: 'Permissions granted — please retry moving my emails.',
            });
        }
        const affectedCount = res.MovedCount ?? messageIds.length;
        this.setOutputParam(params, 'AffectedCount', affectedCount);
        this.setOutputParam(params, 'FailedMessageIDs', res.FailedMessageIDs ?? []);
        if (res.DestinationFolder) {
            this.setOutputParam(params, 'Folder', res.DestinationFolder);
        }
        this.setOutputParam(params, 'TargetMailbox', gate.TargetMailbox);
        const targetLabel = res.DestinationFolder?.Name ?? destinationFolderName ?? destinationFolderId;
        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Moved ${affectedCount} message(s) to '${targetLabel}' in ${gate.TargetMailbox}.`,
            Params: params.Params,
        };
    }

    private async runArchiveMessage(
        params: RunActionParams,
        gate: MailboxGateDecision,
        providerName: string,
        providerInstance: BaseCommunicationProvider,
        messageIds: string[]
    ): Promise<ActionResultSimple> {
        if (messageIds.length === 0) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMETERS',
                Message: 'ArchiveMessage requires MessageID or MessageIDs.',
                Params: params.Params,
            };
        }
        const scopeFailure = this.checkDelegatedScopesBeforeOperation(
            params,
            gate,
            providerName,
            'MailOrganize',
            'archive email messages',
            'Permissions granted — please retry archiving my emails.'
        );
        if (scopeFailure) {
            return scopeFailure;
        }
        const archiveParams: ArchiveMessageParams = {
            MessageID: messageIds[0],
            MessageIDs: messageIds.length > 1 ? messageIds : undefined,
            ContextData: { Email: gate.TargetMailbox },
        };
        const res = gate.DelegatedCredentials
            ? await providerInstance.ArchiveMessage(archiveParams, gate.DelegatedCredentials)
            : await providerInstance.ArchiveMessage(archiveParams);
        if (!res.Success) {
            const enriched = EnrichProviderStructuredError({
                ProviderName: providerName,
                ProviderStructuredError: res.StructuredError,
                RawErrorMessage: res.ErrorMessage ?? 'Failed to archive message(s).',
                AccountTypeCode: gate.AccountTypeCode,
                GrantedScopes: gate.GrantedScopes,
                RequiredScopes: ResolveRequiredScopesForOperation(providerName, 'MailOrganize'),
            });
            return this.buildStructuredFailureResult(params, enriched, {
                MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                OnSuccessPrompt: 'Permissions granted — please retry archiving my emails.',
            });
        }
        const affectedCount = res.ArchivedCount ?? messageIds.length;
        this.setOutputParam(params, 'AffectedCount', affectedCount);
        this.setOutputParam(params, 'FailedMessageIDs', res.FailedMessageIDs ?? []);
        this.setOutputParam(params, 'TargetMailbox', gate.TargetMailbox);
        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Archived ${affectedCount} message(s) in ${gate.TargetMailbox}.`,
            Params: params.Params,
        };
    }

    private async runMarkAsRead(
        params: RunActionParams,
        gate: MailboxGateDecision,
        providerName: string,
        providerInstance: BaseCommunicationProvider,
        messageIds: string[],
        rawOperation: string | null
    ): Promise<ActionResultSimple> {
        if (messageIds.length === 0) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMETERS',
                Message: 'MarkAsRead requires MessageID or MessageIDs.',
                Params: params.Params,
            };
        }
        const scopeFailure = this.checkDelegatedScopesBeforeOperation(
            params,
            gate,
            providerName,
            'MailOrganize',
            'mark email messages as read or unread',
            'Permissions granted — please retry updating message read status.'
        );
        if (scopeFailure) {
            return scopeFailure;
        }
        const normalizedRaw = (rawOperation ?? '').trim().toLowerCase();
        const defaultIsRead = normalizedRaw === 'markunread' || normalizedRaw === 'markasunread' ? false : true;
        const isRead = this.getBooleanParam(params, 'IsRead') ?? defaultIsRead;
        const markParams: MarkAsReadParams = {
            MessageIDs: messageIds,
            IsRead: isRead,
            ContextData: { Email: gate.TargetMailbox },
        };
        const res = gate.DelegatedCredentials
            ? await providerInstance.MarkAsRead(markParams, gate.DelegatedCredentials)
            : await providerInstance.MarkAsRead(markParams);
        if (!res.Success) {
            const enriched = EnrichProviderStructuredError({
                ProviderName: providerName,
                ProviderStructuredError: res.StructuredError,
                RawErrorMessage: res.ErrorMessage ?? 'Failed to update read status.',
                AccountTypeCode: gate.AccountTypeCode,
                GrantedScopes: gate.GrantedScopes,
                RequiredScopes: ResolveRequiredScopesForOperation(providerName, 'MailOrganize'),
            });
            return this.buildStructuredFailureResult(params, enriched, {
                MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                OnSuccessPrompt: 'Permissions granted — please retry updating message read status.',
            });
        }
        const affectedCount = res.UpdatedCount ?? messageIds.length;
        this.setOutputParam(params, 'AffectedCount', affectedCount);
        this.setOutputParam(params, 'FailedMessageIDs', res.FailedMessageIDs ?? []);
        this.setOutputParam(params, 'TargetMailbox', gate.TargetMailbox);
        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Marked ${affectedCount} message(s) as ${isRead ? 'read' : 'unread'} in ${gate.TargetMailbox}.`,
            Params: params.Params,
        };
    }

    private async runDeleteMessage(
        params: RunActionParams,
        gate: MailboxGateDecision,
        providerName: string,
        providerInstance: BaseCommunicationProvider,
        messageIds: string[]
    ): Promise<ActionResultSimple> {
        if (messageIds.length === 0) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMETERS',
                Message: 'DeleteMessage requires MessageID or MessageIDs.',
                Params: params.Params,
            };
        }
        const scopeFailure = this.checkDelegatedScopesBeforeOperation(
            params,
            gate,
            providerName,
            'MailOrganize',
            'move emails to Trash',
            'Permissions granted — please retry moving the messages to Trash.'
        );
        if (scopeFailure) {
            return scopeFailure;
        }
        // Security invariant: user-scoped agent actions NEVER hard-delete emails; always soft-delete to Trash.
        const deleteParams: DeleteMessageParams = {
            MessageID: messageIds[0],
            MessageIDs: messageIds.length > 1 ? messageIds : undefined,
            PermanentDelete: false,
            ContextData: { Email: gate.TargetMailbox },
        };
        const res = gate.DelegatedCredentials
            ? await providerInstance.DeleteMessage(deleteParams, gate.DelegatedCredentials)
            : await providerInstance.DeleteMessage(deleteParams);
        if (!res.Success) {
            const enriched = EnrichProviderStructuredError({
                ProviderName: providerName,
                ProviderStructuredError: res.StructuredError,
                RawErrorMessage: res.ErrorMessage ?? 'Failed to move message(s) to Trash.',
                AccountTypeCode: gate.AccountTypeCode,
                GrantedScopes: gate.GrantedScopes,
                RequiredScopes: ResolveRequiredScopesForOperation(providerName, 'MailOrganize'),
            });
            return this.buildStructuredFailureResult(params, enriched, {
                MessageOverride: res.ErrorMessage ?? enriched.UserActionMessage,
                OnSuccessPrompt: 'Permissions granted — please retry moving the messages to Trash.',
            });
        }
        const affectedCount = res.DeletedCount ?? messageIds.length;
        this.setOutputParam(params, 'AffectedCount', affectedCount);
        this.setOutputParam(params, 'FailedMessageIDs', res.FailedMessageIDs ?? []);
        this.setOutputParam(params, 'TargetMailbox', gate.TargetMailbox);
        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Moved ${affectedCount} message(s) to Trash in ${gate.TargetMailbox}.`,
            Params: params.Params,
        };
    }

    /**
     * The operation names this action understands, plus the aliases earlier prompt versions used
     * (`SendEmail`, `ReplyToMessage`, `ForwardMessage`), so a stale prompt still reaches the right branch.
     * A missing operation defaults to `ListMessages`; an unrecognised one returns null so the caller
     * fails loudly instead of quietly doing a read the agent did not ask for.
     */
    private normalizeEmailOperation(raw: string | null | undefined): EmailOperation | null {
        const value = (raw ?? '').trim().toLowerCase();
        switch (value) {
            case '':
            case 'listmessages':
                return 'ListMessages';
            case 'searchmessages':
                return 'SearchMessages';
            case 'getsinglemessage':
                return 'GetSingleMessage';
            case 'listfolders':
                return 'ListFolders';
            case 'createfolder':
            case 'createlabel':
                return 'CreateFolder';
            case 'movemessage':
            case 'movemessages':
            case 'filemessage':
            case 'filemessages':
                return 'MoveMessage';
            case 'archivemessage':
            case 'archivemessages':
                return 'ArchiveMessage';
            case 'markasread':
            case 'markread':
            case 'markasunread':
            case 'markunread':
                return 'MarkAsRead';
            case 'deletemessage':
            case 'deletemessages':
            case 'trashmessage':
            case 'trashmessages':
                return 'DeleteMessage';
            case 'createdraft':
                return 'CreateDraft';
            case 'send':
            case 'sendemail':
            case 'sendmessage':
                return 'Send';
            case 'reply':
            case 'replytomessage':
                return 'Reply';
            case 'forward':
            case 'forwardmessage':
                return 'Forward';
            default:
                return null;
        }
    }

    /** Who the email would go out as, for the approval text, before any provider has been consulted. */
    private describeIntendedSender(policy: MJAIAgentUserPolicyEntity | null, contextUser: UserInfo): string {
        if (policy?.EmailChannelMode === 'SendAsAgent') {
            return 'the agent utility mailbox';
        }
        return contextUser.Email?.trim() || 'your mailbox';
    }
}

/** Operations of `Manage My Email Inbox and Drafts` after alias normalization. */
type EmailOperation =
    | 'ListMessages'
    | 'SearchMessages'
    | 'GetSingleMessage'
    | 'ListFolders'
    | 'CreateFolder'
    | 'MoveMessage'
    | 'ArchiveMessage'
    | 'MarkAsRead'
    | 'DeleteMessage'
    | 'CreateDraft'
    | 'Send'
    | 'Reply'
    | 'Forward';
