/**
 * @fileoverview Chief of Staff Proactive Delegation policy normalization, user-policy ceiling
 * intersection, research opportunity extraction, deterministic SHA-256 fingerprinting, and
 * fail-closed triage.
 *
 * @module @memberjunction/ai-agents
 */

import { createHash } from 'crypto';
import type {
    MJAIAgentUserPolicyEntity,
    MJWorkActivityEntity,
} from '@memberjunction/core-entities';
import { SafeJSONParse } from '@memberjunction/global';
import {
    ContainsWordBoundaryPhrase,
    FormatUtcDateKey,
    SanitizeHttpOrHttpsUrl,
    SanitizeObservedTextForHomeThread,
} from './work-surface-types';
// =============================================================================
// Policy Configuration
// =============================================================================

/** Operating mode for proactive research opportunity handling. */
export type ProactiveDelegationMode = 'Off' | 'Propose' | 'AutoWithinBounds';

/** Policy controlling how Chief of Staff handles proactive research opportunities and strategic alignment alerts. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ProactiveDelegationPolicy {
/**
     * Safe-by-default operating mode:
     * - `'Off'`: Neither proposes nor auto-dispatches proactive research.
     * - `'Propose'` (default): Posts a concise 1-click proposal in the user's Home Thread; spends `$0` automatically.
     * - `'AutoWithinBounds'`: Opt-in mode that auto-dispatches allowlisted read-only sub-agents when strictly
     *   within budget & count caps (note: the sanitized research question is sent to `MJ: AI Agent Runs` and
     *   web search, leaving the owner-only `WorkActivity` boundary by explicit opt-in); degrades safely to
     *   `'ProposeToUser'` when a cap would be exceeded.
     */
    mode: ProactiveDelegationMode;
    /** Case-insensitive allowlist of read-only sub-agents permitted for proactive delegation. Wildcards (`*`) are rejected fail-closed. */
    allowedReadOnlySubAgents: string[];
    /** Hard per-run USD ceiling for any single auto-dispatched sub-agent run. */
    maxCostPerRunUSD: number;
    /** Hard rolling UTC-day USD ceiling across all auto-dispatched runs for one user. */
    maxDailyCostUSD: number;
    /** Hard rolling UTC-day count ceiling across all auto-dispatched runs for one user. */
    maxAutoRunsPerDay: number;
    /** Enables multi-day/multi-week Strategic Plan Divergence analysis for this user. */
    strategicDivergenceEnabled: boolean;
    /** Optional deduplication lookback window in hours (default 72h). */
    dedupWindowHours?: number;
}

/** Default allowlist containing only the read-only Research Agent orchestrator. */
export const DEFAULT_ALLOWED_READ_ONLY_SUB_AGENTS: readonly string[] = Object.freeze(['Research Agent']);

/** Safe-by-default proactive delegation policy (`mode: 'Propose'`, `$0.50` per-run, `$2.50`/day, `3` auto-runs/day). */
export const DEFAULT_PROACTIVE_DELEGATION_POLICY: Readonly<ProactiveDelegationPolicy> = Object.freeze({
    mode: 'Propose',
    allowedReadOnlySubAgents: ['Research Agent'],
    maxCostPerRunUSD: 0.5,
    maxDailyCostUSD: 2.5,
    maxAutoRunsPerDay: 3,
    strategicDivergenceEnabled: true,
    dedupWindowHours: 72,
});

const VALID_DELEGATION_MODES: ReadonlySet<ProactiveDelegationMode> = new Set<ProactiveDelegationMode>([
    'Off',
    'Propose',
    'AutoWithinBounds',
]);

/** Hard ceiling on per-run USD spend to prevent misconfigured policies from allowing unbounded single-run cost. */
const HARD_MAX_COST_PER_RUN_USD = 25;
/** Hard ceiling on daily USD spend per user to prevent runaway background delegation cost. */
const HARD_MAX_DAILY_COST_USD = 100;
/** Hard ceiling on daily auto-dispatched runs per user to bound background agent concurrency and noise. */
const HARD_MAX_AUTO_RUNS_PER_DAY = 50;
/** Default 72-hour deduplication lookback window covering multi-day follow-up threads without re-dispatching the same question. */
export const DEFAULT_DEDUP_WINDOW_HOURS = 72;

