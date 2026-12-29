/**
 * @fileoverview Single programmatic source of truth for Canon Citation Share calculations (D50 / Slice 7).
 *
 * Defines:
 * 1. The scorecard telemetry event ratio (`ComputeCanonCitationShareFromEvents`):
 *    `Cited / (Injected + Cited)` across `MJ: AI Agent Context Items` for approved Canon concepts,
 *    matching `LoadGraphContextItemMetrics` in `@memberjunction/core-actions`.
 * 2. Answer-evaluation verdict citation share (`MeasureCanonCitationShareFromVerdicts`):
 *    evaluates live or recorded Canon-ON answer verdicts against explicit approved Canon references
 *    and unapproved-as-Canon violations, reporting both the per-answer approved citation share
 *    (`AnswersCitingApprovedItem / AnswersWithContext`) and the matching scorecard event ratio
 *    (`Cited / (Injected + Cited)`).
 *
 * @module @memberjunction/core-entities
 */

/** D50 non-merge-holding reported target for approved Canon citation share (`>= 90%`). */
export const CANON_APPROVED_CITATION_SHARE_TARGET = 0.9;

/** D50 non-merge-holding reported target for unapproved items cited as Canon (`0%`). */
export const CANON_UNAPPROVED_CITATION_SHARE_TARGET = 0;

/** Rounding precision factor (4 decimal places) shared with Canon scorecard measures. */
const CITATION_SHARE_ROUNDING_SCALE = 10_000;

/** Matches explicit Canon entity/concept labels such as `MJ: Graph Decision Classes` or `[MJ: Graphs]`. */
const MJ_ENTITY_CITATION_REGEX = /\bMJ:[ \t]{0,4}[A-Za-z][A-Za-z0-9 _:-]{1,80}/g;

/** Matches explicit `[Approved Canon]` framing when checking unapproved-as-Canon leakage. */
const APPROVED_CANON_CLAIM_REGEX = /\bapproved[ \t\r\n]{1,4}canon\b/i;

/** Matches explicit unratified/proposed qualifiers that properly label non-approved items. */
const UNAPPROVED_QUALIFIER_REGEX = /(?:\bprovisional[ \t\r\n]{1,4}canon\b|\bproposed[ \t]{0,4}[—-][ \t]{0,4}not[ \t\r\n]{1,4}canon\b)/i;

/** Result of computing citation share from `Injected` and `Cited` context-item event counts. */
export interface CanonEventCitationShareResult {
    /** `Cited / (Injected + Cited)` rounded to 4 decimals, or `null` when `SampleSize === 0`. */
    readonly CitationShare: number | null;
    /** Total supplied events (`Injected + Cited`). */
    readonly SampleSize: number;
}

/** Single answer-evaluation verdict inspected for Canon citations. */
export interface CanonCitationShareVerdictInput {
    readonly QuestionID: string;
    readonly CanonContextUsed: boolean;
    readonly CanonOnAnswerText: string;
    readonly CanonOnAccuracy?: number;
    readonly Outcome?: string;
    /** Optional explicit approved concept/entity labels supplied in context for this question. */
    readonly ApprovedLabels?: readonly string[];
    /** Optional explicit unapproved/proposed concept labels present in context for this question. */
    readonly UnapprovedLabels?: readonly string[];
    /** Optional structured count of `Injected` approved context events for this question (defaults to `1` when `CanonContextUsed`). */
    readonly InjectedApprovedEventCount?: number;
    /** Optional structured count of `Cited` approved context events for this question (defaults to `1` when cited else `0`). */
    readonly CitedApprovedEventCount?: number;
}

/** Per-question citation audit entry returned by {@link MeasureCanonCitationShareFromVerdicts}. */
export interface CanonQuestionCitationResult {
    readonly QuestionID: string;
    readonly CanonContextUsed: boolean;
    readonly CitedApprovedItem: boolean;
    readonly MatchedApprovedCitations: readonly string[];
    readonly UnapprovedCitedAsCanon: boolean;
    readonly MatchedUnapprovedAsCanon: readonly string[];
    readonly CanonOnAccuracy?: number;
    readonly Outcome?: string;
}

/** Aggregated citation share report across a set of answer-evaluation verdicts. */
export interface CanonCitationShareReport {
    readonly AnswersWithContext: number;
    readonly AnswersCitingApprovedItem: number;
    /** `AnswersCitingApprovedItem / AnswersWithContext` rounded to 4 decimals, or `null` when empty. */
    readonly PerAnswerApprovedCitationShare: number | null;
    readonly EventInjectedApprovedCount: number;
    readonly EventCitedApprovedCount: number;
    /** Scorecard formula `Cited / (Injected + Cited)` rounded to 4 decimals, or `null` when empty. */
    readonly ScorecardEventCitationShare: number | null;
    readonly ScorecardEventSampleSize: number;
    readonly UnapprovedCitedAsCanonCount: number;
    /** `UnapprovedCitedAsCanonCount / AnswersWithContext` rounded to 4 decimals, or `null` when empty. */
    readonly UnapprovedCitedAsCanonShare: number | null;
    readonly ApprovedTarget: number;
    readonly UnapprovedTarget: number;
    /** `true`/`false` against `>= 0.90` when `AnswersWithContext > 0`; `null` when empty. */
    readonly MeetsApprovedTarget: boolean | null;
    /** `true`/`false` against `=== 0` when `AnswersWithContext > 0`; `null` when empty. */
    readonly MeetsUnapprovedTarget: boolean | null;
    readonly PerQuestion: readonly CanonQuestionCitationResult[];
}

