/**
 * @fileoverview Canon Dreaming Cycle Service (Wave 6 / Slice 6.3, MJ 6213 Phase 2 & D27;
 * Slice 2 managed-prompt execution, D33 separation, and prompt-run cost attribution).
 *
 * Implements offline dreaming cycles over distant note pairs, graph bridge walks, and failed-run
 * clusters with:
 * - **Off as shipped:** checks `canon.learning.dreamingEnabled` (`false` by default) via
 *   {@link ResolveCanonContextConfig} before doing any work.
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

import {
    LogError,
    RunView,
    ServerOperationScopeManager,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    ComputeCanonProposalClaimHash,
    GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
    HasRejectedProposalWithClaimHash,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
    type CanonProposalSourceInput,
    type MJAIAgentLearningCycleEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type ProposalJsonObject,
} from '@memberjunction/core-entities';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { CANON_CONTEXT_SETTING_KEYS, ResolveCanonContextConfig } from '../canon/CanonContextConfig';
import {
    EnforceMonotonicSourceTrustCeiling,
    type MonotonicTrustCeilingVerdict,
} from './CanonVerificationRouter';
import {
    AssertDistinctLearningJudgeModel,
    EscapeLearningPromptUntrustedText,
    ExecuteLearningManagedPrompt,
    ResolveLearningManagedPrompt,
    SelectDistinctLearningJudgeModelID,
    type LearningPromptRunSnapshot,
} from './CanonLearningPromptUtils';
import {
    BuildDistantNotePairs,
    BuildFailedRunClusters,
    CANON_DREAMING_FALSIFIER_PROMPT_NAME,
    CANON_DREAMING_SYNTHESIZER_PROMPT_NAME,
    ComputeDreamingPromptRunMetrics,
    DEFAULT_DREAMING_MAX_SAMPLES,
    NormalizeDreamingSynthesizerCandidates,
    ParseDreamingFalsifierVerdict,
    type DreamSynthesizedCandidate,
    type DreamingCandidateOutcome,
    type DreamingPromptRunMetrics,
    type DreamingProposalType,
    type DreamingSamplePair,
    type FailedRunRow,
    type NoteSampleRow,
    type RunDreamingCycleInput,
    type RunDreamingCycleResult,
} from './CanonDreamingCycleTypes';

export {
    BuildDistantNotePairs,
    BuildFailedRunClusters,
    CANON_DREAMING_FALSIFIER_PROMPT_NAME,
    CANON_DREAMING_SYNTHESIZER_PROMPT_NAME,
    ComputeDreamingPromptRunMetrics,
    type DreamSynthesizedCandidate,
    type DreamingCandidateOutcome,
    type DreamingPromptRunMetrics,
    type DreamingProposalType,
    type DreamingSamplePair,
    type RunDreamingCycleInput,
    type RunDreamingCycleResult,
};

const LEARNING_CYCLES_ENTITY = 'MJ: AI Agent Learning Cycles';
const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';
const AGENT_RUNS_ENTITY = 'MJ: AI Agent Runs';
const DEFAULT_MIN_GATE_PROBABILITY = 0.6; // Matches MEMORY_NOTE_MIN_PROBABILITY calibrated threshold

/**
 * Service orchestrating offline Dreaming learning cycles (Slice 6.3, off as shipped).
 */
