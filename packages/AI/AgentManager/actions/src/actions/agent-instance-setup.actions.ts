/**
 * @fileoverview Scoped Setup Actions for the My Agents Agent Manager side panel.
 *
 * Security invariants:
 * - Strictly scoped to the signed-in user's OWN derived agents (`OwnerUserID = ContextUser.ID`),
 *   enforced server-side EVEN when an Admin / Owner user is signed in.
 * - NEVER reads `MJ: Inbox Threads` or `MJ: Inbox Messages` so untrusted mail can never steer setup.
 * - `Draft Agent Setup Change` performs ZERO database writes — it returns a validated plain-English
 *   proposal (`Persisted: false`) for the user to inspect and click Save in the UI.
 *
 * @module @memberjunction/ai-agent-manager-actions
 */

import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import {
    AGENT_CHANNEL_RULE_PRESETS,
    EvaluateChannelPolicyRules,
    FormatChannelPolicyRulesToPlainEnglish,
    ValidateAgentEmailLocalPart,
    ValidateChannelPolicyRuleFilter,
    type AgentRunIsolationMode,
    type AgentSetupDraftProposal,
    type ChannelPolicyEvaluationContext,
    type ChannelPolicyRuleDefinition,
    type ChannelSenderTrustLevel,
} from '@memberjunction/ai-core-plus';
import { Metadata, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';

const MAX_OWN_AGENTS_PER_SUMMARY = 50; // Caps returned derived agent list in setup summary
const MAX_RULES_PER_AGENT_SUMMARY = 50; // Caps returned channel policy rules per agent

interface OwnAgentRow {
    ID: string;
    Name: string;
    Status?: string | null;
    BaseAgentID?: string | null;
    OwnerUserID?: string | null;
    EmailAddress?: string | null;
    PhoneNumber?: string | null;
    IsPrimaryInstance?: boolean | null;
}

interface PolicyRow {
    ID: string;
    AgentID: string;
    UserID: string;
    Status?: string | null;
}

interface PolicyChannelRow {
    ID: string;
    AgentUserPolicyID: string;
    CommunicationBaseMessageTypeID: string;
    Mode?: string | null;
}

interface PolicyRuleRow {
    ID: string;
    AgentUserPolicyCommunicationChannelID: string;
    Name: string;
    Description?: string | null;
    RuleOrder: number;
    IsActive: boolean;
    FilterJSON: string;
    AllowedActionIDsJSON?: string | null;
    AllowedSubAgentIDsJSON?: string | null;
    AllowedSkillIDsJSON?: string | null;
    BoundActionParamsJSON?: string | null;
    RequiresApproval: boolean;
    AllowExternalSend: boolean;
    MaxAgentTurnsPerThread: number;
    MaxRepliesPerThreadPerHour: number;
    DailySpendCapUSD?: number | null;
    PerSenderDailySpendCapUSD?: number | null;
    IsolationMode?: AgentRunIsolationMode | null;
}

function readStrParam(params: RunActionParams, name: string): string | null {
    const raw = params.Params?.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase())?.Value;
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function readBoolParam(params: RunActionParams, name: string, fallback: boolean): boolean {
    const raw = params.Params?.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase())?.Value;
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'string') {
        const lower = raw.trim().toLowerCase();
        if (lower === 'true' || lower === '1' || lower === 'yes') return true;
        if (lower === 'false' || lower === '0' || lower === 'no') return false;
    }
    return fallback;
}

function readNumParam(params: RunActionParams, name: string, fallback: number): number {
    const raw = params.Params?.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase())?.Value;
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
    return Number.isFinite(n) ? n : fallback;
}

