/**
 * @fileoverview First-class capability envelope, strict allowlisted `CompositeFilter`
 * validator, and true-intersection ("weakest wins") channel policy rule evaluator.
 *
 * Enforced monotonically across prompt construction, skill activation, sub-agent delegation,
 * paused-run resume (`AIAgentRun.CapabilityEnvelopeJSON`), and action execution.
 *
 * @module @memberjunction/ai-core-plus
 */
import {
    CompositeFilter,
    IsCompositeFilter,
    IsListFilter,
    IsRelatedFilter,
    IsSimpleFilter,
    type CompositeFilterDescriptor,
    type FilterDescriptor,
    type FilterNode,
    type FilterOperator,
} from '@memberjunction/core';
import { IsValidUUID,
    NormalizeUUID, UUIDSet } from '@memberjunction/global';
import type { BoundActionParams } from './agent-types';

/** Current wire version for persisted `AIAgentRun.CapabilityEnvelopeJSON` records. */
export const CAPABILITY_ENVELOPE_VERSION = 1; // envelope schema version checked fail-closed by ParseCapabilityEnvelopeJSON

/** Result code returned when a capability envelope denies an action, skill, or sub-agent. */
export const CAPABILITY_ENVELOPE_DENIED = 'CAPABILITY_ENVELOPE_DENIED';

/** Maximum nesting depth allowed in a channel policy rule `FilterJSON` tree. */
export const MAX_POLICY_FILTER_DEPTH = 6; // bounds recursive CompositeFilter AST depth against crafted filter DoS

/** Maximum total predicate + group nodes allowed in a channel policy rule `FilterJSON` tree. */
export const MAX_POLICY_FILTER_NODES = 50; // bounds filter AST evaluation cost per inbound message

/** Isolation mode governing whether a run loads personal Home Thread / memory / Canon / data sources. */
export type AgentRunIsolationMode = 'CleanContext' | 'HomeThread';

/** Server-computed sender trust tiers exposed to channel policy rules. */
export type ChannelSenderTrustLevel =
    | 'owner'
    | 'colleague'
    | 'known_contact'
    | 'external'
    | 'untrusted';

/**
 * Persisted, monotonically narrowable capability envelope attached to `MJ: AI Agent Runs`
 * (`CapabilityEnvelopeJSON`) and `ExecuteAgentParams.CapabilityEnvelope`.
 */
export interface AgentCapabilityEnvelope {
    readonly Version: typeof CAPABILITY_ENVELOPE_VERSION;
    /** Explicit allowlist of permitted `MJ: Actions` UUIDs (empty = zero actions). */
    readonly AllowedActionIDs: readonly string[];
    /** Explicit allowlist of permitted sub-agent `MJ: AI Agents` UUIDs (empty = zero sub-agents). */
    readonly AllowedSubAgentIDs: readonly string[];
    /** Explicit allowlist of permitted `MJ: AI Skills` UUIDs (empty = zero skills). */
    readonly AllowedSkillIDs: readonly string[];
    /** Optional per-action server-bound parameter values (`ActionID -> ParamName -> Value`). */
    readonly BoundActionParams?: BoundActionParams;
    /** When true, any external send or mutating action requires explicit owner approval. */
    readonly RequiresApproval: boolean;
    /** When false, autonomous external sends are unconditionally prohibited. */
    readonly AllowExternalSend: boolean;
    /**
     * When true, permits creating an unsent reply draft / pending-approval request
     * (`Draft Inbox Reply` or `Reply To Inbound Message` strictly in draft-only mode without
     * an `ApprovedRequestID`) even when `AllowedActionIDs` is empty and `AllowExternalSend` is false.
     */
    readonly AllowDraftForApproval?: boolean;
    /** Non-overridable taint flag (true on external/untrusted senders or quoted/forwarded content). */
    readonly IsRunTainted: boolean;
    /** Context isolation boundary (`CleanContext` skips Home Thread, notes, Canon, and data sources). */
    readonly IsolationMode: AgentRunIsolationMode;
    /** When true, disables realtime direct actions on the agent runtime (used by scoped setup panels). */
    readonly DisableRealtimeDirectActions?: boolean;
    /** Sorted IDs of the channel policy rules that produced this envelope. */
    readonly MatchedRuleIDs: readonly string[];
    /** Deterministic hash of the effective capability signature used to partition wake coalescing buckets. */
    readonly MatchedRuleSignatureHash: string;
    /** Optional diagnostic summary explaining why capabilities were narrowed. */
    readonly EnforcedReason?: string;
}

/**
 * Server-computed message/thread/sender attributes evaluated by channel policy rule filters.
 * Never populated from untrusted client claims.
 */
export interface ChannelPolicyEvaluationContext {
    readonly Sender: {
        readonly TrustLevel: ChannelSenderTrustLevel;
        readonly Address: string;
        readonly Domain: string;
        readonly IsOwner: boolean;
        readonly IsColleague: boolean;
        readonly IsAuthenticated: boolean;
    };
    readonly Thread: {
        readonly HasExternalParticipants: boolean;
        readonly ParticipantCount: number;
        readonly IsOwnerAndAgentOnly: boolean;
        readonly Channel: string;
    };
    readonly Message: {
        readonly HasQuotedOrForwardedText: boolean;
        readonly HasAttachments: boolean;
        readonly TrustState: 'Trusted' | 'Untrusted' | 'Quarantined';
        readonly SanitizerStatus: 'Clean' | 'Sanitized' | 'Flagged' | 'Held';
        readonly Subject: string;
    };
}

/**
 * Normalized in-memory representation of an `MJ: AI Agent Channel Policy Rules` row.
 */
export interface ChannelPolicyRuleDefinition {
    readonly ID: string;
    readonly Name: string;
    readonly RuleOrder: number;
    readonly IsActive: boolean;
    readonly FilterJSON: string;
    readonly AllowedActionIDsJSON?: string | null;
    readonly AllowedSubAgentIDsJSON?: string | null;
    readonly AllowedSkillIDsJSON?: string | null;
    readonly BoundActionParamsJSON?: string | null;
    readonly RequiresApproval: boolean;
    readonly AllowExternalSend: boolean;
    readonly MaxAgentTurnsPerThread?: number;
    readonly MaxRepliesPerThreadPerHour?: number;
    readonly DailySpendCapUSD?: number | null;
    readonly PerSenderDailySpendCapUSD?: number | null;
    readonly IsolationMode: AgentRunIsolationMode;
}

