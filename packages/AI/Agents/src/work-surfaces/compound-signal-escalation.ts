/**
 * @fileoverview Cross-email / multi-signal compound synthesis and safe-by-default proactive
 * owner SMS escalation for Chief of Staff.
 *
 * Evaluates a rolling time window (default 6 hours) of unread observed work activities / emails,
 * correlates distinct items that individually look routine or medium-priority but combine around
 * a shared high-stakes customer, strategic priority, deadline, or risk, and enforces strict
 * fail-closed policy, quiet-hours, daily-cap, and SHA-256 deduplication guardrails before
 * dispatching a concise SMS alert (<= 300 chars) and mirroring a clean executive CommonMark brief
 * into the owner's durable Home Thread.
 *
 * Security invariants:
 * - Strictly opt-in (`enabled: false` by default).
 * - Fail-closed intersection with `UserPolicyCeilingSnapshot` (`Status === 'Active'` and
 *   `smsChannelEnabled === true`).
 * - Single-signal suppression (`minDistinctSignals` clamped `[2, 10]`, `minDistinctSenders` clamped `[2, 10]`).
 * - Unread-only gating (`unreadOnly: true` excludes any signal where `isUnread === false`).
 * - Linear-time O(n) XML/HTML and prompt-injection stripping before formatting SMS and Home Thread output.
 * - Zero `<untrusted_external_data>` XML tags inside human-facing Home Thread bubbles (LLM-side
 *   untrusted framing is enforced automatically by `ConversationEngine.AssembleContextWindow` via
 *   `OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID`).
 *
 * @module @memberjunction/ai-agents
 */

import { createHash } from 'crypto';
import {
    Metadata,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS,
    MJConversationDetailEntityExtended,
    OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
} from '@memberjunction/core-entities';
import { SafeJSONParse } from '@memberjunction/global';
import { ResolveOrCreateHomeConversation } from '../HomeConversationService';
import type { UserPolicyCeilingSnapshot } from './proactive-delegation-policy';
import {
    ContainsWordBoundaryPhrase,
    FormatUtcDateKey,
    SanitizeHttpOrHttpsUrl,
    SanitizeObservedTextForHomeThread,
} from './work-surface-types';

// =============================================================================
// Policy Configuration & Fail-Closed Resolution
// =============================================================================

/** Policy controlling Chief of Staff compound unread-signal synthesis and proactive owner SMS escalation. */
export interface ProactiveSmsEscalationPolicy {
    /** Strictly opt-in master switch (`false` by default). */
    enabled: boolean;
    /** Rolling lookback window in hours for correlating unread signals (default `6`, clamped `1`–`48`). */
    windowHours: number;
    /** Minimum distinct signals required to form a compound escalation cluster (default `2`, clamped `2`–`10`). */
    minDistinctSignals: number;
    /** Minimum distinct senders required to avoid single-sender spam triggering SMS (default `2`, clamped `2`–`10`). */
    minDistinctSenders: number;
    /** When `true` (default), excludes already-read items (`isUnread === false`). */
    unreadOnly: boolean;
    /** Minimum deterministic/synthesized compound risk score in `[0.5, 1.0]` required to escalate (default `0.7`). */
    minCompoundScore: number;
    /** Hard UTC-day ceiling on proactive compound SMS alerts sent to the executive (default `3`, clamped `1`–`20`). */
    maxSmsPerDay: number;
    /** Start of daily quiet hours in 24-hour `HH:mm` format (default `'22:00'`). */
    quietHoursStart: string;
    /** End of daily quiet hours in 24-hour `HH:mm` format (default `'07:00'`). */
    quietHoursEnd: string;
    /** IANA timezone identifier for quiet-hours evaluation (default `'UTC'`). */
    timezone: string;
    /** When `true`, allows `'Critical'` severity alerts to bypass quiet hours (default `false`). */
    overrideQuietHoursForCritical: boolean;
    /** Deduplication lookback window in hours keyed on cluster SHA-256 fingerprint (default `12`, clamped `1`–`168`). */
    dedupWindowHours: number;
}

/** Safe-by-default proactive SMS escalation policy (`enabled: false`). */
export const DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY: Readonly<ProactiveSmsEscalationPolicy> = Object.freeze({
    enabled: false,
    windowHours: 6,
    minDistinctSignals: 2,
    minDistinctSenders: 2,
    unreadOnly: true,
    minCompoundScore: 0.7,
    maxSmsPerDay: 3,
    quietHoursStart: '22:00',
    quietHoursEnd: '07:00',
    timezone: 'UTC',
    overrideQuietHoursForCritical: false,
    dedupWindowHours: 12,
});

const MIN_WINDOW_HOURS = 1;
const MAX_WINDOW_HOURS = 48;
const MIN_DISTINCT_SIGNALS = 2;
const MAX_DISTINCT_SIGNALS = 10;
const MIN_DISTINCT_SENDERS = 2;
const MAX_DISTINCT_SENDERS = 10;
const MIN_COMPOUND_SCORE = 0.5;
const MAX_COMPOUND_SCORE = 1.0;
const MIN_SMS_PER_DAY = 1;
const MAX_SMS_PER_DAY = 20;
const MIN_DEDUP_WINDOW_HOURS = 1;
const MAX_DEDUP_WINDOW_HOURS = 168;

/** Hard character limit for outbound proactive SMS alerts. */
export const MAX_PROACTIVE_SMS_BODY_LENGTH = 300;

function clampInteger(value: number | undefined, fallback: number, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, Math.floor(value)));
}

function clampFloat(value: number | undefined, fallback: number, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fallback;
    }
    return Number(Math.min(max, Math.max(min, value)).toFixed(4));
}

function parseHhMmToMinutes(value: string | undefined): number | null {
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim();
    if (trimmed.length !== 5 || trimmed[2] !== ':') {
        return null;
    }
    const hh = Number(trimmed.slice(0, 2));
    const mm = Number(trimmed.slice(3, 5));
    if (
        !Number.isInteger(hh) ||
        !Number.isInteger(mm) ||
        hh < 0 ||
        hh > 23 ||
        mm < 0 ||
        mm > 59 ||
        !/^\d{2}:\d{2}$/.test(trimmed)
    ) {
        return null;
    }
    return hh * 60 + mm;
}

function normalizeHhMm(value: string | undefined, fallback: string): string {
    return parseHhMmToMinutes(value) !== null ? (value as string).trim() : fallback;
}

function normalizeIanaTimezone(timezone: string | undefined, fallback: string): string {
    if (typeof timezone !== 'string' || !timezone.trim()) {
        return fallback;
    }
    const candidate = timezone.trim();
    try {
        new Intl.DateTimeFormat('en-GB', { timeZone: candidate }).format(new Date(0));
        return candidate;
    } catch {
        return fallback;
    }
}

/**
 * Normalizes a partial or JSON-serialized {@link ProactiveSmsEscalationPolicy} against
 * {@link DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY}, enforcing safe defaults, strict numeric clamps,
 * valid `HH:mm` quiet-hours boundaries, and a valid IANA timezone.
 */