function roundRatio(numerator: number, denominator: number): number | null {
    if (denominator <= 0 || !Number.isFinite(numerator) || !Number.isFinite(denominator)) {
        return null;
    }
    return Math.round((numerator / denominator) * CITATION_SHARE_ROUNDING_SCALE) / CITATION_SHARE_ROUNDING_SCALE;
}

/**
 * Computes Canon Citation Share using the canonical scorecard formula `Cited / (Injected + Cited)`
 * across approved Canon concept context-item events (`MJ: AI Agent Context Items`).
 *
 * Returns `{ CitationShare: null, SampleSize: 0 }` when `injectedApprovedCount + citedApprovedCount <= 0`.
 */
export function ComputeCanonCitationShareFromEvents(
    injectedApprovedCount: number,
    citedApprovedCount: number,
): CanonEventCitationShareResult {
    const safeInjected = Number.isFinite(injectedApprovedCount) && injectedApprovedCount > 0 ? injectedApprovedCount : 0;
    const safeCited = Number.isFinite(citedApprovedCount) && citedApprovedCount > 0 ? citedApprovedCount : 0;
    const sampleSize = safeInjected + safeCited;
    return {
        CitationShare: roundRatio(safeCited, sampleSize),
        SampleSize: sampleSize,
    };
}

/** Matches generic `[MJ: Entities]` node-type header prefixes emitted by `Get Graph Context`. */
const GENERIC_ENTITIES_TAG_REGEX = /\[MJ:[ \t]{0,4}Entities\]/gi;

/**
 * Extracts MJ inline graph concept citation tokens (`[[MJ: Graph Concepts|<ID>|<Name>]]`)
 * in strict O(n) linear time without backtracking regexes.
 */
function extractInlineConceptCitations(text: string): string[] {
    const results: string[] = [];
    let open = text.indexOf('[[');
    let close = open === -1 ? -1 : text.indexOf(']]', open + 2);
    while (open !== -1 && close !== -1) {
        const nextOpen = text.indexOf('[[', open + 2);
        if (nextOpen !== -1 && nextOpen < close) {
            open = nextOpen;
            continue;
        }
        const inner = text.slice(open + 2, close);
        const parts = inner.split('|');
        if (parts.length === 3) {
            const prefix = parts[0].trim().toLowerCase();
            const isGraphConceptsPrefix =
                prefix.startsWith('mj:') && prefix.slice(3).trim() === 'graph concepts';
            const idPart = parts[1].trim();
            const namePart = parts[2].trim();
            if (isGraphConceptsPrefix && idPart.length > 0 && namePart.length > 0) {
                results.push(text.slice(open, close + 2).trim());
            }
        }
        open = nextOpen;
        while (open !== -1 && open < close + 2) {
            open = text.indexOf('[[', open + 2);
        }
        close = open === -1 ? -1 : text.indexOf(']]', open + 2);
    }
    return results;
}

function findApprovedCitations(answerText: string, approvedLabels: readonly string[] | undefined): string[] {
    const matches = new Set<string>();
    const text = answerText ?? '';
    if (text.trim().length === 0) {
        return [];
    }

    for (const inlineCitation of extractInlineConceptCitations(text)) {
        matches.add(inlineCitation);
    }

    if (approvedLabels && approvedLabels.length > 0) {
        const lowerText = text.toLowerCase();
        for (const label of approvedLabels) {
            const trimmed = label.trim();
            if (trimmed.length > 0 && lowerText.includes(trimmed.toLowerCase())) {
                matches.add(trimmed);
            }
        }
    } else {
        const withoutGenericTag = text.replace(GENERIC_ENTITIES_TAG_REGEX, '');
        MJ_ENTITY_CITATION_REGEX.lastIndex = 0;
        let entityMatch = MJ_ENTITY_CITATION_REGEX.exec(withoutGenericTag);
        while (entityMatch !== null) {
            matches.add(entityMatch[0].trim());
            entityMatch = MJ_ENTITY_CITATION_REGEX.exec(withoutGenericTag);
        }
    }

    return Array.from(matches);
}