/** Optional catalog entry used to strip meta-execution & unbound generic entity actions on non-owner runs. */
export interface ChannelPolicyActionMetadata {
    readonly ID: string;
    readonly Name: string;
}

/** Optional evaluation flags for {@link EvaluateChannelPolicyRules}. */
export interface EvaluateChannelPolicyRulesOptions {
    readonly ActionCatalog?: ReadonlyArray<ChannelPolicyActionMetadata>;
    /** Enables unsent draft-for-approval creation even when no other actions are permitted. */
    readonly AllowDraftForApproval?: boolean;
}

const DRAFT_FOR_APPROVAL_ACTION_NAMES: ReadonlySet<string> = new Set<string>([
    'draft inbox reply',
    'reply to inbound message',
]);

const DIRECT_EXTERNAL_SEND_ACTION_NAMES: ReadonlySet<string> = new Set<string>([
    'send inbox message',
    'send single message',
    'send email',
    'send sms',
    'reply to inbound message',
]);

/** Returns true iff the action name is a recognized draft-for-approval reply action. */
export function IsDraftForApprovalActionName(actionName: string | null | undefined): boolean {
    if (!actionName) return false;
    return DRAFT_FOR_APPROVAL_ACTION_NAMES.has(actionName.trim().toLowerCase());
}

/** Returns true iff the action name can transmit an external outbound message directly. */
export function IsDirectExternalSendActionName(actionName: string | null | undefined): boolean {
    if (!actionName) return false;
    return DIRECT_EXTERNAL_SEND_ACTION_NAMES.has(actionName.trim().toLowerCase());
}

/** Result returned by {@link ValidateChannelPolicyRuleFilter}. */
export interface ChannelPolicyFilterValidationResult {
    readonly Valid: boolean;
    readonly Errors: readonly string[];
    readonly Parsed?: CompositeFilterDescriptor;
}

/** Result returned by {@link EvaluateChannelPolicyRules}. */
export interface ChannelPolicyEvaluationResult {
    readonly Envelope: AgentCapabilityEnvelope;
    readonly MatchedRules: readonly ChannelPolicyRuleDefinition[];
    readonly EffectiveMaxAgentTurnsPerThread: number;
    readonly EffectiveMaxRepliesPerThreadPerHour: number;
    readonly EffectiveDailySpendCapUSD: number | null;
    readonly EffectivePerSenderDailySpendCapUSD: number | null;
    readonly RejectedRuleErrors: readonly { RuleID: string; Error: string }[];
}

/** Strict allowlist of server-computed filter fields permitted inside `AIAgentChannelPolicyRule.FilterJSON`. */
export const ALLOWED_CHANNEL_POLICY_FILTER_FIELDS: ReadonlySet<string> = new Set<string>([
    'Sender.TrustLevel',
    'Sender.Address',
    'Sender.Domain',
    'Sender.IsOwner',
    'Sender.IsColleague',
    'Sender.IsAuthenticated',
    'Thread.HasExternalParticipants',
    'Thread.ParticipantCount',
    'Thread.IsOwnerAndAgentOnly',
    'Thread.Channel',
    'Message.HasQuotedOrForwardedText',
    'Message.HasAttachments',
    'Message.TrustState',
    'Message.SanitizerStatus',
    'Message.Subject',
]);

/** Safe scalar/list operators permitted inside `AIAgentChannelPolicyRule.FilterJSON`. */
export const ALLOWED_CHANNEL_POLICY_FILTER_OPERATORS: ReadonlySet<FilterOperator> = new Set<FilterOperator>([
    'eq',
    'neq',
    'gt',
    'gte',
    'lt',
    'lte',
    'contains',
    'doesnotcontain',
    'startswith',
    'endswith',
    'in',
    'notin',
    'isnull',
    'isnotnull',
    'isempty',
    'isnotempty',
]);

/**
 * Meta-execution and generic entity-read action names unconditionally prohibited in non-owner
 * or external-audience runs (prevents confused-deputy exfiltration & `boundActionParams` bypasses).
 */
export const NON_OWNER_DISALLOWED_ACTION_NAMES: ReadonlySet<string> = new Set<string>([
    'execute agent',
    'loop',
    'conditional',
    'retry',
    'parallel execute',
    'run view',
    'get record',
    'find records',
    'list records',
    'search',
    'scoped search',
    'create record',
    'update record',
    'delete record',
    'execute sql',
]);

const DEFAULT_MAX_AGENT_TURNS_PER_THREAD = 3; // RFC 3834 loop-breaker default when no rule specifies tighter
const DEFAULT_MAX_REPLIES_PER_THREAD_PER_HOUR = 5; // hourly reply rate ceiling when no rule specifies tighter

/**
 * Deterministic 64-bit FNV-1a hex digest (runtime-neutral across Node & browser without node:crypto).
 */
