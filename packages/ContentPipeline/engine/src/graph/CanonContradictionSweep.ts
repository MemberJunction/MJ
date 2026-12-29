/**
 * @fileoverview Post-approval vector-neighbor contradiction sweep for Canon graphs
 * (Slice 5.6, D37, D63, Findings 586, 602–605, 612–613, 618).
 *
 * For each `Approved` concept in a graph:
 *   1. Resolves D63 sweep settings (`TopK`, `MinSimilarity`, `OverfetchFactor`, `MaxCostUSD`) from
 *      Knowledge Hub `MJ: Application Settings` with optional caller overrides (Finding 603).
 *   2. Retrieves top-K nearest vector neighbors in Canon's D64 vector space via
 *      {@link ICanonContradictionNeighborFinder} (never `O(N^2)` all-pairs, never word matching),
 *      recording `HitsDroppedBySimilarityFloor`.
 *   3. Canonicalizes unordered pairs by sorted lowercased UUID, skipping:
 *      - Non-overlapping effective date intervals (`EffectiveFrom`/`EffectiveTo`, Finding 612)
 *      - Pairs with an active (`Approved`, `Provisional`, `Proposed`) `Contradicts` edge
 *      - Pairs with a `Rejected` `Contradicts` edge unless at least one concept changed since rejection (Finding 602)
 *   4. Judges each candidate pair via {@link ICanonContradictionJudge} (default
 *      {@link ManagedPromptCanonContradictionJudge} backed by `'Graph Contradiction Detection'`
 *      under `'Canon Extraction Strong'` per D57/Finding 613). Malformed judge replies are
 *      recorded per pair without aborting the sweep, and cost-cap vs unknown-cost stops are
 *      distinguished cleanly (Finding 603).
 *   5. For each confirmed `'contradicts'` verdict, writes a `Proposed` `Contradicts` edge
 *      (replacing any stale `Rejected` edge atomically inside the same tx so `UQ_GraphEdge` is
 *      never violated), records a `'Resolve Graph Contradiction'` ledger proposal, and raises a
 *      non-waking human review request.
 *   6. Persists an `MJ: Audit Logs` run record (`Graph Contradiction Sweep`) summarizing settings,
 *      pair counts, dropped hits, malformed replies, spend, and stop reason (Finding 603).
 *
 * @module @memberjunction/content-pipeline
 */

import { type IMetadataProvider, LogError, LogWarning, RunView, type UserInfo } from '@memberjunction/core';
import {
    GraphEngine,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type MJGraphEdgeTypeEntity,
    type MJGraphEntity,
    NormalizeContradictionConceptSynonyms,
    NormalizeGraphEdgeTypeName,
} from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    type ExistingGraphConceptSeed,
    type GraphExtractionSectionInput,
    GraphModelExtractionError,
    type ResolvedGraphOverlayConfig,
    type StageContext,
    TransientGraphModelExtractionError,
} from '@memberjunction/content-pipeline-base';
import { WhereEqual } from '../Filters.js';
import { ComputeCostCapOvershootUSD, ConcurrentSpendBudget, RunWithBoundedConcurrency } from '../BoundedConcurrency.js';
import { CreateGraphExtractionCostTracker, type GraphExtractionCostTracker } from '../stages/GraphExtractionCostTracker.js';
import type { IGraphOverlayStore } from '../stages/GraphStage.js';
import type { ExtractionRunState } from '../stages/GraphStageRunState.js';
import { FilterReadableConcepts } from '../stages/GraphStageSectionPersister.js';
import {
    BuildCanonicalConceptPairKey,
    DoEffectiveDateRangesOverlap,
    EvaluateExistingContradictionEdge,
    EvaluateStoredContradictionVerdict,
    ParseOptionalTimestampMs,
    PersistCanonContradictionSweepRunRecord,
    ResolveCanonContradictionSweepConcurrency,
    ResolveCanonContradictionSweepSettings,
    ValidateCanonContradictionPayload,
    type CanonContradictionFailedPair,
    type CanonContradictionMalformedPair,
    type CanonContradictionStoppingDiagnostic,
    type CanonContradictionSweepStopReason,
    type ExistingContradictionEdgeInfo,
    type ExistingContradictionVerdictInfo,
    type ResolvedCanonContradictionSweepSettings,
    type ValidatedCanonContradictionVerdict,
} from './CanonContradictionSweepHelpers.js';
import {
    LoadExistingContradictionVerdicts,
    PersistProposedContradiction,
    UpsertContradictionSweepVerdict,
    type CandidateContradictionPair,
    type CanonContradictionMatch,
} from './CanonContradictionSweepPersister.js';
import {
    CanonVectorContradictionNeighborFinder,
    ManagedPromptCanonContradictionJudge,
    ResolveContradictionJudgeAIConfigurationID,
    type CanonContradictionConceptSummary,
    type CanonContradictionJudgeRequest,
    type CanonContradictionJudgeResponse,
    type CanonContradictionNeighborHit,
    type CanonContradictionNeighborQuery,
    type ICanonContradictionJudge,
    type ICanonContradictionNeighborFinder,
} from './CanonContradictionSweepProviders.js';

export {
    BuildCanonicalConceptPairKey,
    CANON_CONTRADICTION_SWEEP_SETTING_KEYS,
    CONTRADICTION_SWEEP_AUDIT_LOG_TYPE,
    ComputeContradictionConceptFingerprint,
    ComputeContradictionPairFingerprintHash,
    DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME,
    DEFAULT_CONTRADICTION_SWEEP_CONCURRENCY,
    DEFAULT_CONTRADICTION_SWEEP_MAX_COST_USD,
    DEFAULT_CONTRADICTION_SWEEP_MAX_TOTAL_COST_USD,
    DEFAULT_CONTRADICTION_SWEEP_MIN_SIMILARITY,
    DEFAULT_CONTRADICTION_SWEEP_OVERFETCH_FACTOR,
    DEFAULT_CONTRADICTION_SWEEP_TOP_K,
    DoEffectiveDateRangesOverlap,
    EvaluateExistingContradictionEdge,
    EvaluateStoredContradictionVerdict,
    MapJudgeVerdictToStoredVerdict,
    PersistCanonContradictionSweepRunRecord,
    ResolveCanonContradictionSweepConcurrency,
    ResolveCanonContradictionSweepRunMaxTotalCostUSD,
    ResolveCanonContradictionSweepSettings,
    ValidateCanonContradictionPayload,
    type CanonContradictionFailedPair,
    type CanonContradictionMalformedPair,
    type CanonContradictionStoppingDiagnostic,
    type CanonContradictionStoredVerdictKind,
    type CanonContradictionSweepSettingOverrides,
    type CanonContradictionSweepSettingSource,
    type CanonContradictionSweepSettingSources,
    type CanonContradictionSweepStopReason,
    type CanonContradictionValidationResult,
    type CanonContradictionVerdict,
    type ConceptJudgeVisibleFields,
    type ConceptTemporalFields,
    type ContradictionSweepRunRecordInput,
    type ExistingContradictionEdgeInfo,
    type ExistingContradictionVerdictInfo,
    type ExistingEdgeSkipDecision,
    type ResolvedCanonContradictionSweepSettings,
    type StoredVerdictSkipDecision,
    type ValidatedCanonContradictionVerdict,
} from './CanonContradictionSweepHelpers.js';
export {
    CONTRADICTION_DETECTION_PROMPT_NAME,
    CanonVectorContradictionNeighborFinder,
    FAILOVER_UNKEYED_VENDOR_COST_POLICY,
    ManagedPromptCanonContradictionJudge,
    ResolveContradictionJudgeAIConfigurationID,
    ResolveJudgeRunCostUSD,
    type CanonContradictionConceptSummary,
    type CanonContradictionJudgeRequest,
    type CanonContradictionJudgeResponse,
    type CanonContradictionNeighborHit,
    type CanonContradictionNeighborQuery,
    type ICanonContradictionJudge,
    type ICanonContradictionNeighborFinder,
} from './CanonContradictionSweepProviders.js';

export {
    LoadExistingContradictionVerdicts,
    UpsertContradictionSweepVerdict,
    type CanonContradictionMatch,
    type UpsertContradictionVerdictResult,
} from './CanonContradictionSweepPersister.js';

