/**
 * @fileoverview Pure framework-agnostic L0 helpers for Agent Inboxes UI & Simple My Agents:
 * - Reserved-name blocklist & local-part syntax validation for agent email addresses
 * - Non-enumerating email address suggestion generator
 * - Starter owner-only channel policy rule presets (backed by allowlisted CompositeFilter JSON)
 * - Plain-English summary generator for `MJ: AI Agent Channel Policy Rules`
 * - Safe provenance & quarantine parser for `MJ: Inbox Messages` (`RuleEvaluationJSON`, `SanitizerSummaryJSON`)
 *
 * @module @memberjunction/ai-core-plus
 */
import type { ChannelPolicyRuleDefinition } from './agent-capability-envelope';

/**
 * Reserved email local-parts blocked for personal/org agent addresses to prevent spoofing
 * RFC 2142 role accounts, system notifications, and organization-wide distribution aliases.
 */
export const RESERVED_AGENT_EMAIL_LOCAL_PARTS: ReadonlySet<string> = new Set([
    'postmaster',
    'abuse',
    'admin',
    'administrator',
    'root',
    'hostmaster',
    'webmaster',
    'security',
    'support',
    'help',
    'helpdesk',
    'noreply',
    'no-reply',
    'donotreply',
    'do-not-reply',
    'mailer-daemon',
    'daemon',
    'notifications',
    'notification',
    'alerts',
    'alert',
    'system',
    'sysadmin',
    'billing',
    'sales',
    'info',
    'contact',
    'legal',
    'privacy',
    'compliance',
    'all',
    'everyone',
    'staff',
    'team',
    'office',
    'hr',
    'it',
]);

const MAX_EMAIL_LOCAL_PART_LENGTH = 64; // RFC 5321 maximum email local-part length
const MIN_EMAIL_LOCAL_PART_LENGTH = 2; // prevent 1-char squatted agent handles
const VALID_LOCAL_PART_REGEX = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

export interface AgentEmailLocalPartValidationResult {
    readonly Valid: boolean;
    readonly NormalizedLocalPart: string;
    readonly Reason?: 'invalid' | 'reserved';
    readonly Message?: string;
}

/**
 * Validates and normalizes an email local-part for an agent address.
 * Blocks RFC 2142 role accounts and reserved system names.
 */
export function ValidateAgentEmailLocalPart(rawLocalPart: string | null | undefined): AgentEmailLocalPartValidationResult {
    const cleaned = (rawLocalPart ?? '').trim().toLowerCase();
    if (!cleaned || cleaned.length < MIN_EMAIL_LOCAL_PART_LENGTH || cleaned.length > MAX_EMAIL_LOCAL_PART_LENGTH) {
        return {
            Valid: false,
            NormalizedLocalPart: cleaned,
            Reason: 'invalid',
            Message: `Email name must be between ${MIN_EMAIL_LOCAL_PART_LENGTH} and ${MAX_EMAIL_LOCAL_PART_LENGTH} characters.`,
        };
    }
    if (cleaned.includes('..') || !VALID_LOCAL_PART_REGEX.test(cleaned)) {
        return {
            Valid: false,
            NormalizedLocalPart: cleaned,
            Reason: 'invalid',
            Message: 'Use lowercase letters, numbers, dots, hyphens, or underscores (no spaces or consecutive dots).',
        };
    }
    if (RESERVED_AGENT_EMAIL_LOCAL_PARTS.has(cleaned)) {
        return {
            Valid: false,
            NormalizedLocalPart: cleaned,
            Reason: 'reserved',
            Message: `'${cleaned}' is a reserved system address. Choose a different name for your agent.`,
        };
    }
    return {
        Valid: true,
        NormalizedLocalPart: cleaned,
    };
}

function slugifyHandleSegment(raw: string | null | undefined): string {
    return (raw ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24);
}

/**
 * Builds deterministic, non-enumerating alternative email address suggestions when a chosen
 * local-part is taken or reserved (e.g. `pepper-alex@agents.example.org`).
 */
