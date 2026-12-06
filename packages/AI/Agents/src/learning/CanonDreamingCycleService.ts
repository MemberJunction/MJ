/**
 * @fileoverview Canon Dreaming Cycle Service (Wave 6 / Slice 6.3, MJ 6213 Phase 2 & D27).
 *
 * Implements offline dreaming cycles over distant note pairs, graph bridge walks, and failed-run
 * clusters with:
 * - **Off as shipped:** checks `canon.learning.dreamingEnabled` (`false` by default) via
 *   {@link ResolveCanonContextConfig} before doing any work.
 * - **Hard cost cap + A2 unknown-cost fail-closed:** enforces `MaxDreamCycleCostUSD` live across
 *   every synthesizer and cold-falsifier call; stops immediately upon reaching the cap OR upon
 *   receiving any missing/non-finite/negative cost (never counting unknown cost as `$0`).
 * - **Cold falsifier + `JudgeMemoryNotes` gate:** rejects uncalibrated/failed candidates before
 *   ledger recording.
 * - **Monotonic trust ceiling:** computes `EnforceMonotonicSourceTrustCeiling` across every
 *   backing source so anything sourced from `'Untrusted External'` can NEVER rise above
 *   `'Provisional'`.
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
    RecordCanonProposal,
    type CanonProposalSourceInput,
    type CanonProposalTrustCeiling,
    type MJAIAgentLearningCycleEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentNoteEntity,
    type MJAIAgentRunEntity,
    type ProposalJsonObject,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { CANON_CONTEXT_SETTING_KEYS, ResolveCanonContextConfig } from '../canon/CanonContextConfig';
import {
    EnforceMonotonicSourceTrustCeiling,
    type MonotonicTrustCeilingVerdict,
} from './CanonVerificationRouter';

const LEARNING_CYCLES_ENTITY = 'MJ: AI Agent Learning Cycles';
const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';
const AGENT_RUNS_ENTITY = 'MJ: AI Agent Runs';

/** A single sampled juxtaposition batch fed into the dreaming synthesizer. */
export interface DreamingSamplePair {
    readonly SamplerStrategy: Extract<
        MJAIAgentLearningCycleProposalEntity['SamplerStrategy'],
        'Distant Note Pair' | 'Graph Bridge Walk' | 'Failed Run Cluster'
    >;
    readonly Key: string;
    readonly Summary: string;
    readonly Sources: readonly CanonProposalSourceInput[];
}

/** Raw candidate produced by a dreaming synthesizer for one sample pair. */
export interface DreamSynthesizedCandidate {
    readonly ProposalType: Extract<
        MJAIAgentLearningCycleProposalEntity['ProposalType'],
        'Create Note' | 'Supersede Notes' | 'Draft Skill' | 'Create Graph Edge' | 'Revise Concept'
    >;
    readonly Title: string;
    readonly Claim: string;
    readonly Rationale: string;
    readonly ProblemKey: string;
    readonly TestablePrediction?: string | null;
    readonly SourceTrustCeiling?: CanonProposalTrustCeiling;
    readonly Sources?: readonly CanonProposalSourceInput[];
    readonly ProposedPayload: ProposalJsonObject;
    readonly AppliedNoteID?: string | null;
    readonly AppliedGraphConceptID?: string | null;
    readonly AppliedGraphEdgeID?: string | null;
    readonly GraphID?: string | null;
}

/** Response from a dreaming synthesizer callback, including mandatory live model cost (A2). */
export interface DreamSynthesizerResponse {
    readonly Candidates: readonly DreamSynthesizedCandidate[];
    /** Exact USD cost reported by the model call. Null/undefined/NaN triggers A2 fail-closed stop. */
    readonly CostUSD: number | null | undefined;
    readonly ModelID?: string | null;
}

/** Pluggable dreaming synthesizer callback. */
export type DreamSynthesizerCallback = (
    sample: DreamingSamplePair,
) => Promise<DreamSynthesizerResponse>;

/** Response from a cold falsifier callback, including mandatory live model cost (A2). */
export interface DreamFalsifierResponse {
    readonly Verdict: NonNullable<MJAIAgentLearningCycleProposalEntity['FalsifierVerdict']>;
    readonly Critique: string;
    /** Optional calibrated gate probability in `[0, 1]`; values below `MinGateProbability` drop the candidate. */
    readonly GateProbability?: number | null;
    /** Exact USD cost reported by the falsifier call. Null/undefined/NaN triggers A2 fail-closed stop. */
    readonly CostUSD: number | null | undefined;
}