export class CanonDreamingCycleService {
    public async RunCycle(
        input: RunDreamingCycleInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<RunDreamingCycleResult> {
        const config = await ResolveCanonContextConfig(contextUser, provider);
        const hostCap = config.MaxDreamCycleCostUSD;
        if (input.MaxCostUSD !== undefined) {
            if (typeof input.MaxCostUSD !== 'number' || !Number.isFinite(input.MaxCostUSD) || input.MaxCostUSD <= 0) {
                throw new Error(
                    `CanonDreamingCycleService: MaxCostUSD must be a finite positive number when specified (received ${String(input.MaxCostUSD)}).`,
                );
            }
        }
        const effectiveCap =
            typeof input.MaxCostUSD === 'number'
                ? Math.min(hostCap, input.MaxCostUSD)
                : hostCap;

        assertAuthorizedLearningUserScope(input.UserID, 'UserID', contextUser, 'CanonDreamingCycleService');
        assertAuthorizedLearningUserScope(
            input.RequestForUserID,
            'RequestForUserID',
            contextUser,
            'CanonDreamingCycleService',
        );

        const maxSamples = Math.max(1, Math.floor(input.MaxSamples ?? DEFAULT_DREAMING_MAX_SAMPLES));
        const effectiveScanLimit =
            typeof input.MaxSampleScanRows === 'number' &&
            Number.isFinite(input.MaxSampleScanRows) &&
            input.MaxSampleScanRows >= 1
                ? Math.min(config.MaxDreamSampleScanRows, Math.floor(input.MaxSampleScanRows))
                : config.MaxDreamSampleScanRows;

        if (!config.DreamingEnabled) {
            return {
                Executed: false,
                SkippedReason: 'Dreaming is disabled (canon.learning.dreamingEnabled = false).',
                LearningCycleID: null,
                SamplesProcessed: 0,
                ProposalsGenerated: 0,
                ProposalsFilteredOut: 0,
                TotalCostUSD: 0,
                MaxCostUSD: effectiveCap,
                StoppedAtCostCap: false,
                StoppedForUnknownCost: false,
                SampleScanLimitHit: false,
                MaxSampleScanRows: effectiveScanLimit,
                CapsHit: [],
                PromptRunIDs: [],
                Outcomes: [],
            };
        }

        const runFalsifier = input.SkipFalsifier !== true;
        if (runFalsifier && input.ProposerModelID?.trim() && input.FalsifierModelID?.trim()) {
            AssertDistinctLearningJudgeModel(
                input.ProposerModelID,
                input.FalsifierModelID,
                'CanonDreamingCycleService',
            );
        }

        const synthesizerPrompt = await ResolveLearningManagedPrompt(
            CANON_DREAMING_SYNTHESIZER_PROMPT_NAME,
            contextUser,
            provider,
            'CanonDreamingCycleService',
        );
        const falsifierPrompt = runFalsifier
            ? await ResolveLearningManagedPrompt(
                  CANON_DREAMING_FALSIFIER_PROMPT_NAME,
                  contextUser,
                  provider,
                  'CanonDreamingCycleService',
              )
            : null;

        const minGateProb = input.MinGateProbability ?? DEFAULT_MIN_GATE_PROBABILITY;
        const sampledFromDb = input.Samples
            ? null
            : await this.sampleFromDatabase(
                  input.AgentID,
                  maxSamples,
                  effectiveScanLimit,
                  input.UserID?.trim() || null,
                  contextUser,
                  provider,
              );
        const samples = input.Samples ? input.Samples.slice(0, maxSamples) : sampledFromDb!.Samples;
        const sampleScanLimitHit = Boolean(
            sampledFromDb && (sampledFromDb.NotesLimitHit || sampledFromDb.FailedRunsLimitHit),
        );

        let cycleEntity: MJAIAgentLearningCycleEntity | null = null;
        if (!input.DryRun) {
            cycleEntity = await this.createCycleRow(input, contextUser, provider);
        }

        const executedRuns: Array<{
            readonly Role: 'Synthesizer' | 'Falsifier';
            readonly PromptRun: LearningPromptRunSnapshot | undefined;
        }> = [];
        let samplesProcessed = 0;
        let proposalsGenerated = 0;
        let proposalsFilteredOut = 0;
        let stoppedAtCostCap = false;
        let stoppedForUnknownCost = false;
        const outcomes: DreamingCandidateOutcome[] = [];

        try {
            for (const sample of samples) {
                const preSampleMetrics = ComputeDreamingPromptRunMetrics(executedRuns);
                if (preSampleMetrics.TotalCostUSD >= effectiveCap) {
                    stoppedAtCostCap = true;
                    break;
                }

                const synthRun = await ExecuteLearningManagedPrompt<Record<string, unknown>>({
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
                    ContextLabel: 'CanonDreamingCycleService.Synthesize',
                });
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
                for (const candidate of candidates) {
                    const mergedSources: CanonProposalSourceInput[] = [
                        ...sample.Sources,
                        ...(candidate.Sources ?? []),
                    ];
                    let trustVerdict = EnforceMonotonicSourceTrustCeiling(
                        candidate.SourceTrustCeiling,
                        mergedSources,
                    );
                    const claimHash = await ComputeCanonProposalClaimHash(
                        candidate.ProposalType,
                        candidate.GraphID ?? null,
                        `${candidate.ProblemKey}|${candidate.Claim}`,
                    );

                    // ADV-5: Skip D68 previously rejected claims BEFORE spending falsifier budget.
                    if (!input.DryRun && (await HasRejectedProposalWithClaimHash(claimHash, contextUser, provider))) {
                        proposalsFilteredOut++;
                        outcomes.push({
                            Title: candidate.Title,
                            ProblemKey: candidate.ProblemKey,
                            Kept: false,
                            FilterReason: 'Skipped: D68 previously rejected claim hash.',
                            TrustCeiling: trustVerdict,
                            ProposalID: null,
                            PromptRunIDs: synthRun.PromptRunID ? [synthRun.PromptRunID] : [],
                        });
                        continue;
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

                        const falsifierExec = await ExecuteLearningManagedPrompt<Record<string, unknown>>({
                            Prompt: falsifierPrompt,
                            Data: {
                                SampleSummary: EscapeLearningPromptUntrustedText(sample.Summary),
                                CandidateJson: EscapeLearningPromptUntrustedText(
                                    JSON.stringify({
                                        proposalType: candidate.ProposalType,
                                        title: candidate.Title,
                                        claim: candidate.Claim,
                                        rationale: candidate.Rationale,
                                        problemKey: candidate.ProblemKey,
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
                            ContextLabel: 'CanonDreamingCycleService.Falsifier',
                        });
                        executedRuns.push({ Role: 'Falsifier', PromptRun: falsifierExec.PromptRun });
                        if (falsifierExec.PromptRunID) {
                            candidatePromptRunIds.push(falsifierExec.PromptRunID);
                        }

                        const falsifierMetrics = ComputeDreamingPromptRunMetrics([
                            { Role: 'Falsifier', PromptRun: falsifierExec.PromptRun },
                        ]);
                        if (falsifierMetrics.HasUnknownCost) {
                            stoppedForUnknownCost = true;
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
                                ProblemKey: candidate.ProblemKey,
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
                                ProblemKey: candidate.ProblemKey,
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
                                ProblemKey: candidate.ProblemKey,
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

                    let proposalId: string | null = null;
                    if (!input.DryRun) {
                        const recordedResult = await this.persistDreamingProposal({
                            Input: input,
                            Sample: sample,
                            Candidate: candidate,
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
                        if (recordedResult.SkippedDuplicate || !recordedResult.ProposalID || !recordedResult.AuthoritativeTrustVerdict) {
                            proposalsFilteredOut++;
                            outcomes.push({
                                Title: candidate.Title,
                                ProblemKey: candidate.ProblemKey,
                                Kept: false,
                                FilterReason: 'Skipped: D68 previously rejected claim hash.',
                                TrustCeiling: trustVerdict,
                                ProposalID: null,
                                PromptRunIDs: candidatePromptRunIds,
                            });
                            continue;
                        }
                        proposalId = recordedResult.ProposalID;
                        trustVerdict = recordedResult.AuthoritativeTrustVerdict;
                    }

                    proposalsGenerated++;
                    outcomes.push({
                        Title: candidate.Title,
                        ProblemKey: candidate.ProblemKey,
                        Kept: true,
                        TrustCeiling: trustVerdict,
                        ProposalID: proposalId,
                        PromptRunIDs: candidatePromptRunIds,
                    });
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

            if (cycleEntity) {
                cycleEntity.Status = stoppedForUnknownCost ? 'Failed' : 'Complete';
                cycleEntity.EndedAt = new Date();
                cycleEntity.ProposalsGenerated = proposalsGenerated;
                cycleEntity.TotalCostUSD = finalMetrics.TotalCostUSD;
                cycleEntity.AgentSummary =
                    (stoppedForUnknownCost
                        ? 'Stopped fail-closed: model returned unknown cost (A2).'
                        : stoppedAtCostCap
                          ? `Stopped at MaxDreamCycleCostUSD cap ($${effectiveCap.toFixed(4)}).`
                          : `Completed ${samplesProcessed} sample(s), generated ${proposalsGenerated} proposal(s).`) +
                    scanLimitSuffix;
                if (!(await cycleEntity.Save())) {
                    LogError(
                        `CanonDreamingCycleService.RunCycle: failed saving completed cycle '${cycleEntity.ID}': ${cycleEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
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
                SamplesProcessed: samplesProcessed,
                ProposalsGenerated: proposalsGenerated,
                ProposalsFilteredOut: proposalsFilteredOut,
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
            LogError(`CanonDreamingCycleService.RunCycle failed: ${msg}`);
            if (cycleEntity) {
                const failureMetrics = ComputeDreamingPromptRunMetrics(executedRuns);
                cycleEntity.Status = 'Failed';
                cycleEntity.EndedAt = new Date();
                cycleEntity.TotalCostUSD = failureMetrics.TotalCostUSD;
                cycleEntity.AgentSummary = `Failed: ${msg}`;
                if (!(await cycleEntity.Save())) {
                    LogError(
                        `CanonDreamingCycleService.RunCycle: failed saving failed cycle '${cycleEntity.ID}': ${cycleEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            }
            throw err;
        }
    }

    private async createCycleRow(
        input: RunDreamingCycleInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJAIAgentLearningCycleEntity> {
        const cycleEntity = await provider.GetEntityObject<MJAIAgentLearningCycleEntity>(
            LEARNING_CYCLES_ENTITY,
            contextUser,
        );
        cycleEntity.NewRecord();
        cycleEntity.AgentID = input.AgentID;
        cycleEntity.CompanyID = input.CompanyID ?? null;
        cycleEntity.ExecutedByAgentRunID = input.ExecutedByAgentRunID ?? null;
        cycleEntity.CycleType = 'Dreaming';
        cycleEntity.Status = 'In-Progress';
        cycleEntity.StartedAt = new Date();
        cycleEntity.ProposalsGenerated = 0;
        cycleEntity.ProposalsVerified = 0;
        cycleEntity.ProposalsApplied = 0;
        cycleEntity.TotalCostUSD = 0;
        if (!(await cycleEntity.Save())) {
            throw new Error(
                `Failed creating Dreaming learning cycle row: ${cycleEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        return cycleEntity;
    }

    private async persistDreamingProposal(params: {
        readonly Input: RunDreamingCycleInput;
        readonly Sample: DreamingSamplePair;
        readonly Candidate: DreamSynthesizedCandidate;
        readonly MergedSources: readonly CanonProposalSourceInput[];
        readonly TrustVerdict: MonotonicTrustCeilingVerdict;
        readonly ClaimHash: string;
        readonly CycleID: string | null;
        readonly ProposingModelID: string | null;
        readonly SynthesizerPromptRunID: string | null;
        readonly FalsifierResult: {
            readonly Verdict: NonNullable<MJAIAgentLearningCycleProposalEntity['FalsifierVerdict']>;
            readonly Critique: string;
            readonly GateProbability: number;
            readonly FalsifierPromptRunID: string | null;
            readonly FalsifierModelID: string;
        } | null;
        readonly CandidatePromptRunIDs: readonly string[];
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
        const generatorMetadata: ProposalJsonObject = {
            service: 'CanonDreamingCycleService',
            promptRunIds: [...params.CandidatePromptRunIDs],
            synthesizerPromptRunId: params.SynthesizerPromptRunID,
            falsifierPromptRunId: params.FalsifierResult?.FalsifierPromptRunID ?? null,
            falsifierModelId: params.FalsifierResult?.FalsifierModelID ?? null,
        };

        let recorded: Awaited<ReturnType<typeof RecordCanonProposal>>;
        try {
            recorded = await RecordCanonProposal(
                {
                    ProposalType: params.Candidate.ProposalType,
                    SamplerStrategy: params.Sample.SamplerStrategy,
                    Title: params.Candidate.Title,
                    Claim: params.Candidate.Claim,
                    Rationale: params.Candidate.Rationale,
                    ProblemKey: params.Candidate.ProblemKey,
                    TestablePrediction: params.Candidate.TestablePrediction ?? null,
                    ClaimHash: params.ClaimHash,
                    LearningCycleID: params.CycleID,
                    TargetAgentID: params.Input.AgentID,
                    CompanyID: params.Input.CompanyID ?? null,
                    GraphID: params.Candidate.GraphID ?? null,
                    AppliedNoteID: params.Candidate.AppliedNoteID ?? null,
                    AppliedGraphConceptID: params.Candidate.AppliedGraphConceptID ?? null,
                    AppliedGraphEdgeID: params.Candidate.AppliedGraphEdgeID ?? null,
                    ProposingModelID: params.ProposingModelID,
                    GeneratorMetadata: generatorMetadata,
                    SourceTrustCeiling: params.TrustVerdict.EffectiveCeiling,
                    ProposedPayload: {
                        ...params.Candidate.ProposedPayload,
                        promptRunIds: [...params.CandidatePromptRunIDs],
                    },
                    Sources: params.MergedSources,
                    ReviewRequest: {
                        RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                        RequestText: `Review Dreaming proposal '${params.Candidate.Title}'.`,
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

        if (params.FalsifierResult) {
            recorded.Proposal.FalsifierVerdict = params.FalsifierResult.Verdict;
            recorded.Proposal.FalsifierCritique = params.FalsifierResult.Critique;
            recorded.Proposal.GateProbability = params.FalsifierResult.GateProbability;
            const stamped = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                    userId: params.ContextUser.ID,
                    targetRecordId: recorded.ProposalID,
                },
                () => recorded.Proposal.Save(),
            );
            if (!stamped) {
                throw new Error(
                    `Failed stamping falsifier verdict on Dreaming proposal '${recorded.ProposalID}': ${recorded.Proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        }

        const authoritativeTrust = EnforceMonotonicSourceTrustCeiling(
            recorded.Proposal.SourceTrustCeiling,
            [{ TrustTier: recorded.Proposal.SourceTrustCeiling }],
        );
        return {
            SkippedDuplicate: false,
            ProposalID: recorded.ProposalID,
            AuthoritativeTrustVerdict: authoritativeTrust,
        };
    }

    private async sampleFromDatabase(
        agentId: string,
        maxSamples: number,
        maxScanRows: number,
        scopedUserId: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{
        readonly Samples: DreamingSamplePair[];
        readonly NotesLimitHit: boolean;
        readonly FailedRunsLimitHit: boolean;
    }> {
        const rv = RunView.FromMetadataProvider(provider);
        const half = Math.max(1, Math.ceil(maxSamples / 2));
        // ADV-12: Sample shared org/agent notes (UserID IS NULL) by default, or one explicit user's scope,
        // so private notes from distinct users are never mixed into a shared proposal.
        const normalizedScopedUserId = scopedUserId?.trim() || null;
        const userScopeClause = normalizedScopedUserId
            ? ` AND ([UserID] = '${EscapeSQLString(normalizedScopedUserId)}' OR [UserID] IS NULL)`
            : ` AND [UserID] IS NULL`;

        const [notesRes, runsRes] = await Promise.all([
            rv.RunView<NoteSampleRow>(
                {
                    EntityName: AGENT_NOTES_ENTITY,
                    Fields: ['ID', 'Type', 'Note', 'Status', 'SourceConversationID'],
                    ExtraFilter: `[AgentID] = '${EscapeSQLString(agentId)}' AND [Status] IN ('Active', 'Provisional')${userScopeClause}`,
                    MaxRows: maxScanRows + 1,
                    ResultType: 'simple',
                },
                contextUser,
            ),
            rv.RunView<FailedRunRow>(
                {
                    EntityName: AGENT_RUNS_ENTITY,
                    Fields: ['ID', 'ErrorMessage', 'Status'],
                    ExtraFilter: `[AgentID] = '${EscapeSQLString(agentId)}' AND [Status] = 'Failed'`,
                    MaxRows: maxScanRows + 1,
                    ResultType: 'simple',
                },
                contextUser,
            ),
        ]);

        if (!notesRes.Success) {
            throw new Error(
                `CanonDreamingCycleService: failed loading ${AGENT_NOTES_ENTITY}: ${notesRes.ErrorMessage ?? 'unknown error'}`,
            );
        }
        if (!runsRes.Success) {
            throw new Error(
                `CanonDreamingCycleService: failed loading ${AGENT_RUNS_ENTITY}: ${runsRes.ErrorMessage ?? 'unknown error'}`,
            );
        }

        const rawNotes = notesRes.Results ?? [];
        const notesLimitHit =
            rawNotes.length > maxScanRows ||
            (typeof notesRes.TotalRowCount === 'number' && notesRes.TotalRowCount > maxScanRows);
        const boundedNotes = rawNotes.slice(0, maxScanRows);

        const rawRuns = runsRes.Results ?? [];
        const failedRunsLimitHit =
            rawRuns.length > maxScanRows ||
            (typeof runsRes.TotalRowCount === 'number' && runsRes.TotalRowCount > maxScanRows);
        const boundedRuns = rawRuns.slice(0, maxScanRows);

        const notePairs = BuildDistantNotePairs(boundedNotes, half);
        const failedClusters = BuildFailedRunClusters(boundedRuns, maxSamples - notePairs.length);
        return {
            Samples: [...notePairs, ...failedClusters].slice(0, maxSamples),
            NotesLimitHit: notesLimitHit,
            FailedRunsLimitHit: failedRunsLimitHit,
        };
    }
}

function isOwnerOrSystemAdmin(user: UserInfo): boolean {
    if (user.Type?.trim().toLowerCase() === 'owner') {
        return true;
    }
    return (user.UserRoles ?? []).some((r) => {
        const roleName = (r.Role ?? '').trim().toLowerCase();
        return roleName === 'administrator' || roleName === 'system administrator';
    });
}

function assertAuthorizedLearningUserScope(
    targetUserId: string | null | undefined,
    fieldName: 'UserID' | 'RequestForUserID',
    contextUser: UserInfo,
    contextLabel: string,
): void {
    const trimmed = targetUserId?.trim() ?? '';
    if (trimmed.length === 0) {
        return;
    }
    if (!UUIDsEqual(trimmed, contextUser.ID) && !isOwnerOrSystemAdmin(contextUser)) {
        throw new Error(
            `${contextLabel}: access denied — caller '${contextUser.Name || contextUser.ID}' cannot specify cross-user ${fieldName} '${trimmed}' without Owner or Administrator privileges.`,
        );
    }
}
