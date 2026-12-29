/**
 * @fileoverview Canon Harness Refiner Service (Wave 6 / Slice 6.3, MJ 6213 Phase 3 & D27;
 * Slice 2 managed-prompt execution, cost cap, D33 separation, and prompt-run attribution).
 *
 * Implements the 4-stage `Propose -> Probe -> Compose -> Reflect` harness refinement loop:
 * - **Off as shipped:** checks `canon.learning.harnessRefinerEnabled` (`false` by default) via
 *   {@link ResolveCanonContextConfig}.
 * - **Managed prompts through `AIPromptRunner`:** executes `'Canon Harness Refiner Proposer'` and
 *   `'Canon Harness Refiner Blind Judge'` so every model call persists a real `MJ: AI Prompt Runs` row.
 * - **Single cost & model computation function:** {@link ComputeHarnessRefinerPromptRunMetrics}
 *   derives USD spend, model IDs, and prompt run IDs strictly from the executed prompt runs.
 * - **Recorded cost cap (Q6) + A2 unknown-cost fail-closed:** enforces
 *   `canon.learning.maxHarnessRefinerCostUSD` before every proposer and blind-judge call (an
 *   already-started call may overshoot by one call) and stops fail-closed on unknown cost.
 * - **D33 strict model separation:** enforces that the blind judge model differs from the proposing
 *   model before and after execution (refusing the run if they match).
 * - **Self-Improvement Memory:** loads prior `MJ: AI Agent Learning Cycle Proposals` for the
 *   `(TargetAgentID, ProblemKey)` pair (failing closed if the read fails).
 * - **Blind Selection:** probes baseline vs candidate in both orders (A/B and B/A) without
 *   disclosing which output came from the candidate revision.
 * - **Monotonic Trust Ceiling:** enforces `EnforceMonotonicSourceTrustCeiling` so anything sourced
 *   from `'Untrusted External'` can NEVER rise above `'Provisional'`.
 * - **Reflect Write-Back:** records `ObservedEffect`, `EffectMetric`, `EvaluationContext`,
 *   `VerificationEvidence`, `SupersedesProposalID`, and `GeneratorMetadata` (with prompt run IDs)
 *   on the ledger proposal inside `GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION`.
 *
 * @module @memberjunction/ai-agents
 */

import {
    LogError,
    RunView,
    ServerOperationScopeManager,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    BuildCanonProposalClaimHashScope,
    ComputeCanonProposalClaimHash,
    GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
    HasRejectedProposalWithClaimHash,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
    type CanonProposalSourceInput,
    type MJAIAgentLearningCycleEntity,
} from '@memberjunction/core-entities';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { ResolveCanonContextConfig } from '../canon/CanonContextConfig';
import {
    EnforceMonotonicSourceTrustCeiling,
    type MonotonicTrustCeilingVerdict,
} from './CanonVerificationRouter';
import {
    AssertDistinctLearningJudgeModel,
    EscapeLearningPromptUntrustedText,
    ExecuteLearningManagedPrompt,
    ResolveLearningManagedPrompt,
    SelectDistinctLearningJudgeModelSelection,
    type LearningPromptRunSnapshot,
} from './CanonLearningPromptUtils';
import {
    CANON_HARNESS_REFINER_BLIND_JUDGE_PROMPT_NAME,
    CANON_HARNESS_REFINER_PROPOSER_PROMPT_NAME,
    ComputeHarnessRefinerPromptRunMetrics,
    EvaluateCandidateBlindProbes,
    ExtractModelFingerprintFromEvalContext,
    NormalizeHarnessProposerCandidates,
    ParseBlindJudgeWinner,
    type AgentRunProbeRow,
    type BlindComparisonWinner,
    type HarnessBlindJudgeCallback,
    type HarnessProbeCase,
    type HarnessProbeSummary,
    type HarnessRefinerCandidate,
    type HarnessRefinerCandidateOutcome,
    type HarnessRefinerPromptRunMetrics,
    type HarnessRefinerProposalType,
    type PriorHarnessProposalMemory,
    type PriorProposalRow,
    type RunHarnessRefinerInput,
    type RunHarnessRefinerResult,
} from './CanonHarnessRefinerTypes';

export {
    CANON_HARNESS_REFINER_BLIND_JUDGE_PROMPT_NAME,
    CANON_HARNESS_REFINER_PROPOSER_PROMPT_NAME,
    ComputeHarnessRefinerPromptRunMetrics,
    EvaluateCandidateBlindProbes,
    type BlindComparisonWinner,
    type HarnessBlindJudgeCallback,
    type HarnessProbeCase,
    type HarnessProbeSummary,
    type HarnessRefinerCandidate,
    type HarnessRefinerCandidateOutcome,
    type HarnessRefinerPromptRunMetrics,
    type HarnessRefinerProposalType,
    type PriorHarnessProposalMemory,
    type RunHarnessRefinerInput,
    type RunHarnessRefinerResult,
};

