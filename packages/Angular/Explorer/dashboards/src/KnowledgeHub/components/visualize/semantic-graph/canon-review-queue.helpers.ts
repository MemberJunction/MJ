/**
 * @fileoverview Pure UI data models and presentation helpers for the Canon Steward Review Queue,
 * D41 Fleet View, and D43 Pre-Delete Sole-Source Warning components.
 *
 * Server-authoritative clustering (D67), Fleet View aggregation (D41), and sole-source evaluation
 * (D43) live strictly in `@memberjunction/clustering-engine` (`CanonReviewRequestClusterer`) and
 * are exposed via `CanonStewardResolver` / `GraphQLCanonStewardClient` (Findings 598–601).
 */

import {
    ClassifyReviewBriefBlindSample,
    IsHumanDecisionOverrulingAI,
    type MJAIAgentLearningCycleProposalEntity,
    type MJGraphConceptEntity,
    type MJGraphDecisionClassEntity,
    type ProposalSettlementDecision,
} from '@memberjunction/core-entities';
import { NormalizeUUID, SafeJSONParse } from '@memberjunction/global';

export const DEFAULT_FLEET_DECISION_CLASS_MODE: MJGraphDecisionClassEntity['Mode'] = 'Review';

/**
 * The passage of a cited chunk that the extraction quoted as evidence, split around the quote so the review
 * panel can highlight it (`CanonReviewBriefEvidenceHighlight` in `@memberjunction/ai-agents`).
 */
export interface ParsedReviewBriefEvidenceHighlight {
    readonly Status: string;
    readonly Quote: string | null;
    readonly Before: string;
    readonly Match: string;
    readonly After: string;
}

/** Structured evidence link inside a parsed Canon ReviewBrief (Slice 5.2 / D33). */
export interface ParsedReviewBriefEvidenceLink {
    readonly SourceEntityName: string;
    readonly SourceRecordID: string;
    readonly Label: string;
    readonly AuthorityTier: string | null;
    readonly Excerpt: string | null;
    /** The supporting passage with the quote marked, when the extraction recorded located evidence. */
    readonly Highlight: ParsedReviewBriefEvidenceHighlight | null;
}

/** Shape of a highlight as stored in the brief JSON, before validation. */
interface RawEvidenceHighlight {
    Status?: string;
    Quote?: string | null;
    Before?: string;
    Match?: string;
    After?: string;
}

/** Validates a highlight read from brief JSON; returns `null` unless it has a non-empty match and string context. */
export function ParseEvidenceHighlight(raw: RawEvidenceHighlight | null | undefined): ParsedReviewBriefEvidenceHighlight | null {
    if (!raw || typeof raw !== 'object' || typeof raw.Match !== 'string' || raw.Match.trim().length === 0) {
        return null;
    }
    return {
        Status: typeof raw.Status === 'string' ? raw.Status : 'Exact',
        Quote: typeof raw.Quote === 'string' ? raw.Quote : null,
        Before: typeof raw.Before === 'string' ? raw.Before : '',
        Match: raw.Match,
        After: typeof raw.After === 'string' ? raw.After : '',
    };
}

const MAX_PROVENANCE_SNIPPET_CHARS = 600; // Caps rendered provenance quote in the graph explorer drawer

/**
 * Text shown for a concept's `SourcedFrom` chunk in the graph explorer.
 *
 * Security: verbatim source text MUST come strictly from `readableChunkText` (loaded via `RunView`
 * on `MJ: Content Item Chunks` as the viewing user so entity permissions, RLS, and FLS apply).
 * When `readableChunkText` is absent or the viewer cannot read the chunk, returns only the neutral
 * chunk reference + confidence — never reading unverified verbatim text off the graph edge.
 */
export function BuildProvenanceSnippet(
    attributesJson: string | null | undefined,
    chunkID: string,
    confidence: number | null | undefined,
    readableChunkText?: string | null,
): string {
    const passage = readEvidencePassageFromReadableChunk(attributesJson, readableChunkText);
    if (passage) {
        return `\u201C${passage}\u201D`;
    }
    return `Chunk ${chunkID.slice(0, 8)} (Confidence: ${Math.round((confidence ?? 1) * 100)}%)`;
}