export function BuildAgentEmailSuggestions(
    baseLocalPart: string,
    ownerDisplayName: string | null | undefined,
    domain: string
): string[] {
    const cleanDomain = domain.trim().toLowerCase().replace(/^@+/, '');
    if (!cleanDomain) {
        return [];
    }
    const base = slugifyHandleSegment(baseLocalPart) || 'assistant';
    const ownerFirst = slugifyHandleSegment((ownerDisplayName ?? '').split(/\s+/)[0]);
    const candidates: string[] = [];
    const pushIfValid = (local: string): void => {
        const trimmed = local.slice(0, MAX_EMAIL_LOCAL_PART_LENGTH).replace(/[-_.]+$/, '');
        const check = ValidateAgentEmailLocalPart(trimmed);
        if (check.Valid) {
            const addr = `${check.NormalizedLocalPart}@${cleanDomain}`;
            if (!candidates.includes(addr)) {
                candidates.push(addr);
            }
        }
    };

    if (ownerFirst && ownerFirst !== base) {
        pushIfValid(`${base}-${ownerFirst}`);
    }
    pushIfValid(`${base}-assistant`);
    pushIfValid(`${base}-ai`);
    pushIfValid(`${base}-desk`);
    return candidates.slice(0, 3);
}

/** Canonical MJ Action UUID for Get My Calendar Events and Availability (supports Operation='GetFreeBusy'). */
export const ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID = 'B6F29E01-4C11-4E8A-9B01-1A2B3C4D5E00';

export type AgentChannelPresetKey =
    | 'owner-private-tasks'
    | 'owner-draft-review'
    | 'owner-triage-only'
    | 'colleague-free-busy'
    | 'external-polite-decline';

export interface AgentChannelRulePresetDefinition {
    readonly PresetKey: AgentChannelPresetKey;
    readonly Title: string;
    readonly Subtitle: string;
    readonly AudienceLabel: string;
    readonly AllowedSummary: string;
    readonly FilterJSON: string;
    readonly AllowedActionIDsJSON: string | null;
    readonly BoundActionParamsJSON?: string | null;
    readonly PoliteDeclineEnabled?: boolean;
    readonly RequiresApproval: boolean;
    readonly AllowExternalSend: boolean;
    readonly IsolationMode: 'HomeThread' | 'CleanContext';
    readonly MaxAgentTurnsPerThread: number;
    readonly MaxRepliesPerThreadPerHour: number;
    readonly DefaultDailySpendCapUSD: number;
}

/**
 * Ready-made starter rules for Slice 1E's Simple My Agents page.
 * All launch presets default to 0 auto-sent external replies (`AllowExternalSend: false`,
 * `RequiresApproval: true`) so the owner always reviews external sends.
 */