const MAX_TRANSIENT_JUDGE_RETRIES = 2; // Bounded transient retry attempts per candidate pair
const CONCEPT_PAGE_SIZE = 500; // Bounded RunView page size when loading Approved concepts in a graph
const EDGE_PAGE_SIZE = 1000; // Bounded RunView page size when loading existing Contradicts edges

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const GRAPH_EDGE_TYPES_ENTITY = 'MJ: Graph Edge Types';
const CONTRADICTS_EDGE_TYPE_NAME = 'Contradicts';

/** Optional readability-filtering context delegating to {@link FilterReadableConcepts}. */
export interface CanonContradictionReadabilityContext {
    readonly Section: GraphExtractionSectionInput;
    readonly OverlayConfig: ResolvedGraphOverlayConfig;
    readonly Run: ExtractionRunState;
    readonly Store: IGraphOverlayStore;
    readonly StageContext: StageContext;
}

/** Input parameters for {@link RunCanonContradictionSweep}. */
export interface CanonContradictionSweepParams {
    readonly GraphID: string;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly TopK?: number;
    readonly MinSimilarity?: number;
    readonly OverfetchFactor?: number;
    readonly MaxCostUSD?: number;
    readonly Concurrency?: number;
    /** Optional per-call USD estimate reserved across concurrent judge workers; auto-calibrates on 1st call when unset. */
    readonly EstimatedCallCostUSD?: number;
    readonly AIConfigurationID?: string | null;
    readonly RequestForUserID?: string | null;
    readonly CostTracker?: GraphExtractionCostTracker;
    readonly SpendKey?: string;
    readonly NeighborFinder?: ICanonContradictionNeighborFinder;
    readonly Judge?: ICanonContradictionJudge;
    readonly ReadabilityContext?: CanonContradictionReadabilityContext;
    readonly Signal?: AbortSignal;
}

/** Structured summary returned by {@link RunCanonContradictionSweep} and persisted to `MJ: Audit Logs` (Findings 603, 1210, 1211, 1215, 1218, 1253). */
export interface CanonContradictionSweepResult {
    readonly GraphID: string;
    readonly SettingsUsed: ResolvedCanonContradictionSweepSettings;
    readonly ApprovedConceptCount: number;
    readonly CandidatePairsConsidered: number;
    readonly CandidatePairsEvaluated: number;
    readonly EvaluatedPairKeys: readonly string[];
    readonly AllPairsCount: number;
    readonly HitsDroppedBySimilarityFloor: number;
    readonly SkippedExistingPairs: number;
    readonly SkippedExistingPairKeys: readonly string[];
    readonly SkippedRejectedUnchangedPairs: number;
    readonly SkippedUnchangedVerdictPairs: number;
    readonly SkippedUnchangedVerdictPairKeys: readonly string[];
    readonly SkippedNonOverlappingEffectiveDatePairs: number;
    readonly SkippedConceptStatusChangedCount: number;
    readonly NewVerdictsPersistedCount: number;
    readonly UpdatedVerdictsCount: number;
    readonly TotalOverlappingNeighborPairs: number;
    readonly CoveredNeighborPairsCount: number;
    readonly CoveredNeighborPairKeys: readonly string[];
    readonly UncoveredNeighborPairsCount: number;
    readonly NeighborPairCoverageRatio: number;
    readonly ContradictionsFound: number;
    readonly Matches: readonly CanonContradictionMatch[];
    readonly MalformedReplyCount: number;
    readonly MalformedPairs: readonly CanonContradictionMalformedPair[];
    readonly FailedPairCount: number;
    readonly FailedPairs: readonly CanonContradictionFailedPair[];
    readonly TotalCostUSD: number;
    /** Non-negative USD amount by which judge spend exceeded `SettingsUsed.MaxCostUSD` (`0` when within budget). */
    readonly CostCapOvershootUSD?: number;
    readonly StopReason: CanonContradictionSweepStopReason;
    readonly StoppedByCostCap: boolean;
    readonly StoppedByUnknownCost: boolean;
    readonly StoppingDiagnostic: CanonContradictionStoppingDiagnostic | null;
    readonly ErrorMessage?: string | null;
    readonly RunAuditLogID: string | null;
}

interface CandidateCollectionSummary {
    readonly CandidatePairs: CandidateContradictionPair[];
    readonly HitsDroppedBySimilarityFloor: number;
    readonly SkippedExistingPairs: number;
    readonly SkippedExistingPairKeys: readonly string[];
    readonly SkippedRejectedUnchangedPairs: number;
    readonly SkippedUnchangedVerdictPairs: number;
    readonly SkippedUnchangedVerdictPairKeys: readonly string[];
    readonly SkippedNonOverlappingEffectiveDatePairs: number;
    readonly TotalOverlappingNeighborPairs: number;
    readonly AbortedDuringCollection: boolean;
    readonly AbortedAtConcept: CanonContradictionConceptSummary | null;
}

/**
 * Runs a vector-neighbor contradiction sweep across all `Approved` concepts in `params.GraphID`
 * (D37, D63, Frozen Test #8, Findings 602–605, 612–613, 1210, 1211, 1214/A67, 1217, 1218).
 *
 * Enforces active Canon graph + caller `Use` permission directly inside the sweep (1217),
 * isolates per-pair judge/persistence errors (1211), re-opens changed `Rejected` edges in place
 * without deleting them (A67), re-verifies concept `Approved` status before writing (1218), and
 * always persists an `MJ: Audit Logs` run record in `finally` (1211).
 */
