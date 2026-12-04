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

import { type IMetadataProvider, LogError, LogWarning, RunInEntityTransaction, RunView, type UserInfo } from '@memberjunction/core';
import {
    CanonicalizeUndirectedEdgeEndpoints,
    FormatNeutralProposalReviewRequestText,
    HasProposalLedgerEntity,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type MJGraphEdgeTypeEntity,
    NormalizeGraphEdgeTypeName,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
} from '@memberjunction/core-entities';
import { NormalizeUUID, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    type ExistingGraphConceptSeed,
    type GraphExtractionSectionInput,
    GraphModelExtractionError,
    type ResolvedGraphOverlayConfig,
    type StageContext,
    TransientGraphModelExtractionError,
} from '@memberjunction/content-pipeline-base';
import { WhereEqual } from '../Filters.js';
import { AssertPipelineProposerStatus } from '../stages/EntityGraphProposalBridge.js';
import { CreateGraphExtractionCostTracker, type GraphExtractionCostTracker } from '../stages/GraphExtractionCostTracker.js';
import type { IGraphOverlayStore } from '../stages/GraphStage.js';
import type { ExtractionRunState } from '../stages/GraphStageRunState.js';
import { FilterReadableConcepts } from '../stages/GraphStageSectionPersister.js';
import {
    BuildCanonicalConceptPairKey,
    DoEffectiveDateRangesOverlap,
    EvaluateExistingContradictionEdge,
    ParseOptionalTimestampMs,
    PersistCanonContradictionSweepRunRecord,
    ResolveCanonContradictionSweepSettings,
    ValidateCanonContradictionPayload,
    type CanonContradictionMalformedPair,
    type CanonContradictionSweepStopReason,
    type ExistingContradictionEdgeInfo,
    type ResolvedCanonContradictionSweepSettings,
    type ValidatedCanonContradictionVerdict,
} from './CanonContradictionSweepHelpers.js';
import {
    CanonVectorContradictionNeighborFinder,
    ManagedPromptCanonContradictionJudge,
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
    DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME,
    DEFAULT_CONTRADICTION_SWEEP_MAX_COST_USD,
    DEFAULT_CONTRADICTION_SWEEP_MIN_SIMILARITY,
    DEFAULT_CONTRADICTION_SWEEP_OVERFETCH_FACTOR,
    DEFAULT_CONTRADICTION_SWEEP_TOP_K,
    DoEffectiveDateRangesOverlap,
    EvaluateExistingContradictionEdge,
    PersistCanonContradictionSweepRunRecord,
    ResolveCanonContradictionSweepSettings,
    ValidateCanonContradictionPayload,
    type CanonContradictionMalformedPair,
    type CanonContradictionSweepSettingOverrides,
    type CanonContradictionSweepStopReason,
    type CanonContradictionValidationResult,
    type CanonContradictionVerdict,
    type ConceptTemporalFields,
    type ContradictionSweepRunRecordInput,
    type ExistingContradictionEdgeInfo,
    type ExistingEdgeSkipDecision,
    type ResolvedCanonContradictionSweepSettings,
    type ValidatedCanonContradictionVerdict,
} from './CanonContradictionSweepHelpers.js';
export {
    CONTRADICTION_DETECTION_PROMPT_NAME,
    CanonVectorContradictionNeighborFinder,
    ManagedPromptCanonContradictionJudge,
    type CanonContradictionConceptSummary,
    type CanonContradictionJudgeRequest,
    type CanonContradictionJudgeResponse,
    type CanonContradictionNeighborHit,
    type CanonContradictionNeighborQuery,
    type ICanonContradictionJudge,
    type ICanonContradictionNeighborFinder,
} from './CanonContradictionSweepProviders.js';

const DEFAULT_CONTRADICTION_EDGE_WEIGHT = 0.9; // High-priority review signal weight for proposed Contradicts edges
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
    readonly AIConfigurationID?: string | null;
    readonly RequestForUserID?: string | null;
    readonly CostTracker?: GraphExtractionCostTracker;
    readonly SpendKey?: string;
    readonly NeighborFinder?: ICanonContradictionNeighborFinder;
    readonly Judge?: ICanonContradictionJudge;
    readonly ReadabilityContext?: CanonContradictionReadabilityContext;
    readonly Signal?: AbortSignal;
}