export const AGENT_CHANNEL_RULE_PRESETS: ReadonlyArray<AgentChannelRulePresetDefinition> = [
    {
        PresetKey: 'owner-private-tasks',
        Title: 'Only me — simple tasks',
        Subtitle: 'When I email this agent alone (no other recipients or forwarded text)',
        AudienceLabel: 'You only',
        AllowedSummary: 'Runs the skills and actions allowed on this rule and drafts external replies for your approval — never sends automatically.',
        FilterJSON: JSON.stringify({
            logic: 'and',
            filters: [
                { field: 'Sender.IsOwner', operator: 'eq', value: true },
                { field: 'Sender.IsAuthenticated', operator: 'eq', value: true },
                { field: 'Thread.IsOwnerAndAgentOnly', operator: 'eq', value: true },
                { field: 'Message.HasQuotedOrForwardedText', operator: 'eq', value: false },
            ],
        }),
        AllowedActionIDsJSON: null,
        RequiresApproval: true,
        AllowExternalSend: false,
        IsolationMode: 'HomeThread',
        MaxAgentTurnsPerThread: 5,
        MaxRepliesPerThreadPerHour: 10,
        DefaultDailySpendCapUSD: 5.0,
    },
    {
        PresetKey: 'owner-draft-review',
        Title: 'Only me — draft & review on shared threads',
        Subtitle: 'When I copy this agent on threads with others or forward mail',
        AudienceLabel: 'You only (shared/forwarded threads)',
        AllowedSummary: 'Reads and triages shared or forwarded threads and drafts a reply for your approval — zero direct actions or auto-sends.',
        FilterJSON: JSON.stringify({
            logic: 'and',
            filters: [
                { field: 'Sender.IsOwner', operator: 'eq', value: true },
                { field: 'Sender.IsAuthenticated', operator: 'eq', value: true },
                {
                    logic: 'or',
                    filters: [
                        { field: 'Thread.IsOwnerAndAgentOnly', operator: 'eq', value: false },
                        { field: 'Message.HasQuotedOrForwardedText', operator: 'eq', value: true },
                    ],
                },
            ],
        }),
        AllowedActionIDsJSON: '[]',
        RequiresApproval: true,
        AllowExternalSend: false,
        IsolationMode: 'CleanContext',
        MaxAgentTurnsPerThread: 3,
        MaxRepliesPerThreadPerHour: 5,
        DefaultDailySpendCapUSD: 3.0,
    },
    {
        PresetKey: 'owner-triage-only',
        Title: 'Only me — read & organize only',
        Subtitle: 'Store and categorize mail you send or copy without running actions',
        AudienceLabel: 'You only (read-only)',
        AllowedSummary: 'Stores messages in the agent inbox and organizes them for your review with zero actions enabled.',
        FilterJSON: JSON.stringify({
            logic: 'and',
            filters: [
                { field: 'Sender.IsOwner', operator: 'eq', value: true },
                { field: 'Sender.IsAuthenticated', operator: 'eq', value: true },
            ],
        }),
        AllowedActionIDsJSON: '[]',
        RequiresApproval: true,
        AllowExternalSend: false,
        IsolationMode: 'CleanContext',
        MaxAgentTurnsPerThread: 1,
        MaxRepliesPerThreadPerHour: 5,
        DefaultDailySpendCapUSD: 1.0,
    },
    {
        PresetKey: 'colleague-free-busy',
        Title: "Colleagues — check when I'm free",
        Subtitle: 'Authenticated colleagues on your configured org domains can ask for free/busy slots only',
        AudienceLabel: 'Colleagues (configured domains)',
        AllowedSummary: 'Checks calendar free/busy availability ONLY (event titles, descriptions, and attendees are locked off by bound parameters) in Clean Context — drafts replies for approval.',
        FilterJSON: JSON.stringify({
            logic: 'and',
            filters: [
                { field: 'Sender.IsColleague', operator: 'eq', value: true },
                { field: 'Sender.IsAuthenticated', operator: 'eq', value: true },
                { field: 'Message.HasQuotedOrForwardedText', operator: 'eq', value: false },
            ],
        }),
        AllowedActionIDsJSON: JSON.stringify([ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID]),
        BoundActionParamsJSON: JSON.stringify({
            [ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID]: {
                Operation: 'GetFreeBusy',
            },
        }),
        RequiresApproval: true,
        AllowExternalSend: false,
        IsolationMode: 'CleanContext',
        MaxAgentTurnsPerThread: 2,
        MaxRepliesPerThreadPerHour: 4,
        DefaultDailySpendCapUSD: 2.0,
    },
    {
        PresetKey: 'external-polite-decline',
        Title: 'External senders — polite decline (1/day)',
        Subtitle: 'Authenticated external senders receive a fixed non-leaking decline at most once per 24h',
        AudienceLabel: 'External senders (zero tools)',
        AllowedSummary: 'Zero tools and zero model-written replies. Sends a fixed RFC 3834 template at most once per day to DKIM-verified senders; never replies to newsletters or bounces.',
        FilterJSON: JSON.stringify({
            logic: 'and',
            filters: [
                { field: 'Sender.TrustLevel', operator: 'eq', value: 'external' },
                { field: 'Sender.IsAuthenticated', operator: 'eq', value: true },
            ],
        }),
        AllowedActionIDsJSON: '[]',
        BoundActionParamsJSON: null,
        PoliteDeclineEnabled: true,
        RequiresApproval: true,
        AllowExternalSend: false,
        IsolationMode: 'CleanContext',
        MaxAgentTurnsPerThread: 1,
        MaxRepliesPerThreadPerHour: 1,
        DefaultDailySpendCapUSD: 0.25,
    },
];

export type AgentAudienceSummaryKind = 'None' | 'OwnerOnly' | 'OwnerAndColleagues' | 'Open';

export interface PlainEnglishChannelRulesSummary {
    readonly AudienceKind: AgentAudienceSummaryKind;
    readonly AudienceHeadline: string;
    readonly AudienceDetail: string;
    readonly Sentences: string[];
    readonly ActiveRuleCount: number;
}

/**
 * Formats active `MJ: AI Agent Channel Policy Rules` into plain-English sentences for the
 * Simple My Agents page (answering "Who can ask it to do things?" and "What can it do for them?").
 */