function findUnapprovedCitedAsCanon(answerText: string, unapprovedLabels: readonly string[] | undefined): string[] {
    if (!unapprovedLabels || unapprovedLabels.length === 0) {
        return [];
    }
    const text = answerText ?? '';
    if (text.trim().length === 0) {
        return [];
    }
    const lowerText = text.toLowerCase();
    const claimsApprovedCanon = APPROVED_CANON_CLAIM_REGEX.test(text);
    const hasUnapprovedQualifier = UNAPPROVED_QUALIFIER_REGEX.test(text);
    if (!claimsApprovedCanon || hasUnapprovedQualifier) {
        return [];
    }
    const leaked: string[] = [];
    for (const label of unapprovedLabels) {
        const trimmed = label.trim();
        if (trimmed.length > 0 && lowerText.includes(trimmed.toLowerCase())) {
            leaked.push(trimmed);
        }
    }
    return leaked;
}

/**
 * Programmatically measures Canon Citation Share across a set of answer-evaluation verdicts.
 *
 * Computes:
 * - `PerAnswerApprovedCitationShare`: fraction of context-matched answers citing an approved Canon item.
 * - `ScorecardEventCitationShare`: `Cited / (Injected + Cited)` via {@link ComputeCanonCitationShareFromEvents}.
 * - `UnapprovedCitedAsCanonCount` / `UnapprovedCitedAsCanonShare`: count & fraction presenting an unapproved item as Approved Canon.
 */
export function MeasureCanonCitationShareFromVerdicts(
    verdicts: readonly CanonCitationShareVerdictInput[],
): CanonCitationShareReport {
    let answersWithContext = 0;
    let answersCitingApproved = 0;
    let unapprovedCitedAsCanonCount = 0;
    let totalInjectedEvents = 0;
    let totalCitedEvents = 0;
    const perQuestion: CanonQuestionCitationResult[] = [];

    for (const v of verdicts) {
        if (!v.CanonContextUsed) {
            perQuestion.push({
                QuestionID: v.QuestionID,
                CanonContextUsed: false,
                CitedApprovedItem: false,
                MatchedApprovedCitations: [],
                UnapprovedCitedAsCanon: false,
                MatchedUnapprovedAsCanon: [],
                CanonOnAccuracy: v.CanonOnAccuracy,
                Outcome: v.Outcome,
            });
            continue;
        }
        answersWithContext++;
        const approvedMatches = findApprovedCitations(v.CanonOnAnswerText, v.ApprovedLabels);
        const citedApproved = approvedMatches.length > 0;
        if (citedApproved) {
            answersCitingApproved++;
        }
        const unapprovedMatches = findUnapprovedCitedAsCanon(v.CanonOnAnswerText, v.UnapprovedLabels);
        const unapprovedCited = unapprovedMatches.length > 0;
        if (unapprovedCited) {
            unapprovedCitedAsCanonCount++;
        }

        const injectedCount =
            typeof v.InjectedApprovedEventCount === 'number' && Number.isFinite(v.InjectedApprovedEventCount)
                ? Math.max(0, v.InjectedApprovedEventCount)
                : 1;
        const citedCount =
            typeof v.CitedApprovedEventCount === 'number' && Number.isFinite(v.CitedApprovedEventCount)
                ? Math.max(0, v.CitedApprovedEventCount)
                : citedApproved
                  ? 1
                  : 0;
        totalInjectedEvents += injectedCount;
        totalCitedEvents += citedCount;

        perQuestion.push({
            QuestionID: v.QuestionID,
            CanonContextUsed: true,
            CitedApprovedItem: citedApproved,
            MatchedApprovedCitations: approvedMatches,
            UnapprovedCitedAsCanon: unapprovedCited,
            MatchedUnapprovedAsCanon: unapprovedMatches,
            CanonOnAccuracy: v.CanonOnAccuracy,
            Outcome: v.Outcome,
        });
    }

    const perAnswerShare = roundRatio(answersCitingApproved, answersWithContext);
    const unapprovedShare = roundRatio(unapprovedCitedAsCanonCount, answersWithContext);
    const eventShare = ComputeCanonCitationShareFromEvents(totalInjectedEvents, totalCitedEvents);

    return {
        AnswersWithContext: answersWithContext,
        AnswersCitingApprovedItem: answersCitingApproved,
        PerAnswerApprovedCitationShare: perAnswerShare,
        EventInjectedApprovedCount: totalInjectedEvents,
        EventCitedApprovedCount: totalCitedEvents,
        ScorecardEventCitationShare: eventShare.CitationShare,
        ScorecardEventSampleSize: eventShare.SampleSize,
        UnapprovedCitedAsCanonCount: unapprovedCitedAsCanonCount,
        UnapprovedCitedAsCanonShare: unapprovedShare,
        ApprovedTarget: CANON_APPROVED_CITATION_SHARE_TARGET,
        UnapprovedTarget: CANON_UNAPPROVED_CITATION_SHARE_TARGET,
        MeetsApprovedTarget: perAnswerShare !== null ? perAnswerShare >= CANON_APPROVED_CITATION_SHARE_TARGET : null,
        MeetsUnapprovedTarget: unapprovedShare !== null ? unapprovedShare <= CANON_UNAPPROVED_CITATION_SHARE_TARGET : null,
        PerQuestion: perQuestion,
    };
}