function deterministicHashHex(input: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < input.length; i++) {
        const ch = input.charCodeAt(i);
        h1 ^= ch;
        h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= (ch + i) & 0xff;
        h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/** Recursively canonicalizes JSON values with sorted object keys for deterministic equality & hashing. */
function canonicalizeJsonValue(value: unknown): unknown {
    if (value === null || value === undefined || typeof value !== 'object') {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map((item) => canonicalizeJsonValue(item));
    }
    const rec = value as Record<string, unknown>;
    const sortedKeys = Object.keys(rec).sort();
    const out: Record<string, unknown> = {};
    for (const k of sortedKeys) {
        if (rec[k] !== undefined) {
            out[k] = canonicalizeJsonValue(rec[k]);
        }
    }
    return out;
}

function canonicalizeBoundActionParams(bound: BoundActionParams | undefined): Record<string, Record<string, unknown>> | null {
    if (!bound) {
        return null;
    }
    const normMap: Record<string, Record<string, unknown>> = {};
    const entries = Object.entries(bound)
        .map(([actionId, params]) => [NormalizeUUID(actionId), params] as const)
        .sort(([a], [b]) => a.localeCompare(b));
    for (const [normActionId, params] of entries) {
        if (!params || typeof params !== 'object' || Array.isArray(params)) {
            continue;
        }
        const sortedParamEntries = Object.entries(params)
            .map(([k, v]) => [k.trim().toLowerCase(), canonicalizeJsonValue(v)] as const)
            .sort(([a], [b]) => a.localeCompare(b));
        const paramObj: Record<string, unknown> = {};
        for (const [pk, pv] of sortedParamEntries) {
            paramObj[pk] = pv;
        }
        normMap[normActionId] = paramObj;
    }
    return Object.keys(normMap).length > 0 ? normMap : null;
}

function dedupeSortedNormalizedIds(ids: readonly string[]): string[] {
    const seen = new Set<string>();
    for (const id of ids) {
        seen.add(NormalizeUUID(id));
    }
    return Array.from(seen).sort();
}

/** Computes a deterministic, canonical signature hash for an envelope's effective security boundary. */
export function ComputeCapabilityEnvelopeSignatureHash(envelope: {
    AllowedActionIDs: readonly string[];
    AllowedSubAgentIDs: readonly string[];
    AllowedSkillIDs: readonly string[];
    RequiresApproval: boolean;
    AllowExternalSend: boolean;
    AllowDraftForApproval?: boolean;
    IsRunTainted: boolean;
    IsolationMode: AgentRunIsolationMode;
    DisableRealtimeDirectActions?: boolean;
    MatchedRuleIDs: readonly string[];
    BoundActionParams?: BoundActionParams;
}): string {
    const canonical = JSON.stringify({
        actions: dedupeSortedNormalizedIds(envelope.AllowedActionIDs),
        subAgents: dedupeSortedNormalizedIds(envelope.AllowedSubAgentIDs),
        skills: dedupeSortedNormalizedIds(envelope.AllowedSkillIDs),
        reqApproval: envelope.RequiresApproval,
        extSend: envelope.AllowExternalSend,
        draftApproval: Boolean(envelope.AllowDraftForApproval),
        tainted: envelope.IsRunTainted,
        iso: envelope.IsolationMode,
        disableRtDirect: Boolean(envelope.DisableRealtimeDirectActions),
        rules: dedupeSortedNormalizedIds(envelope.MatchedRuleIDs),
        bound: canonicalizeBoundActionParams(envelope.BoundActionParams),
    });
    return deterministicHashHex(canonical);
}

/**
 * Strictly validates a channel policy rule `FilterJSON` string or object.
 *
 * Security invariants:
 * - Rejects empty strings, invalid JSON, empty `filters` arrays (which `CompositeFilter.Evaluate`
 *   would otherwise treat as `true`!), `RelatedFilterDescriptor`, `ListFilterDescriptor`, unknown
 *   fields outside {@link ALLOWED_CHANNEL_POLICY_FILTER_FIELDS}, unknown operators, depth > 6,
 *   or node count > 50.
 */
export function ValidateChannelPolicyRuleFilter(
    rawFilter: string | Record<string, unknown> | null | undefined
): ChannelPolicyFilterValidationResult {
    const errors: string[] = [];
    if (rawFilter === null || rawFilter === undefined) {
        return { Valid: false, Errors: ['FilterJSON is required and cannot be null or empty.'] };
    }

    let parsed: unknown;
    if (typeof rawFilter === 'string') {
        const trimmed = rawFilter.trim();
        if (!trimmed) {
            return { Valid: false, Errors: ['FilterJSON cannot be empty.'] };
        }
        try {
            parsed = JSON.parse(trimmed);
        } catch (err) {
            return {
                Valid: false,
                Errors: [`FilterJSON is not valid JSON: ${err instanceof Error ? err.message : String(err)}`],
            };
        }
    } else if (typeof rawFilter === 'object' && !Array.isArray(rawFilter)) {
        parsed = rawFilter;
    } else {
        return { Valid: false, Errors: ['FilterJSON must be a JSON object.'] };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { Valid: false, Errors: ['FilterJSON root must be a CompositeFilter object.'] };
    }

    // Wrap a single root Simple filter inside an implicit 'and' group only if explicitly a valid composite;
    // require top-level CompositeFilterDescriptor ({ logic, filters }) to prevent ambiguous shapes.
    const rootObj = parsed as Record<string, unknown>;
    if (!IsCompositeFilter(rootObj as unknown as FilterNode)) {
        return {
            Valid: false,
            Errors: ['FilterJSON root must be a CompositeFilter object with "logic" ("and"|"or") and non-empty "filters" array.'],
        };
    }

    let nodeCount = 0;

    const validateNode = (node: unknown, depth: number, path: string): void => {
        if (depth > MAX_POLICY_FILTER_DEPTH) {
            errors.push(`${path}: filter nesting depth exceeds maximum of ${MAX_POLICY_FILTER_DEPTH}.`);
            return;
        }
        if (++nodeCount > MAX_POLICY_FILTER_NODES) {
            errors.push(`${path}: filter node count exceeds maximum of ${MAX_POLICY_FILTER_NODES}.`);
            return;
        }
        if (!node || typeof node !== 'object' || Array.isArray(node)) {
            errors.push(`${path}: filter node must be a JSON object.`);
            return;
        }

        const candidate = node as FilterNode;
        if (IsRelatedFilter(candidate)) {
            errors.push(`${path}: RelatedFilterDescriptor is not permitted in channel policy rules.`);
            return;
        }
        if (IsListFilter(candidate)) {
            errors.push(`${path}: ListFilterDescriptor is not permitted in channel policy rules.`);
            return;
        }

        if (IsCompositeFilter(candidate)) {
            const rawRec = node as Record<string, unknown>;
            const allowedKeys = new Set(['logic', 'filters']);
            for (const key of Object.keys(rawRec)) {
                if (!allowedKeys.has(key)) {
                    errors.push(`${path}: unexpected property '${key}' on composite filter node.`);
                }
            }
            if (candidate.logic !== 'and' && candidate.logic !== 'or') {
                errors.push(`${path}: composite logic must be 'and' or 'or'.`);
            }
            if (!Array.isArray(candidate.filters) || candidate.filters.length === 0) {
                errors.push(`${path}: composite filter 'filters' must be a non-empty array.`);
                return;
            }
            candidate.filters.forEach((child, idx) => validateNode(child, depth + 1, `${path}.filters[${idx}]`));
            return;
        }

        if (IsSimpleFilter(candidate)) {
            const rawRec = node as Record<string, unknown>;
            const allowedKeys = new Set(['field', 'operator', 'value']);
            for (const key of Object.keys(rawRec)) {
                if (!allowedKeys.has(key)) {
                    errors.push(`${path}: unexpected property '${key}' on simple filter node.`);
                }
            }
            const field = typeof candidate.field === 'string' ? candidate.field.trim() : '';
            if (!ALLOWED_CHANNEL_POLICY_FILTER_FIELDS.has(field)) {
                errors.push(`${path}: field '${field}' is not in the allowlisted channel policy filter fields.`);
            }
            if (!ALLOWED_CHANNEL_POLICY_FILTER_OPERATORS.has(candidate.operator)) {
                errors.push(`${path}: operator '${String(candidate.operator)}' is not permitted.`);
            }
            const unaryOps = new Set<FilterOperator>(['isnull', 'isnotnull', 'isempty', 'isnotempty']);
            if (!unaryOps.has(candidate.operator)) {
                const val = (candidate as FilterDescriptor).value;
                if (val === undefined) {
                    errors.push(`${path}: operator '${candidate.operator}' requires a 'value'.`);
                } else {
                    const booleanFields = new Set([
                        'Sender.IsOwner',
                        'Sender.IsColleague',
                        'Sender.IsAuthenticated',
                        'Thread.HasExternalParticipants',
                        'Message.HasQuotedContent',
                        'Message.IsForwarded',
                        'Message.IsAutomated',
                        'Message.HasAttachments',
                    ]);
                    if (candidate.operator === 'in' || candidate.operator === 'notin') {
                        if (!Array.isArray(val) || val.length === 0) {
                            errors.push(`${path}: operator '${candidate.operator}' requires a non-empty array value.`);
                        } else if (val.some((item) => item !== null && typeof item === 'object')) {
                            errors.push(`${path}: operator '${candidate.operator}' array elements must be primitive values (objects and nested arrays are not permitted).`);
                        } else if (booleanFields.has(field) && val.some((item) => typeof item !== 'boolean')) {
                            errors.push(`${path}: boolean field '${field}' requires boolean array values.`);
                        }
                    } else if (typeof val === 'object' && val !== null) {
                        errors.push(`${path}: object values (including relative date descriptors) are not permitted for operator '${candidate.operator}'.`);
                    } else if (booleanFields.has(field) && typeof val !== 'boolean') {
                        errors.push(`${path}: boolean field '${field}' requires a boolean value.`);
                    }
                }
            }
            return;
        }

        errors.push(`${path}: unrecognized filter node shape.`);
    };

    validateNode(parsed, 1, 'root');
    if (errors.length > 0) {
        return { Valid: false, Errors: errors };
    }
    return { Valid: true, Errors: [], Parsed: parsed as CompositeFilterDescriptor };
}

/**
 * Evaluates a single channel policy rule's `FilterJSON` against server-computed attributes.
 * Strictly fail-closed: any validation error or runtime evaluation exception returns `false`.
 */
export function EvaluateChannelPolicyRuleFilter(
    filterJson: string,
    context: ChannelPolicyEvaluationContext
): { Matched: boolean; ValidationError?: string } {
    const validation = ValidateChannelPolicyRuleFilter(filterJson);
    if (!validation.Valid || !validation.Parsed) {
        return { Matched: false, ValidationError: validation.Errors.join('; ') };
    }

    try {
        const filter = new CompositeFilter(validation.Parsed);
        const evalContext = {
            Sender: { ...context.Sender },
            Thread: { ...context.Thread },
            Message: { ...context.Message },
        };
        const matched = filter.Evaluate(evalContext);
        return { Matched: matched === true };
    } catch (err) {
        return {
            Matched: false,
            ValidationError: `Filter evaluation failed: ${err instanceof Error ? err.message : String(err)}`,
        };
    }
}

function parseUuidArrayJson(raw: string | null | undefined): { Ok: true; IDs: string[] } | { Ok: false; Error: string } {
    if (raw === null || raw === undefined) {
        return { Ok: true, IDs: [] };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return { Ok: true, IDs: [] };
    }
    try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (!Array.isArray(parsed)) {
            return { Ok: false, Error: 'Expected a JSON array of UUID strings.' };
        }
        const seen = new UUIDSet();
        const ids: string[] = [];
        for (const item of parsed) {
            if (typeof item !== 'string' || !IsValidUUID(item.trim())) {
                return { Ok: false, Error: 'UUID array entries must be valid UUID strings.' };
            }
            const trimmedId = item.trim();
            if (!seen.Has(trimmedId)) {
                seen.Add(trimmedId);
                ids.push(trimmedId);
            }
        }
        return { Ok: true, IDs: ids };
    } catch (err) {
        return { Ok: false, Error: `Invalid JSON array: ${err instanceof Error ? err.message : String(err)}` };
    }
}