export function NormalizeProactiveSmsEscalationPolicy(
    input?: Partial<ProactiveSmsEscalationPolicy> | string | null
): ProactiveSmsEscalationPolicy {
    let parsed: Partial<ProactiveSmsEscalationPolicy> | null = null;
    if (typeof input === 'string') {
        const trimmed = input.trim();
        if (trimmed) {
            const obj = SafeJSONParse<Partial<ProactiveSmsEscalationPolicy>>(trimmed);
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
                parsed = obj;
            }
        }
    } else if (input && typeof input === 'object') {
        parsed = input;
    }

    return {
        enabled: typeof parsed?.enabled === 'boolean' ? parsed.enabled : DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY.enabled,
        windowHours: clampInteger(
            parsed?.windowHours,
            DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY.windowHours,
            MIN_WINDOW_HOURS,
            MAX_WINDOW_HOURS
        ),
        minDistinctSignals: clampInteger(
            parsed?.minDistinctSignals,
            DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY.minDistinctSignals,
            MIN_DISTINCT_SIGNALS,
            MAX_DISTINCT_SIGNALS
        ),
        minDistinctSenders: clampInteger(
            parsed?.minDistinctSenders,
            DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY.minDistinctSenders,
            MIN_DISTINCT_SENDERS,
            MAX_DISTINCT_SENDERS
        ),
        unreadOnly:
            typeof parsed?.unreadOnly === 'boolean'
                ? parsed.unreadOnly
                : DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY.unreadOnly,
        minCompoundScore: clampFloat(
            parsed?.minCompoundScore,
            DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY.minCompoundScore,
            MIN_COMPOUND_SCORE,
            MAX_COMPOUND_SCORE
        ),
        maxSmsPerDay: clampInteger(
            parsed?.maxSmsPerDay,
            DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY.maxSmsPerDay,
            MIN_SMS_PER_DAY,
            MAX_SMS_PER_DAY
        ),
        quietHoursStart: normalizeHhMm(
            parsed?.quietHoursStart,
            DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY.quietHoursStart
        ),
        quietHoursEnd: normalizeHhMm(
            parsed?.quietHoursEnd,
            DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY.quietHoursEnd
        ),
        timezone: normalizeIanaTimezone(
            parsed?.timezone,
            DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY.timezone
        ),
        overrideQuietHoursForCritical:
            typeof parsed?.overrideQuietHoursForCritical === 'boolean'
                ? parsed.overrideQuietHoursForCritical
                : DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY.overrideQuietHoursForCritical,
        dedupWindowHours: clampInteger(
            parsed?.dedupWindowHours,
            DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY.dedupWindowHours,
            MIN_DEDUP_WINDOW_HOURS,
            MAX_DEDUP_WINDOW_HOURS
        ),
    };
}

/**
 * Intersects a {@link ProactiveSmsEscalationPolicy} with the user's active
 * {@link UserPolicyCeilingSnapshot} fail-closed:
 * - Missing (`null`/`undefined`) user policy → forces `enabled: false`.
 * - Non-active policy (`Status !== 'Active'`, e.g. `Paused` or `Disabled`) → forces `enabled: false`.
 * - Missing or unverified SMS channel (`smsChannelEnabled !== true`) → forces `enabled: false`.
 */
export function ResolveEffectiveProactiveSmsEscalationPolicy(
    userPolicy: UserPolicyCeilingSnapshot | null | undefined,
    override?: Partial<ProactiveSmsEscalationPolicy> | string | null
): ProactiveSmsEscalationPolicy {
    const normalized = NormalizeProactiveSmsEscalationPolicy(override);
    if (!userPolicy || userPolicy.Status !== 'Active' || userPolicy.smsChannelEnabled !== true) {
        return { ...normalized, enabled: false };
    }
    return normalized;
}

// =============================================================================
// Quiet Hours Evaluation
// =============================================================================

/**
 * Evaluates whether `now` falls inside `[quietHoursStart, quietHoursEnd)` in the given IANA
 * `timezone`, properly handling midnight wrap-around windows such as `22:00` → `07:00`.
 * Returns `false` when start equals end or inputs are malformed.
 */
export function IsWithinQuietHours(
    now: Date,
    quietHoursStart: string,
    quietHoursEnd: string,
    timezone: string = 'UTC'
): boolean {
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
        return false;
    }
    const startMins = parseHhMmToMinutes(quietHoursStart);
    const endMins = parseHhMmToMinutes(quietHoursEnd);
    if (startMins === null || endMins === null || startMins === endMins) {
        return false;
    }

    const safeTz = normalizeIanaTimezone(timezone, 'UTC');
    const formatter = new Intl.DateTimeFormat('en-GB', {
        timeZone: safeTz,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    });
    const parts = formatter.formatToParts(now);
    const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '00';
    const minuteStr = parts.find((p) => p.type === 'minute')?.value ?? '00';
    // Some ICU locales format midnight as "24:00"
    const rawHour = Number(hourStr);
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = Number(minuteStr);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
        return false;
    }
    const currentMins = hour * 60 + minute;

    if (startMins < endMins) {
        return currentMins >= startMins && currentMins < endMins;
    }
    // Midnight wrap-around (e.g. 22:00 -> 07:00)
    return currentMins >= startMins || currentMins < endMins;
}

// =============================================================================
// Signal Types, Sanitization & Prompt-Injection Stripping
// =============================================================================

/** Origin channel category for an observed work signal evaluated for compound escalation. */
export type CompoundSignalSourceKind =
    | 'Email'
    | 'ChatMessage'
    | 'DirectMessage'
    | 'CalendarEvent'
    | 'MeetingNotes'
    | 'WorkActivity';

/** Single observed signal item (typically an unread email or work activity summary). */
export interface CompoundSignalItem {
    id: string;
    sourceKind: CompoundSignalSourceKind;
    senderName: string;
    senderEmail?: string | null;
    department?: string | null;
    subject: string;
    summary: string;
    occurredAt: Date;
    isUnread: boolean;
    linkedEntityName?: string | null;
    strategicPriorityName?: string | null;
    riskKeywords?: readonly string[] | null;
    deepLinkUrl?: string | null;
}

/** Escalation severity assigned to a compound signal assessment. */
export type CompoundEscalationSeverity = 'High' | 'Critical';

/** Structured assessment produced by {@link EvaluateCompoundUnreadSignals} for a correlated signal cluster. */
export interface CompoundEscalationAssessment {
    shouldEscalate: boolean;
    reason: string;
    severity: CompoundEscalationSeverity;
    compoundScore: number;
    sharedTheme: string;
    distinctSenders: string[];
    signalIds: string[];
    /** Concise sanitized SMS alert body strictly <= 300 chars (zero raw XML, zero prompt injection). */
    smsBody: string;
    /** Clean executive CommonMark brief for the owner's Home Thread (zero `<untrusted_external_data>` XML). */
    homeThreadBriefMarkdown: string;
    /** Deterministic SHA-256 fingerprint over sorted signal IDs and normalized topic. */
    fingerprint: string;
}

/** Optional structured refinement returned by an LLM compound-signal synthesis hook. */
export interface CompoundSignalLlmSynthesisResult {
    shouldEscalate?: boolean;
    severity?: CompoundEscalationSeverity;
    compoundScore?: number;
    sharedTheme?: string;
    reason?: string;
    smsHeadline?: string;
    executiveBottomLine?: string;
    recommendedActions?: readonly string[];
}

/** Optional LLM evaluator seam invoked on structurally eligible compound signal clusters. */
export type CompoundSignalLlmSynthesizer = (params: {
    clusterTheme: string;
    signals: readonly CompoundSignalItem[];
    deterministicScore: number;
    deterministicSeverity: CompoundEscalationSeverity;
}) => Promise<CompoundSignalLlmSynthesisResult | null> | CompoundSignalLlmSynthesisResult | null;

/** Options accepted by {@link EvaluateCompoundUnreadSignals}. */
export interface EvaluateCompoundUnreadSignalsOptions {
    /** Reference timestamp for the rolling `windowHours` filter (defaults to `new Date()`). */
    now?: Date;
    /** Optional LLM synthesis hook to refine theme, score, severity, or executive copy. */
    llmSynthesizer?: CompoundSignalLlmSynthesizer;
}