export async function RunCanonContradictionSweep(params: CanonContradictionSweepParams): Promise<CanonContradictionSweepResult> {
    await authorizeActiveCanonGraphForSweep(params.GraphID, params.ContextUser, params.Provider);

    const startedAtMs = Date.now();
    const [settings, concurrencyResolved] = await Promise.all([
        ResolveCanonContradictionSweepSettings(
            {
                TopK: params.TopK,
                MinSimilarity: params.MinSimilarity,
                OverfetchFactor: params.OverfetchFactor,
                MaxCostUSD: params.MaxCostUSD,
            },
            params.ContextUser,
            params.Provider,
        ),
        ResolveCanonContradictionSweepConcurrency(params.Concurrency, params.ContextUser, params.Provider),
    ]);
    const costTracker = params.CostTracker ?? CreateGraphExtractionCostTracker();
    const spendKey = params.SpendKey ?? `canon:contradiction-sweep:${NormalizeUUID(params.GraphID)}`;
    const neighborFinder = params.NeighborFinder ?? new CanonVectorContradictionNeighborFinder();
    const judge = params.Judge ?? new ManagedPromptCanonContradictionJudge();

    let approvedCount = 0;
    let allPairsCount = 0;
    let candidatePairsConsidered = 0;
    let candidatePairsEvaluated = 0;
    let evaluatedPairKeys: readonly string[] = [];
    let hitsDroppedBySimilarityFloor = 0;
    let skippedExistingPairs = 0;
    let skippedExistingPairKeys: readonly string[] = [];
    let skippedRejectedUnchangedPairs = 0;
    let skippedUnchangedVerdictPairs = 0;
    let skippedUnchangedVerdictPairKeys: readonly string[] = [];
    let skippedNonOverlappingEffectiveDatePairs = 0;
    let skippedConceptStatusChangedCount = 0;
    let newVerdictsPersistedCount = 0;
    let updatedVerdictsCount = 0;
    let totalOverlappingNeighborPairs = 0;
    let coveredNeighborPairsCount = 0;
    let coveredNeighborPairKeys: readonly string[] = [];
    let uncoveredNeighborPairsCount = 0;
    let neighborPairCoverageRatio = 1;
    let matches: CanonContradictionMatch[] = [];
    let malformedPairs: CanonContradictionMalformedPair[] = [];
    let failedPairs: CanonContradictionFailedPair[] = [];
    let totalCostUSD = 0;
    let costCapOvershootUSD = 0;
    let stopReason: CanonContradictionSweepStopReason = 'Completed';
    let stoppingDiagnostic: CanonContradictionStoppingDiagnostic | null = null;
    let fatalErrorMessage: string | null = null;
    let runAuditLogID: string | null = null;
    let vectorPhaseActive = false;
    let activeStage: CanonContradictionStoppingDiagnostic['Stage'] = 'load';
    let activeVectorConcept: CanonContradictionConceptSummary | null = null;

    try {
        let approvedConcepts = await loadApprovedGraphConcepts(params.GraphID, params.ContextUser, params.Provider);
        if (params.ReadabilityContext && approvedConcepts.length > 0) {
            approvedConcepts = await filterApprovedConceptsForCallerVisibility(approvedConcepts, params.ReadabilityContext);
        }

        approvedCount = approvedConcepts.length;
        allPairsCount = (approvedCount * (approvedCount - 1)) / 2;
        if (approvedCount >= 2) {
            const conceptEntityID = params.Provider.EntityByName(GRAPH_CONCEPTS_ENTITY)?.ID;
            if (!conceptEntityID) throw new Error(`RunCanonContradictionSweep requires '${GRAPH_CONCEPTS_ENTITY}' entity metadata.`);

            const contradictsEdgeTypeID = await resolveContradictsEdgeTypeID(params.GraphID, params.ContextUser, params.Provider);
            const [existingEdges, existingVerdicts, effectiveAIConfigurationID] = await Promise.all([
                loadExistingContradictionEdges(params.GraphID, contradictsEdgeTypeID, conceptEntityID, params.ContextUser, params.Provider),
                LoadExistingContradictionVerdicts(params.GraphID, params.ContextUser, params.Provider),
                ResolveContradictionJudgeAIConfigurationID(params.AIConfigurationID, params.ContextUser, params.Provider),
            ]);

            activeStage = 'vector';
            vectorPhaseActive = true;
            if (typeof neighborFinder.PrepareForConcepts === 'function') {
                await neighborFinder.PrepareForConcepts(params.GraphID, approvedConcepts, params.ContextUser, params.Provider, params.Signal);
            }
            const collected = await collectUniqueCandidatePairs({
                GraphID: params.GraphID,
                ApprovedConcepts: approvedConcepts,
                ExistingEdges: existingEdges,
                ExistingVerdicts: existingVerdicts,
                AIConfigurationID: effectiveAIConfigurationID,
                NeighborFinder: neighborFinder,
                Settings: settings,
                ContextUser: params.ContextUser,
                Provider: params.Provider,
                Signal: params.Signal,
                OnQueryConcept: (concept) => {
                    activeVectorConcept = concept;
                },
            });
            vectorPhaseActive = false;
            activeVectorConcept = null;
            activeStage = 'judge';

            candidatePairsConsidered = collected.CandidatePairs.length;
            hitsDroppedBySimilarityFloor = collected.HitsDroppedBySimilarityFloor;
            skippedExistingPairs = collected.SkippedExistingPairs;
            skippedExistingPairKeys = collected.SkippedExistingPairKeys;
            skippedRejectedUnchangedPairs = collected.SkippedRejectedUnchangedPairs;
            skippedUnchangedVerdictPairs = collected.SkippedUnchangedVerdictPairs;
            skippedUnchangedVerdictPairKeys = collected.SkippedUnchangedVerdictPairKeys;
            skippedNonOverlappingEffectiveDatePairs = collected.SkippedNonOverlappingEffectiveDatePairs;
            totalOverlappingNeighborPairs = collected.TotalOverlappingNeighborPairs;

            if (collected.AbortedDuringCollection) {
                stopReason = 'Aborted';
                stoppingDiagnostic = {
                    ConceptAID: collected.AbortedAtConcept?.ID ?? null,
                    ConceptAName: collected.AbortedAtConcept?.Name ?? null,
                    ConceptBID: null,
                    ConceptBName: null,
                    Stage: 'vector',
                    PromptRunID: null,
                    Error: 'Sweep aborted during vector-neighbor candidate collection.',
                };
                coveredNeighborPairKeys = Array.from(new Set([...skippedExistingPairKeys, ...skippedUnchangedVerdictPairKeys])).sort();
                coveredNeighborPairsCount = coveredNeighborPairKeys.length;
                uncoveredNeighborPairsCount = Math.max(0, totalOverlappingNeighborPairs - coveredNeighborPairsCount);
                neighborPairCoverageRatio =
                    totalOverlappingNeighborPairs > 0
                        ? Number(Math.min(1, coveredNeighborPairsCount / totalOverlappingNeighborPairs).toFixed(4))
                        : 1;
            } else {
                const loopResult = await evaluateCandidatePairsLoop({
                    Params: params,
                    Settings: settings,
                    Concurrency: concurrencyResolved.Concurrency,
                    EffectiveAIConfigurationID: effectiveAIConfigurationID,
                    ConceptEntityID: conceptEntityID,
                    ContradictsEdgeTypeID: contradictsEdgeTypeID,
                    CandidatePairs: collected.CandidatePairs,
                    Judge: judge,
                    CostTracker: costTracker,
                    SpendKey: spendKey,
                });
                candidatePairsEvaluated = loopResult.EvaluatedCount;
                evaluatedPairKeys = loopResult.EvaluatedPairKeys;
                skippedConceptStatusChangedCount = loopResult.SkippedConceptStatusChangedCount;
                newVerdictsPersistedCount = loopResult.NewVerdictsPersistedCount;
                updatedVerdictsCount = loopResult.UpdatedVerdictsCount;
                matches = loopResult.Matches;
                malformedPairs = loopResult.MalformedPairs;
                failedPairs = loopResult.FailedPairs;
                totalCostUSD = loopResult.TotalCostUSD;
                costCapOvershootUSD = loopResult.CostCapOvershootUSD;
                stopReason = loopResult.StopReason;
                stoppingDiagnostic = loopResult.StoppingDiagnostic;

                coveredNeighborPairKeys = Array.from(
                    new Set([...skippedExistingPairKeys, ...skippedUnchangedVerdictPairKeys, ...loopResult.CoveredPairKeys]),
                ).sort();
                coveredNeighborPairsCount = coveredNeighborPairKeys.length;
                uncoveredNeighborPairsCount = Math.max(0, totalOverlappingNeighborPairs - coveredNeighborPairsCount);
                neighborPairCoverageRatio =
                    totalOverlappingNeighborPairs > 0
                        ? Number(Math.min(1, coveredNeighborPairsCount / totalOverlappingNeighborPairs).toFixed(4))
                        : 1;
            }
        }
    } catch (err: unknown) {
        fatalErrorMessage = err instanceof Error ? err.message : String(err);
        stopReason = vectorPhaseActive ? 'VectorQueryError' : 'Error';
        const diagStage: CanonContradictionStoppingDiagnostic['Stage'] = vectorPhaseActive ? 'vector' : activeStage;
        stoppingDiagnostic = {
            ConceptAID: activeVectorConcept?.ID ?? null,
            ConceptAName: activeVectorConcept?.Name ?? null,
            ConceptBID: null,
            ConceptBName: null,
            Stage: diagStage,
            PromptRunID: null,
            Error: fatalErrorMessage,
        };
        LogError(`RunCanonContradictionSweep aborted (${stopReason}) for graph '${params.GraphID}': ${fatalErrorMessage}`);
        throw err;
    } finally {
        runAuditLogID = await PersistCanonContradictionSweepRunRecord(
            {
                GraphID: params.GraphID,
                SettingsUsed: settings,
                ApprovedConceptCount: approvedCount,
                AllPairsCount: allPairsCount,
                CandidatePairsConsidered: candidatePairsConsidered,
                CandidatePairsJudged: candidatePairsEvaluated,
                HitsDroppedBySimilarityFloor: hitsDroppedBySimilarityFloor,
                SkippedExistingPairs: skippedExistingPairs,
                SkippedRejectedUnchangedPairs: skippedRejectedUnchangedPairs,
                SkippedUnchangedVerdictPairs: skippedUnchangedVerdictPairs,
                SkippedNonOverlappingEffectiveDatePairs: skippedNonOverlappingEffectiveDatePairs,
                SkippedConceptStatusChangedCount: skippedConceptStatusChangedCount,
                NewVerdictsPersistedCount: newVerdictsPersistedCount,
                UpdatedVerdictsCount: updatedVerdictsCount,
                TotalOverlappingNeighborPairs: totalOverlappingNeighborPairs,
                CoveredNeighborPairsCount: coveredNeighborPairsCount,
                UncoveredNeighborPairsCount: uncoveredNeighborPairsCount,
                NeighborPairCoverageRatio: neighborPairCoverageRatio,
                ContradictionsFound: matches.length,
                MalformedPairs: malformedPairs,
                FailedPairs: failedPairs,
                TotalCostUSD: totalCostUSD,
                CostCapOvershootUSD: costCapOvershootUSD,
                StopReason: stopReason,
                StoppedByCostCap: stopReason === 'CostCap',
                StoppedByUnknownCost: stopReason === 'UnknownCost',
                StoppingDiagnostic: stoppingDiagnostic,
                ErrorMessage: fatalErrorMessage,
                DurationMs: Math.max(0, Date.now() - startedAtMs),
                Concurrency: concurrencyResolved.Concurrency,
                ConcurrencySource: concurrencyResolved.Source,
            },
            params.ContextUser,
            params.Provider,
        );
    }

    return {
        GraphID: params.GraphID,
        SettingsUsed: settings,
        ApprovedConceptCount: approvedCount,
        CandidatePairsConsidered: candidatePairsConsidered,
        CandidatePairsEvaluated: candidatePairsEvaluated,
        EvaluatedPairKeys: evaluatedPairKeys,
        AllPairsCount: allPairsCount,
        HitsDroppedBySimilarityFloor: hitsDroppedBySimilarityFloor,
        SkippedExistingPairs: skippedExistingPairs,
        SkippedExistingPairKeys: skippedExistingPairKeys,
        SkippedRejectedUnchangedPairs: skippedRejectedUnchangedPairs,
        SkippedUnchangedVerdictPairs: skippedUnchangedVerdictPairs,
        SkippedUnchangedVerdictPairKeys: skippedUnchangedVerdictPairKeys,
        SkippedNonOverlappingEffectiveDatePairs: skippedNonOverlappingEffectiveDatePairs,
        SkippedConceptStatusChangedCount: skippedConceptStatusChangedCount,
        NewVerdictsPersistedCount: newVerdictsPersistedCount,
        UpdatedVerdictsCount: updatedVerdictsCount,
        TotalOverlappingNeighborPairs: totalOverlappingNeighborPairs,
        CoveredNeighborPairsCount: coveredNeighborPairsCount,
        CoveredNeighborPairKeys: coveredNeighborPairKeys,
        UncoveredNeighborPairsCount: uncoveredNeighborPairsCount,
        NeighborPairCoverageRatio: neighborPairCoverageRatio,
        ContradictionsFound: matches.length,
        Matches: matches,
        MalformedReplyCount: malformedPairs.length,
        MalformedPairs: malformedPairs,
        FailedPairCount: failedPairs.length,
        FailedPairs: failedPairs,
        TotalCostUSD: totalCostUSD,
        CostCapOvershootUSD: costCapOvershootUSD,
        StopReason: stopReason,
        StoppedByCostCap: stopReason === 'CostCap',
        StoppedByUnknownCost: stopReason === 'UnknownCost',
        StoppingDiagnostic: stoppingDiagnostic,
        ...(fatalErrorMessage ? { ErrorMessage: fatalErrorMessage } : {}),
        RunAuditLogID: runAuditLogID,
    };
}