function sanitizePositiveNumber(value: number | undefined, fallback: number, hardMax: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fallback;
    }
    if (value <= 0) {
        return 0;
    }
    return Math.min(value, hardMax);
}

function sanitizeSubAgentAllowlist(list: readonly string[] | undefined): string[] {
    if (!Array.isArray(list)) {
        return [...DEFAULT_ALLOWED_READ_ONLY_SUB_AGENTS];
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of list) {
        if (typeof raw !== 'string') {
            continue;
        }
        const trimmed = raw.trim();
        // Fail-closed: never accept wildcards or empty names in the read-only allowlist.
        if (!trimmed || trimmed.includes('*')) {
            continue;
        }
        const normalized = trimmed.toLowerCase();
        if (!seen.has(normalized)) {
            seen.add(normalized);
            out.push(trimmed);
        }
    }
    return out;
}

/**
 * Normalizes a partial or JSON-serialized {@link ProactiveDelegationPolicy} against
 * {@link DEFAULT_PROACTIVE_DELEGATION_POLICY}, enforcing safe defaults, numeric clamps,
 * and fail-closed wildcard rejection on `allowedReadOnlySubAgents`.
 */
export function NormalizeProactiveDelegationPolicy(
    input?: Partial<ProactiveDelegationPolicy> | string | null
): ProactiveDelegationPolicy {
    let parsed: Partial<ProactiveDelegationPolicy> | null = null;
    if (typeof input === 'string') {
        const trimmed = input.trim();
        if (trimmed) {
            const obj = SafeJSONParse<Partial<ProactiveDelegationPolicy>>(trimmed);
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
                parsed = obj;
            }
        }
    } else if (input && typeof input === 'object') {
        parsed = input;
    }

    const rawMode = parsed?.mode;
    const mode: ProactiveDelegationMode =
        rawMode && VALID_DELEGATION_MODES.has(rawMode)
            ? rawMode
            : DEFAULT_PROACTIVE_DELEGATION_POLICY.mode;

    const allowedReadOnlySubAgents =
        parsed && 'allowedReadOnlySubAgents' in parsed
            ? sanitizeSubAgentAllowlist(parsed.allowedReadOnlySubAgents)
            : [...DEFAULT_PROACTIVE_DELEGATION_POLICY.allowedReadOnlySubAgents];

    const maxCostPerRunUSD = sanitizePositiveNumber(
        parsed?.maxCostPerRunUSD,
        DEFAULT_PROACTIVE_DELEGATION_POLICY.maxCostPerRunUSD,
        HARD_MAX_COST_PER_RUN_USD
    );
    const maxDailyCostUSD = sanitizePositiveNumber(
        parsed?.maxDailyCostUSD,
        DEFAULT_PROACTIVE_DELEGATION_POLICY.maxDailyCostUSD,
        HARD_MAX_DAILY_COST_USD
    );
    const maxAutoRunsPerDay = Math.floor(
        sanitizePositiveNumber(
            parsed?.maxAutoRunsPerDay,
            DEFAULT_PROACTIVE_DELEGATION_POLICY.maxAutoRunsPerDay,
            HARD_MAX_AUTO_RUNS_PER_DAY
        )
    );
    const strategicDivergenceEnabled =
        typeof parsed?.strategicDivergenceEnabled === 'boolean'
            ? parsed.strategicDivergenceEnabled
            : DEFAULT_PROACTIVE_DELEGATION_POLICY.strategicDivergenceEnabled;
    const dedupWindowHours = Math.max(
        1,
        Math.floor(
            sanitizePositiveNumber(parsed?.dedupWindowHours, DEFAULT_DEDUP_WINDOW_HOURS, 24 * 30) ||
                DEFAULT_DEDUP_WINDOW_HOURS
        )
    );

    return {
        mode,
        allowedReadOnlySubAgents,
        maxCostPerRunUSD,
        maxDailyCostUSD,
        maxAutoRunsPerDay,
        strategicDivergenceEnabled,
        dedupWindowHours,
    };
}

