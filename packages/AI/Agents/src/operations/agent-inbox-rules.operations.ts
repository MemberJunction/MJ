/**
 * @fileoverview Server-enforced Remotable Operations for Agent Inbox Channel Policy Rules
 * and Live Policy Simulation (`AgentInbox.SaveChannelPolicyRule`, `AgentInbox.SimulateChannelPolicy`).
 * @module @memberjunction/ai-agents
 */

import {
    AGENT_INBOX_SAVE_CHANNEL_RULE_OP_KEY,
    AGENT_INBOX_SIMULATE_CHANNEL_POLICY_OP_KEY,
    RunChannelPolicySimulation,
    type AgentInboxSaveChannelRuleInput,
    type AgentInboxSaveChannelRuleOutput,
    type AgentInboxSimulateChannelPolicyInput,
    type AgentInboxSimulateChannelPolicyOutput,
    type ChannelPolicyRuleDefinition,
} from '@memberjunction/ai-core-plus';
import {
    BaseRemotableOperation,
    RemoteOperationError,
    RunView,
    type IMetadataProvider,
    type RemoteOpServerContext,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJAIAgentChannelPolicyRuleEntity,
    MJAIAgentUserPolicyCommunicationChannelEntity,
    MJAIAgentUserPolicyEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { LoadAgentInboxOrgPolicy } from '../helpers/AgentInboxOrgPolicyHelper';
import {
    AgentInboxGetAgentOverviewServerOperation,
    EMAIL_BASE_MESSAGE_TYPE_ID,
    IsAuthenticatedUser,
    LoadReadableAgentForUser,
    MAX_RULES_RETURNED,
} from './agent-inbox.operations';

@RegisterClass(BaseRemotableOperation, AGENT_INBOX_SAVE_CHANNEL_RULE_OP_KEY)
export class AgentInboxSaveChannelPolicyRuleServerOperation extends BaseRemotableOperation<
    AgentInboxSaveChannelRuleInput,
    AgentInboxSaveChannelRuleOutput
> {
    public readonly OperationKey = AGENT_INBOX_SAVE_CHANNEL_RULE_OP_KEY;
    public override readonly RequiredScope = 'entity:write';
    public override readonly AllowScopeLimitedPrincipals = false;

    protected override async Authorize(_input: AgentInboxSaveChannelRuleInput, user: UserInfo): Promise<boolean> {
        return IsAuthenticatedUser(user);
    }

    protected override async InternalExecute(
        input: AgentInboxSaveChannelRuleInput,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<AgentInboxSaveChannelRuleOutput> {
        if (!IsValidUUID(input.AgentID) || !IsValidUUID(input.PolicyID)) {
            throw new RemoteOperationError('VALIDATION_ERROR', 'Valid AgentID and PolicyID are required.');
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
            const ch = await provider.GetEntityObject<MJAIAgentUserPolicyCommunicationChannelEntity>(
                'MJ: AI Agent User Policy Communication Channels',
                user,
            );
            ch.NewRecord();
            ch.AgentUserPolicyID = policy.ID;
            ch.CommunicationBaseMessageTypeID = EMAIL_BASE_MESSAGE_TYPE_ID;
            ch.Mode = 'Reply With Approval';
            if (!(await ch.Save())) {
                throw new RemoteOperationError('SAVE_FAILED', ch.LatestResult?.CompleteMessage || 'Failed to create email channel.');
            }
            emailChannelId = ch.ID;
        }

        const rule = await provider.GetEntityObject<MJAIAgentChannelPolicyRuleEntity>(
            'MJ: AI Agent Channel Policy Rules',
            user,
        );
        if (input.RuleID && IsValidUUID(input.RuleID)) {
            if (!(await rule.Load(input.RuleID))) {
                throw new RemoteOperationError('NOT_FOUND', 'Channel policy rule not found.');
            }
            if (!UUIDsEqual(rule.AgentUserPolicyCommunicationChannelID, emailChannelId)) {
                throw new RemoteOperationError('FORBIDDEN', 'Rule does not belong to this agent policy channel.');
            }
        } else {
            const countRes = await rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: AI Agent Channel Policy Rules',
                    ExtraFilter: `AgentUserPolicyCommunicationChannelID = '${EscapeSQLString(emailChannelId)}'`,
                    Fields: ['ID'],
                    MaxRows: MAX_RULES_RETURNED,
                    ResultType: 'simple',
                },
                user,
            );
            rule.NewRecord();
            rule.AgentUserPolicyCommunicationChannelID = emailChannelId;
            rule.RuleOrder = (countRes.Success ? (countRes.Results?.length ?? 0) : 0) + 1;
        }

        if (input.ToggleOnly && input.RuleID) {
            rule.IsActive = input.IsActive;
        } else {
            const trimmedName = (input.Name ?? '').trim();
            if (!trimmedName) {
                throw new RemoteOperationError('VALIDATION_ERROR', 'Rule name is required.');
            }
            try {
                const parsed = JSON.parse(input.FilterJSON) as { logic?: unknown; filters?: unknown };
                if (!parsed || (parsed.logic !== 'and' && parsed.logic !== 'or') || !Array.isArray(parsed.filters)) {
                    throw new Error('FilterJSON must be a valid CompositeFilterDescriptor.');
                }
            } catch (err) {
                throw new RemoteOperationError(
                    'VALIDATION_ERROR',
                    err instanceof Error ? err.message : 'Invalid FilterJSON.',
                );
            }
            rule.Name = trimmedName;
            rule.Description = input.Description ?? null;
            rule.IsActive = input.IsActive;
            rule.FilterJSON = input.FilterJSON;
            rule.AllowedActionIDsJSON = input.AllowedActionIDsJSON;
            rule.BoundActionParamsJSON = input.BoundActionParamsJSON ?? null;
            if (input.AllowedActionIDsJSON === '[]') {
                rule.AllowedSkillIDsJSON = '[]';
                rule.AllowedSubAgentIDsJSON = '[]';
            }
            rule.RequiresApproval = true;
            rule.AllowExternalSend = false;
            rule.IsolationMode = input.IsolationMode === 'HomeThread' ? 'HomeThread' : 'CleanContext';
            rule.DailySpendCapUSD = input.DailySpendCapUSD;
            const ruleWithPreset = rule as unknown as { PresetKey?: string | null };
            if ('PresetKey' in ruleWithPreset) {
                ruleWithPreset.PresetKey = input.PresetKey ?? null;
            }
        }

        if (!(await rule.Save())) {
            throw new RemoteOperationError('SAVE_FAILED', rule.LatestResult?.CompleteMessage || 'Failed to save rule.');
        }

        return {
            RuleID: rule.ID,
            ChannelID: emailChannelId,
            Name: rule.Name,
            IsActive: rule.IsActive,
        };
    }
}