/** One confirmed contradiction written by {@link RunCanonContradictionSweep}. */
export interface CanonContradictionMatch {
    readonly ConceptAID: string;
    readonly ConceptBID: string;
    readonly Similarity: number;
    readonly Confidence: number;
    readonly Reason: string;
    readonly HigherAuthorityNote?: string;
    readonly EdgeID: string;
    readonly ProposalID: string;
    readonly ApprovalRequestID: string;
}

/** Structured summary returned by {@link RunCanonContradictionSweep} and persisted to `MJ: Audit Logs` (Finding 603). */
export interface CanonContradictionSweepResult {
    readonly GraphID: string;
    readonly SettingsUsed: ResolvedCanonContradictionSweepSettings;
    readonly ApprovedConceptCount: number;
    readonly CandidatePairsConsidered: number;
    readonly CandidatePairsEvaluated: number;
    readonly AllPairsCount: number;
    readonly HitsDroppedBySimilarityFloor: number;
    readonly SkippedExistingPairs: number;
    readonly SkippedRejectedUnchangedPairs: number;
    readonly SkippedNonOverlappingEffectiveDatePairs: number;
    readonly ContradictionsFound: number;
    readonly Matches: readonly CanonContradictionMatch[];
    readonly MalformedReplyCount: number;
    readonly MalformedPairs: readonly CanonContradictionMalformedPair[];
    readonly TotalCostUSD: number;
    readonly StopReason: CanonContradictionSweepStopReason;
    readonly StoppedByCostCap: boolean;
    readonly StoppedByUnknownCost: boolean;
    readonly RunAuditLogID: string | null;
}

interface CandidateContradictionPair {
    readonly Key: string;
    readonly ConceptA: CanonContradictionConceptSummary;
    readonly ConceptB: CanonContradictionConceptSummary;
    readonly Similarity: number;
    readonly ReplaceRejectedEdgeID: string | null;
}

interface CandidateCollectionSummary {
    readonly CandidatePairs: CandidateContradictionPair[];
    readonly HitsDroppedBySimilarityFloor: number;
    readonly SkippedExistingPairs: number;
    readonly SkippedRejectedUnchangedPairs: number;
    readonly SkippedNonOverlappingEffectiveDatePairs: number;
}

/**
 * Runs a vector-neighbor contradiction sweep across all `Approved` concepts in `params.GraphID`
 * (D37, D63, Frozen Test #8, Findings 602–605, 612–613).
 */
