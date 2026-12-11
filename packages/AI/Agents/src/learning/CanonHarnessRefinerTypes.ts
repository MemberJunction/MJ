/**
 * @fileoverview Types, pure prompt-run metrics computation, pure blind-probe evaluator, and
 * response parsers for {@link CanonHarnessRefinerService}.
 *
 * @module @memberjunction/ai-agents
 */

import type {
    CanonProposalSourceInput,
    CanonProposalTrustCeiling,
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentRunEntity,
    ProposalJsonObject,
} from '@memberjunction/core-entities';
import { SafeJSONParse } from '@memberjunction/global';
import type { MonotonicTrustCeilingVerdict } from './CanonVerificationRouter';
import {
    ExtractLearningPromptRunCostUSD,
    RoundCostUSD,
    type LearningPromptRunSnapshot,
    type LearningPromptRunnerFactory,
} from './CanonLearningPromptUtils';

/** Managed prompt name executed during Stage 1 (Propose). */
export const CANON_HARNESS_REFINER_PROPOSER_PROMPT_NAME = 'Canon Harness Refiner Proposer';
/** Managed prompt name executed during Stage 2 (blind AB/BA Probe, D33 independent model). */
export const CANON_HARNESS_REFINER_BLIND_JUDGE_PROMPT_NAME = 'Canon Harness Refiner Blind Judge';

/** Allowed proposal types emitted by harness refinement. */
export type HarnessRefinerProposalType = Extract<
    MJAIAgentLearningCycleProposalEntity['ProposalType'],
    'Prompt Revision' | 'Supersede Notes' | 'Draft Skill'
>;

const ALLOWED_REFINER_PROPOSAL_TYPES: ReadonlySet<string> = new Set<HarnessRefinerProposalType>([
    'Prompt Revision',
    'Supersede Notes',
    'Draft Skill',
]);

/** Prior proposal memory record loaded before proposing a new revision. */
export interface PriorHarnessProposalMemory {
    readonly ProposalID: string;
    readonly Title: string;
    readonly Status: MJAIAgentLearningCycleProposalEntity['Status'];
    readonly ObservedEffect: number | null;
    readonly EffectMetric: string | null;
    readonly ModelFingerprint: string | null;
    readonly ClaimHash: string;
}

/** Candidate revision returned by the Propose stage. */
export interface HarnessRefinerCandidate {
    readonly ProposalType: HarnessRefinerProposalType;
    readonly Title: string;
    readonly Claim: string;
    readonly Rationale: string;
    readonly TestablePrediction: string;
    readonly PredictedEffect: number;
    readonly EffectMetric: string;
    readonly SourceTrustCeiling?: CanonProposalTrustCeiling;
    readonly Sources?: readonly CanonProposalSourceInput[];
    readonly ProposedPayload: ProposalJsonObject;
    readonly AppliedNoteID?: string | null;
    readonly AppliedSkillID?: string | null;
}

/** Single blind comparison verdict between `OptionA` and `OptionB`. */
export type BlindComparisonWinner = 'A' | 'B' | 'Tie';

/** Single probe case used in blind A/B and B/A comparisons. */
export interface HarnessProbeCase {
    readonly CaseID: string;
    readonly InputSummary: string;
    readonly SourceAgentRunID?: string | null;
}

/** Result of evaluating one candidate across probe cases in both presentation orders. */
export interface HarnessProbeSummary {
    readonly TrialsCount: number;
    readonly CandidateWins: number;
    readonly BaselineWins: number;
    readonly Ties: number;
    readonly ObservedEffect: number;
    readonly OrderConsistentTrials: number;
    readonly JudgePromptRunIDs?: readonly string[];
    readonly StoppedAtCostCap?: boolean;
    readonly StoppedForUnknownCost?: boolean;
}