function readEvidencePassageFromReadableChunk(
    attributesJson: string | null | undefined,
    readableChunkText: string | null | undefined,
): string | null {
    if (!attributesJson || typeof readableChunkText !== 'string' || readableChunkText.length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<{
        Evidence?: { Status?: string; StartOffset?: number | null; EndOffset?: number | null; SourceText?: string | null };
    }>(attributesJson);
    const evidence = parsed?.Evidence;
    const grounded = evidence?.Status === 'Exact' || evidence?.Status === 'Normalized' || evidence?.Status === 'Fuzzy';
    if (!grounded) {
        return null;
    }
    const start = typeof evidence?.StartOffset === 'number' && Number.isInteger(evidence.StartOffset) ? evidence.StartOffset : null;
    const end = typeof evidence?.EndOffset === 'number' && Number.isInteger(evidence.EndOffset) ? evidence.EndOffset : null;
    let slice = '';
    if (start !== null && end !== null && start >= 0 && end > start && end <= readableChunkText.length) {
        slice = readableChunkText.slice(start, end).trim();
    } else if (typeof evidence?.SourceText === 'string' && evidence.SourceText.length > 0) {
        // Legacy edge fallback: only display if the exact passage actually exists in the viewer-readable chunk text.
        const idx = readableChunkText.indexOf(evidence.SourceText);
        if (idx >= 0) {
            slice = readableChunkText.slice(idx, idx + evidence.SourceText.length).trim();
        }
    }
    if (!slice) {
        return null;
    }
    return slice.length > MAX_PROVENANCE_SNIPPET_CHARS
        ? `${slice.slice(0, MAX_PROVENANCE_SNIPPET_CHARS - 1).trimEnd()}\u2026`
        : slice;
}

/** Plain-language label for how an extraction's quote was found in the source text. */
export function DescribeEvidenceMatch(status: string): string {
    switch (status) {
        case 'Exact':
            return 'Quoted verbatim from the source';
        case 'Normalized':
            return 'Quoted from the source (formatting differs)';
        case 'Fuzzy':
            return 'Close match in the source (some words differ)';
        default:
            return 'Supporting passage';
    }
}

/** Dependent record impacted by a proposed Canon change. */
export interface ParsedReviewBriefDependent {
    readonly Kind: string;
    readonly ID: string;
    readonly Name: string;
    readonly Relationship: string;
}

/** Independent AI reviewer recommendation embedded in a ReviewBrief. */
export interface ParsedReviewBriefRecommendation {
    readonly Decision: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
    readonly Rationale: string;
    readonly Confidence: number | null;
    readonly CalibratedConfidence: number | null;
    readonly ReviewerModelID: string | null;
}

/** Normalized ReviewBrief view model honoring D41 `IsRecommendationHidden` blind-sample hiding. */
export interface ParsedCanonReviewBrief {
    readonly ProposalSummary: string;
    readonly TargetSummary: string | null;
    readonly EvidenceLinks: ParsedReviewBriefEvidenceLink[];
    readonly ExcerptsWithheld: boolean;
    readonly ExcerptsWithheldReason: string | null;
    readonly Dependents: ParsedReviewBriefDependent[];
    readonly CaseFor: string[];
    readonly CaseAgainst: string[];
    readonly IsRecommendationHidden: boolean;
    /** Always `null` when `IsRecommendationHidden === true` (D41 blind calibration sample). */
    readonly DisplayedRecommendation: ParsedReviewBriefRecommendation | null;
    readonly RawMarkdownFallback: string | null;
}

/** Steward Review Queue display item combining an open `MJ: AI Agent Requests` row + linked proposal. */
export interface CanonReviewQueueViewItem {
    readonly RequestID: string;
    readonly ProposalID: string;
    readonly GraphID: string | null;
    readonly GraphName: string;
    readonly Title: string;
    readonly Claim: string;
    readonly ProposalType: MJAIAgentLearningCycleProposalEntity['ProposalType'];
    readonly ConceptTypeName: string | null;
    readonly ImpactLevel: MJAIAgentLearningCycleProposalEntity['ImpactLevel'];
    readonly ConfidenceScore: MJAIAgentLearningCycleProposalEntity['ConfidenceScore'];
    readonly PromotionRoute: MJAIAgentLearningCycleProposalEntity['PromotionRoute'];
    readonly IsProvisional: boolean;
    readonly ReviewByDate: Date | null;
    readonly RequestedAt: Date;
    readonly AIReviewerDecision: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
    readonly AIReviewerRationale: string | null;
    readonly AIReviewerConfidence: number | null;
    readonly AIReviewState?: MJAIAgentLearningCycleProposalEntity['AIReviewState'];
    readonly AIReviewAttemptCount?: number;
    readonly AIReviewLastError?: string | null;
    /** Server-computed settlement decisions requiring a written overrule reason (Finding 1081). */
    readonly OverruleRequiredForDecisions?: readonly ProposalSettlementDecision[];
    /** True when the signed-in user holds `Approve` on the proposal's graph (or is Owner) and is not the proposer (Findings 842 & 1087). */
    readonly CanApprove?: boolean;
    /** Stored prior Provisional extensions used for this item (`Ratify Provisional Item`, Finding 1157 / 841). */
    readonly ProvisionalExtensionsUsed?: number | null;
    /** Remaining Provisional extensions before `canon.provisional.maxExtensions` is reached (Finding 1157 / 841). */
    readonly ProvisionalExtensionsRemaining?: number | null;
    /** Effective configured `canon.provisional.maxExtensions` cap (Finding 1157 / 841). */
    readonly MaxProvisionalExtensions?: number | null;
    readonly Brief: ParsedCanonReviewBrief;
}

/** Formats a clear steward-facing status badge for proposals whose AI review is pending, retrying, or failed (Finding 758). */
export function FormatAIReviewStatusLabel(
    state: MJAIAgentLearningCycleProposalEntity['AIReviewState'] | undefined,
    attemptCount?: number | null,
): string | null {
    if (state === 'Failed') {
        return `AI Review Failed (${attemptCount ?? 0} attempts) — steward reset required`;
    }
    if (state === 'Retrying') {
        return `AI Review Retrying (attempt ${attemptCount ?? 1})`;
    }
    if (state === 'Pending') {
        return 'AI Review Pending';
    }
    return null;
}

/** Suggested group of similar review requests returned by the server for one-action steward clearance (D67). */
export interface CanonReviewQueueBatchGroup {
    readonly GroupID: string;
    readonly Label: string;
    readonly ProposalTypeSummary: string;
    readonly HighestImpactLevel: MJAIAgentLearningCycleProposalEntity['ImpactLevel'];
    readonly BatchEligible: boolean;
    readonly Items: CanonReviewQueueViewItem[];
    readonly IsSuggestionOnly: true;
}

/** Counts-only overrule category entry for D41 Fleet View. */
export interface FleetOverruleReasonCount {
    readonly Category: string;
    readonly Count: number;
}

/** Counts-only decision-class matrix row for one readable graph in D41 Fleet View. */
export interface FleetDecisionClassMatrixRow {
    readonly GraphID: string;
    readonly GraphName: string;
    readonly DecisionClassID: string | null;
    readonly DecisionClass: string;
    Mode: MJGraphDecisionClassEntity['Mode'];
    readonly LastChangedByUser: string | null;
    readonly LastChangedAt: Date | null;
    readonly DecisionCount: number;
    /** Number of settled blind-sample decisions (`IsRecommendationHidden === true`, Finding 739). */
    readonly BlindDecisionCount: number;
    /** Blind-sample agreements used for unbiased D41 `AgreementRate` and `AutonomySuggestion`. */
    readonly AgreedWithAICount: number;
    /** Blind-sample overrules used for unbiased D41 `AgreementRate`. */
    readonly OverruledAICount: number;
    /** Unbiased D41 blind-sample agreement rate (`null` when 0 blind-sample comparisons). */
    readonly AgreementRate: number | null;
    /** Labelled all-decisions agreement count (includes visible-recommendation decisions). */
    readonly OverallAgreedWithAICount: number;
    /** Labelled all-decisions overrule count (includes visible-recommendation decisions). */
    readonly OverallOverruledAICount: number;
    /** Labelled all-decisions agreement rate (shown alongside blind-sample rate for transparency). */
    readonly OverallAgreementRate: number | null;
    readonly OverruleReasonCounts: FleetOverruleReasonCount[];
    readonly AutonomySuggestion: boolean;
    readonly AutonomySuggestionNote: string | null;
    readonly CanApprove: boolean;
}

/** Readable graph summary card in D41 Fleet View. */
export interface FleetGraphGroup {
    readonly GraphID: string;
    readonly GraphName: string;
    readonly GraphType: string;
    readonly IsCanon: boolean;
    readonly CanApprove: boolean;
    readonly HistoryTruncated?: boolean;
    readonly TotalDecisions: number;
    readonly Rows: FleetDecisionClassMatrixRow[];
}

/** Single affected `Approved` concept shown in the D43 interactive pre-delete warning. */
export interface CanonSoleSourceConceptItem {
    readonly ConceptID: string;
    readonly ConceptName: string;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly ApprovalMode: MJGraphConceptEntity['ApprovalMode'];
    readonly WarningMessage: string;
}

interface RawReviewBriefShape {
    WhatIsProposed?: { Title?: string; Claim?: string; TargetSummary?: string };
    EvidenceLinks?: Array<{
        SourceEntityName?: string;
        SourceRecordID?: string;
        Label?: string;
        AuthorityTier?: string | null;
        Excerpt?: string | null;
        Highlight?: RawEvidenceHighlight | null;
    }>;
    ExcerptsWithheld?: boolean;
    ExcerptsWithheldReason?: string | null;
    Dependents?: Array<{ Kind?: string; ID?: string; Name?: string; Relationship?: string }>;
    CaseFor?: string[];
    CaseAgainst?: string[];
    IsRecommendationHidden?: boolean;
    Recommendation?: {
        Decision?: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
        Rationale?: string;
        Confidence?: number | null;
        CalibratedConfidence?: number | null;
        ReviewerModelID?: string | null;
    } | null;
    DisplayedRecommendation?: {
        Decision?: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
        Rationale?: string;
        Confidence?: number | null;
        CalibratedConfidence?: number | null;
        ReviewerModelID?: string | null;
    } | null;
}

/** Maps `ImpactLevel` to ascending sort rank (`Critical` = 0 .. `null` = 4). */
export function GetQueueImpactSortRank(impact: MJAIAgentLearningCycleProposalEntity['ImpactLevel']): number {
    switch (impact) {
        case 'Critical': return 0;
        case 'High': return 1;
        case 'Medium': return 2;
        case 'Low': return 3;
        default: return 4;
    }
}

/** Deterministically orders review queue items by impact (`Critical` -> `High` -> `Medium` -> `Low` -> `null`), oldest first, lowest confidence first. */
export function SortReviewQueueByImpact<T extends Pick<CanonReviewQueueViewItem, 'RequestID' | 'ImpactLevel' | 'RequestedAt' | 'ConfidenceScore'>>(
    items: readonly T[],
): T[] {
    return [...items].sort((a, b) => {
        const impactDiff = GetQueueImpactSortRank(a.ImpactLevel) - GetQueueImpactSortRank(b.ImpactLevel);
        if (impactDiff !== 0) return impactDiff;
        const timeDiff = a.RequestedAt.getTime() - b.RequestedAt.getTime();
        if (timeDiff !== 0) return timeDiff;
        const confDiff = (a.ConfidenceScore ?? 0) - (b.ConfidenceScore ?? 0);
        if (confDiff !== 0) return confDiff;
        return NormalizeUUID(a.RequestID).localeCompare(NormalizeUUID(b.RequestID));
    });
}

/**
 * Parses a proposal's `ReviewBrief` column (JSON matching Slice 5.2 `CanonReviewBrief` or markdown fallback)
 * while strictly honoring D41 `IsRecommendationHidden`: when `true`, `DisplayedRecommendation` is always `null`.
 */
export function ParseCanonReviewBrief(
    rawBrief: string | null | undefined,
    fallback: {
        Claim: string;
        Rationale?: string | null;
        AIReviewerDecision?: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
        AIReviewerRationale?: string | null;
        AIReviewerConfidence?: number | null;
        AIReviewerModelID?: string | null;
    },
): ParsedCanonReviewBrief {
    const trimmed = rawBrief?.trim() ?? '';
    const parsed = trimmed.startsWith('{') ? SafeJSONParse<RawReviewBriefShape>(trimmed) : null;
    const isBlindSample = ClassifyReviewBriefBlindSample(rawBrief) === 'blind';

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const isHidden = isBlindSample;
        const rawRec = parsed.DisplayedRecommendation ?? parsed.Recommendation ?? null;
        const displayedRec: ParsedReviewBriefRecommendation | null = isHidden
            ? null
            : rawRec && rawRec.Decision
                ? {
                    Decision: rawRec.Decision,
                    Rationale: rawRec.Rationale ?? fallback.AIReviewerRationale ?? '',
                    Confidence: rawRec.Confidence ?? fallback.AIReviewerConfidence ?? null,
                    CalibratedConfidence: rawRec.CalibratedConfidence ?? null,
                    ReviewerModelID: rawRec.ReviewerModelID ?? fallback.AIReviewerModelID ?? null,
                }
                : buildFallbackRecommendation(fallback);

        return {
            ProposalSummary: parsed.WhatIsProposed?.Claim?.trim() || fallback.Claim,
            TargetSummary: parsed.WhatIsProposed?.TargetSummary?.trim() || null,
            EvidenceLinks: (parsed.EvidenceLinks ?? []).map((e) => ({
                SourceEntityName: e.SourceEntityName ?? 'MJ: Content Item Chunks',
                SourceRecordID: e.SourceRecordID ?? '',
                Label: e.Label ?? e.SourceRecordID ?? 'Evidence',
                AuthorityTier: e.AuthorityTier ?? null,
                Excerpt: e.Excerpt ?? null,
                Highlight: ParseEvidenceHighlight(e.Highlight),
            })),
            ExcerptsWithheld: parsed.ExcerptsWithheld === true,
            ExcerptsWithheldReason: typeof parsed.ExcerptsWithheldReason === 'string' && parsed.ExcerptsWithheldReason.trim().length > 0
                ? parsed.ExcerptsWithheldReason.trim()
                : null,
            Dependents: (parsed.Dependents ?? []).map((d) => ({
                Kind: d.Kind ?? 'Concept',
                ID: d.ID ?? '',
                Name: d.Name ?? d.ID ?? 'Dependent',
                Relationship: d.Relationship ?? 'DependsOn',
            })),
            CaseFor: isHidden ? [] : (parsed.CaseFor ?? []).filter((s) => typeof s === 'string' && s.trim().length > 0),
            CaseAgainst: isHidden ? [] : (parsed.CaseAgainst ?? []).filter((s) => typeof s === 'string' && s.trim().length > 0),
            IsRecommendationHidden: isHidden,
            DisplayedRecommendation: displayedRec,
            RawMarkdownFallback: null,
        };
    }

    return {
        ProposalSummary: fallback.Claim,
        TargetSummary: null,
        EvidenceLinks: [],
        ExcerptsWithheld: false,
        ExcerptsWithheldReason: null,
        Dependents: [],
        CaseFor: fallback.Rationale?.trim() ? [fallback.Rationale.trim()] : [],
        CaseAgainst: [],
        IsRecommendationHidden: false,
        DisplayedRecommendation: buildFallbackRecommendation(fallback),
        RawMarkdownFallback: trimmed.length > 0 ? trimmed : null,
    };
}

