/**
 * @fileoverview Framework-agnostic helpers for Colleague domain classification,
 * visual CompositeFilterDescriptor rule building, and live Sample-Message Policy Simulation.
 *
 * Zero hardcoded organization domains — ColleagueDomains defaults to [] and is always supplied
 * from persisted org policy configuration (AgentInbox.OrgPoliciesJSON).
 *
 * @module @memberjunction/ai-core-plus
 */

import {
    IsCompositeFilter,
    IsSimpleFilter,
    type CompositeFilterDescriptor,
    type FilterDescriptor,
    type FilterNode,
    type FilterOperator,
} from '@memberjunction/core';
import {
    EvaluateChannelPolicyRules,
    ValidateChannelPolicyRuleFilter,
    type AgentCapabilityEnvelope,
    type ChannelPolicyEvaluationContext,
    type ChannelPolicyRuleDefinition,
    type ChannelSenderTrustLevel,
} from './agent-capability-envelope';
import type { BoundActionParams } from './agent-types';
import { ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID } from './agent-inbox-ui-helpers';

export type ChannelRuleFilterFieldType = 'boolean' | 'enum' | 'string';

export interface ChannelRuleFilterFieldSpec {
    readonly Field: string;
    readonly Label: string;
    readonly ValueType: ChannelRuleFilterFieldType;
    readonly AllowedOperators: ReadonlyArray<FilterOperator>;
    readonly EnumOptions?: ReadonlyArray<string>;
    readonly DefaultValue: string | boolean;
    readonly Placeholder?: string;
}

/**
 * UI field catalog strictly bounded to server-computed allowlisted fields
 * (ALLOWED_CHANNEL_POLICY_FILTER_FIELDS in agent-capability-envelope.ts).
 */
export const CHANNEL_RULE_FILTER_FIELD_SPECS: ReadonlyArray<ChannelRuleFilterFieldSpec> = [
    {
        Field: 'Sender.TrustLevel',
        Label: 'Sender trust level',
        ValueType: 'enum',
        AllowedOperators: ['eq', 'neq', 'in'],
        EnumOptions: ['owner', 'colleague', 'known_contact', 'external', 'untrusted'],
        DefaultValue: 'colleague',
    },
    {
        Field: 'Sender.IsOwner',
        Label: 'Sender is the owner',
        ValueType: 'boolean',
        AllowedOperators: ['eq', 'neq'],
        DefaultValue: true,
    },
    {
        Field: 'Sender.IsColleague',
        Label: 'Sender is a configured colleague',
        ValueType: 'boolean',
        AllowedOperators: ['eq', 'neq'],
        DefaultValue: true,
    },
    {
        Field: 'Sender.IsAuthenticated',
        Label: 'Sender passed DKIM/SPF auth',
        ValueType: 'boolean',
        AllowedOperators: ['eq', 'neq'],
        DefaultValue: true,
    },
    {
        Field: 'Sender.Domain',
        Label: 'Sender domain',
        ValueType: 'string',
        AllowedOperators: ['eq', 'neq', 'endswith', 'in'],
        DefaultValue: '',
        Placeholder: 'example.org',
    },
    {
        Field: 'Sender.Address',
        Label: 'Sender email address',
        ValueType: 'string',
        AllowedOperators: ['eq', 'neq', 'in'],
        DefaultValue: '',
        Placeholder: 'colleague@example.org',
    },
    {
        Field: 'Thread.IsOwnerAndAgentOnly',
        Label: 'Thread is only owner + agent',
        ValueType: 'boolean',
        AllowedOperators: ['eq', 'neq'],
        DefaultValue: true,
    },
    {
        Field: 'Thread.HasExternalParticipants',
        Label: 'Thread has external participants',
        ValueType: 'boolean',
        AllowedOperators: ['eq', 'neq'],
        DefaultValue: false,
    },
    {
        Field: 'Thread.Channel',
        Label: 'Communication channel',
        ValueType: 'enum',
        AllowedOperators: ['eq', 'neq'],
        EnumOptions: ['Email', 'SMS'],
        DefaultValue: 'Email',
    },
    {
        Field: 'Message.HasQuotedOrForwardedText',
        Label: 'Message has quoted or forwarded text',
        ValueType: 'boolean',
        AllowedOperators: ['eq', 'neq'],
        DefaultValue: false,
    },
    {
        Field: 'Message.HasAttachments',
        Label: 'Message has attachments',
        ValueType: 'boolean',
        AllowedOperators: ['eq', 'neq'],
        DefaultValue: false,
    },
];