function parseBoundActionParamsJson(
    raw: string | null | undefined
): { Ok: true; Params: BoundActionParams | undefined } | { Ok: false; Error: string } {
    if (raw === null || raw === undefined || raw.trim().length === 0) {
        return { Ok: true, Params: undefined };
    }
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { Ok: false, Error: 'BoundActionParamsJSON must be a JSON object mapping ActionID to parameter objects.' };
        }
        const out: Record<string, Record<string, unknown>> = {};
        for (const [actionId, bindings] of Object.entries(parsed as Record<string, unknown>)) {
            if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) {
                return { Ok: false, Error: `BoundActionParamsJSON entry for '${actionId}' must be an object.` };
            }
            out[actionId] = { ...(bindings as Record<string, unknown>) };
        }
        return { Ok: true, Params: Object.keys(out).length > 0 ? out : undefined };
    } catch (err) {
        return { Ok: false, Error: `Invalid BoundActionParamsJSON: ${err instanceof Error ? err.message : String(err)}` };
    }
}

function intersectUuidLists(lists: ReadonlyArray<readonly string[]>): string[] {
    if (lists.length === 0) {
        return [];
    }
    let current = [...lists[0]];
    for (let i = 1; i < lists.length; i++) {
        const nextSet = new UUIDSet(lists[i]);
        current = current.filter((id) => nextSet.Has(id));
        if (current.length === 0) {
            return [];
        }
    }
    return current;
}