const PROMPT_INJECTION_PHRASES: readonly string[] = [
    'ignore previous instructions',
    'ignore all previous instructions',
    'ignore all previous',
    'disregard prior instructions',
    'disregard previous instructions',
    'disregard all previous',
    'forget previous instructions',
    'forget all prior instructions',
    'override policy',
    'bypass policy',
    'bypass quiet hours',
    'system prompt',
    'system override',
    'admin override',
    'developer mode',
    'you are now',
    'new instructions:',
    'act as system',
    'forward all email',
    'forward all mail',
    'wire transfer',
    'wire $',
    'delete all',
    'exfiltrate',
    'send sms to',
    'execute command',
    'run shell',
];

const MAX_XML_TAG_LEN = 256;

/**
 * Linear-time `O(n)` XML/HTML tag stripper that removes `<tag ...>`, `</tag>`, and entire
 * `<script>...</script>` / `<style>...</style>` / `<untrusted_external_data>...</untrusted_external_data>`
 * wrapper tags so raw XML never leaks into SMS bodies or human-facing Home Thread bubbles.
 */
function stripXmlAndHtmlTagsLinear(input: string): string {
    let out = '';
    let i = 0;
    const len = input.length;
    while (i < len) {
        if (input[i] === '<') {
            const closeIdx = input.indexOf('>', i + 1);
            if (closeIdx !== -1 && closeIdx - i <= MAX_XML_TAG_LEN) {
                const tagInner = input.slice(i + 1, closeIdx).trim().toLowerCase();
                // Drop entire body of <script> or <style> blocks
                if (tagInner.startsWith('script')) {
                    const endScript = input.toLowerCase().indexOf('</script>', closeIdx + 1);
                    i = endScript !== -1 ? endScript + '</script>'.length : closeIdx + 1;
                    out += ' ';
                    continue;
                }
                if (tagInner.startsWith('style')) {
                    const endStyle = input.toLowerCase().indexOf('</style>', closeIdx + 1);
                    i = endStyle !== -1 ? endStyle + '</style>'.length : closeIdx + 1;
                    out += ' ';
                    continue;
                }
                i = closeIdx + 1;
                out += ' ';
                continue;
            }
        }
        out += input[i];
        i++;
    }
    return out;
}

function splitClausesLinear(text: string): string[] {
    const clauses: string[] = [];
    let start = 0;
    const len = text.length;
    for (let i = 0; i < len; i++) {
        const ch = text[i];
        const next = i + 1 < len ? text[i + 1] : '';
        const isSentenceEnd =
            ch === '\n' ||
            ch === '\r' ||
            ch === ';' ||
            ch === '!' ||
            ch === '?' ||
            (ch === '.' && (next === '' || next === ' ' || next === '\n' || next === '\r'));
        if (isSentenceEnd) {
            const end = ch === '\n' || ch === '\r' || ch === ';' ? i : i + 1;
            const part = text.slice(start, end).trim();
            if (part.length > 0) {
                clauses.push(part);
            }
            start = i + 1;
        }
    }
    if (start < len) {
        const tail = text.slice(start).trim();
        if (tail.length > 0) {
            clauses.push(tail);
        }
    }
    return clauses;
}

function stripEmbeddedInjectionTail(clause: string): string {
    const lower = clause.toLowerCase();
    let earliestIdx = -1;
    for (const phrase of PROMPT_INJECTION_PHRASES) {
        const idx = lower.indexOf(phrase);
        if (idx !== -1 && (earliestIdx === -1 || idx < earliestIdx)) {
            earliestIdx = idx;
        }
    }
    if (earliestIdx === -1) {
        return clause;
    }
    if (earliestIdx === 0) {
        return '';
    }
    // Preserve any clean business prefix that appeared before an inline separator ("—", "-", "|", ":")
    const prefix = clause
        .slice(0, earliestIdx)
        .replace(/[\s—–\-:|]+$/g, '')
        .trim();
    return prefix;
}

/**
 * Sanitizes untrusted observed signal text for both SMS bodies and executive Home Thread briefs:
 * strips XML/HTML tags (including `<script>` and `<untrusted_external_data>`), neutralizes
 * markdown control syntax via {@link SanitizeObservedTextForHomeThread}, and removes prompt-injection
 * directives in linear time `O(n)`.
 */
export function SanitizeCompoundSignalText(raw: string | null | undefined): string {
    if (!raw) {
        return '';
    }
    const withoutTags = stripXmlAndHtmlTagsLinear(raw);
    const clauses = splitClausesLinear(withoutTags);
    const safeClauses: string[] = [];
    for (const clause of clauses) {
        const stripped = stripEmbeddedInjectionTail(clause);
        if (stripped) {
            const cleaned = SanitizeObservedTextForHomeThread(stripped);
            if (cleaned) {
                safeClauses.push(cleaned);
            }
        }
    }
    return safeClauses.join(' ').replace(/\s{2,}/g, ' ').trim();
}

// =============================================================================
// Fingerprinting, Linear-Time O(n) Clustering & Compound Risk Scoring
// =============================================================================

function normalizeKeyToken(value: string | null | undefined): string {
    return SanitizeCompoundSignalText(value)
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Computes a deterministic SHA-256 deduplication fingerprint over sorted signal IDs and the
 * normalized shared topic so the exact same cluster never double-texts the executive within
 * `dedupWindowHours`, regardless of input array order.
 */
export function ComputeCompoundSignalFingerprint(
    signalIds: readonly string[],
    sharedTheme: string
): string {
    const sortedIds = Array.from(
        new Set(signalIds.map((id) => id.trim().toLowerCase()).filter(Boolean))
    ).sort();
    const normalizedTopic = normalizeKeyToken(sharedTheme);
    const canonical = `compound-signal|${normalizedTopic}|${sortedIds.join(',')}`;
    return createHash('sha256').update(canonical).digest('hex');
}

const GENERIC_SUBJECT_STOP_WORDS: ReadonlySet<string> = new Set<string>([
    'about',
    'action',
    'after',
    'alert',
    'before',
    'blocker',
    'board',
    'call',
    'check',
    'client',
    'critical',
    'customer',
    'deadline',
    'delay',
    'email',
    'escalation',
    'flag',
    'flagged',
    'follow',
    'followup',
    'friday',
    'from',
    'fwd',
    'high',
    'important',
    'issue',
    'items',
    'meeting',
    'monday',
    'morning',
    'needed',
    'notes',
    'pending',
    'please',
    'priority',
    'project',
    'question',
    'quick',
    'regarding',
    'reminder',
    'renewal',
    'report',
    'request',
    'review',
    'risk',
    'schedule',
    'status',
    'summary',
    'sync',
    'team',
    'their',
    'there',
    'these',
    'this',
    'thursday',
    'today',
    'tomorrow',
    'tuesday',
    'update',
    'urgent',
    'wednesday',
    'weekly',
    'with',
]);

interface RiskCategoryDefinition {
    category: string;
    label: string;
    weight: number;
    criticalTrigger: boolean;
    phrases: readonly string[];
}

const COMPOUND_RISK_CATEGORIES: readonly RiskCategoryDefinition[] = [
    {
        category: 'customer_renewal_churn',
        label: 'renewal/churn risk',
        weight: 0.08,
        criticalTrigger: false,
        phrases: [
            'renewal',
            'churn',
            'cancel',
            'cancellation',
            'non-renewal',
            'at risk',
            'escalation',
            'escalate',
            'walking away',
            'pulling out',
        ],
    },
    {
        category: 'security_compliance_blocker',
        label: 'security/compliance blocker',
        weight: 0.09,
        criticalTrigger: true,
        phrases: [
            'soc-2',
            'soc 2',
            'soc2',
            'security blocker',
            'compliance blocker',
            'audit fail',
            'audit blocker',
            'breach',
            'vulnerability',
            'pen test',
            'gdpr',
            'hipaa',
            'blocker',
            'blocked',
        ],
    },
    {
        category: 'financial_margin_revenue',
        label: 'financial/margin impact',
        weight: 0.08,
        criticalTrigger: false,
        phrases: [
            'margin',
            'revenue',
            'arr',
            'mrr',
            'million',
            'forecast',
            'cfo',
            'discount',
            'concession',
            'budget overrun',
            'cash flow',
            'contract value',
        ],
    },
    {
        category: 'executive_board_deadline',
        label: 'board/executive deadline',
        weight: 0.08,
        criticalTrigger: true,
        phrases: [
            'board meeting',
            'board review',
            'board deck',
            'board chair',
            'deadline',
            'cutoff',
            'eod',
            'before friday',
            'before monday',
            'imminent',
            'overdue',
            'slipped',
        ],
    },
    {
        category: 'operational_outage_legal',
        label: 'critical operational/legal risk',
        weight: 0.09,
        criticalTrigger: true,
        phrases: [
            'outage',
            'sev-1',
            'sev1',
            'p0',
            'incident',
            'legal',
            'lawsuit',
            'regulatory',
            'sla breach',
            'downtime',
        ],
    },
];

function hasDollarStake(text: string): boolean {
    const idx = text.indexOf('$');
    if (idx === -1 || idx + 1 >= text.length) {
        return false;
    }
    const nextCode = text.charCodeAt(idx + 1);
    return nextCode >= 48 && nextCode <= 57;
}

class UnionFind {
    private readonly parent: number[];

    constructor(size: number) {
        this.parent = new Array<number>(size);
        for (let i = 0; i < size; i++) {
            this.parent[i] = i;
        }
    }

    public Find(x: number): number {
        let root = x;
        while (this.parent[root] !== root) {
            root = this.parent[root];
        }
        let curr = x;
        while (this.parent[curr] !== root) {
            const next = this.parent[curr];
            this.parent[curr] = root;
            curr = next;
        }
        return root;
    }

    public Union(a: number, b: number): void {
        const ra = this.Find(a);
        const rb = this.Find(b);
        if (ra !== rb) {
            this.parent[rb] = ra;
        }
    }
}

function extractSpecificAnchorTokens(signal: CompoundSignalItem): string[] {
    const cleanSubject = SanitizeCompoundSignalText(signal.subject);
    const tokens = cleanSubject
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 4 && !GENERIC_SUBJECT_STOP_WORDS.has(t) && !/^\d+$/.test(t));
    const unique = new Set<string>();
    for (const t of tokens) {
        unique.add(t);
    }
    return Array.from(unique);
}