// ─── Private Helpers ──────────────────────────────────────────────────────────

/**
 * Enforces active Canon graph + caller `Use` permission directly inside `RunCanonContradictionSweep`
 * (Finding 1217): refuses missing, inactive, or non-Canon graphs and any caller lacking `Use` access.
 */
async function authorizeActiveCanonGraphForSweep(
    graphID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    if (!graphID || graphID.trim().length === 0) {
        throw new Error('RunCanonContradictionSweep: GraphID is required.');
    }
    if (!contextUser?.ID) {
        throw new Error('RunCanonContradictionSweep: an authenticated ContextUser is required.');
    }
    await GraphEngine.Instance.Config(false, contextUser, provider);
    const meta = await GraphEngine.Instance.EnsureProviderGraphMetadataLoaded(provider, contextUser);
    const graph: MJGraphEntity | undefined = meta.Graphs.find((g) => UUIDsEqual(g.ID, graphID));
    if (!graph || graph.Status !== 'Active' || graph.GraphType !== 'Canon') {
        throw new Error(
            `RunCanonContradictionSweep: graph '${graphID}' was not found, is not Active, or is not a Canon graph (Finding 1217).`,
        );
    }
    const canUse = await GraphEngine.Instance.CanUserUseGraph(contextUser, graph.ID, provider);
    if (!canUse) {
        throw new Error(
            `RunCanonContradictionSweep: caller '${contextUser.ID}' lacks Use permission on Canon graph '${graphID}' (Finding 1217).`,
        );
    }
}

function makePairStopDiagnostic(
    pair: { readonly ConceptA?: CanonContradictionConceptSummary | null; readonly ConceptB?: CanonContradictionConceptSummary | null },
    stage: CanonContradictionStoppingDiagnostic['Stage'],
    promptRunID: string | null,
    error: string,
): CanonContradictionStoppingDiagnostic {
    return {
        ConceptAID: pair.ConceptA?.ID ?? null,
        ConceptAName: pair.ConceptA?.Name ?? null,
        ConceptBID: pair.ConceptB?.ID ?? null,
        ConceptBName: pair.ConceptB?.Name ?? null,
        Stage: stage,
        PromptRunID: promptRunID,
        Error: error,
    };
}

interface PairPersistOutcome {
    readonly Match: CanonContradictionMatch | null;
    readonly SkippedConceptStatusChanged: boolean;
    readonly PersistError: string | null;
    readonly VerdictAction: 'created' | 'updated' | 'skipped' | 'failed';
    readonly VerdictError: string | null;
}

interface PairEvaluationSlot {
    readonly Outcome: JudgePairOutcome;
    readonly PersistPromise: Promise<PairPersistOutcome> | null;
}

