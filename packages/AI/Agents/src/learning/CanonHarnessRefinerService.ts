/**
 * @fileoverview Canon Harness Refiner Service (Wave 6 / Slice 6.3, MJ 6213 Phase 3 & D27).
 *
 * Implements the 4-stage `Propose -> Probe -> Compose -> Reflect` harness refinement loop:
 * - **Off as shipped:** checks `canon.learning.harnessRefinerEnabled` (`false` by default) via
 *   {@link ResolveCanonContextConfig}.
 * - **Self-Improvement Memory:** loads prior `MJ: AI Agent Learning Cycle Proposals` for the
 *   `(TargetAgentID, ProblemKey)` pair so failed revisions are never repeated and model-fingerprint
 *   changes trigger re-verification with `SupersedesProposalID` linkage.
 * - **Blind Selection:** probes baseline vs candidate in both orders (A/B and B/A) without
 *   disclosing which output came from the candidate revision.
 * - **Monotonic Trust Ceiling:** enforces `EnforceMonotonicSourceTrustCeiling` so anything sourced
 *   from `'Untrusted External'` can NEVER rise above `'Provisional'`.
 * - **Reflect Write-Back:** records `ObservedEffect`, `EffectMetric`, `EvaluationContext`, and
 *   `SupersedesProposalID` on the ledger proposal (always `Awaiting Approval` — never auto-applied).
 *
 * @module @memberjunction/ai-agents
 */

import {
    LogError,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    ComputeCanonProposalClaimHash,
    HasRejectedProposalWithClaimHash,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
    type CanonProposalSourceInput,
    type CanonProposalTrustCeiling,
    type MJAIAgentLearningCycleEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type ProposalJsonObject,
} from '@memberjunction/core-entities';
import { EscapeSQLString, SafeJSONParse } from '@memberjunction/global';
import { ResolveCanonContextConfig } from '../canon/CanonContextConfig';
import {
    EnforceMonotonicSourceTrustCeiling,
    type MonotonicTrustCeilingVerdict,
} from './CanonVerificationRouter';

const LEARNING_CYCLES_ENTITY = 'MJ: AI Agent Learning Cycles';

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
    readonly ProposalType: Extract<
        MJAIAgentLearningCycleProposalEntity['ProposalType'],
        'Prompt Revision' | 'Supersede Notes' | 'Draft Skill'
    >;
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

/** Pluggable probe evaluator executing blind A/B and B/A comparisons on one probe case. */
export interface HarnessProbeCase {
    readonly CaseID: string;
    readonly InputSummary: string;
}

/** Result of evaluating one candidate across all probe cases in both presentation orders. */
export interface HarnessProbeSummary {
    readonly TrialsCount: number;
    readonly CandidateWins: number;
    readonly BaselineWins: number;
    readonly Ties: number;
    readonly ObservedEffect: number;
    readonly OrderConsistentTrials: number;
}

/** Pluggable callback generating candidate harness revisions given prior memory. */
export type HarnessProposerCallback = (input: {
    readonly TargetAgentID: string;
    readonly ProblemKey: string;
    readonly PriorMemory: readonly PriorHarnessProposalMemory[];
    readonly CurrentModelFingerprint: string;
}) => Promise<readonly HarnessRefinerCandidate[]>;

/** Pluggable blind judge comparing two anonymized outputs in a given order (`A` vs `B`). */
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
    readonly ProbeCases: readonly HarnessProbeCase[];
    /** Minimum positive net win rate (`(wins - losses) / trials`) required to keep a candidate (default `0.1`). */
    readonly MinObservedEffect?: number;
    readonly Proposer: HarnessProposerCallback;
    readonly BlindJudge: HarnessBlindJudgeCallback;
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
}

/** Aggregate result returned by {@link CanonHarnessRefinerService.RunRefinement}. */
export interface RunHarnessRefinerResult {
    readonly Executed: boolean;
    readonly SkippedReason?: string;
    readonly LearningCycleID: string | null;
    readonly PriorMemoryCount: number;
    readonly ProposalsRecorded: number;
    readonly Outcomes: readonly HarnessRefinerCandidateOutcome[];
}

const DEFAULT_MIN_OBSERVED_EFFECT = 0.1; // Net win rate floor after position-debiased blind A/B + B/A trials