export async function RunCanonContradictionSweep(params: CanonContradictionSweepParams): Promise<CanonContradictionSweepResult> {
    const startedAtMs = Date.now();
    const settings = await ResolveCanonContradictionSweepSettings(
        {
            TopK: params.TopK,
            MinSimilarity: params.MinSimilarity,
            OverfetchFactor: params.OverfetchFactor,
            MaxCostUSD: params.MaxCostUSD,
        },
        params.ContextUser,
        params.Provider,
    );
    const costTracker = params.CostTracker ?? CreateGraphExtractionCostTracker();
    const spendKey = params.SpendKey ?? `canon:contradiction-sweep:${NormalizeUUID(params.GraphID)}`;
    const neighborFinder = params.NeighborFinder ?? new CanonVectorContradictionNeighborFinder();
    const judge = params.Judge ?? new ManagedPromptCanonContradictionJudge();

    let approvedConcepts = await loadApprovedGraphConcepts(params.GraphID, params.ContextUser, params.Provider);
    if (params.ReadabilityContext && approvedConcepts.length > 0) {
        approvedConcepts = await filterApprovedConceptsForCallerVisibility(approvedConcepts, params.ReadabilityContext);
    }

    const approvedCount = approvedConcepts.length;
    const allPairsCount = (approvedCount * (approvedCount - 1)) / 2;
    if (approvedCount < 2) {
        return finalizeAndPersistSweepResult({
            GraphID: params.GraphID,
            SettingsUsed: settings,
            ApprovedConceptCount: approvedCount,
            AllPairsCount: allPairsCount,
            CandidatePairsConsidered: 0,
            CandidatePairsEvaluated: 0,
            HitsDroppedBySimilarityFloor: 0,
            SkippedExistingPairs: 0,
            SkippedRejectedUnchangedPairs: 0,
            SkippedNonOverlappingEffectiveDatePairs: 0,
            Matches: [],
            MalformedPairs: [],
            TotalCostUSD: 0,
            StopReason: 'Completed',
            StartedAtMs: startedAtMs,
            ContextUser: params.ContextUser,
            Provider: params.Provider,
        });
    }

    const conceptEntityID = params.Provider.EntityByName(GRAPH_CONCEPTS_ENTITY)?.ID;
    if (!conceptEntityID) throw new Error(`RunCanonContradictionSweep requires '${GRAPH_CONCEPTS_ENTITY}' entity metadata.`);

    const contradictsEdgeTypeID = await resolveContradictsEdgeTypeID(params.GraphID, params.ContextUser, params.Provider);
    const existingEdges = await loadExistingContradictionEdges(params.GraphID, contradictsEdgeTypeID, conceptEntityID, params.ContextUser, params.Provider);

    if (typeof neighborFinder.PrepareForConcepts === 'function') {
        await neighborFinder.PrepareForConcepts(params.GraphID, approvedConcepts, params.ContextUser, params.Provider, params.Signal);
    }

    const collected = await collectUniqueCandidatePairs({
        GraphID: params.GraphID,
        ApprovedConcepts: approvedConcepts,
        ExistingEdges: existingEdges,
        NeighborFinder: neighborFinder,
        Settings: settings,
        ContextUser: params.ContextUser,
        Provider: params.Provider,
        Signal: params.Signal,
    });

    const loopResult = await evaluateCandidatePairsLoop({
        Params: params,
        Settings: settings,
        ConceptEntityID: conceptEntityID,
        ContradictsEdgeTypeID: contradictsEdgeTypeID,
        CandidatePairs: collected.CandidatePairs,
        Judge: judge,
        CostTracker: costTracker,
        SpendKey: spendKey,
    });

    return finalizeAndPersistSweepResult({
        GraphID: params.GraphID,
        SettingsUsed: settings,
        ApprovedConceptCount: approvedCount,
        AllPairsCount: allPairsCount,
        CandidatePairsConsidered: collected.CandidatePairs.length,
        CandidatePairsEvaluated: loopResult.EvaluatedCount,
        HitsDroppedBySimilarityFloor: collected.HitsDroppedBySimilarityFloor,
        SkippedExistingPairs: collected.SkippedExistingPairs,
        SkippedRejectedUnchangedPairs: collected.SkippedRejectedUnchangedPairs,
        SkippedNonOverlappingEffectiveDatePairs: collected.SkippedNonOverlappingEffectiveDatePairs,
        Matches: loopResult.Matches,
        MalformedPairs: loopResult.MalformedPairs,
        TotalCostUSD: loopResult.TotalCostUSD,
        StopReason: loopResult.StopReason,
        StartedAtMs: startedAtMs,
        ContextUser: params.ContextUser,
        Provider: params.Provider,
    });
}

// ─── Private Helpers ──────────────────────────────────────────────────────────