/** Aggregated cost, model, and prompt-run provenance computed from `MJ: AI Prompt Runs`. */
export interface HarnessRefinerPromptRunMetrics {
    readonly TotalCostUSD: number;
    readonly HasUnknownCost: boolean;
    readonly ProposingModelID: string | null;
    readonly JudgeModelID: string | null;
    readonly PromptRunIDs: readonly string[];
}

/** Pluggable blind judge signature used by the pure {@link EvaluateCandidateBlindProbes} helper. */
export type HarnessBlindJudgeCallback = (input: {
    readonly ProbeCase: HarnessProbeCase;
    readonly Candidate: HarnessRefinerCandidate;
    readonly PresentationOrder: 'CandidateFirst' | 'BaselineFirst';
}) => Promise<BlindComparisonWinner>;

/** Input to {@link CanonHarnessRefinerService.RunRefinement}. */
export interface RunHarnessRefinerInput {
    readonly TargetAgentID: string;
    readonly ProblemKey: string;
    readonly ProblemSummary?: string;
    readonly CurrentModelFingerprint: string;
    readonly CompanyID?: string | null;
    readonly ExecutedByAgentRunID?: string | null;
    /** Optional probe cases; when omitted, derives probe cases from recent `MJ: AI Agent Runs` for `TargetAgentID`. */
    readonly ProbeCases?: readonly HarnessProbeCase[];
    /** Minimum positive net win rate (`(wins - losses) / trials`) required to keep a candidate (default `0.1`). */
    readonly MinObservedEffect?: number;
    /** Optional tighter per-run USD cost cap; cannot exceed host `canon.learning.maxHarnessRefinerCostUSD`. */
    readonly MaxCostUSD?: number;
    /** Optional AI Configuration ID passed to managed prompt execution. */
    readonly AIConfigurationID?: string | null;
    /** Optional explicit proposer model ID override. */
    readonly ProposerModelID?: string | null;
    /** Optional explicit blind-judge model ID override (must differ from proposer per D33). */
    readonly JudgeModelID?: string | null;
    /** Optional `AIPromptRunner` factory for unit tests; defaults to `new AIPromptRunner()`. */
    readonly PromptRunnerFactory?: LearningPromptRunnerFactory;
    readonly RequestForUserID?: string | null;
    readonly DryRun?: boolean;
}

/** Per-candidate outcome produced by {@link CanonHarnessRefinerService.RunRefinement}. */
export interface HarnessRefinerCandidateOutcome {
    readonly Title: string;
    readonly Accepted: boolean;
    readonly SkipReason?: string;
    readonly Probe: HarnessProbeSummary | null;
    readonly SupersedesProposalID: string | null;
    readonly ReVerifiedForModelChange: boolean;
    readonly TrustCeiling: MonotonicTrustCeilingVerdict;
    readonly ProposalID: string | null;
    readonly PromptRunIDs: readonly string[];
}

/** Aggregate result returned by {@link CanonHarnessRefinerService.RunRefinement}. */
export interface RunHarnessRefinerResult {
    readonly Executed: boolean;
    readonly SkippedReason?: string;
    readonly LearningCycleID: string | null;
    readonly PriorMemoryCount: number;
    readonly ProposalsRecorded: number;
    readonly TotalCostUSD: number;
    readonly MaxCostUSD: number;
    readonly StoppedAtCostCap: boolean;
    readonly StoppedForUnknownCost: boolean;
    readonly CapsHit: readonly string[];
    readonly PromptRunIDs: readonly string[];
    readonly Outcomes: readonly HarnessRefinerCandidateOutcome[];
}

interface RawProposerCandidateJson {
    proposalType?: string;
    ProposalType?: string;
    title?: string;
    Title?: string;
    claim?: string;
    Claim?: string;
    rationale?: string;
    Rationale?: string;
    testablePrediction?: string;
    TestablePrediction?: string;
    predictedEffect?: number;
    PredictedEffect?: number;
    effectMetric?: string;
    EffectMetric?: string;
    sourceTrustCeiling?: CanonProposalTrustCeiling;
    SourceTrustCeiling?: CanonProposalTrustCeiling;
    proposedPayload?: ProposalJsonObject;
    ProposedPayload?: ProposalJsonObject;
    appliedNoteId?: string | null;
    AppliedNoteID?: string | null;
    appliedSkillId?: string | null;
    AppliedSkillID?: string | null;
}