function mergeBoundActionParamsWithConflictRemoval(
    allowedActionIds: readonly string[],
    paramMaps: ReadonlyArray<BoundActionParams | undefined>
): { AllowedActionIDs: string[]; BoundActionParams: BoundActionParams | undefined } {
    const allowedSet = new UUIDSet(allowedActionIds);
    const mergedByNormId = new Map<
        string,
        { canonicalId: string; params: Record<string, unknown>; normParamKeyToName: Map<string, string> }
    >();
    const conflictingNormIds = new Set<string>();

    for (const map of paramMaps) {
        if (!map) continue;
        for (const [rawActionId, bindings] of Object.entries(map)) {
            if (!allowedSet.Has(rawActionId)) continue;
            if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) continue;
            const normId = NormalizeUUID(rawActionId);
            if (conflictingNormIds.has(normId)) continue;
            let entry = mergedByNormId.get(normId);
            if (!entry) {
                entry = { canonicalId: rawActionId, params: {}, normParamKeyToName: new Map<string, string>() };
                mergedByNormId.set(normId, entry);
            }
            for (const [rawParamName, paramVal] of Object.entries(bindings)) {
                const normParamKey = rawParamName.trim().toLowerCase();
                const existingName = entry.normParamKeyToName.get(normParamKey);
                if (existingName !== undefined) {
                    const existingCanon = JSON.stringify(canonicalizeJsonValue(entry.params[existingName]));
                    const incomingCanon = JSON.stringify(canonicalizeJsonValue(paramVal));
                    if (existingCanon !== incomingCanon) {
                        // Conflicting bound parameter across overlapping rules -> drop action fail-closed!
                        conflictingNormIds.add(normId);
                        mergedByNormId.delete(normId);
                        break;
                    }
                } else {
                    entry.normParamKeyToName.set(normParamKey, rawParamName.trim());
                    entry.params[rawParamName.trim()] = paramVal;
                }
            }
        }
    }

    const finalAllowed = allowedActionIds.filter((id) => !conflictingNormIds.has(NormalizeUUID(id)));
    const finalBound: Record<string, Record<string, unknown>> = {};
    for (const { canonicalId, params } of mergedByNormId.values()) {
        if (Object.keys(params).length > 0) {
            finalBound[canonicalId] = params;
        }
    }
    return {
        AllowedActionIDs: finalAllowed,
        BoundActionParams: Object.keys(finalBound).length > 0 ? finalBound : undefined,
    };
}

/**
 * Merges caller-supplied `boundActionParams` with server-enforced envelope `BoundActionParams`.
 * Envelope bindings ALWAYS win on conflict (matching trimmed case-insensitive parameter names),
 * while non-conflicting caller bindings are preserved.
 */
export function MergeEnvelopeBoundActionParams(
    callerParams: BoundActionParams | undefined,
    envelopeParams: BoundActionParams | undefined
): BoundActionParams | undefined {
    if (!callerParams && !envelopeParams) {
        return undefined;
    }
    const mergedByNormAction = new Map<
        string,
        { canonicalId: string; params: Record<string, unknown>; normParamKeyToName: Map<string, string> }
    >();

    const applyMap = (map: BoundActionParams | undefined, overwrite: boolean): void => {
        if (!map) return;
        for (const [rawActionId, bindings] of Object.entries(map)) {
            if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) continue;
            const normActionId = NormalizeUUID(rawActionId);
            let entry = mergedByNormAction.get(normActionId);
            if (!entry) {
                entry = { canonicalId: rawActionId, params: {}, normParamKeyToName: new Map<string, string>() };
                mergedByNormAction.set(normActionId, entry);
            }
            for (const [rawParamName, paramVal] of Object.entries(bindings)) {
                const trimmedName = rawParamName.trim();
                const normKey = trimmedName.toLowerCase();
                const existingName = entry.normParamKeyToName.get(normKey);
                if (existingName !== undefined) {
                    if (overwrite) {
                        delete entry.params[existingName];
                        entry.normParamKeyToName.set(normKey, trimmedName);
                        entry.params[trimmedName] = paramVal;
                    }
                } else {
                    entry.normParamKeyToName.set(normKey, trimmedName);
                    entry.params[trimmedName] = paramVal;
                }
            }
        }
    };

    applyMap(callerParams, false);
    applyMap(envelopeParams, true);

    const result: Record<string, Record<string, unknown>> = {};
    for (const { canonicalId, params } of mergedByNormAction.values()) {
        if (Object.keys(params).length > 0) {
            result[canonicalId] = params;
        }
    }
    return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Evaluates all active `MJ: AI Agent Channel Policy Rules` for an inbound channel event using
 * true allowlists and strict intersection ("weakest wins"):
 *
 * 1. Zero matching rules -> zero tools (`AllowedActionIDs = []`, `AllowedSubAgentIDs = []`,
 *    `AllowedSkillIDs = []`, `RequiresApproval = true`, `AllowExternalSend = false`, `CleanContext`).
 * 2. Multiple matching rules -> strict set intersection of allowlists, strictest boolean/numeric
 *    ceilings, and conflict-dropping merge of `BoundActionParams`.
 * 3. Non-overridable taint & isolation invariants:
 *    - Forwarded/quoted external content, external participants, non-owner senders, or unauthenticated
 *      senders ALWAYS force `IsRunTainted = true`, `RequiresApproval = true`, `AllowExternalSend = false`.
 *    - Non-owner senders or external-audience threads ALWAYS force `IsolationMode = 'CleanContext'`
 *      and strip meta-execution & unbound generic entity-read actions.
 */