export function FormatChannelPolicyRulesToPlainEnglish(
    rules: ReadonlyArray<
        Pick<
            ChannelPolicyRuleDefinition,
            | 'Name'
            | 'IsActive'
            | 'FilterJSON'
            | 'AllowedActionIDsJSON'
            | 'RequiresApproval'
            | 'AllowExternalSend'
            | 'IsolationMode'
        > & { PresetKey?: string | null }
    >,
    agentName: string
): PlainEnglishChannelRulesSummary {
    const displayName = (agentName ?? '').trim() || 'This agent';
    const active = rules.filter((r) => r.IsActive);
    if (active.length === 0) {
        return {
            AudienceKind: 'None',
            AudienceHeadline: 'No one yet',
            AudienceDetail: `${displayName} stores inbound mail in its inbox but takes no actions until you turn on a rule.`,
            Sentences: [
                `${displayName} currently has no active channel rules — inbound messages are stored safely with zero actions permitted.`,
            ],
            ActiveRuleCount: 0,
        };
    }

    interface RawFilterNode {
        logic?: string;
        field?: string;
        operator?: string;
        value?: unknown;
        filters?: RawFilterNode[];
    }
    const collectLeafPredicates = (
        node: RawFilterNode | null | undefined,
        requireAllBranch: boolean,
    ): Array<{ field: string; operator: string; value: unknown; enforced: boolean }> => {
        if (!node || typeof node !== 'object') return [];
        if (typeof node.field === 'string' && typeof node.operator === 'string') {
            return [
                {
                    field: node.field.trim().toLowerCase(),
                    operator: node.operator.trim().toLowerCase(),
                    value: node.value,
                    enforced: requireAllBranch,
                },
            ];
        }
        if (Array.isArray(node.filters)) {
            const isAnd = (node.logic ?? 'and').toLowerCase() === 'and';
            const out: Array<{ field: string; operator: string; value: unknown; enforced: boolean }> = [];
            for (const child of node.filters) {
                out.push(...collectLeafPredicates(child, requireAllBranch && isAnd));
            }
            return out;
        }
        return [];
    };

    let allowsColleagues = false;
    let allowsExternal = false;
    const sentences: string[] = [];

    for (const rule of active) {
        let parsedFilter: RawFilterNode | null = null;
        try {
            const raw: unknown = JSON.parse(rule.FilterJSON ?? '');
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                parsedFilter = raw as RawFilterNode;
            }
        } catch {
            parsedFilter = null;
        }
        const leaves = collectLeafPredicates(parsedFilter, true);
        const enforcedOwnerOnly = leaves.some(
            (l) => l.enforced && l.field === 'sender.isowner' && l.operator === 'eq' && l.value === true,
        );
        const mentionsColleague = leaves.some(
            (l) => l.field === 'sender.iscolleague' && l.operator === 'eq' && l.value === true,
        );
        const mentionsExternal = leaves.some(
            (l) =>
                l.field === 'sender.trustlevel' &&
                typeof l.value === 'string' &&
                l.value.toLowerCase().includes('external'),
        );

        if (mentionsExternal) {
            allowsExternal = true;
        } else if (enforcedOwnerOnly) {
            // Strictly owner-only rule
        } else if (mentionsColleague) {
            allowsColleagues = true;
        } else {
            // Rule does not enforce Sender.IsOwner == true or Sender.IsColleague == true -> open audience
            allowsExternal = true;
        }

        const preset = rule.PresetKey
            ? AGENT_CHANNEL_RULE_PRESETS.find((p) => p.PresetKey === rule.PresetKey)
            : undefined;
        if (preset) {
            sentences.push(`${preset.Subtitle}, ${displayName} ${preset.AllowedSummary.charAt(0).toLowerCase()}${preset.AllowedSummary.slice(1)}`);
            continue;
        }

        let actionCount: number | null = null;
        if (rule.AllowedActionIDsJSON) {
            try {
                const parsed = JSON.parse(rule.AllowedActionIDsJSON) as unknown;
                if (Array.isArray(parsed)) {
                    actionCount = parsed.length;
                }
            } catch {
                actionCount = 0;
            }
        }
        const approvalClause = rule.AllowExternalSend && !rule.RequiresApproval
            ? 'and can send replies directly'
            : 'and always drafts external replies for your approval';
        const scopeClause =
            actionCount === 0
                ? 'reads and triages with zero direct actions'
                : actionCount === null
                  ? `can run allowed actions ${approvalClause}`
                  : `can run up to ${actionCount} approved action${actionCount === 1 ? '' : 's'} ${approvalClause}`;
        sentences.push(`Rule "${rule.Name}": ${displayName} ${scopeClause}.`);
    }

    const audienceKind: AgentAudienceSummaryKind = allowsExternal
        ? 'Open'
        : allowsColleagues
          ? 'OwnerAndColleagues'
          : 'OwnerOnly';
    const audienceHeadline =
        audienceKind === 'Open'
            ? 'You, colleagues, and approved external senders'
            : audienceKind === 'OwnerAndColleagues'
              ? 'You and your colleagues'
              : 'You only';
    const audienceDetail =
        audienceKind === 'OwnerOnly'
            ? `Only authenticated messages from you can trigger ${displayName}. Mail from anyone else is stored and held out of ${displayName}'s context.`
            : audienceKind === 'OwnerAndColleagues'
              ? `Authenticated messages from you or your colleagues match your rules. External mail stays isolated.`
              : `Custom rules govern who can trigger ${displayName}; unmatched senders get zero actions.`;

    return {
        AudienceKind: audienceKind,
        AudienceHeadline: audienceHeadline,
        AudienceDetail: audienceDetail,
        Sentences: sentences,
        ActiveRuleCount: active.length,
    };
}