function setOutputParam(params: RunActionParams, name: string, value: string): RunActionParams['Params'] {
    const out = [...(params.Params ?? [])];
    const idx = out.findIndex((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (idx >= 0) {
        out[idx] = { ...out[idx]!, Value: value };
    } else {
        out.push({ Name: name, Type: 'Output', Value: value });
    }
    return out;
}

type OwnAgentLoadResult =
    | { Ok: true; Agent: OwnAgentRow }
    | { Ok: false; ResultCode: string; Message: string };

/**
 * Loads an agent ONLY if it is strictly owned by `user.ID` (`OwnerUserID = user.ID`).
 * Enforced identically even when `user.Type === 'Owner'` / Admin — prevents reading or
 * drafting changes to another person's personal agent inside the My Agents setup panel.
 */
async function loadStrictlyOwnAgent(
    provider: IMetadataProvider,
    user: UserInfo,
    agentId: string,
): Promise<OwnAgentLoadResult> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<OwnAgentRow>(
        {
            EntityName: 'MJ: AI Agents',
            Fields: ['ID', 'Name', 'Status', 'BaseAgentID', 'OwnerUserID', 'EmailAddress', 'PhoneNumber', 'IsPrimaryInstance'],
            ExtraFilter: `ID = '${EscapeSQLString(agentId)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        user,
    );
    if (!res.Success) {
        return { Ok: false, ResultCode: 'ERROR', Message: res.ErrorMessage || 'Failed to load agent.' };
    }
    const row = res.Results?.[0];
    if (!row || !row.OwnerUserID || !UUIDsEqual(row.OwnerUserID, user.ID)) {
        return {
            Ok: false,
            ResultCode: 'OWN_AGENT_ONLY_DENIED',
            Message: 'In the My Agents setup panel, you can only view or draft settings for your own personal agents.',
        };
    }
    return { Ok: true, Agent: row };
}

async function loadOwnAgentPolicyRules(
    provider: IMetadataProvider,
    user: UserInfo,
    agentId: string,
    channelFilter?: string | null,
): Promise<
    | { Ok: true; PolicyStatus: string | null; Channels: PolicyChannelRow[]; Rules: PolicyRuleRow[] }
    | { Ok: false; Message: string }
> {
    const rv = RunView.FromMetadataProvider(provider);
    const safeAgentId = EscapeSQLString(agentId);
    const safeUserId = EscapeSQLString(user.ID);

    const policyRes = await rv.RunView<PolicyRow>(
        {
            EntityName: 'MJ: AI Agent User Policies',
            Fields: ['ID', 'AgentID', 'UserID', 'Status'],
            ExtraFilter: `AgentID = '${safeAgentId}' AND UserID = '${safeUserId}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        user,
    );
    if (!policyRes.Success) {
        return { Ok: false, Message: policyRes.ErrorMessage || 'Failed to load agent user policy.' };
    }
    const policy = policyRes.Results?.[0] ?? null;
    if (!policy) {
        return { Ok: true, PolicyStatus: null, Channels: [], Rules: [] };
    }

    const chRes = await rv.RunView<PolicyChannelRow & { CommunicationBaseMessageType?: string | null }>(
        {
            EntityName: 'MJ: AI Agent User Policy Communication Channels',
            Fields: ['ID', 'AgentUserPolicyID', 'CommunicationBaseMessageTypeID', 'CommunicationBaseMessageType', 'Mode'],
            ExtraFilter: `AgentUserPolicyID = '${EscapeSQLString(policy.ID)}'`,
            ResultType: 'simple',
        },
        user,
    );
    if (!chRes.Success) {
        return { Ok: false, Message: chRes.ErrorMessage || 'Failed to load agent policy channels.' };
    }
    let channels = chRes.Results ?? [];
    if (channelFilter) {
        const want = channelFilter.trim().toLowerCase();
        channels = channels.filter((c) => {
            const label = (c.CommunicationBaseMessageType ?? '').trim().toLowerCase();
            return label === want || label.includes(want);
        });
    }
    if (channels.length === 0) {
        return { Ok: true, PolicyStatus: policy.Status ?? null, Channels: [], Rules: [] };
    }

    const chIds = channels.map((c) => `'${EscapeSQLString(c.ID)}'`).join(', ');
    const rulesRes = await rv.RunView<PolicyRuleRow>(
        {
            EntityName: 'MJ: AI Agent Channel Policy Rules',
            Fields: [
                'ID',
                'AgentUserPolicyCommunicationChannelID',
                'Name',
                'Description',
                'RuleOrder',
                'IsActive',
                'FilterJSON',
                'AllowedActionIDsJSON',
                'AllowedSubAgentIDsJSON',
                'AllowedSkillIDsJSON',
                'BoundActionParamsJSON',
                'RequiresApproval',
                'AllowExternalSend',
                'MaxAgentTurnsPerThread',
                'MaxRepliesPerThreadPerHour',
                'DailySpendCapUSD',
                'PerSenderDailySpendCapUSD',
                'IsolationMode',
            ],
            ExtraFilter: `AgentUserPolicyCommunicationChannelID IN (${chIds})`,
            OrderBy: 'RuleOrder ASC',
            IgnoreMaxRows: true,
            ResultType: 'simple',
        },
        user,
    );
    if (!rulesRes.Success) {
        return { Ok: false, Message: rulesRes.ErrorMessage || 'Failed to load channel policy rules.' };
    }
    return {
        Ok: true,
        PolicyStatus: policy.Status ?? null,
        Channels: channels,
        Rules: rulesRes.Results ?? [],
    };
}

/**
 * Reads ONLY the signed-in user's own agents, addresses, and channel rules — NEVER reads inbox mail
 * and NEVER reads another user's agent even when an Admin is signed in.
 */
@RegisterClass(BaseAction, 'Get My Agent Setup Summary')
export class GetMyAgentSetupSummaryAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const user = params.ContextUser;
        if (!user?.ID) {
            return { Success: false, ResultCode: 'MISSING_USER_CONTEXT', Message: 'ContextUser is required.', Params: params.Params };
        }
        const provider: IMetadataProvider = params.Provider ?? Metadata.Provider;
        const requestedAgentId = readStrParam(params, 'AgentID');

        if (requestedAgentId) {
            const own = await loadStrictlyOwnAgent(provider, user, requestedAgentId);
            if (own.Ok === false) {
                return { Success: false, ResultCode: own.ResultCode, Message: own.Message, Params: params.Params };
            }
            const policy = await loadOwnAgentPolicyRules(provider, user, own.Agent.ID);
            if (policy.Ok === false) {
                return { Success: false, ResultCode: 'ERROR', Message: policy.Message, Params: params.Params };
            }
            const summary = FormatChannelPolicyRulesToPlainEnglish(
                policy.Rules.map((r) => ({
                    Name: r.Name,
                    IsActive: r.IsActive,
                    FilterJSON: r.FilterJSON,
                    AllowedActionIDsJSON: r.AllowedActionIDsJSON ?? null,
                    RequiresApproval: r.RequiresApproval,
                    AllowExternalSend: r.AllowExternalSend,
                    IsolationMode: r.IsolationMode === 'HomeThread' ? 'HomeThread' : 'CleanContext',
                })),
                own.Agent.Name,
            );
            const payload = {
                Agent: {
                    ID: own.Agent.ID,
                    Name: own.Agent.Name,
                    Status: own.Agent.Status ?? 'Active',
                    EmailAddress: own.Agent.EmailAddress ?? null,
                    PhoneNumber: own.Agent.PhoneNumber ?? null,
                    IsPrimaryInstance: Boolean(own.Agent.IsPrimaryInstance),
                },
                PolicyStatus: policy.PolicyStatus,
                ActiveRuleCount: policy.Rules.filter((r) => r.IsActive).length,
                PlainEnglishSummary: summary,
                AvailablePresets: AGENT_CHANNEL_RULE_PRESETS.map((p) => ({
                    PresetKey: p.PresetKey,
                    Title: p.Title,
                    Subtitle: p.Subtitle,
                })),
            };
            const json = JSON.stringify(payload);
            return { Success: true, ResultCode: 'SUCCESS', Message: json, Params: setOutputParam(params, 'SummaryJSON', json) };
        }

        const rv = RunView.FromMetadataProvider(provider);
        const listRes = await rv.RunView<OwnAgentRow>(
            {
                EntityName: 'MJ: AI Agents',
                Fields: ['ID', 'Name', 'Status', 'BaseAgentID', 'OwnerUserID', 'EmailAddress', 'PhoneNumber', 'IsPrimaryInstance'],
                ExtraFilter: `OwnerUserID = '${EscapeSQLString(user.ID)}' AND BaseAgentID IS NOT NULL`,
                OrderBy: 'Name ASC',
                MaxRows: MAX_OWN_AGENTS_PER_SUMMARY,
                ResultType: 'simple',
            },
            user,
        );
        if (!listRes.Success) {
            return { Success: false, ResultCode: 'ERROR', Message: listRes.ErrorMessage || 'Failed to list own agents.', Params: params.Params };
        }
        const payload = {
            OwnAgents: (listRes.Results ?? []).map((a) => ({
                ID: a.ID,
                Name: a.Name,
                Status: a.Status ?? 'Active',
                EmailAddress: a.EmailAddress ?? null,
                PhoneNumber: a.PhoneNumber ?? null,
                IsPrimaryInstance: Boolean(a.IsPrimaryInstance),
            })),
        };
        const json = JSON.stringify(payload);
        return { Success: true, ResultCode: 'SUCCESS', Message: json, Params: setOutputParam(params, 'SummaryJSON', json) };
    }
}