type PriorProposalRow = Pick<
    MJAIAgentLearningCycleProposalEntity,
    'ID' | 'Title' | 'Status' | 'ObservedEffect' | 'EffectMetric' | 'EvaluationContext' | 'ClaimHash'
>;

function extractModelFingerprint(evalContextJson: string | null | undefined): string | null {
    if (!evalContextJson) return null;
    const parsed = SafeJSONParse<Record<string, unknown>>(evalContextJson);
    if (!parsed || typeof parsed !== 'object') return null;
    const fp = parsed['modelFingerprint'];
    return typeof fp === 'string' && fp.trim().length > 0 ? fp.trim() : null;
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
            // Disagreement across presentation orders or explicit Tie cancels positional bias.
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

/**
 * Service implementing the 4-stage Harness Refiner (`Propose -> Probe -> Compose -> Reflect`, off as shipped).
 */
export class CanonHarnessRefinerService {
    public async RunRefinement(
        input: RunHarnessRefinerInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<RunHarnessRefinerResult> {
        const config = await ResolveCanonContextConfig(contextUser, provider);
        if (!config.HarnessRefinerEnabled) {
            return {
                Executed: false,
                SkippedReason: 'Harness refiner is disabled (canon.learning.harnessRefinerEnabled = false).',
                LearningCycleID: null,
                PriorMemoryCount: 0,
                ProposalsRecorded: 0,
                Outcomes: [],
            };
        }

        const minEffect = input.MinObservedEffect ?? DEFAULT_MIN_OBSERVED_EFFECT;
        const priorMemory = await this.loadPriorImprovementMemory(
            input.TargetAgentID,
            input.ProblemKey,
            contextUser,
            provider,
        );

        // Identify latest applied/approved prior proposal to link SupersedesProposalID on model change.
        const latestActivePrior = priorMemory.find(
            (p) => p.Status === 'Applied' || p.Status === 'Approved',
        );
        const modelChangedSincePrior =
            Boolean(latestActivePrior?.ModelFingerprint) &&
            latestActivePrior!.ModelFingerprint !== input.CurrentModelFingerprint;
        const rejectedHashes = new Set(
            priorMemory
                .filter((p) => p.Status === 'Rejected' || p.Status === 'Verification Failed')
                .map((p) => p.ClaimHash),
        );

        let cycleEntity: MJAIAgentLearningCycleEntity | null = null;
        if (!input.DryRun) {
            cycleEntity = await provider.GetEntityObject<MJAIAgentLearningCycleEntity>(
                LEARNING_CYCLES_ENTITY,
                contextUser,
            );
            cycleEntity.NewRecord();
            cycleEntity.AgentID = input.TargetAgentID;
            cycleEntity.CompanyID = input.CompanyID ?? null;
            cycleEntity.ExecutedByAgentRunID = input.ExecutedByAgentRunID ?? null;
            cycleEntity.CycleType = 'Harness Refinement';
            cycleEntity.Status = 'In-Progress';
            cycleEntity.StartedAt = new Date();
            cycleEntity.ProposalsGenerated = 0;
            cycleEntity.ProposalsVerified = 0;
            cycleEntity.ProposalsApplied = 0;
            if (!(await cycleEntity.Save())) {
                throw new Error(
                    `Failed creating Harness Refinement cycle row: ${cycleEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        }

        const outcomes: HarnessRefinerCandidateOutcome[] = [];
        let proposalsRecorded = 0;

        try {
            // Stage 1: Propose (informed by Self-Improvement Memory).
            const candidates = await input.Proposer({
                TargetAgentID: input.TargetAgentID,
                ProblemKey: input.ProblemKey,
                PriorMemory: priorMemory,
                CurrentModelFingerprint: input.CurrentModelFingerprint,
            });

            for (const candidate of candidates) {
                let trustVerdict = EnforceMonotonicSourceTrustCeiling(
                    candidate.SourceTrustCeiling,
                    candidate.Sources,
                );
                // ADV-5: Match the exact ledger ClaimHash formula (`ComputeCanonProposalClaimHash(type, null, ProblemKey|Claim)`).
                // When re-verifying under a NEW model fingerprint, qualify the claim with the new model fingerprint so
                // D68 permits one re-verification under the new model while still blocking repeat rejections under it.
                const effectiveClaim = modelChangedSincePrior
                    ? `${candidate.Claim} [model:${input.CurrentModelFingerprint}]`
                    : candidate.Claim;
                const claimHash = await ComputeCanonProposalClaimHash(
                    candidate.ProposalType,
                    null,
                    `${input.ProblemKey}|${effectiveClaim}`,
                );

                // Self-Improvement Memory + D68 guard: skip previously rejected revision BEFORE blind probing.
                const alreadyRejectedInMemory = rejectedHashes.has(claimHash);
                const alreadyRejectedInLedger =
                    !input.DryRun && (await HasRejectedProposalWithClaimHash(claimHash, contextUser, provider));
                if (alreadyRejectedInMemory || alreadyRejectedInLedger) {
                    outcomes.push({
                        Title: candidate.Title,
                        Accepted: false,
                        SkipReason: 'Skipped: identical candidate was previously rejected under the current model fingerprint.',
                        Probe: null,
                        SupersedesProposalID: null,
                        ReVerifiedForModelChange: false,
                        TrustCeiling: trustVerdict,
                        ProposalID: null,
                    });
                    continue;
                }

                // Stage 2: Probe (blind position-debiased A/B + B/A).
                const probe = await EvaluateCandidateBlindProbes(candidate, input.ProbeCases, input.BlindJudge);

                // Stage 3: Compose (keep only candidates meeting MinObservedEffect).
                if (probe.TrialsCount === 0 || probe.ObservedEffect < minEffect) {
                    outcomes.push({
                        Title: candidate.Title,
                        Accepted: false,
                        SkipReason: `Blind probe observed effect ${probe.ObservedEffect} below threshold ${minEffect}.`,
                        Probe: probe,
                        SupersedesProposalID: null,
                        ReVerifiedForModelChange: modelChangedSincePrior,
                        TrustCeiling: trustVerdict,
                        ProposalID: null,
                    });
                    continue;
                }

                // Stage 4: Reflect (record ObservedEffect, EvaluationContext, and SupersedesProposalID).
                const supersedesId = modelChangedSincePrior && latestActivePrior ? latestActivePrior.ProposalID : null;
                const evaluationContext = JSON.stringify({
                    modelFingerprint: input.CurrentModelFingerprint,
                    priorModelFingerprint: latestActivePrior?.ModelFingerprint ?? null,
                    reVerifiedForModelChange: modelChangedSincePrior,
                    probeTrials: probe.TrialsCount,
                    candidateWins: probe.CandidateWins,
                    baselineWins: probe.BaselineWins,
                    ties: probe.Ties,
                    orderConsistentTrials: probe.OrderConsistentTrials,
                });

                let proposalId: string | null = null;
                if (!input.DryRun) {
                    let recorded: Awaited<ReturnType<typeof RecordCanonProposal>>;
                    try {
                        recorded = await RecordCanonProposal(
                            {
                                ProposalType: candidate.ProposalType,
                                SamplerStrategy: 'Harness Refiner Probe',
                                Title: candidate.Title,
                                Claim: effectiveClaim,
                                Rationale: candidate.Rationale,
                                ProblemKey: input.ProblemKey,
                                ProblemSummary: input.ProblemSummary ?? null,
                                TestablePrediction: candidate.TestablePrediction,
                                ClaimHash: claimHash,
                                LearningCycleID: cycleEntity?.ID ?? null,
                                TargetAgentID: input.TargetAgentID,
                                CompanyID: input.CompanyID ?? null,
                                AppliedNoteID: candidate.AppliedNoteID ?? null,
                                AppliedSkillID: candidate.AppliedSkillID ?? null,
                                SourceTrustCeiling: trustVerdict.EffectiveCeiling,
                                ProposedPayload: {
                                    ...candidate.ProposedPayload,
                                    observedEffect: probe.ObservedEffect,
                                    effectMetric: candidate.EffectMetric,
                                    modelFingerprint: input.CurrentModelFingerprint,
                                },
                                Sources: candidate.Sources ?? [],
                                ReviewRequest: {
                                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                                    RequestText: `Review Harness Refiner proposal '${candidate.Title}' (observed effect ${probe.ObservedEffect}).`,
                                    RequestForUserID: input.RequestForUserID ?? null,
                                },
                            },
                            contextUser,
                            provider,
                        );
                    } catch (err: unknown) {
                        const msg = err instanceof Error ? err.message : String(err);
                        if (msg.includes('D68 duplicate rejection')) {
                            outcomes.push({
                                Title: candidate.Title,
                                Accepted: false,
                                SkipReason: 'Skipped: D68 previously rejected claim hash.',
                                Probe: probe,
                                SupersedesProposalID: null,
                                ReVerifiedForModelChange: modelChangedSincePrior,
                                TrustCeiling: trustVerdict,
                                ProposalID: null,
                            });
                            continue;
                        }
                        throw err;
                    }

                    // Reflect authoritative ledger-derived SourceTrustCeiling back into outcome.
                    trustVerdict = EnforceMonotonicSourceTrustCeiling(
                        recorded.Proposal.SourceTrustCeiling,
                        [{ TrustTier: recorded.Proposal.SourceTrustCeiling }],
                    );

                    // Write back Reflect metadata on the persisted ledger proposal.
                    recorded.Proposal.PredictedEffect = candidate.PredictedEffect;
                    recorded.Proposal.ObservedEffect = probe.ObservedEffect;
                    recorded.Proposal.EffectMetric = candidate.EffectMetric;
                    recorded.Proposal.EvaluationContext = evaluationContext;
                    recorded.Proposal.SupersedesProposalID = supersedesId;
                    recorded.Proposal.VerificationMethod = 'Counterfactual Replay';
                    recorded.Proposal.ReplayTrialsCount = probe.TrialsCount;
                    recorded.Proposal.ReplayWinsCount = probe.CandidateWins;
                    recorded.Proposal.ReplayLossesCount = probe.BaselineWins;
                    recorded.Proposal.ReplayWinDelta = probe.ObservedEffect;
                    recorded.Proposal.VerificationEvidence = evaluationContext;
                    if (!(await recorded.Proposal.Save())) {
                        throw new Error(
                            `Failed writing Reflect metadata to proposal '${recorded.ProposalID}': ${recorded.Proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                        );
                    }
                    proposalId = recorded.ProposalID;
                }

                proposalsRecorded++;
                outcomes.push({
                    Title: candidate.Title,
                    Accepted: true,
                    Probe: probe,
                    SupersedesProposalID: supersedesId,
                    ReVerifiedForModelChange: modelChangedSincePrior,
                    TrustCeiling: trustVerdict,
                    ProposalID: proposalId,
                });
            }

            if (cycleEntity) {
                cycleEntity.Status = 'Complete';
                cycleEntity.EndedAt = new Date();
                cycleEntity.ProposalsGenerated = candidates.length;
                cycleEntity.ProposalsVerified = proposalsRecorded;
                cycleEntity.AgentSummary = `Harness Refiner evaluated ${candidates.length} candidate(s); ${proposalsRecorded} passed blind probe.`;
                await cycleEntity.Save();
            }
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`CanonHarnessRefinerService.RunRefinement failed: ${msg}`);
            if (cycleEntity) {
                cycleEntity.Status = 'Failed';
                cycleEntity.EndedAt = new Date();
                cycleEntity.AgentSummary = `Failed: ${msg}`;
                await cycleEntity.Save();
            }
            throw err;
        }

        return {
            Executed: true,
            LearningCycleID: cycleEntity?.ID ?? null,
            PriorMemoryCount: priorMemory.length,
            ProposalsRecorded: proposalsRecorded,
            Outcomes: outcomes,
        };
    }

    private async loadPriorImprovementMemory(
        targetAgentId: string,
        problemKey: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<PriorHarnessProposalMemory[]> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<PriorProposalRow>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                Fields: [
                    'ID',
                    'Title',
                    'Status',
                    'ObservedEffect',
                    'EffectMetric',
                    'EvaluationContext',
                    'ClaimHash',
                ],
                ExtraFilter:
                    `[TargetAgentID] = '${EscapeSQLString(targetAgentId)}'` +
                    ` AND [ProblemKey] = '${EscapeSQLString(problemKey)}'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: 25,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!res.Success) {
            LogError(`CanonHarnessRefinerService: failed loading prior memory: ${res.ErrorMessage}`);
            return [];
        }
        return (res.Results ?? []).map((row) => ({
            ProposalID: row.ID,
            Title: row.Title,
            Status: row.Status,
            ObservedEffect: row.ObservedEffect ?? null,
            EffectMetric: row.EffectMetric ?? null,
            ModelFingerprint: extractModelFingerprint(row.EvaluationContext),
            ClaimHash: row.ClaimHash,
        }));
    }
}