interface RawProposerPayload {
    candidates?: RawProposerCandidateJson[];
    Candidates?: RawProposerCandidateJson[];
}

interface RawBlindJudgePayload {
    winner?: string;
    Winner?: string;
    rationale?: string;
    Rationale?: string;
}

export type PriorProposalRow = Pick<
    MJAIAgentLearningCycleProposalEntity,
    'ID' | 'Title' | 'Status' | 'ObservedEffect' | 'EffectMetric' | 'EvaluationContext' | 'ClaimHash'
>;

export type AgentRunProbeRow = Pick<MJAIAgentRunEntity, 'ID' | 'Status' | 'ErrorMessage' | 'FinalStep'>;

/**
 * Single authoritative cost, model, and prompt-run ID computation function for
 * {@link CanonHarnessRefinerService}. Reads spend and model attribution strictly from executed
 * `MJ: AI Prompt Runs` records (fail-closed on unknown cost per A2).
 */
export function ComputeHarnessRefinerPromptRunMetrics(
    runs: ReadonlyArray<{
        readonly Role: 'Proposer' | 'BlindJudge';
        readonly PromptRun: LearningPromptRunSnapshot | undefined;
    }>,
): HarnessRefinerPromptRunMetrics {
    let totalCostUSD = 0;
    let hasUnknownCost = false;
    let proposingModelId: string | null = null;
    let judgeModelId: string | null = null;
    const promptRunIds: string[] = [];

    for (const entry of runs) {
        const pr = entry.PromptRun;
        const runId = pr?.ID?.trim();
        if (runId) {
            promptRunIds.push(runId);
        }
        const modelId = pr?.ModelID?.trim() || null;
        if (entry.Role === 'Proposer' && modelId && !proposingModelId) {
            proposingModelId = modelId;
        }
        if (entry.Role === 'BlindJudge' && modelId && !judgeModelId) {
            judgeModelId = modelId;
        }
        const cost = ExtractLearningPromptRunCostUSD(pr);
        if (cost === null) {
            hasUnknownCost = true;
        } else {
            totalCostUSD = RoundCostUSD(totalCostUSD + cost);
        }
    }

    return {
        TotalCostUSD: totalCostUSD,
        HasUnknownCost: hasUnknownCost,
        ProposingModelID: proposingModelId,
        JudgeModelID: judgeModelId,
        PromptRunIDs: promptRunIds,
    };
}

export function ExtractModelFingerprintFromEvalContext(evalContextJson: string | null | undefined): string | null {
    if (!evalContextJson) return null;
    const parsed = SafeJSONParse<Record<string, unknown>>(evalContextJson);
    if (!parsed || typeof parsed !== 'object') return null;
    const fp = parsed['modelFingerprint'];
    return typeof fp === 'string' && fp.trim().length > 0 ? fp.trim() : null;
}

export function ParseBlindJudgeWinner(raw: Record<string, unknown>): BlindComparisonWinner {
    const typed = raw as RawBlindJudgePayload;
    const val = (typed.winner ?? typed.Winner ?? '').trim().toUpperCase();
    if (val === 'A') return 'A';
    if (val === 'B') return 'B';
    return 'Tie';
}