async function evaluateCandidatePairsLoop(input: {
    readonly Params: CanonContradictionSweepParams;
    readonly Settings: ResolvedCanonContradictionSweepSettings;
    readonly Concurrency: number;
    readonly EffectiveAIConfigurationID: string | null;
    readonly ConceptEntityID: string;
    readonly ContradictsEdgeTypeID: string;
    readonly CandidatePairs: readonly CandidateContradictionPair[];
    readonly Judge: ICanonContradictionJudge;
    readonly CostTracker: GraphExtractionCostTracker;
    readonly SpendKey: string;
}): Promise<{
    readonly Matches: CanonContradictionMatch[];
    readonly MalformedPairs: CanonContradictionMalformedPair[];
    readonly FailedPairs: CanonContradictionFailedPair[];
    readonly EvaluatedCount: number;
    readonly EvaluatedPairKeys: readonly string[];
    readonly SkippedConceptStatusChangedCount: number;
    readonly NewVerdictsPersistedCount: number;
    readonly UpdatedVerdictsCount: number;
    readonly CoveredPairCount: number;
    readonly CoveredPairKeys: readonly string[];
    readonly TotalCostUSD: number;
    readonly CostCapOvershootUSD: number;
    readonly StopReason: CanonContradictionSweepStopReason;
    readonly StoppingDiagnostic: CanonContradictionStoppingDiagnostic | null;
}> {
    const slots = new Array<PairEvaluationSlot | undefined>(input.CandidatePairs.length);
    let stopReason: CanonContradictionSweepStopReason = 'Completed';
    const spendBudget = new ConcurrentSpendBudget({
        MaxCostUSD: input.Settings.MaxCostUSD,
        GetActualSpend: () => input.CostTracker.GetSpend(input.SpendKey),
        IsCostUnknown: () => Boolean(input.CostTracker.IsCostUnknown?.(input.SpendKey)),
        EstimatedCallCostUSD: input.Params.EstimatedCallCostUSD,
        ShouldAbortWait: () => Boolean(input.Params.Signal?.aborted || stopReason !== 'Completed'),
    });
    const recordStopReason = (reason: CanonContradictionSweepStopReason): void => {
        if (stopReason === 'Completed' || reason === 'Aborted' || (reason === 'UnknownCost' && stopReason === 'CostCap')) {
            stopReason = reason;
            spendBudget.NotifyChange();
        }
    };
    const currentStopTrigger = (): CanonContradictionSweepStopReason | null => {
        if (input.Params.Signal?.aborted) {
            return 'Aborted';
        }
        return checkBudgetStopReason(input.CostTracker, input.SpendKey, input.Settings.MaxCostUSD);
    };

    // Serialize RunInEntityTransaction DB writes per sweep while judging runs concurrently so
    // SQLServerDataProvider / PostgreSQLDataProvider transaction scopes never interleave (#4786).
    let persistTail: Promise<void> = Promise.resolve();
    const withSerializedPersist = async <T>(work: () => Promise<T>): Promise<T> => {
        const previous = persistTail;
        let release!: () => void;
        persistTail = new Promise<void>((resolve) => {
            release = resolve;
        });
        await previous.catch(() => undefined);
        try {
            return await work();
        } finally {
            release();
        }
    };

    await RunWithBoundedConcurrency(
        input.CandidatePairs,
        input.Concurrency,
        async (pair, index) => {
            if (input.Params.Signal?.aborted) {
                recordStopReason('Aborted');
                return;
            }

            const outcome = await judgeCandidatePairWithRetry({
                GraphID: input.Params.GraphID,
                Pair: pair,
                Judge: input.Judge,
                AIConfigurationID: input.EffectiveAIConfigurationID ?? input.Params.AIConfigurationID,
                CostTracker: input.CostTracker,
                SpendKey: input.SpendKey,
                MaxCostUSD: input.Settings.MaxCostUSD,
                SpendBudget: spendBudget,
                ContextUser: input.Params.ContextUser,
                Provider: input.Params.Provider,
                Signal: input.Params.Signal,
            });

            if (outcome.StopReason) {
                recordStopReason(outcome.StopReason);
            } else {
                const postBudget = currentStopTrigger();
                if (postBudget && index + 1 < input.CandidatePairs.length) {
                    recordStopReason(postBudget);
                }
            }

            const persistPromise = outcome.Verdict
                ? withSerializedPersist(async (): Promise<PairPersistOutcome> => {
                      const upsertVerdict = async (): Promise<{
                          readonly Action: 'created' | 'updated' | 'skipped' | 'failed';
                          readonly Error: string | null;
                      }> => {
                          try {
                              const res = await UpsertContradictionSweepVerdict({
                                  GraphID: input.Params.GraphID,
                                  ConceptA: pair.ConceptA,
                                  ConceptB: pair.ConceptB,
                                  Verdict: outcome.Verdict!,
                                  AIConfigurationID: input.EffectiveAIConfigurationID,
                                  PromptRunID: outcome.PromptRunID,
                                  ExistingVerdictID: pair.ExistingVerdictID,
                                  ContextUser: input.Params.ContextUser,
                                  Provider: input.Params.Provider,
                              });
                              return { Action: res?.Action ?? 'skipped', Error: null };
                          } catch (err: unknown) {
                              const msg = err instanceof Error ? err.message : String(err);
                              return { Action: 'failed', Error: msg };
                          }
                      };

                      if (outcome.Verdict!.Verdict === 'contradicts') {
                          let persisted: CanonContradictionMatch | null = null;
                          try {
                              persisted = await PersistProposedContradiction({
                                  GraphID: input.Params.GraphID,
                                  ConceptEntityID: input.ConceptEntityID,
                                  ContradictsEdgeTypeID: input.ContradictsEdgeTypeID,
                                  Pair: pair,
                                  Verdict: outcome.Verdict!,
                                  ProposingModelID: outcome.ModelID ?? null,
                                  ProposingPromptRunID: outcome.PromptRunID ?? null,
                                  RequestForUserID: input.Params.RequestForUserID ?? null,
                                  ContextUser: input.Params.ContextUser,
                                  Provider: input.Params.Provider,
                              });
                          } catch (err: unknown) {
                              return {
                                  Match: null,
                                  SkippedConceptStatusChanged: false,
                                  PersistError: err instanceof Error ? err.message : String(err),
                                  VerdictAction: 'skipped',
                                  VerdictError: null,
                              };
                          }
                          if (!persisted) {
                              return {
                                  Match: null,
                                  SkippedConceptStatusChanged: true,
                                  PersistError: null,
                                  VerdictAction: 'skipped',
                                  VerdictError: null,
                              };
                          }
                          const verdictRes = await upsertVerdict();
                          return {
                              Match: persisted,
                              SkippedConceptStatusChanged: false,
                              PersistError: null,
                              VerdictAction: verdictRes.Action,
                              VerdictError: verdictRes.Error,
                          };
                      }

                      const verdictRes = await upsertVerdict();
                      return {
                          Match: null,
                          SkippedConceptStatusChanged: false,
                          PersistError: null,
                          VerdictAction: verdictRes.Action,
                          VerdictError: verdictRes.Error,
                      };
                  })
                : null;

            slots[index] = {
                Outcome: outcome,
                PersistPromise: persistPromise,
            };
        },
        {
            ShouldStop: () => {
                if (input.Params.Signal?.aborted) {
                    recordStopReason('Aborted');
                    return true;
                }
                if (input.CostTracker.IsCostUnknown?.(input.SpendKey)) {
                    recordStopReason('UnknownCost');
                    return true;
                }
                if (spendBudget.IsExhausted()) {
                    recordStopReason('CostCap');
                    return true;
                }
                return stopReason !== 'Completed';
            },
        },
    );

    const matches: CanonContradictionMatch[] = [];
    const malformedPairs: CanonContradictionMalformedPair[] = [];
    const failedPairs: CanonContradictionFailedPair[] = [];
    const evaluatedPairKeys = new Set<string>();
    const coveredPairKeys = new Set<string>();
    let evaluatedCount = 0;
    let skippedConceptStatusChangedCount = 0;
    let newVerdictsPersistedCount = 0;
    let updatedVerdictsCount = 0;
    let totalCostUSD = 0;
    let firstUnfilledPairIdx: number | null = null;
    let lastAttemptedPairIdx: number | null = null;
    let explicitStopSlot: { readonly Index: number; readonly Outcome: JudgePairOutcome } | null = null;

    for (let i = 0; i < input.CandidatePairs.length; i++) {
        const slot = slots[i];
        if (!slot) {
            if (firstUnfilledPairIdx === null) {
                firstUnfilledPairIdx = i;
            }
            continue;
        }
        lastAttemptedPairIdx = i;
        const pair = input.CandidatePairs[i];
        const outcome = slot.Outcome;
        totalCostUSD = Number((totalCostUSD + outcome.SpendUSD).toFixed(6));

        if (outcome.MalformedError) {
            malformedPairs.push({
                ConceptAID: pair.ConceptA.ID,
                ConceptBID: pair.ConceptB.ID,
                PromptRunID: outcome.PromptRunID,
                Error: outcome.MalformedError,
            });
            LogWarning(`CanonContradictionSweep: continuing after malformed judge reply for pair (${pair.ConceptA.ID}, ${pair.ConceptB.ID}): ${outcome.MalformedError}`);
        }

        if (outcome.FailedError) {
            failedPairs.push({
                ConceptAID: pair.ConceptA.ID,
                ConceptBID: pair.ConceptB.ID,
                Stage: 'judge',
                PromptRunID: outcome.PromptRunID,
                Error: outcome.FailedError,
            });
            LogError(`CanonContradictionSweep: continuing after judge failure for pair (${pair.ConceptA.ID}, ${pair.ConceptB.ID}): ${outcome.FailedError}`);
        }

        if (outcome.Verdict) {
            evaluatedCount++;
            evaluatedPairKeys.add(pair.Key);
            const persistRes = slot.PersistPromise ? await slot.PersistPromise : null;
            if (persistRes?.PersistError) {
                failedPairs.push({
                    ConceptAID: pair.ConceptA.ID,
                    ConceptBID: pair.ConceptB.ID,
                    Stage: 'persist',
                    PromptRunID: outcome.PromptRunID,
                    Error: persistRes.PersistError,
                });
                LogError(`CanonContradictionSweep: continuing after persist failure for pair (${pair.ConceptA.ID}, ${pair.ConceptB.ID}): ${persistRes.PersistError}`);
            } else if (persistRes?.SkippedConceptStatusChanged) {
                skippedConceptStatusChangedCount++;
            } else {
                if (persistRes?.Match) {
                    matches.push(persistRes.Match);
                }
                if (persistRes?.VerdictError) {
                    failedPairs.push({
                        ConceptAID: pair.ConceptA.ID,
                        ConceptBID: pair.ConceptB.ID,
                        Stage: 'verdict',
                        PromptRunID: outcome.PromptRunID,
                        Error: persistRes.VerdictError,
                    });
                    LogError(
                        `CanonContradictionSweep: continuing after verdict persistence failure for pair (${pair.ConceptA.ID}, ${pair.ConceptB.ID}): ${persistRes.VerdictError}`,
                    );
                } else {
                    if (persistRes?.VerdictAction === 'created') newVerdictsPersistedCount++;
                    else if (persistRes?.VerdictAction === 'updated') updatedVerdictsCount++;
                    if (persistRes && persistRes.VerdictAction !== 'failed') {
                        coveredPairKeys.add(pair.Key);
                    }
                }
            }
        }

        if (outcome.StopReason && !explicitStopSlot) {
            explicitStopSlot = { Index: i, Outcome: outcome };
        }
    }

    const getStopReason = (): CanonContradictionSweepStopReason => stopReason;
    // Reconcile final StopReason when CostCap was reached with zero remaining unjudged pairs (Finding 1254).
    const anyUnjudgedPairRemains = firstUnfilledPairIdx !== null || explicitStopSlot?.Outcome.Verdict === null;
    const rawStopReason = getStopReason();
    const finalStopReason: CanonContradictionSweepStopReason =
        rawStopReason === 'CostCap' && !anyUnjudgedPairRemains ? 'Completed' : rawStopReason;

    let stoppingDiagnostic: CanonContradictionStoppingDiagnostic | null = null;
    if (finalStopReason !== 'Completed') {
        if (explicitStopSlot && (explicitStopSlot.Outcome.StopReason === finalStopReason || firstUnfilledPairIdx === null)) {
            const pair = input.CandidatePairs[explicitStopSlot.Index];
            const out = explicitStopSlot.Outcome;
            const msg =
                out.StopError ??
                out.FailedError ??
                out.MalformedError ??
                (out.StopReason === 'CostCap'
                    ? `Cumulative spend $${input.CostTracker.GetSpend(input.SpendKey).toFixed(6)} reached MaxCostUSD $${input.Settings.MaxCostUSD.toFixed(2)} before judging pair (${pair.ConceptA.Name}, ${pair.ConceptB.Name}); cap is checked before each call.`
                    : out.StopReason === 'UnknownCost'
                      ? `Judge call for pair (${pair.ConceptA.Name}, ${pair.ConceptB.Name}) produced unknown USD cost (PromptRunID=${out.PromptRunID ?? 'none'}).`
                      : `Sweep stopped (${finalStopReason}) on pair (${pair.ConceptA.Name}, ${pair.ConceptB.Name}).`);
            stoppingDiagnostic = makePairStopDiagnostic(
                pair,
                finalStopReason === 'CostCap' ? 'budget' : 'judge',
                out.PromptRunID,
                msg,
            );
        } else {
            const targetIdx = firstUnfilledPairIdx ?? lastAttemptedPairIdx ?? 0;
            const pair = input.CandidatePairs[targetIdx];
            if (pair) {
                const spendSoFar = input.CostTracker.GetSpend(input.SpendKey);
                const msg =
                    finalStopReason === 'CostCap'
                        ? `Cumulative spend $${spendSoFar.toFixed(6)} reached MaxCostUSD $${input.Settings.MaxCostUSD.toFixed(2)} before judging pair (${pair.ConceptA.Name}, ${pair.ConceptB.Name}); cap is checked before each call.`
                        : finalStopReason === 'UnknownCost'
                          ? `CostTracker marked UnknownCost before judging pair (${pair.ConceptA.Name}, ${pair.ConceptB.Name}).`
                          : `Sweep stopped (${finalStopReason}) before judging pair (${pair.ConceptA.Name}, ${pair.ConceptB.Name}).`;
                stoppingDiagnostic = makePairStopDiagnostic(
                    pair,
                    finalStopReason === 'CostCap' ? 'budget' : 'judge',
                    null,
                    msg,
                );
            }
        }
    }

    const effectiveSpendUSD = Math.max(totalCostUSD, input.CostTracker.GetSpend(input.SpendKey));
    return {
        Matches: matches,
        MalformedPairs: malformedPairs,
        FailedPairs: failedPairs,
        EvaluatedCount: evaluatedCount,
        EvaluatedPairKeys: Array.from(evaluatedPairKeys).sort(),
        SkippedConceptStatusChangedCount: skippedConceptStatusChangedCount,
        NewVerdictsPersistedCount: newVerdictsPersistedCount,
        UpdatedVerdictsCount: updatedVerdictsCount,
        CoveredPairCount: coveredPairKeys.size,
        CoveredPairKeys: Array.from(coveredPairKeys).sort(),
        TotalCostUSD: totalCostUSD,
        CostCapOvershootUSD: ComputeCostCapOvershootUSD(effectiveSpendUSD, input.Settings.MaxCostUSD),
        StopReason: finalStopReason,
        StoppingDiagnostic: stoppingDiagnostic,
    };
}