const LEARNING_CYCLES_ENTITY = 'MJ: AI Agent Learning Cycles';
const AGENT_RUNS_ENTITY = 'MJ: AI Agent Runs';
const DEFAULT_MIN_OBSERVED_EFFECT = 0.1; // Net win rate floor after position-debiased blind A/B + B/A trials
const PRIOR_MEMORY_PAGE_SIZE = 25; // Recent (TargetAgentID, ProblemKey) proposals inspected for self-improvement memory
const DEFAULT_DERIVED_PROBE_CASES = 5; // Default recent agent runs converted to probe cases when caller omits ProbeCases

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
        const hostCap = config.MaxHarnessRefinerCostUSD;
        if (input.MaxCostUSD !== undefined) {
            if (typeof input.MaxCostUSD !== 'number' || !Number.isFinite(input.MaxCostUSD) || input.MaxCostUSD <= 0) {
                throw new Error(
                    `CanonHarnessRefinerService: MaxCostUSD must be a finite positive number when specified (received ${String(input.MaxCostUSD)}).`,
                );
            }
        }
        const effectiveCap =
            typeof input.MaxCostUSD === 'number'
                ? Math.min(hostCap, input.MaxCostUSD)
                : hostCap;

        const trimmedReqUser = input.RequestForUserID?.trim() ?? '';
        if (trimmedReqUser.length > 0 && !UUIDsEqual(trimmedReqUser, contextUser.ID) && !isRefinerOwnerOrAdmin(contextUser)) {
            throw new Error(
                `CanonHarnessRefinerService: access denied — caller '${contextUser.Name || contextUser.ID}' cannot specify cross-user RequestForUserID '${trimmedReqUser}' without Owner or Administrator privileges.`,
            );
        }

        if (!config.HarnessRefinerEnabled) {
            return {
                Executed: false,
                SkippedReason: 'Harness refiner is disabled (canon.learning.harnessRefinerEnabled = false).',
                LearningCycleID: null,
                PriorMemoryCount: 0,
                ProposalsRecorded: 0,
                TotalCostUSD: 0,
                MaxCostUSD: effectiveCap,
                StoppedAtCostCap: false,
                StoppedForUnknownCost: false,
                CapsHit: [],
                PromptRunIDs: [],
                Outcomes: [],
            };
        }

        // Astra R12-M6: Return $0 skipped result before creating a cycle row or dispatching the
        // proposer whenever the effective budget cap resolves to 0 or nonpositive.
        if (!Number.isFinite(effectiveCap) || effectiveCap <= 0) {
            return {
                Executed: false,
                SkippedReason: `Harness refiner skipped at $0 because effective MaxCostUSD budget is nonpositive (${effectiveCap}).`,
                LearningCycleID: null,
                PriorMemoryCount: 0,
                ProposalsRecorded: 0,
                TotalCostUSD: 0,
                MaxCostUSD: 0,
                StoppedAtCostCap: true,
                StoppedForUnknownCost: false,
                CapsHit: ['MaxCostUSD'],
                PromptRunIDs: [],
                Outcomes: [],
            };
        }

        // Pre-call D33 validation when caller supplies both proposer and judge model overrides.
        if (input.ProposerModelID?.trim() && input.JudgeModelID?.trim()) {
            AssertDistinctLearningJudgeModel(
                input.ProposerModelID,
                input.JudgeModelID,
                'CanonHarnessRefinerService',
            );
        }

        const [proposerPrompt, blindJudgePrompt] = await Promise.all([
            ResolveLearningManagedPrompt(
                CANON_HARNESS_REFINER_PROPOSER_PROMPT_NAME,
                contextUser,
                provider,
                'CanonHarnessRefinerService',
            ),
            ResolveLearningManagedPrompt(
                CANON_HARNESS_REFINER_BLIND_JUDGE_PROMPT_NAME,
                contextUser,
                provider,
                'CanonHarnessRefinerService',
            ),
        ]);

        const minEffect = input.MinObservedEffect ?? DEFAULT_MIN_OBSERVED_EFFECT;
        const priorMemory = await this.loadPriorImprovementMemory(
            input.TargetAgentID,
            input.ProblemKey,
            contextUser,
            provider,
        );
        const probeCases =
            input.ProbeCases && input.ProbeCases.length > 0
                ? input.ProbeCases
                : await this.loadDefaultProbeCasesFromRuns(
                      input.TargetAgentID,
                      input.ProblemKey,
                      input.ProblemSummary,
                      contextUser,
                      provider,
                  );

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
            cycleEntity = await this.createCycleRow(input, contextUser, provider);
        }

        const executedRuns: Array<{
            readonly Role: 'Proposer' | 'BlindJudge';
            readonly PromptRun: LearningPromptRunSnapshot | undefined;
        }> = [];
        const outcomes: HarnessRefinerCandidateOutcome[] = [];
        let proposalsRecorded = 0;
        let stoppedAtCostCap = false;
        let stoppedForUnknownCost = false;

        try {
            const probeSources: CanonProposalSourceInput[] = probeCases
                .filter((c): c is HarnessProbeCase & { SourceAgentRunID: string } => Boolean(c.SourceAgentRunID))
                .map((c) => ({
                    Kind: 'AgentRun' as const,
                    AgentRunID: c.SourceAgentRunID,
                    Role: 'Exemplar Run' as const,
                    TrustTier: 'Verified Active' as const,
                }));

            // Stage 1: Propose via managed prompt through AIPromptRunner.
            const proposerExec = await ExecuteLearningManagedPrompt<Record<string, unknown>>({
                Prompt: proposerPrompt,
                Data: {
                    TargetAgentID: input.TargetAgentID,
                    ProblemKey: input.ProblemKey,
                    CurrentModelFingerprint: input.CurrentModelFingerprint,
                    ProblemSummary: EscapeLearningPromptUntrustedText(
                        input.ProblemSummary ?? `Refine harness behavior for '${input.ProblemKey}'.`,
                    ),
                    PriorMemoryJson: EscapeLearningPromptUntrustedText(JSON.stringify(priorMemory)),
                    ProbeCasesJson: EscapeLearningPromptUntrustedText(
                        JSON.stringify(
                            probeCases.map((c) => ({ caseId: c.CaseID, inputSummary: c.InputSummary })),
                        ),
                    ),
                },
                ContextUser: contextUser,
                Provider: provider,
                ModelID: input.ProposerModelID ?? null,
                ConfigurationID: input.AIConfigurationID ?? null,
                RunnerFactory: input.PromptRunnerFactory,
                ContextLabel: 'CanonHarnessRefinerService.Propose',
            });
            executedRuns.push({ Role: 'Proposer', PromptRun: proposerExec.PromptRun });

            const proposerMetrics = ComputeHarnessRefinerPromptRunMetrics([
                { Role: 'Proposer', PromptRun: proposerExec.PromptRun },
            ]);
            const proposingModelId = proposerMetrics.ProposingModelID ?? proposerExec.ModelID;

            if (proposerMetrics.HasUnknownCost) {
                stoppedForUnknownCost = true;
            } else {
                const candidates = NormalizeHarnessProposerCandidates(proposerExec.Parsed, probeSources);
                const selectionRunner = input.PromptRunnerFactory
                    ? input.PromptRunnerFactory()
                    : new AIPromptRunner();

                for (const candidate of candidates) {
                    const preCandidateMetrics = ComputeHarnessRefinerPromptRunMetrics(executedRuns);
                    if (preCandidateMetrics.TotalCostUSD >= effectiveCap) {
                        stoppedAtCostCap = true;
                        break;
                    }

                    let trustVerdict = EnforceMonotonicSourceTrustCeiling(
                        candidate.SourceTrustCeiling,
                        candidate.Sources,
                    );
                    const effectiveClaim = modelChangedSincePrior
                        ? `${candidate.Claim} [model:${input.CurrentModelFingerprint}]`
                        : candidate.Claim;
                    const claimHash = await ComputeCanonProposalClaimHash(
                        candidate.ProposalType,
                        null,
                        `${input.ProblemKey}|${effectiveClaim}`,
                        BuildCanonProposalClaimHashScope({
                            GraphID: null,
                            TargetAgentID: input.TargetAgentID,
                            CompanyID: input.CompanyID ?? null,
                        }),
                    );
                    const legacyUnscopedHash = await ComputeCanonProposalClaimHash(
                        candidate.ProposalType,
                        null,
                        `${input.ProblemKey}|${effectiveClaim}`,
                    );
                    const candidateClaimHashes = Array.from(
                        new Set([claimHash, legacyUnscopedHash]),
                    );

                    const candidatePromptRunIds: string[] = proposerExec.PromptRunID
                        ? [proposerExec.PromptRunID]
                        : [];

                    const alreadyRejectedInMemory = candidateClaimHashes.some((h) => rejectedHashes.has(h));
                    let alreadyRejectedInLedger = false;
                    if (!input.DryRun) {
                        for (const h of candidateClaimHashes) {
                            if (await HasRejectedProposalWithClaimHash(h, contextUser, provider)) {
                                alreadyRejectedInLedger = true;
                                break;
                            }
                        }
                    }
                    if (alreadyRejectedInMemory || alreadyRejectedInLedger) {
                        outcomes.push({
                            Title: candidate.Title,
                            Accepted: false,
                            SkipReason:
                                'Skipped: identical candidate was previously rejected under the current model fingerprint.',
                            Probe: null,
                            SupersedesProposalID: null,
                            ReVerifiedForModelChange: false,
                            TrustCeiling: trustVerdict,
                            ProposalID: null,
                            PromptRunIDs: candidatePromptRunIds,
                        });
                        continue;
                    }

                    // D33 + Astra R9-H4: Select blind judge (ModelID, VendorID) strictly distinct from proposingModelId.
                    const judgeSel = SelectDistinctLearningJudgeModelSelection(
                        blindJudgePrompt,
                        proposingModelId,
                        input.JudgeModelID,
                        selectionRunner,
                        'CanonHarnessRefinerService.BlindJudge',
                        input.AIConfigurationID ?? null,
                        true,
                        provider,
                        contextUser,
                    );
                    const judgeModelId = judgeSel.ModelID;

                    // Stage 2: Position-debiased blind AB/BA probes with per-call cost cap checks (Q6).
                    const probe = await this.runManagedBlindProbes({
                        Candidate: candidate,
                        ProbeCases: probeCases,
                        BlindJudgePrompt: blindJudgePrompt,
                        ProposingModelID: proposingModelId,
                        JudgeModelID: judgeSel.ModelID,
                        JudgeVendorID: judgeSel.VendorID,
                        EffectiveCap: effectiveCap,
                        ExecutedRuns: executedRuns,
                        Input: input,
                        ContextUser: contextUser,
                        Provider: provider,
                    });

                    const judgeRunIds = [...(probe.JudgePromptRunIDs ?? [])];
                    candidatePromptRunIds.push(...judgeRunIds);

                    if (probe.StoppedForUnknownCost) {
                        stoppedForUnknownCost = true;
                        outcomes.push({
                            Title: candidate.Title,
                            Accepted: false,
                            SkipReason: 'Stopped fail-closed: blind judge returned unknown cost (A2).',
                            Probe: probe,
                            SupersedesProposalID: null,
                            ReVerifiedForModelChange: modelChangedSincePrior,
                            TrustCeiling: trustVerdict,
                            ProposalID: null,
                            PromptRunIDs: candidatePromptRunIds,
                        });
                        break;
                    }
                    if (probe.StoppedAtCostCap) {
                        stoppedAtCostCap = true;
                        outcomes.push({
                            Title: candidate.Title,
                            Accepted: false,
                            SkipReason: `Stopped at canon.learning.maxHarnessRefinerCostUSD cap ($${effectiveCap.toFixed(4)}).`,
                            Probe: probe,
                            SupersedesProposalID: null,
                            ReVerifiedForModelChange: modelChangedSincePrior,
                            TrustCeiling: trustVerdict,
                            ProposalID: null,
                            PromptRunIDs: candidatePromptRunIds,
                        });
                        break;
                    }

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
                            PromptRunIDs: candidatePromptRunIds,
                        });
                        continue;
                    }

                    // Stage 4: Reflect (persist ObservedEffect, EvaluationContext, VerificationEvidence, SupersedesProposalID).
                    const supersedesId =
                        modelChangedSincePrior && latestActivePrior ? latestActivePrior.ProposalID : null;
                    const evaluationContext = JSON.stringify({
                        modelFingerprint: input.CurrentModelFingerprint,
                        priorModelFingerprint: latestActivePrior?.ModelFingerprint ?? null,
                        reVerifiedForModelChange: modelChangedSincePrior,
                        probeTrials: probe.TrialsCount,
                        candidateWins: probe.CandidateWins,
                        baselineWins: probe.BaselineWins,
                        ties: probe.Ties,
                        orderConsistentTrials: probe.OrderConsistentTrials,
                        proposerPromptRunId: proposerExec.PromptRunID,
                        judgePromptRunIds: judgeRunIds,
                        judgeModelId,
                    });

                    let proposalId: string | null = null;
                    if (!input.DryRun) {
                        const persisted = await this.persistRefinerProposal({
                            Input: input,
                            Candidate: candidate,
                            EffectiveClaim: effectiveClaim,
                            ClaimHash: claimHash,
                            CycleID: cycleEntity?.ID ?? null,
                            ProposingModelID: proposingModelId,
                            ProposerPromptRunID: proposerExec.PromptRunID,
                            JudgeModelID: judgeModelId,
                            JudgePromptRunIDs: judgeRunIds,
                            CandidatePromptRunIDs: candidatePromptRunIds,
                            Probe: probe,
                            SupersedesID: supersedesId,
                            EvaluationContext: evaluationContext,
                            TrustVerdict: trustVerdict,
                            ContextUser: contextUser,
                            Provider: provider,
                        });
                        if (persisted.SkippedDuplicate || !persisted.ProposalID || !persisted.AuthoritativeTrustVerdict) {
                            outcomes.push({
                                Title: candidate.Title,
                                Accepted: false,
                                SkipReason: 'Skipped: D68 previously rejected claim hash.',
                                Probe: probe,
                                SupersedesProposalID: null,
                                ReVerifiedForModelChange: modelChangedSincePrior,
                                TrustCeiling: trustVerdict,
                                ProposalID: null,
                                PromptRunIDs: candidatePromptRunIds,
                            });
                            continue;
                        }
                        proposalId = persisted.ProposalID;
                        trustVerdict = persisted.AuthoritativeTrustVerdict;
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
                        PromptRunIDs: candidatePromptRunIds,
                    });
                }
            }

            const finalMetrics = ComputeHarnessRefinerPromptRunMetrics(executedRuns);
            const capsHit: string[] = [];
            if (stoppedAtCostCap) {
                capsHit.push('maxHarnessRefinerCostUSD');
            }

            if (cycleEntity) {
                cycleEntity.Status = stoppedForUnknownCost ? 'Failed' : 'Complete';
                cycleEntity.EndedAt = new Date();
                cycleEntity.ProposalsGenerated = outcomes.length;
                cycleEntity.ProposalsVerified = proposalsRecorded;
                cycleEntity.TotalCostUSD = finalMetrics.TotalCostUSD;
                cycleEntity.AgentSummary = stoppedForUnknownCost
                    ? 'Stopped fail-closed: model returned unknown cost (A2).'
                    : stoppedAtCostCap
                      ? `Stopped at MaxHarnessRefinerCostUSD cap ($${effectiveCap.toFixed(4)}). Evaluated ${outcomes.length} candidate(s); ${proposalsRecorded} passed blind probe.`
                      : `Harness Refiner evaluated ${outcomes.length} candidate(s); ${proposalsRecorded} passed blind probe.`;
                if (!(await cycleEntity.Save())) {
                    LogError(
                        `CanonHarnessRefinerService.RunRefinement: failed saving completed cycle '${cycleEntity.ID}': ${cycleEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            }

            return {
                Executed: true,
                LearningCycleID: cycleEntity?.ID ?? null,
                PriorMemoryCount: priorMemory.length,
                ProposalsRecorded: proposalsRecorded,
                TotalCostUSD: finalMetrics.TotalCostUSD,
                MaxCostUSD: effectiveCap,
                StoppedAtCostCap: stoppedAtCostCap,
                StoppedForUnknownCost: stoppedForUnknownCost,
                CapsHit: capsHit,
                PromptRunIDs: finalMetrics.PromptRunIDs,
                Outcomes: outcomes,
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`CanonHarnessRefinerService.RunRefinement failed: ${msg}`);
            if (cycleEntity) {
                const failureMetrics = ComputeHarnessRefinerPromptRunMetrics(executedRuns);
                cycleEntity.Status = 'Failed';
                cycleEntity.EndedAt = new Date();
                cycleEntity.TotalCostUSD = failureMetrics.TotalCostUSD;
                cycleEntity.AgentSummary = `Failed: ${msg}`;
                if (!(await cycleEntity.Save())) {
                    LogError(
                        `CanonHarnessRefinerService.RunRefinement: failed saving failed cycle '${cycleEntity.ID}': ${cycleEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            }
            throw err;
        }
    }

    private async createCycleRow(
        input: RunHarnessRefinerInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJAIAgentLearningCycleEntity> {
        const cycleEntity = await provider.GetEntityObject<MJAIAgentLearningCycleEntity>(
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
        cycleEntity.TotalCostUSD = 0;
        if (!(await cycleEntity.Save())) {
            throw new Error(
                `Failed creating Harness Refinement cycle row: ${cycleEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        return cycleEntity;
    }

    private async runManagedBlindProbes(params: {
        readonly Candidate: HarnessRefinerCandidate;
        readonly ProbeCases: readonly HarnessProbeCase[];
        readonly BlindJudgePrompt: Awaited<ReturnType<typeof ResolveLearningManagedPrompt>>;
        readonly ProposingModelID: string | null;
        readonly JudgeModelID: string;
        readonly JudgeVendorID?: string | null;
        readonly EffectiveCap: number;
        readonly ExecutedRuns: Array<{
            readonly Role: 'Proposer' | 'BlindJudge';
            readonly PromptRun: LearningPromptRunSnapshot | undefined;
        }>;
        readonly Input: RunHarnessRefinerInput;
        readonly ContextUser: UserInfo;
        readonly Provider: IMetadataProvider;
    }): Promise<HarnessProbeSummary> {
        let candidateWins = 0;
        let baselineWins = 0;
        let ties = 0;
        let orderConsistentTrials = 0;
        let completedTrials = 0;
        const judgePromptRunIds: string[] = [];

        const baselineDescription =
            'Baseline agent harness with no modification (current production instructions).';
        const candidateDescription = `${params.Candidate.ProposalType}: ${params.Candidate.Title} — ${params.Candidate.Claim}. Payload: ${JSON.stringify(params.Candidate.ProposedPayload)}`;

        const invokeOneOrder = async (
            probeCase: HarnessProbeCase,
            order: 'CandidateFirst' | 'BaselineFirst',
        ): Promise<
            | { readonly Kind: 'CapHit' }
            | { readonly Kind: 'UnknownCost' }
            | { readonly Kind: 'Winner'; readonly Winner: BlindComparisonWinner }
        > => {
            const currentMetrics = ComputeHarnessRefinerPromptRunMetrics(params.ExecutedRuns);
            if (currentMetrics.TotalCostUSD >= params.EffectiveCap) {
                return { Kind: 'CapHit' };
            }

            const optionA = order === 'CandidateFirst' ? candidateDescription : baselineDescription;
            const optionB = order === 'CandidateFirst' ? baselineDescription : candidateDescription;
            const judgeExec = await ExecuteLearningManagedPrompt<Record<string, unknown>>({
                Prompt: params.BlindJudgePrompt,
                Data: {
                    ProbeCaseJson: EscapeLearningPromptUntrustedText(
                        JSON.stringify({ caseId: probeCase.CaseID, inputSummary: probeCase.InputSummary }),
                    ),
                    OptionA: EscapeLearningPromptUntrustedText(optionA),
                    OptionB: EscapeLearningPromptUntrustedText(optionB),
                },
                ContextUser: params.ContextUser,
                Provider: params.Provider,
                ModelID: params.JudgeModelID,
                VendorID: params.JudgeVendorID ?? null,
                ConfigurationID: params.Input.AIConfigurationID ?? null,
                RunnerFactory: params.Input.PromptRunnerFactory,
                ContextLabel: 'CanonHarnessRefinerService.BlindJudge',
            });
            params.ExecutedRuns.push({ Role: 'BlindJudge', PromptRun: judgeExec.PromptRun });
            if (judgeExec.PromptRunID) {
                judgePromptRunIds.push(judgeExec.PromptRunID);
            }

            const callMetrics = ComputeHarnessRefinerPromptRunMetrics([
                { Role: 'BlindJudge', PromptRun: judgeExec.PromptRun },
            ]);
            if (callMetrics.HasUnknownCost) {
                return { Kind: 'UnknownCost' };
            }

            const actualJudgeModelId = callMetrics.JudgeModelID ?? judgeExec.ModelID;
            AssertDistinctLearningJudgeModel(
                params.ProposingModelID,
                actualJudgeModelId,
                'CanonHarnessRefinerService.BlindJudge(post-run)',
                true,
            );

            return { Kind: 'Winner', Winner: ParseBlindJudgeWinner(judgeExec.Parsed) };
        };

        for (const probeCase of params.ProbeCases) {
            const abRes = await invokeOneOrder(probeCase, 'CandidateFirst');
            if (abRes.Kind === 'CapHit') {
                return buildProbeSummary(completedTrials, candidateWins, baselineWins, ties, orderConsistentTrials, judgePromptRunIds, true, false);
            }
            if (abRes.Kind === 'UnknownCost') {
                return buildProbeSummary(completedTrials, candidateWins, baselineWins, ties, orderConsistentTrials, judgePromptRunIds, false, true);
            }

            const baRes = await invokeOneOrder(probeCase, 'BaselineFirst');
            if (baRes.Kind === 'CapHit') {
                return buildProbeSummary(completedTrials, candidateWins, baselineWins, ties, orderConsistentTrials, judgePromptRunIds, true, false);
            }
            if (baRes.Kind === 'UnknownCost') {
                return buildProbeSummary(completedTrials, candidateWins, baselineWins, ties, orderConsistentTrials, judgePromptRunIds, false, true);
            }

            completedTrials++;
            const ab = abRes.Winner;
            const ba = baRes.Winner;
            if (ab === 'A' && ba === 'B') {
                candidateWins++;
                orderConsistentTrials++;
            } else if (ab === 'B' && ba === 'A') {
                baselineWins++;
                orderConsistentTrials++;
            } else {
                ties++;
                if (ab === 'Tie' && ba === 'Tie') {
                    orderConsistentTrials++;
                }
            }
        }

        return buildProbeSummary(completedTrials, candidateWins, baselineWins, ties, orderConsistentTrials, judgePromptRunIds, false, false);
    }

    private async persistRefinerProposal(params: {
        readonly Input: RunHarnessRefinerInput;
        readonly Candidate: HarnessRefinerCandidate;
        readonly EffectiveClaim: string;
        readonly ClaimHash: string;
        readonly CycleID: string | null;
        readonly ProposingModelID: string | null;
        readonly ProposerPromptRunID: string | null;
        readonly JudgeModelID: string;
        readonly JudgePromptRunIDs: readonly string[];
        readonly CandidatePromptRunIDs: readonly string[];
        readonly Probe: HarnessProbeSummary;
        readonly SupersedesID: string | null;
        readonly EvaluationContext: string;
        readonly TrustVerdict: MonotonicTrustCeilingVerdict;
        readonly ContextUser: UserInfo;
        readonly Provider: IMetadataProvider;
    }): Promise<
        | {
              readonly SkippedDuplicate: true;
              readonly ProposalID: null;
              readonly AuthoritativeTrustVerdict: null;
          }
        | {
              readonly SkippedDuplicate: false;
              readonly ProposalID: string;
              readonly AuthoritativeTrustVerdict: MonotonicTrustCeilingVerdict;
          }
    > {
        let recorded: Awaited<ReturnType<typeof RecordCanonProposal>>;
        try {
            recorded = await RecordCanonProposal(
                {
                    ProposalType: params.Candidate.ProposalType,
                    SamplerStrategy: 'Harness Refiner Probe',
                    Title: params.Candidate.Title,
                    Claim: params.EffectiveClaim,
                    Rationale: params.Candidate.Rationale,
                    ProblemKey: params.Input.ProblemKey,
                    ProblemSummary: params.Input.ProblemSummary ?? null,
                    TestablePrediction: params.Candidate.TestablePrediction,
                    ClaimHash: params.ClaimHash,
                    LearningCycleID: params.CycleID,
                    TargetAgentID: params.Input.TargetAgentID,
                    CompanyID: params.Input.CompanyID ?? null,
                    AppliedNoteID: params.Candidate.AppliedNoteID ?? null,
                    AppliedSkillID: params.Candidate.AppliedSkillID ?? null,
                    ProposingModelID: params.ProposingModelID,
                    GeneratorMetadata: {
                        service: 'CanonHarnessRefinerService',
                        promptRunIds: [...params.CandidatePromptRunIDs],
                        proposerPromptRunId: params.ProposerPromptRunID,
                        judgePromptRunIds: [...params.JudgePromptRunIDs],
                        judgeModelId: params.JudgeModelID,
                    },
                    SourceTrustCeiling: params.TrustVerdict.EffectiveCeiling,
                    ProposedPayload: {
                        ...params.Candidate.ProposedPayload,
                        observedEffect: params.Probe.ObservedEffect,
                        effectMetric: params.Candidate.EffectMetric,
                        modelFingerprint: params.Input.CurrentModelFingerprint,
                        promptRunIds: [...params.CandidatePromptRunIDs],
                    },
                    Sources: params.Candidate.Sources ?? [],
                    ReviewRequest: {
                        RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                        RequestText: `Review Harness Refiner proposal '${params.Candidate.Title}' (observed effect ${params.Probe.ObservedEffect}).`,
                        RequestForUserID: params.Input.RequestForUserID ?? null,
                    },
                },
                params.ContextUser,
                params.Provider,
            );
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            if (msg.includes('D68 duplicate rejection')) {
                return { SkippedDuplicate: true, ProposalID: null, AuthoritativeTrustVerdict: null };
            }
            throw err;
        }

        const authoritativeTrust = EnforceMonotonicSourceTrustCeiling(
            recorded.Proposal.SourceTrustCeiling,
            [{ TrustTier: recorded.Proposal.SourceTrustCeiling }],
        );

        recorded.Proposal.PredictedEffect = params.Candidate.PredictedEffect;
        recorded.Proposal.ObservedEffect = params.Probe.ObservedEffect;
        recorded.Proposal.EffectMetric = params.Candidate.EffectMetric;
        recorded.Proposal.EvaluationContext = params.EvaluationContext;
        recorded.Proposal.SupersedesProposalID = params.SupersedesID;
        recorded.Proposal.VerificationMethod = 'Counterfactual Replay';
        recorded.Proposal.ReplayTrialsCount = params.Probe.TrialsCount;
        recorded.Proposal.ReplayWinsCount = params.Probe.CandidateWins;
        recorded.Proposal.ReplayLossesCount = params.Probe.BaselineWins;
        recorded.Proposal.ReplayWinDelta = params.Probe.ObservedEffect;
        recorded.Proposal.VerificationEvidence = params.EvaluationContext;

        const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: params.ContextUser.ID,
                targetRecordId: recorded.ProposalID,
            },
            () => recorded.Proposal.Save(),
        );
        if (!saved) {
            throw new Error(
                `Failed writing Reflect metadata to proposal '${recorded.ProposalID}': ${recorded.Proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }

        return {
            SkippedDuplicate: false,
            ProposalID: recorded.ProposalID,
            AuthoritativeTrustVerdict: authoritativeTrust,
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
                MaxRows: PRIOR_MEMORY_PAGE_SIZE,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(
                `CanonHarnessRefinerService: failed loading prior memory from ${PROPOSAL_LEDGER_ENTITY}: ${res.ErrorMessage ?? 'unknown error'}`,
            );
        }
        return (res.Results ?? []).map((row) => ({
            ProposalID: row.ID,
            Title: row.Title,
            Status: row.Status,
            ObservedEffect: row.ObservedEffect ?? null,
            EffectMetric: row.EffectMetric ?? null,
            ModelFingerprint: ExtractModelFingerprintFromEvalContext(row.EvaluationContext),
            ClaimHash: row.ClaimHash,
        }));
    }

    private async loadDefaultProbeCasesFromRuns(
        targetAgentId: string,
        problemKey: string,
        problemSummary: string | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<HarnessProbeCase[]> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<AgentRunProbeRow>(
            {
                EntityName: AGENT_RUNS_ENTITY,
                Fields: ['ID', 'Status', 'ErrorMessage', 'FinalStep'],
                ExtraFilter: `[AgentID] = '${EscapeSQLString(targetAgentId)}'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: DEFAULT_DERIVED_PROBE_CASES,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(
                `CanonHarnessRefinerService: failed loading probe cases from ${AGENT_RUNS_ENTITY}: ${res.ErrorMessage ?? 'unknown error'}`,
            );
        }
        const rows = res.Results ?? [];
        if (rows.length > 0) {
            return rows.map((r) => ({
                CaseID: `agent-run:${r.ID}`,
                SourceAgentRunID: r.ID,
                InputSummary: r.ErrorMessage?.trim()
                    ? `Agent run ${r.ID} (${r.Status}): ${r.ErrorMessage.trim().slice(0, 300)}`
                    : `Agent run ${r.ID} (${r.Status}, finalStep=${r.FinalStep ?? 'unknown'}) for problem '${problemKey}'.`,
            }));
        }
        if (problemSummary?.trim()) {
            return [
                {
                    CaseID: `problem:${problemKey}`,
                    InputSummary: problemSummary.trim().slice(0, 400),
                },
            ];
        }
        return [];
    }
}

function buildProbeSummary(
    trialsCount: number,
    candidateWins: number,
    baselineWins: number,
    ties: number,
    orderConsistentTrials: number,
    judgePromptRunIds: readonly string[],
    stoppedAtCostCap: boolean,
    stoppedForUnknownCost: boolean,
): HarnessProbeSummary {
    const observedEffect =
        trialsCount > 0 ? Math.round(((candidateWins - baselineWins) / trialsCount) * 10_000) / 10_000 : 0;
    return {
        TrialsCount: trialsCount,
        CandidateWins: candidateWins,
        BaselineWins: baselineWins,
        Ties: ties,
        ObservedEffect: observedEffect,
        OrderConsistentTrials: orderConsistentTrials,
        JudgePromptRunIDs: judgePromptRunIds,
        StoppedAtCostCap: stoppedAtCostCap,
        StoppedForUnknownCost: stoppedForUnknownCost,
    };
}

function isRefinerOwnerOrAdmin(user: UserInfo): boolean {
    if (user.Type?.trim().toLowerCase() === 'owner') {
        return true;
    }
    return (user.UserRoles ?? []).some((r) => {
        const roleName = (r.Role ?? '').trim().toLowerCase();
        return roleName === 'administrator' || roleName === 'system administrator';
    });
}