async function evaluateCandidatePairsLoop(input: {
    readonly Params: CanonContradictionSweepParams;
    readonly Settings: ResolvedCanonContradictionSweepSettings;
    readonly ConceptEntityID: string;
    readonly ContradictsEdgeTypeID: string;
    readonly CandidatePairs: readonly CandidateContradictionPair[];
    readonly Judge: ICanonContradictionJudge;
    readonly CostTracker: GraphExtractionCostTracker;
    readonly SpendKey: string;
}): Promise<{
    readonly Matches: CanonContradictionMatch[];
    readonly MalformedPairs: CanonContradictionMalformedPair[];
    readonly EvaluatedCount: number;
    readonly TotalCostUSD: number;
    readonly StopReason: CanonContradictionSweepStopReason;
}> {
    const matches: CanonContradictionMatch[] = [];
    const malformedPairs: CanonContradictionMalformedPair[] = [];
    let evaluatedCount = 0;
    let totalCostUSD = 0;
    let stopReason: CanonContradictionSweepStopReason = 'Completed';

    for (const pair of input.CandidatePairs) {
        if (input.Params.Signal?.aborted) {
            stopReason = 'Aborted';
            break;
        }
        const preStop = checkBudgetStopReason(input.CostTracker, input.SpendKey, input.Settings.MaxCostUSD);
        if (preStop) {
            stopReason = preStop;
            break;
        }

        const outcome = await judgeCandidatePairWithRetry({
            GraphID: input.Params.GraphID,
            Pair: pair,
            Judge: input.Judge,
            AIConfigurationID: input.Params.AIConfigurationID,
            CostTracker: input.CostTracker,
            SpendKey: input.SpendKey,
            MaxCostUSD: input.Settings.MaxCostUSD,
            ContextUser: input.Params.ContextUser,
            Provider: input.Params.Provider,
            Signal: input.Params.Signal,
        });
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

        if (outcome.Verdict) {
            evaluatedCount++;
            if (outcome.Verdict.Verdict === 'contradicts') {
                matches.push(await persistProposedContradiction({
                    GraphID: input.Params.GraphID,
                    ConceptEntityID: input.ConceptEntityID,
                    ContradictsEdgeTypeID: input.ContradictsEdgeTypeID,
                    Pair: pair,
                    Verdict: outcome.Verdict,
                    ProposingModelID: outcome.ModelID ?? null,
                    RequestForUserID: input.Params.RequestForUserID ?? null,
                    ContextUser: input.Params.ContextUser,
                    Provider: input.Params.Provider,
                }));
            }
        }

        const postStop = outcome.StopReason ?? checkBudgetStopReason(input.CostTracker, input.SpendKey, input.Settings.MaxCostUSD);
        if (postStop) {
            stopReason = postStop;
            break;
        }
    }

    return { Matches: matches, MalformedPairs: malformedPairs, EvaluatedCount: evaluatedCount, TotalCostUSD: totalCostUSD, StopReason: stopReason };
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

async function finalizeAndPersistSweepResult(input: {
    readonly GraphID: string;
    readonly SettingsUsed: ResolvedCanonContradictionSweepSettings;
    readonly ApprovedConceptCount: number;
    readonly AllPairsCount: number;
    readonly CandidatePairsConsidered: number;
    readonly CandidatePairsEvaluated: number;
    readonly HitsDroppedBySimilarityFloor: number;
    readonly SkippedExistingPairs: number;
    readonly SkippedRejectedUnchangedPairs: number;
    readonly SkippedNonOverlappingEffectiveDatePairs: number;
    readonly Matches: readonly CanonContradictionMatch[];
    readonly MalformedPairs: readonly CanonContradictionMalformedPair[];
    readonly TotalCostUSD: number;
    readonly StopReason: CanonContradictionSweepStopReason;
    readonly StartedAtMs: number;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<CanonContradictionSweepResult> {
    const stoppedByCostCap = input.StopReason === 'CostCap';
    const stoppedByUnknownCost = input.StopReason === 'UnknownCost';
    const runAuditLogID = await PersistCanonContradictionSweepRunRecord(
        {
            GraphID: input.GraphID,
            SettingsUsed: input.SettingsUsed,
            ApprovedConceptCount: input.ApprovedConceptCount,
            AllPairsCount: input.AllPairsCount,
            CandidatePairsConsidered: input.CandidatePairsConsidered,
            CandidatePairsJudged: input.CandidatePairsEvaluated,
            HitsDroppedBySimilarityFloor: input.HitsDroppedBySimilarityFloor,
            SkippedExistingPairs: input.SkippedExistingPairs,
            SkippedRejectedUnchangedPairs: input.SkippedRejectedUnchangedPairs,
            SkippedNonOverlappingEffectiveDatePairs: input.SkippedNonOverlappingEffectiveDatePairs,
            ContradictionsFound: input.Matches.length,
            MalformedPairs: input.MalformedPairs,
            TotalCostUSD: input.TotalCostUSD,
            StopReason: input.StopReason,
            StoppedByCostCap: stoppedByCostCap,
            StoppedByUnknownCost: stoppedByUnknownCost,
            DurationMs: Math.max(0, Date.now() - input.StartedAtMs),
        },
        input.ContextUser,
        input.Provider,
    );
    return {
        GraphID: input.GraphID,
        SettingsUsed: input.SettingsUsed,
        ApprovedConceptCount: input.ApprovedConceptCount,
        CandidatePairsConsidered: input.CandidatePairsConsidered,
        CandidatePairsEvaluated: input.CandidatePairsEvaluated,
        AllPairsCount: input.AllPairsCount,
        HitsDroppedBySimilarityFloor: input.HitsDroppedBySimilarityFloor,
        SkippedExistingPairs: input.SkippedExistingPairs,
        SkippedRejectedUnchangedPairs: input.SkippedRejectedUnchangedPairs,
        SkippedNonOverlappingEffectiveDatePairs: input.SkippedNonOverlappingEffectiveDatePairs,
        ContradictionsFound: input.Matches.length,
        Matches: input.Matches,
        MalformedReplyCount: input.MalformedPairs.length,
        MalformedPairs: input.MalformedPairs,
        TotalCostUSD: input.TotalCostUSD,
        StopReason: input.StopReason,
        StoppedByCostCap: stoppedByCostCap,
        StoppedByUnknownCost: stoppedByUnknownCost,
        RunAuditLogID: runAuditLogID,
    };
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
                Synonyms: parseSynonymsJson(row.Synonyms),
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

type ContradictionEdgeRow = Pick<MJGraphEdgeEntity, 'ID' | 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID' | 'Status' | '__mj_UpdatedAt'>;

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
            { EntityName: GRAPH_EDGES_ENTITY, Fields: ['ID', 'SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID', 'Status', '__mj_UpdatedAt'], ExtraFilter: filter, OrderBy: 'ID ASC', StartRow: startRow, MaxRows: EDGE_PAGE_SIZE, ResultType: 'simple', BypassCache: true },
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
            });
        }
        if (page.length < EDGE_PAGE_SIZE) return byPairKey;
    }
}