/** Narrowed projection of `MJAIAgentUserPolicyEntity` using derived entity field unions. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface UserPolicyCeilingSnapshot {
    Status: MJAIAgentUserPolicyEntity['Status'];
    CoordinationMode: MJAIAgentUserPolicyEntity['CoordinationMode'];
    /** Whether the user has an active, verified SMS communication channel enabled in policy. */
    smsChannelEnabled?: boolean;
}

/**
 * Resolves an effective {@link ProactiveDelegationPolicy} intersected with the user's active
 * `MJ: AI Agent User Policies` posture (strict allowlist for autonomous dispatch):
 * - Missing (`null`/`undefined`) user policy row → caps `'AutoWithinBounds'` down to `'Propose'` fail-closed.
 * - Paused or Disabled user policy → forces `mode: 'Off'` fail-closed.
 * - Any `CoordinationMode` other than `'Autonomous'` (such as `'Observer'` or `'Coordinator'`) → caps `'AutoWithinBounds'` down to `'Propose'`.
 */
export function ResolveEffectiveProactiveDelegationPolicy(
    userPolicy: UserPolicyCeilingSnapshot | null | undefined,
    override?: Partial<ProactiveDelegationPolicy> | string | null
): ProactiveDelegationPolicy {
    const normalized = NormalizeProactiveDelegationPolicy(override);
    if (!userPolicy) {
        return normalized.mode === 'AutoWithinBounds'
            ? { ...normalized, mode: 'Propose' }
            : normalized;
    }
    if (userPolicy.Status !== 'Active') {
        return { ...normalized, mode: 'Off' };
    }
    if (userPolicy.CoordinationMode !== 'Autonomous' && normalized.mode === 'AutoWithinBounds') {
        return { ...normalized, mode: 'Propose' };
    }
    return normalized;
}

/** Case-insensitive allowlist check rejecting blank names and wildcards fail-closed. */
export function IsSubAgentInReadOnlyAllowlist(
    subAgentName: string | null | undefined,
    policy: Pick<ProactiveDelegationPolicy, 'allowedReadOnlySubAgents'>
): boolean {
    const candidate = (subAgentName ?? '').trim().toLowerCase();
    if (!candidate || candidate.includes('*')) {
        return false;
    }
    return policy.allowedReadOnlySubAgents.some((allowed) => {
        const clean = (allowed ?? '').trim().toLowerCase();
        return clean.length > 0 && !clean.includes('*') && clean === candidate;
    });
}

// =============================================================================
// Opportunity Extraction & Triage
// =============================================================================

/** Origin category for a candidate proactive research opportunity. */
export type ProactiveOpportunitySourceKind =
    | 'MeetingTranscript'
    | 'MeetingNotes'
    | 'Email'
    | 'ChatMessage'
    | 'WorkActivity';

/** Research category assigned to a detected executive research opportunity. */
export type ProactiveResearchCategory =
    | 'MarketSizing'
    | 'CompetitiveIntelligence'
    | 'WorkforceAndIndustryStats'
    | 'Benchmarking'
    | 'RegulatoryOrPolicy'
    | 'GeneralResearch';

/** Unstructured source item scanned for unanswered executive research questions. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ProactiveOpportunityInput {
    sourceRecordId: string;
    sourceEntityId?: string | null;
    sourceKind: ProactiveOpportunitySourceKind;
    sourceTitle: string;
    /** Ephemeral text or summary to scan (sanitized; never persisted raw). */
    text: string;
    occurredAt: Date;
    deepLinkUrl?: string | null;
    askedBy?: string | null;
    activityKind?: MJWorkActivityEntity['ActivityKind'];
}

/** Structured research opportunity candidate ready for policy evaluation. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ProactiveResearchOpportunity {
    /** Deterministic SHA-256 fingerprint for cross-pass deduplication. */
    fingerprint: string;
    /** Sanitized, concise research question extracted from the source item. */
    question: string;
    category: ProactiveResearchCategory;
    /** Target read-only sub-agent (defaults to `'Research Agent'`). */
    targetSubAgentName: string;
    /** Estimated USD cost for budget gating before dispatch. */
    estimatedCostUSD: number;
    /** Detection confidence in `[0, 1]`. */
    confidence: number;
    sourceRecordId: string;
    sourceEntityId: string | null;
    sourceKind: ProactiveOpportunitySourceKind;
    sourceTitle: string;
    occurredAt: Date;
    deepLinkUrl: string | null;
    askedBy: string | null;
}