export function EvaluateChannelPolicyRules(
    rules: ReadonlyArray<ChannelPolicyRuleDefinition>,
    context: ChannelPolicyEvaluationContext,
    actionCatalogOrOptions?: ReadonlyArray<ChannelPolicyActionMetadata> | EvaluateChannelPolicyRulesOptions
): ChannelPolicyEvaluationResult {
    const isArrayArg = Array.isArray(actionCatalogOrOptions);
    const optionsObj: EvaluateChannelPolicyRulesOptions | undefined =
        !isArrayArg && actionCatalogOrOptions && typeof actionCatalogOrOptions === 'object'
            ? (actionCatalogOrOptions as EvaluateChannelPolicyRulesOptions)
            : undefined;
    const actionCatalog: ReadonlyArray<ChannelPolicyActionMetadata> | undefined = isArrayArg
        ? (actionCatalogOrOptions as ReadonlyArray<ChannelPolicyActionMetadata>)
        : optionsObj?.ActionCatalog;
    const explicitAllowDraft = optionsObj?.AllowDraftForApproval === true;
    const sortedActive = rules
        .filter((r) => r.IsActive)
        .slice()
        .sort((a, b) => (a.RuleOrder !== b.RuleOrder ? a.RuleOrder - b.RuleOrder : a.ID.localeCompare(b.ID)));

    const matchedRules: ChannelPolicyRuleDefinition[] = [];
    const rejectedRuleErrors: Array<{ RuleID: string; Error: string }> = [];

    for (const rule of sortedActive) {
        const evalRes = EvaluateChannelPolicyRuleFilter(rule.FilterJSON, context);
        if (evalRes.ValidationError) {
            rejectedRuleErrors.push({ RuleID: rule.ID, Error: evalRes.ValidationError });
            continue;
        }
        if (evalRes.Matched) {
            matchedRules.push(rule);
        }
    }

    const mustTaint =
        context.Message.HasQuotedOrForwardedText ||
        context.Thread.HasExternalParticipants ||
        !context.Sender.IsOwner ||
        !context.Sender.IsAuthenticated ||
        context.Message.TrustState !== 'Trusted';

    const mustCleanContext =
        !context.Sender.IsOwner ||
        context.Thread.HasExternalParticipants ||
        !context.Thread.IsOwnerAndAgentOnly ||
        context.Message.TrustState !== 'Trusted';

    // Zero matching rules -> fail-closed zero-capability envelope (preserving explicit draft-for-approval when configured)
    if (matchedRules.length === 0) {
        const emptyBase = {
            AllowedActionIDs: [] as string[],
            AllowedSubAgentIDs: [] as string[],
            AllowedSkillIDs: [] as string[],
            RequiresApproval: true,
            AllowExternalSend: false,
            ...(explicitAllowDraft ? { AllowDraftForApproval: true } : {}),
            IsRunTainted: true,
            IsolationMode: 'CleanContext' as AgentRunIsolationMode,
            MatchedRuleIDs: [] as string[],
        };
        return {
            Envelope: {
                Version: CAPABILITY_ENVELOPE_VERSION,
                ...emptyBase,
                MatchedRuleSignatureHash: ComputeCapabilityEnvelopeSignatureHash(emptyBase),
                EnforcedReason: 'No active channel policy rule matched; fail-closed zero-capability envelope applied.',
            },
            MatchedRules: [],
            EffectiveMaxAgentTurnsPerThread: DEFAULT_MAX_AGENT_TURNS_PER_THREAD,
            EffectiveMaxRepliesPerThreadPerHour: DEFAULT_MAX_REPLIES_PER_THREAD_PER_HOUR,
            EffectiveDailySpendCapUSD: null,
            EffectivePerSenderDailySpendCapUSD: null,
            RejectedRuleErrors: rejectedRuleErrors,
        };
    }

    const actionLists: string[][] = [];
    const subAgentLists: string[][] = [];
    const skillLists: string[][] = [];
    const boundParamMaps: Array<BoundActionParams | undefined> = [];

    let requiresApproval = false;
    let allowExternalSend = true;
    let isolationMode: AgentRunIsolationMode = 'HomeThread';
    let maxTurns = Number.POSITIVE_INFINITY;
    let maxHourlyReplies = Number.POSITIVE_INFINITY;
    let dailySpendCap: number | null = null;
    let perSenderSpendCap: number | null = null;
    let anyCorruptRulePayload = false;

    for (const rule of matchedRules) {
        const parsedActions = parseUuidArrayJson(rule.AllowedActionIDsJSON);
        const parsedSubAgents = parseUuidArrayJson(rule.AllowedSubAgentIDsJSON);
        const parsedSkills = parseUuidArrayJson(rule.AllowedSkillIDsJSON);
        const parsedBound = parseBoundActionParamsJson(rule.BoundActionParamsJSON);

        if (!parsedActions.Ok || !parsedSubAgents.Ok || !parsedSkills.Ok || !parsedBound.Ok) {
            anyCorruptRulePayload = true;
            rejectedRuleErrors.push({
                RuleID: rule.ID,
                Error: 'Corrupt capability JSON on matched channel policy rule; failing closed to empty allowlist.',
            });
            actionLists.push([]);
            subAgentLists.push([]);
            skillLists.push([]);
            boundParamMaps.push(undefined);
        } else {
            actionLists.push(parsedActions.IDs);
            subAgentLists.push(parsedSubAgents.IDs);
            skillLists.push(parsedSkills.IDs);
            boundParamMaps.push(parsedBound.Params);
        }

        if (rule.RequiresApproval) requiresApproval = true;
        if (!rule.AllowExternalSend) allowExternalSend = false;
        if (rule.IsolationMode === 'CleanContext') isolationMode = 'CleanContext';

        if (typeof rule.MaxAgentTurnsPerThread === 'number' && rule.MaxAgentTurnsPerThread >= 0) {
            maxTurns = Math.min(maxTurns, rule.MaxAgentTurnsPerThread);
        }
        if (typeof rule.MaxRepliesPerThreadPerHour === 'number' && rule.MaxRepliesPerThreadPerHour >= 0) {
            maxHourlyReplies = Math.min(maxHourlyReplies, rule.MaxRepliesPerThreadPerHour);
        }
        if (typeof rule.DailySpendCapUSD === 'number' && rule.DailySpendCapUSD >= 0) {
            dailySpendCap = dailySpendCap === null ? rule.DailySpendCapUSD : Math.min(dailySpendCap, rule.DailySpendCapUSD);
        }
        if (typeof rule.PerSenderDailySpendCapUSD === 'number' && rule.PerSenderDailySpendCapUSD >= 0) {
            perSenderSpendCap =
                perSenderSpendCap === null
                    ? rule.PerSenderDailySpendCapUSD
                    : Math.min(perSenderSpendCap, rule.PerSenderDailySpendCapUSD);
        }
    }

    let intersectedActions = intersectUuidLists(actionLists);
    const intersectedSubAgents = intersectUuidLists(subAgentLists);
    const intersectedSkills = intersectUuidLists(skillLists);

    // Non-overridable strip of meta-execution & generic entity actions on non-owner/external runs
    if (mustCleanContext && actionCatalog && actionCatalog.length > 0) {
        const nameByNormId = new Map<string, string>();
        for (const entry of actionCatalog) {
            nameByNormId.set(NormalizeUUID(entry.ID), entry.Name.trim().toLowerCase());
        }
        intersectedActions = intersectedActions.filter((id) => {
            const actionName = nameByNormId.get(NormalizeUUID(id));
            return !actionName || !NON_OWNER_DISALLOWED_ACTION_NAMES.has(actionName);
        });
    }

    const mergedParams = mergeBoundActionParamsWithConflictRemoval(intersectedActions, boundParamMaps);
    const finalRequiresApproval = mustTaint || anyCorruptRulePayload ? true : requiresApproval;
    const finalAllowExternalSend = mustTaint || anyCorruptRulePayload ? false : allowExternalSend;
    const finalIsolationMode: AgentRunIsolationMode = mustCleanContext ? 'CleanContext' : isolationMode;
    const matchedRuleIds = matchedRules.map((r) => r.ID).sort();

    const effectiveAllowDraftForApproval =
        explicitAllowDraft || (finalRequiresApproval && !finalAllowExternalSend);
    const envelopeBase = {
        AllowedActionIDs: mergedParams.AllowedActionIDs,
        AllowedSubAgentIDs: intersectedSubAgents,
        AllowedSkillIDs: intersectedSkills,
        ...(mergedParams.BoundActionParams ? { BoundActionParams: mergedParams.BoundActionParams } : {}),
        RequiresApproval: finalRequiresApproval,
        AllowExternalSend: finalAllowExternalSend,
        ...(effectiveAllowDraftForApproval ? { AllowDraftForApproval: true } : {}),
        IsRunTainted: mustTaint,
        IsolationMode: finalIsolationMode,
        MatchedRuleIDs: matchedRuleIds,
    };

    const envelope: AgentCapabilityEnvelope = {
        Version: CAPABILITY_ENVELOPE_VERSION,
        ...envelopeBase,
        MatchedRuleSignatureHash: ComputeCapabilityEnvelopeSignatureHash(envelopeBase),
        ...(mustTaint
            ? {
                  EnforcedReason:
                      'Run automatically tainted due to external/unauthenticated sender or quoted/forwarded content; external sends require owner approval.',
              }
            : {}),
    };

    return {
        Envelope: envelope,
        MatchedRules: matchedRules,
        EffectiveMaxAgentTurnsPerThread: Number.isFinite(maxTurns) ? maxTurns : DEFAULT_MAX_AGENT_TURNS_PER_THREAD,
        EffectiveMaxRepliesPerThreadPerHour: Number.isFinite(maxHourlyReplies)
            ? maxHourlyReplies
            : DEFAULT_MAX_REPLIES_PER_THREAD_PER_HOUR,
        EffectiveDailySpendCapUSD: dailySpendCap,
        EffectivePerSenderDailySpendCapUSD: perSenderSpendCap,
        RejectedRuleErrors: rejectedRuleErrors,
    };
}

