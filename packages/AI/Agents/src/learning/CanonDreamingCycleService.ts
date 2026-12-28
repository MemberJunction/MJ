/**
 * @fileoverview Canon Dreaming Cycle Service (Wave 6 / Slice 6.3, MJ 6213 Phase 2 & D27;
 * Slice 2 managed-prompt execution, D33 separation, and prompt-run cost attribution).
 *
 * Implements offline dreaming cycles over distant note pairs, graph bridge walks, and failed-run
 * clusters with:
 * - **Smart ON with `$0` no-op guards:** checks `canon.learning.dreamingEnabled` (`true` by
 *   default, explicit `'false'` opt-out) via {@link ResolveCanonContextConfig}, and skips cleanly
 *   at `$0.00` without errors when (a) fewer than 2 distinct usable LLM models are available for
 *   D33 proposer/falsifier separation or (b) there are zero eligible samples or zero new/changed
 *   agent notes/runs since the last completed dreaming cycle.
 * - **Managed prompts through `AIPromptRunner`:** executes `'Canon Dreaming Synthesizer'` and
 *   `'Canon Dreaming Cold Falsifier'` so every model call records a real `MJ: AI Prompt Runs` row.
 * - **Single cost & model computation function:** {@link ComputeDreamingPromptRunMetrics} derives
 *   USD spend, model IDs, and prompt run IDs strictly from the executed prompt runs.
 * - **D33 strict model separation:** enforces that the cold falsifier model differs from the
 *   synthesizing model (refusing the run before and after execution if they match).
 * - **Hard cost cap (Q6) + A2 unknown-cost fail-closed:** checks `MaxDreamCycleCostUSD` before
 *   each model call (an already-started call may overshoot by one call) and stops fail-closed on
 *   any missing/non-finite/negative prompt-run cost.
 * - **Monotonic trust ceiling:** computes `EnforceMonotonicSourceTrustCeiling` across every
 *   backing source so anything sourced from `'Untrusted External'` can NEVER rise above
 *   `'Provisional'`.
 *
 * @module @memberjunction/ai-agents
 */

