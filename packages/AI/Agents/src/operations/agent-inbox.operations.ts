/**
 * @fileoverview Server-enforced High-Level Remotable Operations for Agent Inboxes & My Agents UX.
 *
 * All operations enforce `ContextUser` authentication, strict ownership/RBAC checks,
 * server-side domain/handle validation, and the launch 0-auto-send invariant.
 *
 * @module @memberjunction/ai-agents
 */

import {
    AGENT_CHANNEL_RULE_PRESETS,
    AGENT_INBOX_APPLY_PRESET_OP_KEY,
    AGENT_INBOX_CREATE_PERSONAL_AGENT_OP_KEY,
    AGENT_INBOX_GET_OVERVIEW_OP_KEY,
    AGENT_INBOX_UPDATE_HANDLE_OP_KEY,
    FormatChannelPolicyRulesToPlainEnglish,
    ValidateAgentEmailLocalPart,
    type AgentInboxApplyPresetInput,
    type AgentInboxApplyPresetOutput,
    type AgentInboxChannelRuleSummaryDTO,
    type AgentInboxCreatePersonalAgentInput,
    type AgentInboxCreatePersonalAgentOutput,
    type AgentInboxGetOverviewInput,
    type AgentInboxGetOverviewOutput,
    type AgentInboxOverviewAccountDTO,
    type AgentInboxOverviewRecentItemDTO,
    type AgentInboxUpdateHandleInput,
    type AgentInboxUpdateHandleOutput,
} from '@memberjunction/ai-core-plus';
import {
    BaseRemotableOperation,
    RemoteOperationError,
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type RemoteOpServerContext,
    type UserInfo,
} from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import type {
    MJAIAgentChannelPolicyRuleEntity,
    MJAIAgentEntity,
    MJAIAgentUserPolicyCommunicationChannelEntity,
    MJAIAgentUserPolicyEntity,
    MJAIBridgeAgentIdentityEntity,
    MJInboxAccountEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';

export const EMAIL_BASE_MESSAGE_TYPE_ID = 'E3D5A0B2-5E7C-4A2E-9F1E-3B6A9C8D2E01';
const MAX_RECENT_THREADS = 12; // Overview card displays up to 12 most recent agent inbox threads
export const MAX_RULES_RETURNED = 100; // Caps channel policy rules returned per overview payload to bound response size
const STRICT_DOMAIN_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const STRICT_EMAIL_PATTERN = /^[^\s@]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const E164_PHONE_PATTERN = /^\+[1-9]\d{7,14}$/;

export function IsAuthenticatedUser(user: UserInfo | null | undefined): user is UserInfo {
    return Boolean(user?.ID && user.IsActive !== false);
}

function isAdminUser(user: UserInfo): boolean {
    if (user.Type === 'Owner') return true;
    return (user.UserRoles ?? []).some((ur) => {
        const role = (ur.Role ?? '').trim().toLowerCase();
        return role === 'administrator' || role === 'agent administrator';
    });
}

async function loadOwnedDerivedAgent(
    provider: IMetadataProvider,
    user: UserInfo,
    agentId: string,
): Promise<MJAIAgentEntity> {
    if (!IsValidUUID(agentId)) {
        throw new RemoteOperationError('VALIDATION_ERROR', 'Invalid AgentID.');
    }
    const agent = await provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', user);
    const loaded = await agent.Load(agentId);
    if (!loaded) {
        throw new RemoteOperationError('NOT_FOUND', 'Agent not found.');
    }
    if (!agent.OwnerUserID || !UUIDsEqual(agent.OwnerUserID, user.ID)) {
        throw new RemoteOperationError(
            'FORBIDDEN',
            'Only the owner of a personal agent instance may modify its inbox configuration.',
        );
    }
    return agent;
}

export async function LoadReadableAgentForUser(
    provider: IMetadataProvider,
    user: UserInfo,
    agentId: string,
): Promise<MJAIAgentEntity> {
    if (!IsValidUUID(agentId)) {
        throw new RemoteOperationError('VALIDATION_ERROR', 'Valid AgentID is required.');
    }
    const agent = await provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', user);
    const loaded = await agent.Load(agentId);
    if (!loaded) {
        throw new RemoteOperationError('NOT_FOUND', 'Agent not found or not accessible.');
    }
    // Fail closed against cross-user IDOR: derived personal agents ((BaseAgentID || ParentID) && OwnerUserID)
    // are readable ONLY by their owner (or org admins). Root/shared platform agents remain readable via entity RBAC.
    const isPersonalDerivedAgent = Boolean((agent.BaseAgentID || agent.ParentID) && agent.OwnerUserID);
    if (isPersonalDerivedAgent && !UUIDsEqual(agent.OwnerUserID, user.ID) && !isAdminUser(user)) {
        throw new RemoteOperationError('FORBIDDEN', 'Not authorized to view this personal agent.');
    }
    return agent;
}

@RegisterClass(BaseRemotableOperation, AGENT_INBOX_GET_OVERVIEW_OP_KEY)
export class AgentInboxGetAgentOverviewServerOperation extends BaseRemotableOperation<
    AgentInboxGetOverviewInput,
    AgentInboxGetOverviewOutput
> {
    public readonly OperationKey = AGENT_INBOX_GET_OVERVIEW_OP_KEY;
    public override readonly RequiredScope = 'entity:read';
    public override readonly AllowScopeLimitedPrincipals = false;

    protected override async Authorize(_input: AgentInboxGetOverviewInput, user: UserInfo): Promise<boolean> {
        return IsAuthenticatedUser(user);
    }

    protected override async InternalExecute(
        input: AgentInboxGetOverviewInput,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<AgentInboxGetOverviewOutput> {
        const agentId = (input.AgentID ?? '').trim();
        const agent = await LoadReadableAgentForUser(provider, user, agentId);

        const rv = RunView.FromMetadataProvider(provider);
        const escapedAgentId = EscapeSQLString(agent.ID);
        const escapedUserId = EscapeSQLString(user.ID);
        const isPersonalDerivedAgent = Boolean((agent.BaseAgentID || agent.ParentID) && agent.OwnerUserID);
        const accountOwnerFilter = isPersonalDerivedAgent
            ? `AgentID = '${escapedAgentId}' AND OwnerUserID = '${escapedUserId}' AND IsActive = 1`
            : `AgentID = '${escapedAgentId}' AND (OwnerUserID = '${escapedUserId}' OR AccountScope = 'Org Shared') AND IsActive = 1`;
        const identityOwnerFilter = isAdminUser(user)
            ? `AgentID = '${escapedAgentId}'`
            : `AgentID = '${escapedAgentId}' AND (UserID IS NULL OR UserID = '${escapedUserId}')`;

        const [accountsRes, identitiesRes, policiesRes] = await Promise.all([
            rv.RunView<Pick<MJInboxAccountEntity, 'ID' | 'DisplayLabel' | 'AddressOrHandle' | 'IsActive'>>(
                {
                    EntityName: 'MJ: Inbox Accounts',
                    ExtraFilter: accountOwnerFilter,
                    Fields: ['ID', 'DisplayLabel', 'AddressOrHandle', 'IsActive'],
                    MaxRows: 10,
                    ResultType: 'simple',
                },
                user,
            ),
            rv.RunView<Pick<MJAIBridgeAgentIdentityEntity, 'ID' | 'IdentityType' | 'IdentityValue'>>(
                {
                    EntityName: 'MJ: AI Bridge Agent Identities',
                    ExtraFilter: identityOwnerFilter,
                    Fields: ['ID', 'IdentityType', 'IdentityValue'],
                    MaxRows: 20,
                    ResultType: 'simple',
                },
                user,
            ),
            rv.RunView<Pick<MJAIAgentUserPolicyEntity, 'ID' | 'AgentID' | 'UserID'>>(
                {
                    EntityName: 'MJ: AI Agent User Policies',
                    ExtraFilter: input.PolicyID && IsValidUUID(input.PolicyID)
                        ? `ID = '${EscapeSQLString(input.PolicyID)}' AND AgentID = '${escapedAgentId}' AND UserID = '${escapedUserId}'`
                        : `AgentID = '${escapedAgentId}' AND UserID = '${escapedUserId}'`,
                    Fields: ['ID', 'AgentID', 'UserID'],
                    MaxRows: 5,
                    ResultType: 'simple',
                },
                user,
            ),
        ]);

        const accounts = accountsRes.Success ? (accountsRes.Results ?? []) : [];
        // Strictly select an email-addressed inbox account; never misidentify an SMS/phone account as email
        const emailAccount = accounts.find((a) => STRICT_EMAIL_PATTERN.test((a.AddressOrHandle ?? '').trim())) ?? null;
        const inboxAccount: AgentInboxOverviewAccountDTO | null = emailAccount
            ? {
                  AccountID: emailAccount.ID,
                  DisplayLabel: emailAccount.DisplayLabel || agent.Name || 'Agent Inbox',
                  AddressOrHandle: emailAccount.AddressOrHandle || '',
                  IsActive: emailAccount.IsActive,
              }
            : null;

        const phoneNumbers = (identitiesRes.Success ? (identitiesRes.Results ?? []) : [])
            .filter((i) => (i.IdentityType === 'PhoneNumber' || (i.IdentityType ?? '').toLowerCase() === 'phone') && Boolean(i.IdentityValue))
            .map((i) => i.IdentityValue);

        const policyId = policiesRes.Success ? (policiesRes.Results?.[0]?.ID ?? null) : null;
        let rules: AgentInboxChannelRuleSummaryDTO[] = [];
        if (policyId && IsValidUUID(policyId)) {
            const channelsRes = await rv.RunView<
                Pick<MJAIAgentUserPolicyCommunicationChannelEntity, 'ID' | 'CommunicationBaseMessageTypeID'>
            >(
                {
                    EntityName: 'MJ: AI Agent User Policy Communication Channels',
                    ExtraFilter: `AgentUserPolicyID = '${EscapeSQLString(policyId)}'`,
                    Fields: ['ID', 'CommunicationBaseMessageTypeID'],
                    MaxRows: 20,
                    ResultType: 'simple',
                },
                user,
            );
            // Scope rules strictly to the Email channel for Email Overview & Rule Builder
            const emailChannelIds = (channelsRes.Success ? (channelsRes.Results ?? []) : [])
                .filter((c) => UUIDsEqual(c.CommunicationBaseMessageTypeID, EMAIL_BASE_MESSAGE_TYPE_ID))
                .map((c) => c.ID)
                .filter((id) => IsValidUUID(id));
            if (emailChannelIds.length > 0) {
                const inClause = emailChannelIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
                const rulesRes = await rv.RunView<MJAIAgentChannelPolicyRuleEntity>(
                    {
                        EntityName: 'MJ: AI Agent Channel Policy Rules',
                        ExtraFilter: `AgentUserPolicyCommunicationChannelID IN (${inClause})`,
                        OrderBy: 'RuleOrder ASC',
                        MaxRows: MAX_RULES_RETURNED,
                        ResultType: 'simple',
                    },
                    user,
                );
                if (rulesRes.Success && rulesRes.Results) {
                    rules = rulesRes.Results.map((r) => ({
                        ID: r.ID,
                        Name: r.Name,
                        Description: r.Description ?? null,
                        IsActive: r.IsActive,
                        RuleOrder: r.RuleOrder,
                        AgentUserPolicyCommunicationChannelID: r.AgentUserPolicyCommunicationChannelID,
                        FilterJSON: r.FilterJSON,
                        AllowedActionIDsJSON: r.AllowedActionIDsJSON ?? null,
                        BoundActionParamsJSON: r.BoundActionParamsJSON ?? null,
                        RequiresApproval: r.RequiresApproval,
                        AllowExternalSend: false,
                        IsolationMode: r.IsolationMode === 'HomeThread' ? 'HomeThread' : 'CleanContext',
                        DailySpendCapUSD: r.DailySpendCapUSD ?? null,
                        PresetKey: (r as unknown as { PresetKey?: string | null }).PresetKey ?? null,
                    }));
                }
            }
        }

        let handledCount = 0;
        let heldCount = 0;
        const recentActivity: AgentInboxOverviewRecentItemDTO[] = [];

        if (inboxAccount) {
            const threadsRes = await rv.RunView<{
                ID: string;
                Subject: string | null;
                LastMessageAt: Date | string | null;
                LatestSenderSummary: string | null;
            }>(
                {
                    EntityName: 'MJ: Inbox Threads',
                    ExtraFilter: `AccountID = '${EscapeSQLString(inboxAccount.AccountID)}' AND OwnerUserID = '${escapedUserId}'`,
                    OrderBy: 'LastMessageAt DESC',
                    MaxRows: MAX_RECENT_THREADS,
                    Fields: ['ID', 'Subject', 'LastMessageAt', 'LatestSenderSummary'],
                    ResultType: 'simple',
                },
                user,
            );
            const threads = threadsRes.Success ? (threadsRes.Results ?? []) : [];
            if (threads.length > 0) {
                const threadIn = threads
                    .filter((t) => IsValidUUID(t.ID))
                    .map((t) => `'${EscapeSQLString(t.ID)}'`)
                    .join(',');
                const msgsRes = threadIn
                    ? await rv.RunView<{
                          ThreadID: string;
                          TrustState: string | null;
                          SanitizerStatus: string | null;
                      }>(
                          {
                              EntityName: 'MJ: Inbox Messages',
                              ExtraFilter: `ThreadID IN (${threadIn}) AND OwnerUserID = '${escapedUserId}'`,
                              Fields: ['ThreadID', 'TrustState', 'SanitizerStatus'],
                              ResultType: 'simple',
                          },
                          user,
                      )
                    : { Success: true, Results: [] };

                const threadStatusMap = new Map<string, { Held: boolean; Untrusted: boolean }>();
                if (msgsRes.Success && msgsRes.Results) {
                    for (const m of msgsRes.Results) {
                        const key = m.ThreadID.toLowerCase();
                        const cur = threadStatusMap.get(key) ?? { Held: false, Untrusted: false };
                        if (m.SanitizerStatus === 'Held' || m.TrustState === 'Quarantined') cur.Held = true;
                        if (m.TrustState === 'Untrusted') cur.Untrusted = true;
                        threadStatusMap.set(key, cur);
                    }
                }

                for (const t of threads) {
                    const st = threadStatusMap.get(t.ID.toLowerCase());
                    if (st?.Held) {
                        heldCount++;
                    } else if (st) {
                        handledCount++;
                    }
                    const dt = t.LastMessageAt ? new Date(t.LastMessageAt) : null;
                    recentActivity.push({
                        ThreadID: t.ID,
                        Subject: t.Subject || '(No subject)',
                        StatusLabel: !st
                            ? 'Stored'
                            : st.Held
                              ? 'Held / Quarantined'
                              : st.Untrusted
                                ? 'Tainted / Approval'
                                : 'Handled',
                        StatusTone: !st ? 'muted' : st.Held ? 'muted' : st.Untrusted ? 'warn' : 'ok',
                        TimestampLabel: dt && !Number.isNaN(dt.getTime()) ? dt.toLocaleDateString() : 'Recent',
                        SenderSummary: t.LatestSenderSummary || 'Inbound message',
                    });
                }
            }
        }

        const effectiveEmail = inboxAccount?.AddressOrHandle || agent.EmailAddress || null;
        const plainEnglishSummary = FormatChannelPolicyRulesToPlainEnglish(
            rules.map((r) => ({
                Name: r.Name,
                IsActive: r.IsActive,
                FilterJSON: r.FilterJSON,
                AllowedActionIDsJSON: r.AllowedActionIDsJSON,
                RequiresApproval: r.RequiresApproval,
                AllowExternalSend: false,
                IsolationMode: r.IsolationMode,
                DailySpendCapUSD: r.DailySpendCapUSD,
            })),
            agent.Name || 'Agent',
        );

        return {
            AgentID: agent.ID,
            AgentName: agent.Name || '',
            EffectiveEmailAddress: effectiveEmail,
            PhoneNumbers: phoneNumbers,
            InboxAccount: inboxAccount,
            Rules: rules,
            PlainEnglishSummary: plainEnglishSummary,
            HandledMessageCount: handledCount,
            HeldMessageCount: heldCount,
            RecentActivity: recentActivity,
        };
    }
}

@RegisterClass(BaseRemotableOperation, AGENT_INBOX_UPDATE_HANDLE_OP_KEY)
export class AgentInboxUpdateAgentHandleServerOperation extends BaseRemotableOperation<
    AgentInboxUpdateHandleInput,
    AgentInboxUpdateHandleOutput
> {
    public readonly OperationKey = AGENT_INBOX_UPDATE_HANDLE_OP_KEY;
    public override readonly RequiredScope = 'entity:write';
    public override readonly AllowScopeLimitedPrincipals = false;

    protected override async Authorize(_input: AgentInboxUpdateHandleInput, user: UserInfo): Promise<boolean> {
        return IsAuthenticatedUser(user);
    }

    protected override async InternalExecute(
        input: AgentInboxUpdateHandleInput,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<AgentInboxUpdateHandleOutput> {
        const agent = await loadOwnedDerivedAgent(provider, user, input.AgentID);
        const validation = ValidateAgentEmailLocalPart(input.LocalPart);
        if (!validation.Valid) {
            throw new RemoteOperationError('VALIDATION_ERROR', validation.Message || 'Invalid email local part.');
        }
        const domain = (input.Domain ?? '').trim().toLowerCase();
        if (!domain || !STRICT_DOMAIN_PATTERN.test(domain)) {
            throw new RemoteOperationError('VALIDATION_ERROR', 'Invalid email domain.');
        }

        const normalizedAddress = `${validation.NormalizedLocalPart}@${domain}`;
        const rv = RunView.FromMetadataProvider(provider);
        const escapedAddr = EscapeSQLString(normalizedAddress);
        const escapedAgentId = EscapeSQLString(agent.ID);

        // M2: Run global address uniqueness checks under the system user (returning only a conflict
        // boolean, never cross-user row details) so RLS cannot be exploited to claim a taken address.
        const duplicateCheckUser =
            UserCache.Instance.GetSystemUser() ?? (await WellKnownUserSource.Instance.GetSystemUser(provider));
        if (!duplicateCheckUser) {
            throw new RemoteOperationError('EXECUTION_ERROR', 'Unable to verify address availability right now.');
        }

        const [dupAgents, dupAccounts] = await Promise.all([
            rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: AI Agents',
                    ExtraFilter: `LOWER(EmailAddress) = '${escapedAddr}' AND ID <> '${escapedAgentId}'`,
                    Fields: ['ID'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                duplicateCheckUser,
            ),
            rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: Inbox Accounts',
                    ExtraFilter: `LOWER(AddressOrHandle) = '${escapedAddr}' AND (AgentID IS NULL OR AgentID <> '${escapedAgentId}')`,
                    Fields: ['ID'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                duplicateCheckUser,
            ),
        ]);

        if (!dupAgents.Success || !dupAccounts.Success) {
            throw new RemoteOperationError('EXECUTION_ERROR', 'Unable to verify address availability right now.');
        }
        if ((dupAgents.Results?.length ?? 0) > 0 || (dupAccounts.Results?.length ?? 0) > 0) {
            throw new RemoteOperationError('CONFLICT', 'That agent email address is already taken.');
        }

        const previousEmail = agent.EmailAddress;
        agent.EmailAddress = normalizedAddress;
        if (!(await agent.Save())) {
            throw new RemoteOperationError(
                'SAVE_FAILED',
                agent.LatestResult?.CompleteMessage || 'Failed to save agent email address.',
            );
        }

        let updatedAccount: AgentInboxOverviewAccountDTO | null = null;
        const acctLookup = await rv.RunView<{
            ID: string;
            AddressOrHandle: string | null;
            DisplayLabel: string | null;
            IsActive: boolean;
        }>(
            {
                EntityName: 'MJ: Inbox Accounts',
                ExtraFilter: `AgentID = '${escapedAgentId}' AND OwnerUserID = '${EscapeSQLString(user.ID)}' AND IsActive = 1`,
                Fields: ['ID', 'AddressOrHandle', 'DisplayLabel', 'IsActive'],
                MaxRows: 5,
                ResultType: 'simple',
            },
            user,
        );
        if (!acctLookup.Success) {
            agent.EmailAddress = previousEmail;
            await agent.Save().catch(() => false);
            throw new RemoteOperationError('EXECUTION_ERROR', acctLookup.ErrorMessage || 'Could not verify agent inbox account.');
        }

        // Strictly match email accounts only (never overwrite SMS/phone accounts!)
        const targetAcct = (acctLookup.Results ?? []).find((r) => STRICT_EMAIL_PATTERN.test((r.AddressOrHandle ?? '').trim())) ?? null;
        if (targetAcct) {
            try {
                // P1-5: Direct client updates on AgentID-bound MJ: Inbox Accounts are intentionally
                // blocked for non-Owner users via RLS and MJInboxAccountEntityServer. After verifying
                // caller ownership of both the derived agent and the inbox account above, persist
                // the validated AddressOrHandle update under the verified System user.
                const acctEntity = await provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', duplicateCheckUser);
                if (!(await acctEntity.Load(targetAcct.ID))) {
                    throw new Error('Could not load agent inbox account.');
                }
                if (
                    !acctEntity.AgentID ||
                    !UUIDsEqual(acctEntity.AgentID, agent.ID) ||
                    !acctEntity.OwnerUserID ||
                    !UUIDsEqual(acctEntity.OwnerUserID, user.ID)
                ) {
                    throw new Error('Agent inbox account ownership verification failed.');
                }
                acctEntity.AddressOrHandle = normalizedAddress;
                if (!(await acctEntity.Save())) {
                    throw new Error(acctEntity.LatestResult?.CompleteMessage || 'Failed to update agent inbox account.');
                }
                updatedAccount = {
                    AccountID: acctEntity.ID,
                    DisplayLabel: acctEntity.DisplayLabel || agent.Name || 'Agent Inbox',
                    AddressOrHandle: normalizedAddress,
                    IsActive: acctEntity.IsActive,
                };
            } catch (err) {
                agent.EmailAddress = previousEmail;
                await agent.Save().catch(() => false);
                throw new RemoteOperationError(
                    'SAVE_FAILED',
                    err instanceof Error ? err.message : 'Failed to synchronize agent inbox account.',
                );
            }
        }

        return {
            AgentID: agent.ID,
            NormalizedAddress: normalizedAddress,
            InboxAccount: updatedAccount,
        };
    }
}

@RegisterClass(BaseRemotableOperation, AGENT_INBOX_APPLY_PRESET_OP_KEY)
export class AgentInboxApplyPolicyPresetServerOperation extends BaseRemotableOperation<
    AgentInboxApplyPresetInput,
    AgentInboxApplyPresetOutput
> {
    public readonly OperationKey = AGENT_INBOX_APPLY_PRESET_OP_KEY;
    public override readonly RequiredScope = 'entity:write';
    public override readonly AllowScopeLimitedPrincipals = false;

    protected override async Authorize(_input: AgentInboxApplyPresetInput, user: UserInfo): Promise<boolean> {
        return IsAuthenticatedUser(user);
    }

    protected override async InternalExecute(
        input: AgentInboxApplyPresetInput,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<AgentInboxApplyPresetOutput> {
        if (!IsValidUUID(input.AgentID) || !IsValidUUID(input.PolicyID)) {
            throw new RemoteOperationError('VALIDATION_ERROR', 'Valid AgentID and PolicyID are required.');
        }
        const preset = AGENT_CHANNEL_RULE_PRESETS.find((p) => p.PresetKey === input.PresetKey);
        if (!preset) {
            throw new RemoteOperationError('VALIDATION_ERROR', `Unknown policy preset "${input.PresetKey}".`);
        }

        const policy = await provider.GetEntityObject<MJAIAgentUserPolicyEntity>('MJ: AI Agent User Policies', user);
        if (!(await policy.Load(input.PolicyID))) {
            throw new RemoteOperationError('NOT_FOUND', 'Governance policy not found.');
        }
        if (!UUIDsEqual(policy.UserID, user.ID) || !UUIDsEqual(policy.AgentID, input.AgentID)) {
            throw new RemoteOperationError('FORBIDDEN', 'Governance policy does not belong to the active user and agent.');
        }

        const rv = RunView.FromMetadataProvider(provider);
        const channelsRes = await rv.RunView<{ ID: string; CommunicationBaseMessageTypeID: string }>(
            {
                EntityName: 'MJ: AI Agent User Policy Communication Channels',
                ExtraFilter: `AgentUserPolicyID = '${EscapeSQLString(policy.ID)}'`,
                Fields: ['ID', 'CommunicationBaseMessageTypeID'],
                MaxRows: 20,
                ResultType: 'simple',
            },
            user,
        );
        if (!channelsRes.Success) {
            throw new RemoteOperationError('EXECUTION_ERROR', channelsRes.ErrorMessage || 'Could not load channel policies.');
        }

        let emailChannelId =
            (channelsRes.Results ?? []).find((c) => UUIDsEqual(c.CommunicationBaseMessageTypeID, EMAIL_BASE_MESSAGE_TYPE_ID))
                ?.ID ?? null;

        if (!emailChannelId) {
            const newChannel = await provider.GetEntityObject<MJAIAgentUserPolicyCommunicationChannelEntity>(
                'MJ: AI Agent User Policy Communication Channels',
                user,
            );
            newChannel.NewRecord();
            newChannel.AgentUserPolicyID = policy.ID;
            newChannel.CommunicationBaseMessageTypeID = EMAIL_BASE_MESSAGE_TYPE_ID;
            newChannel.Mode = 'Reply With Approval';
            if (!(await newChannel.Save())) {
                throw new RemoteOperationError(
                    'SAVE_FAILED',
                    newChannel.LatestResult?.CompleteMessage || 'Could not create email channel policy.',
                );
            }
            emailChannelId = newChannel.ID;
        }

        const existingRulesRes = await rv.RunView<{ ID: string; Name: string }>(
            {
                EntityName: 'MJ: AI Agent Channel Policy Rules',
                ExtraFilter: `AgentUserPolicyCommunicationChannelID = '${EscapeSQLString(emailChannelId)}'`,
                Fields: ['ID', 'Name'],
                MaxRows: MAX_RULES_RETURNED,
                ResultType: 'simple',
            },
            user,
        );
        const existingRules = existingRulesRes.Success ? (existingRulesRes.Results ?? []) : [];
        const matchingRule = existingRules.find(
            (r) => r.Name.trim().toLowerCase() === preset.Title.trim().toLowerCase(),
        );

        const ruleEntity = await provider.GetEntityObject<MJAIAgentChannelPolicyRuleEntity>(
            'MJ: AI Agent Channel Policy Rules',
            user,
        );
        if (matchingRule) {
            if (!(await ruleEntity.Load(matchingRule.ID))) {
                throw new RemoteOperationError('EXECUTION_ERROR', 'Failed to load existing policy rule.');
            }
        } else {
            ruleEntity.NewRecord();
            ruleEntity.AgentUserPolicyCommunicationChannelID = emailChannelId;
            ruleEntity.RuleOrder = existingRules.length + 1;
        }

        ruleEntity.Name = preset.Title;
        ruleEntity.Description = preset.Subtitle;
        ruleEntity.IsActive = true;
        ruleEntity.FilterJSON = preset.FilterJSON;
        ruleEntity.AllowedActionIDsJSON = preset.AllowedActionIDsJSON;
        ruleEntity.BoundActionParamsJSON = preset.BoundActionParamsJSON ?? null;
        if (preset.AllowedActionIDsJSON === '[]') {
            ruleEntity.AllowedSkillIDsJSON = '[]';
            ruleEntity.AllowedSubAgentIDsJSON = '[]';
        }
        ruleEntity.RequiresApproval = true;
        ruleEntity.AllowExternalSend = false;
        ruleEntity.IsolationMode = preset.IsolationMode;
        ruleEntity.MaxAgentTurnsPerThread = preset.MaxAgentTurnsPerThread;
        ruleEntity.MaxRepliesPerThreadPerHour = preset.MaxRepliesPerThreadPerHour;
        ruleEntity.DailySpendCapUSD = preset.DefaultDailySpendCapUSD;
        const ruleWithPreset = ruleEntity as unknown as { PresetKey?: string | null };
        if ('PresetKey' in ruleWithPreset) {
            ruleWithPreset.PresetKey = preset.PresetKey;
        }

        if (!(await ruleEntity.Save())) {
            throw new RemoteOperationError(
                'SAVE_FAILED',
                ruleEntity.LatestResult?.CompleteMessage || 'Failed to save policy rule preset.',
            );
        }

        return {
            AgentID: input.AgentID,
            PolicyID: policy.ID,
            ChannelID: emailChannelId,
            RuleID: ruleEntity.ID,
            PresetKey: preset.PresetKey,
            RuleName: ruleEntity.Name,
        };
    }
}

@RegisterClass(BaseRemotableOperation, AGENT_INBOX_CREATE_PERSONAL_AGENT_OP_KEY)
export class AgentInboxCreatePersonalAgentServerOperation extends BaseRemotableOperation<
    AgentInboxCreatePersonalAgentInput,
    AgentInboxCreatePersonalAgentOutput
> {
    public readonly OperationKey = AGENT_INBOX_CREATE_PERSONAL_AGENT_OP_KEY;
    public override readonly RequiredScope = 'entity:write';
    public override readonly AllowScopeLimitedPrincipals = false;

    protected override async Authorize(
        _input: AgentInboxCreatePersonalAgentInput,
        user: UserInfo,
    ): Promise<boolean> {
        return IsAuthenticatedUser(user);
    }

    protected override async InternalExecute(
        input: AgentInboxCreatePersonalAgentInput,
        provider: IMetadataProvider,
        user: UserInfo,
        context: RemoteOpServerContext,
    ): Promise<AgentInboxCreatePersonalAgentOutput> {
        const cleanPhone = (input.PhoneNumber ?? '').trim() || null;
        if (cleanPhone && !E164_PHONE_PATTERN.test(cleanPhone)) {
            throw new RemoteOperationError('VALIDATION_ERROR', 'Phone number must be in E.164 format (e.g. +15555550199).');
        }

        let agent: MJAIAgentEntity;
        if (input.AgentID && IsValidUUID(input.AgentID)) {
            agent = await loadOwnedDerivedAgent(provider, user, input.AgentID);
        } else {
            const name = (input.AgentName ?? '').trim();
            if (name.length < 2) {
                throw new RemoteOperationError('VALIDATION_ERROR', 'Agent name must be at least 2 characters.');
            }
            agent = await provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', user);
            agent.NewRecord();
            agent.Name = name;
            agent.OwnerUserID = user.ID;
            agent.Status = 'Active';
            if (!(await agent.Save())) {
                throw new RemoteOperationError(
                    'SAVE_FAILED',
                    agent.LatestResult?.CompleteMessage || 'Failed to create personal agent.',
                );
            }
        }

        let normalizedEmail: string | null = agent.EmailAddress ?? null;
        if (input.EmailLocalPart && input.EmailLocalPart.trim().length > 0 && input.EmailDomain) {
            const handleOp = new AgentInboxUpdateAgentHandleServerOperation();
            const handleRes = await handleOp.ExecuteServer(
                {
                    AgentID: agent.ID,
                    LocalPart: input.EmailLocalPart.trim(),
                    Domain: input.EmailDomain.trim(),
                },
                context,
            );
            if (!handleRes.Success || !handleRes.Output) {
                throw new RemoteOperationError(
                    handleRes.ResultCode || 'SAVE_FAILED',
                    handleRes.ErrorMessage || 'Failed to assign agent email address.',
                );
            }
            normalizedEmail = handleRes.Output.NormalizedAddress;
        }

        // Persist phone identity if provided (never silently drop submitted phone setup!)
        const rv = RunView.FromMetadataProvider(provider);
        if (cleanPhone) {
            const existingPhone = await rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: AI Bridge Agent Identities',
                    ExtraFilter: `AgentID = '${EscapeSQLString(agent.ID)}' AND IdentityType = 'PhoneNumber' AND IdentityValue = '${EscapeSQLString(cleanPhone)}'`,
                    Fields: ['ID'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                user,
            );
            if (!existingPhone.Success) {
                throw new RemoteOperationError(
                    'EXECUTION_ERROR',
                    existingPhone.ErrorMessage || 'Failed to check existing phone identity.',
                );
            }
            if ((existingPhone.Results?.length ?? 0) === 0) {
                const phoneId = await provider.GetEntityObject<MJAIBridgeAgentIdentityEntity>(
                    'MJ: AI Bridge Agent Identities',
                    user,
                );
                phoneId.NewRecord();
                phoneId.AgentID = agent.ID;
                phoneId.IdentityType = 'PhoneNumber';
                phoneId.IdentityValue = cleanPhone;
                if (!(await phoneId.Save())) {
                    throw new RemoteOperationError(
                        'SAVE_FAILED',
                        phoneId.LatestResult?.CompleteMessage || 'Failed to save agent phone identity.',
                    );
                }
            }
        }

        // Ensure user governance policy exists — fail closed if policy creation fails!
        const polRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: AI Agent User Policies',
                ExtraFilter: `AgentID = '${EscapeSQLString(agent.ID)}' AND UserID = '${EscapeSQLString(user.ID)}'`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        if (!polRes.Success) {
            throw new RemoteOperationError(
                'EXECUTION_ERROR',
                polRes.ErrorMessage || 'Failed to check agent governance policy.',
            );
        }
        let policyId: string | null = polRes.Results?.[0]?.ID ?? null;
        if (!policyId) {
            const pol = await provider.GetEntityObject<MJAIAgentUserPolicyEntity>('MJ: AI Agent User Policies', user);
            pol.NewRecord();
            pol.AgentID = agent.ID;
            pol.UserID = user.ID;
            pol.Status = 'Active';
            if (!(await pol.Save())) {
                throw new RemoteOperationError(
                    'SAVE_FAILED',
                    pol.LatestResult?.CompleteMessage || 'Failed to create agent governance policy.',
                );
            }
            policyId = pol.ID;
        }

        let appliedPreset: AgentInboxCreatePersonalAgentOutput['AppliedPresetKey'] = null;
        if (input.StarterPresetKey) {
            const presetOp = new AgentInboxApplyPolicyPresetServerOperation();
            const presetRes = await presetOp.ExecuteServer(
                {
                    AgentID: agent.ID,
                    PolicyID: policyId,
                    PresetKey: input.StarterPresetKey,
                },
                context,
            );
            if (!presetRes.Success) {
                throw new RemoteOperationError(
                    presetRes.ResultCode || 'SAVE_FAILED',
                    presetRes.ErrorMessage || 'Failed to apply starter safety preset.',
                );
            }
            appliedPreset = input.StarterPresetKey;
        }

        return {
            AgentID: agent.ID,
            AgentName: agent.Name || '',
            EmailAddress: normalizedEmail,
            PhoneNumber: cleanPhone,
            PhoneVerified: Boolean(cleanPhone && input.PhoneVerified),
            PolicyID: policyId,
            AppliedPresetKey: appliedPreset,
        };
    }
}