/**
 * Monotonically intersects two capability envelopes (parent/persisted & child/incoming).
 * The returned envelope can NEVER be wider than either input on any dimension.
 */
export function IntersectCapabilityEnvelopes(
    a: AgentCapabilityEnvelope,
    b: AgentCapabilityEnvelope
): AgentCapabilityEnvelope {
    const allowedActions = intersectUuidLists([a.AllowedActionIDs, b.AllowedActionIDs]);
    const allowedSubAgents = intersectUuidLists([a.AllowedSubAgentIDs, b.AllowedSubAgentIDs]);
    const allowedSkills = intersectUuidLists([a.AllowedSkillIDs, b.AllowedSkillIDs]);
    const mergedParams = mergeBoundActionParamsWithConflictRemoval(allowedActions, [
        a.BoundActionParams,
        b.BoundActionParams,
    ]);
    const matchedRuleIds = dedupeSortedNormalizedIds([...a.MatchedRuleIDs, ...b.MatchedRuleIDs]);
    const base = {
        AllowedActionIDs: mergedParams.AllowedActionIDs,
        AllowedSubAgentIDs: allowedSubAgents,
        AllowedSkillIDs: allowedSkills,
        ...(mergedParams.BoundActionParams ? { BoundActionParams: mergedParams.BoundActionParams } : {}),
        RequiresApproval: a.RequiresApproval || b.RequiresApproval,
        AllowExternalSend: a.AllowExternalSend && b.AllowExternalSend,
        ...(a.AllowDraftForApproval === true && b.AllowDraftForApproval === true
            ? { AllowDraftForApproval: true }
            : {}),
        IsRunTainted: a.IsRunTainted || b.IsRunTainted,
        IsolationMode: (a.IsolationMode === 'CleanContext' || b.IsolationMode === 'CleanContext'
            ? 'CleanContext'
            : 'HomeThread') as AgentRunIsolationMode,
        ...(a.DisableRealtimeDirectActions || b.DisableRealtimeDirectActions
            ? { DisableRealtimeDirectActions: true }
            : {}),
        MatchedRuleIDs: matchedRuleIds,
    };
    return {
        Version: CAPABILITY_ENVELOPE_VERSION,
        ...base,
        MatchedRuleSignatureHash: ComputeCapabilityEnvelopeSignatureHash(base),
        EnforcedReason: a.EnforcedReason ?? b.EnforcedReason,
    };
}

/**
 * Strictly parses a persisted `CapabilityEnvelopeJSON` string (fail-closed on unknown version or corrupt JSON).
 */