import crypto from 'node:crypto';
import {
    LogError,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    ComputeCanonProposalClaimHash,
    HasOpenProposalWithClaimHash,
    HasRejectedProposalWithClaimHash,
    type CanonProposalSourceInput,
    type MJAIAgentLearningCycleEntity,
    type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { NormalizeUUID } from '@memberjunction/global';
import { CANON_CONTEXT_SETTING_KEYS, ResolveCanonContextConfig } from '../canon/CanonContextConfig';
import { AssertCanonOperationNotAborted, CanonGovernanceError } from '../canon/CanonGovernanceError';
import { EnforceMonotonicSourceTrustCeiling } from './CanonVerificationRouter';
import {
    AssertDistinctLearningJudgeModel,
    EscapeLearningPromptUntrustedText,
    ExecuteLearningManagedPrompt,
    FindLearningManagedPrompt,
    HasSufficientDistinctLearningModels,
    LearningPromptExecutionError,
    SelectDistinctLearningJudgeModelID,
    type LearningPromptRunSnapshot,
} from './CanonLearningPromptUtils';
import {
    CheckDreamingCandidateD61Eligibility,
    CreateDreamingCycleRow,
    PersistDreamingProposalToLedger,
    SampleDreamingCandidatesFromDatabase,
} from './CanonDreamingCycleHelpers';
import {
    AssertAuthorizedDreamingUserScope,
    BuildDistantNotePairs,
    BuildFailedRunClusters,
    BuildSkippedDreamingCycleResult,
    CANON_DREAMING_FALSIFIER_PROMPT_NAME,
    CANON_DREAMING_SYNTHESIZER_PROMPT_NAME,
    ComputeDreamingPromptRunMetrics,
    ComputeDreamingSampleFingerprint,
    DEFAULT_DREAMING_MAX_SAMPLES,
    DreamingCycleExecutionError,
    FormatDreamingCheckpointTag,
    HashDreamingSampleSignature,
    NormalizeDreamingSynthesizerCandidates,
    ParseDreamingFalsifierVerdict,
    type CanonDreamingSkippedCode,
    type DreamSynthesizedCandidate,
    type DreamingCandidateOutcome,
    type DreamingPromptRunMetrics,
    type DreamingProposalType,
    type DreamingSamplePair,
    type RunDreamingCycleInput,
    type RunDreamingCycleResult,
} from './CanonDreamingCycleTypes';

export {
    BuildDistantNotePairs,
    BuildFailedRunClusters,
    CANON_DREAMING_FALSIFIER_PROMPT_NAME,
    CANON_DREAMING_SYNTHESIZER_PROMPT_NAME,
    ComputeDreamingPromptRunMetrics,
    ComputeDreamingSampleFingerprint,
    DreamingCycleExecutionError,
    type CanonDreamingSkippedCode,
    type DreamSynthesizedCandidate,
    type DreamingCandidateOutcome,
    type DreamingPromptRunMetrics,
    type DreamingProposalType,
    type DreamingSamplePair,
    type RunDreamingCycleInput,
    type RunDreamingCycleResult,
};

const DEFAULT_MIN_GATE_PROBABILITY = 0.6; // Matches MEMORY_NOTE_MIN_PROBABILITY calibrated threshold

/**
 * Service orchestrating offline Dreaming learning cycles (Slice 6.3, smart ON by default with
 * `$0` no-op guards and hard `canon.learning.maxDreamCycleCostUSD` ceiling).
 */
export class CanonDreamingCycleService {
    public async RunCycle(
        input: RunDreamingCycleInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<RunDreamingCycleResult> {
        AssertCanonOperationNotAborted(input.AbortSignal, 'CanonDreamingCycleService');
        const config = await ResolveCanonContextConfig(contextUser, provider);
        const hostCap = config.MaxDreamCycleCostUSD;
        if (input.MaxCostUSD !== undefined) {
            if (typeof input.MaxCostUSD !== 'number' || !Number.isFinite(input.MaxCostUSD) || input.MaxCostUSD < 0) {
                throw new CanonGovernanceError(
                    'INVALID_CONFIGURATION',
                    `CanonDreamingCycleService: MaxCostUSD must be a finite non-negative number when specified (received ${String(input.MaxCostUSD)}).`,
                );
            }
        }
        if (input.MinGateProbability !== undefined) {
            if (
                typeof input.MinGateProbability !== 'number' ||
                !Number.isFinite(input.MinGateProbability) ||
                input.MinGateProbability < 0 ||
                input.MinGateProbability > 1
            ) {
                throw new CanonGovernanceError(
                    'INVALID_CONFIGURATION',
                    `CanonDreamingCycleService: MinGateProbability must be in [0, 1] (received ${String(input.MinGateProbability)}).`,
                );
            }
        }
        if (input.MaxSamples !== undefined) {
            if (
                typeof input.MaxSamples !== 'number' ||
                !Number.isFinite(input.MaxSamples) ||
                !Number.isInteger(input.MaxSamples) ||
                input.MaxSamples < 1
            ) {
                throw new CanonGovernanceError(
                    'INVALID_CONFIGURATION',
                    `CanonDreamingCycleService: MaxSamples must be an integer >= 1 (received ${String(input.MaxSamples)}).`,
                );
            }
        }
        if (input.MaxSampleScanRows !== undefined) {
            if (
                typeof input.MaxSampleScanRows !== 'number' ||
                !Number.isFinite(input.MaxSampleScanRows) ||
                !Number.isInteger(input.MaxSampleScanRows) ||
                input.MaxSampleScanRows < 1
            ) {
                throw new CanonGovernanceError(
                    'INVALID_CONFIGURATION',
                    `CanonDreamingCycleService: MaxSampleScanRows must be an integer >= 1 (received ${String(input.MaxSampleScanRows)}).`,
                );
            }
        }
        const effectiveCap =
            typeof input.MaxCostUSD === 'number'
                ? Math.min(hostCap, input.MaxCostUSD)
                : hostCap;

        AssertAuthorizedDreamingUserScope(input.UserID, 'UserID', contextUser, 'CanonDreamingCycleService');
        AssertAuthorizedDreamingUserScope(
            input.RequestForUserID,
            'RequestForUserID',
            contextUser,
            'CanonDreamingCycleService',
        );

        const maxSamples = input.MaxSamples ?? DEFAULT_DREAMING_MAX_SAMPLES;
        const effectiveScanLimit =
            input.MaxSampleScanRows !== undefined
                ? Math.min(config.MaxDreamSampleScanRows, input.MaxSampleScanRows)
                : config.MaxDreamSampleScanRows;

        const buildSkippedResult = (
            skippedCode: CanonDreamingSkippedCode,
            skippedReason: string,
        ): RunDreamingCycleResult =>
            BuildSkippedDreamingCycleResult(skippedCode, skippedReason, effectiveCap, effectiveScanLimit);

        // Explicit duplicate proposer/falsifier model IDs must ALWAYS throw D33 even before no-op guards.
        const runFalsifier = input.SkipFalsifier !== true;
        if (runFalsifier && input.ProposerModelID?.trim() && input.FalsifierModelID?.trim()) {
            AssertDistinctLearningJudgeModel(
                input.ProposerModelID,
                input.FalsifierModelID,
                'CanonDreamingCycleService',
            );
        }

        if (!config.DreamingEnabled) {
            return buildSkippedResult('DISABLED', 'Dreaming is disabled (canon.learning.dreamingEnabled = false).');
        }
        if (effectiveCap <= 0) {
            return buildSkippedResult('ZERO_COST_CAP', 'Dreaming skipped: effective MaxDreamCycleCostUSD is $0.00 ($0 no-op).');
        }

        // Smart $0 no-op guard #1: verify dreaming prompts & >=2 distinct credentialed LLM models exist for D33 separation.
        const synthesizerPrompt = await FindLearningManagedPrompt(
            CANON_DREAMING_SYNTHESIZER_PROMPT_NAME,
            contextUser,
            provider,
        );
        const falsifierPrompt = runFalsifier
            ? await FindLearningManagedPrompt(CANON_DREAMING_FALSIFIER_PROMPT_NAME, contextUser, provider)
            : null;
        if (!synthesizerPrompt || (runFalsifier && !falsifierPrompt)) {
            return buildSkippedResult(
                'PROMPTS_INACTIVE',
                'Required Canon dreaming managed prompt is not active in AIEngine ($0 no-op).',
            );
        }

        const readinessRunner = input.PromptRunnerFactory
            ? input.PromptRunnerFactory()
            : new AIPromptRunner();
        const hasDistinctModels = HasSufficientDistinctLearningModels({
            SynthesizerPrompt: synthesizerPrompt,
            FalsifierPrompt: falsifierPrompt,
            RequireDistinctPair: runFalsifier,
            ExplicitProposerModelID: input.ProposerModelID,
            ExplicitFalsifierModelID: input.FalsifierModelID,
            ConfigurationID: input.AIConfigurationID ?? null,
            Runner: readinessRunner,
        });
        if (!hasDistinctModels) {
            return buildSkippedResult(
                'INSUFFICIENT_MODELS',
                runFalsifier
                    ? 'Fewer than 2 distinct usable LLM models configured for D33 proposer/falsifier separation ($0 no-op).'
                    : 'No usable LLM model configured for Canon dreaming synthesizer ($0 no-op).',
            );
        }

        const minGateProb = input.MinGateProbability ?? DEFAULT_MIN_GATE_PROBABILITY;
        // H5 / R2-M4: Capture StartedAt BEFORE sampling DB rows so any note/run saved during sampling is never missed!
        const cycleStartedAt = new Date();
        const sampledFromDb = input.Samples
            ? null
            : await SampleDreamingCandidatesFromDatabase({
                  AgentID: input.AgentID,
                  MaxSamples: maxSamples,
                  MaxScanRows: effectiveScanLimit,
                  ScopedUserID: input.UserID?.trim() || null,
                  ScopedCompanyID: input.CompanyID?.trim() || null,
                  ContextUser: contextUser,
                  Provider: provider,
              });
        const sampleScanLimitHit = Boolean(
            sampledFromDb && (sampledFromDb.NotesLimitHit || sampledFromDb.FailedRunsLimitHit),
        );
        // Smart $0 no-op guard #2: skip cleanly before creating a cycle row when all eligible samples
        // have already completed or when there are zero eligible samples (reporting scan limit hit!).
        if (sampledFromDb?.NoNewActivitySinceLastCycle) {
            return BuildSkippedDreamingCycleResult(
                'NO_NEW_ACTIVITY',
                'No new or changed agent runs or notes since last completed dreaming cycle ($0 no-op).',
                effectiveCap,
                effectiveScanLimit,
                sampleScanLimitHit,
            );
        }
        const samples = input.Samples ? input.Samples.slice(0, maxSamples) : sampledFromDb!.Samples;
        if (samples.length === 0) {
            return BuildSkippedDreamingCycleResult(
                'NO_ELIGIBLE_SAMPLES',
                'No eligible agent notes or failed runs to sample ($0 no-op).',
                effectiveCap,
                effectiveScanLimit,
                sampleScanLimitHit,
            );
        }
        // Astra M4: Recheck cancellation after DB sampling BEFORE creating a new cycle row!
        AssertCanonOperationNotAborted(input.AbortSignal, 'CanonDreamingCycleService');

        const remainingEligibleUnscheduled = Boolean(
            sampledFromDb && sampledFromDb.RemainingUnprocessedCount > samples.length,
        );
        const contentFingerprint = sampledFromDb?.ContentFingerprint ?? null;

        let cycleEntity: MJAIAgentLearningCycleEntity | null = null;
        if (!input.DryRun) {
            cycleEntity = await CreateDreamingCycleRow({
                Input: input,
                StartedAt: cycleStartedAt,
                ContextUser: contextUser,
                Provider: provider,
            });
        }

        const executedRuns: Array<{
            readonly Role: 'Synthesizer' | 'Falsifier';
            readonly PromptRun: LearningPromptRunSnapshot | undefined;
        }> = [];
        const completedSampleHashes: string[] = [];
        let samplesProcessed = 0;
        let proposalsGenerated = 0;
        let proposalsAwaitingApproval = 0;
        let proposalsFilteredOut = 0;
        let partialFailureCount = 0;
        let stoppedAtCostCap = false;
        let stoppedForUnknownCost = false;
        const outcomes: DreamingCandidateOutcome[] = [];

        try {
            for (const sample of samples) {
                AssertCanonOperationNotAborted(input.AbortSignal, 'CanonDreamingCycleService');
                const preSampleMetrics = ComputeDreamingPromptRunMetrics(executedRuns);
                if (preSampleMetrics.TotalCostUSD >= effectiveCap) {
                    stoppedAtCostCap = true;
                    break;
                }

                let synthRun: Awaited<ReturnType<typeof ExecuteLearningManagedPrompt<Record<string, unknown>>>>;
                try {
                    synthRun = await ExecuteLearningManagedPrompt<Record<string, unknown>>({
                        Prompt: synthesizerPrompt,
                        Data: {
                            AgentID: input.AgentID,
                            SamplerStrategy: sample.SamplerStrategy,
                            SampleKey: sample.Key,
                            SampleSummary: EscapeLearningPromptUntrustedText(sample.Summary),
                        },
                        ContextUser: contextUser,
                        Provider: provider,
                        ModelID: input.ProposerModelID ?? null,
                        ConfigurationID: input.AIConfigurationID ?? null,
                        RunnerFactory: input.PromptRunnerFactory,
                        AbortSignal: input.AbortSignal,
                        ContextLabel: 'CanonDreamingCycleService.Synthesize',
                    });
                } catch (sampleErr: unknown) {
                    if (sampleErr instanceof LearningPromptExecutionError) {
                        executedRuns.push({ Role: 'Synthesizer', PromptRun: sampleErr.PromptRun });
                        if (input.AbortSignal?.aborted) {
                            AssertCanonOperationNotAborted(input.AbortSignal, 'CanonDreamingCycleService');
                        }
                        const failedMetrics = ComputeDreamingPromptRunMetrics([
                            { Role: 'Synthesizer', PromptRun: sampleErr.PromptRun },
                        ]);
                        partialFailureCount++;
                        LogError(
                            `CanonDreamingCycleService.Synthesize failed on sample '${sample.Key}': ${sampleErr.message}`,
                        );
                        if (failedMetrics.HasUnknownCost) {
                            stoppedForUnknownCost = true;
                            break;
                        }
                        if (ComputeDreamingPromptRunMetrics(executedRuns).TotalCostUSD >= effectiveCap) {
                            stoppedAtCostCap = true;
                            break;
                        }
                        continue;
                    }
                    if (sampleErr instanceof CanonGovernanceError || input.AbortSignal?.aborted) {
                        throw sampleErr;
                    }
                    // Astra R3-H3: Non-typed exception during paid prompt call has indeterminate billing -> A2 stop.
                    partialFailureCount++;
                    stoppedForUnknownCost = true;
                    LogError(
                        `CanonDreamingCycleService.Synthesize failed with indeterminate cost on sample '${sample.Key}': ${sampleErr instanceof Error ? sampleErr.message : String(sampleErr)}`,
                    );
                    break;
                }
                samplesProcessed++;
                executedRuns.push({ Role: 'Synthesizer', PromptRun: synthRun.PromptRun });

                const synthMetrics = ComputeDreamingPromptRunMetrics([
                    { Role: 'Synthesizer', PromptRun: synthRun.PromptRun },
                ]);
                if (synthMetrics.HasUnknownCost) {
                    stoppedForUnknownCost = true;
                    break;
                }

                const candidates = NormalizeDreamingSynthesizerCandidates(synthRun.Parsed, sample.Key);
                let sampleHadFailureOrInterrupt = false;
                for (const candidate of candidates) {
                    AssertCanonOperationNotAborted(input.AbortSignal, 'CanonDreamingCycleService');
                    const mergedSources: CanonProposalSourceInput[] = [
                        ...sample.Sources,
                        ...(candidate.Sources ?? []),
                    ];
                    let trustVerdict = EnforceMonotonicSourceTrustCeiling(
                        candidate.SourceTrustCeiling,
                        mergedSources,
                    );
                    const normalizedUserScope = input.UserID?.trim() ? NormalizeUUID(input.UserID) : '';
                    const scopedProblemKey = normalizedUserScope
                        ? `user:${normalizedUserScope}:${candidate.ProblemKey}`
                        : candidate.ProblemKey;
                    const claimHash = await ComputeCanonProposalClaimHash(
                        candidate.ProposalType,
                        null,
                        `${scopedProblemKey}|${candidate.Claim}`,
                        {
                            TargetAgentID: input.AgentID,
                            UserID: input.UserID?.trim() || contextUser.ID,
                            CompanyID: input.CompanyID ?? null,
                        },
                    );

                    // ADV-5, R2-H1 & Opus R3-H3: Skip D68 rejected, already-open duplicate, AND D61-ineligible
                    // candidates BEFORE spending falsifier budget or creating Pending notes.
                    if (!input.DryRun) {
                        const legacyUnscopedHash = await ComputeCanonProposalClaimHash(
                            candidate.ProposalType,
                            null,
                            `${scopedProblemKey}|${candidate.Claim}`,
                        );
                        const [isRejectedDup, isLegacyRejectedDup, isOpenDup] = await Promise.all([
                            HasRejectedProposalWithClaimHash(claimHash, contextUser, provider),
                            legacyUnscopedHash !== claimHash
                                ? HasRejectedProposalWithClaimHash(legacyUnscopedHash, contextUser, provider)
                                : Promise.resolve(false),
                            HasOpenProposalWithClaimHash(claimHash, contextUser, provider),
                        ]);
                        if (isRejectedDup || isLegacyRejectedDup || isOpenDup) {
                            proposalsFilteredOut++;
                            outcomes.push({
                                Title: candidate.Title,
                                ProblemKey: scopedProblemKey,
                                Kept: false,
                                FilterReason:
                                    isRejectedDup || isLegacyRejectedDup
                                        ? 'Skipped: D68 previously rejected claim hash.'
                                        : 'Skipped: duplicate open proposal already exists for claim hash.',
                                TrustCeiling: trustVerdict,
                                ProposalID: null,
                                PromptRunIDs: synthRun.PromptRunID ? [synthRun.PromptRunID] : [],
                            });
                            continue;
                        }
                        if (runFalsifier) {
                            const d61Check = await CheckDreamingCandidateD61Eligibility({
                                Candidate: candidate,
                                Sources: mergedSources,
                                ContextUser: contextUser,
                                Provider: provider,
                            });
                            if (!d61Check.Eligible) {
                                proposalsFilteredOut++;
                                outcomes.push({
                                    Title: candidate.Title,
                                    ProblemKey: scopedProblemKey,
                                    Kept: false,
                                    FilterReason: `Skipped before falsifier (D61): ${d61Check.Reason}`,
                                    TrustCeiling: trustVerdict,
                                    ProposalID: null,
                                    PromptRunIDs: synthRun.PromptRunID ? [synthRun.PromptRunID] : [],
                                });
                                continue;
                            }
                        }
                    }

                    const candidatePromptRunIds: string[] = synthRun.PromptRunID ? [synthRun.PromptRunID] : [];
                    let falsifierResult:
                        | {
                              readonly Verdict: NonNullable<MJAIAgentLearningCycleProposalEntity['FalsifierVerdict']>;
                              readonly Critique: string;
                              readonly GateProbability: number;
                              readonly FalsifierPromptRunID: string | null;
                              readonly FalsifierModelID: string;
                          }
                        | null = null;

                    if (runFalsifier && falsifierPrompt) {
                        const preFalsifierMetrics = ComputeDreamingPromptRunMetrics(executedRuns);
                        if (preFalsifierMetrics.TotalCostUSD >= effectiveCap) {
                            stoppedAtCostCap = true;
                            sampleHadFailureOrInterrupt = true;
                            break;
                        }

                        const proposingModelId = synthMetrics.ProposingModelID ?? synthRun.ModelID;
                        const selectionRunner = input.PromptRunnerFactory
                            ? input.PromptRunnerFactory()
                            : new AIPromptRunner();
                        const falsifierModelId = SelectDistinctLearningJudgeModelID(
                            falsifierPrompt,
                            proposingModelId,
                            input.FalsifierModelID,
                            selectionRunner,
                            'CanonDreamingCycleService.Falsifier',
                            input.AIConfigurationID ?? null,
                        );

                        let falsifierExec: Awaited<ReturnType<typeof ExecuteLearningManagedPrompt<Record<string, unknown>>>>;
                        try {
                            falsifierExec = await ExecuteLearningManagedPrompt<Record<string, unknown>>({
                                Prompt: falsifierPrompt,
                                Data: {
                                    SampleSummary: EscapeLearningPromptUntrustedText(sample.Summary),
                                    CandidateJson: EscapeLearningPromptUntrustedText(
                                        JSON.stringify({
                                            proposalType: candidate.ProposalType,
                                            title: candidate.Title,
                                            claim: candidate.Claim,
                                            rationale: candidate.Rationale,
                                            problemKey: scopedProblemKey,
                                            testablePrediction: candidate.TestablePrediction ?? null,
                                            proposedPayload: candidate.ProposedPayload,
                                        }),
                                    ),
                                },
                                ContextUser: contextUser,
                                Provider: provider,
                                ModelID: falsifierModelId,
                                ConfigurationID: input.AIConfigurationID ?? null,
                                RunnerFactory: input.PromptRunnerFactory,
                                AbortSignal: input.AbortSignal,
                                ContextLabel: 'CanonDreamingCycleService.Falsifier',
                            });
                        } catch (falsifierErr: unknown) {
                            if (falsifierErr instanceof LearningPromptExecutionError) {
                                executedRuns.push({ Role: 'Falsifier', PromptRun: falsifierErr.PromptRun });
                                if (falsifierErr.PromptRunID) {
                                    candidatePromptRunIds.push(falsifierErr.PromptRunID);
                                }
                                if (input.AbortSignal?.aborted) {
                                    AssertCanonOperationNotAborted(input.AbortSignal, 'CanonDreamingCycleService');
                                }
                                sampleHadFailureOrInterrupt = true;
                                partialFailureCount++;
                                proposalsFilteredOut++;
                                LogError(
                                    `CanonDreamingCycleService.Falsifier failed on candidate '${scopedProblemKey}': ${falsifierErr.message}`,
                                );
                                outcomes.push({
                                    Title: candidate.Title,
                                    ProblemKey: scopedProblemKey,
                                    Kept: false,
                                    FilterReason: 'Falsifier execution failed (isolated candidate failure).',
                                    TrustCeiling: trustVerdict,
                                    ProposalID: null,
                                    PromptRunIDs: candidatePromptRunIds,
                                });
                                const fMetrics = ComputeDreamingPromptRunMetrics([
                                    { Role: 'Falsifier', PromptRun: falsifierErr.PromptRun },
                                ]);
                                if (fMetrics.HasUnknownCost) {
                                    stoppedForUnknownCost = true;
                                    break;
                                }
                                if (ComputeDreamingPromptRunMetrics(executedRuns).TotalCostUSD >= effectiveCap) {
                                    stoppedAtCostCap = true;
                                    break;
                                }
                                continue;
                            }
                            if (falsifierErr instanceof CanonGovernanceError || input.AbortSignal?.aborted) {
                                throw falsifierErr;
                            }
                            sampleHadFailureOrInterrupt = true;
                            partialFailureCount++;
                            proposalsFilteredOut++;
                            stoppedForUnknownCost = true;
                            LogError(
                                `CanonDreamingCycleService.Falsifier failed with indeterminate cost on candidate '${scopedProblemKey}': ${falsifierErr instanceof Error ? falsifierErr.message : String(falsifierErr)}`,
                            );
                            outcomes.push({
                                Title: candidate.Title,
                                ProblemKey: scopedProblemKey,
                                Kept: false,
                                FilterReason: 'Falsifier execution failed (indeterminate cost — A2 fail-closed).',
                                TrustCeiling: trustVerdict,
                                ProposalID: null,
                                PromptRunIDs: candidatePromptRunIds,
                            });
                            break;
                        }
                        executedRuns.push({ Role: 'Falsifier', PromptRun: falsifierExec.PromptRun });
                        if (falsifierExec.PromptRunID) {
                            candidatePromptRunIds.push(falsifierExec.PromptRunID);
                        }

                        const falsifierMetrics = ComputeDreamingPromptRunMetrics([
                            { Role: 'Falsifier', PromptRun: falsifierExec.PromptRun },
                        ]);
                        if (falsifierMetrics.HasUnknownCost) {
                            stoppedForUnknownCost = true;
                            sampleHadFailureOrInterrupt = true;
                            break;
                        }

                        // Re-verify actual executed falsifier model differs from proposing model (D33).
                        const actualFalsifierModelId = falsifierMetrics.FalsifierModelID ?? falsifierExec.ModelID;
                        AssertDistinctLearningJudgeModel(
                            proposingModelId,
                            actualFalsifierModelId,
                            'CanonDreamingCycleService.Falsifier(post-run)',
                            true,
                        );

                        const parsedVerdict = ParseDreamingFalsifierVerdict(falsifierExec.Parsed);
                        if (parsedVerdict.Verdict === 'Rejected') {
                            proposalsFilteredOut++;
                            outcomes.push({
                                Title: candidate.Title,
                                ProblemKey: scopedProblemKey,
                                Kept: false,
                                FilterReason: `Falsifier rejected: ${parsedVerdict.Critique}`,
                                TrustCeiling: trustVerdict,
                                ProposalID: null,
                                PromptRunIDs: candidatePromptRunIds,
                            });
                            continue;
                        }
                        if (parsedVerdict.GateProbability === null) {
                            proposalsFilteredOut++;
                            outcomes.push({
                                Title: candidate.Title,
                                ProblemKey: scopedProblemKey,
                                Kept: false,
                                FilterReason: 'Falsifier returned missing or invalid GateProbability (fail-closed).',
                                TrustCeiling: trustVerdict,
                                ProposalID: null,
                                PromptRunIDs: candidatePromptRunIds,
                            });
                            continue;
                        }
                        if (parsedVerdict.GateProbability < minGateProb) {
                            proposalsFilteredOut++;
                            outcomes.push({
                                Title: candidate.Title,
                                ProblemKey: scopedProblemKey,
                                Kept: false,
                                FilterReason: `Gate probability ${parsedVerdict.GateProbability.toFixed(3)} below threshold ${minGateProb}`,
                                TrustCeiling: trustVerdict,
                                ProposalID: null,
                                PromptRunIDs: candidatePromptRunIds,
                            });
                            continue;
                        }

                        falsifierResult = {
                            Verdict: parsedVerdict.Verdict,
                            Critique: parsedVerdict.Critique,
                            GateProbability: parsedVerdict.GateProbability,
                            FalsifierPromptRunID: falsifierExec.PromptRunID,
                            FalsifierModelID: actualFalsifierModelId!,
                        };
                    }

                    // H7 / R2-M5: Recheck AbortSignal immediately BEFORE persisting proposal.
                    AssertCanonOperationNotAborted(input.AbortSignal, 'CanonDreamingCycleService');

                    let proposalId: string | null = null;
                    if (!input.DryRun) {
                        let recordedResult: Awaited<ReturnType<typeof PersistDreamingProposalToLedger>>;
                        try {
                            recordedResult = await PersistDreamingProposalToLedger({
                                Input: input,
                                Sample: sample,
                                Candidate: { ...candidate, ProblemKey: scopedProblemKey },
                                MergedSources: mergedSources,
                                TrustVerdict: trustVerdict,
                                ClaimHash: claimHash,
                                CycleID: cycleEntity?.ID ?? null,
                                ProposingModelID: synthMetrics.ProposingModelID ?? synthRun.ModelID,
                                SynthesizerPromptRunID: synthRun.PromptRunID,
                                FalsifierResult: falsifierResult,
                                CandidatePromptRunIDs: candidatePromptRunIds,
                                ContextUser: contextUser,
                                Provider: provider,
                            });
                        } catch (persistErr: unknown) {
                            if (persistErr instanceof CanonGovernanceError || input.AbortSignal?.aborted) {
                                throw persistErr;
                            }
                            sampleHadFailureOrInterrupt = true;
                            partialFailureCount++;
                            proposalsFilteredOut++;
                            LogError(
                                `CanonDreamingCycleService.persistDreamingProposal failed on candidate '${scopedProblemKey}': ${persistErr instanceof Error ? persistErr.message : String(persistErr)}`,
                            );
                            outcomes.push({
                                Title: candidate.Title,
                                ProblemKey: scopedProblemKey,
                                Kept: false,
                                FilterReason: 'Proposal persistence failed (isolated candidate failure).',
                                TrustCeiling: trustVerdict,
                                ProposalID: null,
                                PromptRunIDs: candidatePromptRunIds,
                            });
                            continue;
                        }
                        if (recordedResult.SkippedDuplicate || !recordedResult.ProposalID || !recordedResult.AuthoritativeTrustVerdict) {
                            const skipReason = recordedResult.SkippedDuplicate ? recordedResult.SkipReason : undefined;
                            proposalsFilteredOut++;
                            outcomes.push({
                                Title: candidate.Title,
                                ProblemKey: scopedProblemKey,
                                Kept: false,
                                FilterReason: skipReason ?? 'Skipped: duplicate or ineligible dreaming candidate.',
                                TrustCeiling: trustVerdict,
                                ProposalID: null,
                                PromptRunIDs: candidatePromptRunIds,
                            });
                            continue;
                        }
                        proposalId = recordedResult.ProposalID;
                        trustVerdict = recordedResult.AuthoritativeTrustVerdict;
                        if (recordedResult.IsAwaitingApproval) {
                            proposalsAwaitingApproval++;
                        }
                    }

                    proposalsGenerated++;
                    outcomes.push({
                        Title: candidate.Title,
                        ProblemKey: scopedProblemKey,
                        Kept: true,
                        TrustCeiling: trustVerdict,
                        ProposalID: proposalId,
                        PromptRunIDs: candidatePromptRunIds,
                    });
                }

                if (!sampleHadFailureOrInterrupt && !stoppedForUnknownCost) {
                    completedSampleHashes.push(HashDreamingSampleSignature(sample));
                }
                if (stoppedForUnknownCost) {
                    break;
                }
                const postSampleMetrics = ComputeDreamingPromptRunMetrics(executedRuns);
                if (postSampleMetrics.TotalCostUSD >= effectiveCap) {
                    stoppedAtCostCap = true;
                    break;
                }
            }

            const finalMetrics = ComputeDreamingPromptRunMetrics(executedRuns);
            const scanLimitSuffix = sampleScanLimitHit
                ? ` Stopped DB sample scan at ${CANON_CONTEXT_SETTING_KEYS.MaxDreamSampleScanRows} (${effectiveScanLimit}).`
                : '';

            const isCustomSamples = Boolean(input.Samples);
            const allWindowSamplesDone =
                !isCustomSamples &&
                !stoppedAtCostCap &&
                !stoppedForUnknownCost &&
                partialFailureCount === 0 &&
                !remainingEligibleUnscheduled &&
                completedSampleHashes.length === samples.length;
            // Opus R3-H1,H2 / Astra R3-H7,M1: Carry cumulative per-sample signatures forward across cycles
            // (surviving >25 cycles and newly added notes) and advance keyset cursor when current window finishes.
            const cumulativeSet = new Set<string>(sampledFromDb?.PriorCompletedSignatures ?? []);
            for (const sig of completedSampleHashes) {
                cumulativeSet.add(sig);
            }
            const persistedNoteCursor =
                allWindowSamplesDone && sampledFromDb?.NotesLimitHit ? sampledFromDb.NextNoteScanCursor : null;
            const persistedRunCursor =
                allWindowSamplesDone && sampledFromDb?.FailedRunsLimitHit ? sampledFromDb.NextRunScanCursor : null;
            const checkpointTag =
                contentFingerprint && sampledFromDb
                    ? FormatDreamingCheckpointTag({
                          ScopedUserTag: sampledFromDb.ScopedUserTag,
                          ContentFingerprint: contentFingerprint,
                          CompletedSignatures: Array.from(cumulativeSet),
                          NoteScanCursor: persistedNoteCursor,
                          RunScanCursor: persistedRunCursor,
                          AllWindowCompleted: allWindowSamplesDone && !sampleScanLimitHit,
                          Capped: stoppedAtCostCap,
                          Partial: partialFailureCount > 0 || remainingEligibleUnscheduled,
                      })
                    : isCustomSamples
                      ? ' [custom:1]'
                      : '';

            const totalFailureCycle = stoppedForUnknownCost || (samplesProcessed === 0 && partialFailureCount > 0);
            if (cycleEntity) {
                AssertCanonOperationNotAborted(input.AbortSignal, 'CanonDreamingCycleService');
                cycleEntity.Status = totalFailureCycle ? 'Failed' : 'Complete';
                cycleEntity.EndedAt = new Date();
                cycleEntity.ProposalsGenerated = proposalsGenerated;
                cycleEntity.TotalCostUSD = finalMetrics.TotalCostUSD;
                cycleEntity.AgentSummary =
                    (stoppedForUnknownCost
                        ? 'Stopped fail-closed: model returned unknown cost (A2).'
                        : totalFailureCycle
                          ? `Failed: all ${partialFailureCount} sample(s) failed during dreaming synthesis.`
                          : stoppedAtCostCap
                            ? `Stopped at MaxDreamCycleCostUSD cap ($${effectiveCap.toFixed(4)}).`
                            : `Completed ${samplesProcessed} sample(s), generated ${proposalsGenerated} proposal(s)${partialFailureCount > 0 ? ` (${partialFailureCount} isolated failure(s))` : ''}.`) +
                    scanLimitSuffix +
                    checkpointTag;
                if (!(await cycleEntity.Save())) {
                    const saveErr = cycleEntity.LatestResult?.CompleteMessage ?? 'unknown error';
                    LogError(
                        `CanonDreamingCycleService.RunCycle: failed saving completed cycle '${cycleEntity.ID}': ${saveErr}`,
                    );
                    throw new Error(`Failed saving completed dreaming cycle '${cycleEntity.ID}': ${saveErr}`);
                }
            }

            const capsHit: string[] = [];
            if (sampleScanLimitHit) {
                capsHit.push('maxDreamSampleScanRows');
            }
            if (stoppedAtCostCap) {
                capsHit.push('maxDreamCycleCostUSD');
            }

            return {
                Executed: true,
                LearningCycleID: cycleEntity?.ID ?? null,
                LearningCycleIDs: cycleEntity?.ID ? [cycleEntity.ID] : [],
                SamplesProcessed: samplesProcessed,
                ProposalsGenerated: proposalsGenerated,
                ProposalsAwaitingApproval: proposalsAwaitingApproval,
                ProposalsFilteredOut: proposalsFilteredOut,
                PartialFailureCount: partialFailureCount,
                TotalCostUSD: finalMetrics.TotalCostUSD,
                MaxCostUSD: effectiveCap,
                StoppedAtCostCap: stoppedAtCostCap,
                StoppedForUnknownCost: stoppedForUnknownCost,
                SampleScanLimitHit: sampleScanLimitHit,
                MaxSampleScanRows: effectiveScanLimit,
                CapsHit: capsHit,
                PromptRunIDs: finalMetrics.PromptRunIDs,
                Outcomes: outcomes,
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            const refId = crypto.randomBytes(4).toString('hex').toUpperCase();
            LogError(`[ref:${refId}] CanonDreamingCycleService.RunCycle failed: ${msg}`);
            const failureMetrics = ComputeDreamingPromptRunMetrics(executedRuns);
            if (cycleEntity) {
                cycleEntity.Status = 'Failed';
                cycleEntity.EndedAt = new Date();
                cycleEntity.TotalCostUSD = failureMetrics.TotalCostUSD;
                // Astra H8: Never persist raw exception details into durable AgentSummary.
                cycleEntity.AgentSummary = `Failed (ref: ${refId}).`;
                if (!(await cycleEntity.Save())) {
                    LogError(
                        `[ref:${refId}] CanonDreamingCycleService.RunCycle: failed saving failed cycle '${cycleEntity.ID}': ${cycleEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            }
            if (err instanceof CanonGovernanceError) {
                if (failureMetrics.TotalCostUSD > 0 && err.AccruedCostUSD === undefined) {
                    throw new CanonGovernanceError(
                        err.Code,
                        err.message,
                        err.SafeMessage,
                        failureMetrics.TotalCostUSD,
                    );
                }
                throw err;
            }
            if (err instanceof DreamingCycleExecutionError) {
                throw err;
            }
            if (executedRuns.length > 0) {
                throw new DreamingCycleExecutionError(msg, {
                    SpentCostUSD: failureMetrics.TotalCostUSD,
                    StoppedForUnknownCost: stoppedForUnknownCost || failureMetrics.HasUnknownCost,
                    PromptRunIDs: failureMetrics.PromptRunIDs,
                });
            }
            throw err;
        }
    }
}