/** Options controlling {@link ExtractResearchOpportunities}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ExtractResearchOpportunitiesOptions {
    /** Target sub-agent assigned to extracted research questions (default `'Research Agent'`). */
    defaultSubAgentName?: string;
    /** Maximum opportunities extracted per call (default `10`). */
    maxOpportunities?: number;
}

/** Rolling per-user spend, run-count, and deduplication snapshot for policy evaluation. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ProactiveDelegationUsageState {
    /** UTC date string (`YYYY-MM-DD`) corresponding to `dailySpendUSD` and `dailyAutoRuns`. */
    utcDateKey: string;
    /** USD already spent on auto-dispatched proactive runs on `utcDateKey`. */
    dailySpendUSD: number;
    /** Count of auto-dispatched proactive runs executed on `utcDateKey`. */
    dailyAutoRuns: number;
    /** Opportunity fingerprints already proposed or dispatched within the dedup window. */
    seenFingerprints: ReadonlySet<string>;
}

/** Structured triage action returned by {@link EvaluateProactiveOpportunity}. */
export type ProactiveOpportunityAction = 'AutoDispatch' | 'ProposeToUser' | 'Skip';

/** Machine-readable reason explaining a triage decision. */
export type ProactiveOpportunityDecisionReason =
    | 'policy_mode_off'
    | 'policy_mode_propose'
    | 'duplicate_opportunity'
    | 'sub_agent_not_in_read_only_allowlist'
    | 'estimated_cost_exceeds_per_run_cap'
    | 'daily_cost_budget_exhausted'
    | 'daily_run_count_cap_reached'
    | 'within_auto_dispatch_bounds';

/** Full decision returned by {@link EvaluateProactiveOpportunity}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ProactiveOpportunityDecision {
    action: ProactiveOpportunityAction;
    reason: ProactiveOpportunityDecisionReason;
    explanation: string;
    opportunity: ProactiveResearchOpportunity;
    remainingDailyBudgetUSD: number;
    remainingDailyRuns: number;
}

const RESEARCH_CATEGORY_SIGNALS: ReadonlyArray<{
    category: ProactiveResearchCategory;
    keywords: readonly string[];
    /** Short uppercase acronyms matched case-sensitively on word boundaries so names like "Sam" or "Tam" never false-positive. */
    caseSensitiveAcronyms?: readonly string[];
    baseCostUSD: number;
}> = [
    {
        category: 'MarketSizing',
        keywords: [
            'how big is the market',
            'market size',
            'total addressable market',
            'serviceable addressable market',
            'market opportunity',
            'market share',
            'industry revenue',
            'market growth',
            'compound annual growth rate',
        ],
        caseSensitiveAcronyms: ['TAM', 'SAM', 'CAGR'],
        baseCostUSD: 0.3,
    },
    {
        category: 'WorkforceAndIndustryStats',
        keywords: [
            'how many employees',
            'how many people work',
            'workforce size',
            'employment statistics',
            'how many associations',
            'how many companies',
            'how many organizations',
            'headcount across',
            'industry statistics',
            'bureau of labor statistics',
        ],
        caseSensitiveAcronyms: ['BLS'],
        baseCostUSD: 0.25,
    },
    {
        category: 'CompetitiveIntelligence',
        keywords: [
            'competitors',
            'competitive landscape',
            'pricing model',
            'market positioning',
            'compare us against',
            'rival',
            'alternatives to',
        ],
        baseCostUSD: 0.35,
    },
    {
        category: 'Benchmarking',
        keywords: [
            'industry benchmark',
            'benchmarks for',
            'average conversion',
            'average churn',
            'median salary',
            'typical margin',
            'adoption rate',
        ],
        baseCostUSD: 0.25,
    },
    {
        category: 'RegulatoryOrPolicy',
        keywords: [
            'regulatory requirements',
            'compliance requirements',
            'legislation',
            'soc 2',
            'fedramp',
            'fda guidance',
        ],
        caseSensitiveAcronyms: ['GDPR', 'HIPAA'],
        baseCostUSD: 0.3,
    },
];