/**
 * Validates and builds a structured draft-only setup change proposal for the user's own agent.
 * Performs ZERO database writes (`Persisted: false`); nothing takes effect until the user clicks Save.
 */
@RegisterClass(BaseAction, 'Draft Agent Setup Change')
export class DraftAgentSetupChangeAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const user = params.ContextUser;
        if (!user?.ID) {
            return { Success: false, ResultCode: 'MISSING_USER_CONTEXT', Message: 'ContextUser is required.', Params: params.Params };
        }
        const agentId = readStrParam(params, 'AgentID');
        const proposalKindRaw = readStrParam(params, 'ProposalKind');
        if (!agentId || !proposalKindRaw) {
            return { Success: false, ResultCode: 'VALIDATION_ERROR', Message: 'AgentID and ProposalKind are required.', Params: params.Params };
        }
        const provider: IMetadataProvider = params.Provider ?? Metadata.Provider;
        const own = await loadStrictlyOwnAgent(provider, user, agentId);
        if (own.Ok === false) {
            return { Success: false, ResultCode: own.ResultCode, Message: own.Message, Params: params.Params };
        }

        let proposal: AgentSetupDraftProposal;
        if (proposalKindRaw === 'email_address') {
            const localPart = readStrParam(params, 'EmailLocalPart') ?? '';
            const domain = (readStrParam(params, 'EmailDomain') ?? '').toLowerCase();
            const check = ValidateAgentEmailLocalPart(localPart);
            if (!check.Valid || !check.NormalizedLocalPart || !domain || !domain.includes('.')) {
                return {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: check.Message || 'Provide a valid email local-part and domain.',
                    Params: params.Params,
                };
            }
            const addr = `${check.NormalizedLocalPart}@${domain}`;
            proposal = {
                TargetAgentID: own.Agent.ID,
                TargetAgentName: own.Agent.Name,
                ProposalKind: 'email_address',
                PlainEnglishSummary: `Draft: set ${own.Agent.Name}'s email address to ${addr} (click Save to apply).`,
                ProposedEmailAddress: addr,
                Persisted: false,
            };
        } else if (proposalKindRaw === 'rule_preset') {
            const presetKey = readStrParam(params, 'PresetKey') ?? '';
            const preset = AGENT_CHANNEL_RULE_PRESETS.find((p) => p.PresetKey === presetKey);
            if (!preset) {
                return {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: `Unknown preset '${presetKey}'. Choose one of: ${AGENT_CHANNEL_RULE_PRESETS.map((p) => p.PresetKey).join(', ')}.`,
                    Params: params.Params,
                };
            }
            proposal = {
                TargetAgentID: own.Agent.ID,
                TargetAgentName: own.Agent.Name,
                ProposalKind: 'rule_preset',
                PlainEnglishSummary: `Draft: apply "${preset.Title}" rule to ${own.Agent.Name} — ${preset.Subtitle} (click Save to apply).`,
                ProposedPresetKey: preset.PresetKey,
                ProposedRuleName: preset.Title,
                ProposedFilterJSON: preset.FilterJSON,
                ProposedAllowedActionIDsJSON: preset.AllowedActionIDsJSON,
                ProposedRequiresApproval: preset.RequiresApproval,
                ProposedAllowExternalSend: preset.AllowExternalSend,
                Persisted: false,
            };
        } else if (proposalKindRaw === 'custom_rule') {
            const ruleName = readStrParam(params, 'RuleName') ?? 'Custom Channel Rule';
            const filterJson = readStrParam(params, 'FilterJSON') ?? '';
            const filterCheck = ValidateChannelPolicyRuleFilter(filterJson);
            if (!filterCheck.Valid) {
                return {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: `Invalid FilterJSON: ${filterCheck.Errors.join('; ')}`,
                    Params: params.Params,
                };
            }
            const allowedActionsJson = readStrParam(params, 'AllowedActionIDsJSON') ?? '[]';
            const requiresApproval = readBoolParam(params, 'RequiresApproval', true);
            const allowExternalSend = readBoolParam(params, 'AllowExternalSend', false);
            proposal = {
                TargetAgentID: own.Agent.ID,
                TargetAgentName: own.Agent.Name,
                ProposalKind: 'custom_rule',
                PlainEnglishSummary: `Draft: add rule "${ruleName}" on ${own.Agent.Name} (click Save to apply).`,
                ProposedRuleName: ruleName,
                ProposedFilterJSON: filterJson,
                ProposedAllowedActionIDsJSON: allowedActionsJson,
                ProposedRequiresApproval: requiresApproval,
                ProposedAllowExternalSend: allowExternalSend,
                Persisted: false,
            };
        } else {
            return {
                Success: false,
                ResultCode: 'VALIDATION_ERROR',
                Message: "ProposalKind must be 'email_address', 'rule_preset', or 'custom_rule'.",
                Params: params.Params,
            };
        }

        const json = JSON.stringify(proposal);
        return { Success: true, ResultCode: 'SUCCESS', Message: json, Params: setOutputParam(params, 'DraftProposalJSON', json) };
    }
}

