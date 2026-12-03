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
    LogWarning,
    Metadata,
    RunView,
    ServerOperationScopeManager,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    ApplyAutomaticProposalPromotion,
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    GRAPH_PROPOSAL_OVERRULE_STAMP_OPERATION,
    type AutomaticProposalPromotionResult,
    type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import { AIPromptParams } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { CleanAndParseJSON, EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    BuildCanonReviewBrief,
    DEFAULT_BLIND_RECOMMENDATION_SAMPLE_RATE,
    RenderCanonReviewBriefMarkdown,
    type CanonAIReviewerDecisionValue,
    type CanonReviewBrief,
    type CanonReviewBriefDependent,
    type CanonReviewBriefEvidenceLink,
    type CanonReviewImpactLevel,
    type CanonReviewProposalType,
} from './CanonReviewBriefBuilder';

/** Managed prompt name executed by {@link ManagedPromptCanonAIReviewerModel}. */
export const CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME = 'Canon Proposal AI Review';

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
    readonly Dependents: readonly CanonReviewBriefDependent[];
    readonly ReviewerModelID: string;
    readonly OverruleFewShotExamples: readonly CanonOverruleFewShotExample[];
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
    /** Explicit independent reviewer model ID — MUST NOT equal `ProposingModelID`. */
    readonly ReviewerModelID: string;
    /** Optional override of proposing model ID (defaults to `Proposal.ProposingModelID`). */
    readonly ProposingModelID?: string | null;
    readonly TargetSummary: string;
    readonly EvidenceLinks?: readonly CanonReviewBriefEvidenceLink[];
    readonly Dependents?: readonly CanonReviewBriefDependent[];
    /** Optional blind-recommendation sample rate in `[0, 1]` (default `0.10`). */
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

/** Result returned by {@link RecordHumanOverrule}. */
export interface RecordHumanOverruleResult {
    readonly IsOverrule: boolean;
    readonly OverruleReason: string | null;
    readonly Saved: boolean;
}

interface LocalProposalHistoryRow {
    ID: string;
    ProposalType: CanonReviewProposalType;
    Title: string | null;
    Claim: string | null;
    AIReviewerDecision: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
    Status: CanonProposalLedgerStatus;
    HumanOverruleReason: string | null;
}

interface CrossGraphProposalCountRow {
    ID: string;
    AIReviewerDecision: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
    Status: CanonProposalLedgerStatus;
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
 * Enforces strict D33 / A7 model separation between the proposing model and AI reviewer model.
 * Throws a descriptive error whenever either ID is missing or the two IDs refer to the same model.
 * NEVER falls back to the proposing model.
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
    if (proposer.length === 0) {
        throw new Error(
            'CanonProposalAIReviewer: ProposingModelID is required to enforce strict model separation (D33/A7).',
        );
    }
    if (UUIDsEqual(proposer, reviewer)) {
        throw new Error(
            `CanonProposalAIReviewer: AIReviewerModelID ('${reviewer}') must not equal ProposingModelID ('${proposer}') — independent reviewer model required with no fallback (D33/A7).`,
        );
    }
}

function classifySettledOutcome(status: CanonProposalLedgerStatus): 'Approved' | 'Rejected' | null {
    if (status === 'Approved' || status === 'Applied') {
        return 'Approved';
    }
    if (status === 'Rejected') {
        return 'Rejected';
    }
    return null;
}

function didAIReviewerAgreeWithOutcome(
    aiDecision: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'],
    humanOutcome: 'Approved' | 'Rejected',
): boolean {
    if (!aiDecision) {
        return false;
    }
    if (humanOutcome === 'Approved') {
        return aiDecision === 'Approve';
    }
    return aiDecision === 'Reject' || aiDecision === 'Needs Revision';
}

function summarizeAgreementRows(
    rows: readonly Pick<CrossGraphProposalCountRow, 'AIReviewerDecision' | 'Status'>[],
): CanonAgreementStats {
    let totalDecided = 0;
    let agreedCount = 0;
    let overruledCount = 0;
    for (const row of rows) {
        const outcome = classifySettledOutcome(row.Status);
        if (!outcome || !row.AIReviewerDecision) {
            continue;
        }
        totalDecided++;
        if (didAIReviewerAgreeWithOutcome(row.AIReviewerDecision, outcome)) {
            agreedCount++;
        } else {
            overruledCount++;
        }
    }
    return { TotalDecided: totalDecided, AgreedCount: agreedCount, OverruledCount: overruledCount };
}