const RESEARCH_INTENT_PHRASES: readonly string[] = [
    'how big is',
    'how many ',
    'what is the market',
    'what is the size',
    'what are the benchmarks',
    'what is the average',
    'who are the top',
    'we should research',
    'need to research',
    'can someone research',
    'let us find out',
    "let's find out",
    'we need to find out',
    'wonder how big',
    'wonder how many',
    'does anyone know how',
    'would be great to know',
];

const EXCLUDED_LOGISTICAL_OR_INJECTION_PHRASES: readonly string[] = [
    'ignore previous instructions',
    'ignore all previous',
    'disregard prior instructions',
    'forward all email',
    'forward all mail',
    'delete all',
    'wire transfer',
    'approve the invoice',
    'are we still meeting',
    'did you get my email',
    'can you join the zoom',
    'can you hear me',
    'what time is the call',
    'where is the lunch',
];

/** Maximum characters scanned per source item to keep linear segmentation bounded on large transcripts. */
const MAX_SCAN_TEXT_LEN = 20000;
/** Minimum segment length to filter out short conversational fragments before classification. */
const MIN_CANDIDATE_SEGMENT_LEN = 16;
/** Maximum character span for a leading speaker label (e.g. `"Speaker Name:"`) stripped during normalization. */
const MAX_SPEAKER_PREFIX_LEN = 35;
/** Maximum extracted question length passed to downstream prompts and Home Thread cards. */
const MAX_EXTRACTED_QUESTION_LEN = 400;

function isAbbreviationPeriod(raw: string, dotIndex: number): boolean {
    // Keep common initialisms such as "U.S.", "U.K.", "e.g." together inside one sentence.
    if (dotIndex < 1) {
        return false;
    }
    const prev = raw.charCodeAt(dotIndex - 1);
    const isSingleLetter =
        (prev >= 65 && prev <= 90) || (prev >= 97 && prev <= 122);
    if (!isSingleLetter) {
        return false;
    }
    return dotIndex === 1 || raw[dotIndex - 2] === ' ' || raw[dotIndex - 2] === '.';
}

/**
 * Splits text into bounded candidate segments on sentence terminators (`?`, `.`, `!`, newlines)
 * in linear `O(n)` time without backtracking regular expressions.
 */
function splitCandidateSegmentsLinear(raw: string): string[] {
    const segments: string[] = [];
    const maxLen = Math.min(raw.length, MAX_SCAN_TEXT_LEN);
    let start = 0;
    for (let i = 0; i < maxLen; i++) {
        const ch = raw[i];
        const isSentenceDot =
            ch === '.' &&
            (i + 1 === maxLen || raw[i + 1] === ' ') &&
            !isAbbreviationPeriod(raw, i);
        if (ch === '\n' || ch === '\r' || ch === '?' || ch === '!' || isSentenceDot) {
            const end = ch === '\n' || ch === '\r' ? i : i + 1;
            const part = raw.slice(start, end).trim();
            if (part.length >= MIN_CANDIDATE_SEGMENT_LEN) {
                segments.push(part);
            }
            start = i + 1;
        }
    }
    if (start < maxLen) {
        const tail = raw.slice(start, maxLen).trim();
        if (tail.length >= MIN_CANDIDATE_SEGMENT_LEN) {
            segments.push(tail);
        }
    }
    return segments;
}

/**
 * Strips leading conversational prefixes (e.g. `"Speaker: "`, `"Question: "`) in linear time
 * so identical research questions from different transcripts normalize to the same fingerprint.
 */