/** Pluggable cold falsifier callback. */
export type DreamFalsifierCallback = (
    candidate: DreamSynthesizedCandidate,
    sample: DreamingSamplePair,
) => Promise<DreamFalsifierResponse>;

/** Input to {@link CanonDreamingCycleService.RunCycle}. */
export interface RunDreamingCycleInput {
    readonly AgentID: string;
    readonly CompanyID?: string | null;
    /** Optional single-user scope for DB note sampling. When omitted, only shared notes (`UserID IS NULL`) are sampled to prevent cross-user private note leakage. */
    readonly UserID?: string | null;
    readonly ExecutedByAgentRunID?: string | null;
    /** Optional tighter per-run USD cost cap; cannot exceed host `MaxDreamCycleCostUSD`. */
    readonly MaxCostUSD?: number;
    /** Minimum gate probability required to keep a candidate (default `0.6`, matching `MEMORY_NOTE_MIN_PROBABILITY`). */
    readonly MinGateProbability?: number;
    /** Optional pre-sampled juxtaposition items (used by deterministic fixtures or custom samplers). */
    readonly Samples?: readonly DreamingSamplePair[];
    /** Maximum samples to synthesize per cycle when sampling from DB (default `10`). */
    readonly MaxSamples?: number;
    /** Optional tighter per-entity DB sample scan row cap; cannot exceed host `MaxDreamSampleScanRows`. */
    readonly MaxSampleScanRows?: number;
    readonly Synthesizer: DreamSynthesizerCallback;
    readonly Falsifier?: DreamFalsifierCallback;
    readonly RequestForUserID?: string | null;
    /** When true, skips persisting the learning cycle and proposal rows to the DB (unit tests / dry-runs). */
    readonly DryRun?: boolean;
}

/** Per-candidate record produced during a dreaming cycle. */
export interface DreamingCandidateOutcome {
    readonly Title: string;
    readonly ProblemKey: string;
    readonly Kept: boolean;
    readonly FilterReason?: string;
    readonly TrustCeiling: MonotonicTrustCeilingVerdict;
    readonly ProposalID: string | null;
}

/** Aggregate result returned by {@link CanonDreamingCycleService.RunCycle}. */
export interface RunDreamingCycleResult {
    readonly Executed: boolean;
    readonly SkippedReason?: string;
    readonly LearningCycleID: string | null;
    readonly SamplesProcessed: number;
    readonly ProposalsGenerated: number;
    readonly ProposalsFilteredOut: number;
    readonly TotalCostUSD: number;
    readonly MaxCostUSD: number;
    readonly StoppedAtCostCap: boolean;
    readonly StoppedForUnknownCost: boolean;
    readonly SampleScanLimitHit: boolean;
    readonly MaxSampleScanRows: number;
    readonly CapsHit: readonly string[];
    readonly Outcomes: readonly DreamingCandidateOutcome[];
}

const DEFAULT_MIN_GATE_PROBABILITY = 0.6; // Matches MEMORY_NOTE_MIN_PROBABILITY calibrated threshold
const DEFAULT_MAX_SAMPLES = 10; // Bounds per-cycle sample count

function isValidCost(cost: number | null | undefined): cost is number {
    return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0;
}

type NoteSampleRow = Pick<MJAIAgentNoteEntity, 'ID' | 'Type' | 'Note' | 'Status' | 'SourceConversationID'>;
type FailedRunRow = Pick<MJAIAgentRunEntity, 'ID' | 'ErrorMessage' | 'Status'>;

/**
 * Pure sampler pairing active notes from distinct types/conversations for dreaming juxtaposition.
 */