export interface ChannelRuleFilterConditionRow {
    readonly RowID: string;
    readonly Field: string;
    readonly Operator: FilterOperator;
    readonly Value: string | boolean;
}

export interface BuiltCompositeFilterResult {
    readonly Valid: boolean;
    readonly Filter: CompositeFilterDescriptor | null;
    readonly FilterJSON: string;
    readonly Errors: string[];
}

export interface ParsedCompositeFilterRows {
    readonly Logic: 'and' | 'or';
    readonly Rows: ChannelRuleFilterConditionRow[];
    readonly IsComplexNested: boolean;
}

/**
 * Extracts a normalized lowercase domain from an email address (or empty string if invalid).
 */
export function ExtractNormalizedEmailDomain(rawEmail: string | null | undefined): string {
    const trimmed = (rawEmail ?? '').trim().toLowerCase();
    const angleMatch = trimmed.match(/<([^<>\s]+@[^<>\s]+)>/);
    const addr = (angleMatch ? angleMatch[1] : trimmed).trim();
    const atIdx = addr.lastIndexOf('@');
    if (atIdx <= 0 || atIdx === addr.length - 1) return '';
    return addr.slice(atIdx + 1).replace(/^\.+|\.+$/g, '');
}

/**
 * Returns true strictly when `senderEmail` belongs to an exact domain in `colleagueDomains`.
 * Always returns false when `colleagueDomains` is empty (fail-closed, zero hardcoded domains).
 */
export function IsColleagueSenderDomain(
    senderEmail: string | null | undefined,
    colleagueDomains: ReadonlyArray<string> | null | undefined,
): boolean {
    if (!Array.isArray(colleagueDomains) || colleagueDomains.length === 0) {
        return false;
    }
    const senderDomain = ExtractNormalizedEmailDomain(senderEmail);
    if (!senderDomain) return false;
    for (const candidate of colleagueDomains) {
        const norm = (candidate ?? '').trim().toLowerCase().replace(/^@+/, '');
        if (norm && norm === senderDomain) {
            return true;
        }
    }
    return false;
}

function coerceConditionValue(spec: ChannelRuleFilterFieldSpec, op: FilterOperator, raw: string | boolean): unknown {
    if (spec.ValueType === 'boolean') {
        if (typeof raw === 'boolean') return raw;
        return String(raw).trim().toLowerCase() === 'true';
    }
    if (op === 'in') {
        return String(raw ?? '')
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean);
    }
    return String(raw ?? '').trim();
}

/**
 * Builds and strictly validates a `CompositeFilterDescriptor` from visual condition rows.
 * Rejects empty lists, unknown fields, and invalid operators before save.
 */
export function BuildCompositeFilterFromRows(
    logic: 'and' | 'or',
    rows: ReadonlyArray<ChannelRuleFilterConditionRow>,
): BuiltCompositeFilterResult {
    const errors: string[] = [];
    if (!rows || rows.length === 0) {
        return {
            Valid: false,
            Filter: null,
            FilterJSON: '',
            Errors: ['Add at least one filter condition before saving.'],
        };
    }

    const filters: FilterDescriptor[] = [];
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const spec = CHANNEL_RULE_FILTER_FIELD_SPECS.find((s) => s.Field === row.Field);
        if (!spec) {
            errors.push(`Condition #${i + 1} uses an unsupported field "${row.Field}".`);
            continue;
        }
        if (!spec.AllowedOperators.includes(row.Operator)) {
            errors.push(`Condition #${i + 1} operator "${row.Operator}" is not allowed for ${spec.Label}.`);
            continue;
        }
        const coerced = coerceConditionValue(spec, row.Operator, row.Value);
        if (spec.ValueType !== 'boolean') {
            if (Array.isArray(coerced) && coerced.length === 0) {
                errors.push(`Condition #${i + 1} (${spec.Label}) requires at least one value.`);
                continue;
            }
            if (typeof coerced === 'string' && coerced.length === 0) {
                errors.push(`Condition #${i + 1} (${spec.Label}) requires a non-empty value.`);
                continue;
            }
        }
        filters.push({
            field: spec.Field,
            operator: row.Operator,
            value: coerced,
        });
    }

    if (errors.length > 0 || filters.length === 0) {
        return { Valid: false, Filter: null, FilterJSON: '', Errors: errors };
    }

    const composite: CompositeFilterDescriptor = {
        logic,
        filters,
    };
    const filterJson = JSON.stringify(composite);
    const schemaCheck = ValidateChannelPolicyRuleFilter(filterJson);
    if (!schemaCheck.Valid) {
        return {
            Valid: false,
            Filter: null,
            FilterJSON: '',
            Errors: [...schemaCheck.Errors],
        };
    }
    return {
        Valid: true,
        Filter: composite,
        FilterJSON: filterJson,
        Errors: [],
    };
}

