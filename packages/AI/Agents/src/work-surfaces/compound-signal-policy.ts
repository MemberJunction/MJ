/**
 * @fileoverview Policy schema, safe-by-default normalization, fail-closed user-policy ceiling
 * intersection, timezone-aware quiet-hours evaluation, and shared signal/assessment contracts for
 * Chief of Staff compound unread-signal synthesis and proactive owner SMS escalation.
 *
 * Security invariants:
 * - Strictly opt-in (`enabled: false` by default).
 * - Fail-closed intersection with `UserPolicyCeilingSnapshot` (`Status === 'Active'` and
 *   `smsChannelEnabled === true`).
 * - Single-signal suppression (`minDistinctSignals` clamped `[2, 10]`, `minDistinctSenders` clamped `[2, 10]`).
 * - Unread-only gating (`unreadOnly: true` excludes any signal where `isUnread === false`).
 *
 * @module @memberjunction/ai-agents
 */

import { SafeJSONParse } from '@memberjunction/global';
import type { UserPolicyCeilingSnapshot } from './proactive-delegation-policy';

// =============================================================================
// Policy Configuration & Fail-Closed Resolution
// =============================================================================

/** Policy controlling Chief of Staff compound unread-signal synthesis and proactive owner SMS escalation. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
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

/** Minimum 1-hour correlation window so compound synthesis spans at least one executive meeting block. */
const MIN_WINDOW_HOURS = 1;
/** Maximum 48-hour (2-day) correlation window so stale multi-day inbox threads are not misclassified as urgent real-time convergence. */
const MAX_WINDOW_HOURS = 48;
/** Minimum 2 distinct signals so a single unread email can never trigger compound multi-signal SMS escalation. */
const MIN_DISTINCT_SIGNALS = 2;
/** Maximum 10 distinct signals threshold so misconfigured policies remain achievable within a bounded executive workday. */
const MAX_DISTINCT_SIGNALS = 10;
/** Minimum 2 distinct senders so rapid follow-up messages from one sender cannot self-escalate to owner SMS. */
const MIN_DISTINCT_SENDERS = 2;
/** Maximum 10 distinct senders threshold matching the upper cluster quorum bound for executive leadership teams. */
const MAX_DISTINCT_SENDERS = 10;
/** Minimum 0.5 compound risk score floor so low-confidence or purely benign clusters never page the executive via SMS. */
const MIN_COMPOUND_SCORE = 0.5;
/** Maximum 1.0 normalized upper bound of the `[0, 1]` compound risk score scale. */
const MAX_COMPOUND_SCORE = 1.0;
/** Minimum 1 SMS/day when proactive SMS escalation is explicitly opted in. */
const MIN_SMS_PER_DAY = 1;
/** Maximum 20 SMS/day hard safety ceiling to prevent carrier throttling and executive alert fatigue from runaway configs. */
const MAX_SMS_PER_DAY = 20;
/** Minimum 1-hour fingerprint deduplication window so consecutive 15-minute attention passes never double-text the same cluster. */
const MIN_DEDUP_WINDOW_HOURS = 1;
/** Maximum 168-hour (7-day) deduplication lookback window capping rolling fingerprint memory to one calendar week. */
const MAX_DEDUP_WINDOW_HOURS = 168;

/** Hard character limit (two concise GSM/UCS-2 SMS segments) for outbound proactive owner SMS alerts. */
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
// Shared Signal & Assessment Contracts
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
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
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
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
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
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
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
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export type CompoundSignalLlmSynthesizer = (params: {
    clusterTheme: string;
    signals: readonly CompoundSignalItem[];
    deterministicScore: number;
    deterministicSeverity: CompoundEscalationSeverity;
}) => Promise<CompoundSignalLlmSynthesisResult | null> | CompoundSignalLlmSynthesisResult | null;

/** Options accepted by {@link EvaluateCompoundUnreadSignals}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface EvaluateCompoundUnreadSignalsOptions {
    /** Reference timestamp for the rolling `windowHours` filter (defaults to `new Date()`). */
    now?: Date;
    /** Optional LLM synthesis hook to refine theme, score, severity, or executive copy. */
    llmSynthesizer?: CompoundSignalLlmSynthesizer;
}
