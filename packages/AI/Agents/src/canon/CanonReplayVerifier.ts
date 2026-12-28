/**
 * @fileoverview Counterfactual Verification by Replay with AB/BA order-swapped cross-vendor
 * judging (Wave 5 Slice 5.5 / D34).
 *
 * Verifies a candidate Canon proposal against historical trial questions by:
 * 1. Producing paired answers WITH and WITHOUT the candidate concept via {@link ICanonReplayResponder}.
 * 2. Evaluating every trial TWICE via {@link ICanonReplayJudge}:
 *    - `AB` order: `A = withConcept`, `B = withoutConcept`
 *    - `BA` order: `A = withoutConcept`, `B = withConcept`
 * 3. Enforcing **cross-vendor judge separation**: `JudgeVendor` MUST differ from `ResponderVendor`
 *    (and `ProposingModelVendor` when supplied), failing closed if any vendor matches.
 * 4. Rejecting position bias: only an order-consistent `withConcept` victory (`AB='A' && BA='B'`)
 *    counts as a `win`; only (`AB='B' && BA='A'`) counts as a `loss`; any tie or position-flip
 *    disagreement is recorded as `tie` so position-biased judges never inflate wins.
 * 5. Persisting `VerificationMethod = 'Counterfactual Replay'`, `ReplayTrialsCount`,
 *    `ReplayWinsCount`, `ReplayLossesCount`, `ReplayWinDelta`, and structured
 *    `VerificationEvidence` JSON onto `MJ: AI Agent Learning Cycle Proposals`.
 *
 * @module @memberjunction/ai-agents
 */