async function collectUniqueCandidatePairs(params: {
    readonly GraphID: string;
    readonly ApprovedConcepts: readonly CanonContradictionConceptSummary[];
    readonly ExistingEdges: ReadonlyMap<string, ExistingContradictionEdgeInfo>;
    readonly NeighborFinder: ICanonContradictionNeighborFinder;
    readonly Settings: ResolvedCanonContradictionSweepSettings;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Signal?: AbortSignal;
}): Promise<CandidateCollectionSummary> {
    const approvedByID = new UUIDMap<CanonContradictionConceptSummary>(params.ApprovedConcepts.map((c) => [c.ID, c] as const));
    const pairByKey = new Map<string, CandidateContradictionPair>();
    const skippedActiveKeys = new Set<string>();
    const skippedRejectedKeys = new Set<string>();
    const skippedNonOverlappingKeys = new Set<string>();
    let hitsDroppedBySimilarityFloor = 0;

    for (const concept of params.ApprovedConcepts) {
        if (params.Signal?.aborted) break;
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
            const edgeDecision = EvaluateExistingContradictionEdge(params.ExistingEdges.get(pairKey), concept, neighbor);
            if (edgeDecision.Skip) {
                if (edgeDecision.Reason === 'RejectedUnchanged') skippedRejectedKeys.add(pairKey);
                else skippedActiveKeys.add(pairKey);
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
                    ReplaceRejectedEdgeID: edgeDecision.ReplaceRejectedEdgeID,
                });
            }
        }
    }

    const candidatePairs = Array.from(pairByKey.values()).sort((a, b) => b.Similarity - a.Similarity || a.Key.localeCompare(b.Key));
    return {
        CandidatePairs: candidatePairs,
        HitsDroppedBySimilarityFloor: hitsDroppedBySimilarityFloor,
        SkippedExistingPairs: skippedActiveKeys.size + skippedRejectedKeys.size,
        SkippedRejectedUnchangedPairs: skippedRejectedKeys.size,
        SkippedNonOverlappingEffectiveDatePairs: skippedNonOverlappingKeys.size,
    };
}