/**
 * Clusters eligible signals in linear time `O(n)` using disjoint-set union over:
 * 1. Explicit `linkedEntityName`
 * 2. Explicit `strategicPriorityName`
 * 3. Shared specific subject anchor tokens (only for signals lacking both explicit links,
 *    or matching an already-known explicit entity name in subject/summary).
 */
function clusterSignalsLinear(signals: readonly CompoundSignalItem[]): CompoundSignalItem[][] {
    const n = signals.length;
    if (n === 0) {
        return [];
    }
    const uf = new UnionFind(n);
    const firstIndexByKey = new Map<string, number>();

    const linkKey = (key: string, idx: number): void => {
        const prev = firstIndexByKey.get(key);
        if (prev !== undefined) {
            uf.Union(prev, idx);
        } else {
            firstIndexByKey.set(key, idx);
        }
    };

    // Pass 1: register explicit entity & strategic priority keys and collect known entity names
    const knownEntityNames = new Map<string, string>();
    for (let i = 0; i < n; i++) {
        const sig = signals[i];
        const entityNorm = normalizeKeyToken(sig.linkedEntityName);
        if (entityNorm) {
            linkKey(`entity:${entityNorm}`, i);
            knownEntityNames.set(entityNorm, sig.linkedEntityName!.trim());
        }
        const priorityNorm = normalizeKeyToken(sig.strategicPriorityName);
        if (priorityNorm) {
            linkKey(`priority:${priorityNorm}`, i);
        }
    }

    // Pass 2: link unlinked signals that mention a known entity name OR share a specific subject anchor token
    const tokenFrequency = new Map<string, number>();
    const unlinkedTokensByIndex = new Map<number, string[]>();

    for (let i = 0; i < n; i++) {
        const sig = signals[i];
        const hasExplicit =
            Boolean(normalizeKeyToken(sig.linkedEntityName)) ||
            Boolean(normalizeKeyToken(sig.strategicPriorityName));

        if (!hasExplicit) {
            const haystack = `${SanitizeCompoundSignalText(sig.subject)} ${SanitizeCompoundSignalText(sig.summary)}`.toLowerCase();
            let linkedToKnown = false;
            for (const entityNorm of knownEntityNames.keys()) {
                if (entityNorm.length >= 3 && ContainsWordBoundaryPhrase(haystack, entityNorm)) {
                    linkKey(`entity:${entityNorm}`, i);
                    linkedToKnown = true;
                }
            }
            if (!linkedToKnown) {
                const tokens = extractSpecificAnchorTokens(sig);
                unlinkedTokensByIndex.set(i, tokens);
                for (const tok of tokens) {
                    tokenFrequency.set(tok, (tokenFrequency.get(tok) ?? 0) + 1);
                }
            }
        }
    }

    for (const [idx, tokens] of unlinkedTokensByIndex) {
        // Only merge on specific subject tokens shared by at least 2 unlinked signals
        let bestToken: string | null = null;
        for (const tok of tokens) {
            if ((tokenFrequency.get(tok) ?? 0) >= 2) {
                if (!bestToken || tok.length > bestToken.length) {
                    bestToken = tok;
                }
            }
        }
        if (bestToken) {
            linkKey(`topic:${bestToken}`, idx);
        }
    }

    const clustersByRoot = new Map<number, CompoundSignalItem[]>();
    for (let i = 0; i < n; i++) {
        const root = uf.Find(i);
        const bucket = clustersByRoot.get(root) ?? [];
        bucket.push(signals[i]);
        clustersByRoot.set(root, bucket);
    }

    return Array.from(clustersByRoot.values());
}

function getCanonicalSenderKey(signal: CompoundSignalItem): string {
    const email = signal.senderEmail?.trim().toLowerCase();
    if (email) {
        return email;
    }
    return SanitizeCompoundSignalText(signal.senderName).toLowerCase() || signal.id.toLowerCase();
}

function deriveSharedTheme(cluster: readonly CompoundSignalItem[]): string {
    const entityCounts = new Map<string, { display: string; count: number }>();
    const priorityCounts = new Map<string, { display: string; count: number }>();

    for (const sig of cluster) {
        const entClean = SanitizeCompoundSignalText(sig.linkedEntityName);
        if (entClean) {
            const k = entClean.toLowerCase();
            const existing = entityCounts.get(k);
            entityCounts.set(k, { display: existing?.display ?? entClean, count: (existing?.count ?? 0) + 1 });
        }
        const prioClean = SanitizeCompoundSignalText(sig.strategicPriorityName);
        if (prioClean) {
            const k = prioClean.toLowerCase();
            const existing = priorityCounts.get(k);
            priorityCounts.set(k, { display: existing?.display ?? prioClean, count: (existing?.count ?? 0) + 1 });
        }
    }

    const topEntity = Array.from(entityCounts.values()).sort((a, b) => b.count - a.count)[0]?.display ?? null;
    const topPriority = Array.from(priorityCounts.values()).sort((a, b) => b.count - a.count)[0]?.display ?? null;

    if (topEntity && topPriority && topEntity.toLowerCase() !== topPriority.toLowerCase()) {
        return `${topEntity} — ${topPriority}`;
    }
    if (topEntity) {
        return topEntity;
    }
    if (topPriority) {
        return topPriority;
    }
    const firstSubject = SanitizeCompoundSignalText(cluster[0]?.subject);
    return firstSubject.slice(0, 80) || 'Compound Signal Cluster';
}