import {
    ServerOperationScopeManager,
    type UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
    PROPOSAL_LEDGER_ENTITY,
    type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { AssertCanonOperationNotAborted } from './CanonGovernanceError';
import { LearningPromptExecutionError } from '../learning/CanonLearningPromptUtils';

/** Managed prompt name used by {@link ManagedPromptCanonReplayResponder} (D34 / Finding 606). */
export const CANON_REPLAY_RESPONDER_PROMPT_NAME = 'Canon Replay Responder';
/** Managed prompt name used by {@link ManagedPromptCanonReplayJudge} (D34 / Finding 606). */
export const CANON_REPLAY_JUDGE_PROMPT_NAME = 'Canon Replay Pairwise Judge';

/** Entity-derived verification method union from generated `MJAIAgentLearningCycleProposalEntity`. */
export type CanonProposalVerificationMethod = MJAIAgentLearningCycleProposalEntity['VerificationMethod'];

/** Verification method literal stamped by {@link VerifyProposalByReplay}. */
export const COUNTERFACTUAL_REPLAY_VERIFICATION_METHOD: Extract<
    CanonProposalVerificationMethod,
    'Counterfactual Replay'
> = 'Counterfactual Replay';

/** Default cap on replay trials executed per proposal verification run. */
export const DEFAULT_MAX_REPLAY_TRIALS = 50; // Caps counterfactual replay LLM cost per proposal verification
/** Minimum required trials for counterfactual replay verification. */
export const MIN_REPLAY_TRIALS = 1; // At least one paired trial is required to compute ReplayWinDelta

/** Presentation order for a single pairwise judge invocation. */
export type CanonReplayPresentationOrder = 'AB' | 'BA';

/** Pairwise judge winner label for one presentation order. */
export type CanonReplayJudgeChoice = 'A' | 'B' | 'Tie';

/** Reconciled outcome across both AB and BA presentations for one trial. */
export type CanonReplayTrialOutcome = 'win' | 'loss' | 'tie';

/** One historical question replayed with and without the candidate Canon concept. */
export interface CanonReplayTrialQuestion {
    readonly TrialID: string;
    readonly Question: string;
    readonly ReferenceContext?: string;
    readonly SourceAgentRunID?: string | null;
}

/** Input passed to {@link ICanonReplayResponder.ProduceAnswer}. */
export interface CanonReplayResponderInput {
    readonly Trial: CanonReplayTrialQuestion;
    /** Candidate concept text when `IncludeCandidate === true`; `null` for the control answer. */
    readonly CandidateConceptText: string | null;
    readonly IncludeCandidate: boolean;
    /**
     * When provided, pins this arm strictly to the exact executed model ID of the paired arm
     * so a single counterfactual trial NEVER compares two different models (Finding 1188).
     */
    readonly PinnedModelID?: string;
    readonly ContextUser: UserInfo;
    readonly AbortSignal?: AbortSignal;
}

/** Output returned by {@link ICanonReplayResponder.ProduceAnswer}. */
export interface CanonReplayResponderOutput {
    readonly Answer: string;
    readonly ModelID: string;
    readonly Vendor: string;
    readonly PromptRunID?: string | null;
    /** Exact USD spend reported by the prompt run, `null` if unknown (A2), or `undefined` if untracked. */
    readonly CostUSD?: number | null;
}

/** Injectable responder producing counterfactual paired answers WITH and WITHOUT a candidate concept. */
export interface ICanonReplayResponder {
    ProduceAnswer(input: CanonReplayResponderInput): Promise<CanonReplayResponderOutput>;
}

/** Input passed to {@link ICanonReplayJudge.JudgePair}. */
export interface CanonReplayJudgeInput {
    readonly Trial: CanonReplayTrialQuestion;
    readonly AnswerA: string;
    readonly AnswerB: string;
    readonly Order: CanonReplayPresentationOrder;
    /** Vendors that MUST be excluded when choosing the judge model (responder + proposer, Finding 1181). */
    readonly ExcludedVendors?: readonly string[];
    readonly ContextUser: UserInfo;
    readonly AbortSignal?: AbortSignal;
}

/** Output returned by {@link ICanonReplayJudge.JudgePair}. */
export interface CanonReplayJudgeOutput {
    readonly Winner: CanonReplayJudgeChoice;
    readonly Rationale: string;
    readonly JudgeModelID: string;
    readonly JudgeVendor: string;
    readonly PromptRunID?: string | null;
    /** Exact USD spend reported by the prompt run, `null` if unknown (A2), or `undefined` if untracked. */
    readonly CostUSD?: number | null;
}

/** Injectable cross-vendor judge comparing two candidate answers in a given presentation order. */
export interface ICanonReplayJudge {
    JudgePair(input: CanonReplayJudgeInput): Promise<CanonReplayJudgeOutput>;
}

/**
 * Structured per-trial audit record persisted inside `VerificationEvidence` JSON.
 * Per Decisions A65 & A66, stores `TrialID`, `SourceAgentRunID`, verdicts, models/vendors, and
 * `PromptRunID` links only — NEVER conversation question text or free-text judge rationales.
 */
export interface CanonReplayTrialEvidence {
    readonly TrialID: string;
    readonly SourceAgentRunID: string | null;
    readonly ResponderModelID: string;
    readonly WithConceptModelID: string;
    readonly WithoutConceptModelID: string;
    readonly ResponderVendor: string;
    readonly JudgeModelID: string;
    readonly JudgeVendor: string;
    readonly ABVerdict: CanonReplayJudgeChoice;
    readonly BAVerdict: CanonReplayJudgeChoice;
    readonly Outcome: CanonReplayTrialOutcome;
    readonly PositionBiasDetected: boolean;
    readonly WithConceptPromptRunID: string | null;
    readonly WithoutConceptPromptRunID: string | null;
    readonly ABJudgePromptRunID: string | null;
    readonly BAJudgePromptRunID: string | null;
}

/** Complete structured JSON persisted to `MJAIAgentLearningCycleProposalEntity.VerificationEvidence`. */
export interface CanonReplayVerificationEvidence {
    readonly Version: 1;
    readonly Method: typeof COUNTERFACTUAL_REPLAY_VERIFICATION_METHOD;
    readonly ProposalID: string;
    readonly ProposingModelVendor: string | null;
    readonly RequestedTrialsCount: number;
    readonly TrialsTruncated: boolean;
    readonly TrialsCount: number;
    readonly WinsCount: number;
    readonly LossesCount: number;
    readonly TiesCount: number;
    readonly PositionBiasCount: number;
    readonly WinDelta: number;
    readonly ExecutedAt: string;
    readonly Trials: readonly CanonReplayTrialEvidence[];
}

/** Input parameters for {@link VerifyProposalByReplay}. */
export interface VerifyProposalByReplayParams {
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly CandidateConceptText: string;
    readonly Trials: readonly CanonReplayTrialQuestion[];
    readonly Responder: ICanonReplayResponder;
    readonly Judge: ICanonReplayJudge;
    /** Optional vendor of the model that generated the proposal; judge vendor must also differ from this. */
    readonly ProposingModelVendor?: string | null;
    /** Optional trial cap (default `50`). */
    readonly MaxTrials?: number;
    /** Optional USD budget cap enforced across responder + judge calls (Opus R3-M5 / Canon A2). */
    readonly MaxCostUSD?: number;
    /** Optional execution timestamp override (default `new Date()`). */
    readonly ExecutedAt?: Date;
    /** When `false`, updates proposal properties without calling `Proposal.Save()` (default `true`). */
    readonly SaveProposal?: boolean;
    /**
     * Optional pre-save reload and validation hook invoked after model calls and immediately before
     * stamping replay fields (Findings 1199 & 1202): MUST return a freshly loaded proposal entity so
     * concurrent status or AI reviewer updates written during the 4*N model calls are never clobbered.
     */
    readonly ReloadAndVerifyBeforeSave?: (
        proposal: MJAIAgentLearningCycleProposalEntity,
    ) => Promise<MJAIAgentLearningCycleProposalEntity>;
    readonly ContextUser: UserInfo;
    readonly AbortSignal?: AbortSignal;
}

/** Result returned by {@link VerifyProposalByReplay}. */
export interface VerifyProposalByReplayResult {
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly ReplayTrialsCount: number;
    readonly ReplayWinsCount: number;
    readonly ReplayLossesCount: number;
    readonly ReplayTiesCount: number;
    readonly ReplayWinDelta: number;
    readonly Evidence: CanonReplayVerificationEvidence;
    /** Cumulative USD spend observed across responder and judge calls. */
    readonly TotalCostUSD?: number;
    /** True when execution stopped because `MaxCostUSD` was reached (or `<= 0`). */
    readonly StoppedAtCostCap?: boolean;
    /** True when execution stopped fail-closed due to unknown model cost (Canon A2). */
    readonly StoppedForUnknownCost?: boolean;
}

function normalizeVendor(vendor: string | null | undefined): string {
    return (vendor ?? '').trim().toLowerCase();
}

/**
 * Enforces D34 cross-vendor judge separation, failing closed whenever:
 * - `judgeVendor` or `responderVendor` is empty
 * - `judgeVendor` matches `responderVendor` (case-insensitive)
 * - `proposingModelVendor` is provided and `judgeVendor` matches it (case-insensitive)
 */
export function AssertCrossVendorJudgeSeparation(
    judgeVendor: string,
    responderVendor: string,
    proposingModelVendor?: string | null,
): void {
    const normJudge = normalizeVendor(judgeVendor);
    if (normJudge.length === 0) {
        throw new Error(
            'CanonReplayVerifier: JudgeVendor is required and cannot be empty (cross-vendor judge separation, D34).',
        );
    }
    const normResponder = normalizeVendor(responderVendor);
    if (normResponder.length === 0) {
        throw new Error(
            'CanonReplayVerifier: ResponderVendor is required and cannot be empty (cross-vendor judge separation, D34).',
        );
    }
    if (normJudge === normResponder) {
        throw new Error(
            `CanonReplayVerifier: cross-vendor judge separation violated — JudgeVendor ('${judgeVendor}') must differ from ResponderVendor ('${responderVendor}') (D34).`,
        );
    }
    const normProposer = normalizeVendor(proposingModelVendor);
    if (normProposer.length > 0 && normJudge === normProposer) {
        throw new Error(
            `CanonReplayVerifier: cross-vendor judge separation violated — JudgeVendor ('${judgeVendor}') must differ from ProposingModelVendor ('${proposingModelVendor}') (D34).`,
        );
    }
}

/**
 * Reconciles paired `AB` (`A = withConcept, B = withoutConcept`) and `BA`
 * (`A = withoutConcept, B = withConcept`) judge verdicts:
 * - `AB === 'A' && BA === 'B'` => `'win'` (order-consistent withConcept win)
 * - `AB === 'B' && BA === 'A'` => `'loss'` (order-consistent withoutConcept win)
 * - Anything else => `'tie'` (flags `PositionBiasDetected: true` when both orders pick the same slot)
 */
export function ReconcilePairedJudgeVerdicts(
    abVerdict: CanonReplayJudgeChoice,
    baVerdict: CanonReplayJudgeChoice,
): { readonly Outcome: CanonReplayTrialOutcome; readonly PositionBiasDetected: boolean } {
    if (abVerdict === 'A' && baVerdict === 'B') {
        return { Outcome: 'win', PositionBiasDetected: false };
    }
    if (abVerdict === 'B' && baVerdict === 'A') {
        return { Outcome: 'loss', PositionBiasDetected: false };
    }
    const positionBiasDetected =
        (abVerdict === 'A' && baVerdict === 'A') || (abVerdict === 'B' && baVerdict === 'B');
    return { Outcome: 'tie', PositionBiasDetected: positionBiasDetected };
}

function roundDecimal64(value: number): number {
    if (!Number.isFinite(value)) {
        return 0;
    }
    return Math.round(value * 10_000) / 10_000;
}

/**
 * Executes counterfactual replay verification for a candidate proposal across historical trials,
 * enforcing AB/BA presentation swapping and cross-vendor judge separation, and persists results
 * onto `MJAIAgentLearningCycleProposalEntity`.
 */
export async function VerifyProposalByReplay(
    params: VerifyProposalByReplayParams,
): Promise<VerifyProposalByReplayResult> {
    if (!params.Trials || params.Trials.length < MIN_REPLAY_TRIALS) {
        throw new Error('CanonReplayVerifier: at least one replay trial question is required.');
    }
    const candidateText = (params.CandidateConceptText ?? '').trim();
    if (candidateText.length === 0) {
        throw new Error('CanonReplayVerifier: CandidateConceptText cannot be empty.');
    }

    const maxTrials = Math.max(
        MIN_REPLAY_TRIALS,
        Math.floor(params.MaxTrials ?? DEFAULT_MAX_REPLAY_TRIALS),
    );
    const requestedTrialsCount = params.Trials.length;
    const trialsToRun = params.Trials.slice(0, maxTrials);
    const trialsTruncated = requestedTrialsCount > trialsToRun.length;

    const trialEvidences: CanonReplayTrialEvidence[] = [];
    let winsCount = 0;
    let lossesCount = 0;
    let tiesCount = 0;
    let positionBiasCount = 0;
    let totalCostUSD = 0;
    let stoppedAtCostCap = false;
    let stoppedForUnknownCost = false;
    const budgetCap = params.MaxCostUSD;

    const addCostAndCheckStop = (cost: number | null | undefined): boolean => {
        if (cost === null) {
            if (budgetCap !== undefined) {
                stoppedForUnknownCost = true;
                return true;
            }
            return false;
        }
        if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) {
            totalCostUSD = Math.round((totalCostUSD + cost) * 1_000_000) / 1_000_000;
        }
        if (budgetCap !== undefined && totalCostUSD >= budgetCap) {
            stoppedAtCostCap = true;
            return true;
        }
        return false;
    };

    const rethrowWithAccumulatedCost = (err: unknown): never => {
        if (err instanceof LearningPromptExecutionError) {
            const unknownCost = err.CostUSD === null;
            const combinedCost = unknownCost
                ? null
                : Math.round((totalCostUSD + (typeof err.CostUSD === 'number' && Number.isFinite(err.CostUSD) && err.CostUSD >= 0 ? err.CostUSD : 0)) * 1_000_000) / 1_000_000;
            throw new LearningPromptExecutionError(err.message, {
                PromptRun: err.PromptRun,
                PromptRunID: err.PromptRunID,
                CostUSD: combinedCost,
                ModelID: err.ModelID,
            });
        }
        throw err;
    };

    if (budgetCap !== undefined && budgetCap <= 0) {
        stoppedAtCostCap = true;
    }

    for (const trial of stoppedAtCostCap ? [] : trialsToRun) {
        if (budgetCap !== undefined && totalCostUSD >= budgetCap) {
            stoppedAtCostCap = true;
            break;
        }
        AssertCanonOperationNotAborted(params.AbortSignal, 'VerifyProposalByReplay');
        // Finding 1188 (D34): run the first arm to establish the executed model, then pin the
        // control arm to that exact same ModelID so a transient failover never compares two models.
        let withAns: CanonReplayResponderOutput;
        try {
            withAns = await params.Responder.ProduceAnswer({
                Trial: trial,
                CandidateConceptText: candidateText,
                IncludeCandidate: true,
                ContextUser: params.ContextUser,
                AbortSignal: params.AbortSignal,
            });
        } catch (err: unknown) {
            rethrowWithAccumulatedCost(err);
        }
        if (addCostAndCheckStop(withAns!.CostUSD)) {
            break;
        }
        AssertCanonOperationNotAborted(params.AbortSignal, 'VerifyProposalByReplay');
        let withoutAns: CanonReplayResponderOutput;
        try {
            withoutAns = await params.Responder.ProduceAnswer({
                Trial: trial,
                CandidateConceptText: null,
                IncludeCandidate: false,
                PinnedModelID: withAns!.ModelID,
                ContextUser: params.ContextUser,
                AbortSignal: params.AbortSignal,
            });
        } catch (err: unknown) {
            rethrowWithAccumulatedCost(err);
        }
        if (addCostAndCheckStop(withoutAns!.CostUSD)) {
            break;
        }
        if (!UUIDsEqual(withAns!.ModelID, withoutAns!.ModelID)) {
            throw new Error(
                `CanonReplayVerifier: paired counterfactual arms executed on different models ('${withAns!.ModelID}' vs '${withoutAns!.ModelID}') for trial '${trial.TrialID}'; refusing invalid comparison (Finding 1188).`,
            );
        }

        const excludedJudgeVendors = Array.from(
            new Set(
                [withAns!.Vendor, withoutAns!.Vendor, params.ProposingModelVendor ?? '']
                    .map((v) => v.trim())
                    .filter((v) => v.length > 0),
            ),
        );

        AssertCanonOperationNotAborted(params.AbortSignal, 'VerifyProposalByReplay');
        let abJudge: CanonReplayJudgeOutput;
        try {
            abJudge = await params.Judge.JudgePair({
                Trial: trial,
                AnswerA: withAns!.Answer,
                AnswerB: withoutAns!.Answer,
                Order: 'AB',
                ExcludedVendors: excludedJudgeVendors,
                ContextUser: params.ContextUser,
                AbortSignal: params.AbortSignal,
            });
        } catch (err: unknown) {
            rethrowWithAccumulatedCost(err);
        }
        if (addCostAndCheckStop(abJudge!.CostUSD)) {
            break;
        }
        AssertCrossVendorJudgeSeparation(abJudge!.JudgeVendor, withAns!.Vendor, params.ProposingModelVendor);
        AssertCrossVendorJudgeSeparation(abJudge!.JudgeVendor, withoutAns!.Vendor, params.ProposingModelVendor);

        AssertCanonOperationNotAborted(params.AbortSignal, 'VerifyProposalByReplay');
        let baJudge: CanonReplayJudgeOutput;
        try {
            baJudge = await params.Judge.JudgePair({
                Trial: trial,
                AnswerA: withoutAns!.Answer,
                AnswerB: withAns!.Answer,
                Order: 'BA',
                ExcludedVendors: excludedJudgeVendors,
                ContextUser: params.ContextUser,
                AbortSignal: params.AbortSignal,
            });
        } catch (err: unknown) {
            rethrowWithAccumulatedCost(err);
        }
        const stoppedAfterTrial = addCostAndCheckStop(baJudge!.CostUSD);
        AssertCrossVendorJudgeSeparation(baJudge!.JudgeVendor, withAns!.Vendor, params.ProposingModelVendor);
        AssertCrossVendorJudgeSeparation(baJudge!.JudgeVendor, withoutAns!.Vendor, params.ProposingModelVendor);

        const reconciled = ReconcilePairedJudgeVerdicts(abJudge!.Winner, baJudge!.Winner);
        if (reconciled.Outcome === 'win') {
            winsCount++;
        } else if (reconciled.Outcome === 'loss') {
            lossesCount++;
        } else {
            tiesCount++;
        }
        if (reconciled.PositionBiasDetected) {
            positionBiasCount++;
        }

        trialEvidences.push({
            TrialID: trial.TrialID,
            SourceAgentRunID: trial.SourceAgentRunID ?? null,
            ResponderModelID: withAns!.ModelID,
            WithConceptModelID: withAns!.ModelID,
            WithoutConceptModelID: withoutAns!.ModelID,
            ResponderVendor: withAns!.Vendor,
            JudgeModelID: abJudge!.JudgeModelID,
            JudgeVendor: abJudge!.JudgeVendor,
            ABVerdict: abJudge!.Winner,
            BAVerdict: baJudge!.Winner,
            Outcome: reconciled.Outcome,
            PositionBiasDetected: reconciled.PositionBiasDetected,
            WithConceptPromptRunID: withAns!.PromptRunID ?? null,
            WithoutConceptPromptRunID: withoutAns!.PromptRunID ?? null,
            ABJudgePromptRunID: abJudge!.PromptRunID ?? null,
            BAJudgePromptRunID: baJudge!.PromptRunID ?? null,
        });
        if (stoppedAfterTrial) {
            break;
        }
    }

    const trialsCount = trialEvidences.length;
    const winDelta = trialsCount > 0 ? roundDecimal64((winsCount - lossesCount) / trialsCount) : 0;
    const executedAt = params.ExecutedAt ?? new Date();

    const evidence: CanonReplayVerificationEvidence = {
        Version: 1,
        Method: COUNTERFACTUAL_REPLAY_VERIFICATION_METHOD,
        ProposalID: params.Proposal.ID,
        ProposingModelVendor: params.ProposingModelVendor?.trim() || null,
        RequestedTrialsCount: requestedTrialsCount,
        TrialsTruncated: trialsTruncated || trialsCount < trialsToRun.length,
        TrialsCount: trialsCount,
        WinsCount: winsCount,
        LossesCount: lossesCount,
        TiesCount: tiesCount,
        PositionBiasCount: positionBiasCount,
        WinDelta: winDelta,
        ExecutedAt: executedAt.toISOString(),
        Trials: trialEvidences,
    };

    if (trialsCount === 0) {
        return {
            Proposal: params.Proposal,
            ReplayTrialsCount: 0,
            ReplayWinsCount: 0,
            ReplayLossesCount: 0,
            ReplayTiesCount: 0,
            ReplayWinDelta: 0,
            Evidence: evidence,
            TotalCostUSD: totalCostUSD,
            StoppedAtCostCap: stoppedAtCostCap,
            StoppedForUnknownCost: stoppedForUnknownCost,
        };
    }

    const applyReplayFields = (target: MJAIAgentLearningCycleProposalEntity): void => {
        target.VerificationMethod = COUNTERFACTUAL_REPLAY_VERIFICATION_METHOD;
        target.ReplayTrialsCount = trialsCount;
        target.ReplayWinsCount = winsCount;
        target.ReplayLossesCount = lossesCount;
        target.ReplayWinDelta = winDelta;
        target.VerificationEvidence = JSON.stringify(evidence);
    };

    AssertCanonOperationNotAborted(params.AbortSignal, 'VerifyProposalByReplay');
    let targetProposal = params.Proposal;
    if (params.SaveProposal !== false) {
        if (params.ReloadAndVerifyBeforeSave) {
            targetProposal = await params.ReloadAndVerifyBeforeSave(params.Proposal);
        }
        AssertCanonOperationNotAborted(params.AbortSignal, 'VerifyProposalByReplay');
        applyReplayFields(targetProposal);
        const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: targetProposal.ContextCurrentUser?.ID ?? params.ContextUser.ID,
                targetRecordId: targetProposal.ID,
            },
            () => targetProposal.Save(),
        );
        if (!saved) {
            throw new Error(
                `CanonReplayVerifier: failed saving replay verification results for proposal '${targetProposal.ID}': ${targetProposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
    } else {
        applyReplayFields(targetProposal);
    }

    return {
        Proposal: targetProposal,
        ReplayTrialsCount: trialsCount,
        ReplayWinsCount: winsCount,
        ReplayLossesCount: lossesCount,
        ReplayTiesCount: tiesCount,
        ReplayWinDelta: winDelta,
        Evidence: evidence,
        TotalCostUSD: totalCostUSD,
        StoppedAtCostCap: stoppedAtCostCap,
        StoppedForUnknownCost: stoppedForUnknownCost,
    };
}