/**
 * Parses a flat CompositeFilterDescriptor JSON back into visual condition rows.
 */
export function ParseCompositeFilterToRows(filterJson: string | null | undefined): ParsedCompositeFilterRows {
    if (!filterJson || !filterJson.trim()) {
        return { Logic: 'and', Rows: [], IsComplexNested: false };
    }
    try {
        const parsed = JSON.parse(filterJson) as FilterNode;
        if (IsSimpleFilter(parsed)) {
            return {
                Logic: 'and',
                Rows: [
                    {
                        RowID: 'row-1',
                        Field: parsed.field,
                        Operator: parsed.operator,
                        Value: Array.isArray(parsed.value)
                            ? parsed.value.map(String).join(', ')
                            : typeof parsed.value === 'boolean'
                              ? parsed.value
                              : String(parsed.value ?? ''),
                    },
                ],
                IsComplexNested: false,
            };
        }
        if (IsCompositeFilter(parsed)) {
            const rows: ChannelRuleFilterConditionRow[] = [];
            let hasNested = false;
            parsed.filters.forEach((node, idx) => {
                if (IsSimpleFilter(node)) {
                    rows.push({
                        RowID: `row-${idx + 1}`,
                        Field: node.field,
                        Operator: node.operator,
                        Value: Array.isArray(node.value)
                            ? node.value.map(String).join(', ')
                            : typeof node.value === 'boolean'
                              ? node.value
                              : String(node.value ?? ''),
                    });
                } else {
                    hasNested = true;
                }
            });
            return {
                Logic: parsed.logic === 'or' ? 'or' : 'and',
                Rows: rows,
                IsComplexNested: hasNested,
            };
        }
    } catch {
        // Malformed JSON falls back to empty builder
    }
    return { Logic: 'and', Rows: [], IsComplexNested: false };
}

/**
 * Builds BoundActionParams JSON locking Get My Calendar Events and Availability strictly to GetFreeBusy.
 */
export function BuildColleagueFreeBusyBoundParamsJSON(): string {
    const bound: BoundActionParams = {
        [ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID]: {
            Operation: 'GetFreeBusy',
        },
    };
    return JSON.stringify(bound);
}

export interface SampleChannelMessageInput {
    readonly SenderEmail: string;
    readonly Channel: 'Email' | 'SMS';
    readonly SenderAuthVerified: boolean;
    readonly IsOwnerAndAgentOnly: boolean;
    readonly HasExternalParticipants: boolean;
    readonly HasQuotedOrForwardedText: boolean;
    readonly HasAttachments: boolean;
    readonly Subject?: string;
    readonly UnmatchedExternalMode?: 'None' | 'PoliteDecline';
}

export interface ChannelPolicySimulationPreview {
    readonly EvaluationContext: ChannelPolicyEvaluationContext;
    readonly MatchedRuleIDs: ReadonlyArray<string>;
    readonly MatchedRuleNames: ReadonlyArray<string>;
    readonly Envelope: AgentCapabilityEnvelope;
    readonly BoundActionParamsSummary: ReadonlyArray<{ ActionID: string; Params: Record<string, unknown> }>;
    readonly WouldSendPoliteDecline: boolean;
    readonly PlainEnglishVerdict: string;
}

/**
 * Builds a deterministic server-equivalent `ChannelPolicyEvaluationContext` from a sample message,
 * owner email, and configured `colleagueDomains`.
 */