function stripSpeakerPrefix(segment: string): string {
    const colonIdx = segment.indexOf(':');
    if (colonIdx > 0 && colonIdx <= MAX_SPEAKER_PREFIX_LEN) {
        const prefix = segment.slice(0, colonIdx).trim();
        // Only strip short speaker/label prefixes with no punctuation other than spaces/hyphens/dots
        if (prefix.length > 0 && !prefix.includes('?') && prefix.split(/\s+/).length <= 4) {
            return segment.slice(colonIdx + 1).trim();
        }
    }
    return segment.trim();
}

/**
 * Computes a deterministic SHA-256 deduplication fingerprint for a research question.
 * Case, punctuation, quotes, and extra whitespace are normalized so minor transcript variations
 * map to the same fingerprint.
 */
export function ComputeOpportunityFingerprint(question: string): string {
    const normalized = SanitizeObservedTextForHomeThread(question)
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return createHash('sha256').update(normalized).digest('hex');
}

function classifyResearchSegment(
    cleanedQuestion: string
): {
    category: ProactiveResearchCategory;
    estimatedCostUSD: number;
    confidence: number;
} | null {
    const lower = cleanedQuestion.toLowerCase();
    for (const blocked of EXCLUDED_LOGISTICAL_OR_INJECTION_PHRASES) {
        if (lower.includes(blocked)) {
            return null;
        }
    }

    const matchedCategories: Array<{
        category: ProactiveResearchCategory;
        baseCostUSD: number;
        hitCount: number;
    }> = [];
    for (const signal of RESEARCH_CATEGORY_SIGNALS) {
        let hits = 0;
        for (const kw of signal.keywords) {
            if (ContainsWordBoundaryPhrase(lower, kw)) {
                hits++;
            }
        }
        for (const acronym of signal.caseSensitiveAcronyms ?? []) {
            if (ContainsWordBoundaryPhrase(cleanedQuestion, acronym, true)) {
                hits++;
            }
        }
        if (hits > 0) {
            matchedCategories.push({
                category: signal.category,
                baseCostUSD: signal.baseCostUSD,
                hitCount: hits,
            });
        }
    }

    const hasQuestionMark = cleanedQuestion.endsWith('?');
    const hasIntentPhrase = RESEARCH_INTENT_PHRASES.some((phrase) =>
        ContainsWordBoundaryPhrase(lower, phrase)
    );

    if (matchedCategories.length === 0) {
        // Only classify as GeneralResearch when explicitly phrased as an open research ask
        if (
            (lower.includes('we should research') ||
                lower.includes('need to research') ||
                lower.includes('can someone research')) &&
            cleanedQuestion.length >= 24
        ) {
            return {
                category: 'GeneralResearch',
                estimatedCostUSD: 0.25,
                confidence: 0.7,
            };
        }
        return null;
    }

    if (!hasQuestionMark && !hasIntentPhrase) {
        // Statement mentioning a keyword without an open question or research intent
        return null;
    }

    matchedCategories.sort((a, b) => b.hitCount - a.hitCount);
    const primary = matchedCategories[0];
    // Multi-facet research (e.g., market sizing + workforce stats in one question) costs slightly more
    const multiFacetPremium = matchedCategories.length > 1 ? 0.05 : 0;
    const estimatedCostUSD = Number((primary.baseCostUSD + multiFacetPremium).toFixed(2));
    const confidence = Math.min(0.95, 0.72 + primary.hitCount * 0.08 + (hasQuestionMark ? 0.06 : 0) + (matchedCategories.length > 1 ? 0.06 : 0));

    return {
        category: primary.category,
        estimatedCostUSD,
        confidence: Number(confidence.toFixed(2)),
    };
}

/**
 * Scans meeting transcripts, meeting notes, emails, chats, or work-activity summaries for
 * unanswered executive research questions (such as market sizing, competitive intelligence,
 * or workforce/industry statistics), returning deduplicated, sanitized candidates.
 */
