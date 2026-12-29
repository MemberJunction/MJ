/**
 * @fileoverview Independent Canon Proposal AI Reviewer with D41 overrule few-shot memory,
 * Bayesian confidence calibration, strict model separation (D33/A7), and blind holdout (Wave 5.2).
 *
 * @module @memberjunction/ai-agents
 */

import { LogError, LogWarning, RunView, ServerOperationScopeManager, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    ClassifyReviewBriefBlindSample, EvaluateHumanAIAgreement, FormatDecisionClassKey,
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION, LoadConceptTypesById, LoadHumanSettledRequestIds,
    ResolveProposalConceptTypeName, type AutomaticProposalPromotionResult, type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import { AIPromptParams, type AIPromptRunResult } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { CleanAndParseJSON, EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    AssertDistinctReviewerModel, CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME, CANON_PROPOSAL_REVIEWER_CONFIG_NAME,
    EscapeUntrustedReviewPromptText, GetConfiguredCanonReviewerModelIDs, NoCredentialedReviewerModelError,
    ResolveIndependentReviewerModelID, ResolveIndependentReviewerModelSelection,
} from './CanonProposalAIReviewerModels';
import { ResolveAndValidateProviderPromptOverride } from '../learning/CanonProviderModelBinding';
import {
    PersistCanonAIReviewStampAtomically,
    ReadCanonKnowledgeHubNumericSetting,
    TryAutoPromoteAfterAIReview,
} from './CanonProposalReviewBatchHelpers';
import {
    BuildCanonReviewBrief, DEFAULT_BLIND_RECOMMENDATION_SAMPLE_RATE, RenderCanonReviewBriefMarkdown,
    ShouldHideRecommendationForBlindSample, type CanonAIReviewerDecisionValue, type CanonReviewBrief,
    type CanonReviewBriefDependent, type CanonReviewBriefEvidenceLink, type CanonReviewImpactLevel,
    type CanonReviewProposalType,
} from './CanonReviewBriefBuilder';

export {
    AssertDistinctReviewerModel, CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME, CANON_PROPOSAL_REVIEWER_CONFIG_NAME,
    EscapeUntrustedReviewPromptText, GetConfiguredCanonReviewerModelIDs, NoCredentialedReviewerModelError,
    ResolveIndependentReviewerModelID, ResolveIndependentReviewerModelSelection,
};
/** Host setting key in `MJ: Application Settings` (Knowledge Hub) for D41 blind-sample rate (Finding 595). */
export const CANON_BLIND_SAMPLE_RATE_SETTING_KEY = 'canon.aiReview.blindSampleRate';
/** Host setting key for default max per-graph overrule few-shot examples (Finding 750). */
export const CANON_MAX_OVERRULE_FEW_SHOT_SETTING_KEY = 'canon.aiReview.maxOverruleFewShotExamples';
/** Host setting key for max settled calibration history rows (Finding 750). */
export const CANON_MAX_CALIBRATION_HISTORY_SETTING_KEY = 'canon.aiReview.maxCalibrationHistoryRows';

const PROPOSAL_LEDGER_ENTITY = 'MJ: AI Agent Learning Cycle Proposals';
const GRAPHS_ENTITY = 'MJ: Graphs';

/** Default maximum per-graph overrule few-shot examples passed to the AI reviewer prompt (D41). */
export const DEFAULT_MAX_OVERRULE_FEW_SHOT_EXAMPLES = 8; // Caps per-graph overrule few-shot prompt context size
/** Default Bayesian prior pseudo-count weighting cross-graph agreement history (D41). */
export const DEFAULT_CROSS_GRAPH_PRIOR_STRENGTH = 4; // Weak prior weight so local graph history outweighs cross-graph after >4 decisions
/** Neutral prior agreement rate when neither local nor cross-graph history exists. */
export const DEFAULT_PRIOR_AGREEMENT_RATE = 0.75; // Neutral baseline AI-human agreement prior with zero history
/** Default row cap when scanning settled proposals for calibration statistics. */
export const DEFAULT_MAX_CALIBRATION_HISTORY_ROWS = 250; // Bounds calibration query scan size per review
/** Minimum calibrated confidence returned for non-zero raw confidence. */
export const MIN_CALIBRATED_CONFIDENCE = 0.0; // Lower bound for DECIMAL(5,4) calibrated confidence
/** Maximum calibrated confidence returned after Bayesian calibration. */
export const MAX_CALIBRATED_CONFIDENCE = 1.0; // Upper bound for DECIMAL(5,4) calibrated confidence

/** Entity-derived proposal status union. */
export type CanonProposalLedgerStatus = MJAIAgentLearningCycleProposalEntity['Status'];

/** One prior human overrule example strictly scoped to the current graph (D41). */
export interface CanonOverruleFewShotExample {
    readonly ProposalID: string;
    readonly ProposalType: CanonReviewProposalType;
    readonly Title: string;
    readonly Claim: string;
    readonly AIReviewerDecision: CanonAIReviewerDecisionValue;
    readonly HumanOutcome: 'Approved' | 'Rejected';
    readonly HumanOverruleReason: string;
}

/** Counts-only agreement summary (safe for cross-graph aggregation with zero text leak). */
export interface CanonAgreementStats {
    readonly TotalDecided: number;
    readonly AgreedCount: number;
    readonly OverruledCount: number;
}

/** Calibration context loaded for one graph & optional decision class (D41). */
export interface CanonOverruleCalibrationContext {
    readonly GraphID: string;
    readonly DecisionClass: string | null;
    /** Few-shot overrule examples strictly from `GraphID` — NEVER populated from other graphs. */
    readonly FewShotExamples: readonly CanonOverruleFewShotExample[];
    /** Local agreement stats for `GraphID`. */
    readonly GraphStats: CanonAgreementStats;
    /** Local agreement stats measured strictly on D41 blind-sampled proposals (`IsRecommendationHidden === true`, Finding 595). */
    readonly BlindSampleStats: CanonAgreementStats;
    /** Counts-only agreement stats from OTHER graphs (zero proposal text ever fetched or stored). */
    readonly CrossGraphStats: CanonAgreementStats;
}

/** Options controlling {@link LoadOverruleCalibrationContext}. */
export interface LoadOverruleCalibrationOptions {
    /** Max few-shot overrule examples returned from `graphId` (default `8`, max `25`). */
    readonly MaxFewShotExamples?: number;
    /** Max settled rows scanned per query (default `250`). */
    readonly MaxHistoryRows?: number;
}

import { AssertCanonOperationNotAborted, CanonGovernanceError } from './CanonGovernanceError';
import { EnsureProviderScopedAICatalog, ExtractLearningPromptRunCostUSD, GetProviderScopedAIEngine, IsEngineBoundToProvider, LearningPromptExecutionError, RenderSecondaryProviderPromptTemplate } from '../learning/CanonLearningPromptUtils';

/** Input passed to an {@link ICanonAIReviewerModel} implementation. */
export interface CanonAIReviewModelInput {
    readonly ProposalID: string;
    readonly ProposalType: CanonReviewProposalType;
    readonly Title: string;
    readonly Claim: string;
    readonly TargetSummary: string;
    readonly ProposedPayload: string;
    readonly ImpactLevel: CanonReviewImpactLevel;
    readonly ConfidenceScore: number | null;
    readonly EvidenceLinks: readonly CanonReviewBriefEvidenceLink[];
    /** True when one or more evidence excerpts were withheld due to scope or proposer permissions (Finding 904). */
    readonly ExcerptsWithheld?: boolean;
    readonly ExcerptsWithheldReason?: string | null;
    readonly Dependents: readonly CanonReviewBriefDependent[];
    readonly ReviewerModelID: string;
    readonly ReviewerVendorID?: string | null;
    readonly OverruleFewShotExamples: readonly CanonOverruleFewShotExample[];
    /** True when this proposal is a D41 blind calibration sample; suppresses plaintext result/messages in `MJ: AI Prompt Runs` (Finding 772). */
    readonly IsBlindSample?: boolean;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly AbortSignal?: AbortSignal;
    /** Optional durable review lease token verified under lock before stamping (Astra R5-H9 / Opus R5-M5). */
    readonly ExpectedClaimToken?: string;
    readonly ClaimNow?: () => Date;
}

/** Structured output returned by an {@link ICanonAIReviewerModel} implementation. */
export interface CanonAIReviewModelOutput {
    readonly Decision: CanonAIReviewerDecisionValue;
    readonly Rationale: string;
    readonly Confidence: number;
    readonly CaseFor: readonly string[];
    readonly CaseAgainst: readonly string[];
    /** Optional model ID reported by the underlying runner so strict separation can be re-verified. */
    readonly ActualModelID?: string;
    /** Optional USD cost reported by the prompt run for pre-call batch budget accounting. */
    readonly CostUSD?: number | null;
}

/** Injectable AI reviewer model contract for testing and production execution. */
export interface ICanonAIReviewerModel {
    Review(input: CanonAIReviewModelInput): Promise<CanonAIReviewModelOutput>;
}

/** Parameters for {@link ReviewCanonProposalWithAI}. */
export interface ReviewCanonProposalWithAIParams {
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly GraphID: string;
    /** Optional decision class filter (e.g., `ProposalType`) for overrule history scoping. */
    readonly DecisionClass?: string | null;
    /** Explicit independent reviewer model ID — MUST NOT equal stored `Proposal.ProposingModelID` (Finding 594). */
    readonly ReviewerModelID: string;
    readonly ReviewerVendorID?: string | null;
    readonly TargetSummary: string;
    readonly EvidenceLinks?: readonly CanonReviewBriefEvidenceLink[];
    readonly EvidenceLinksTruncated?: boolean;
    readonly TotalEvidenceLinksCount?: number;
    readonly ExcerptsWithheld?: boolean;
    readonly ExcerptsWithheldReason?: string | null;
    readonly Dependents?: readonly CanonReviewBriefDependent[];
    readonly DependentsTruncated?: boolean;
    readonly TotalDependentsCount?: number;
    /** Optional blind-recommendation sample rate in `[0, 1]` (when omitted, reads host setting `canon.aiReview.blindSampleRate` defaulting to `0.10`, Finding 595). */
    readonly BlindSampleRate?: number;
    /** Optional explicit blind-sample override. */
    readonly ForceHideRecommendation?: boolean;
    /** Optional injectable AI reviewer model (defaults to {@link ManagedPromptCanonAIReviewerModel}). */
    readonly ReviewerModel?: ICanonAIReviewerModel;
    /** Optional pre-loaded calibration context (skips DB queries when provided). */
    readonly CalibrationContext?: CanonOverruleCalibrationContext;
    /** Optional Bayesian prior strength override (default `4`). */
    readonly CalibrationPriorStrength?: number;
    /** Optional timestamp override for `AIReviewedAt` (default `new Date()`). */
    readonly ReviewedAt?: Date;
    /** When `false`, stamps fields in memory without calling `Proposal.Save()` (default `true`). */
    readonly SaveProposal?: boolean;
    /** When `true` (default), attempts governed automatic promotion via `ApplyAutomaticProposalPromotion` after an `Approve` verdict when the provider supports entity transactions (Slice 5.3 / Finding 586). */
    readonly AutoPromoteAfterReview?: boolean;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly AbortSignal?: AbortSignal;
    /** Optional durable review lease token verified under lock before stamping (Astra R5-H9 / Opus R5-M5). */
    readonly ExpectedClaimToken?: string;
    readonly ClaimNow?: () => Date;
}

/** Result returned by {@link ReviewCanonProposalWithAI}. */
export interface ReviewCanonProposalWithAIResult {
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly Brief: CanonReviewBrief;
    readonly MarkdownBrief: string;
    readonly RawConfidence: number;
    readonly CalibratedConfidence: number;
    readonly CalibrationContext: CanonOverruleCalibrationContext;
    readonly AutoPromotionResult: AutomaticProposalPromotionResult | null;
    /** Recorded USD cost of the reviewer prompt run when reported by the model runner. */
    readonly CostUSD?: number | null;
}

interface LocalProposalHistoryRow {
    ID: string;
    ProposalType: CanonReviewProposalType;
    AppliedGraphConceptID?: string | null;
    ProposedPayload?: string | null;
    Title: string | null;
    Claim: string | null;
    AIReviewerDecision: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
    Status: CanonProposalLedgerStatus;
    HumanOverruleReason: string | null;
    ReviewBrief?: string | null;
    ApprovalRequestID?: string | null;
    PromotionRoute?: MJAIAgentLearningCycleProposalEntity['PromotionRoute'] | null;
}

interface CrossGraphProposalCountRow {
    ID: string;
    ProposalType?: CanonReviewProposalType;
    AppliedGraphConceptID?: string | null;
    ProposedPayload?: string | null;
    AIReviewerDecision: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
    Status: CanonProposalLedgerStatus;
    ApprovalRequestID?: string | null;
    PromotionRoute?: MJAIAgentLearningCycleProposalEntity['PromotionRoute'] | null;
}

interface ManagedPromptReviewJsonPayload {
    decision?: string;
    Decision?: string;
    rationale?: string;
    Rationale?: string;
    confidence?: number;
    Confidence?: number;
    caseFor?: string[];
    CaseFor?: string[];
    caseAgainst?: string[];
    CaseAgainst?: string[];
}

const VALID_REVIEWER_DECISIONS: ReadonlySet<string> = new Set<CanonAIReviewerDecisionValue>([
    'Approve',
    'Needs Revision',
    'Reject',
]);

function summarizeAgreementRows(
    rows: readonly Pick<CrossGraphProposalCountRow, 'AIReviewerDecision' | 'Status' | 'ApprovalRequestID' | 'PromotionRoute'>[],
    humanSettledRequestIds?: UUIDSet | ReadonlySet<string> | null,
): CanonAgreementStats {
    let totalDecided = 0;
    let agreedCount = 0;
    let overruledCount = 0;
    for (const row of rows) {
        // Finding 753: single canonical human-settlement & agreement definition (excludes auto-promotions).
        const evalResult = EvaluateHumanAIAgreement(row, { HumanSettledRequestIds: humanSettledRequestIds });
        if (!evalResult.IsHumanSettled || evalResult.AgreedWithAI === null) {
            continue;
        }
        totalDecided++;
        if (evalResult.AgreedWithAI) {
            agreedCount++;
        } else {
            overruledCount++;
        }
    }
    return { TotalDecided: totalDecided, AgreedCount: agreedCount, OverruledCount: overruledCount };
}

/**
 * Reads the host-configured D41 blind-recommendation sample rate (`canon.aiReview.blindSampleRate`)
 * scoped strictly to `Knowledge Hub` in `MJ: Application Settings`, logging fallbacks to `0.10`
 * (Findings 595 & 750).
 */
export async function ReadBlindRecommendationSampleRate(
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<number> {
    return ReadCanonKnowledgeHubNumericSetting(
        CANON_BLIND_SAMPLE_RATE_SETTING_KEY,
        DEFAULT_BLIND_RECOMMENDATION_SAMPLE_RATE,
        0,
        1,
        false,
        contextUser,
        provider,
    );
}

/** Summarizes human-AI agreement strictly across human-settled D41 blind samples (`IsRecommendationHidden === true`, Findings 595 & 753). */
export function SummarizeBlindSampleAgreement(
    rows: readonly Pick<LocalProposalHistoryRow, 'AIReviewerDecision' | 'Status' | 'ReviewBrief' | 'ApprovalRequestID' | 'PromotionRoute'>[],
    humanSettledRequestIds?: UUIDSet | ReadonlySet<string> | null,
): CanonAgreementStats {
    const blindRows = rows.filter((row) => ClassifyReviewBriefBlindSample(row.ReviewBrief) === 'blind');
    return summarizeAgreementRows(blindRows, humanSettledRequestIds);
}

function parseDecisionClassKey(decisionClass: string | null): {
    readonly ProposalType: string | null;
    readonly ConceptType: string | null;
    readonly HasConceptTypeSuffix: boolean;
} {
    if (!decisionClass) return { ProposalType: null, ConceptType: null, HasConceptTypeSuffix: false };
    const sepIdx = decisionClass.indexOf(':');
    if (sepIdx <= 0) {
        return { ProposalType: decisionClass.trim() || null, ConceptType: null, HasConceptTypeSuffix: false };
    }
    const proposalType = decisionClass.slice(0, sepIdx).trim() || null;
    const conceptType = decisionClass.slice(sepIdx + 1).trim() || null;
    return {
        ProposalType: proposalType,
        ConceptType: conceptType,
        HasConceptTypeSuffix: Boolean(conceptType),
    };
}

/** Fixed client-safe failure message persisted to `AIReviewLastError` for blind items (Finding 836). */
export const BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE =
    'AI review failed for blind calibration sample; details withheld (Decision A50).';

/** Error tagging failures on D41 blind calibration samples so raw details never leak (Finding 836). */
export class BlindCalibrationReviewError extends Error {
    public readonly IsBlindSample = true;
    public readonly CauseDetail: string;
    public readonly CostUSD: number | null | undefined;
    public readonly PromptRunID: string | null;
    public readonly PromptExecuted: boolean;
    public constructor(
        causeMessage: string,
        meta?: {
            readonly CostUSD?: number | null;
            readonly PromptRunID?: string | null;
            readonly PromptExecuted?: boolean;
        },
    ) {
        super(BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE);
        this.name = 'BlindCalibrationReviewError';
        this.CauseDetail = causeMessage;
        this.CostUSD = meta?.CostUSD;
        this.PromptRunID = meta?.PromptRunID ?? null;
        this.PromptExecuted = meta?.PromptExecuted === true;
    }
}

async function loadCalibrationHistoryRows(input: {
    readonly GraphID: string;
    readonly ProposalTypeFilter: string | null;
    readonly MaxHistoryRows: number;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<{ readonly LocalRows: LocalProposalHistoryRow[]; readonly CrossRows: CrossGraphProposalCountRow[] }> {
    const graphsEntityId = input.Provider.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;
    const scopeEntityClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';
    const decisionClassClause = input.ProposalTypeFilter ? ` AND [ProposalType] = '${EscapeSQLString(input.ProposalTypeFilter)}'` : '';
    const escapedGraphId = EscapeSQLString(input.GraphID);
    const settledClause = `[AIReviewerDecision] IS NOT NULL AND [Status] IN ('Approved', 'Applied', 'Rejected')`;
    const rv = RunView.FromMetadataProvider(input.Provider);
    const [localRes, crossRes] = await ServerOperationScopeManager.Instance.RunWithAuthority(
        { operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION, source: 'ServerEngine', allowedEntities: [PROPOSAL_LEDGER_ENTITY], userId: input.ContextUser.ID },
        () =>
            rv.RunViews(
                [
                    {
                        EntityName: PROPOSAL_LEDGER_ENTITY,
                        Fields: ['ID', 'ProposalType', 'AppliedGraphConceptID', 'ProposedPayload', 'Title', 'Claim', 'AIReviewerDecision', 'Status', 'HumanOverruleReason', 'ReviewBrief', 'ApprovalRequestID', 'PromotionRoute'],
                        ExtraFilter: `${scopeEntityClause}[PrimaryScopeRecordID] = '${escapedGraphId}' AND ${settledClause}${decisionClassClause}`,
                        OrderBy: '__mj_UpdatedAt DESC',
                        MaxRows: input.MaxHistoryRows,
                        ResultType: 'simple',
                    },
                    {
                        EntityName: PROPOSAL_LEDGER_ENTITY,
                        // Finding 1122: select ProposedPayload strictly on the server to derive ConceptTypeName for
                        // rejected cross-graph rows; zero cross-graph text is ever returned or sent to prompts.
                        Fields: ['ID', 'ProposalType', 'AppliedGraphConceptID', 'ProposedPayload', 'AIReviewerDecision', 'Status', 'ApprovalRequestID', 'PromotionRoute'],
                        ExtraFilter: `${scopeEntityClause}[PrimaryScopeRecordID] IS NOT NULL AND [PrimaryScopeRecordID] <> '${escapedGraphId}' AND ${settledClause}${decisionClassClause}`,
                        OrderBy: '__mj_UpdatedAt DESC',
                        MaxRows: input.MaxHistoryRows,
                        ResultType: 'simple',
                    },
                ],
                input.ContextUser,
            ),
    );
    // Finding 839: fail closed on history read errors instead of degrading to empty calibration stats.
    if (!localRes.Success) {
        throw new Error(`CanonProposalAIReviewer: failed loading local overrule history for graph '${input.GraphID}': ${localRes.ErrorMessage ?? 'unknown error'}`);
    }
    if (!crossRes.Success) {
        throw new Error(`CanonProposalAIReviewer: failed loading cross-graph agreement stats for graph '${input.GraphID}': ${crossRes.ErrorMessage ?? 'unknown error'}`);
    }
    return { LocalRows: (localRes.Results ?? []) as LocalProposalHistoryRow[], CrossRows: (crossRes.Results ?? []) as CrossGraphProposalCountRow[] };
}

/** Loads D41 overrule calibration context (Findings 595, 596, 739, 753, 768, 787, 788, 832, 839 & 840). */
export async function LoadOverruleCalibrationContext(
    graphId: string,
    decisionClass: string | null | undefined,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
    options?: LoadOverruleCalibrationOptions,
): Promise<CanonOverruleCalibrationContext> {
    const trimmedGraphId = (graphId ?? '').trim();
    const normalizedClass = decisionClass?.trim() ? decisionClass.trim() : null;
    if (trimmedGraphId.length === 0) {
        return {
            GraphID: '',
            DecisionClass: normalizedClass,
            FewShotExamples: [],
            GraphStats: { TotalDecided: 0, AgreedCount: 0, OverruledCount: 0 },
            BlindSampleStats: { TotalDecided: 0, AgreedCount: 0, OverruledCount: 0 },
            CrossGraphStats: { TotalDecided: 0, AgreedCount: 0, OverruledCount: 0 },
        };
    }

    const resolvedProvider = provider ?? contextUser?.OwningProvider;
    if (!resolvedProvider) {
        throw new Error('LoadOverruleCalibrationContext: a metadata provider is required (Finding 768).');
    }

    // Finding 1128: honor admin-configured setting values without artificial hardcoded upper ceilings.
    const configuredMaxFewShot =
        options?.MaxFewShotExamples !== undefined
            ? options.MaxFewShotExamples
            : await ReadCanonKnowledgeHubNumericSetting(CANON_MAX_OVERRULE_FEW_SHOT_SETTING_KEY, DEFAULT_MAX_OVERRULE_FEW_SHOT_EXAMPLES, 0, Number.MAX_SAFE_INTEGER, true, contextUser, resolvedProvider);
    const configuredMaxHistory =
        options?.MaxHistoryRows !== undefined
            ? options.MaxHistoryRows
            : await ReadCanonKnowledgeHubNumericSetting(CANON_MAX_CALIBRATION_HISTORY_SETTING_KEY, DEFAULT_MAX_CALIBRATION_HISTORY_ROWS, 1, Number.MAX_SAFE_INTEGER, true, contextUser, resolvedProvider);
    const maxFewShot = Math.max(0, Math.floor(configuredMaxFewShot));
    const maxHistoryRows = Math.max(1, Math.floor(configuredMaxHistory));

    const parsedClass = parseDecisionClassKey(normalizedClass);
    const history = await loadCalibrationHistoryRows({
        GraphID: trimmedGraphId,
        ProposalTypeFilter: parsedClass.ProposalType,
        MaxHistoryRows: maxHistoryRows,
        ContextUser: contextUser,
        Provider: resolvedProvider,
    });
    let localRows = history.LocalRows;
    let crossRows = history.CrossRows;

    // Findings 788 & 840: filter BOTH typed and untyped class keys via canonical FormatDecisionClassKey
    // so an untyped class key ("Create Canon Concept") never counts typed rows ("Create Canon Concept:Policy").
    if (normalizedClass && parsedClass.ProposalType) {
        const conceptIds = Array.from(
            new UUIDSet([...localRows, ...crossRows].map((r) => r.AppliedGraphConceptID).filter((id): id is string => typeof id === 'string' && id.trim().length > 0)),
        );
        const conceptTypeById = await LoadConceptTypesById(conceptIds, contextUser, resolvedProvider);
        const normalizedTarget = FormatDecisionClassKey(parsedClass.ProposalType as CanonReviewProposalType, parsedClass.ConceptType).toLowerCase();
        const matchesClass = (row: {
            ProposalType?: CanonReviewProposalType;
            AppliedGraphConceptID?: string | null;
            ProposedPayload?: string | null;
        }): boolean => {
            const pType = row.ProposalType ?? (parsedClass.ProposalType as CanonReviewProposalType);
            const cType = ResolveProposalConceptTypeName(
                { AppliedGraphConceptID: row.AppliedGraphConceptID ?? null, ProposedPayload: row.ProposedPayload ?? null },
                conceptTypeById,
            );
            return FormatDecisionClassKey(pType, cType).toLowerCase() === normalizedTarget;
        };
        localRows = localRows.filter(matchesClass);
        crossRows = crossRows.filter(matchesClass);
    }

    const allRequestIds = Array.from(
        new UUIDSet([...localRows, ...crossRows].map((r) => r.ApprovalRequestID).filter((id): id is string => typeof id === 'string' && id.trim().length > 0)),
    );
    const humanRequestIds = await LoadHumanSettledRequestIds(allRequestIds, contextUser, resolvedProvider);

    const fewShotExamples: CanonOverruleFewShotExample[] = [];
    for (const row of localRows) {
        if (fewShotExamples.length >= maxFewShot) break;
        const reason = row.HumanOverruleReason?.trim() ?? '';
        const evalResult = EvaluateHumanAIAgreement(row, { HumanSettledRequestIds: humanRequestIds });
        if (!reason || !evalResult.IsHumanSettled || evalResult.AgreedWithAI !== false || !evalResult.HumanOutcome || !row.AIReviewerDecision) continue;
        fewShotExamples.push({
            ProposalID: row.ID,
            ProposalType: row.ProposalType,
            Title: (row.Title ?? '').trim(),
            Claim: (row.Claim ?? '').trim(),
            AIReviewerDecision: row.AIReviewerDecision,
            HumanOutcome: evalResult.HumanOutcome,
            HumanOverruleReason: reason,
        });
    }

    return {
        GraphID: trimmedGraphId,
        DecisionClass: normalizedClass,
        FewShotExamples: fewShotExamples,
        GraphStats: summarizeAgreementRows(localRows, humanRequestIds),
        BlindSampleStats: SummarizeBlindSampleAgreement(localRows, humanRequestIds),
        CrossGraphStats: summarizeAgreementRows(crossRows, humanRequestIds),
    };
}

/**
 * Calibrates raw AI reviewer confidence via Bayesian Beta-Binomial shrinkage (D41):
 * - Cross-graph agreement rate serves as a **weak prior** of fixed pseudo-count weight
 *   (`priorStrength`, default `4`).
 * - The target graph's own local decision history enters with full weight `graphStats.TotalDecided`,
 *   so local history cleanly outweighs cross-graph history as local decisions accumulate.
 * - Result is clamped to `[0, 1]` and rounded to 4 decimal places (`DECIMAL(5,4)`).
 */
export function CalibrateAIReviewerConfidence(
    rawConfidence: number,
    graphStats: CanonAgreementStats,
    crossGraphStats: CanonAgreementStats,
    options?: { readonly PriorStrength?: number },
): number {
    const clampedRaw = Number.isFinite(rawConfidence)
        ? Math.max(MIN_CALIBRATED_CONFIDENCE, Math.min(MAX_CALIBRATED_CONFIDENCE, rawConfidence))
        : 0;
    if (clampedRaw <= 0) {
        return 0;
    }

    const priorStrength =
        typeof options?.PriorStrength === 'number' && Number.isFinite(options.PriorStrength) && options.PriorStrength > 0
            ? options.PriorStrength
            : DEFAULT_CROSS_GRAPH_PRIOR_STRENGTH;

    const crossTotal = Math.max(0, Math.floor(crossGraphStats.TotalDecided));
    const crossAgreed = Math.max(0, Math.min(crossTotal, Math.floor(crossGraphStats.AgreedCount)));
    const crossPriorRate =
        crossTotal > 0 ? (crossAgreed + 1) / (crossTotal + 2) : DEFAULT_PRIOR_AGREEMENT_RATE;

    const localTotal = Math.max(0, Math.floor(graphStats.TotalDecided));
    const localAgreed = Math.max(0, Math.min(localTotal, Math.floor(graphStats.AgreedCount)));

    const alpha0 = priorStrength * crossPriorRate;
    const posteriorAgreement = (alpha0 + localAgreed) / (priorStrength + localTotal);

    const calibrated = Math.max(
        MIN_CALIBRATED_CONFIDENCE,
        Math.min(MAX_CALIBRATED_CONFIDENCE, clampedRaw * posteriorAgreement),
    );
    return Math.round(calibrated * 10_000) / 10_000;
}

function parseReviewerDecision(raw: string | undefined): CanonAIReviewerDecisionValue {
    const trimmed = (raw ?? '').trim();
    if (VALID_REVIEWER_DECISIONS.has(trimmed)) {
        return trimmed as CanonAIReviewerDecisionValue;
    }
    throw new Error(
        `CanonProposalAIReviewer: invalid AI reviewer decision '${trimmed}' (expected 'Approve', 'Needs Revision', or 'Reject').`,
    );
}

/**
 * Production {@link ICanonAIReviewerModel} executing the managed `'Canon Proposal AI Review'`
 * prompt through {@link AIPromptRunner} with an explicit `override.modelId` (`!== ProposingModelID`).
 */
export class ManagedPromptCanonAIReviewerModel implements ICanonAIReviewerModel {
    private readonly promptName: string;
    private readonly runnerFactory: () => AIPromptRunner;

    public constructor(options?: {
        readonly PromptName?: string;
        readonly RunnerFactory?: () => AIPromptRunner;
    }) {
        this.promptName = options?.PromptName?.trim() || CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME;
        this.runnerFactory = options?.RunnerFactory ?? (() => new AIPromptRunner());
    }

    public async Review(input: CanonAIReviewModelInput): Promise<CanonAIReviewModelOutput> {
        const isSecondary = Boolean(input.Provider && !IsEngineBoundToProvider(AIEngine.Instance, input.Provider));
        const aiEngine = isSecondary && input.Provider
            ? await EnsureProviderScopedAICatalog(input.Provider, input.ContextUser)
            : GetProviderScopedAIEngine(input.Provider, input.ContextUser);
        if (!aiEngine.Loaded) { await aiEngine.Config(false, input.ContextUser, input.Provider); }
        const prompt = (aiEngine.Prompts ?? []).find(
            (p) => (p.Name ?? '').trim().toLowerCase() === this.promptName.toLowerCase(),
        );
        if (!prompt) {
            throw new Error(
                `ManagedPromptCanonAIReviewerModel: managed prompt '${this.promptName}' was not found in AIEngine.`,
            );
        }

        const reviewerConfig = (aiEngine.Configurations ?? []).find(
            (c) => (c.Name ?? '').trim().toLowerCase() === CANON_PROPOSAL_REVIEWER_CONFIG_NAME.toLowerCase(),
        );
        const promptParams = new AIPromptParams();
        promptParams.prompt = prompt;
        promptParams.contextUser = input.ContextUser;
        if (input.Provider) {
            promptParams.provider = input.Provider;
        }
        if (reviewerConfig?.ID) {
            promptParams.configurationId = reviewerConfig.ID;
        }
        if (input.AbortSignal) {
            AssertCanonOperationNotAborted(input.AbortSignal, 'ManagedPromptCanonAIReviewerModel');
            promptParams.cancellationToken = input.AbortSignal;
        }
        const binding = ResolveAndValidateProviderPromptOverride({
            Prompt: prompt, ModelID: input.ReviewerModelID, VendorID: input.ReviewerVendorID,
            ConfigurationID: reviewerConfig?.ID ?? null, Provider: input.Provider,
            AIEngineCatalog: aiEngine, IsSecondaryProvider: isSecondary,
        });
        promptParams.OmitResultAndMessagesInRunLog = input.IsBlindSample === true;
        promptParams.override = binding.VendorID
            ? { modelId: input.ReviewerModelID, vendorId: binding.VendorID }
            : { modelId: input.ReviewerModelID };
        promptParams.data = {
            ProposalID: input.ProposalID,
            ProposalType: input.ProposalType,
            Title: EscapeUntrustedReviewPromptText(input.Title),
            Claim: EscapeUntrustedReviewPromptText(input.Claim),
            TargetSummary: EscapeUntrustedReviewPromptText(input.TargetSummary),
            ProposedPayload: EscapeUntrustedReviewPromptText(input.ProposedPayload),
            ImpactLevel: input.ImpactLevel ?? 'Unclassified',
            ConfidenceScore: input.ConfidenceScore ?? null,
            EvidenceLinksJson: EscapeUntrustedReviewPromptText(JSON.stringify(input.EvidenceLinks)),
            DependentsJson: EscapeUntrustedReviewPromptText(JSON.stringify(input.Dependents)),
            OverruleFewShotExamplesJson: EscapeUntrustedReviewPromptText(JSON.stringify(input.OverruleFewShotExamples)),
            ExcerptsWithheld: input.ExcerptsWithheld === true,
            ExcerptsWithheldReason: input.ExcerptsWithheldReason
                ? EscapeUntrustedReviewPromptText(input.ExcerptsWithheldReason)
                : null,
        };

        if (isSecondary && input.Provider && prompt.TemplateID) {
            const rendered = await RenderSecondaryProviderPromptTemplate({ Prompt: prompt, Provider: input.Provider, ContextUser: input.ContextUser, Data: promptParams.data as Record<string, unknown>, Autoescape: false });
            if (rendered !== undefined) promptParams.systemPromptOverride = rendered;
        }
        const runner = this.runnerFactory();
        let runResult: AIPromptRunResult<ManagedPromptReviewJsonPayload>;
        try {
            runResult = await runner.ExecutePrompt<ManagedPromptReviewJsonPayload>(promptParams);
        } catch (execErr: unknown) {
            if (execErr instanceof CanonGovernanceError) { throw execErr; }
            const detail = execErr instanceof Error ? execErr.message : String(execErr);
            throw new LearningPromptExecutionError(
                `ManagedPromptCanonAIReviewerModel: prompt '${this.promptName}' threw during execution: ${detail}`,
                { CostUSD: null, HasUnknownCost: true, ModelID: input.ReviewerModelID ?? null },
            );
        }
        const preFlushCost = ExtractLearningPromptRunCostUSD(runResult.promptRun);
        const promptRunId = runResult.promptRun?.ID ?? null;
        // Opus R16-L6: Prefer the executed promptRun.ModelID (actual answering model after failover)
        // over modelInfo.modelId (selected primary model), matching Round 15 M8 across dreaming/replay.
        const actualModelId = runResult.promptRun?.ModelID ?? runResult.modelInfo?.modelId ?? undefined;
        // Opus HIGH-1 + Astra R3-H3: Flush queued prompt-run saves BEFORE reading final cost,
        // wrapping flush errors with captured cost metadata so spend is never lost.
        if (typeof runner.FlushPendingSaves === 'function') {
            try {
                await runner.FlushPendingSaves();
            } catch (flushErr: unknown) {
                const detail = flushErr instanceof Error ? flushErr.message : String(flushErr);
                const postFlushCost = ExtractLearningPromptRunCostUSD(runResult.promptRun) ?? preFlushCost;
                throw new LearningPromptExecutionError(
                    `ManagedPromptCanonAIReviewerModel: FlushPendingSaves failed for '${this.promptName}': ${detail}`,
                    { PromptRun: runResult.promptRun, PromptRunID: promptRunId, CostUSD: postFlushCost, ModelID: actualModelId ?? null },
                );
            }
        }
        const extractedCost = ExtractLearningPromptRunCostUSD(runResult.promptRun) ?? preFlushCost;
        const actualVendorId = runResult.promptRun?.VendorID?.trim() || runResult.modelInfo?.vendorId?.trim() || null;
        if (isSecondary && runResult.success) {
            if (!actualModelId || !UUIDsEqual(actualModelId, input.ReviewerModelID)) {
                throw new LearningPromptExecutionError(
                    `ManagedPromptCanonAIReviewerModel: unverified secondary ModelID '${actualModelId ?? 'none'}' (expected '${input.ReviewerModelID}').`,
                    { PromptRun: runResult.promptRun, PromptRunID: promptRunId, CostUSD: extractedCost, ModelID: actualModelId ?? null },
                );
            }
            if (!actualVendorId || !binding.AllowedVendorIDs.some((v) => UUIDsEqual(v, actualVendorId))) {
                throw new LearningPromptExecutionError(
                    `ManagedPromptCanonAIReviewerModel: unverified secondary VendorID '${actualVendorId ?? 'none'}' outside provider binding.`,
                    { PromptRun: runResult.promptRun, PromptRunID: promptRunId, CostUSD: extractedCost, ModelID: actualModelId ?? null },
                );
            }
        }
        const costMeta = {
            PromptRun: runResult.promptRun,
            PromptRunID: promptRunId,
            CostUSD: extractedCost,
            ModelID: actualModelId ?? null,
        };

        if (!runResult.success) {
            throw new LearningPromptExecutionError(
                `ManagedPromptCanonAIReviewerModel: prompt '${this.promptName}' execution failed: ${runResult.errorMessage ?? 'unknown error'}`,
                costMeta,
            );
        }

        const rawPayload: ManagedPromptReviewJsonPayload | null =
            typeof runResult.result === 'string'
                ? CleanAndParseJSON<ManagedPromptReviewJsonPayload>(runResult.result)
                : (runResult.result ?? null);

        if (!rawPayload || typeof rawPayload !== 'object') {
            throw new LearningPromptExecutionError(
                `ManagedPromptCanonAIReviewerModel: prompt '${this.promptName}' returned non-JSON or empty review output.`,
                costMeta,
            );
        }

        let decision: CanonAIReviewerDecisionValue;
        try {
            decision = parseReviewerDecision(rawPayload.Decision ?? rawPayload.decision);
        } catch (decisionErr: unknown) {
            throw new LearningPromptExecutionError(
                decisionErr instanceof Error ? decisionErr.message : String(decisionErr),
                costMeta,
            );
        }
        const rawConfidence = rawPayload.Confidence ?? rawPayload.confidence;
        if (typeof rawConfidence !== 'number' || !Number.isFinite(rawConfidence) || rawConfidence < 0 || rawConfidence > 1) {
            throw new LearningPromptExecutionError(
                `ManagedPromptCanonAIReviewerModel: prompt '${this.promptName}' returned invalid Confidence '${String(rawConfidence)}' (must be in [0, 1]).`,
                costMeta,
            );
        }
        const rationale =
            typeof (rawPayload.Rationale ?? rawPayload.rationale) === 'string'
                ? String(rawPayload.Rationale ?? rawPayload.rationale).trim()
                : '';
        const caseFor = Array.isArray(rawPayload.CaseFor) ? rawPayload.CaseFor : Array.isArray(rawPayload.caseFor) ? rawPayload.caseFor : [];
        const caseAgainst = Array.isArray(rawPayload.CaseAgainst) ? rawPayload.CaseAgainst : Array.isArray(rawPayload.caseAgainst) ? rawPayload.caseAgainst : [];
        return {
            Decision: decision,
            Rationale: rationale,
            Confidence: rawConfidence,
            CaseFor: caseFor.map((s) => String(s).trim()).filter(Boolean),
            CaseAgainst: caseAgainst.map((s) => String(s).trim()).filter(Boolean),
            ActualModelID: actualModelId,
            CostUSD: extractedCost,
        };
    }
}

/**
 * End-to-end Canon Proposal AI Reviewer (Wave 5 Slice 5.2 / Findings 594–596, 614, 633, 728, 752–757).
 */
export async function ReviewCanonProposalWithAI(
    params: ReviewCanonProposalWithAIParams,
): Promise<ReviewCanonProposalWithAIResult> {
    const proposal = params.Proposal;
    if (proposal.Status !== 'Awaiting Approval') {
        throw new Error(
            `CanonProposalAIReviewer: proposal '${proposal.ID}' has status '${proposal.Status}' and cannot be AI-reviewed (only 'Awaiting Approval' proposals may be reviewed).`,
        );
    }
    if (proposal.AIReviewedAt != null) {
        throw new Error(
            `CanonProposalAIReviewer: proposal '${proposal.ID}' was already AI-reviewed at ${String(proposal.AIReviewedAt)}; re-reviewing is refused (Finding 728).`,
        );
    }
    const proposingModelId = proposal.ProposingModelID;
    AssertDistinctReviewerModel(proposingModelId, params.ReviewerModelID);

    let resolvedDecisionClass = params.DecisionClass;
    if (resolvedDecisionClass === undefined) {
        let conceptType: string | null = null;
        if (proposal.AppliedGraphConceptID && params.Provider) {
            const cMap = await LoadConceptTypesById([proposal.AppliedGraphConceptID], params.ContextUser, params.Provider);
            conceptType = cMap.Get(proposal.AppliedGraphConceptID) ?? null;
        }
        resolvedDecisionClass = FormatDecisionClassKey(proposal.ProposalType, conceptType);
    }

    const calibrationContext =
        params.CalibrationContext ??
        (await LoadOverruleCalibrationContext(
            params.GraphID,
            resolvedDecisionClass,
            params.ContextUser,
            params.Provider,
        ));

    // Finding 772: decide blind-sample status BEFORE running the LLM prompt so blind prompt runs redact Messages & Result.
    const blindSampleRate =
        params.BlindSampleRate !== undefined
            ? params.BlindSampleRate
            : await ReadBlindRecommendationSampleRate(params.ContextUser, params.Provider);
    const isBlindSample =
        params.ForceHideRecommendation === true
            ? true
            : params.ForceHideRecommendation === false
              ? false
              : ShouldHideRecommendationForBlindSample(proposal.ID, blindSampleRate);

    const reviewerModel = params.ReviewerModel ?? new ManagedPromptCanonAIReviewerModel();
    let modelOutput: CanonAIReviewModelOutput;
    let effectiveReviewerModelId: string;
    let executedModelCostUSD: number | null | undefined;
    let promptExecuted = false;
    try {
        AssertCanonOperationNotAborted(params.AbortSignal, 'ReviewCanonProposalWithAI');
        modelOutput = await reviewerModel.Review({
            ProposalID: proposal.ID,
            ProposalType: proposal.ProposalType,
            Title: proposal.Title,
            Claim: proposal.Claim,
            TargetSummary: params.TargetSummary,
            ProposedPayload: proposal.ProposedPayload,
            ImpactLevel: proposal.ImpactLevel,
            ConfidenceScore: proposal.ConfidenceScore,
            EvidenceLinks: params.EvidenceLinks ?? [],
            ExcerptsWithheld: params.ExcerptsWithheld === true,
            ExcerptsWithheldReason: params.ExcerptsWithheldReason ?? null,
            Dependents: params.Dependents ?? [],
            ReviewerModelID: params.ReviewerModelID,
            ReviewerVendorID: params.ReviewerVendorID,
            OverruleFewShotExamples: calibrationContext.FewShotExamples,
            IsBlindSample: isBlindSample,
            ContextUser: params.ContextUser,
            Provider: params.Provider,
            AbortSignal: params.AbortSignal,
        });
        promptExecuted = true;
        executedModelCostUSD = modelOutput.CostUSD;
        if (params.AbortSignal?.aborted) {
            throw new CanonGovernanceError(
                'CANCELLED',
                `ReviewCanonProposalWithAI: cancelled after AI review prompt executed on proposal '${proposal.ID}'.`,
                'ReviewCanonProposalWithAI cancelled by AbortSignal.',
                executedModelCostUSD ?? undefined,
                executedModelCostUSD == null,
            );
        }
        const trimmedActualModelId = modelOutput.ActualModelID?.trim() ?? '';
        if (!trimmedActualModelId) {
            throw new LearningPromptExecutionError(
                `CanonProposalAIReviewer: reviewer model runner did not report ActualModelID for proposal '${proposal.ID}'; refusing to stamp review without verified model separation (D33/A7).`,
                { CostUSD: executedModelCostUSD ?? null },
            );
        }
        effectiveReviewerModelId = trimmedActualModelId;
        try {
            AssertDistinctReviewerModel(proposingModelId, effectiveReviewerModelId);
        } catch (sepErr: unknown) {
            throw new LearningPromptExecutionError(
                sepErr instanceof Error ? sepErr.message : String(sepErr),
                { CostUSD: executedModelCostUSD ?? null, ModelID: effectiveReviewerModelId },
            );
        }
        if (
            typeof modelOutput.Confidence !== 'number' ||
            !Number.isFinite(modelOutput.Confidence) ||
            modelOutput.Confidence < 0 ||
            modelOutput.Confidence > 1
        ) {
            throw new LearningPromptExecutionError(
                `CanonProposalAIReviewer: reviewer model returned invalid Confidence '${String(modelOutput.Confidence)}' for proposal '${proposal.ID}' (must be a finite number in [0, 1]).`,
                { CostUSD: executedModelCostUSD ?? null, ModelID: effectiveReviewerModelId },
            );
        }
    } catch (err: unknown) {
        if (err instanceof NoCredentialedReviewerModelError) {
            throw err;
        }
        if (params.AbortSignal?.aborted || (err instanceof Error && err.name === 'CanonGovernanceError')) {
            if (promptExecuted && err instanceof CanonGovernanceError && err.Code === 'CANCELLED' && err.AccruedCostUSD === undefined) {
                throw new CanonGovernanceError('CANCELLED', err.message, err.SafeMessage, executedModelCostUSD ?? undefined, executedModelCostUSD == null);
            }
            throw err;
        }
        const costMeta =
            err instanceof LearningPromptExecutionError
                ? { CostUSD: err.CostUSD, PromptRunID: err.PromptRunID, PromptExecuted: true }
                : { CostUSD: promptExecuted ? (executedModelCostUSD ?? null) : null, PromptExecuted: true };
        if (isBlindSample) {
            throw new BlindCalibrationReviewError(err instanceof Error ? err.message : String(err), costMeta);
        }
        if (!(err instanceof LearningPromptExecutionError)) {
            throw new LearningPromptExecutionError(
                err instanceof Error ? err.message : String(err),
                { CostUSD: costMeta.CostUSD },
            );
        }
        throw err;
    }
    const rawConfidence = modelOutput.Confidence;
    const localStatsForCalibration =
        calibrationContext.BlindSampleStats.TotalDecided > 0
            ? calibrationContext.BlindSampleStats
            : calibrationContext.GraphStats;
    const calibratedConfidence = CalibrateAIReviewerConfidence(
        rawConfidence,
        localStatsForCalibration,
        calibrationContext.CrossGraphStats,
        params.CalibrationPriorStrength !== undefined
            ? { PriorStrength: params.CalibrationPriorStrength }
            : undefined,
    );

    const brief = BuildCanonReviewBrief({
        ProposalID: proposal.ID,
        ProposalType: proposal.ProposalType,
        Title: proposal.Title,
        Claim: proposal.Claim,
        TargetSummary: params.TargetSummary,
        EvidenceLinks: params.EvidenceLinks,
        EvidenceLinksTruncated: params.EvidenceLinksTruncated,
        TotalEvidenceLinksCount: params.TotalEvidenceLinksCount,
        ExcerptsWithheld: params.ExcerptsWithheld,
        ExcerptsWithheldReason: params.ExcerptsWithheldReason,
        Dependents: params.Dependents,
        DependentsTruncated: params.DependentsTruncated,
        TotalDependentsCount: params.TotalDependentsCount,
        CaseFor: modelOutput.CaseFor,
        CaseAgainst: modelOutput.CaseAgainst,
        ImpactLevel: proposal.ImpactLevel,
        ConfidenceScore: proposal.ConfidenceScore,
        Recommendation: {
            Decision: modelOutput.Decision,
            Rationale: modelOutput.Rationale,
            Confidence: rawConfidence,
            ReviewerModelID: effectiveReviewerModelId,
            CalibratedConfidence: calibratedConfidence,
        },
        BlindSampleRate: blindSampleRate,
        ForceHideRecommendation: isBlindSample,
    });

    if (params.SaveProposal !== false) {
        if (params.AbortSignal?.aborted) {
            throw new CanonGovernanceError(
                'CANCELLED', `ReviewCanonProposalWithAI: cancelled before stamping proposal '${proposal.ID}'.`,
                'ReviewCanonProposalWithAI cancelled by AbortSignal.', modelOutput.CostUSD ?? undefined, modelOutput.CostUSD == null,
            );
        }
        try {
            await PersistCanonAIReviewStampAtomically({
                Proposal: proposal,
                Brief: brief,
                EffectiveReviewerModelID: effectiveReviewerModelId,
                Decision: modelOutput.Decision,
                Rationale: modelOutput.Rationale,
                CalibratedConfidence: calibratedConfidence,
                ReviewedAt: params.ReviewedAt ?? new Date(),
                ContextUser: params.ContextUser,
                Provider: params.Provider,
                AbortSignal: params.AbortSignal,
                ExpectedClaimToken: params.ExpectedClaimToken,
                ClaimNow: params.ClaimNow,
            });
        } catch (err: unknown) {
            if (err instanceof CanonGovernanceError || params.AbortSignal?.aborted) {
                const alreadyCostedCancel = err instanceof CanonGovernanceError && err.Code === 'CANCELLED' && (err.AccruedCostUSD !== undefined || err.HasUnknownCost);
                if (!alreadyCostedCancel && (params.AbortSignal?.aborted || (err instanceof CanonGovernanceError && err.Code === 'CANCELLED'))) {
                    const msg = err instanceof Error ? err.message : String(err);
                    throw new CanonGovernanceError('CANCELLED', msg, 'ReviewCanonProposalWithAI cancelled by AbortSignal.', modelOutput.CostUSD ?? undefined, modelOutput.CostUSD == null);
                }
                throw err;
            }
            if (isBlindSample) {
                throw new BlindCalibrationReviewError(err instanceof Error ? err.message : String(err), {
                    CostUSD: modelOutput.CostUSD ?? null,
                    PromptExecuted: true,
                });
            }
            if (err instanceof LearningPromptExecutionError) {
                throw err;
            }
            throw new LearningPromptExecutionError(err instanceof Error ? err.message : String(err), {
                CostUSD: modelOutput.CostUSD ?? null,
                ModelID: effectiveReviewerModelId,
            });
        }
    }

    const autoPromotionResult = await TryAutoPromoteAfterAIReview({
        Proposal: params.Proposal, Brief: brief, Decision: modelOutput.Decision,
        SaveProposal: params.SaveProposal, AutoPromoteAfterReview: params.AutoPromoteAfterReview,
        ReviewedAt: params.ReviewedAt, ContextUser: params.ContextUser, Provider: params.Provider,
    });

    return {
        Proposal: proposal,
        Brief: brief,
        MarkdownBrief: RenderCanonReviewBriefMarkdown(brief),
        RawConfidence: rawConfidence,
        CalibratedConfidence: calibratedConfidence,
        CalibrationContext: calibrationContext,
        AutoPromotionResult: autoPromotionResult,
        CostUSD: modelOutput.CostUSD ?? null,
    };
}