@RegisterClass(BaseRemotableOperation, AGENT_INBOX_SIMULATE_CHANNEL_POLICY_OP_KEY)
export class AgentInboxSimulateChannelPolicyServerOperation extends BaseRemotableOperation<
    AgentInboxSimulateChannelPolicyInput,
    AgentInboxSimulateChannelPolicyOutput
> {
    public readonly OperationKey = AGENT_INBOX_SIMULATE_CHANNEL_POLICY_OP_KEY;
    public override readonly RequiredScope = 'entity:read';
    public override readonly AllowScopeLimitedPrincipals = false;

    protected override async Authorize(
        _input: AgentInboxSimulateChannelPolicyInput,
        user: UserInfo,
    ): Promise<boolean> {
        return IsAuthenticatedUser(user);
    }

    protected override async InternalExecute(
        input: AgentInboxSimulateChannelPolicyInput,
        provider: IMetadataProvider,
        user: UserInfo,
        context: RemoteOpServerContext,
    ): Promise<AgentInboxSimulateChannelPolicyOutput> {
        // Independently enforce ownership/readability before exposing org domains or rules
        await LoadReadableAgentForUser(provider, user, (input.AgentID ?? '').trim());

        const overviewOp = new AgentInboxGetAgentOverviewServerOperation();
        const overviewRes = await overviewOp.ExecuteServer(
            { AgentID: input.AgentID, PolicyID: input.PolicyID ?? null },
            context,
        );
        if (!overviewRes.Success || !overviewRes.Output) {
            throw new RemoteOperationError(
                overviewRes.ResultCode || 'EXECUTION_ERROR',
                overviewRes.ErrorMessage || 'Could not load agent policy rules for simulation.',
            );
        }

        const orgPolicyRes = await LoadAgentInboxOrgPolicy(provider, user);
        const configuredDomains = orgPolicyRes.Ok ? [...orgPolicyRes.Config.ColleagueDomains] : [];
        const effectiveDomains =
            input.ColleagueDomainsOverride && input.ColleagueDomainsOverride.length > 0
                ? input.ColleagueDomainsOverride.map((d) => d.trim().toLowerCase()).filter(Boolean)
                : configuredDomains;

        const rules: ChannelPolicyRuleDefinition[] = overviewRes.Output.Rules.map((r) => ({
            ID: r.ID,
            Name: r.Name,
            RuleOrder: r.RuleOrder,
            IsActive: r.IsActive,
            FilterJSON: r.FilterJSON,
            AllowedActionIDsJSON: r.AllowedActionIDsJSON,
            BoundActionParamsJSON: r.BoundActionParamsJSON,
            RequiresApproval: true,
            AllowExternalSend: false, // Server launch invariant enforced in simulation
            IsolationMode: r.IsolationMode,
            DailySpendCapUSD: r.DailySpendCapUSD,
            MaxAgentTurnsPerThread: 5,
            MaxRepliesPerThreadPerHour: 3,
        }));

        if (input.DraftRule) {
            const draftId = input.DraftRule.ID || '00000000-0000-4000-8000-000000000000';
            const filtered = rules.filter((r) => !UUIDsEqual(r.ID, draftId));
            filtered.push({
                ID: draftId,
                Name: input.DraftRule.Name || 'Draft Rule',
                RuleOrder: filtered.length + 1,
                IsActive: input.DraftRule.IsActive,
                FilterJSON: input.DraftRule.FilterJSON,
                AllowedActionIDsJSON: input.DraftRule.AllowedActionIDsJSON,
                BoundActionParamsJSON: input.DraftRule.BoundActionParamsJSON ?? null,
                RequiresApproval: true,
                AllowExternalSend: false,
                IsolationMode: input.DraftRule.IsolationMode,
                DailySpendCapUSD: input.DraftRule.DailySpendCapUSD,
                MaxAgentTurnsPerThread: 5,
                MaxRepliesPerThreadPerHour: 3,
            });
            rules.length = 0;
            rules.push(...filtered);
        }

        const sim = RunChannelPolicySimulation(
            rules,
            {
                SenderEmail: input.SenderEmail,
                Channel: 'Email',
                SenderAuthVerified: input.IsAuthenticated,
                IsOwnerAndAgentOnly: input.IsOwnerAndAgentOnly,
                HasExternalParticipants: input.HasExternalParticipants,
                HasQuotedOrForwardedText: input.HasQuotedOrForwardedText,
                HasAttachments: input.HasAttachments,
                UnmatchedExternalMode: input.UnmatchedExternalMode === 'polite_decline' ? 'PoliteDecline' : 'None',
            },
            user.Email || '',
            effectiveDomains,
        );

        return {
            ConfiguredColleagueDomains: configuredDomains,
            EffectiveColleagueDomains: effectiveDomains,
            ClassifiedSenderTrustLevel: sim.EvaluationContext.Sender.TrustLevel,
            IsAuthenticated: sim.EvaluationContext.Sender.IsAuthenticated,
            IsolationMode: sim.Envelope.IsolationMode,
            IsRunTainted: sim.Envelope.IsRunTainted,
            RequiresApproval: sim.Envelope.RequiresApproval,
            AllowExternalSend: sim.Envelope.AllowExternalSend,
            MatchedRuleNames: [...sim.MatchedRuleNames],
            AllowedActionIDs: [...sim.Envelope.AllowedActionIDs],
            BoundActionParams: sim.Envelope.BoundActionParams ?? null,
            EligibleForPoliteDecline: sim.WouldSendPoliteDecline,
            VerdictBanner: sim.PlainEnglishVerdict,
        };
    }
}