function buildFallbackRecommendation(fallback: {
    AIReviewerDecision?: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
    AIReviewerRationale?: string | null;
    AIReviewerConfidence?: number | null;
    AIReviewerModelID?: string | null;
}): ParsedReviewBriefRecommendation | null {
    if (!fallback.AIReviewerDecision) return null;
    return {
        Decision: fallback.AIReviewerDecision,
        Rationale: fallback.AIReviewerRationale?.trim() || '',
        Confidence: fallback.AIReviewerConfidence ?? null,
        CalibratedConfidence: null,
        ReviewerModelID: fallback.AIReviewerModelID ?? null,
    };
}

/**
 * Returns `true` when the steward's decision disagrees with a visible AI reviewer recommendation,
 * prompting for a `HumanOverruleReason` (D41). Never prompts as an overrule when the recommendation
 * is intentionally hidden in a blind sample.
 */
export function IsDecisionOverrulingAI(
    brief: ParsedCanonReviewBrief,
    stewardDecision: 'Approved' | 'Provisional' | 'Rejected',
): boolean {
    if (brief.IsRecommendationHidden || !brief.DisplayedRecommendation?.Decision) {
        return false;
    }
    return IsHumanDecisionOverrulingAI(brief.DisplayedRecommendation.Decision, stewardDecision);
}
