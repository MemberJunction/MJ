/**
 * @fileoverview Independent Canon Proposal AI Reviewer with D41 overrule few-shot memory,
 * cross-graph counts-only Bayesian confidence calibration, strict model separation (D33 / A7),
 * and human overrule recording (Wave 5 Slice 5.2).
 *
 * Key invariants:
 * 1. **Strict model separation (D33 / A7):** `AIReviewerModelID` MUST NOT equal `ProposingModelID`
 *    (throws descriptive error if equal or empty — NEVER falls back to proposing model).
 * 2. **Zero cross-graph text leak (D41):** Few-shot overrule examples are queried strictly from
 *    the proposal's own `graphId`. Cross-graph calibration queries ONLY counts-only fields
 *    (`ID`, `AIReviewerDecision`, `Status`) and NEVER reads or returns proposal text from other graphs.
 * 3. **Bayesian shrinkage calibration (D41):** Cross-graph agreement serves as a weak prior while
 *    the graph's own local decision history outweighs it as local decisions accumulate.
 * 4. **Blind-recommendation guard (D41):** Persisted `ReviewBrief` embeds deterministic blind
 *    sampling (`IsRecommendationHidden` / `DisplayedRecommendation`).
 *
 * @module @memberjunction/ai-agents
 */

import {
    LogError,
    LogWarning,
    RunView,
    ServerOperationScopeManager,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    ApplyAutomaticProposalPromotion,
    ClassifyReviewBriefBlindSample,
    EvaluateHumanAIAgreement,
    FormatDecisionClassKey,
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    LoadConceptTypesById,
    LoadHumanSettledRequestIds,
    ResolveProposalConceptTypeName,
    type AutomaticProposalPromotionResult,
    type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import { AIPromptParams } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { CleanAndParseJSON, EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    PersistCanonAIReviewStampAtomically,
    ReadCanonKnowledgeHubNumericSetting,
} from './CanonProposalReviewBatchHelpers';
import {
    BuildCanonReviewBrief,
    DEFAULT_BLIND_RECOMMENDATION_SAMPLE_RATE,
    RenderCanonReviewBriefMarkdown,
    ShouldHideRecommendationForBlindSample,
    type CanonAIReviewerDecisionValue,
    type CanonReviewBrief,
    type CanonReviewBriefDependent,
    type CanonReviewBriefEvidenceLink,
    type CanonReviewImpactLevel,
    type CanonReviewProposalType,
} from './CanonReviewBriefBuilder';

/** Managed prompt name executed by {@link ManagedPromptCanonAIReviewerModel}. */
export const CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME = 'Canon Proposal AI Review';
/** Dedicated cross-vendor AI Configuration name for independent Canon AI reviews (Finding 594). */
export const CANON_PROPOSAL_REVIEWER_CONFIG_NAME = 'Canon Proposal Reviewer';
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
/** Hard ceiling on per-graph overrule few-shot examples to prevent prompt bloat. */
export const MAX_OVERRULE_FEW_SHOT_EXAMPLES_LIMIT = 25; // Hard upper bound on overrule few-shot examples per review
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
    readonly OverruleFewShotExamples: readonly CanonOverruleFewShotExample[];
    /** True when this proposal is a D41 blind calibration sample; suppresses plaintext result/messages in `MJ: AI Prompt Runs` (Finding 772). */
    readonly IsBlindSample?: boolean;
    readonly ContextUser: UserInfo;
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

/**
 * Escapes untrusted prompt text so inserted proposal content cannot prematurely close
 * `<<<BEGIN_UNTRUSTED_*>>>` / `<<<END_UNTRUSTED_*>>>` data fences (Finding 748).
 */
export function EscapeUntrustedReviewPromptText(text: string | null | undefined): string {
    if (!text) {
        return '';
    }
    return text.replace(/<<</g, '< < <').replace(/>>>/g, '> > >');
}

/**
 * Enforces strict D33 / A7 model separation between the proposing model and AI reviewer model
 * (Findings 594 & 730):
 * - Always requires a non-empty `reviewerModelId`.
 * - When `proposingModelId` is present (any model-authored proposal), throws whenever the two IDs
 *   match — NEVER falls back to the proposing model.
 * - When `proposingModelId` is null/empty (human-authored, deterministic domain discovery, source
 *   retraction, or provisional expiry proposals), any configured reviewer model is permitted.
 */
export function AssertDistinctReviewerModel(
    proposingModelId: string | null | undefined,
    reviewerModelId: string | null | undefined,
): void {
    const reviewer = reviewerModelId?.trim() ?? '';
    if (reviewer.length === 0) {
        throw new Error(
            'CanonProposalAIReviewer: AIReviewerModelID is required and cannot be empty (strict model separation, D33/A7).',
        );
    }
    const proposer = proposingModelId?.trim() ?? '';
    if (proposer.length > 0 && UUIDsEqual(proposer, reviewer)) {
        throw new Error(
            `CanonProposalAIReviewer: AIReviewerModelID ('${reviewer}') must not equal ProposingModelID ('${proposer}') — independent reviewer model required with no fallback (D33/A7).`,
        );
    }
}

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

/**
 * Returns the priority-ordered active model IDs bound to `'Canon Proposal AI Review'` under the
 * `'Canon Proposal Reviewer'` AI configuration (Finding 734).
 */
export async function GetConfiguredCanonReviewerModelIDs(
    contextUser: UserInfo,
    options?: { readonly PromptName?: string; readonly ConfigurationName?: string },
): Promise<string[]> {
    if (!AIEngine.Instance.Loaded) {
        await AIEngine.Instance.Config(false, contextUser);
    }
    const promptName = (options?.PromptName?.trim() || CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME).toLowerCase();
    const configName = (options?.ConfigurationName?.trim() || CANON_PROPOSAL_REVIEWER_CONFIG_NAME).toLowerCase();
    const prompt = (AIEngine.Instance.Prompts ?? []).find(
        (p) => (p.Name ?? '').trim().toLowerCase() === promptName,
    );
    if (!prompt) {
        throw new Error(`GetConfiguredCanonReviewerModelIDs: prompt '${options?.PromptName ?? CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME}' not found in AIEngine.`);
    }
    const config = (AIEngine.Instance.Configurations ?? []).find(
        (c) => (c.Name ?? '').trim().toLowerCase() === configName,
    );
    // Finding 768: fail CLOSED when the dedicated reviewer configuration is missing (never fall back to unfiltered models).
    if (!config) {
        throw new Error(
            `GetConfiguredCanonReviewerModelIDs: AI Configuration '${options?.ConfigurationName ?? CANON_PROPOSAL_REVIEWER_CONFIG_NAME}' not found in AIEngine (Finding 768).`,
        );
    }
    return (AIEngine.Instance.PromptModels ?? [])
        .filter((pm) => {
            if (!UUIDsEqual(pm.PromptID, prompt.ID) || pm.Status !== 'Active' || !pm.ModelID) {
                return false;
            }
            if (pm.ConfigurationID && !UUIDsEqual(pm.ConfigurationID, config.ID)) {
                return false;
            }
            return true;
        })
        .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0))
        .map((pm) => pm.ModelID);
}