function checkBudgetStopReason(
    costTracker: GraphExtractionCostTracker,
    spendKey: string,
    maxCostUSD: number,
): CanonContradictionSweepStopReason | null {
    if (costTracker.IsCostUnknown?.(spendKey)) return 'UnknownCost';
    if (costTracker.GetSpend(spendKey) >= maxCostUSD) return 'CostCap';
    return null;
}

type ApprovedConceptRow = Pick<
    MJGraphConceptEntity,
    'ID' | 'GraphID' | 'Name' | 'ConceptType' | 'ConceptTypeID' | 'Description' | 'Specification' | 'AuthorityTier' | 'AuthorityTierID' | 'Synonyms' | 'Status' | 'EffectiveFrom' | 'EffectiveTo' | '__mj_UpdatedAt'
>;

async function loadApprovedGraphConcepts(graphID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<CanonContradictionConceptSummary[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const results: CanonContradictionConceptSummary[] = [];
    const seen = new UUIDSet();
    for (let startRow = 0; ; startRow += CONCEPT_PAGE_SIZE) {
        const res = await rv.RunView<ApprovedConceptRow>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY,
                Fields: ['ID', 'GraphID', 'Name', 'ConceptType', 'ConceptTypeID', 'Description', 'Specification', 'AuthorityTier', 'AuthorityTierID', 'Synonyms', 'Status', 'EffectiveFrom', 'EffectiveTo', '__mj_UpdatedAt'],
                ExtraFilter: WhereEqual({ GraphID: graphID, Status: 'Approved' }),
                OrderBy: 'ID ASC',
                StartRow: startRow,
                MaxRows: CONCEPT_PAGE_SIZE,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            const msg = `RunCanonContradictionSweep failed loading Approved concepts for graph '${graphID}': ${res.ErrorMessage}`;
            LogError(msg);
            throw new Error(msg);
        }
        const page = res.Results ?? [];
        for (const row of page) {
            if (row.Status !== 'Approved' || !UUIDsEqual(row.GraphID, graphID) || seen.Has(row.ID)) continue;
            seen.Add(row.ID);
            results.push({
                ID: row.ID,
                GraphID: row.GraphID,
                Name: row.Name,
                ConceptType: row.ConceptType ?? 'Term',
                ConceptTypeID: row.ConceptTypeID ?? null,
                Description: row.Description ?? null,
                Specification: row.Specification ?? null,
                AuthorityTier: row.AuthorityTier ?? null,
                AuthorityTierID: row.AuthorityTierID ?? null,
                Synonyms: NormalizeContradictionConceptSynonyms(row.Synonyms),
                Status: row.Status,
                EffectiveFrom: row.EffectiveFrom ?? null,
                EffectiveTo: row.EffectiveTo ?? null,
                UpdatedAt: row.__mj_UpdatedAt ?? null,
            });
        }
        if (page.length < CONCEPT_PAGE_SIZE) return results;
    }
}