interface JudgePairOutcome {
    readonly Verdict: ValidatedCanonContradictionVerdict | null;
    readonly SpendUSD: number;
    readonly StopReason: CanonContradictionSweepStopReason | null;
    readonly ModelID?: string | null;
    readonly PromptRunID: string | null;
    readonly MalformedError?: string;
}

async function judgeCandidatePairWithRetry(params: {
    readonly GraphID: string;
    readonly Pair: CandidateContradictionPair;
    readonly Judge: ICanonContradictionJudge;
    readonly AIConfigurationID?: string | null;
    readonly CostTracker: GraphExtractionCostTracker;
    readonly SpendKey: string;
    readonly MaxCostUSD: number;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Signal?: AbortSignal;
}): Promise<JudgePairOutcome> {
    let spendUSD = 0;
    for (let attempt = 0; attempt <= MAX_TRANSIENT_JUDGE_RETRIES; attempt++) {
        if (params.Signal?.aborted) return { Verdict: null, SpendUSD: spendUSD, StopReason: 'Aborted', PromptRunID: null };
        const preStop = checkBudgetStopReason(params.CostTracker, params.SpendKey, params.MaxCostUSD);
        if (preStop) return { Verdict: null, SpendUSD: spendUSD, StopReason: preStop, PromptRunID: null };

        let response: CanonContradictionJudgeResponse;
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
        } catch (err) {
            if (err instanceof GraphModelExtractionError || err instanceof TransientGraphModelExtractionError) {
                if (err.CostUSD !== undefined || err.PromptRunID !== null) {
                    const recorded = recordJudgeSpend(err.CostUSD, params.CostTracker, params.SpendKey);
                    spendUSD = Number((spendUSD + recorded.DeltaUSD).toFixed(6));
                    if (recorded.CostUnknown) return { Verdict: null, SpendUSD: spendUSD, StopReason: 'UnknownCost', PromptRunID: err.PromptRunID };
                }
            }
            if (err instanceof TransientGraphModelExtractionError && attempt < MAX_TRANSIENT_JUDGE_RETRIES) continue;
            if (err instanceof GraphModelExtractionError) {
                return { Verdict: null, SpendUSD: spendUSD, StopReason: null, PromptRunID: err.PromptRunID, MalformedError: err.message };
            }
            throw err;
        }

        const recorded = recordJudgeSpend(response.CostUSD, params.CostTracker, params.SpendKey);
        spendUSD = Number((spendUSD + recorded.DeltaUSD).toFixed(6));
        const postStop: CanonContradictionSweepStopReason | null = recorded.CostUnknown ? 'UnknownCost' : null;

        const validated = ValidateCanonContradictionPayload(response.RawPayload);
        if (!validated.Valid || !validated.Verdict) {
            // Finding 603: record malformed reply against this pair and continue the sweep.
            return {
                Verdict: null,
                SpendUSD: spendUSD,
                StopReason: postStop,
                PromptRunID: response.PromptRunID,
                MalformedError: validated.Error ?? 'invalid JSON',
            };
        }
        return {
            Verdict: validated.Verdict,
            SpendUSD: spendUSD,
            StopReason: postStop,
            ModelID: response.ModelID ?? null,
            PromptRunID: response.PromptRunID,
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

async function persistProposedContradiction(params: {
    readonly GraphID: string;
    readonly ConceptEntityID: string;
    readonly ContradictsEdgeTypeID: string;
    readonly Pair: CandidateContradictionPair;
    readonly Verdict: ValidatedCanonContradictionVerdict;
    readonly ProposingModelID?: string | null;
    readonly RequestForUserID: string | null;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<CanonContradictionMatch> {
    if (!HasProposalLedgerEntity(params.Provider)) {
        throw new Error(`RunCanonContradictionSweep requires '${PROPOSAL_LEDGER_ENTITY}' metadata to be loaded; refusing to write an unlinked Contradicts edge.`);
    }

    const endpoints = CanonicalizeUndirectedEdgeEndpoints(params.ConceptEntityID, params.Pair.ConceptA.ID, params.ConceptEntityID, params.Pair.ConceptB.ID);
    const sourceConcept = UUIDsEqual(endpoints.SourceRecordID, params.Pair.ConceptA.ID) ? params.Pair.ConceptA : params.Pair.ConceptB;
    const targetConcept = UUIDsEqual(endpoints.TargetRecordID, params.Pair.ConceptA.ID) ? params.Pair.ConceptA : params.Pair.ConceptB;

    const proposingModelId = params.ProposingModelID?.trim() ?? '';
    if (proposingModelId.length === 0) {
        throw new Error(
            `RunCanonContradictionSweep: contradiction judge did not report ModelID for pair ('${sourceConcept.ID}', '${targetConcept.ID}'); refusing to record proposal without ProposingModelID (Finding 756).`,
        );
    }

    const similarityRounded = Number(params.Pair.Similarity.toFixed(4));
    const edgeStatus: MJGraphEdgeEntity['Status'] = 'Proposed';
    AssertPipelineProposerStatus(edgeStatus, 'RunCanonContradictionSweep');

    return RunInEntityTransaction(toTransactableProvider(params.Provider), async () => {
        if (params.Pair.ReplaceRejectedEdgeID) {
            await deleteSupersededRejectedEdge(params.Pair.ReplaceRejectedEdgeID, params.ContextUser, params.Provider);
        }

        const edge = await params.Provider.GetEntityObject<MJGraphEdgeEntity>(GRAPH_EDGES_ENTITY, params.ContextUser);
        edge.NewRecord();
        edge.GraphID = params.GraphID;
        edge.EdgeTypeID = params.ContradictsEdgeTypeID;
        edge.SourceEntityID = endpoints.SourceEntityID;
        edge.SourceRecordID = endpoints.SourceRecordID;
        edge.TargetEntityID = endpoints.TargetEntityID;
        edge.TargetRecordID = endpoints.TargetRecordID;
        edge.Weight = DEFAULT_CONTRADICTION_EDGE_WEIGHT;
        edge.Confidence = params.Verdict.Confidence;
        edge.Origin = 'Inferred';
        edge.Status = edgeStatus;
        edge.Description = params.Verdict.Reason;
        edge.Attributes = JSON.stringify({
            similarity: similarityRounded,
            ...(params.Verdict.HigherAuthorityNote ? { higherAuthorityNote: params.Verdict.HigherAuthorityNote } : {}),
        });

        if (!(await edge.Save())) {
            const msg = `RunCanonContradictionSweep failed saving Proposed Contradicts edge between '${sourceConcept.ID}' and '${targetConcept.ID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`;
            LogError(msg);
            throw new Error(msg);
        }

        const rationale = [
            `Vector-neighbor contradiction sweep detected a conflict between Approved concepts (similarity ${similarityRounded}, confidence ${params.Verdict.Confidence.toFixed(2)}).`,
            ...(params.Verdict.HigherAuthorityNote ? [`Authority note: ${params.Verdict.HigherAuthorityNote}`] : []),
        ].join(' ');

        const maxConceptUpdatedMs = Math.max(
            ParseOptionalTimestampMs(sourceConcept.UpdatedAt) ?? 0,
            ParseOptionalTimestampMs(targetConcept.UpdatedAt) ?? 0,
        );
        const revisionSuffix =
            params.Pair.ReplaceRejectedEdgeID && maxConceptUpdatedMs > 0 ? `:rev:${maxConceptUpdatedMs}` : '';

        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Resolve Graph Contradiction',
                SamplerStrategy: 'Contradiction Sweep',
                GraphID: params.GraphID,
                Title: `Contradicts: ${sourceConcept.Name} <-> ${targetConcept.Name}`,
                Claim: params.Verdict.Reason,
                Rationale: rationale,
                ProblemKey: `canon:contradiction-sweep:${NormalizeUUID(params.GraphID)}:${NormalizeUUID(endpoints.SourceRecordID)}:${NormalizeUUID(endpoints.TargetRecordID)}${revisionSuffix}`,
                SourceTrustCeiling: 'Approved Canon',
                ProposingModelID: proposingModelId,
                AppliedGraphEdgeID: edge.ID,
                ProposedPayload: {
                    proposalKind: 'ResolveGraphContradiction',
                    graphId: params.GraphID,
                    edgeId: edge.ID,
                    edgeTypeId: params.ContradictsEdgeTypeID,
                    edgeTypeName: CONTRADICTS_EDGE_TYPE_NAME,
                    sourceEntityId: endpoints.SourceEntityID,
                    sourceRecordId: endpoints.SourceRecordID,
                    targetEntityId: endpoints.TargetEntityID,
                    targetRecordId: endpoints.TargetRecordID,
                    weight: edge.Weight,
                    confidence: params.Verdict.Confidence,
                    similarity: similarityRounded,
                    description: params.Verdict.Reason,
                    ...(params.Verdict.HigherAuthorityNote ? { higherAuthorityNote: params.Verdict.HigherAuthorityNote } : {}),
                },
                Sources: [
                    { Kind: 'GraphConcept', GraphConceptID: sourceConcept.ID, Role: 'Bridge Node', TrustTier: 'Approved Canon' },
                    { Kind: 'GraphConcept', GraphConceptID: targetConcept.ID, Role: 'Bridge Node', TrustTier: 'Approved Canon' },
                ],
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Resolve Graph Contradiction', GraphID: params.GraphID, EdgeID: edge.ID }),
                    RequestForUserID: params.RequestForUserID,
                },
            },
            params.ContextUser,
            params.Provider,
        );

        if (!recorded.ApprovalRequestID) {
            throw new Error(`RunCanonContradictionSweep expected a human review request (ApprovalRequestID) for contradiction proposal '${recorded.ProposalID}'.`);
        }

        return {
            ConceptAID: sourceConcept.ID,
            ConceptBID: targetConcept.ID,
            Similarity: params.Pair.Similarity,
            Confidence: params.Verdict.Confidence,
            Reason: params.Verdict.Reason,
            ...(params.Verdict.HigherAuthorityNote ? { HigherAuthorityNote: params.Verdict.HigherAuthorityNote } : {}),
            EdgeID: edge.ID,
            ProposalID: recorded.ProposalID,
            ApprovalRequestID: recorded.ApprovalRequestID,
        };
    });
}

/**
 * Deletes a stale `'Rejected'` `Contradicts` edge inside the active transaction before inserting a
 * newly re-proposed edge after one of its concepts changed (Finding 602). `MJGraphEdgeEntityServer.Delete`
 * allows deleting `Rejected` edges without `Graph: Approve Edges` and detaches historical proposal FKs.
 */
async function deleteSupersededRejectedEdge(
    rejectedEdgeID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const staleEdge = await provider.GetEntityObject<MJGraphEdgeEntity>(GRAPH_EDGES_ENTITY, contextUser);
    const loaded = await staleEdge.Load(rejectedEdgeID);
    if (!loaded) return;
    if (staleEdge.Status !== 'Rejected') {
        throw new Error(`RunCanonContradictionSweep refused replacing non-Rejected edge '${rejectedEdgeID}' (status='${staleEdge.Status}').`);
    }
    if (!(await staleEdge.Delete())) {
        throw new Error(`RunCanonContradictionSweep failed deleting superseded Rejected edge '${rejectedEdgeID}': ${staleEdge.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
}

type TransactableProvider = Parameters<typeof RunInEntityTransaction>[0];

function toTransactableProvider(provider: IMetadataProvider): TransactableProvider {
    return 'SupportsEntityTransactions' in provider &&
        (provider as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in provider
        ? (provider as TransactableProvider)
        : undefined;
}

function parseSynonymsJson(raw: string | null | undefined): string[] {
    if (!raw || raw.trim().length === 0) return [];
    const parsed = SafeJSONParse<string[]>(raw);
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim()) : [];
}