/**
 * Loads D41 overrule calibration context for a proposal's target graph:
 * - Queries prior settled proposals on `graphId` with non-empty `HumanOverruleReason` as
 *   bounded few-shot examples, plus local `GraphStats`.
 * - Queries cross-graph **counts-only** agreement statistics (`ID`, `AIReviewerDecision`, `Status`
 *   ONLY — NEVER reads or returns proposal text, titles, claims, or overrule reasons from other graphs).
 */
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
            CrossGraphStats: { TotalDecided: 0, AgreedCount: 0, OverruledCount: 0 },
        };
    }

    const maxFewShot = Math.max(
        0,
        Math.min(
            MAX_OVERRULE_FEW_SHOT_EXAMPLES_LIMIT,
            Math.floor(options?.MaxFewShotExamples ?? DEFAULT_MAX_OVERRULE_FEW_SHOT_EXAMPLES),
        ),
    );
    const maxHistoryRows = Math.max(
        1,
        Math.floor(options?.MaxHistoryRows ?? DEFAULT_MAX_CALIBRATION_HISTORY_ROWS),
    );

    const resolvedProvider = provider ?? Metadata.Provider;
    const graphsEntityId = resolvedProvider?.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;
    const scopeEntityClause = graphsEntityId
        ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND `
        : '';
    const decisionClassClause = normalizedClass
        ? ` AND [ProposalType] = '${EscapeSQLString(normalizedClass)}'`
        : '';
    const escapedGraphId = EscapeSQLString(trimmedGraphId);
    const settledClause = `[AIReviewerDecision] IS NOT NULL AND [Status] IN ('Approved', 'Applied', 'Rejected')`;

    const rv = resolvedProvider ? RunView.FromMetadataProvider(resolvedProvider) : new RunView();
    const [localRes, crossRes] = await rv.RunViews(
        [
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                Fields: [
                    'ID',
                    'ProposalType',
                    'Title',
                    'Claim',
                    'AIReviewerDecision',
                    'Status',
                    'HumanOverruleReason',
                ],
                ExtraFilter: `${scopeEntityClause}[PrimaryScopeRecordID] = '${escapedGraphId}' AND ${settledClause}${decisionClassClause}`,
                OrderBy: '__mj_UpdatedAt DESC',
                MaxRows: maxHistoryRows,
                ResultType: 'simple',
            },
            {
                // D41 privacy boundary: cross-graph query requests ONLY non-text columns (counts-only).
                EntityName: PROPOSAL_LEDGER_ENTITY,
                Fields: ['ID', 'AIReviewerDecision', 'Status'],
                ExtraFilter: `${scopeEntityClause}[PrimaryScopeRecordID] IS NOT NULL AND [PrimaryScopeRecordID] <> '${escapedGraphId}' AND ${settledClause}${decisionClassClause}`,
                OrderBy: '__mj_UpdatedAt DESC',
                MaxRows: maxHistoryRows,
                ResultType: 'simple',
            },
        ],
        contextUser,
    );

    if (!localRes.Success) {
        LogWarning(
            `CanonProposalAIReviewer: failed loading local overrule history for graph '${trimmedGraphId}': ${localRes.ErrorMessage ?? 'unknown error'}`,
        );
    }
    if (!crossRes.Success) {
        LogWarning(
            `CanonProposalAIReviewer: failed loading cross-graph agreement stats for graph '${trimmedGraphId}': ${crossRes.ErrorMessage ?? 'unknown error'}`,
        );
    }

    const localRows = localRes.Success ? (localRes.Results as LocalProposalHistoryRow[]) : [];
    const crossRows = crossRes.Success ? (crossRes.Results as CrossGraphProposalCountRow[]) : [];

    const fewShotExamples: CanonOverruleFewShotExample[] = [];
    for (const row of localRows) {
        if (fewShotExamples.length >= maxFewShot) {
            break;
        }
        const reason = row.HumanOverruleReason?.trim() ?? '';
        const outcome = classifySettledOutcome(row.Status);
        if (!reason || !outcome || !row.AIReviewerDecision) {
            continue;
        }
        fewShotExamples.push({
            ProposalID: row.ID,
            ProposalType: row.ProposalType,
            Title: (row.Title ?? '').trim(),
            Claim: (row.Claim ?? '').trim(),
            AIReviewerDecision: row.AIReviewerDecision,
            HumanOutcome: outcome,
            HumanOverruleReason: reason,
        });
    }

    return {
        GraphID: trimmedGraphId,
        DecisionClass: normalizedClass,
        FewShotExamples: fewShotExamples,
        GraphStats: summarizeAgreementRows(localRows),
        CrossGraphStats: summarizeAgreementRows(crossRows),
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

        const promptParams = new AIPromptParams();
        promptParams.prompt = prompt;
        promptParams.contextUser = input.ContextUser;
        promptParams.override = { modelId: input.ReviewerModelID };
        promptParams.data = {
            ProposalID: input.ProposalID,
            ProposalType: input.ProposalType,
            Title: input.Title,
            Claim: input.Claim,
            TargetSummary: input.TargetSummary,
            ProposedPayload: input.ProposedPayload,
            ImpactLevel: input.ImpactLevel ?? 'Unclassified',
            ConfidenceScore: input.ConfidenceScore ?? null,
            EvidenceLinksJson: JSON.stringify(input.EvidenceLinks),
            DependentsJson: JSON.stringify(input.Dependents),
            OverruleFewShotExamplesJson: JSON.stringify(input.OverruleFewShotExamples),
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
        const confidence =
            typeof rawConfidence === 'number' && Number.isFinite(rawConfidence)
                ? Math.max(0, Math.min(1, rawConfidence))
                : 0;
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
            ActualModelID: runResult.modelInfo?.modelId,
        };
    }
}

/**
 * Executes an independent AI review of a Canon learning-cycle proposal (Slice 5.2 / D33 / D41 / A7):
 * 1. Validates strict model separation (`ReviewerModelID !== ProposingModelID`).
 * 2. Loads local graph overrule few-shot examples and counts-only cross-graph agreement stats.
 * 3. Invokes the reviewer model and re-verifies any reported `ActualModelID` against `ProposingModelID`.
 * 4. Calibrates reviewer confidence via Bayesian shrinkage.
 * 5. Builds the D33/D41 {@link CanonReviewBrief} (with deterministic blind-recommendation guard).
 * 6. Stamps `AIReviewerModelID`, `AIReviewerDecision`, `AIReviewerRationale`,
 *    `AIReviewerConfidence`, `AIReviewedAt`, and `ReviewBrief` onto the proposal row and saves.
 */
export async function ReviewCanonProposalWithAI(
    params: ReviewCanonProposalWithAIParams,
): Promise<ReviewCanonProposalWithAIResult> {
    const proposal = params.Proposal;
    const proposingModelId = params.ProposingModelID ?? proposal.ProposingModelID;
    AssertDistinctReviewerModel(proposingModelId, params.ReviewerModelID);

    const calibrationContext =
        params.CalibrationContext ??
        (await LoadOverruleCalibrationContext(
            params.GraphID,
            params.DecisionClass !== undefined ? params.DecisionClass : proposal.ProposalType,
            params.ContextUser,
            params.Provider,
        ));

    const reviewerModel = params.ReviewerModel ?? new ManagedPromptCanonAIReviewerModel();
    const modelOutput = await reviewerModel.Review({
        ProposalID: proposal.ID,
        ProposalType: proposal.ProposalType,
        Title: proposal.Title,
        Claim: proposal.Claim,
        TargetSummary: params.TargetSummary,
        ProposedPayload: proposal.ProposedPayload,
        ImpactLevel: proposal.ImpactLevel,
        ConfidenceScore: proposal.ConfidenceScore,
        EvidenceLinks: params.EvidenceLinks ?? [],
        Dependents: params.Dependents ?? [],
        ReviewerModelID: params.ReviewerModelID,
        OverruleFewShotExamples: calibrationContext.FewShotExamples,
        ContextUser: params.ContextUser,
    });

    // Defense-in-depth: refuse if the runner ever failed over to the proposing model.
    if (modelOutput.ActualModelID) {
        AssertDistinctReviewerModel(proposingModelId, modelOutput.ActualModelID);
    }

    const rawConfidence = Number.isFinite(modelOutput.Confidence)
        ? Math.max(0, Math.min(1, modelOutput.Confidence))
        : 0;
    const calibratedConfidence = CalibrateAIReviewerConfidence(
        rawConfidence,
        calibrationContext.GraphStats,
        calibrationContext.CrossGraphStats,
        params.CalibrationPriorStrength !== undefined
            ? { PriorStrength: params.CalibrationPriorStrength }
            : undefined,
    );

    const effectiveReviewerModelId = modelOutput.ActualModelID?.trim() || params.ReviewerModelID.trim();
    const brief = BuildCanonReviewBrief({
        ProposalID: proposal.ID,
        ProposalType: proposal.ProposalType,
        Title: proposal.Title,
        Claim: proposal.Claim,
        TargetSummary: params.TargetSummary,
        EvidenceLinks: params.EvidenceLinks,
        Dependents: params.Dependents,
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
        BlindSampleRate: params.BlindSampleRate ?? DEFAULT_BLIND_RECOMMENDATION_SAMPLE_RATE,
        ForceHideRecommendation: params.ForceHideRecommendation,
    });

    if (params.SaveProposal !== false) {
        proposal.AIReviewerModelID = effectiveReviewerModelId;
        proposal.AIReviewerDecision = modelOutput.Decision;
        proposal.AIReviewerRationale = modelOutput.Rationale;
        proposal.AIReviewerConfidence = calibratedConfidence;
        proposal.AIReviewedAt = params.ReviewedAt ?? new Date();
        proposal.ReviewBrief = JSON.stringify(brief);

        const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: proposal.ContextCurrentUser?.ID ?? params.ContextUser.ID,
                targetRecordId: proposal.ID,
            },
            () => proposal.Save(),
        );
        if (!saved) {
            throw new Error(
                `ReviewCanonProposalWithAI: failed saving proposal '${proposal.ID}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
    }

    // Slice 5.3 / Finding 586: automatically evaluate governed promotion when an independent
    // AI Reviewer approves a persisted Awaiting Approval proposal on a transactional provider.
    let autoPromotionResult: AutomaticProposalPromotionResult | null = null;
    const providerForAuto = params.Provider;
    const providerSupportsEntityTx =
        providerForAuto != null &&
        'SupportsEntityTransactions' in providerForAuto &&
        (providerForAuto as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in providerForAuto;
    if (
        params.SaveProposal !== false &&
        params.AutoPromoteAfterReview !== false &&
        modelOutput.Decision === 'Approve' &&
        proposal.Status === 'Awaiting Approval' &&
        (proposal.AppliedGraphConceptID || proposal.AppliedGraphEdgeID) &&
        providerSupportsEntityTx &&
        providerForAuto
    ) {
        autoPromotionResult = await ApplyAutomaticProposalPromotion(
            { Proposal: proposal, Now: params.ReviewedAt },
            params.ContextUser,
            providerForAuto,
        );
    }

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

/**
 * Records a human reviewer's `HumanOverruleReason` on a proposal when `humanDecision` disagrees
 * with `proposal.AIReviewerDecision` (D41).
 *
 * - When the human decision matches `AIReviewerDecision` (or no AI review exists), leaves
 *   `HumanOverruleReason` untouched and returns `{ IsOverrule: false, OverruleReason: null, Saved: false }`.
 * - When the human decision disagrees with `AIReviewerDecision`, validates non-empty `overruleReason`,
 *   stamps `proposal.HumanOverruleReason`, and persists the proposal (unless `SaveProposal: false`).
 */
export async function RecordHumanOverrule(
    proposal: MJAIAgentLearningCycleProposalEntity,
    humanDecision: CanonAIReviewerDecisionValue,
    overruleReason: string | null | undefined,
    _contextUser: UserInfo,
    options?: { readonly SaveProposal?: boolean },
): Promise<RecordHumanOverruleResult> {
    const aiDecision = proposal.AIReviewerDecision;
    if (!aiDecision || aiDecision === humanDecision) {
        return { IsOverrule: false, OverruleReason: null, Saved: false };
    }

    const trimmedReason = (overruleReason ?? '').trim();
    if (trimmedReason.length === 0) {
        throw new Error(
            `RecordHumanOverrule: non-empty overruleReason is required when human decision '${humanDecision}' overrules AI recommendation '${aiDecision}' on proposal '${proposal.ID}'.`,
        );
    }

    proposal.HumanOverruleReason = trimmedReason;
    let saved = false;
    if (options?.SaveProposal !== false) {
        saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_OVERRULE_STAMP_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: proposal.ContextCurrentUser?.ID ?? _contextUser.ID,
                targetRecordId: proposal.ID,
            },
            () => proposal.Save(),
        );
        if (!saved) {
            throw new Error(
                `RecordHumanOverrule: failed saving overrule reason for proposal '${proposal.ID}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
    }

    return {
        IsOverrule: true,
        OverruleReason: trimmedReason,
        Saved: saved,
    };
}