async function filterApprovedConceptsForCallerVisibility(
    concepts: readonly CanonContradictionConceptSummary[],
    readability: CanonContradictionReadabilityContext,
): Promise<CanonContradictionConceptSummary[]> {
    const seeds: ExistingGraphConceptSeed[] = concepts.map((c) => ({
        ConceptID: c.ID,
        Name: c.Name,
        ConceptType: c.ConceptType,
        Synonyms: [...c.Synonyms],
        Description: c.Description,
        Specification: c.Specification,
        Status: c.Status,
    }));
    const readableSeeds = await FilterReadableConcepts(readability.Section, seeds, readability.OverlayConfig, readability.Run, readability.Store, readability.StageContext);
    const readableIDs = new UUIDSet(readableSeeds.map((s) => s.ConceptID));
    return concepts.filter((c) => readableIDs.Has(c.ID));
}

async function resolveContradictsEdgeTypeID(graphID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<string> {
    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphEdgeTypeEntity, 'ID' | 'Name' | 'GraphID' | 'AllowStored'>>(
        { EntityName: GRAPH_EDGE_TYPES_ENTITY, Fields: ['ID', 'Name', 'GraphID', 'AllowStored'], ResultType: 'simple' },
        contextUser,
    );
    if (!res.Success) {
        const msg = `RunCanonContradictionSweep failed loading '${GRAPH_EDGE_TYPES_ENTITY}': ${res.ErrorMessage}`;
        LogError(msg);
        throw new Error(msg);
    }
    const targetName = NormalizeGraphEdgeTypeName(CONTRADICTS_EDGE_TYPE_NAME);
    const matching = (res.Results ?? []).filter(
        (r) => r.AllowStored !== false && NormalizeGraphEdgeTypeName(r.Name) === targetName && (!r.GraphID || UUIDsEqual(r.GraphID, graphID)),
    );
    const resolved = matching.find((r) => Boolean(r.GraphID && UUIDsEqual(r.GraphID, graphID))) ?? matching[0];
    if (!resolved) throw new Error(`RunCanonContradictionSweep could not find stored edge type '${CONTRADICTS_EDGE_TYPE_NAME}'.`);
    return resolved.ID;
}

type ContradictionEdgeRow = Pick<MJGraphEdgeEntity, 'ID' | 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID' | 'Status' | 'Attributes' | '__mj_UpdatedAt'>;

async function loadExistingContradictionEdges(
    graphID: string,
    contradictsEdgeTypeID: string,
    conceptEntityID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<Map<string, ExistingContradictionEdgeInfo>> {
    const rv = RunView.FromMetadataProvider(provider);
    const byPairKey = new Map<string, ExistingContradictionEdgeInfo>();
    const filter = WhereEqual({ GraphID: graphID, EdgeTypeID: contradictsEdgeTypeID, SourceEntityID: conceptEntityID, TargetEntityID: conceptEntityID });
    for (let startRow = 0; ; startRow += EDGE_PAGE_SIZE) {
        const res = await rv.RunView<ContradictionEdgeRow>(
            { EntityName: GRAPH_EDGES_ENTITY, Fields: ['ID', 'SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID', 'Status', 'Attributes', '__mj_UpdatedAt'], ExtraFilter: filter, OrderBy: 'ID ASC', StartRow: startRow, MaxRows: EDGE_PAGE_SIZE, ResultType: 'simple', BypassCache: true },
            contextUser,
        );
        if (!res.Success) {
            const msg = `RunCanonContradictionSweep failed reading existing Contradicts edges for graph '${graphID}': ${res.ErrorMessage}`;
            LogError(msg);
            throw new Error(msg);
        }
        const page = res.Results ?? [];
        for (const row of page) {
            if (!UUIDsEqual(row.SourceEntityID, conceptEntityID) || !UUIDsEqual(row.TargetEntityID, conceptEntityID)) continue;
            if (!row.SourceRecordID || !row.TargetRecordID) continue;
            const pairKey = BuildCanonicalConceptPairKey(row.SourceRecordID, row.TargetRecordID);
            byPairKey.set(pairKey, {
                EdgeID: row.ID,
                Status: row.Status,
                UpdatedAtMs: ParseOptionalTimestampMs(row.__mj_UpdatedAt) ?? 0,
                Attributes: row.Attributes ?? null,
            });
        }
        if (page.length < EDGE_PAGE_SIZE) return byPairKey;
    }
}

async function collectUniqueCandidatePairs(params: {
    readonly GraphID: string;
    readonly ApprovedConcepts: readonly CanonContradictionConceptSummary[];
    readonly ExistingEdges: ReadonlyMap<string, ExistingContradictionEdgeInfo>;
    readonly ExistingVerdicts: ReadonlyMap<string, ExistingContradictionVerdictInfo>;
    readonly AIConfigurationID: string | null;
    readonly NeighborFinder: ICanonContradictionNeighborFinder;
    readonly Settings: ResolvedCanonContradictionSweepSettings;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Signal?: AbortSignal;
    readonly OnQueryConcept?: (concept: CanonContradictionConceptSummary) => void;
}): Promise<CandidateCollectionSummary> {
    const approvedByID = new UUIDMap<CanonContradictionConceptSummary>(params.ApprovedConcepts.map((c) => [c.ID, c] as const));
    const pairByKey = new Map<string, CandidateContradictionPair>();
    const overlappingNeighborPairKeys = new Set<string>();
    const skippedActiveKeys = new Set<string>();
    const skippedRejectedKeys = new Set<string>();
    const skippedUnchangedVerdictKeys = new Set<string>();
    const skippedNonOverlappingKeys = new Set<string>();
    let hitsDroppedBySimilarityFloor = 0;
    let abortedDuringCollection = false;
    let abortedAtConcept: CanonContradictionConceptSummary | null = null;

    for (const concept of params.ApprovedConcepts) {
        if (params.Signal?.aborted) {
            abortedDuringCollection = true;
            abortedAtConcept = concept;
            break;
        }
        params.OnQueryConcept?.(concept);
        const rawHits = await params.NeighborFinder.FindNearestNeighbors({
            GraphID: params.GraphID,
            Concept: concept,
            TopK: params.Settings.TopK,
            MinSimilarity: params.Settings.MinSimilarity,
            OverfetchFactor: params.Settings.OverfetchFactor,
            ContextUser: params.ContextUser,
            Provider: params.Provider,
            Signal: params.Signal,
        });
        hitsDroppedBySimilarityFloor += params.NeighborFinder.ConsumeLastDroppedBySimilarityCount?.() ?? 0;

        let acceptedForConcept = 0;
        for (const hit of rawHits) {
            if (acceptedForConcept >= params.Settings.TopK) break;
            if (UUIDsEqual(hit.ConceptID, concept.ID)) continue;
            if (!Number.isFinite(hit.Similarity) || hit.Similarity < params.Settings.MinSimilarity) {
                hitsDroppedBySimilarityFloor++;
                continue;
            }
            const neighbor = approvedByID.Get(hit.ConceptID);
            if (!neighbor) continue;
            acceptedForConcept++;

            const pairKey = BuildCanonicalConceptPairKey(concept.ID, neighbor.ID);
            if (!DoEffectiveDateRangesOverlap(concept, neighbor)) {
                skippedNonOverlappingKeys.add(pairKey);
                continue;
            }
            overlappingNeighborPairKeys.add(pairKey);

            const edgeDecision = EvaluateExistingContradictionEdge(params.ExistingEdges.get(pairKey), concept, neighbor);
            if (edgeDecision.Skip) {
                if (edgeDecision.Reason === 'RejectedUnchanged') skippedRejectedKeys.add(pairKey);
                else skippedActiveKeys.add(pairKey);
                continue;
            }

            const verdictDecision = EvaluateStoredContradictionVerdict(
                params.ExistingVerdicts.get(pairKey),
                concept,
                neighbor,
                params.AIConfigurationID,
            );
            if (verdictDecision.Skip) {
                skippedUnchangedVerdictKeys.add(pairKey);
                continue;
            }

            const [first, second] = NormalizeUUID(concept.ID) <= NormalizeUUID(neighbor.ID) ? [concept, neighbor] : [neighbor, concept];
            const prev = pairByKey.get(pairKey);
            if (!prev || hit.Similarity > prev.Similarity) {
                pairByKey.set(pairKey, {
                    Key: pairKey,
                    ConceptA: first,
                    ConceptB: second,
                    Similarity: hit.Similarity,
                    ReopenRejectedEdgeID: edgeDecision.ReopenRejectedEdgeID,
                    ExistingVerdictID: verdictDecision.ExistingVerdictID,
                });
            }
        }
    }

    const candidatePairs = Array.from(pairByKey.values()).sort((a, b) => b.Similarity - a.Similarity || a.Key.localeCompare(b.Key));
    const skippedExistingPairKeys = Array.from(new Set([...skippedActiveKeys, ...skippedRejectedKeys])).sort();
    const skippedUnchangedVerdictPairKeys = Array.from(skippedUnchangedVerdictKeys).sort();
    return {
        CandidatePairs: candidatePairs,
        HitsDroppedBySimilarityFloor: hitsDroppedBySimilarityFloor,
        SkippedExistingPairs: skippedExistingPairKeys.length,
        SkippedExistingPairKeys: skippedExistingPairKeys,
        SkippedRejectedUnchangedPairs: skippedRejectedKeys.size,
        SkippedUnchangedVerdictPairs: skippedUnchangedVerdictPairKeys.length,
        SkippedUnchangedVerdictPairKeys: skippedUnchangedVerdictPairKeys,
        SkippedNonOverlappingEffectiveDatePairs: skippedNonOverlappingKeys.size,
        TotalOverlappingNeighborPairs: overlappingNeighborPairKeys.size,
        AbortedDuringCollection: abortedDuringCollection,
        AbortedAtConcept: abortedAtConcept,
    };
}

interface JudgePairOutcome {
    readonly Verdict: ValidatedCanonContradictionVerdict | null;
    readonly SpendUSD: number;
    readonly StopReason: CanonContradictionSweepStopReason | null;
    readonly ModelID?: string | null;
    readonly PromptRunID: string | null;
    readonly MalformedError?: string;
    readonly FailedError?: string;
    readonly StopError?: string;
}

async function judgeCandidatePairWithRetry(params: {
    readonly GraphID: string;
    readonly Pair: CandidateContradictionPair;
    readonly Judge: ICanonContradictionJudge;
    readonly AIConfigurationID?: string | null;
    readonly CostTracker: GraphExtractionCostTracker;
    readonly SpendKey: string;
    readonly MaxCostUSD: number;
    readonly SpendBudget: ConcurrentSpendBudget;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Signal?: AbortSignal;
}): Promise<JudgePairOutcome> {
    let spendUSD = 0;
    const mapAcquireStop = (kind: 'aborted' | 'unknown_cost' | 'cost_cap'): CanonContradictionSweepStopReason =>
        kind === 'aborted' ? 'Aborted' : kind === 'unknown_cost' ? 'UnknownCost' : 'CostCap';

    for (let attempt = 0; attempt <= MAX_TRANSIENT_JUDGE_RETRIES; attempt++) {
        const reservation = await params.SpendBudget.AcquireReservation(params.Signal);
        if (reservation.Kind !== 'acquired') {
            const stopReason = mapAcquireStop(reservation.Kind);
            const stopError =
                reservation.Kind === 'aborted'
                    ? `Sweep aborted before attempt ${attempt + 1} for pair (${params.Pair.ConceptA.Name}, ${params.Pair.ConceptB.Name}).`
                    : reservation.Kind === 'cost_cap'
                      ? `Cumulative spend $${params.CostTracker.GetSpend(params.SpendKey).toFixed(6)} reached MaxCostUSD $${params.MaxCostUSD.toFixed(2)} before judging pair (${params.Pair.ConceptA.Name}, ${params.Pair.ConceptB.Name}).`
                      : `CostTracker marked UnknownCost before judging pair (${params.Pair.ConceptA.Name}, ${params.Pair.ConceptB.Name}).`;
            return { Verdict: null, SpendUSD: spendUSD, StopReason: stopReason, PromptRunID: null, StopError: stopError };
        }

        let observedCallCost: number | null | undefined;
        let response: CanonContradictionJudgeResponse | undefined;
        let postStop: CanonContradictionSweepStopReason | null = null;
        let unknownCostMsg: string | undefined;
        let catchOutcome: JudgePairOutcome | undefined;
        let shouldRetry = false;
        try {
            response = await params.Judge.JudgePair({
                GraphID: params.GraphID,
                ConceptA: params.Pair.ConceptA,
                ConceptB: params.Pair.ConceptB,
                Similarity: params.Pair.Similarity,
                AIConfigurationID: params.AIConfigurationID,
                ContextUser: params.ContextUser,
                Provider: params.Provider,
                Signal: params.Signal,
            });
            observedCallCost = response.CostUSD;
            const recorded = recordJudgeSpend(response.CostUSD, params.CostTracker, params.SpendKey);
            spendUSD = Number((spendUSD + recorded.DeltaUSD).toFixed(6));
            postStop = recorded.CostUnknown ? 'UnknownCost' : null;
            if (postStop) {
                unknownCostMsg = `Judge call for pair (${params.Pair.ConceptA.Name}, ${params.Pair.ConceptB.Name}) returned unknown USD cost (PromptRunID=${response.PromptRunID ?? 'none'}).`;
            }
        } catch (err) {
            if (err instanceof GraphModelExtractionError || err instanceof TransientGraphModelExtractionError) {
                if (err.CostUSD !== undefined || err.PromptRunID !== null) {
                    observedCallCost = err.CostUSD;
                    const recorded = recordJudgeSpend(err.CostUSD, params.CostTracker, params.SpendKey);
                    spendUSD = Number((spendUSD + recorded.DeltaUSD).toFixed(6));
                    if (recorded.CostUnknown) {
                        catchOutcome = {
                            Verdict: null,
                            SpendUSD: spendUSD,
                            StopReason: 'UnknownCost',
                            PromptRunID: err.PromptRunID,
                            FailedError: err.message,
                            StopError: err.message,
                        };
                    }
                }
            }
            if (!catchOutcome) {
                if (err instanceof TransientGraphModelExtractionError && attempt < MAX_TRANSIENT_JUDGE_RETRIES) {
                    shouldRetry = true;
                } else if (err instanceof GraphModelExtractionError) {
                    catchOutcome = { Verdict: null, SpendUSD: spendUSD, StopReason: null, PromptRunID: err.PromptRunID, MalformedError: err.message };
                } else {
                    const errPromptRunID = err instanceof TransientGraphModelExtractionError ? err.PromptRunID : null;
                    const errMsg = err instanceof Error ? err.message : String(err);
                    catchOutcome = { Verdict: null, SpendUSD: spendUSD, StopReason: null, PromptRunID: errPromptRunID, FailedError: errMsg };
                }
            }
        } finally {
            reservation.Release(observedCallCost);
        }

        if (catchOutcome) return catchOutcome;
        if (shouldRetry || !response) continue;

        const validated = ValidateCanonContradictionPayload(response.RawPayload);
        if (!validated.Valid || !validated.Verdict) {
            // Finding 603: record malformed reply against this pair and continue the sweep.
            return {
                Verdict: null,
                SpendUSD: spendUSD,
                StopReason: postStop,
                PromptRunID: response.PromptRunID,
                MalformedError: validated.Error ?? 'invalid JSON',
                ...(unknownCostMsg ? { StopError: `${unknownCostMsg} Malformed output: ${validated.Error ?? 'invalid JSON'}` } : {}),
            };
        }
        return {
            Verdict: validated.Verdict,
            SpendUSD: spendUSD,
            StopReason: postStop,
            ModelID: response.ModelID ?? null,
            PromptRunID: response.PromptRunID,
            ...(unknownCostMsg ? { StopError: unknownCostMsg } : {}),
        };
    }
    return { Verdict: null, SpendUSD: spendUSD, StopReason: null, PromptRunID: null };
}

function recordJudgeSpend(
    costUSD: number | null | undefined,
    costTracker: GraphExtractionCostTracker,
    spendKey: string,
): { readonly DeltaUSD: number; readonly CostUnknown: boolean } {
    if (costUSD === null || costUSD === undefined || !Number.isFinite(costUSD) || costUSD < 0) {
        costTracker.MarkCostUnknown?.(spendKey);
        return { DeltaUSD: 0, CostUnknown: true };
    }
    costTracker.AddSpend(spendKey, costUSD);
    return { DeltaUSD: costUSD, CostUnknown: false };
}
