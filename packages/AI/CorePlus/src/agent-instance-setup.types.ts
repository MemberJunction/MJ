/**
 * @fileoverview Shared framework-agnostic contracts and deterministic setup-only
 * `AgentCapabilityEnvelope` builder for the My Agents Guided Setup Wizard,
 * Turnkey Admin Comms Setup, and Scoped Agent Manager side panel.
 *
 * @module @memberjunction/ai-core-plus
 */

import {
    CAPABILITY_ENVELOPE_VERSION,
    ComputeCapabilityEnvelopeSignatureHash,
    type AgentCapabilityEnvelope,
} from './agent-capability-envelope';

/** Canonical MJ: AI Agents ID of the platform Agent Manager agent. */
export const AGENT_MANAGER_AGENT_ID = 'E1691AE0-00BB-4414-A74D-F7F36D348A06';

/** Canonical MJ: AI Skills ID of the `Agent Instance Setup` skill. */
export const AGENT_INSTANCE_SETUP_SKILL_ID = 'D00EC0FC-B863-45E1-A191-12AD4A34EBD0';

/** Canonical MJ: Actions ID for `Get My Agent Setup Summary`. */
export const ACTION_GET_MY_AGENT_SETUP_SUMMARY_ID = 'FD61E195-6E83-4542-AD37-1414D81675C0';

/** Canonical MJ: Actions ID for `Draft Agent Setup Change`. */
export const ACTION_DRAFT_AGENT_SETUP_CHANGE_ID = 'B1B76069-8DA0-4399-8230-F4231A2D47F0';

/** Canonical MJ: Actions ID for `Simulate Agent Channel Message`. */
export const ACTION_SIMULATE_AGENT_CHANNEL_MESSAGE_ID = '28D6BAF2-ACA5-40F1-B2D9-5232AF5B1C10';

/** Exact allowlist of setup-only action IDs permitted in the My Agents helper side panel. */
export const MY_AGENTS_SETUP_ALLOWED_ACTION_IDS: ReadonlyArray<string> = [
    ACTION_GET_MY_AGENT_SETUP_SUMMARY_ID,
    ACTION_DRAFT_AGENT_SETUP_CHANGE_ID,
    ACTION_SIMULATE_AGENT_CHANNEL_MESSAGE_ID,
];

/** Remote Operation key for the server-enforced My Agents setup turn handler. */
export const MY_AGENTS_RUN_SCOPED_SETUP_TURN_OP_KEY = 'MyAgents.RunScopedSetupTurn';

/** Structured draft-only setup proposal emitted by `Draft Agent Setup Change` (never auto-persisted). */
export interface AgentSetupDraftProposal {
    readonly TargetAgentID: string;
    readonly TargetAgentName: string;
    readonly ProposalKind: 'email_address' | 'rule_preset' | 'custom_rule';
    readonly PlainEnglishSummary: string;
    readonly ProposedEmailAddress?: string | null;
    readonly ProposedPresetKey?: string | null;
    readonly ProposedRuleName?: string | null;
    readonly ProposedFilterJSON?: string | null;
    readonly ProposedAllowedActionIDsJSON?: string | null;
    readonly ProposedRequiresApproval?: boolean;
    readonly ProposedAllowExternalSend?: boolean;
    readonly Persisted: false;
}

/** Input contract for the `MyAgents.RunScopedSetupTurn` server remote operation. */
export interface MyAgentsScopedSetupTurnInput {
    readonly ConversationID: string;
    readonly UserMessageID?: string | null;
    readonly MessageText: string;
    readonly SelectedAgentID?: string | null;
    readonly ActivePage?: string | null;
}

/** Output contract for the `MyAgents.RunScopedSetupTurn` server remote operation. */
export interface MyAgentsScopedSetupTurnOutput {
    readonly Success: boolean;
    readonly ConversationID: string;
    readonly AgentRunID?: string | null;
    readonly ConversationDetailID?: string | null;
    readonly AssistantMessage?: string | null;
    readonly DraftProposal?: AgentSetupDraftProposal | null;
    readonly ErrorMessage?: string | null;
}

/** Step status enum for the 5-step Turnkey Admin Communications Setup wizard. */
export type TurnkeyCommsStepStatus = 'not_started' | 'in_progress' | 'propagating' | 'passed' | 'failed' | 'skipped';