export function BuildDistantNotePairs(
    notes: readonly NoteSampleRow[],
    maxPairs: number = DEFAULT_MAX_SAMPLES,
): DreamingSamplePair[] {
    const pairs: DreamingSamplePair[] = [];
    for (let i = 0; i < notes.length && pairs.length < maxPairs; i++) {
        for (let j = i + 1; j < notes.length && pairs.length < maxPairs; j++) {
            const a = notes[i];
            const b = notes[j];
            const sameConv =
                Boolean(a.SourceConversationID) &&
                Boolean(b.SourceConversationID) &&
                UUIDsEqual(a.SourceConversationID!, b.SourceConversationID!);
            if (sameConv && a.Type === b.Type) {
                continue;
            }
            const trustA = a.Status === 'Active' ? 'Verified Active' : 'Provisional User';
            const trustB = b.Status === 'Active' ? 'Verified Active' : 'Provisional User';
            pairs.push({
                SamplerStrategy: 'Distant Note Pair',
                Key: `note-pair:${a.ID}:${b.ID}`,
                Summary: `[${a.Type}] ${(a.Note ?? '').slice(0, 200)} <-> [${b.Type}] ${(b.Note ?? '').slice(0, 200)}`,
                Sources: [
                    { Kind: 'Note', NoteID: a.ID, Role: 'Supporting Note', TrustTier: trustA },
                    { Kind: 'Note', NoteID: b.ID, Role: 'Supporting Note', TrustTier: trustB },
                ],
            });
        }
    }
    return pairs;
}

/**
 * Pure sampler clustering failed agent runs by normalized error prefix.
 */