/**
 * Resolves the highest-priority active model bound to the `'Canon Proposal AI Review'` prompt
 * under the `'Canon Proposal Reviewer'` AI configuration that is strictly distinct from
 * `proposingModelId` when `proposingModelId` is set (Findings 594 & 730). When `proposingModelId`
 * is null/empty (non-LLM proposal), selects the top-priority configured reviewer model.
 * Throws if none is available — NEVER falls back to `proposingModelId`.
 */
export async function ResolveIndependentReviewerModelID(
    proposingModelId: string | null | undefined,
    contextUser: UserInfo,
    options?: { readonly PromptName?: string; readonly ConfigurationName?: string },
): Promise<string> {
    const proposer = proposingModelId?.trim() ?? '';
    const configuredModelIds = await GetConfiguredCanonReviewerModelIDs(contextUser, options);
    const eligible = proposer.length > 0
        ? configuredModelIds.filter((id) => !UUIDsEqual(id, proposer))
        : configuredModelIds;

    if (eligible.length === 0) {
        throw new Error(
            `ResolveIndependentReviewerModelID: no active independent reviewer model configured on '${options?.PromptName ?? CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME}' (config '${options?.ConfigurationName ?? CANON_PROPOSAL_REVIEWER_CONFIG_NAME}')${proposer ? ` distinct from ProposingModelID '${proposer}'` : ''}.`,
        );
    }
    return eligible[0];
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
    public constructor(causeMessage: string) {
        super(BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE);
        this.name = 'BlindCalibrationReviewError';
        this.CauseDetail = causeMessage;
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
        if (!AIEngine.Instance.Loaded) {
            await AIEngine.Instance.Config(false, input.ContextUser);
        }
        const prompt = (AIEngine.Instance.Prompts ?? []).find(
            (p) => (p.Name ?? '').trim().toLowerCase() === this.promptName.toLowerCase(),
        );
        if (!prompt) {
            throw new Error(
                `ManagedPromptCanonAIReviewerModel: managed prompt '${this.promptName}' was not found in AIEngine.`,
            );
        }

        const reviewerConfig = (AIEngine.Instance.Configurations ?? []).find(
            (c) => (c.Name ?? '').trim().toLowerCase() === CANON_PROPOSAL_REVIEWER_CONFIG_NAME.toLowerCase(),
        );
        const promptParams = new AIPromptParams();
        promptParams.prompt = prompt;
        promptParams.contextUser = input.ContextUser;
        if (reviewerConfig?.ID) {
            promptParams.configurationId = reviewerConfig.ID;
        }
        // Finding 772: never persist plaintext AI reviewer decision/rationale/messages in MJ: AI Prompt Runs for blind samples.
        promptParams.OmitResultAndMessagesInRunLog = input.IsBlindSample === true;
        promptParams.override = { modelId: input.ReviewerModelID };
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

        const runResult = await this.runnerFactory().ExecutePrompt<ManagedPromptReviewJsonPayload>(promptParams);
        if (!runResult.success) {
            throw new Error(
                `ManagedPromptCanonAIReviewerModel: prompt '${this.promptName}' execution failed: ${runResult.errorMessage ?? 'unknown error'}`,
            );
        }

        const rawPayload: ManagedPromptReviewJsonPayload | null =
            typeof runResult.result === 'string'
                ? CleanAndParseJSON<ManagedPromptReviewJsonPayload>(runResult.result)
                : (runResult.result ?? null);

        if (!rawPayload || typeof rawPayload !== 'object') {
            throw new Error(
                `ManagedPromptCanonAIReviewerModel: prompt '${this.promptName}' returned non-JSON or empty review output.`,
            );
        }

        const decision = parseReviewerDecision(rawPayload.Decision ?? rawPayload.decision);
        const rawConfidence = rawPayload.Confidence ?? rawPayload.confidence;
        // Finding 614: refuse non-numeric or out-of-range Confidence instead of silently coercing to 0.
        if (typeof rawConfidence !== 'number' || !Number.isFinite(rawConfidence) || rawConfidence < 0 || rawConfidence > 1) {
            throw new Error(
                `ManagedPromptCanonAIReviewerModel: prompt '${this.promptName}' returned invalid Confidence '${String(rawConfidence)}' (must be a finite number in [0, 1]).`,
            );
        }
        const confidence = rawConfidence;
        const rationale = (rawPayload.Rationale ?? rawPayload.rationale ?? '').trim();
        const caseFor = Array.isArray(rawPayload.CaseFor)
            ? rawPayload.CaseFor
            : Array.isArray(rawPayload.caseFor)
              ? rawPayload.caseFor
              : [];
        const caseAgainst = Array.isArray(rawPayload.CaseAgainst)
            ? rawPayload.CaseAgainst
            : Array.isArray(rawPayload.caseAgainst)
              ? rawPayload.caseAgainst
              : [];

        return {
            Decision: decision,
            Rationale: rationale,
            Confidence: confidence,
            CaseFor: caseFor.map((s) => String(s).trim()).filter((s) => s.length > 0),
            CaseAgainst: caseAgainst.map((s) => String(s).trim()).filter((s) => s.length > 0),
            ActualModelID: runResult.modelInfo?.modelId ?? runResult.promptRun?.ModelID ?? undefined,
        };
    }
}