/** Summary of a single Turnkey Admin Communications Setup step. */
export interface TurnkeyCommsStepState {
    readonly StepKey: 'notifications' | 'agent_email' | 'sender_dkim' | 'texting' | 'org_policies';
    readonly Title: string;
    readonly Subtitle: string;
    readonly Status: TurnkeyCommsStepStatus;
    readonly StatusDetail: string;
    readonly CanRetryPropagation?: boolean;
    readonly SecretExpiryWarningDays?: number | null;
}

/**
 * Builds the immutable, server-enforced setup-only `AgentCapabilityEnvelope` pinned onto
 * `MJ: Conversations.CapabilityEnvelopeJSON` for every My Agents helper side-panel conversation.
 *
 * Guarantees:
 * - Zero builder / ActionSmith / Database Designer actions.
 * - Zero Inbox reading/search/send actions (agent manager never reads the agent's inbox).
 * - Zero sub-agents (`AllowedSubAgentIDs: []`).
 * - Restricted solely to the `Agent Instance Setup` skill + the 3 setup-only actions.
 * - Reopening the same conversation in main Chat preserves this exact lock.
 */
export function BuildMyAgentsSetupCapabilityEnvelope(
    extraAllowedActionIds: ReadonlyArray<string> = [],
): AgentCapabilityEnvelope {
    const allowedActions = Array.from(
        new Set([
            ...MY_AGENTS_SETUP_ALLOWED_ACTION_IDS,
            ...extraAllowedActionIds.map((id) => id.trim()).filter(Boolean),
        ]),
    );
    const base = {
        AllowedActionIDs: allowedActions,
        AllowedSubAgentIDs: [] as string[],
        AllowedSkillIDs: [AGENT_INSTANCE_SETUP_SKILL_ID],
        RequiresApproval: true,
        AllowExternalSend: false,
        IsRunTainted: false,
        IsolationMode: 'CleanContext' as const,
        MatchedRuleIDs: ['5A4E9187-D9C6-4A43-B322-7B9F48E21C10'],
    };
    return {
        Version: CAPABILITY_ENVELOPE_VERSION,
        ...base,
        MatchedRuleSignatureHash: ComputeCapabilityEnvelopeSignatureHash(base),
        EnforcedReason:
            'My Agents Setup Helper lock: restricted strictly to own-agent setup read, draft-only proposals, and message simulation.',
    };
}

/**
 * Pure helper evaluating whether an M365 notification app secret is approaching expiration
 * so the Turnkey Admin Communications Setup screen surfaces an early warning banner.
 */
export function ComputeCredentialExpiryWarningDays(
    expiresAtIso: string | null | undefined,
    warnThresholdDays: number = 30,
    now: Date = new Date(),
): number | null {
    if (!expiresAtIso || !expiresAtIso.trim()) return null;
    const expMs = Date.parse(expiresAtIso);
    if (!Number.isFinite(expMs)) return null;
    const msPerDay = 86_400_000; // Milliseconds in one UTC day
    const daysRemaining = Math.ceil((expMs - now.getTime()) / msPerDay);
    return daysRemaining <= warnThresholdDays ? daysRemaining : null;
}

/**
 * Pure helper classifying an M365 Exchange RBAC test-send error to determine whether the UI
 * should present the expected 30-120 minute RBAC propagation retry state.
 */
export function IsExchangeRbacPropagationError(errorMessage: string | null | undefined): boolean {
    const lower = (errorMessage ?? '').toLowerCase();
    if (lower.includes('erroraccessdenied') || lower.includes('applicationaccesspolicy')) {
        return true;
    }
    const mentionsExchangeRbac =
        lower.includes('rbac') ||
        lower.includes('exchange') ||
        lower.includes('mailbox') ||
        lower.includes('graph');
    const mentionsDenied = lower.includes('access is denied') || lower.includes('403') || lower.includes('forbidden');
    return mentionsExchangeRbac && mentionsDenied;
}

/**
 * Safely parses a serialized `AgentSetupDraftProposal` JSON string (validating `Persisted === false`).
 */