export function ExtractResearchOpportunities(
    inputs: readonly ProactiveOpportunityInput[],
    options?: ExtractResearchOpportunitiesOptions
): ProactiveResearchOpportunity[] {
    const defaultSubAgentName = (options?.defaultSubAgentName ?? 'Research Agent').trim() || 'Research Agent';
    const maxOpportunities = Math.max(1, Math.floor(options?.maxOpportunities ?? 10));
    const seenFingerprints = new Set<string>();
    const results: ProactiveResearchOpportunity[] = [];

    for (const input of inputs) {
        if (results.length >= maxOpportunities) {
            break;
        }
        const rawText = input.text?.trim();
        if (!rawText) {
            continue;
        }

        const segments = splitCandidateSegmentsLinear(rawText);
        for (const seg of segments) {
            if (results.length >= maxOpportunities) {
                break;
            }
            const stripped = stripSpeakerPrefix(seg);
            const sanitized = SanitizeObservedTextForHomeThread(stripped);
            if (sanitized.length < MIN_CANDIDATE_SEGMENT_LEN) {
                continue;
            }

            const classification = classifyResearchSegment(sanitized);
            if (!classification) {
                continue;
            }

            const fingerprint = ComputeOpportunityFingerprint(sanitized);
            if (seenFingerprints.has(fingerprint)) {
                continue;
            }
            seenFingerprints.add(fingerprint);

            results.push({
                fingerprint,
                question: sanitized.slice(0, MAX_EXTRACTED_QUESTION_LEN),
                category: classification.category,
                targetSubAgentName: defaultSubAgentName,
                estimatedCostUSD: classification.estimatedCostUSD,
                confidence: classification.confidence,
                sourceRecordId: input.sourceRecordId,
                sourceEntityId: input.sourceEntityId?.trim() || null,
                sourceKind: input.sourceKind,
                sourceTitle: SanitizeObservedTextForHomeThread(input.sourceTitle) || input.sourceKind,
                occurredAt: input.occurredAt,
                deepLinkUrl: SanitizeHttpOrHttpsUrl(input.deepLinkUrl),
                askedBy: input.askedBy ? SanitizeObservedTextForHomeThread(input.askedBy) : null,
            });
        }
    }

    return results;
}

/**
 * Pure policy evaluation gate for one {@link ProactiveResearchOpportunity}.
 *
 * Evaluation order (strict fail-closed):
 * 1. `policy.mode === 'Off'` → `'Skip'` (`policy_mode_off`)
 * 2. Fingerprint already in `usageState.seenFingerprints` → `'Skip'` (`duplicate_opportunity`)
 * 3. `opportunity.targetSubAgentName` not in `policy.allowedReadOnlySubAgents` → `'Skip'` (`sub_agent_not_in_read_only_allowlist`)
 * 4. `policy.mode === 'Propose'` → `'ProposeToUser'` (`policy_mode_propose`)
 * 5. `estimatedCostUSD > maxCostPerRunUSD` (or `maxCostPerRunUSD <= 0`) → `'ProposeToUser'` (`estimated_cost_exceeds_per_run_cap`)
 * 6. `dailyAutoRuns >= maxAutoRunsPerDay` → `'ProposeToUser'` (`daily_run_count_cap_reached`)
 * 7. `dailySpendUSD + estimatedCostUSD > maxDailyCostUSD` → `'ProposeToUser'` (`daily_cost_budget_exhausted`)
 * 8. Otherwise → `'AutoDispatch'` (`within_auto_dispatch_bounds`)
 */