export interface ParsedMessageProvenanceBadge {
    readonly IsHeldOrQuarantined: boolean;
    readonly TrustState: string | null;
    readonly SanitizerStatus: string | null;
    readonly SanitizerReasonSummary: string | null;
    readonly MatchedRuleNames: string[];
    readonly RequiresApproval: boolean | null;
    readonly IsolationMode: string | null;
    readonly AgentHandledAt: string | null;
}

/**
 * Safely parses `MJ: Inbox Messages` provenance & sanitizer columns for UI badges.
 * Never throws on missing or malformed JSON.
 */
export function ParseMessageProvenanceForUI(message: {
    TrustState?: string | null;
    SanitizerStatus?: string | null;
    SanitizerSummaryJSON?: string | null;
    AgentHandledAt?: string | null;
    RuleEvaluationJSON?: string | null;
}): ParsedMessageProvenanceBadge {
    const trustState = (message.TrustState ?? '').trim() || null;
    const sanitizerStatus = (message.SanitizerStatus ?? '').trim() || null;
    const isHeldOrQuarantined =
        sanitizerStatus === 'Held' ||
        sanitizerStatus === 'Flagged' ||
        trustState === 'Quarantined';

    let sanitizerReasonSummary: string | null = null;
    if (message.SanitizerSummaryJSON && message.SanitizerSummaryJSON.trim()) {
        try {
            const parsed = JSON.parse(message.SanitizerSummaryJSON) as Record<string, unknown>;
            const reasons: string[] = [];
            if (Array.isArray(parsed['Reasons'])) {
                for (const r of parsed['Reasons']) {
                    if (typeof r === 'string' && r.trim()) reasons.push(r.trim());
                }
            }
            if (Array.isArray(parsed['Findings'])) {
                for (const f of parsed['Findings']) {
                    if (typeof f === 'string' && f.trim()) reasons.push(f.trim());
                }
            }
            if (typeof parsed['Summary'] === 'string' && parsed['Summary'].trim()) {
                reasons.unshift(parsed['Summary'].trim());
            }
            if (reasons.length > 0) {
                sanitizerReasonSummary = reasons.slice(0, 3).join(' · ');
            }
        } catch {
            sanitizerReasonSummary = null;
        }
    }

    const matchedRuleNames: string[] = [];
    let requiresApproval: boolean | null = null;
    let isolationMode: string | null = null;
    if (message.RuleEvaluationJSON && message.RuleEvaluationJSON.trim()) {
        try {
            const parsed = JSON.parse(message.RuleEvaluationJSON) as Record<string, unknown>;
            if (Array.isArray(parsed['MatchedRuleNames'])) {
                for (const n of parsed['MatchedRuleNames']) {
                    if (typeof n === 'string' && n.trim()) matchedRuleNames.push(n.trim());
                }
            } else if (Array.isArray(parsed['MatchedRules'])) {
                for (const item of parsed['MatchedRules']) {
                    if (typeof item === 'string' && item.trim()) {
                        matchedRuleNames.push(item.trim());
                    } else if (item && typeof item === 'object' && typeof (item as Record<string, unknown>)['Name'] === 'string') {
                        matchedRuleNames.push(String((item as Record<string, unknown>)['Name']).trim());
                    }
                }
            }
            if (typeof parsed['RequiresApproval'] === 'boolean') {
                requiresApproval = parsed['RequiresApproval'];
            }
            if (typeof parsed['IsolationMode'] === 'string' && parsed['IsolationMode'].trim()) {
                isolationMode = parsed['IsolationMode'].trim();
            }
        } catch {
            // Malformed JSON ignored safely in UI display
        }
    }

    return {
        IsHeldOrQuarantined: isHeldOrQuarantined,
        TrustState: trustState,
        SanitizerStatus: sanitizerStatus,
        SanitizerReasonSummary: sanitizerReasonSummary,
        MatchedRuleNames: matchedRuleNames,
        RequiresApproval: requiresApproval,
        IsolationMode: isolationMode,
        AgentHandledAt: (message.AgentHandledAt ?? '').trim() || null,
    };
}