export function NormalizeHarnessProposerCandidates(
    rawPayload: Record<string, unknown>,
    probeSources: readonly CanonProposalSourceInput[],
): HarnessRefinerCandidate[] {
    const typed = rawPayload as RawProposerPayload;
    const rawList = Array.isArray(typed.candidates)
        ? typed.candidates
        : Array.isArray(typed.Candidates)
          ? typed.Candidates
          : [];
    const out: HarnessRefinerCandidate[] = [];
    for (const item of rawList) {
        if (!item || typeof item !== 'object') continue;
        const rawType = (item.proposalType ?? item.ProposalType ?? 'Prompt Revision').trim();
        const proposalType: HarnessRefinerProposalType = ALLOWED_REFINER_PROPOSAL_TYPES.has(rawType)
            ? (rawType as HarnessRefinerProposalType)
            : 'Prompt Revision';
        const title = (item.title ?? item.Title ?? '').trim();
        const claim = (item.claim ?? item.Claim ?? '').trim();
        const rationale = (item.rationale ?? item.Rationale ?? '').trim();
        if (!title || !claim || !rationale) continue;
        const testablePrediction =
            (item.testablePrediction ?? item.TestablePrediction ?? '').trim() ||
            `Improves blind probe win rate for '${title}'.`;
        const rawPredicted = item.predictedEffect ?? item.PredictedEffect;
        const predictedEffect =
            typeof rawPredicted === 'number' && Number.isFinite(rawPredicted) ? rawPredicted : 0.2;
        const effectMetric = (item.effectMetric ?? item.EffectMetric ?? 'probe_win_rate').trim() || 'probe_win_rate';
        const payloadObj = item.proposedPayload ?? item.ProposedPayload;
        const proposedPayload: ProposalJsonObject =
            payloadObj && typeof payloadObj === 'object' && !Array.isArray(payloadObj)
                ? payloadObj
                : { instructionAddition: claim };
        out.push({
            ProposalType: proposalType,
            Title: title,
            Claim: claim,
            Rationale: rationale,
            TestablePrediction: testablePrediction,
            PredictedEffect: predictedEffect,
            EffectMetric: effectMetric,
            SourceTrustCeiling: item.sourceTrustCeiling ?? item.SourceTrustCeiling,
            Sources: probeSources,
            ProposedPayload: proposedPayload,
            AppliedNoteID: item.appliedNoteId ?? item.AppliedNoteID ?? null,
            AppliedSkillID: item.appliedSkillId ?? item.AppliedSkillID ?? null,
        });
    }
    return out;
}

/**
 * Pure position-debiased blind probe evaluator: runs each probe case in both
 * `CandidateFirst` (`A = candidate`) and `BaselineFirst` (`B = candidate`) orders so positional
 * bias cancels out cleanly.
 */
export async function EvaluateCandidateBlindProbes(
    candidate: HarnessRefinerCandidate,
    probeCases: readonly HarnessProbeCase[],
    blindJudge: HarnessBlindJudgeCallback,
): Promise<HarnessProbeSummary> {
    let candidateWins = 0;
    let baselineWins = 0;
    let ties = 0;
    let orderConsistentTrials = 0;

    for (const probeCase of probeCases) {
        const ab = await blindJudge({
            ProbeCase: probeCase,
            Candidate: candidate,
            PresentationOrder: 'CandidateFirst',
        });
        const ba = await blindJudge({
            ProbeCase: probeCase,
            Candidate: candidate,
            PresentationOrder: 'BaselineFirst',
        });

        const abCandidateWon = ab === 'A';
        const baCandidateWon = ba === 'B';
        const abBaselineWon = ab === 'B';
        const baBaselineWon = ba === 'A';

        if (abCandidateWon && baCandidateWon) {
            candidateWins++;
            orderConsistentTrials++;
        } else if (abBaselineWon && baBaselineWon) {
            baselineWins++;
            orderConsistentTrials++;
        } else {
            ties++;
            if (ab === 'Tie' && ba === 'Tie') {
                orderConsistentTrials++;
            }
        }
    }

    const trialsCount = probeCases.length;
    const observedEffect =
        trialsCount > 0 ? Math.round(((candidateWins - baselineWins) / trialsCount) * 10_000) / 10_000 : 0;

    return {
        TrialsCount: trialsCount,
        CandidateWins: candidateWins,
        BaselineWins: baselineWins,
        Ties: ties,
        ObservedEffect: observedEffect,
        OrderConsistentTrials: orderConsistentTrials,
    };
}