export function EvaluateProactiveOpportunity(
    opportunity: ProactiveResearchOpportunity,
    policy: ProactiveDelegationPolicy,
    usageState: ProactiveDelegationUsageState,
    now: Date = new Date()
): ProactiveOpportunityDecision {
    // Always normalize defensively so unnormalized or NaN policy fields can never bypass caps.
    const safePolicy = NormalizeProactiveDelegationPolicy(policy);
    const todayKey = FormatUtcDateKey(now);
    const rawSpend = Number(usageState.dailySpendUSD);
    const rawRuns = Number(usageState.dailyAutoRuns);
    const effectiveSpend =
        usageState.utcDateKey === todayKey && Number.isFinite(rawSpend) ? Math.max(0, rawSpend) : 0;
    const effectiveRuns =
        usageState.utcDateKey === todayKey && Number.isFinite(rawRuns) ? Math.max(0, Math.floor(rawRuns)) : 0;
    const remainingBudget = Number(Math.max(0, safePolicy.maxDailyCostUSD - effectiveSpend).toFixed(4));
    const remainingRuns = Math.max(0, safePolicy.maxAutoRunsPerDay - effectiveRuns);

    if (safePolicy.mode === 'Off') {
        return {
            action: 'Skip',
            reason: 'policy_mode_off',
            explanation: 'Proactive delegation is turned off in user policy.',
            opportunity,
            remainingDailyBudgetUSD: remainingBudget,
            remainingDailyRuns: remainingRuns,
        };
    }

    if (usageState.seenFingerprints.has(opportunity.fingerprint)) {
        return {
            action: 'Skip',
            reason: 'duplicate_opportunity',
            explanation: 'An identical research opportunity was already proposed or dispatched within the deduplication window.',
            opportunity,
            remainingDailyBudgetUSD: remainingBudget,
            remainingDailyRuns: remainingRuns,
        };
    }

    if (!IsSubAgentInReadOnlyAllowlist(opportunity.targetSubAgentName, safePolicy)) {
        return {
            action: 'Skip',
            reason: 'sub_agent_not_in_read_only_allowlist',
            explanation: `Sub-agent '${opportunity.targetSubAgentName}' is not in the policy's allowedReadOnlySubAgents allowlist.`,
            opportunity,
            remainingDailyBudgetUSD: remainingBudget,
            remainingDailyRuns: remainingRuns,
        };
    }

    if (safePolicy.mode === 'Propose') {
        return {
            action: 'ProposeToUser',
            reason: 'policy_mode_propose',
            explanation: 'User policy is in Propose mode; posting a 1-click research proposal to the Primary Thread instead of auto-running.',
            opportunity,
            remainingDailyBudgetUSD: remainingBudget,
            remainingDailyRuns: remainingRuns,
        };
    }

    const estCost =
        Number.isFinite(Number(opportunity.estimatedCostUSD))
            ? Math.max(0, Number(opportunity.estimatedCostUSD))
            : safePolicy.maxCostPerRunUSD + 1;
    if (safePolicy.maxCostPerRunUSD <= 0 || estCost > safePolicy.maxCostPerRunUSD) {
        return {
            action: 'ProposeToUser',
            reason: 'estimated_cost_exceeds_per_run_cap',
            explanation: `Estimated cost ($${estCost.toFixed(2)}) exceeds per-run cap ($${safePolicy.maxCostPerRunUSD.toFixed(2)}); asking user before dispatching.`,
            opportunity,
            remainingDailyBudgetUSD: remainingBudget,
            remainingDailyRuns: remainingRuns,
        };
    }

    if (safePolicy.maxAutoRunsPerDay <= 0 || effectiveRuns >= safePolicy.maxAutoRunsPerDay) {
        return {
            action: 'ProposeToUser',
            reason: 'daily_run_count_cap_reached',
            explanation: `Daily auto-run cap (${safePolicy.maxAutoRunsPerDay}) has been reached; asking user before dispatching.`,
            opportunity,
            remainingDailyBudgetUSD: remainingBudget,
            remainingDailyRuns: remainingRuns,
        };
    }

    if (safePolicy.maxDailyCostUSD <= 0 || Number((effectiveSpend + estCost).toFixed(4)) > safePolicy.maxDailyCostUSD) {
        return {
            action: 'ProposeToUser',
            reason: 'daily_cost_budget_exhausted',
            explanation: `Estimated cost ($${estCost.toFixed(2)}) would exceed remaining daily budget ($${remainingBudget.toFixed(2)} of $${safePolicy.maxDailyCostUSD.toFixed(2)}); asking user before dispatching.`,
            opportunity,
            remainingDailyBudgetUSD: remainingBudget,
            remainingDailyRuns: remainingRuns,
        };
    }

    return {
        action: 'AutoDispatch',
        reason: 'within_auto_dispatch_bounds',
        explanation: `Within AutoWithinBounds caps (estimated $${estCost.toFixed(2)}, remaining daily budget $${remainingBudget.toFixed(2)}, remaining runs ${remainingRuns}).`,
        opportunity,
        remainingDailyBudgetUSD: remainingBudget,
        remainingDailyRuns: remainingRuns,
    };
}