export function TryParseAgentSetupDraftProposal(raw: unknown): AgentSetupDraftProposal | null {
    let obj: Record<string, unknown> | null = null;
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                obj = parsed as Record<string, unknown>;
            }
        } catch {
            return null;
        }
    } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        obj = raw as Record<string, unknown>;
    }
    if (!obj) return null;
    if (
        typeof obj['TargetAgentID'] !== 'string' ||
        typeof obj['TargetAgentName'] !== 'string' ||
        typeof obj['PlainEnglishSummary'] !== 'string' ||
        obj['Persisted'] !== false
    ) {
        return null;
    }
    const kind = obj['ProposalKind'];
    if (kind !== 'email_address' && kind !== 'rule_preset' && kind !== 'custom_rule') {
        return null;
    }
    return {
        TargetAgentID: obj['TargetAgentID'],
        TargetAgentName: obj['TargetAgentName'],
        ProposalKind: kind,
        PlainEnglishSummary: obj['PlainEnglishSummary'],
        ProposedEmailAddress: typeof obj['ProposedEmailAddress'] === 'string' ? obj['ProposedEmailAddress'] : null,
        ProposedPresetKey: typeof obj['ProposedPresetKey'] === 'string' ? obj['ProposedPresetKey'] : null,
        ProposedRuleName: typeof obj['ProposedRuleName'] === 'string' ? obj['ProposedRuleName'] : null,
        ProposedFilterJSON: typeof obj['ProposedFilterJSON'] === 'string' ? obj['ProposedFilterJSON'] : null,
        ProposedAllowedActionIDsJSON:
            typeof obj['ProposedAllowedActionIDsJSON'] === 'string' ? obj['ProposedAllowedActionIDsJSON'] : null,
        ProposedRequiresApproval:
            typeof obj['ProposedRequiresApproval'] === 'boolean' ? obj['ProposedRequiresApproval'] : undefined,
        ProposedAllowExternalSend:
            typeof obj['ProposedAllowExternalSend'] === 'boolean' ? obj['ProposedAllowExternalSend'] : undefined,
        Persisted: false,
    };
}

/** Application ID of the Communication app where org-wide agent inbox settings are stored. */
export const COMMUNICATION_APPLICATION_ID = '6B351216-A44E-4BBE-9461-FC70BE858506';

/** Setting name stored in `MJ: Application Settings` for org-wide agent inbox policies. */
export const AGENT_INBOX_ORG_POLICY_SETTING_NAME = 'AgentInbox.OrgPoliciesJSON';

/** Remote Operation keys for Turnkey Admin Communications Setup (C1, H5). */
export const COMMS_SETUP_GET_STATE_OP_KEY = 'CommsSetup.GetState';
export const COMMS_SETUP_SAVE_ORG_POLICIES_OP_KEY = 'CommsSetup.SaveOrgAgentPolicies';

/** Persisted org-wide Agent Inbox policy configuration (enforced by AgentChannelSafetyGuard). */
export interface AgentInboxOrgPolicyConfig {
    readonly DailySpendCapUSD: number | null;
    readonly PerSenderDailySpendCapUSD: number | null;
    readonly ColleagueDomains: ReadonlyArray<string>;
    readonly AllAgentInboxesPaused: boolean;
    readonly AgentEmailSubdomain?: string | null;
    readonly UpdatedAtIso?: string | null;
    readonly UpdatedByUserID?: string | null;
}

export const DEFAULT_AGENT_INBOX_ORG_POLICY: AgentInboxOrgPolicyConfig = Object.freeze({
    DailySpendCapUSD: 25,
    PerSenderDailySpendCapUSD: 5,
    ColleagueDomains: [],
    AllAgentInboxesPaused: false,
    AgentEmailSubdomain: null,
});

/** Credential expiry classification distinguishing expired vs expiring vs healthy vs unknown. */
export interface CredentialExpiryClassification {
    readonly State: 'expired' | 'expiring' | 'healthy' | 'unknown';
    readonly DaysRemaining: number | null;
}