export function BuildFailedRunClusters(
    runs: readonly FailedRunRow[],
    maxClusters: number = DEFAULT_MAX_SAMPLES,
): DreamingSamplePair[] {
    const bySig = new Map<string, FailedRunRow[]>();
    for (const run of runs) {
        const sig = (run.ErrorMessage ?? 'unknown-failure').trim().toLowerCase().slice(0, 100);
        const list = bySig.get(sig) ?? [];
        list.push(run);
        bySig.set(sig, list);
    }
    const clusters: DreamingSamplePair[] = [];
    for (const [sig, group] of bySig.entries()) {
        if (group.length < 2) continue;
        clusters.push({
            SamplerStrategy: 'Failed Run Cluster',
            Key: `failed-cluster:${sig.slice(0, 48)}`,
            Summary: `${group.length} failed runs sharing signature: ${sig}`,
            Sources: group.map((r) => ({
                Kind: 'AgentRun' as const,
                AgentRunID: r.ID,
                Role: 'Failed Run' as const,
                TrustTier: 'Verified Active' as const,
            })),
        });
        if (clusters.length >= maxClusters) break;
    }
    return clusters;
}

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
        const effectiveCap =
            typeof input.MaxCostUSD === 'number' && Number.isFinite(input.MaxCostUSD) && input.MaxCostUSD > 0
                ? Math.min(hostCap, input.MaxCostUSD)
                : hostCap;

        const maxSamples = Math.max(1, Math.floor(input.MaxSamples ?? DEFAULT_MAX_SAMPLES));
        const effectiveScanLimit =
            typeof input.MaxSampleScanRows === 'number' && Number.isFinite(input.MaxSampleScanRows) && input.MaxSampleScanRows >= 1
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
                Outcomes: [],
            };
        }

        const minGateProb = input.MinGateProbability ?? DEFAULT_MIN_GATE_PROBABILITY;
        const sampledFromDb = input.Samples
            ? null
            : await this.sampleFromDatabase(
                  input.AgentID,
                  maxSamples,
                  effectiveScanLimit,
                  input.UserID ?? null,
                  contextUser,
                  provider,
              );
        const samples = input.Samples ? input.Samples.slice(0, maxSamples) : sampledFromDb!.Samples;
        const sampleScanLimitHit = Boolean(sampledFromDb && (sampledFromDb.NotesLimitHit || sampledFromDb.FailedRunsLimitHit));

        let cycleEntity: MJAIAgentLearningCycleEntity | null = null;
        if (!input.DryRun) {
            cycleEntity = await provider.GetEntityObject<MJAIAgentLearningCycleEntity>(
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
        }

        let totalCostUSD = 0;
        let samplesProcessed = 0;
        let proposalsGenerated = 0;
        let proposalsFilteredOut = 0;
        let stoppedAtCostCap = false;
        let stoppedForUnknownCost = false;
        const outcomes: DreamingCandidateOutcome[] = [];

        try {
            for (const sample of samples) {
                if (totalCostUSD >= effectiveCap) {
                    stoppedAtCostCap = true;
                    break;
                }

                const synthRes = await input.Synthesizer(sample);
                samplesProcessed++;

                if (!isValidCost(synthRes.CostUSD)) {
                    stoppedForUnknownCost = true;
                    break;
                }
                totalCostUSD = Math.round((totalCostUSD + synthRes.CostUSD) * 1_000_000) / 1_000_000;

                for (const candidate of synthRes.Candidates) {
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

                    // ADV-5: Skip D68 previously rejected claims BEFORE spending falsifier budget or failing the cycle.
                    if (!input.DryRun && (await HasRejectedProposalWithClaimHash(claimHash, contextUser, provider))) {
                        proposalsFilteredOut++;
                        outcomes.push({
                            Title: candidate.Title,
                            ProblemKey: candidate.ProblemKey,
                            Kept: false,
                            FilterReason: 'Skipped: D68 previously rejected claim hash.',
                            TrustCeiling: trustVerdict,
                            ProposalID: null,
                        });
                        continue;
                    }

                    if (input.Falsifier) {
                        if (totalCostUSD >= effectiveCap) {
                            stoppedAtCostCap = true;
                            break;
                        }
                        const falsifierRes = await input.Falsifier(candidate, sample);
                        if (!isValidCost(falsifierRes.CostUSD)) {
                            stoppedForUnknownCost = true;
                            break;
                        }
                        totalCostUSD = Math.round((totalCostUSD + falsifierRes.CostUSD) * 1_000_000) / 1_000_000;

                        if (falsifierRes.Verdict === 'Rejected') {
                            proposalsFilteredOut++;
                            outcomes.push({
                                Title: candidate.Title,
                                ProblemKey: candidate.ProblemKey,
                                Kept: false,
                                FilterReason: `Falsifier rejected: ${falsifierRes.Critique}`,
                                TrustCeiling: trustVerdict,
                                ProposalID: null,
                            });
                            continue;
                        }
                        const gateProb = falsifierRes.GateProbability;
                        if (
                            typeof gateProb !== 'number' ||
                            !Number.isFinite(gateProb) ||
                            gateProb < 0 ||
                            gateProb > 1
                        ) {
                            proposalsFilteredOut++;
                            outcomes.push({
                                Title: candidate.Title,
                                ProblemKey: candidate.ProblemKey,
                                Kept: false,
                                FilterReason: 'Falsifier returned missing or invalid GateProbability (fail-closed).',
                                TrustCeiling: trustVerdict,
                                ProposalID: null,
                            });
                            continue;
                        }
                        if (gateProb < minGateProb) {
                            proposalsFilteredOut++;
                            outcomes.push({
                                Title: candidate.Title,
                                ProblemKey: candidate.ProblemKey,
                                Kept: false,
                                FilterReason: `Gate probability ${gateProb.toFixed(3)} below threshold ${minGateProb}`,
                                TrustCeiling: trustVerdict,
                                ProposalID: null,
                            });
                            continue;
                        }
                    }

                    let proposalId: string | null = null;
                    if (!input.DryRun) {
                        try {
                            const recorded = await RecordCanonProposal(
                                {
                                    ProposalType: candidate.ProposalType,
                                    SamplerStrategy: sample.SamplerStrategy,
                                    Title: candidate.Title,
                                    Claim: candidate.Claim,
                                    Rationale: candidate.Rationale,
                                    ProblemKey: candidate.ProblemKey,
                                    TestablePrediction: candidate.TestablePrediction ?? null,
                                    ClaimHash: claimHash,
                                    LearningCycleID: cycleEntity?.ID ?? null,
                                    TargetAgentID: input.AgentID,
                                    CompanyID: input.CompanyID ?? null,
                                    GraphID: candidate.GraphID ?? null,
                                    AppliedNoteID: candidate.AppliedNoteID ?? null,
                                    AppliedGraphConceptID: candidate.AppliedGraphConceptID ?? null,
                                    AppliedGraphEdgeID: candidate.AppliedGraphEdgeID ?? null,
                                    ProposingModelID: synthRes.ModelID ?? null,
                                    SourceTrustCeiling: trustVerdict.EffectiveCeiling,
                                    ProposedPayload: {
                                        ...candidate.ProposedPayload,
                                    },
                                    Sources: mergedSources,
                                    ReviewRequest: {
                                        RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                                        RequestText: `Review Dreaming proposal '${candidate.Title}'.`,
                                        RequestForUserID: input.RequestForUserID ?? null,
                                    },
                                },
                                contextUser,
                                provider,
                            );
                            proposalId = recorded.ProposalID;
                            // Reflect authoritative ledger-derived SourceTrustCeiling back into outcome.
                            trustVerdict = EnforceMonotonicSourceTrustCeiling(
                                recorded.Proposal.SourceTrustCeiling,
                                [{ TrustTier: recorded.Proposal.SourceTrustCeiling }],
                            );
                        } catch (err: unknown) {
                            const msg = err instanceof Error ? err.message : String(err);
                            if (msg.includes('D68 duplicate rejection')) {
                                proposalsFilteredOut++;
                                outcomes.push({
                                    Title: candidate.Title,
                                    ProblemKey: candidate.ProblemKey,
                                    Kept: false,
                                    FilterReason: 'Skipped: D68 previously rejected claim hash.',
                                    TrustCeiling: trustVerdict,
                                    ProposalID: null,
                                });
                                continue;
                            }
                            throw err;
                        }
                    }

                    proposalsGenerated++;
                    outcomes.push({
                        Title: candidate.Title,
                        ProblemKey: candidate.ProblemKey,
                        Kept: true,
                        TrustCeiling: trustVerdict,
                        ProposalID: proposalId,
                    });
                }

                if (stoppedForUnknownCost) {
                    break;
                }
                if (totalCostUSD >= effectiveCap) {
                    stoppedAtCostCap = true;
                    break;
                }
            }

            const scanLimitSuffix = sampleScanLimitHit
                ? ` Stopped DB sample scan at ${CANON_CONTEXT_SETTING_KEYS.MaxDreamSampleScanRows} (${effectiveScanLimit}).`
                : '';

            if (cycleEntity) {
                cycleEntity.Status = stoppedForUnknownCost ? 'Failed' : 'Complete';
                cycleEntity.EndedAt = new Date();
                cycleEntity.ProposalsGenerated = proposalsGenerated;
                cycleEntity.TotalCostUSD = totalCostUSD;
                cycleEntity.AgentSummary = (stoppedForUnknownCost
                    ? 'Stopped fail-closed: model returned unknown cost (A2).'
                    : stoppedAtCostCap
                      ? `Stopped at MaxDreamCycleCostUSD cap ($${effectiveCap.toFixed(4)}).`
                      : `Completed ${samplesProcessed} sample(s), generated ${proposalsGenerated} proposal(s).`) + scanLimitSuffix;
                if (!(await cycleEntity.Save())) {
                    LogError(
                        `CanonDreamingCycleService.RunCycle: failed saving completed cycle '${cycleEntity.ID}': ${cycleEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            }
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`CanonDreamingCycleService.RunCycle failed: ${msg}`);
            if (cycleEntity) {
                cycleEntity.Status = 'Failed';
                cycleEntity.EndedAt = new Date();
                cycleEntity.TotalCostUSD = totalCostUSD;
                cycleEntity.AgentSummary = `Failed: ${msg}`;
                if (!(await cycleEntity.Save())) {
                    LogError(
                        `CanonDreamingCycleService.RunCycle: failed saving failed cycle '${cycleEntity.ID}': ${cycleEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            }
            throw err;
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
            TotalCostUSD: totalCostUSD,
            MaxCostUSD: effectiveCap,
            StoppedAtCostCap: stoppedAtCostCap,
            StoppedForUnknownCost: stoppedForUnknownCost,
            SampleScanLimitHit: sampleScanLimitHit,
            MaxSampleScanRows: effectiveScanLimit,
            CapsHit: capsHit,
            Outcomes: outcomes,
        };
    }

    private async sampleFromDatabase(
        agentId: string,
        maxSamples: number,
        maxScanRows: number,
        scopedUserId: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{ readonly Samples: DreamingSamplePair[]; readonly NotesLimitHit: boolean; readonly FailedRunsLimitHit: boolean }> {
        const rv = RunView.FromMetadataProvider(provider);
        const half = Math.max(1, Math.ceil(maxSamples / 2));
        // ADV-12: Sample shared org/agent notes (UserID IS NULL) by default, or one explicit user's scope,
        // so private notes from distinct users are never mixed into a shared proposal.
        const userScopeClause = scopedUserId
            ? ` AND ([UserID] = '${EscapeSQLString(scopedUserId)}' OR [UserID] IS NULL)`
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