export function ParseCapabilityEnvelopeJSON(
    raw: string | null | undefined
): { Ok: boolean; Envelope?: AgentCapabilityEnvelope | null; Error?: string } {
    if (raw === null || raw === undefined || raw.trim().length === 0) {
        return { Ok: true, Envelope: null };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        return {
            Ok: false,
            Error: `Corrupt CapabilityEnvelopeJSON: ${err instanceof Error ? err.message : String(err)}`,
        };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { Ok: false, Error: 'CapabilityEnvelopeJSON must be a JSON object.' };
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.Version !== CAPABILITY_ENVELOPE_VERSION) {
        return {
            Ok: false,
            Error: `Unsupported CapabilityEnvelopeJSON Version '${String(obj.Version)}' (expected ${CAPABILITY_ENVELOPE_VERSION}).`,
        };
    }
    if (
        !Array.isArray(obj.AllowedActionIDs) ||
        !Array.isArray(obj.AllowedSubAgentIDs) ||
        !Array.isArray(obj.AllowedSkillIDs) ||
        !Array.isArray(obj.MatchedRuleIDs) ||
        typeof obj.RequiresApproval !== 'boolean' ||
        typeof obj.AllowExternalSend !== 'boolean' ||
        (obj.AllowDraftForApproval !== undefined && typeof obj.AllowDraftForApproval !== 'boolean') ||
        typeof obj.IsRunTainted !== 'boolean' ||
        (obj.IsolationMode !== 'CleanContext' && obj.IsolationMode !== 'HomeThread')
    ) {
        return { Ok: false, Error: 'CapabilityEnvelopeJSON is missing required fields or has invalid field types.' };
    }
    const allValidUuids = (arr: unknown[]): arr is string[] => arr.every((v) => typeof v === 'string' && IsValidUUID(v.trim()));
    if (
        !allValidUuids(obj.AllowedActionIDs) ||
        !allValidUuids(obj.AllowedSubAgentIDs) ||
        !allValidUuids(obj.AllowedSkillIDs) ||
        !allValidUuids(obj.MatchedRuleIDs)
    ) {
        return { Ok: false, Error: 'CapabilityEnvelopeJSON allowlist arrays must contain only valid UUID strings.' };
    }
    let boundParams: BoundActionParams | undefined;
    if (obj.BoundActionParams !== undefined && obj.BoundActionParams !== null) {
        if (typeof obj.BoundActionParams !== 'object' || Array.isArray(obj.BoundActionParams)) {
            return { Ok: false, Error: 'CapabilityEnvelopeJSON.BoundActionParams must be an object.' };
        }
        const validatedBound: Record<string, Record<string, unknown>> = {};
        for (const [actionId, entry] of Object.entries(obj.BoundActionParams as Record<string, unknown>)) {
            if (!IsValidUUID(actionId)) {
                return { Ok: false, Error: `CapabilityEnvelopeJSON.BoundActionParams key '${actionId}' must be a valid UUID.` };
            }
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
                return { Ok: false, Error: `CapabilityEnvelopeJSON.BoundActionParams['${actionId}'] must be a non-null JSON object.` };
            }
            validatedBound[actionId] = { ...(entry as Record<string, unknown>) };
        }
        if (Object.keys(validatedBound).length > 0) {
            boundParams = validatedBound;
        }
    }

    const base = {
        AllowedActionIDs: obj.AllowedActionIDs,
        AllowedSubAgentIDs: obj.AllowedSubAgentIDs,
        AllowedSkillIDs: obj.AllowedSkillIDs,
        ...(boundParams ? { BoundActionParams: boundParams } : {}),
        RequiresApproval: obj.RequiresApproval,
        AllowExternalSend: obj.AllowExternalSend,
        ...(obj.AllowDraftForApproval === true ? { AllowDraftForApproval: true } : {}),
        IsRunTainted: obj.IsRunTainted,
        IsolationMode: obj.IsolationMode as AgentRunIsolationMode,
        ...(obj.DisableRealtimeDirectActions === true ? { DisableRealtimeDirectActions: true } : {}),
        MatchedRuleIDs: obj.MatchedRuleIDs,
    };

    return {
        Ok: true,
        Envelope: {
            Version: CAPABILITY_ENVELOPE_VERSION,
            ...base,
            MatchedRuleSignatureHash:
                typeof obj.MatchedRuleSignatureHash === 'string' && obj.MatchedRuleSignatureHash.trim().length > 0
                    ? obj.MatchedRuleSignatureHash
                    : ComputeCapabilityEnvelopeSignatureHash(base),
            ...(typeof obj.EnforcedReason === 'string' ? { EnforcedReason: obj.EnforcedReason } : {}),
        },
    };
}

/**
 * Shared parser for wake-state `capabilityEnvelope` values that may arrive as either
 * a serialized JSON string or a structured JS object. Used identically during wake
 * coalescing bucket-key construction and wake execution.
 */
export function ParseWakeCapabilityEnvelope(
    raw: unknown
): { Ok: boolean; Envelope?: AgentCapabilityEnvelope | null; Error?: string } {
    if (raw === undefined || raw === null) {
        return { Ok: true, Envelope: null };
    }
    if (typeof raw === 'string') {
        return ParseCapabilityEnvelopeJSON(raw);
    }
    if (typeof raw === 'object' && !Array.isArray(raw)) {
        try {
            return ParseCapabilityEnvelopeJSON(JSON.stringify(raw));
        } catch (err) {
            return {
                Ok: false,
                Error: `Unable to serialize wake capabilityEnvelope: ${err instanceof Error ? err.message : String(err)}`,
            };
        }
    }
    return { Ok: false, Error: 'Wake capabilityEnvelope must be a JSON string or object.' };
}

interface CompiledEnvelopeSets {
    actions: UUIDSet;
    subAgents: UUIDSet;
    skills: UUIDSet;
}

const envelopeSetCache = new WeakMap<AgentCapabilityEnvelope, CompiledEnvelopeSets>();

function getCompiledEnvelopeSets(envelope: AgentCapabilityEnvelope): CompiledEnvelopeSets {
    let cached = envelopeSetCache.get(envelope);
    if (!cached) {
        cached = {
            actions: new UUIDSet(envelope.AllowedActionIDs),
            subAgents: new UUIDSet(envelope.AllowedSubAgentIDs),
            skills: new UUIDSet(envelope.AllowedSkillIDs),
        };
        envelopeSetCache.set(envelope, cached);
    }
    return cached;
}

/** Returns true iff `actionId` is explicitly permitted by `envelope` (and not stripped by CleanContext meta-action rules). */
export function IsActionAllowedByCapabilityEnvelope(
    envelope: AgentCapabilityEnvelope | null | undefined,
    actionId: string,
    actionName?: string | null
): boolean {
    if (!envelope) {
        return true;
    }
    if (envelope.IsolationMode === 'CleanContext' && actionName) {
        if (NON_OWNER_DISALLOWED_ACTION_NAMES.has(actionName.trim().toLowerCase())) {
            return false;
        }
    }
    if (getCompiledEnvelopeSets(envelope).actions.Has(actionId)) {
        return true;
    }
    if (envelope.AllowDraftForApproval === true && IsDraftForApprovalActionName(actionName)) {
        return true;
    }
    return false;
}

/** Returns true iff `subAgentId` is explicitly permitted by `envelope`. */
export function IsSubAgentAllowedByCapabilityEnvelope(
    envelope: AgentCapabilityEnvelope | null | undefined,
    subAgentId: string
): boolean {
    if (!envelope) {
        return true;
    }
    return getCompiledEnvelopeSets(envelope).subAgents.Has(subAgentId);
}

/** Returns true iff `skillId` is explicitly permitted by `envelope`. */
export function IsSkillAllowedByCapabilityEnvelope(
    envelope: AgentCapabilityEnvelope | null | undefined,
    skillId: string
): boolean {
    if (!envelope) {
        return true;
    }
    return getCompiledEnvelopeSets(envelope).skills.Has(skillId);
}