/**
 * Executes an independent AI review of a Canon learning-cycle proposal (Slice 5.2 / D33 / D41 / A7):
 * 1. Verifies proposal status is `'Awaiting Approval'` (Finding 614 — never re-stamps settled proposals).
 * 2. Validates strict model separation against stored `Proposal.ProposingModelID` (Finding 594).
 * 3. Loads local graph overrule few-shot examples, blind-sample stats, and counts-only cross-graph stats.
 * 4. Invokes the reviewer model and REFUSES unless `ActualModelID` is reported and distinct (Finding 594).
 * 5. Calibrates reviewer confidence via Bayesian shrinkage.
 * 6. Builds the D33/D41 {@link CanonReviewBrief} using host setting `canon.aiReview.blindSampleRate` (Finding 595).
 * 7. Stamps `AIReviewer*` & `ReviewBrief` onto the proposal row, and when `AutoPromoteAfterReview` is true,
 *    invokes `ApplyAutomaticProposalPromotion` (Slice 5.3 / Finding 633).
 */
async function tryAutoPromoteAfterAIReview(
    params: ReviewCanonProposalWithAIParams,
    brief: CanonReviewBrief,
    decision: CanonAIReviewerDecisionValue,
): Promise<AutomaticProposalPromotionResult | null> {
    // Finding 753: a D41 blind-sampled proposal MUST ALWAYS go to a person (never auto-promoted!).
    if (brief.IsRecommendationHidden || params.SaveProposal === false || params.AutoPromoteAfterReview !== true) {
        return null;
    }
    const proposal = params.Proposal;
    const providerForAuto = params.Provider;
    const providerSupportsEntityTx =
        providerForAuto != null &&
        'SupportsEntityTransactions' in providerForAuto &&
        (providerForAuto as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in providerForAuto;
    if (
        decision !== 'Approve' ||
        proposal.Status !== 'Awaiting Approval' ||
        (!proposal.AppliedGraphConceptID && !proposal.AppliedGraphEdgeID) ||
        !providerSupportsEntityTx ||
        !providerForAuto
    ) {
        return null;
    }
    return ApplyAutomaticProposalPromotion(
        { Proposal: proposal, Now: params.ReviewedAt },
        params.ContextUser,
        providerForAuto,
    );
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
    try {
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
            OverruleFewShotExamples: calibrationContext.FewShotExamples,
            IsBlindSample: isBlindSample,
            ContextUser: params.ContextUser,
        });
        const trimmedActualModelId = modelOutput.ActualModelID?.trim() ?? '';
        if (!trimmedActualModelId) {
            throw new Error(
                `CanonProposalAIReviewer: reviewer model runner did not report ActualModelID for proposal '${proposal.ID}'; refusing to stamp review without verified model separation (D33/A7).`,
            );
        }
        effectiveReviewerModelId = trimmedActualModelId;
        AssertDistinctReviewerModel(proposingModelId, effectiveReviewerModelId);
        if (
            typeof modelOutput.Confidence !== 'number' ||
            !Number.isFinite(modelOutput.Confidence) ||
            modelOutput.Confidence < 0 ||
            modelOutput.Confidence > 1
        ) {
            throw new Error(
                `CanonProposalAIReviewer: reviewer model returned invalid Confidence '${String(modelOutput.Confidence)}' for proposal '${proposal.ID}' (must be a finite number in [0, 1]).`,
            );
        }
    } catch (err: unknown) {
        if (isBlindSample) {
            throw new BlindCalibrationReviewError(err instanceof Error ? err.message : String(err));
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
            });
        } catch (err: unknown) {
            if (isBlindSample) {
                throw new BlindCalibrationReviewError(err instanceof Error ? err.message : String(err));
            }
            throw err;
        }
    }

    const autoPromotionResult = await tryAutoPromoteAfterAIReview(params, brief, modelOutput.Decision);

    return {
        Proposal: proposal,
        Brief: brief,
        MarkdownBrief: RenderCanonReviewBriefMarkdown(brief),
        RawConfidence: rawConfidence,
        CalibratedConfidence: calibratedConfidence,
        CalibrationContext: calibrationContext,
        AutoPromotionResult: autoPromotionResult,
    };
}