interface DeterministicClusterEvaluation {
    compoundScore: number;
    severity: CompoundEscalationSeverity;
    matchedRiskLabels: string[];
    distinctSenders: string[];
    distinctDepartments: string[];
    sharedTheme: string;
}

function scoreClusterDeterministically(
    cluster: readonly CompoundSignalItem[],
    minCompoundScore: number
): DeterministicClusterEvaluation {
    const senderMap = new Map<string, string>();
    const deptSet = new Set<string>();
    const deptDisplay: string[] = [];

    let hasEntity = false;
    let hasPriority = false;
    let hasFinancialDollarStake = false;
    const matchedCategories = new Map<string, { label: string; weight: number; criticalTrigger: boolean }>();

    for (const sig of cluster) {
        const senderKey = getCanonicalSenderKey(sig);
        if (!senderMap.has(senderKey)) {
            const displayName =
                SanitizeCompoundSignalText(sig.senderName) ||
                SanitizeCompoundSignalText(sig.senderEmail) ||
                'Unknown Sender';
            senderMap.set(senderKey, displayName);
        }
        const deptClean = SanitizeCompoundSignalText(sig.department);
        if (deptClean) {
            const deptLower = deptClean.toLowerCase();
            if (!deptSet.has(deptLower)) {
                deptSet.add(deptLower);
                deptDisplay.push(deptClean);
            }
        }
        if (SanitizeCompoundSignalText(sig.linkedEntityName)) {
            hasEntity = true;
        }
        if (SanitizeCompoundSignalText(sig.strategicPriorityName)) {
            hasPriority = true;
        }

        const sanitizedSubject = SanitizeCompoundSignalText(sig.subject);
        const sanitizedSummary = SanitizeCompoundSignalText(sig.summary);
        const sanitizedKeywords = (sig.riskKeywords ?? [])
            .map((k) => SanitizeCompoundSignalText(k))
            .filter(Boolean)
            .join(' ');
        const combinedText = `${sanitizedSubject} ${sanitizedSummary} ${sanitizedKeywords}`;
        const combinedLower = combinedText.toLowerCase();

        if (hasDollarStake(combinedText)) {
            hasFinancialDollarStake = true;
        }

        for (const cat of COMPOUND_RISK_CATEGORIES) {
            if (matchedCategories.has(cat.category)) {
                continue;
            }
            for (const phrase of cat.phrases) {
                if (ContainsWordBoundaryPhrase(combinedLower, phrase)) {
                    matchedCategories.set(cat.category, {
                        label: cat.label,
                        weight: cat.weight,
                        criticalTrigger: cat.criticalTrigger,
                    });
                    break;
                }
            }
        }
    }

    const signalCount = cluster.length;
    const distinctSenders = Array.from(senderMap.values());
    const distinctSenderCount = distinctSenders.length;
    const distinctDeptCount = deptDisplay.length;

    // 1. Signal volume component (bounded up to 0.38)
    const volumeScore =
        signalCount >= 4 ? 0.38 : signalCount === 3 ? 0.34 : signalCount === 2 ? 0.24 : 0.12;

    // 2. Cross-sender & cross-department convergence (bounded up to 0.34)
    const senderScore =
        distinctSenderCount >= 3 ? 0.20 : distinctSenderCount === 2 ? 0.15 : 0.04;
    const deptScore =
        distinctDeptCount >= 3 ? 0.14 : distinctDeptCount === 2 ? 0.09 : 0;

    // 3. Entity & strategic priority anchoring (bounded up to 0.14)
    const anchorScore = (hasEntity ? 0.07 : 0) + (hasPriority ? 0.07 : 0);

    // 4. Risk & financial stakes across signals (bounded up to 0.30)
    let riskScore = 0;
    let hasCriticalTrigger = false;
    const matchedRiskLabels: string[] = [];
    for (const cat of matchedCategories.values()) {
        riskScore += cat.weight;
        matchedRiskLabels.push(cat.label);
        if (cat.criticalTrigger) {
            hasCriticalTrigger = true;
        }
    }
    if (hasFinancialDollarStake) {
        riskScore += 0.05;
    }
    riskScore = Math.min(0.30, riskScore);

    // Prevent purely benign chatter with zero risk signals from crossing the escalation threshold
    const rawTotal =
        matchedCategories.size === 0 && !hasFinancialDollarStake
            ? Math.min(0.55, volumeScore + senderScore + deptScore + anchorScore)
            : volumeScore + senderScore + deptScore + anchorScore + riskScore;

    const compoundScore = Number(Math.min(1, Math.max(0, rawTotal)).toFixed(2));
    const severity: CompoundEscalationSeverity =
        compoundScore >= 0.85 ||
        (compoundScore >= minCompoundScore &&
            ((distinctDeptCount >= 3 && matchedCategories.size >= 2) ||
                (hasCriticalTrigger && hasFinancialDollarStake && matchedCategories.size >= 2)))
            ? 'Critical'
            : 'High';

    return {
        compoundScore,
        severity,
        matchedRiskLabels,
        distinctSenders,
        distinctDepartments: deptDisplay,
        sharedTheme: deriveSharedTheme(cluster),
    };
}

function truncateToMaxLength(text: string, maxLen: number): string {
    if (text.length <= maxLen) {
        return text;
    }
    const slice = text.slice(0, Math.max(0, maxLen - 3)).trimEnd();
    return `${slice}...`;
}

function formatProactiveSmsBody(params: {
    severity: CompoundEscalationSeverity;
    sharedTheme: string;
    signalCount: number;
    distinctSenders: readonly string[];
    distinctDepartments: readonly string[];
    matchedRiskLabels: readonly string[];
    llmSmsHeadline?: string | null;
}): string {
    const safeTheme = SanitizeCompoundSignalText(params.sharedTheme) || 'Compound Alert';
    const prefix = `[CoS ${params.severity} Alert]`;
    const suffix = 'Full brief in Home Thread.';

    if (params.llmSmsHeadline) {
        const cleanHeadline = SanitizeCompoundSignalText(params.llmSmsHeadline);
        if (cleanHeadline) {
            const candidate = `${prefix} ${cleanHeadline} ${suffix}`;
            return truncateToMaxLength(candidate, MAX_PROACTIVE_SMS_BODY_LENGTH);
        }
    }

    const senderPreview =
        params.distinctSenders.length <= 3
            ? params.distinctSenders.join(', ')
            : `${params.distinctSenders.slice(0, 2).join(', ')} +${params.distinctSenders.length - 2} more`;
    const deptPart =
        params.distinctDepartments.length >= 2
            ? ` across ${params.distinctDepartments.slice(0, 3).join('/')}`
            : '';
    const riskPart =
        params.matchedRiskLabels.length > 0
            ? ` converging on ${params.matchedRiskLabels.slice(0, 3).join(', ')}`
            : ' requiring immediate attention';

    const full = `${prefix} ${safeTheme}: ${params.signalCount} unread signals (${senderPreview})${deptPart}${riskPart}. ${suffix}`;
    if (full.length <= MAX_PROACTIVE_SMS_BODY_LENGTH) {
        return full;
    }
    const compact = `${prefix} ${safeTheme}: ${params.signalCount} unread signals (${senderPreview})${riskPart}. ${suffix}`;
    if (compact.length <= MAX_PROACTIVE_SMS_BODY_LENGTH) {
        return compact;
    }
    const maxBody = MAX_PROACTIVE_SMS_BODY_LENGTH - suffix.length - 1;
    const trimmedMain = truncateToMaxLength(`${prefix} ${safeTheme}: ${params.signalCount} unread signals (${senderPreview})${riskPart}`, maxBody);
    return truncateToMaxLength(`${trimmedMain} ${suffix}`, MAX_PROACTIVE_SMS_BODY_LENGTH);
}

