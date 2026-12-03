/**
 * @fileoverview Pure UI data models and deterministic helpers for the Canon Steward Review Queue,
 * D41 Fleet View, and D43 Pre-Delete Sole-Source Warning components.
 *
 * Kept pure and framework-agnostic so component logic and Vitest unit tests share the exact
 * impact ordering, ReviewBrief JSON parsing (respecting D41 blind-sample hiding), D67 similar-request
 * grouping, counts-only overrule reason categorization, and D43 sole-source evaluation.
 */

import {
    ClassifyReviewBriefBlindSample,
    EvaluateHumanAIAgreement,
    FormatDecisionClassKey,
    IsHumanDecisionOverrulingAI,
    type MJAIAgentLearningCycleProposalEntity,
    type MJGraphConceptEntity,
    type MJGraphDecisionClassEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { IsValidUUID, NormalizeUUID, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';

const SIMILAR_GROUP_COSINE_THRESHOLD = 0.85; // Minimum cosine similarity (1 - distance) to suggest grouping low-impact requests (D67)
const FEATURE_VECTOR_WIDTH = 16; // Fixed width for deterministic categorical/numeric feature vectors in client-side grouping
const MIN_GROUP_SIZE = 2; // Minimum requests needed to suggest a batch review group
export const MIN_FLEET_DECISIONS_FOR_SUGGESTION = 50; // D41/D50 minimum decision count before displaying read-only autonomy suggestion
export const MIN_FLEET_AGREEMENT_FOR_SUGGESTION = 0.95; // D41/D50 strict >95% agreement rate threshold for autonomy suggestion
export const DEFAULT_FLEET_DECISION_CLASS_MODE: MJGraphDecisionClassEntity['Mode'] = 'Review';

/** Structured evidence link inside a parsed Canon ReviewBrief (Slice 5.2 / D33). */
export interface ParsedReviewBriefEvidenceLink {
    readonly SourceEntityName: string;
    readonly SourceRecordID: string;
    readonly Label: string;
    readonly AuthorityTier: string | null;
    readonly Excerpt: string | null;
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
    /** True when the signed-in user holds `Approve` on the proposal's graph (or is Owner) — gates Reset AI Review (Finding 842). */
    readonly CanApprove?: boolean;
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

/** Suggested group of similar review requests for one-action steward clearance (D67). */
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
    // Finding 767: classify blind sample with the exact same server-shared helper so unparseable briefs
    // behave identically in queue UI and server settlement (not blind -> reason required when overruling).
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
            CaseFor: (parsed.CaseFor ?? []).filter((s) => typeof s === 'string' && s.trim().length > 0),
            CaseAgainst: (parsed.CaseAgainst ?? []).filter((s) => typeof s === 'string' && s.trim().length > 0),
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
    // Finding 741: delegate strictly to single canonical overrule predicate in @memberjunction/core-entities.
    return IsHumanDecisionOverrulingAI(brief.DisplayedRecommendation.Decision, stewardDecision);
}

/**
 * Groups similar review requests into actionable suggestion batches for the UI queue (D67).
 * Uses deterministic feature vectors and cosine similarity; marks groups `BatchEligible` only when
 * all members are `Low` impact and `Items.length >= 2`. Never auto-merges or auto-approves.
 */
export function BuildSimilarRequestBatchGroups(
    items: readonly CanonReviewQueueViewItem[],
): { Groups: CanonReviewQueueBatchGroup[]; Ungrouped: CanonReviewQueueViewItem[] } {
    const ordered = SortReviewQueueByImpact(items);
    if (ordered.length < MIN_GROUP_SIZE) {
        return { Groups: [], Ungrouped: ordered };
    }

    const vectors = ordered.map((item) => buildQueueFeatureVector(item));
    const visited = new Array<boolean>(ordered.length).fill(false);
    const clusters: CanonReviewQueueViewItem[][] = [];
    const ungrouped: CanonReviewQueueViewItem[] = [];

    for (let i = 0; i < ordered.length; i++) {
        if (visited[i]) continue;
        visited[i] = true;
        const cluster: CanonReviewQueueViewItem[] = [ordered[i]];
        for (let j = i + 1; j < ordered.length; j++) {
            if (visited[j]) continue;
            if (cosineSimilarity(vectors[i], vectors[j]) >= SIMILAR_GROUP_COSINE_THRESHOLD) {
                visited[j] = true;
                cluster.push(ordered[j]);
            }
        }
        if (cluster.length >= MIN_GROUP_SIZE) {
            clusters.push(SortReviewQueueByImpact(cluster));
        } else {
            ungrouped.push(ordered[i]);
        }
    }

    const groups: CanonReviewQueueBatchGroup[] = clusters.map((members, idx) => {
        const proposalTypeSummary = members[0]?.ProposalType ?? 'Proposal';
        const conceptTypes = new Set(members.map((m) => m.ConceptTypeName?.trim()).filter((v): v is string => Boolean(v)));
        const suffix = conceptTypes.size === 1 ? ` · ${[...conceptTypes][0]}` : '';
        return {
            GroupID: `ui-review-group-${idx}`,
            Label: `${proposalTypeSummary}${suffix} (${members.length} similar)`,
            ProposalTypeSummary: proposalTypeSummary,
            HighestImpactLevel: members[0]?.ImpactLevel ?? null,
            BatchEligible: members.every((m) => m.ImpactLevel === 'Low'),
            Items: members,
            IsSuggestionOnly: true,
        };
    });

    return { Groups: groups, Ungrouped: SortReviewQueueByImpact(ungrouped) };
}

function buildQueueFeatureVector(item: CanonReviewQueueViewItem): number[] {
    const vec = new Array<number>(FEATURE_VECTOR_WIDTH).fill(0);
    hashToSlots(vec, `ptype:${item.ProposalType}`, 2.0, 0, 6);
    hashToSlots(vec, `ctype:${(item.ConceptTypeName ?? 'general').toLowerCase()}`, 1.5, 6, 4);
    hashToSlots(vec, `graph:${item.GraphID ? NormalizeUUID(item.GraphID) : 'none'}`, 1.0, 10, 3);
    vec[13] = (4 - GetQueueImpactSortRank(item.ImpactLevel)) / 4;
    vec[14] = Math.max(0, Math.min(1, item.ConfidenceScore ?? 0.5));
    vec[15] = item.AIReviewerDecision === 'Approve' ? 1 : item.AIReviewerDecision === 'Reject' ? -1 : 0;
    const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
    return norm > 0 ? vec.map((v) => v / norm) : vec;
}

function hashToSlots(vec: number[], token: string, weight: number, offset: number, width: number): void {
    let hash = 2166136261;
    for (let i = 0; i < token.length; i++) {
        hash ^= token.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    const slotA = offset + (Math.abs(hash) % width);
    const slotB = offset + (Math.abs(hash >>> 8) % width);
    vec[slotA] += weight;
    if (slotB !== slotA) vec[slotB] += weight * 0.5;
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
    let dot = 0;
    for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
    return dot;
}

/** Normalizes free-text overrule reasons into safe counts-only categories for the D41 Fleet View. */
export function CategorizeFleetOverruleReason(rawReason: string | null | undefined): string {
    const text = rawReason?.trim().toLowerCase() ?? '';
    if (text.length === 0) return 'Unspecified';
    if (text.includes('withdraw')) return 'Withdrawn';
    if (text.includes('policy') || text.includes('authority') || text.includes('conflict') || text.includes('bylaw')) return 'Authority / Policy Conflict';
    if (text.includes('evidence') || text.includes('source') || text.includes('citation') || text.includes('unverified')) return 'Insufficient Evidence';
    if (text.includes('scope') || text.includes('narrow') || text.includes('broad') || text.includes('specific')) return 'Scope / Specificity';
    if (text.includes('duplicate') || text.includes('redundant') || text.includes('already exists')) return 'Duplicate / Redundant';
    if (text.includes('incorrect') || text.includes('inaccurate') || text.includes('wrong') || text.includes('hallucinat')) return 'Factual / Accuracy';
    if (text.includes('stale') || text.includes('supersed') || text.includes('outdated') || text.includes('expired')) return 'Timing / Superseded';
    return 'Other';
}

/**
 * Computes counts-only D41 Fleet View rows for one readable graph (ZERO proposal text fields).
 * Uses canonical {@link EvaluateHumanAIAgreement} (excluding auto-promoted settlements) and
 * {@link FormatDecisionClassKey} matching the server batch advisor (Finding 753).
 */
export function BuildFleetRowsForReadableGraph(
    graph: { ID: string; Name: string; CanApprove: boolean },
    configuredClasses: ReadonlyArray<Pick<MJGraphDecisionClassEntity, 'ID' | 'DecisionClass' | 'Mode' | 'LastChangedByUser' | 'LastChangedAt'>>,
    settledProposals: ReadonlyArray<
        Pick<MJAIAgentLearningCycleProposalEntity, 'ProposalType' | 'Status' | 'AIReviewerDecision' | 'HumanOverruleReason'> & {
            readonly ReviewBrief?: string | null;
            readonly ApprovalRequestID?: string | null;
            readonly PromotionRoute?: MJAIAgentLearningCycleProposalEntity['PromotionRoute'] | null;
            readonly AppliedGraphConceptID?: string | null;
            readonly ConceptTypeName?: string | null;
        }
    >,
    options?: {
        readonly HumanSettledRequestIds?: ReadonlySet<string> | UUIDSet | null;
        readonly ConceptTypeById?: UUIDMap<string> | null;
    },
): FleetDecisionClassMatrixRow[] {
    const configByClass = new Map<string, Pick<MJGraphDecisionClassEntity, 'ID' | 'DecisionClass' | 'Mode' | 'LastChangedByUser' | 'LastChangedAt'>>();
    interface ClassBucketStats {
        DisplayClass: string;
        Total: number;
        BlindAgreed: number;
        BlindOverruled: number;
        OverallAgreed: number;
        OverallOverruled: number;
        Reasons: Map<string, number>;
    }
    const emptyStat = (displayClass: string): ClassBucketStats => ({
        DisplayClass: displayClass,
        Total: 0,
        BlindAgreed: 0,
        BlindOverruled: 0,
        OverallAgreed: 0,
        OverallOverruled: 0,
        Reasons: new Map(),
    });
    const statsByClassLower = new Map<string, ClassBucketStats>();

    for (const cfg of configuredClasses) {
        const keyLower = cfg.DecisionClass.trim().toLowerCase();
        configByClass.set(keyLower, cfg);
        statsByClassLower.set(keyLower, emptyStat(cfg.DecisionClass));
    }

    for (const p of settledProposals) {
        // Finding 753: key decision classes identically to the server advisor via FormatDecisionClassKey.
        const conceptType =
            p.ConceptTypeName ??
            (p.AppliedGraphConceptID ? (options?.ConceptTypeById?.Get(p.AppliedGraphConceptID) ?? null) : null);
        const clsDisplay = FormatDecisionClassKey(p.ProposalType, conceptType);
        const keyLower = clsDisplay.toLowerCase();
        let stat = statsByClassLower.get(keyLower);
        if (!stat) {
            stat = emptyStat(clsDisplay);
            statsByClassLower.set(keyLower, stat);
        }
        // Finding 753: count ONLY human-settled rows using single canonical EvaluateHumanAIAgreement
        // (auto-promoted rows never count as human decisions or agreements).
        const evalResult = EvaluateHumanAIAgreement(p, {
            HumanSettledRequestIds: options?.HumanSettledRequestIds,
        });
        if (!evalResult.IsHumanSettled) {
            continue;
        }
        stat.Total++;
        if (evalResult.AgreedWithAI === null) {
            continue;
        }
        if (evalResult.AgreedWithAI) {
            stat.OverallAgreed++;
            if (evalResult.IsBlindSample) stat.BlindAgreed++;
        } else {
            stat.OverallOverruled++;
            if (evalResult.IsBlindSample) stat.BlindOverruled++;
            const category = CategorizeFleetOverruleReason(p.HumanOverruleReason);
            stat.Reasons.set(category, (stat.Reasons.get(category) ?? 0) + 1);
        }
    }

    return [...statsByClassLower.entries()]
        .sort((a, b) => a[1].DisplayClass.localeCompare(b[1].DisplayClass))
        .map(([keyLower, stat]) => {
            const cfg = configByClass.get(keyLower);
            const cls = cfg?.DecisionClass ?? stat.DisplayClass;
            const mode: MJGraphDecisionClassEntity['Mode'] = cfg?.Mode ?? DEFAULT_FLEET_DECISION_CLASS_MODE;
            const blindCompared = stat.BlindAgreed + stat.BlindOverruled;
            const blindAgreementRate = blindCompared > 0 ? stat.BlindAgreed / blindCompared : null;
            const overallCompared = stat.OverallAgreed + stat.OverallOverruled;
            const overallAgreementRate = overallCompared > 0 ? stat.OverallAgreed / overallCompared : null;
            const isRatificationClass = cls.trim().toLowerCase().startsWith('ratify provisional item');
            const suggestion =
                !isRatificationClass &&
                blindCompared >= MIN_FLEET_DECISIONS_FOR_SUGGESTION &&
                blindAgreementRate !== null &&
                blindAgreementRate > MIN_FLEET_AGREEMENT_FOR_SUGGESTION &&
                mode !== 'Auto';

            const reasons: FleetOverruleReasonCount[] = [...stat.Reasons.entries()]
                .map(([Category, Count]) => ({ Category, Count }))
                .sort((a, b) => b.Count - a.Count || a.Category.localeCompare(b.Category));

            return {
                GraphID: graph.ID,
                GraphName: graph.Name,
                DecisionClassID: cfg?.ID ?? null,
                DecisionClass: cls,
                Mode: mode,
                LastChangedByUser: cfg?.LastChangedByUser ?? null,
                LastChangedAt: cfg?.LastChangedAt ?? null,
                DecisionCount: stat.Total,
                BlindDecisionCount: blindCompared,
                AgreedWithAICount: stat.BlindAgreed,
                OverruledAICount: stat.BlindOverruled,
                AgreementRate: blindAgreementRate,
                OverallAgreedWithAICount: stat.OverallAgreed,
                OverallOverruledAICount: stat.OverallOverruled,
                OverallAgreementRate: overallAgreementRate,
                OverruleReasonCounts: reasons,
                AutonomySuggestion: suggestion,
                AutonomySuggestionNote: suggestion
                    ? `${Math.round((blindAgreementRate ?? 0) * 1000) / 10}% blind-sample agreement across ${blindCompared} blind decisions — read-only suggestion`
                    : blindCompared === 0
                      ? 'Not enough blind-sample human review data yet'
                      : null,
                CanApprove: graph.CanApprove,
            };
        });
}

/** Evaluates which `Approved` concepts have `(documentEntityName, documentRecordId)` as their SOLE remaining `SourcedFrom` source (D43). */
export function EvaluateSoleSourceApprovedConcepts(
    documentEntityName: string,
    documentEntityId: string | null,
    documentRecordId: string,
    approvedConcepts: ReadonlyArray<Pick<MJGraphConceptEntity, 'ID' | 'Name' | 'GraphID' | 'Graph' | 'Status' | 'ApprovalMode'>>,
    allSourcedFromEdges: ReadonlyArray<Pick<MJGraphEdgeEntity, 'EdgeType' | 'SourceRecordID' | 'TargetEntityID' | 'TargetEntity' | 'TargetRecordID' | 'Status'>>,
): CanonSoleSourceConceptItem[] {
    const edgesByConcept = new UUIDMap<Array<Pick<MJGraphEdgeEntity, 'EdgeType' | 'SourceRecordID' | 'TargetEntityID' | 'TargetEntity' | 'TargetRecordID' | 'Status'>>>();
    for (const edge of allSourcedFromEdges) {
        if (edge.Status === 'Rejected' || edge.EdgeType !== 'SourcedFrom') continue;
        const list = edgesByConcept.Get(edge.SourceRecordID) ?? [];
        list.push(edge);
        edgesByConcept.Set(edge.SourceRecordID, list);
    }

    const items: CanonSoleSourceConceptItem[] = [];
    for (const concept of approvedConcepts) {
        if (concept.Status !== 'Approved') continue;
        const edges = edgesByConcept.Get(concept.ID) ?? [];
        const hasOther = edges.some((e) => !isMatchingDocTarget(e, documentEntityName, documentEntityId, documentRecordId));
        if (hasOther) continue;

        const graphName = concept.Graph?.trim() || concept.GraphID;
        const visibilityNote =
            concept.ApprovalMode === 'Policy' || concept.ApprovalMode === 'AI Reviewer'
                ? ' Non-human approval: hidden from non-approvers until resolved.'
                : '';

        items.push({
            ConceptID: concept.ID,
            ConceptName: concept.Name,
            GraphID: concept.GraphID,
            GraphName: graphName,
            ApprovalMode: concept.ApprovalMode,
            WarningMessage: `"${concept.Name}" in "${graphName}" will lose its last source and enter steward review.${visibilityNote}`,
        });
    }

    return items.sort((a, b) => a.GraphName.localeCompare(b.GraphName) || a.ConceptName.localeCompare(b.ConceptName));
}

function isMatchingDocTarget(
    edge: Pick<MJGraphEdgeEntity, 'TargetEntityID' | 'TargetEntity' | 'TargetRecordID'>,
    documentEntityName: string,
    documentEntityId: string | null,
    documentRecordId: string,
): boolean {
    const idMatch = IsValidUUID(edge.TargetRecordID) && IsValidUUID(documentRecordId)
        ? UUIDsEqual(edge.TargetRecordID, documentRecordId)
        : edge.TargetRecordID.trim().toLowerCase() === documentRecordId.trim().toLowerCase();
    if (!idMatch) return false;
    if (documentEntityId && edge.TargetEntityID) return UUIDsEqual(edge.TargetEntityID, documentEntityId);
    if (edge.TargetEntity) return edge.TargetEntity.trim().toLowerCase() === documentEntityName.trim().toLowerCase();
    return true;
}
