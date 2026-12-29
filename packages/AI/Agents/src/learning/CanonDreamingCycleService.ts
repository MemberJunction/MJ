/**
 * @fileoverview Canon Dreaming Cycle Service (Wave 6 / Slice 6.3, MJ 6213 Phase 2 & D27).
 * Smart-ON offline dreaming over distant note pairs with `$0` no-op guards, D33 proposer/falsifier
 * separation, A2 unknown-cost fail-closed, hard USD ceiling, and monotonic trust ceilings.
 *
 * @module @memberjunction/ai-agents
 */

import crypto from 'node:crypto';
import { LogError, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    BuildCanonProposalClaimHashScope, CanonicalizeCanonProposalProblemKey, ComputeCanonProposalClaimHash,
    HasOpenProposalWithClaimHash, HasProposalLedgerEntity, HasRejectedProposalWithClaimHash,
    type CanonProposalSourceInput, type MJAIAgentLearningCycleEntity, type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { NormalizeUUID } from '@memberjunction/global';
import { CANON_CONTEXT_SETTING_KEYS, ResolveCanonContextConfig } from '../canon/CanonContextConfig';
import { AssertCanonOperationNotAborted, CanonGovernanceError } from '../canon/CanonGovernanceError';
import { EnforceMonotonicSourceTrustCeiling } from './CanonVerificationRouter';
import {
    AssertDistinctLearningJudgeModel, EnsureProviderScopedAICatalog, EscapeLearningPromptUntrustedText,
    ExecuteLearningManagedPrompt, FindLearningManagedPrompt, HasSufficientDistinctLearningModels,
    LearningPromptExecutionError, RunInProviderCatalogExecutionScope, SelectDistinctLearningJudgeModelSelection,
    type LearningPromptRunSnapshot,
} from './CanonLearningPromptUtils';
import { AcquireDreamingScopeLease, ValidateDreamingNoteEvidenceScope, type DreamingScopeLeaseHandle } from './CanonDreamingScopeAndLease';
import { BuildDreamingPartialFailureTag, MAX_DREAMING_SAMPLE_ATTEMPTS } from './CanonDreamingD61Screener';
import {
    CheckDreamingCandidateD61Eligibility, CreateDreamingCycleRow, MAX_DREAMING_PAGE_SCAN_ROWS,
    PersistDreamingProposalToLedger, SampleDreamingCandidatesFromDatabase,
} from './CanonDreamingCycleHelpers';
import {
    AssertAuthorizedDreamingUserScope, BuildDistantNotePairs, BuildFailedRunClusters, BuildSkippedDreamingCycleResult,
    CANON_DREAMING_FALSIFIER_PROMPT_NAME, CANON_DREAMING_SYNTHESIZER_PROMPT_NAME, ComputeDreamingPromptRunMetrics,
    ComputeDreamingSampleFingerprint, ComputeDreamingUserScopeTag, DEFAULT_DREAMING_MAX_SAMPLES,
    DreamingCycleExecutionError, FormatDreamingCheckpointTag, HashDreamingSampleSignature,
    NormalizeDreamingSynthesizerCandidates, ParseDreamingFalsifierVerdict, type CanonDreamingSkippedCode,
    type DreamSynthesizedCandidate, type DreamingCandidateOutcome, type DreamingPromptRunMetrics,
    type DreamingProposalType, type DreamingSamplePair, type RunDreamingCycleInput, type RunDreamingCycleResult,
} from './CanonDreamingCycleTypes';

export { SampleDreamingCandidatesFromDatabase } from './CanonDreamingCycleHelpers';
export {
    BuildDistantNotePairs, BuildFailedRunClusters, CANON_DREAMING_FALSIFIER_PROMPT_NAME,
    CANON_DREAMING_SYNTHESIZER_PROMPT_NAME, ComputeDreamingPromptRunMetrics, ComputeDreamingSampleFingerprint,
    DreamingCycleExecutionError, type CanonDreamingSkippedCode, type DreamSynthesizedCandidate,
    type DreamingCandidateOutcome, type DreamingPromptRunMetrics, type DreamingProposalType,
    type DreamingSamplePair, type RunDreamingCycleInput, type RunDreamingCycleResult,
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
        // Astra R7-L3: Centralize MAX_DREAMING_PAGE_SCAN_ROWS clamp so reported MaxSampleScanRows matches actual DB scan page size.
        const requestedScanLimit =
            input.MaxSampleScanRows !== undefined
                ? Math.min(config.MaxDreamSampleScanRows, input.MaxSampleScanRows)
                : config.MaxDreamSampleScanRows;
        const effectiveScanLimit = Math.max(1, Math.min(requestedScanLimit, MAX_DREAMING_PAGE_SCAN_ROWS));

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

        // Astra R5-H3: Ensure provider-isolated AI catalog is populated before model readiness checks.
        await EnsureProviderScopedAICatalog(provider, contextUser);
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
            Provider: provider,
            ContextUser: contextUser,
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
        const cycleStartedAt = new Date();
        // Astra R11-M8: Serialize automatic dreaming per (Database, Agent, Company, User) from
        // checkpoint selection through checkpoint persistence regardless of GraphName partitioning.
        const scopedUserTagForLease = ComputeDreamingUserScopeTag(input.UserID?.trim() || null);
        const lease: DreamingScopeLeaseHandle = !input.Samples && !input.DryRun
            ? await AcquireDreamingScopeLease({
                  AgentID: input.AgentID, CompanyID: input.CompanyID ?? null, UserID: input.UserID?.trim() || null,
                  ExecutedByAgentRunID: input.ExecutedByAgentRunID ?? null,
                  ScopedUserTag: scopedUserTagForLease, ContextUser: contextUser, Provider: provider,
              })
            : { Acquired: true, ClaimCycleEntity: null, MarkPromoted: () => undefined, Release: async () => undefined };
        if (!lease.Acquired) {
            return BuildSkippedDreamingCycleResult(
                lease.InfrastructureError ? 'INFRASTRUCTURE_ERROR' : 'NO_NEW_ACTIVITY',
                (lease.InfrastructureError && lease.FailureReason) || 'Overlapping automatic dreaming cycle already active for this (Agent, Company, User) scope ($0 no-op).',
                effectiveCap, effectiveScanLimit, false,
            );
        }
        try {
        return await RunInProviderCatalogExecutionScope(async () => {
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
            sampledFromDb &&
                (sampledFromDb.NotesLimitHit || sampledFromDb.FailedRunsLimitHit || sampledFromDb.MutationsLimitHit),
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
        let samples = input.Samples ? input.Samples.slice(0, maxSamples) : sampledFromDb!.Samples;
        // Astra R5-H6: Refuse synthesis cleanly at $0 when proposal-ledger metadata is absent
        // (no production-accessible bypass!), and ALWAYS pre-screen explicit samples for D61
        // regardless of SkipFalsifier.
        if (!HasProposalLedgerEntity(provider)) {
            return BuildSkippedDreamingCycleResult(
                'NO_ELIGIBLE_SAMPLES',
                "Proposal ledger entity metadata ('MJ: AI Agent Learning Cycle Proposals') is unavailable ($0 fail-closed).",
                effectiveCap,
                effectiveScanLimit,
                sampleScanLimitHit,
            );
        }
        let hadTransientScopeFailure = false;
        let transientScopeFailureReason = '';
        if (samples.length > 0) {
            const eligibleSamples: typeof samples = [];
            for (const s of samples) {
                AssertCanonOperationNotAborted(input.AbortSignal, 'CanonDreamingCycleService');
                const scopeCheck = await ValidateDreamingNoteEvidenceScope({
                    Sources: s.Sources, TargetAgentID: input.AgentID, TargetCompanyID: input.CompanyID ?? null,
                    TargetUserID: input.UserID?.trim() || null, ContextUser: contextUser, Provider: provider,
                });
                if (!scopeCheck.Eligible) {
                    if (scopeCheck.TransientReadFailure) {
                        hadTransientScopeFailure = true;
                        transientScopeFailureReason = scopeCheck.Reason;
                    }
                    continue;
                }
                if (input.Samples) {
                    const check = await CheckDreamingCandidateD61Eligibility({
                        Candidate: { ProposalType: 'Create Note', ProposedPayload: {} },
                        Sources: s.Sources, ContextUser: contextUser, Provider: provider,
                    });
                    if (!check.Eligible) continue;
                }
                eligibleSamples.push(s);
            }
            samples = eligibleSamples;
        }
        if (samples.length === 0) {
            if (hadTransientScopeFailure) {
                return BuildSkippedDreamingCycleResult('INFRASTRUCTURE_ERROR', transientScopeFailureReason || 'Transient note scope-read failure prevented dreaming eligibility verification; cursor preserved.', effectiveCap, effectiveScanLimit, sampleScanLimitHit);
            }
            if (sampledFromDb?.WatermarkAdvanced && !input.DryRun) {
                AssertCanonOperationNotAborted(input.AbortSignal, 'CanonDreamingCycleService');
                if (lease.ClaimCycleEntity && input.ExecutedByAgentRunID && !lease.ClaimCycleEntity.ExecutedByAgentRunID) {
                    lease.ClaimCycleEntity.ExecutedByAgentRunID = input.ExecutedByAgentRunID;
                }
                const cpCycle =
                    lease.ClaimCycleEntity ??
                    (await CreateDreamingCycleRow({ Input: input, StartedAt: cycleStartedAt, ContextUser: contextUser, Provider: provider }));
                const cpTag = FormatDreamingCheckpointTag({
                    ScopedUserTag: sampledFromDb.ScopedUserTag, ContentFingerprint: sampledFromDb.ContentFingerprint,
                    CompletedSignatures: sampledFromDb.PriorCompletedSignatures, NoteScanCursor: sampledFromDb.NextNoteScanCursor,
                    RunScanCursor: sampledFromDb.NextRunScanCursor, MutationScanCursor: sampledFromDb.NextMutationScanCursor,
                    CompletedNoteWatermark: sampledFromDb.PriorCompletedNoteWatermark, CompletedRunWatermark: sampledFromDb.PriorCompletedRunWatermark,
                    CompletedMutationWatermark: sampledFromDb.PriorCompletedMutationWatermark,
                    MutationPassStartIso: sampledFromDb.IsMutationPass && sampledFromDb.MutationsLimitHit ? sampledFromDb.MutationPassStartIso : null,
                    NoteContentHashes: sampledFromDb.NoteContentHashes, AllWindowCompleted: !sampleScanLimitHit && !sampledFromDb.MutationsLimitHit,
                    Capped: false, Partial: sampleScanLimitHit || sampledFromDb.MutationsLimitHit,
                });
                cpCycle.Status = 'Complete';
                cpCycle.EndedAt = new Date();
                cpCycle.ProposalsGenerated = 0;
                cpCycle.TotalCostUSD = 0;
                cpCycle.AgentSummary = `Advanced dreaming scan watermark past D61-ineligible window ($0 no-op).${cpTag}`;
                AssertCanonOperationNotAborted(input.AbortSignal, 'CanonDreamingCycleService');
                if (await cpCycle.Save()) {
                    if (lease.ClaimCycleEntity) lease.MarkPromoted?.();
                } else {
                    // Opus R16-L1: Failed watermark save must restore claim status so lease.Release()
                    // cleans up the DB claim row instead of leaving it In-Progress for 55 minutes,
                    // and surface InfrastructureError instead of a false $0 skip.
                    if (lease.ClaimCycleEntity && cpCycle === lease.ClaimCycleEntity) {
                        cpCycle.Status = 'In-Progress';
                    }
                    const saveErr = cpCycle.LatestResult?.CompleteMessage ?? 'unknown error';
                    LogError(`CanonDreamingCycleService.RunCycle: failed saving $0 watermark checkpoint '${cpCycle.ID}': ${saveErr}`);
                    return {
                        ...BuildSkippedDreamingCycleResult(
                            'INFRASTRUCTURE_ERROR',
                            `Failed saving dreaming scan watermark checkpoint: ${saveErr}`,
                            effectiveCap,
                            effectiveScanLimit,
                            sampleScanLimitHit,
                        ),
                        InfrastructureError: true,
                    };
                }
            }
            return BuildSkippedDreamingCycleResult('NO_ELIGIBLE_SAMPLES', 'No D61-eligible agent notes or failed runs to sample ($0 no-op).', effectiveCap, effectiveScanLimit, sampleScanLimitHit);
        }
        // Astra M4: Recheck cancellation after DB sampling BEFORE creating a new cycle row!
        AssertCanonOperationNotAborted(input.AbortSignal, 'CanonDreamingCycleService');

        const remainingEligibleUnscheduled = Boolean(
            sampledFromDb && sampledFromDb.RemainingUnprocessedCount > samples.length,
        );
        const contentFingerprint = sampledFromDb?.ContentFingerprint ?? null;

        let cycleEntity: MJAIAgentLearningCycleEntity | null = null;
        if (!input.DryRun) {
            if (lease.ClaimCycleEntity) {
                lease.MarkPromoted?.();
                if (input.ExecutedByAgentRunID && !lease.ClaimCycleEntity.ExecutedByAgentRunID) {
                    lease.ClaimCycleEntity.ExecutedByAgentRunID = input.ExecutedByAgentRunID;
                }
            }
            cycleEntity =
                lease.ClaimCycleEntity ??
                (await CreateDreamingCycleRow({
                    Input: input,
                    StartedAt: cycleStartedAt,
                    ContextUser: contextUser,
                    Provider: provider,
                }));
        }

        const executedRuns: Array<{
            readonly Role: 'Synthesizer' | 'Falsifier';
            readonly PromptRun: LearningPromptRunSnapshot | undefined;
        }> = [];
        const completedSampleHashes: string[] = [];
        const failedSampleAttempts = new Map<string, number>(sampledFromDb?.PriorFailedSampleAttempts ?? []);
        const recordSampleFailureAttempt = (sampleSig: string): void => {
            const nextCount = (failedSampleAttempts.get(sampleSig) ?? 0) + 1;
            failedSampleAttempts.set(sampleSig, nextCount);
            if (nextCount >= MAX_DREAMING_SAMPLE_ATTEMPTS) {
                completedSampleHashes.push(sampleSig);
            }
        };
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
                        const failedMetrics = ComputeDreamingPromptRunMetrics([{ Role: 'Synthesizer', PromptRun: sampleErr.PromptRun }]);
                        if (failedMetrics.HasUnknownCost || sampleErr.HasUnknownCost) {
                            stoppedForUnknownCost = true;
                        }
                        if (input.AbortSignal?.aborted) {
                            AssertCanonOperationNotAborted(input.AbortSignal, 'CanonDreamingCycleService');
                        }
                        partialFailureCount++;
                        recordSampleFailureAttempt(HashDreamingSampleSignature(sample));
                        LogError(`CanonDreamingCycleService.Synthesize failed on sample '${sample.Key}': ${sampleErr.message}`);
                        if (failedMetrics.HasUnknownCost || sampleErr.HasUnknownCost) { break; }
                        if (ComputeDreamingPromptRunMetrics(executedRuns).TotalCostUSD >= effectiveCap) { stoppedAtCostCap = true; break; }
                        continue;
                    }
                    if (sampleErr instanceof CanonGovernanceError || input.AbortSignal?.aborted) {
                        throw sampleErr;
                    }
                    // Astra R3-H3 / Opus R8-M2: Non-typed exception during paid prompt call has indeterminate billing -> A2 stop & count attempt.
                    partialFailureCount++;
                    recordSampleFailureAttempt(HashDreamingSampleSignature(sample));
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
                    // Astra R9-M3: Executed response with unusable cost counts once toward quarantine cap.
                    recordSampleFailureAttempt(HashDreamingSampleSignature(sample));
                    stoppedForUnknownCost = true;
                    break;
                }

                const candidates = NormalizeDreamingSynthesizerCandidates(synthRun.Parsed, sample.Key);
                let sampleFailed = false;
                let sampleInterrupted = false;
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
                    // Astra R5-M9: Canonicalize ProblemKey ONCE using the exact ledger clamp (200 chars)
                    // BEFORE duplicate checks, paid falsification, and ledger persistence so pre-check
                    // identity and persisted ClaimHash can never diverge on long keys!
                    const scopedProblemKey = CanonicalizeCanonProposalProblemKey(
                        normalizedUserScope
                            ? `user:${normalizedUserScope}:${candidate.ProblemKey}`
                            : candidate.ProblemKey,
                    );
                    const usersEntityId = normalizedUserScope ? (provider.EntityByName?.('MJ: Users')?.ID ?? null) : null;
                    const claimHashScope = BuildCanonProposalClaimHashScope({
                        GraphID: null,
                        TargetAgentID: input.AgentID,
                        CompanyID: input.CompanyID ?? null,
                        PrimaryScopeEntityID: usersEntityId,
                        PrimaryScopeRecordID: normalizedUserScope || null,
                    });
                    const claimHash = await ComputeCanonProposalClaimHash(
                        candidate.ProposalType,
                        null,
                        `${scopedProblemKey}|${candidate.Claim}`,
                        claimHashScope,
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
                            sampleInterrupted = true;
                            break;
                        }

                        const proposingModelId = synthMetrics.ProposingModelID ?? synthRun.ModelID;
                        const selectionRunner = input.PromptRunnerFactory
                            ? input.PromptRunnerFactory()
                            : new AIPromptRunner();
                        const falsifierSel = SelectDistinctLearningJudgeModelSelection(
                            falsifierPrompt, proposingModelId, input.FalsifierModelID, selectionRunner,
                            'CanonDreamingCycleService.Falsifier', input.AIConfigurationID ?? null, true, provider, contextUser,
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
                                ModelID: falsifierSel.ModelID,
                                VendorID: falsifierSel.VendorID,
                                ConfigurationID: input.AIConfigurationID ?? null,
                                RunnerFactory: input.PromptRunnerFactory,
                                AbortSignal: input.AbortSignal,
                                ContextLabel: 'CanonDreamingCycleService.Falsifier',
                            });
                        } catch (falsifierErr: unknown) {
                            if (falsifierErr instanceof LearningPromptExecutionError) {
                                executedRuns.push({ Role: 'Falsifier', PromptRun: falsifierErr.PromptRun });
                                if (falsifierErr.PromptRunID) { candidatePromptRunIds.push(falsifierErr.PromptRunID); }
                                const fMetrics = ComputeDreamingPromptRunMetrics([{ Role: 'Falsifier', PromptRun: falsifierErr.PromptRun }]);
                                if (fMetrics.HasUnknownCost || falsifierErr.HasUnknownCost) { stoppedForUnknownCost = true; }
                                if (input.AbortSignal?.aborted) {
                                    AssertCanonOperationNotAborted(input.AbortSignal, 'CanonDreamingCycleService');
                                }
                                sampleFailed = true;
                                partialFailureCount++;
                                proposalsFilteredOut++;
                                LogError(`CanonDreamingCycleService.Falsifier failed on candidate '${scopedProblemKey}': ${falsifierErr.message}`);
                                outcomes.push({ Title: candidate.Title, ProblemKey: scopedProblemKey, Kept: false, FilterReason: 'Falsifier execution failed (isolated candidate failure).', TrustCeiling: trustVerdict, ProposalID: null, PromptRunIDs: candidatePromptRunIds });
                                if (fMetrics.HasUnknownCost || falsifierErr.HasUnknownCost) { break; }
                                if (ComputeDreamingPromptRunMetrics(executedRuns).TotalCostUSD >= effectiveCap) { stoppedAtCostCap = true; break; }
                                continue;
                            }
                            if (falsifierErr instanceof CanonGovernanceError || input.AbortSignal?.aborted) {
                                throw falsifierErr;
                            }
                            sampleFailed = true;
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
                            // Astra R9-M3: Executed falsifier response with unusable cost counts once toward quarantine cap.
                            stoppedForUnknownCost = true;
                            sampleFailed = true;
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
                            sampleFailed = true;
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

                const sampleSig = HashDreamingSampleSignature(sample);
                // Opus R8-M2 / Astra R8-M5: Count real execution failures (even with unknown cost) toward
                // the 3-attempt quarantine cap, while NEVER penalizing clean budget-cap deferrals!
                if (!sampleFailed && !sampleInterrupted && !stoppedForUnknownCost) {
                    completedSampleHashes.push(sampleSig);
                    failedSampleAttempts.delete(sampleSig);
                } else if (sampleFailed) {
                    recordSampleFailureAttempt(sampleSig);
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
                !remainingEligibleUnscheduled &&
                completedSampleHashes.length === samples.length;
            const cumulativeSet = new Set<string>(sampledFromDb?.PriorCompletedSignatures ?? []);
            for (const sig of completedSampleHashes) cumulativeSet.add(sig);
            const isMut = Boolean(sampledFromDb?.IsMutationPass);
            const adv = Boolean(allWindowSamplesDone && sampledFromDb && (isMut ? sampledFromDb.MutationsLimitHit : sampledFromDb.NotesLimitHit || sampledFromDb.FailedRunsLimitHit));
            const persistedNoteCursor = isMut ? null : adv ? sampledFromDb!.NextNoteScanCursor : allWindowSamplesDone ? null : (sampledFromDb?.CurrentNoteWindowCursor ?? null);
            const persistedRunCursor = isMut ? null : adv ? sampledFromDb!.NextRunScanCursor : allWindowSamplesDone ? null : (sampledFromDb?.CurrentRunWindowCursor ?? null);
            const persistedMutationCursor = !isMut ? null : adv ? sampledFromDb!.NextMutationScanCursor : allWindowSamplesDone ? null : (sampledFromDb?.CurrentMutationWindowCursor ?? null);
            const persistedNoteWatermark = isMut ? (sampledFromDb?.PriorCompletedNoteWatermark ?? null) : allWindowSamplesDone ? (sampledFromDb?.WindowEndNoteCursor ?? sampledFromDb?.PriorCompletedNoteWatermark ?? null) : (sampledFromDb?.PriorCompletedNoteWatermark ?? null);
            const persistedRunWatermark = isMut ? (sampledFromDb?.PriorCompletedRunWatermark ?? null) : allWindowSamplesDone ? (sampledFromDb?.WindowEndRunCursor ?? sampledFromDb?.PriorCompletedRunWatermark ?? null) : (sampledFromDb?.PriorCompletedRunWatermark ?? null);
            const mutPassCompleted = isMut && allWindowSamplesDone && !sampledFromDb?.MutationsLimitHit;
            const persistedMutationWatermark = !isMut
                ? (allWindowSamplesDone ? (sampledFromDb?.WindowEndMutationCursor ?? sampledFromDb?.PriorCompletedMutationWatermark ?? null) : (sampledFromDb?.PriorCompletedMutationWatermark ?? null))
                : mutPassCompleted
                  ? (sampledFromDb?.WindowEndMutationCursor ?? sampledFromDb?.PriorCompletedMutationWatermark ?? null)
                  : (sampledFromDb?.PriorCompletedMutationWatermark ?? null);
            const persistedMutationPassStartIso = isMut && !mutPassCompleted ? (sampledFromDb?.MutationPassStartIso ?? null) : null;
            const persistedDoneSignatures = adv ? [] : Array.from(cumulativeSet);
            const persistedNoteHashes = allWindowSamplesDone ? sampledFromDb?.NoteContentHashes : sampledFromDb?.PriorNoteContentHashes;
            const checkpointTag =
                contentFingerprint && sampledFromDb
                    ? FormatDreamingCheckpointTag({
                          ScopedUserTag: sampledFromDb.ScopedUserTag,
                          ContentFingerprint: contentFingerprint,
                          CompletedSignatures: persistedDoneSignatures,
                          NoteScanCursor: persistedNoteCursor,
                          RunScanCursor: persistedRunCursor,
                          MutationScanCursor: persistedMutationCursor,
                          CompletedNoteWatermark: persistedNoteWatermark,
                          CompletedRunWatermark: persistedRunWatermark,
                          CompletedMutationWatermark: persistedMutationWatermark,
                          MutationPassStartIso: persistedMutationPassStartIso,
                          NoteContentHashes: persistedNoteHashes,
                          FailedSampleAttempts: failedSampleAttempts,
                          AllWindowCompleted: allWindowSamplesDone && !sampleScanLimitHit && !sampledFromDb.MutationsLimitHit,
                          Capped: stoppedAtCostCap,
                          Partial: partialFailureCount > 0 || remainingEligibleUnscheduled,
                      })
                    : isCustomSamples ? ' [custom:1]' : '';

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
                const partialFailureTag = sampledFromDb
                    ? BuildDreamingPartialFailureTag({
                          ContentFingerprint: contentFingerprint,
                          ScopedUserTag: sampledFromDb.ScopedUserTag,
                          PriorCompletedSignatures: sampledFromDb.PriorCompletedSignatures,
                          CompletedSampleHashes: completedSampleHashes,
                          CurrentNoteWindowCursor: sampledFromDb.CurrentNoteWindowCursor,
                          CurrentRunWindowCursor: sampledFromDb.CurrentRunWindowCursor,
                          CurrentMutationWindowCursor: sampledFromDb.CurrentMutationWindowCursor,
                          PriorCompletedNoteWatermark: sampledFromDb.PriorCompletedNoteWatermark,
                          PriorCompletedRunWatermark: sampledFromDb.PriorCompletedRunWatermark,
                          PriorCompletedMutationWatermark: sampledFromDb.PriorCompletedMutationWatermark,
                          MutationPassStartIso: sampledFromDb.IsMutationPass ? sampledFromDb.MutationPassStartIso : null,
                          NoteContentHashes: sampledFromDb.PriorNoteContentHashes,
                          FailedSampleAttempts: failedSampleAttempts,
                          StoppedAtCostCap: stoppedAtCostCap,
                          FormatTag: FormatDreamingCheckpointTag,
                      })
                    : '';
                cycleEntity.AgentSummary = `Failed (ref: ${refId}).${partialFailureTag}`;
                if (!(await cycleEntity.Save())) {
                    LogError(
                        `[ref:${refId}] CanonDreamingCycleService.RunCycle: failed saving failed cycle '${cycleEntity.ID}': ${cycleEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            }
            if (err instanceof CanonGovernanceError) {
                const combinedUnknown = stoppedForUnknownCost || failureMetrics.HasUnknownCost || err.HasUnknownCost === true;
                const combinedCost =
                    err.AccruedCostUSD !== undefined
                        ? err.AccruedCostUSD
                        : failureMetrics.TotalCostUSD > 0
                          ? failureMetrics.TotalCostUSD
                          : undefined;
                if (combinedCost !== err.AccruedCostUSD || combinedUnknown !== (err.HasUnknownCost === true)) {
                    throw new CanonGovernanceError(
                        err.Code,
                        err.message,
                        err.SafeMessage,
                        combinedCost,
                        combinedUnknown || undefined,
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
        });
        } finally {
            await lease.Release();
        }
    }
}