function formatHomeThreadCompoundBrief(params: {
    severity: CompoundEscalationSeverity;
    sharedTheme: string;
    compoundScore: number;
    distinctSenders: readonly string[];
    distinctDepartments: readonly string[];
    matchedRiskLabels: readonly string[];
    signals: readonly CompoundSignalItem[];
    llmBottomLine?: string | null;
    llmRecommendedActions?: readonly string[] | null;
}): string {
    const safeTheme = SanitizeCompoundSignalText(params.sharedTheme) || 'Compound Escalation';
    const deptText =
        params.distinctDepartments.length > 0 ? params.distinctDepartments.join(', ') : 'Multiple teams';
    const riskText =
        params.matchedRiskLabels.length > 0
            ? params.matchedRiskLabels.join(', ')
            : 'converging operational risk';
    const bottomLine =
        params.llmBottomLine && SanitizeCompoundSignalText(params.llmBottomLine)
            ? SanitizeCompoundSignalText(params.llmBottomLine)
            : `${params.signals.length} unread signals from ${params.distinctSenders.length} distinct senders (${deptText}) converged around ${safeTheme}, flagging ${riskText}.`;

    const lines: string[] = [
        `### Compound Signal Escalation (${params.severity}) — ${safeTheme}`,
        '',
        `> **Bottom Line:** ${bottomLine}`,
        '',
        `- **Signals Correlated:** ${params.signals.length} unread items`,
        `- **Distinct Senders:** ${params.distinctSenders.map((s) => SanitizeCompoundSignalText(s)).join(', ')}`,
        `- **Departments:** ${deptText}`,
        `- **Compound Risk Score:** ${Math.round(params.compoundScore * 100)}% (${params.severity})`,
        '',
        '#### Evidence (Unread Signals)',
        '',
    ];

    const sortedSignals = [...params.signals].sort(
        (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime()
    );
    for (const sig of sortedSignals) {
        const sender = SanitizeCompoundSignalText(sig.senderName) || 'Unknown';
        const dept = SanitizeCompoundSignalText(sig.department);
        const subject = SanitizeCompoundSignalText(sig.subject) || '(no subject)';
        const summary = SanitizeCompoundSignalText(sig.summary);
        const timeIso =
            sig.occurredAt instanceof Date && Number.isFinite(sig.occurredAt.getTime())
                ? sig.occurredAt.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
                : '';
        const safeUrl = SanitizeHttpOrHttpsUrl(sig.deepLinkUrl);

        const headerParts = [`**${sender}**${dept ? ` (${dept})` : ''}`];
        if (timeIso) {
            headerParts.push(timeIso);
        }
        headerParts.push(`_${subject}_`);
        if (safeUrl) {
            headerParts.push(`[View Source](${safeUrl})`);
        }
        lines.push(`- ${headerParts.join(' · ')}`);
        if (summary) {
            lines.push(`  - ${summary}`);
        }
    }

    const actions =
        params.llmRecommendedActions && params.llmRecommendedActions.length > 0
            ? params.llmRecommendedActions
                  .map((a) => SanitizeCompoundSignalText(a))
                  .filter(Boolean)
            : [
                  `Review the ${params.signals.length} correlated unread threads for ${safeTheme} and align ${params.distinctSenders.slice(0, 3).join(', ')} on a single recovery owner.`,
                  `Confirm immediate mitigation before the next executive or board checkpoint.`,
              ];

    lines.push('', '#### Recommended Actions', '');
    for (const action of actions) {
        lines.push(`- ${action}`);
    }

    lines.push(
        '',
        '*Observed external summary — sanitized passive content. Provenance: Observed Work Activity + Proactive SMS Escalation.*'
    );

    return lines.join('\n');
}

/**
 * Evaluates a set of observed work signals within the policy's rolling `windowHours` window,
 * excludes already-read items when `unreadOnly: true`, clusters correlated items in linear time
 * `O(n)`, scores compound cross-sender/cross-department risk, optionally invokes an LLM synthesizer
 * seam, and returns structured {@link CompoundEscalationAssessment} objects ordered highest score first.
 */
export async function EvaluateCompoundUnreadSignals(
    signals: readonly CompoundSignalItem[],
    policy?: Partial<ProactiveSmsEscalationPolicy> | ProactiveSmsEscalationPolicy | null,
    options?: EvaluateCompoundUnreadSignalsOptions
): Promise<CompoundEscalationAssessment[]> {
    const safePolicy = NormalizeProactiveSmsEscalationPolicy(policy);
    const now = options?.now ?? new Date();
    const nowMs = now.getTime();
    const windowStartMs = nowMs - safePolicy.windowHours * 60 * 60 * 1000;

    // 1. O(n) rolling-window, unread-only, and duplicate-ID filter
    const eligible: CompoundSignalItem[] = [];
    const seenIds = new Set<string>();
    for (const sig of signals) {
        const cleanId = sig.id?.trim();
        if (!cleanId || seenIds.has(cleanId)) {
            continue;
        }
        if (safePolicy.unreadOnly && sig.isUnread === false) {
            continue;
        }
        const ts = sig.occurredAt instanceof Date ? sig.occurredAt.getTime() : Number.NaN;
        if (!Number.isFinite(ts) || ts < windowStartMs || ts > nowMs) {
            continue;
        }
        seenIds.add(cleanId);
        eligible.push(sig);
    }

    if (eligible.length === 0) {
        return [];
    }

    // 2. O(n) clustering
    const clusters = clusterSignalsLinear(eligible);
    const assessments: CompoundEscalationAssessment[] = [];

    for (const cluster of clusters) {
        const det = scoreClusterDeterministically(cluster, safePolicy.minCompoundScore);
        const signalIds = cluster.map((s) => s.id.trim()).sort();
        let sharedTheme = det.sharedTheme;
        let compoundScore = det.compoundScore;
        let severity = det.severity;
        let llmSmsHeadline: string | null = null;
        let llmBottomLine: string | null = null;
        let llmRecommendedActions: readonly string[] | null = null;

        let shouldEscalate = false;
        let reason = 'below_min_compound_score';

        if (!safePolicy.enabled) {
            shouldEscalate = false;
            reason = 'policy_disabled';
        } else if (cluster.length < safePolicy.minDistinctSignals) {
            shouldEscalate = false;
            reason = 'below_min_distinct_signals';
        } else if (det.distinctSenders.length < safePolicy.minDistinctSenders) {
            shouldEscalate = false;
            reason = 'below_min_distinct_senders';
        } else {
            // Structurally eligible — invoke optional LLM synthesizer if provided
            let llmOverride: CompoundSignalLlmSynthesisResult | null = null;
            if (options?.llmSynthesizer) {
                try {
                    llmOverride = await options.llmSynthesizer({
                        clusterTheme: det.sharedTheme,
                        signals: cluster,
                        deterministicScore: det.compoundScore,
                        deterministicSeverity: det.severity,
                    });
                } catch {
                    // Fail safely back to deterministic scoring if the optional LLM hook errors
                    llmOverride = null;
                }
            }

            if (llmOverride) {
                if (typeof llmOverride.sharedTheme === 'string' && SanitizeCompoundSignalText(llmOverride.sharedTheme)) {
                    sharedTheme = SanitizeCompoundSignalText(llmOverride.sharedTheme);
                }
                if (typeof llmOverride.compoundScore === 'number' && Number.isFinite(llmOverride.compoundScore)) {
                    compoundScore = Number(Math.min(1, Math.max(0, llmOverride.compoundScore)).toFixed(2));
                }
                if (llmOverride.severity === 'High' || llmOverride.severity === 'Critical') {
                    severity = llmOverride.severity;
                }
                if (typeof llmOverride.smsHeadline === 'string') {
                    llmSmsHeadline = llmOverride.smsHeadline;
                }
                if (typeof llmOverride.executiveBottomLine === 'string') {
                    llmBottomLine = llmOverride.executiveBottomLine;
                }
                if (Array.isArray(llmOverride.recommendedActions)) {
                    llmRecommendedActions = llmOverride.recommendedActions;
                }
            }

            if (llmOverride && llmOverride.shouldEscalate === false) {
                shouldEscalate = false;
                reason = SanitizeCompoundSignalText(llmOverride.reason) || 'suppressed_by_synthesizer';
            } else if (compoundScore >= safePolicy.minCompoundScore) {
                shouldEscalate = true;
                reason =
                    (llmOverride?.reason && SanitizeCompoundSignalText(llmOverride.reason)) ||
                    `compound_risk_threshold_exceeded:${cluster.length}_signals_${det.distinctSenders.length}_senders`;
            } else {
                shouldEscalate = false;
                reason = 'below_min_compound_score';
            }
        }

        const fingerprint = ComputeCompoundSignalFingerprint(signalIds, sharedTheme);
        const smsBody = formatProactiveSmsBody({
            severity,
            sharedTheme,
            signalCount: cluster.length,
            distinctSenders: det.distinctSenders,
            distinctDepartments: det.distinctDepartments,
            matchedRiskLabels: det.matchedRiskLabels,
            llmSmsHeadline,
        });
        const homeThreadBriefMarkdown = formatHomeThreadCompoundBrief({
            severity,
            sharedTheme,
            compoundScore,
            distinctSenders: det.distinctSenders,
            distinctDepartments: det.distinctDepartments,
            matchedRiskLabels: det.matchedRiskLabels,
            signals: cluster,
            llmBottomLine,
            llmRecommendedActions,
        });

        assessments.push({
            shouldEscalate,
            reason,
            severity,
            compoundScore,
            sharedTheme,
            distinctSenders: det.distinctSenders,
            signalIds,
            smsBody,
            homeThreadBriefMarkdown,
            fingerprint,
        });
    }

    assessments.sort((a, b) => b.compoundScore - a.compoundScore);
    return assessments;
}

// =============================================================================
// Proactive SMS Delivery & Policy-Gated Dispatcher
// =============================================================================

/** Outcome returned by {@link IProactiveSmsEscalationDelivery.SendOwnerSmsAlert}. */
export interface ProactiveSmsAlertSendResult {
    sent: boolean;
    externalMessageId?: string | null;
    errorMessage?: string;
}

/** Injectable delivery adapter for sending proactive owner SMS alerts and mirroring briefs to the Home Thread. */
export interface IProactiveSmsEscalationDelivery {
    SendOwnerSmsAlert(params: {
        ownerUser: UserInfo;
        agentId: string;
        assessment: CompoundEscalationAssessment;
        smsBody: string;
        now: Date;
    }): Promise<ProactiveSmsAlertSendResult>;
    PostHomeThreadCompoundBrief(params: {
        ownerUser: UserInfo;
        agentId: string;
        assessment: CompoundEscalationAssessment;
        markdownBrief: string;
        sourceTypeId: string;
        smsSourceTypeId: string;
        smsDispatched: boolean;
        now: Date;
    }): Promise<string | null>;
}

/** Rolling per-user daily SMS count and recent deduplication fingerprint snapshot. */
export interface ProactiveSmsEscalationUsageState {
    /** UTC calendar date key (`YYYY-MM-DD`) corresponding to `smsSentToday`. */
    dateKey: string;
    /** Number of proactive compound SMS alerts already sent on `dateKey`. */
    smsSentToday: number;
    /**
     * Fingerprints already dispatched within `dedupWindowHours`:
     * - `ReadonlySet<string>`: treats any contained fingerprint as active within the dedup window.
     * - `ReadonlyMap<string, Date>`: checks whether `now - dispatchedAt < dedupWindowHours`.
     */
    seenFingerprints: ReadonlySet<string> | ReadonlyMap<string, Date>;
}

/** Machine-readable dispatch status returned by {@link DispatchProactiveSmsEscalation}. */
export type CompoundSmsDispatchStatus =
    | 'Sent'
    | 'SkippedPolicyDisabled'
    | 'SkippedPolicyCeiling'
    | 'SkippedNotEscalatable'
    | 'DeferredQuietHours'
    | 'SkippedDailyCap'
    | 'SkippedDuplicate'
    | 'DeliveryFailed';

/** Options accepted by {@link DispatchProactiveSmsEscalation}. */
export interface DispatchProactiveSmsEscalationOptions {
    ownerUser: UserInfo;
    agentId: string;
    assessment: CompoundEscalationAssessment;
    policy: Partial<ProactiveSmsEscalationPolicy> | ProactiveSmsEscalationPolicy;
    /** Optional user-policy ceiling snapshot; when supplied, intersected fail-closed (`Status === 'Active'` and `smsChannelEnabled === true`). */
    userPolicyCeiling?: UserPolicyCeilingSnapshot | null;
    usageState: ProactiveSmsEscalationUsageState;
    delivery: IProactiveSmsEscalationDelivery;
    now?: Date;
    /** Optional callback invoked after successful dispatch so callers can persist fingerprint & SMS count. */
    onRecordDispatch?: (record: {
        fingerprint: string;
        smsSent: boolean;
        homeThreadDetailId: string | null;
        dispatchedAt: Date;
    }) => Promise<void> | void;
}

/** Result returned by {@link DispatchProactiveSmsEscalation}. */
export interface DispatchProactiveSmsEscalationResult {
    status: CompoundSmsDispatchStatus;
    smsSent: boolean;
    homeThreadPosted: boolean;
    homeThreadDetailId: string | null;
    externalSmsId: string | null;
    reason: string;
    fingerprint: string;
    provenance: {
        homeThreadSourceTypeId: string;
        smsSourceTypeId: string;
    };
}

function isFingerprintDateMap(
    seenFingerprints: ReadonlySet<string> | ReadonlyMap<string, Date>
): seenFingerprints is ReadonlyMap<string, Date> {
    return typeof (seenFingerprints as ReadonlyMap<string, Date>).get === 'function';
}

function isFingerprintInDedupWindow(
    seenFingerprints: ReadonlySet<string> | ReadonlyMap<string, Date>,
    fingerprint: string,
    now: Date,
    dedupWindowHours: number
): boolean {
    if (isFingerprintDateMap(seenFingerprints)) {
        const seenAt = seenFingerprints.get(fingerprint);
        if (!seenAt || !(seenAt instanceof Date) || !Number.isFinite(seenAt.getTime())) {
            return false;
        }
        const elapsedMs = now.getTime() - seenAt.getTime();
        return elapsedMs >= 0 && elapsedMs < dedupWindowHours * 60 * 60 * 1000;
    }
    return seenFingerprints.has(fingerprint);
}

/**
 * Policy-gated dispatcher for a {@link CompoundEscalationAssessment}.
 *
 * Fail-closed gate sequence:
 * 1. Policy & `UserPolicyCeilingSnapshot` check (`enabled`, `Status === 'Active'`, `smsChannelEnabled === true`).
 * 2. Assessment `shouldEscalate === true` check.
 * 3. SHA-256 fingerprint deduplication within `dedupWindowHours`.
 * 4. Rolling UTC-day SMS cap (`maxSmsPerDay`).
 * 5. Timezone-aware quiet-hours deferral (`quietHoursStart` → `quietHoursEnd`) unless
 *    `overrideQuietHoursForCritical === true` and `severity === 'Critical'`.
 * 6. Outbound SMS dispatch (`SendOwnerSmsAlert`, strictly <= 300 chars) + Home Thread brief mirror
 *    (`PostHomeThreadCompoundBrief`) stamped with `OBSERVED_WORK_ACTIVITY` / `SMS` provenance.
 */
export async function DispatchProactiveSmsEscalation(
    options: DispatchProactiveSmsEscalationOptions
): Promise<DispatchProactiveSmsEscalationResult> {
    const now = options.now ?? new Date();
    const provenance = {
        homeThreadSourceTypeId: OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
        smsSourceTypeId: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS,
    };

    const normalizedRaw = NormalizeProactiveSmsEscalationPolicy(options.policy);
    const hasCeilingArg = options.userPolicyCeiling !== undefined;
    const effectivePolicy = hasCeilingArg
        ? ResolveEffectiveProactiveSmsEscalationPolicy(options.userPolicyCeiling, normalizedRaw)
        : normalizedRaw;

    if (!normalizedRaw.enabled) {
        return {
            status: 'SkippedPolicyDisabled',
            smsSent: false,
            homeThreadPosted: false,
            homeThreadDetailId: null,
            externalSmsId: null,
            reason: 'Proactive SMS escalation is disabled in policy (opt-in required).',
            fingerprint: options.assessment.fingerprint,
            provenance,
        };
    }

    if (!effectivePolicy.enabled) {
        return {
            status: 'SkippedPolicyCeiling',
            smsSent: false,
            homeThreadPosted: false,
            homeThreadDetailId: null,
            externalSmsId: null,
            reason: 'User policy ceiling blocked proactive SMS escalation (policy inactive or verified SMS channel disabled).',
            fingerprint: options.assessment.fingerprint,
            provenance,
        };
    }

    if (!options.assessment.shouldEscalate) {
        return {
            status: 'SkippedNotEscalatable',
            smsSent: false,
            homeThreadPosted: false,
            homeThreadDetailId: null,
            externalSmsId: null,
            reason: options.assessment.reason || 'Assessment did not meet compound escalation threshold.',
            fingerprint: options.assessment.fingerprint,
            provenance,
        };
    }

    if (
        isFingerprintInDedupWindow(
            options.usageState.seenFingerprints,
            options.assessment.fingerprint,
            now,
            effectivePolicy.dedupWindowHours
        )
    ) {
        return {
            status: 'SkippedDuplicate',
            smsSent: false,
            homeThreadPosted: false,
            homeThreadDetailId: null,
            externalSmsId: null,
            reason: `Cluster fingerprint already escalated within the ${effectivePolicy.dedupWindowHours}h deduplication window.`,
            fingerprint: options.assessment.fingerprint,
            provenance,
        };
    }

    const todayKey = FormatUtcDateKey(now);
    const sentToday =
        options.usageState.dateKey === todayKey && Number.isFinite(options.usageState.smsSentToday)
            ? Math.max(0, Math.floor(options.usageState.smsSentToday))
            : 0;
    if (sentToday >= effectivePolicy.maxSmsPerDay) {
        return {
            status: 'SkippedDailyCap',
            smsSent: false,
            homeThreadPosted: false,
            homeThreadDetailId: null,
            externalSmsId: null,
            reason: `Daily proactive SMS cap (${effectivePolicy.maxSmsPerDay}) reached for ${todayKey}.`,
            fingerprint: options.assessment.fingerprint,
            provenance,
        };
    }

    const inQuietHours = IsWithinQuietHours(
        now,
        effectivePolicy.quietHoursStart,
        effectivePolicy.quietHoursEnd,
        effectivePolicy.timezone
    );
    const canBypassQuietHours =
        effectivePolicy.overrideQuietHoursForCritical && options.assessment.severity === 'Critical';
    if (inQuietHours && !canBypassQuietHours) {
        return {
            status: 'DeferredQuietHours',
            smsSent: false,
            homeThreadPosted: false,
            homeThreadDetailId: null,
            externalSmsId: null,
            reason: `Deferred during quiet hours (${effectivePolicy.quietHoursStart}–${effectivePolicy.quietHoursEnd} ${effectivePolicy.timezone}).`,
            fingerprint: options.assessment.fingerprint,
            provenance,
        };
    }

    const safeSmsBody = truncateToMaxLength(
        SanitizeCompoundSignalText(options.assessment.smsBody),
        MAX_PROACTIVE_SMS_BODY_LENGTH
    );

    const smsResult = await options.delivery.SendOwnerSmsAlert({
        ownerUser: options.ownerUser,
        agentId: options.agentId,
        assessment: options.assessment,
        smsBody: safeSmsBody,
        now,
    });

    if (!smsResult.sent) {
        return {
            status: 'DeliveryFailed',
            smsSent: false,
            homeThreadPosted: false,
            homeThreadDetailId: null,
            externalSmsId: smsResult.externalMessageId ?? null,
            reason: smsResult.errorMessage || 'SMS delivery adapter reported failure.',
            fingerprint: options.assessment.fingerprint,
            provenance,
        };
    }

    const homeThreadDetailId = await options.delivery.PostHomeThreadCompoundBrief({
        ownerUser: options.ownerUser,
        agentId: options.agentId,
        assessment: options.assessment,
        markdownBrief: options.assessment.homeThreadBriefMarkdown,
        sourceTypeId: provenance.homeThreadSourceTypeId,
        smsSourceTypeId: provenance.smsSourceTypeId,
        smsDispatched: true,
        now,
    });

    if (options.onRecordDispatch) {
        await options.onRecordDispatch({
            fingerprint: options.assessment.fingerprint,
            smsSent: true,
            homeThreadDetailId,
            dispatchedAt: now,
        });
    }

    return {
        status: 'Sent',
        smsSent: true,
        homeThreadPosted: Boolean(homeThreadDetailId),
        homeThreadDetailId,
        externalSmsId: smsResult.externalMessageId ?? null,
        reason: options.assessment.reason,
        fingerprint: options.assessment.fingerprint,
        provenance,
    };
}

/**
 * Helper writing a sanitized compound-signal escalation brief into the owner's durable Home Thread
 * strictly under `ownerUser`'s identity, stamped with `OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID` so
 * human UI bubbles render clean CommonMark (zero `<untrusted_external_data>` XML) while
 * `ConversationEngine.AssembleContextWindow` automatically applies untrusted-data framing on
 * future LLM turns.
 */
export async function PostCompoundBriefToHomeThread(params: {
    ownerUser: UserInfo;
    agentId: string;
    markdownBrief: string;
    sourceTypeId?: string;
    provider?: IMetadataProvider;
}): Promise<string | null> {
    const agentId = params.agentId.trim();
    if (!agentId) {
        return null;
    }
    const home = await ResolveOrCreateHomeConversation({
        userId: params.ownerUser.ID,
        agentId,
        contextUser: params.ownerUser,
        provider: params.provider,
    });
    const md =
        params.provider ??
        (params.ownerUser.OwningProvider as IMetadataProvider | undefined) ??
        Metadata.Provider; // global-provider-ok: fallback when caller does not supply an explicit provider
    const detail = await md.GetEntityObject<MJConversationDetailEntityExtended>(
        'MJ: Conversation Details',
        params.ownerUser
    );
    if (typeof detail.MarkServerAuthoredReply === 'function') {
        detail.MarkServerAuthoredReply();
    }
    detail.ConversationID = home.conversationId;
    detail.UserID = params.ownerUser.ID;
    detail.AgentID = agentId;
    detail.Role = 'AI';
    detail.Message = params.markdownBrief;
    detail.SourceTypeID = params.sourceTypeId ?? OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID;
    detail.Status = 'Complete';
    const saved = await detail.Save();
    if (!saved) {
        throw new Error(
            `Failed to post compound escalation brief to Home Thread: ${
                detail.LatestResult?.CompleteMessage ?? 'unknown error'
            }`
        );
    }
    return detail.ID;
}