export function ClassifyCredentialExpiry(
    expiresAtIso: string | null | undefined,
    warnThresholdDays: number = 30,
    now: Date = new Date(),
): CredentialExpiryClassification {
    if (!expiresAtIso || !expiresAtIso.trim()) {
        return { State: 'unknown', DaysRemaining: null };
    }
    const expMs = Date.parse(expiresAtIso);
    if (!Number.isFinite(expMs)) {
        return { State: 'unknown', DaysRemaining: null };
    }
    const msPerDay = 86_400_000; // Milliseconds in one UTC day
    const daysRemaining = Math.ceil((expMs - now.getTime()) / msPerDay);
    if (daysRemaining <= 0) {
        return { State: 'expired', DaysRemaining: daysRemaining };
    }
    if (daysRemaining <= warnThresholdDays) {
        return { State: 'expiring', DaysRemaining: daysRemaining };
    }
    return { State: 'healthy', DaysRemaining: daysRemaining };
}

/** Parses and sanitizes persisted `AgentInbox.OrgPoliciesJSON`. */
export function ParseAgentInboxOrgPolicyConfig(raw: string | null | undefined): AgentInboxOrgPolicyConfig {
    if (!raw || !raw.trim()) {
        return { ...DEFAULT_AGENT_INBOX_ORG_POLICY, ColleagueDomains: [] };
    }
    try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { ...DEFAULT_AGENT_INBOX_ORG_POLICY, ColleagueDomains: [] };
        }
        const daily = typeof parsed['DailySpendCapUSD'] === 'number' && Number.isFinite(parsed['DailySpendCapUSD']) && parsed['DailySpendCapUSD'] >= 0
            ? parsed['DailySpendCapUSD']
            : DEFAULT_AGENT_INBOX_ORG_POLICY.DailySpendCapUSD;
        const perSender = typeof parsed['PerSenderDailySpendCapUSD'] === 'number' && Number.isFinite(parsed['PerSenderDailySpendCapUSD']) && parsed['PerSenderDailySpendCapUSD'] >= 0
            ? parsed['PerSenderDailySpendCapUSD']
            : DEFAULT_AGENT_INBOX_ORG_POLICY.PerSenderDailySpendCapUSD;
        const rawDomains = Array.isArray(parsed['ColleagueDomains']) ? parsed['ColleagueDomains'] : [];
        const domains = Array.from(
            new Set(
                rawDomains
                    .filter((d): d is string => typeof d === 'string')
                    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
                    .filter((d) => d.length > 0 && d.includes('.')),
            ),
        );
        const paused = parsed['AllAgentInboxesPaused'] === true;
        const subdomain =
            typeof parsed['AgentEmailSubdomain'] === 'string' && parsed['AgentEmailSubdomain'].trim().length > 0
                ? parsed['AgentEmailSubdomain'].trim().toLowerCase()
                : null;
        return {
            DailySpendCapUSD: daily,
            PerSenderDailySpendCapUSD: perSender,
            ColleagueDomains: domains,
            AllAgentInboxesPaused: paused,
            AgentEmailSubdomain: subdomain,
            UpdatedAtIso: typeof parsed['UpdatedAtIso'] === 'string' ? parsed['UpdatedAtIso'] : null,
            UpdatedByUserID: typeof parsed['UpdatedByUserID'] === 'string' ? parsed['UpdatedByUserID'] : null,
        };
    } catch {
        return { ...DEFAULT_AGENT_INBOX_ORG_POLICY, ColleagueDomains: [] };
    }
}

export interface CommsSetupProviderSnapshot {
    readonly Name: string;
    readonly Status: string;
    readonly SupportsSending: boolean;
    readonly SupportsReceiving: boolean;
}

export interface CommsSetupGetStateOutput {
    readonly Success: boolean;
    readonly OrgPolicies: AgentInboxOrgPolicyConfig;
    readonly Providers: ReadonlyArray<CommsSetupProviderSnapshot>;
    readonly ActiveSenderCount: number;
    readonly ErrorMessage?: string | null;
}

export interface CommsSetupSaveOrgPoliciesInput {
    readonly DailySpendCapUSD: number | null;
    readonly PerSenderDailySpendCapUSD: number | null;
    readonly ColleagueDomains: ReadonlyArray<string>;
    readonly AllAgentInboxesPaused: boolean;
    readonly AgentEmailSubdomain?: string | null;
}

export interface CommsSetupSaveOrgPoliciesOutput {
    readonly Success: boolean;
    readonly OrgPolicies?: AgentInboxOrgPolicyConfig | null;
    readonly ErrorMessage?: string | null;
}
