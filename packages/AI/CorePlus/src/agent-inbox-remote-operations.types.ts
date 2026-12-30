/**
 * @fileoverview Shared typed I/O contracts and operation keys for Agent Inbox Remotable Operations.
 * Consumed identically by client (`ProviderToUse.RouteOperation`) and server (`@RegisterClass(BaseRemotableOperation, ...)`).
 * @module @memberjunction/ai-core-plus
 */

import type {
    AgentChannelPresetKey,
    PlainEnglishChannelRulesSummary,
} from './agent-inbox-ui-helpers';

export const AGENT_INBOX_GET_OVERVIEW_OP_KEY = 'AgentInbox.GetAgentOverview' as const;
export const AGENT_INBOX_UPDATE_HANDLE_OP_KEY = 'AgentInbox.UpdateAgentHandle' as const;
export const AGENT_INBOX_APPLY_PRESET_OP_KEY = 'AgentInbox.ApplyPolicyPreset' as const;

export interface AgentInboxOverviewAccountDTO {
    AccountID: string;
    DisplayLabel: string;
    AddressOrHandle: string;
    IsActive: boolean;
}

export interface AgentInboxOverviewRecentItemDTO {
    ThreadID: string;
    Subject: string;
    StatusLabel: string;
    StatusTone: 'ok' | 'warn' | 'info' | 'muted';
    TimestampLabel: string;
    SenderSummary: string;
}

export interface AgentInboxChannelRuleSummaryDTO {
    ID: string;
    Name: string;
    Description: string | null;
    IsActive: boolean;
    RuleOrder: number;
    AgentUserPolicyCommunicationChannelID: string;
    FilterJSON: string;
    AllowedActionIDsJSON: string | null;
    BoundActionParamsJSON: string | null;
    RequiresApproval: boolean;
    AllowExternalSend: boolean;
    IsolationMode: 'HomeThread' | 'CleanContext';
    DailySpendCapUSD: number | null;
    PresetKey: string | null;
}

export interface AgentInboxGetOverviewInput {
    AgentID: string;
    PolicyID?: string | null;
}

export interface AgentInboxGetOverviewOutput {
    AgentID: string;
    AgentName: string;
    EffectiveEmailAddress: string | null;
    PhoneNumbers: string[];
    InboxAccount: AgentInboxOverviewAccountDTO | null;
    Rules: AgentInboxChannelRuleSummaryDTO[];
    PlainEnglishSummary: PlainEnglishChannelRulesSummary;
    HandledMessageCount: number;
    HeldMessageCount: number;
    RecentActivity: AgentInboxOverviewRecentItemDTO[];
}

export interface AgentInboxUpdateHandleInput {
    AgentID: string;
    LocalPart: string;
    Domain: string;
}

export interface AgentInboxUpdateHandleOutput {
    AgentID: string;
    NormalizedAddress: string;
    InboxAccount: AgentInboxOverviewAccountDTO | null;
}

export interface AgentInboxApplyPresetInput {
    AgentID: string;
    PolicyID: string;
    PresetKey: AgentChannelPresetKey;
}

export interface AgentInboxApplyPresetOutput {
    AgentID: string;
    PolicyID: string;
    ChannelID: string;
    RuleID: string;
    PresetKey: AgentChannelPresetKey;
    RuleName: string;
}

export const AGENT_INBOX_CREATE_PERSONAL_AGENT_OP_KEY = 'AgentInbox.CreatePersonalAgent' as const;

export interface AgentInboxCreatePersonalAgentInput {
    /** Existing owned derived agent ID to configure, OR null/undefined to create a new owned personal agent. */
    AgentID?: string | null;
    AgentName?: string | null;
    EmailLocalPart?: string | null;
    EmailDomain?: string | null;
    PhoneNumber?: string | null;
    PhoneVerified?: boolean;
    StarterPresetKey?: AgentChannelPresetKey | null;
}

export interface AgentInboxCreatePersonalAgentOutput {
    AgentID: string;
    AgentName: string;
    EmailAddress: string | null;
    PhoneNumber: string | null;
    PhoneVerified: boolean;
    PolicyID: string | null;
    AppliedPresetKey: AgentChannelPresetKey | null;
}

export const AGENT_INBOX_SAVE_CHANNEL_RULE_OP_KEY = 'AgentInbox.SaveChannelPolicyRule' as const;
export const AGENT_INBOX_SIMULATE_CHANNEL_POLICY_OP_KEY = 'AgentInbox.SimulateChannelPolicy' as const;
export const AGENT_INBOX_GET_UNTRUSTED_SUMMARY_OP_KEY = 'AgentInbox.GetUntrustedMessageSummary' as const;

export interface AgentInboxSaveChannelRuleInput {
    AgentID: string;
    PolicyID: string;
    RuleID?: string | null;
    Name: string;
    Description?: string | null;
    IsActive: boolean;
    FilterJSON: string;
    AllowedActionIDsJSON: string | null;
    BoundActionParamsJSON?: string | null;
    RequiresApproval: boolean;
    AllowExternalSend: boolean;
    IsolationMode: 'HomeThread' | 'CleanContext';
    DailySpendCapUSD: number | null;
    PresetKey?: string | null;
    ToggleOnly?: boolean;
}

export interface AgentInboxSaveChannelRuleOutput {
    RuleID: string;
    ChannelID: string;
    Name: string;
    IsActive: boolean;
}

export interface AgentInboxSimulateChannelPolicyInput {
    AgentID: string;
    PolicyID?: string | null;
    SenderEmail: string;
    IsAuthenticated: boolean;
    IsOwnerAndAgentOnly: boolean;
    HasExternalParticipants: boolean;
    HasQuotedOrForwardedText: boolean;
    HasAttachments: boolean;
    UnmatchedExternalMode: 'none' | 'polite_decline';
    ColleagueDomainsOverride?: ReadonlyArray<string> | null;
    /** Optional unsaved draft rule included in the live simulation alongside persisted rules. */
    DraftRule?: {
        ID?: string | null;
        Name: string;
        IsActive: boolean;
        FilterJSON: string;
        AllowedActionIDsJSON: string | null;
        BoundActionParamsJSON?: string | null;
        RequiresApproval: boolean;
        AllowExternalSend: boolean;
        IsolationMode: 'HomeThread' | 'CleanContext';
        DailySpendCapUSD: number | null;
    } | null;
}

export interface AgentInboxSimulateChannelPolicyOutput {
    ConfiguredColleagueDomains: string[];
    EffectiveColleagueDomains: string[];
    ClassifiedSenderTrustLevel: 'owner' | 'colleague' | 'known_contact' | 'external' | 'untrusted';
    IsAuthenticated: boolean;
    IsolationMode: 'HomeThread' | 'CleanContext';
    IsRunTainted: boolean;
    RequiresApproval: boolean;
    AllowExternalSend: boolean;
    MatchedRuleNames: string[];
    AllowedActionIDs: string[];
    BoundActionParams: Record<string, Record<string, unknown>> | null;
    EligibleForPoliteDecline: boolean;
    VerdictBanner: string;
}

export interface AgentInboxGetUntrustedSummaryInput {
    MessageID: string;
}

export interface AgentInboxGetUntrustedSummaryOutput {
    MessageID: string;
    ThreadID: string;
    TrustState: string;
    SanitizerStatus: string;
    TrustRating: string | null;
    RatingReasonCode: string | null;
    SenderDomain: string | null;
    SubjectLine: string | null;
    HasAttachments: boolean;
    FactsOnlySummary: string;
}