export function BuildChannelSimulationContext(
    sample: SampleChannelMessageInput,
    ownerEmail: string,
    colleagueDomains: ReadonlyArray<string>,
): ChannelPolicyEvaluationContext {
    const normSender = (sample.SenderEmail ?? '').trim().toLowerCase();
    const normOwner = (ownerEmail ?? '').trim().toLowerCase();
    const domain = ExtractNormalizedEmailDomain(normSender);

    const isOwner = Boolean(sample.SenderAuthVerified && normOwner && normSender === normOwner);
    const isColleague = Boolean(
        sample.SenderAuthVerified && !isOwner && IsColleagueSenderDomain(normSender, colleagueDomains),
    );
    const trustLevel: ChannelSenderTrustLevel = !sample.SenderAuthVerified
        ? 'untrusted'
        : isOwner
          ? 'owner'
          : isColleague
            ? 'colleague'
            : 'external';

    const hasExternal = sample.HasExternalParticipants || (!isOwner && !isColleague);
    const ownerAndAgentOnly = isOwner && sample.IsOwnerAndAgentOnly && !hasExternal;
    const participantCount = ownerAndAgentOnly ? 2 : hasExternal ? 3 : 2;

    return {
        Sender: {
            TrustLevel: trustLevel,
            Address: normSender,
            Domain: domain,
            IsOwner: isOwner,
            IsColleague: isColleague,
            IsAuthenticated: sample.SenderAuthVerified,
        },
        Thread: {
            HasExternalParticipants: hasExternal,
            ParticipantCount: participantCount,
            IsOwnerAndAgentOnly: ownerAndAgentOnly,
            Channel: sample.Channel,
        },
        Message: {
            HasQuotedOrForwardedText: sample.HasQuotedOrForwardedText,
            HasAttachments: sample.HasAttachments,
            TrustState: sample.SenderAuthVerified && (isOwner || isColleague) ? 'Trusted' : 'Untrusted',
            SanitizerStatus: 'Clean',
            Subject: (sample.Subject ?? '').trim(),
        },
    };
}

/**
 * Evaluates a set of rules (plus optional unsaved draft rule) against a sample message using the
 * exact `EvaluateChannelPolicyRules` engine and returns an explainable preview before save.
 */
export function RunChannelPolicySimulation(
    rules: ReadonlyArray<ChannelPolicyRuleDefinition>,
    sample: SampleChannelMessageInput,
    ownerEmail: string,
    colleagueDomains: ReadonlyArray<string>,
): ChannelPolicySimulationPreview {
    const ctx = BuildChannelSimulationContext(sample, ownerEmail, colleagueDomains);
    const result = EvaluateChannelPolicyRules(rules, ctx);
    const env = result.Envelope;
    const matchedIds = result.MatchedRules.map((r) => r.ID);
    const matchedNames = result.MatchedRules.map((r) => r.Name);

    const boundSummary: Array<{ ActionID: string; Params: Record<string, unknown> }> = [];
    if (env.BoundActionParams) {
        for (const [actionId, params] of Object.entries(env.BoundActionParams)) {
            if (params && typeof params === 'object') {
                boundSummary.push({ ActionID: actionId, Params: params });
            }
        }
    }

    const isExternalOnly = ctx.Sender.TrustLevel === 'external';
    const wouldPoliteDecline =
        sample.Channel === 'Email' &&
        ctx.Sender.IsAuthenticated &&
        isExternalOnly &&
        sample.UnmatchedExternalMode === 'PoliteDecline' &&
        env.AllowedActionIDs.length === 0;

    let verdict: string;
    if (!ctx.Sender.IsAuthenticated) {
        verdict = 'Unauthenticated sender — message is stored as Untrusted, zero tools run, and no reply or polite decline is sent.';
    } else if (matchedIds.length === 0) {
        verdict = wouldPoliteDecline
            ? 'No rule matched — zero tools run. Authenticated external sender is eligible for a fixed 1/day Polite Decline (subject to RFC 3834 header checks and durable DB rate cap).'
            : 'No rule matched — message is stored safely with zero tools and no autonomous reply.';
    } else {
        const actionDesc =
            env.AllowedActionIDs.length === 0
                ? 'zero actions'
                : `${env.AllowedActionIDs.length} allowed action${env.AllowedActionIDs.length === 1 ? '' : 's'}`;
        const boundDesc =
            boundSummary.length > 0
                ? ` with server-locked parameters (${boundSummary.map((b) => Object.entries(b.Params).map(([k, v]) => `${k}=${String(v)}`).join(', ')).join('; ')})`
                : '';
        const isolationDesc =
            env.IsolationMode === 'CleanContext'
                ? 'Clean Context (no Home Thread, memory notes, or private data sources)'
                : 'Home Thread (private owner context)';
        const taintDesc = env.IsRunTainted
            ? ' Run is TAINTED (owner approval unconditionally required for any external send or mutation).'
            : env.RequiresApproval
              ? ' Owner approval required before external sends.'
              : '';
        verdict = `Matched ${matchedIds.length} rule${matchedIds.length === 1 ? '' : 's'} (${matchedNames.join(', ')}) → ${actionDesc}${boundDesc} in ${isolationDesc}.${taintDesc}`;
    }

    return {
        EvaluationContext: ctx,
        MatchedRuleIDs: matchedIds,
        MatchedRuleNames: matchedNames,
        Envelope: env,
        BoundActionParamsSummary: boundSummary,
        WouldSendPoliteDecline: wouldPoliteDecline,
        PlainEnglishVerdict: verdict,
    };
}