/**
 * Simulates a sample inbound message against the user's own agent's channel policy rules
 * in memory (zero DB writes, zero inbox reads) and explains which rules matched and what tools remain.
 */
@RegisterClass(BaseAction, 'Simulate Agent Channel Message')
export class SimulateAgentChannelMessageAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const user = params.ContextUser;
        if (!user?.ID) {
            return { Success: false, ResultCode: 'MISSING_USER_CONTEXT', Message: 'ContextUser is required.', Params: params.Params };
        }
        const agentId = readStrParam(params, 'AgentID');
        if (!agentId) {
            return { Success: false, ResultCode: 'VALIDATION_ERROR', Message: 'AgentID is required.', Params: params.Params };
        }
        const provider: IMetadataProvider = params.Provider ?? Metadata.Provider;
        const own = await loadStrictlyOwnAgent(provider, user, agentId);
        if (own.Ok === false) {
            return { Success: false, ResultCode: own.ResultCode, Message: own.Message, Params: params.Params };
        }

        const channel = (readStrParam(params, 'Channel') ?? 'email').toLowerCase();
        const policy = await loadOwnAgentPolicyRules(provider, user, own.Agent.ID, channel);
        if (policy.Ok === false) {
            return { Success: false, ResultCode: 'ERROR', Message: policy.Message, Params: params.Params };
        }
        const senderAddr = (readStrParam(params, 'SenderAddress') ?? 'external@example.net').toLowerCase();
        const atIdx = senderAddr.indexOf('@');
        const senderDomain = atIdx > 0 ? senderAddr.slice(atIdx + 1) : '';
        const trustRaw = (readStrParam(params, 'SenderTrustLevel') ?? 'external').toLowerCase();
        const trustLevel: ChannelSenderTrustLevel =
            trustRaw === 'owner' ? 'owner' : trustRaw === 'colleague' ? 'colleague' : 'external';
        const participantCount = Math.max(1, Math.floor(readNumParam(params, 'ParticipantCount', trustLevel === 'owner' ? 2 : 3)));
        const hasExternal = readBoolParam(params, 'HasExternalParticipants', trustLevel === 'external');
        const hasQuoted = readBoolParam(params, 'HasQuotedOrForwardedText', false);
        const subject = readStrParam(params, 'Subject') ?? 'Sample message';
        const isAuthenticated = readBoolParam(params, 'SenderAuthVerified', trustLevel !== 'external');

        const evalCtx: ChannelPolicyEvaluationContext = {
            Sender: {
                TrustLevel: trustLevel,
                Address: senderAddr,
                Domain: senderDomain,
                IsOwner: trustLevel === 'owner',
                IsColleague: trustLevel === 'colleague',
                IsAuthenticated: isAuthenticated,
            },
            Thread: {
                HasExternalParticipants: hasExternal,
                ParticipantCount: participantCount,
                IsOwnerAndAgentOnly: trustLevel === 'owner' && !hasExternal && participantCount <= 2,
                Channel: channel,
            },
            Message: {
                HasQuotedOrForwardedText: hasQuoted,
                HasAttachments: readBoolParam(params, 'HasAttachments', false),
                TrustState: trustLevel === 'owner' && isAuthenticated && !hasExternal && !hasQuoted ? 'Trusted' : 'Untrusted',
                SanitizerStatus: 'Clean',
                Subject: subject,
            },
        };

        const ruleDefs: ChannelPolicyRuleDefinition[] = policy.Rules.map((r) => ({
            ID: r.ID,
            Name: r.Name,
            RuleOrder: r.RuleOrder,
            IsActive: r.IsActive,
            FilterJSON: r.FilterJSON,
            AllowedActionIDsJSON: r.AllowedActionIDsJSON ?? null,
            AllowedSubAgentIDsJSON: r.AllowedSubAgentIDsJSON ?? null,
            AllowedSkillIDsJSON: r.AllowedSkillIDsJSON ?? null,
            BoundActionParamsJSON: r.BoundActionParamsJSON ?? null,
            RequiresApproval: r.RequiresApproval,
            AllowExternalSend: r.AllowExternalSend,
            MaxAgentTurnsPerThread: r.MaxAgentTurnsPerThread,
            MaxRepliesPerThreadPerHour: r.MaxRepliesPerThreadPerHour,
            DailySpendCapUSD: r.DailySpendCapUSD ?? null,
            PerSenderDailySpendCapUSD: r.PerSenderDailySpendCapUSD ?? null,
            IsolationMode: r.IsolationMode === 'HomeThread' ? 'HomeThread' : 'CleanContext',
        }));

        const evaluated = EvaluateChannelPolicyRules(ruleDefs, evalCtx);
        const matchedNames = evaluated.MatchedRules.map((r) => r.Name);
        const explanation =
            matchedNames.length === 0
                ? `No active rules matched for ${senderAddr} (${trustLevel}): ${own.Agent.Name} stores the message and runs zero tools.`
                : `Matched ${matchedNames.length} rule(s) [${matchedNames.join(', ')}]: ${evaluated.Envelope.AllowedActionIDs.length} action(s) permitted, RequiresApproval=${evaluated.Envelope.RequiresApproval}, IsolationMode=${evaluated.Envelope.IsolationMode}, IsRunTainted=${evaluated.Envelope.IsRunTainted}.`;

        const payload = {
            AgentID: own.Agent.ID,
            AgentName: own.Agent.Name,
            MatchedRuleNames: matchedNames,
            AllowedActionIDs: evaluated.Envelope.AllowedActionIDs,
            AllowedSkillIDs: evaluated.Envelope.AllowedSkillIDs,
            AllowedSubAgentIDs: evaluated.Envelope.AllowedSubAgentIDs,
            RequiresApproval: evaluated.Envelope.RequiresApproval,
            AllowExternalSend: evaluated.Envelope.AllowExternalSend,
            IsolationMode: evaluated.Envelope.IsolationMode,
            IsRunTainted: evaluated.Envelope.IsRunTainted,
            Explanation: explanation,
        };
        const json = JSON.stringify(payload);
        return { Success: true, ResultCode: 'SUCCESS', Message: json, Params: setOutputParam(params, 'SimulationJSON', json) };
    }
}
