/**
 * @fileoverview Canon Steward Review Queue clustering, impact ordering, individual-row batch
 * settlement, D41 counts-only Fleet View, and D43 interactive pre-delete sole-source warning.
 *
 * Implements Wave 5 Slice 5.4 server/shared logic on top of MJ's {@link ClusteringEngine}:
 * - D67: Groups similar review requests via {@link ClusteringEngine.RunPipeline} as a suggestion
 *   to a human steward — nothing is auto-merged or auto-approved.
 * - Batch settlement clears N similar requests in one steward action while persisting EACH
 *   `MJ: AI Agent Requests` row singly so every settlement gets its own audit trail & ledger row.
 * - D41 Fleet View: strictly excludes graphs the viewer cannot read via
 *   `GraphEngine.Instance.CanUserReadGraph`, returns counts-only statistics with ZERO raw
 *   proposal text, and computes a read-only `AutonomySuggestion` flag (`>= 50` decisions and
 *   `> 95%` AI agreement) without ever mutating `MJ: Graph Decision Classes`.
 * - D43 Interactive Pre-Delete Warning: identifies `Approved` concepts across graphs for which
 *   a document being deleted is the sole remaining `SourcedFrom` source (warning without blocking).
 *
 * @module @memberjunction/clustering-engine
 */

import {
    CompositeKey,
    IMetadataProvider,
    Metadata,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    GraphEngine,
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentRequestEntity,
    MJGraphConceptEntity,
    MJGraphDecisionClassEntity,
    MJGraphEdgeEntity,
    MJGraphEntity,
    PROPOSAL_LEDGER_ENTITY,
    ProposalSettlementDecision,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    IsValidUUID,
    NormalizeUUID,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import { ClusteringEngine } from '../ClusteringEngine';
import { InMemoryVectorSource } from '../adapters/InMemoryVectorSource';
import {
    ClusterAlgorithm,
    ClusterConfig,
    ClusterDistanceMetric,
    ClusterInputVector,
    ClusterResult,
    DefaultClusterConfig,
} from '../types';

const GRAPH_ENTITY_NAME = 'MJ: Graphs';
const GRAPH_CONCEPTS_ENTITY_NAME = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY_NAME = 'MJ: Graph Edges';
const GRAPH_DECISION_CLASSES_ENTITY_NAME = 'MJ: Graph Decision Classes';
const SOURCED_FROM_EDGE_TYPE = 'SourcedFrom';

const DEFAULT_CLUSTER_EPSILON = 0.25; // D67 cosine distance radius for grouping similar review requests in DBSCAN
const DEFAULT_CLUSTER_MIN_POINTS = 2; // D67 minimum requests required to form an actionable steward batch group
const DEFAULT_KMEANS_CLUSTERS = 3; // Fallback K value when caller selects KMeans without explicit K
const DEFAULT_FEATURE_VECTOR_DIMENSIONS = 16; // Fixed width for deterministic feature vectors when embeddings are absent
const MIN_DECISIONS_FOR_AUTONOMY_SUGGESTION = 50; // D41/D50 minimum decision count before surfacing read-only autonomy suggestion
const MIN_AGREEMENT_RATE_FOR_AUTONOMY_SUGGESTION = 0.95; // D41/D50 strict >95% AI-human agreement threshold for autonomy suggestion
const DEFAULT_DECISION_CLASS_MODE: MJGraphDecisionClassEntity['Mode'] = 'Review';

/** Review queue item representing a pending Canon proposal approval request. */
export interface CanonReviewQueueItem {
    readonly RequestID: string;
    readonly ProposalID: string;
    readonly GraphID: string | null;
    readonly GraphName?: string | null;
    readonly Title: string;
    readonly ProposalType: MJAIAgentLearningCycleProposalEntity['ProposalType'];
    readonly ConceptTypeName?: string | null;
    readonly DecisionClass?: string | null;
    readonly ImpactLevel: MJAIAgentLearningCycleProposalEntity['ImpactLevel'];
    readonly ConfidenceScore: MJAIAgentLearningCycleProposalEntity['ConfidenceScore'];
    readonly PromotionRoute?: MJAIAgentLearningCycleProposalEntity['PromotionRoute'];
    readonly ReviewByDate?: Date | string | null;
    readonly RequestedAt: Date | string;
    readonly AIReviewerDecision?: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
    readonly Vector?: readonly number[] | null;
}

/** Options controlling D67 similar-request grouping via {@link ClusteringEngine}. */
export interface GroupSimilarReviewRequestsOptions {
    readonly Algorithm?: ClusterAlgorithm;
    readonly Epsilon?: number;
    readonly MinPoints?: number;
    readonly K?: number;
    readonly DistanceMetric?: ClusterDistanceMetric;
    readonly BatchEligibleImpactLevels?: ReadonlyArray<NonNullable<MJAIAgentLearningCycleProposalEntity['ImpactLevel']>>;
    readonly OnlyBatchEligible?: boolean;
    readonly Engine?: ClusteringEngine;
}

/** Actionable group of similar review requests suggested to a human steward (D67). */
export interface CanonReviewRequestGroup<T extends CanonReviewQueueItem = CanonReviewQueueItem> {
    readonly GroupID: string;
    readonly ClusterIndex: number;
    readonly Label: string;
    readonly Color: string;
    readonly Items: T[];
    readonly BatchEligible: boolean;
    readonly ProposalTypeSummary: string;
    readonly HighestImpactLevel: MJAIAgentLearningCycleProposalEntity['ImpactLevel'];
}

/** Output of {@link GroupSimilarReviewRequests}; explicitly suggestion-only (D67). */
export interface CanonReviewRequestGroupingResult<T extends CanonReviewQueueItem = CanonReviewQueueItem> {
    readonly Groups: CanonReviewRequestGroup<T>[];
    readonly UngroupedItems: T[];
    readonly ClusterResult: ClusterResult;
    readonly IsSuggestionOnly: true;
}

/** Options for {@link BatchSettleReviewRequests}. */
export interface BatchSettleReviewRequestOptions {
    readonly HumanOverruleReason?: string | null;
    readonly ResponseText?: string | null;
    readonly ResponseSource?: MJAIAgentRequestEntity['ResponseSource'];
    readonly AdditionalResponseData?: Readonly<Record<string, string | number | boolean | null>>;
}

/** Per-request persistence outcome returned by {@link BatchSettleReviewRequests}. */
export interface BatchReviewRequestSettlementItem {
    readonly RequestID: string;
    readonly Succeeded: boolean;
    readonly ErrorMessage: string | null;
    readonly RecordedStatus: MJAIAgentRequestEntity['Status'] | null;
}

/** Aggregate result of {@link BatchSettleReviewRequests}, with one outcome entry per request. */
export interface BatchReviewRequestSettlementResult {
    readonly TotalRequested: number;
    readonly SucceededCount: number;
    readonly FailedCount: number;
    readonly Results: BatchReviewRequestSettlementItem[];
}

/** Counts-only overrule reason bucket in the D41 Fleet View (never contains raw proposal text). */
export interface CanonFleetOverruleReasonCount {
    readonly Category: string;
    readonly Count: number;
}

/**
 * Counts-only decision-class statistics row for one readable graph in the D41 Fleet View.
 * Deliberately carries ZERO proposal text fields (`Title`, `Claim`, `Rationale`, `ReviewBrief`, etc.).
 */
export interface CanonFleetDecisionClassRow {
    readonly GraphID: string;
    readonly GraphName: string;
    readonly DecisionClassID: string | null;
    readonly DecisionClass: string;
    readonly Mode: MJGraphDecisionClassEntity['Mode'];
    readonly LastChangedByUserID: string | null;
    readonly LastChangedByUser: string | null;
    readonly LastChangedAt: Date | null;
    readonly DecisionCount: number;
    readonly AgreedWithAICount: number;
    readonly OverruledAICount: number;
    readonly AgreementRate: number | null;
    readonly OverruleReasonCounts: CanonFleetOverruleReasonCount[];
    readonly AutonomySuggestion: boolean;
    readonly AutonomySuggestionNote: string | null;
}

/** Per-graph grouping in the D41 Fleet View (readable graphs only). */
export interface CanonFleetGraphSummary {
    readonly GraphID: string;
    readonly GraphName: string;
    readonly GraphType: string;
    readonly IsCanon: boolean;
    readonly CanApprove: boolean;
    readonly TotalDecisions: number;
    readonly Classes: CanonFleetDecisionClassRow[];
}

/** Full D41 Fleet View payload: readable graphs only, counts-only, strictly read-only. */
export interface CanonFleetViewResult {
    readonly ViewerUserID: string;
    readonly GeneratedAt: Date;
    readonly Graphs: CanonFleetGraphSummary[];
    readonly Rows: CanonFleetDecisionClassRow[];
}

/** Single `Approved` concept warning returned by {@link CheckDocumentSoleSourceApprovedConcepts} (D43). */
export interface SoleSourceApprovedConceptWarning {
    readonly ConceptID: string;
    readonly ConceptName: string;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly ApprovalMode: MJGraphConceptEntity['ApprovalMode'];
    readonly WarningMessage: string;
}

/** D43 interactive pre-delete check result for a document/source record. */
export interface DocumentSoleSourceWarningResult {
    readonly DocumentEntityName: string;
    readonly DocumentRecordID: string;
    readonly HasWarnings: boolean;
    readonly AffectedConcepts: SoleSourceApprovedConceptWarning[];
    readonly SummaryMessage: string | null;
}

type SettledProposalStatRow = Pick<
    MJAIAgentLearningCycleProposalEntity,
    'ID' | 'PrimaryScopeRecordID' | 'ProposalType' | 'Status' | 'AIReviewerDecision' | 'HumanOverruleReason'
>;
type DecisionClassRow = Pick<
    MJGraphDecisionClassEntity,
    'ID' | 'GraphID' | 'DecisionClass' | 'Mode' | 'LastChangedByUserID' | 'LastChangedByUser' | 'LastChangedAt'
>;
type SourcedFromEdgeRow = Pick<
    MJGraphEdgeEntity,
    'ID' | 'GraphID' | 'EdgeType' | 'SourceEntityID' | 'SourceEntity' | 'SourceRecordID' | 'TargetEntityID' | 'TargetEntity' | 'TargetRecordID' | 'Status'
>;
type ApprovedConceptRow = Pick<
    MJGraphConceptEntity,
    'ID' | 'Name' | 'GraphID' | 'Graph' | 'Status' | 'ApprovalMode'
>;

// ============================================================================
// 1. Impact-Ordered Steward Review Queue
// ============================================================================

/** Maps `ImpactLevel` to a deterministic ascending priority rank (`Critical` = 0 .. `null` = 4). */
export function GetImpactLevelSortRank(
    impactLevel: MJAIAgentLearningCycleProposalEntity['ImpactLevel'],
): number {
    switch (impactLevel) {
        case 'Critical': return 0;
        case 'High': return 1;
        case 'Medium': return 2;
        case 'Low': return 3;
        default: return 4;
    }
}

/**
 * Deterministically orders pending review requests by impact (`Critical` > `High` > `Medium` > `Low` > `null`),
 * then oldest `RequestedAt` first, then lowest `ConfidenceScore` first, then normalized `RequestID`.
 */
export function OrderReviewQueueByImpact<T extends CanonReviewQueueItem>(items: readonly T[]): T[] {
    return [...items].sort((a, b) => {
        const impactDiff = GetImpactLevelSortRank(a.ImpactLevel) - GetImpactLevelSortRank(b.ImpactLevel);
        if (impactDiff !== 0) return impactDiff;
        const timeDiff = toSortableTimestamp(a.RequestedAt) - toSortableTimestamp(b.RequestedAt);
        if (timeDiff !== 0) return timeDiff;
        const confDiff = (a.ConfidenceScore ?? 0) - (b.ConfidenceScore ?? 0);
        if (confDiff !== 0) return confDiff;
        return NormalizeUUID(a.RequestID).localeCompare(NormalizeUUID(b.RequestID));
    });
}

function toSortableTimestamp(value: Date | string | null | undefined): number {
    if (!value) return Number.MAX_SAFE_INTEGER;
    const ms = value instanceof Date ? value.getTime() : Date.parse(value);
    return Number.isFinite(ms) ? ms : Number.MAX_SAFE_INTEGER;
}

// ============================================================================
// 2. D67 Similar-Request Grouping via ClusteringEngine
// ============================================================================

/**
 * Groups similar review requests into actionable steward batches using MJ's {@link ClusteringEngine}.
 * Strictly returns suggestions for a human steward (`IsSuggestionOnly: true`); nothing is auto-merged.
 */
export async function GroupSimilarReviewRequests<T extends CanonReviewQueueItem>(
    items: readonly T[],
    options?: GroupSimilarReviewRequestsOptions,
): Promise<CanonReviewRequestGroupingResult<T>> {
    const ordered = OrderReviewQueueByImpact(items);
    const algorithm: ClusterAlgorithm = options?.Algorithm ?? 'dbscan';
    const minPoints = Math.max(2, options?.MinPoints ?? DEFAULT_CLUSTER_MIN_POINTS);
    const eligibleLevels = new Set<NonNullable<MJAIAgentLearningCycleProposalEntity['ImpactLevel']>>(
        options?.BatchEligibleImpactLevels ?? ['Low'],
    );
    const onlyBatchEligible = options?.OnlyBatchEligible ?? false;
    const engine = options?.Engine ?? new ClusteringEngine();

    const clusterable: T[] = [];
    const excluded: T[] = [];
    for (const item of ordered) {
        if (!onlyBatchEligible || (item.ImpactLevel !== null && eligibleLevels.has(item.ImpactLevel))) {
            clusterable.push(item);
        } else {
            excluded.push(item);
        }
    }

    const config: ClusterConfig = {
        ...DefaultClusterConfig(),
        EntityName: AGENT_REQUESTS_ENTITY,
        Algorithm: algorithm,
        Epsilon: options?.Epsilon ?? DEFAULT_CLUSTER_EPSILON,
        MinPoints: minPoints,
        K: algorithm === 'kmeans'
            ? Math.min(Math.max(1, options?.K ?? DEFAULT_KMEANS_CLUSTERS), Math.max(1, clusterable.length))
            : DEFAULT_KMEANS_CLUSTERS,
        DistanceMetric: options?.DistanceMetric ?? 'cosine',
        MaxRecords: Math.max(clusterable.length, 1),
        NameClusters: false,
        Dimensions: 2,
    };

    if (clusterable.length < minPoints) {
        const emptyResult = await engine.RunPipeline(config, new InMemoryVectorSource([]));
        return { Groups: [], UngroupedItems: ordered, ClusterResult: emptyResult, IsSuggestionOnly: true };
    }

    const clusterResult = await engine.RunPipeline(config, new InMemoryVectorSource(buildReviewRequestInputVectors(clusterable)));
    return assembleReviewRequestGroups(clusterable, excluded, clusterResult, minPoints, eligibleLevels);
}

function assembleReviewRequestGroups<T extends CanonReviewQueueItem>(
    clusterable: readonly T[],
    excluded: readonly T[],
    clusterResult: ClusterResult,
    minPoints: number,
    eligibleLevels: ReadonlySet<NonNullable<MJAIAgentLearningCycleProposalEntity['ImpactLevel']>>,
): CanonReviewRequestGroupingResult<T> {
    const itemByKey = new UUIDMap<T>();
    for (const item of clusterable) {
        itemByKey.Set(item.RequestID, item);
    }

    const clusterInfoByIndex = new Map<number, { Label: string; Color: string }>();
    for (const info of clusterResult.Clusters) {
        clusterInfoByIndex.set(info.Index, { Label: info.Label, Color: info.Color });
    }

    const membersByCluster = new Map<number, T[]>();
    const ungrouped: T[] = [...excluded];
    for (const point of clusterResult.Points) {
        const item = itemByKey.Get(point.Key);
        if (!item) continue;
        if (point.ClusterIndex < 0) {
            ungrouped.push(item);
        } else {
            const list = membersByCluster.get(point.ClusterIndex) ?? [];
            list.push(item);
            membersByCluster.set(point.ClusterIndex, list);
        }
    }

    const groups: CanonReviewRequestGroup<T>[] = [];
    for (const [clusterIndex, rawMembers] of membersByCluster.entries()) {
        if (rawMembers.length < minPoints) {
            ungrouped.push(...rawMembers);
            continue;
        }
        const sortedMembers = OrderReviewQueueByImpact(rawMembers);
        const info = clusterInfoByIndex.get(clusterIndex);
        const proposalTypeSummary = summarizeProposalTypes(sortedMembers);
        groups.push({
            GroupID: `canon-review-group-${clusterIndex}`,
            ClusterIndex: clusterIndex,
            Label: buildGroupLabel(sortedMembers, proposalTypeSummary, info?.Label),
            Color: info?.Color ?? '#5b8def',
            Items: sortedMembers,
            BatchEligible: sortedMembers.every((m) => m.ImpactLevel !== null && eligibleLevels.has(m.ImpactLevel)),
            ProposalTypeSummary: proposalTypeSummary,
            HighestImpactLevel: sortedMembers[0]?.ImpactLevel ?? null,
        });
    }

    groups.sort((a, b) => {
        const impactDiff = GetImpactLevelSortRank(a.HighestImpactLevel) - GetImpactLevelSortRank(b.HighestImpactLevel);
        if (impactDiff !== 0) return impactDiff;
        if (b.Items.length !== a.Items.length) return b.Items.length - a.Items.length;
        return a.ClusterIndex - b.ClusterIndex;
    });

    return { Groups: groups, UngroupedItems: OrderReviewQueueByImpact(ungrouped), ClusterResult: clusterResult, IsSuggestionOnly: true };
}

function buildReviewRequestInputVectors<T extends CanonReviewQueueItem>(items: readonly T[]): ClusterInputVector[] {
    const firstDim = items[0]?.Vector?.length ?? 0;
    const allHaveMatchingVectors =
        firstDim > 0 &&
        items.every(
            (item) =>
                Array.isArray(item.Vector) &&
                item.Vector.length === firstDim &&
                item.Vector.every((n) => typeof n === 'number' && Number.isFinite(n)),
        );

    return items.map((item) => ({
        Key: item.RequestID,
        Label: item.Title,
        Vector: allHaveMatchingVectors
            ? [...(item.Vector as readonly number[])]
            : buildDeterministicFeatureVector(item),
        Metadata: {
            ProposalID: item.ProposalID,
            ProposalType: item.ProposalType,
            ImpactLevel: item.ImpactLevel ?? 'Unknown',
            GraphID: item.GraphID ?? '',
        },
    }));
}

function buildDeterministicFeatureVector(item: CanonReviewQueueItem): number[] {
    const vec = new Array<number>(DEFAULT_FEATURE_VECTOR_DIMENSIONS).fill(0);
    accumulateTokenFeature(vec, `ptype:${item.ProposalType}`, 2.0, 0, 6);
    accumulateTokenFeature(vec, `ctype:${(item.ConceptTypeName ?? item.DecisionClass ?? 'general').toLowerCase()}`, 1.5, 6, 4);
    accumulateTokenFeature(vec, `graph:${item.GraphID ? NormalizeUUID(item.GraphID) : 'none'}`, 1.0, 10, 3);
    vec[13] = (4 - GetImpactLevelSortRank(item.ImpactLevel)) / 4;
    vec[14] = Math.max(0, Math.min(1, item.ConfidenceScore ?? 0.5));
    vec[15] = item.AIReviewerDecision === 'Approve' ? 1 : item.AIReviewerDecision === 'Reject' ? -1 : 0;

    let normSq = 0;
    for (const v of vec) normSq += v * v;
    const norm = Math.sqrt(normSq);
    if (norm <= 0) {
        vec[0] = 1;
        return vec;
    }
    return vec.map((v) => v / norm);
}

function accumulateTokenFeature(vec: number[], token: string, weight: number, offset: number, width: number): void {
    let hash = 2166136261;
    for (let i = 0; i < token.length; i++) {
        hash ^= token.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    const slotA = offset + (Math.abs(hash) % width);
    const slotB = offset + (Math.abs(hash >>> 8) % width);
    vec[slotA] += weight;
    if (slotB !== slotA) vec[slotB] += weight * 0.5;
}

function summarizeProposalTypes(items: readonly CanonReviewQueueItem[]): string {
    const counts = new Map<string, number>();
    for (const item of items) {
        counts.set(item.ProposalType, (counts.get(item.ProposalType) ?? 0) + 1);
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return sorted[0]?.[0] ?? 'Proposal';
}

function buildGroupLabel(items: readonly CanonReviewQueueItem[], proposalTypeSummary: string, fallbackLabel: string | undefined): string {
    const conceptTypes = new Set(items.map((i) => i.ConceptTypeName?.trim()).filter((v): v is string => Boolean(v)));
    const suffix = conceptTypes.size === 1 ? ` · ${[...conceptTypes][0]}` : '';
    return `${proposalTypeSummary || fallbackLabel || 'Similar Requests'}${suffix} (${items.length} requests)`;
}

// ============================================================================
// 3. Single-Row Persisted Batch Settlement
// ============================================================================

/**
 * Clears N similar review requests in one steward action while **persisting EACH
 * `MJ: AI Agent Requests` row singly** via its own `InnerLoad` + `Save()` call so every
 * settled request gets its own audit trail and ledger row.
 */
export async function BatchSettleReviewRequests(
    requestIds: readonly string[],
    decision: ProposalSettlementDecision,
    stewardUser: UserInfo,
    provider?: IMetadataProvider,
    options?: BatchSettleReviewRequestOptions,
): Promise<BatchReviewRequestSettlementResult> {
    const md = provider ?? Metadata.Provider;
    const dedupedIds: string[] = [];
    const seen = new UUIDSet();
    for (const rawId of requestIds) {
        const trimmed = rawId.trim();
        if (trimmed.length > 0 && !seen.Has(trimmed)) {
            seen.Add(trimmed);
            dedupedIds.push(trimmed);
        }
    }

    const targetStatus = mapDecisionToRequestStatus(decision);
    const responseDecisionValue = mapDecisionToResponseDataValue(decision);
    const overruleReason = options?.HumanOverruleReason?.trim() || '';
    const responseText = options?.ResponseText?.trim() || overruleReason || `Steward batch ${decision.toLowerCase()}`;
    const responseSource: MJAIAgentRequestEntity['ResponseSource'] = options?.ResponseSource ?? 'Dashboard';

    const results: BatchReviewRequestSettlementItem[] = [];
    let succeededCount = 0;

    for (const requestId of dedupedIds) {
        const outcome = await settleSingleReviewRequest(
            requestId,
            targetStatus,
            responseDecisionValue,
            responseText,
            overruleReason,
            responseSource,
            options?.AdditionalResponseData,
            stewardUser,
            md,
        );
        if (outcome.Succeeded) succeededCount++;
        results.push(outcome);
    }

    return {
        TotalRequested: dedupedIds.length,
        SucceededCount: succeededCount,
        FailedCount: dedupedIds.length - succeededCount,
        Results: results,
    };
}

async function settleSingleReviewRequest(
    requestId: string,
    targetStatus: MJAIAgentRequestEntity['Status'],
    responseDecisionValue: string,
    responseText: string,
    overruleReason: string,
    responseSource: MJAIAgentRequestEntity['ResponseSource'],
    additionalData: Readonly<Record<string, string | number | boolean | null>> | undefined,
    stewardUser: UserInfo,
    provider: IMetadataProvider,
): Promise<BatchReviewRequestSettlementItem> {
    try {
        const request = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, stewardUser);
        const loaded = await request.InnerLoad(CompositeKey.FromID(requestId)); // first-pk-ok: MJ: AI Agent Requests single PK ID
        if (!loaded) {
            return { RequestID: requestId, Succeeded: false, ErrorMessage: `Review request '${requestId}' could not be loaded.`, RecordedStatus: null };
        }
        if (request.Status !== 'Requested') {
            return {
                RequestID: request.ID,
                Succeeded: false,
                ErrorMessage: `Review request '${request.ID}' is already '${request.Status}' and cannot be settled again.`,
                RecordedStatus: request.Status,
            };
        }

        const payload: Record<string, string | number | boolean | null> = { ...(additionalData ?? {}), decision: responseDecisionValue };
        if (overruleReason.length > 0) payload['humanOverruleReason'] = overruleReason;

        request.Status = targetStatus;
        request.ResponseByUserID = stewardUser.ID;
        request.RespondedAt = new Date();
        request.ResponseSource = responseSource;
        request.Response = responseText;
        request.ResponseData = JSON.stringify(payload);

        const saved = await request.Save();
        if (!saved) {
            return {
                RequestID: request.ID,
                Succeeded: false,
                ErrorMessage: request.LatestResult?.CompleteMessage || `Failed to save settlement for request '${request.ID}'.`,
                RecordedStatus: null,
            };
        }

        return { RequestID: request.ID, Succeeded: true, ErrorMessage: null, RecordedStatus: request.Status };
    } catch (err) {
        return { RequestID: requestId, Succeeded: false, ErrorMessage: err instanceof Error ? err.message : String(err), RecordedStatus: null };
    }
}

function mapDecisionToRequestStatus(decision: ProposalSettlementDecision): MJAIAgentRequestEntity['Status'] {
    switch (decision) {
        case 'Approved': return 'Approved';
        case 'Rejected': return 'Rejected';
        case 'Provisional': return 'Responded';
    }
}

function mapDecisionToResponseDataValue(decision: ProposalSettlementDecision): string {
    switch (decision) {
        case 'Approved': return 'approved';
        case 'Rejected': return 'rejected';
        case 'Provisional': return 'provisional';
    }
}

// ============================================================================
// 4. D41 Fleet View (Readable Graphs Only, Counts Only, Read-Only)
// ============================================================================

/**
 * Builds the D41 Fleet View across every active graph the `viewerUser` has `Read` permission on.
 * Excludes unreadable graphs completely, returns counts-only statistics with ZERO raw proposal text,
 * and flags read-only `AutonomySuggestion` (`DecisionCount >= 50 && AgreementRate > 0.95`) without mutating DB rows.
 */
export async function BuildCanonFleetView(
    viewerUser: UserInfo | null | undefined,
    provider?: IMetadataProvider,
): Promise<CanonFleetViewResult> {
    const generatedAt = new Date();
    const md = provider ?? Metadata.Provider;
    if (!viewerUser || !md) {
        return { ViewerUserID: viewerUser?.ID ?? '', GeneratedAt: generatedAt, Graphs: [], Rows: [] };
    }

    const rv = RunView.FromMetadataProvider(md);
    const graphsRes = await rv.RunView<Pick<MJGraphEntity, 'ID' | 'Name' | 'GraphType' | 'Status'>>(
        {
            EntityName: GRAPH_ENTITY_NAME,
            Fields: ['ID', 'Name', 'GraphType', 'Status'],
            ExtraFilter: `[Status] = 'Active'`,
            OrderBy: 'Name ASC',
            ResultType: 'simple',
            IgnoreMaxRows: true,
        },
        viewerUser,
    );
    if (!graphsRes.Success) {
        throw new Error(`BuildCanonFleetView failed loading graphs: ${graphsRes.ErrorMessage}`);
    }

    const readableGraphs: Array<{ Graph: Pick<MJGraphEntity, 'ID' | 'Name' | 'GraphType' | 'Status'>; CanApprove: boolean }> = [];
    for (const graph of graphsRes.Results ?? []) {
        if (graph.Status !== 'Active') continue;
        if (!(await GraphEngine.Instance.CanUserReadGraph(viewerUser, graph.ID, md))) continue;
        const canApprove = await GraphEngine.Instance.CanUserApproveGraph(viewerUser, graph.ID, md);
        readableGraphs.push({ Graph: graph, CanApprove: canApprove });
    }

    if (readableGraphs.length === 0) {
        return { ViewerUserID: viewerUser.ID, GeneratedAt: generatedAt, Graphs: [], Rows: [] };
    }

    const readableGraphIds = new UUIDSet(readableGraphs.map((g) => g.Graph.ID));
    const graphInClause = readableGraphs.map((g) => `'${EscapeSQLString(g.Graph.ID)}'`).join(', ');
    const graphsEntityId = md.EntityByName?.(GRAPH_ENTITY_NAME)?.ID ?? null;
    const scopeEntityFilter = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';

    const [decisionClassesRes, proposalsRes] = await Promise.all([
        rv.RunView<DecisionClassRow>(
            {
                EntityName: GRAPH_DECISION_CLASSES_ENTITY_NAME,
                Fields: ['ID', 'GraphID', 'DecisionClass', 'Mode', 'LastChangedByUserID', 'LastChangedByUser', 'LastChangedAt'],
                ExtraFilter: `[GraphID] IN (${graphInClause})`,
                OrderBy: 'DecisionClass ASC',
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            viewerUser,
        ),
        rv.RunView<SettledProposalStatRow>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                // Select ONLY statistical columns — never pull Title, Claim, Rationale, ReviewBrief, or ProposedPayload.
                Fields: ['ID', 'PrimaryScopeRecordID', 'ProposalType', 'Status', 'AIReviewerDecision', 'HumanOverruleReason'],
                ExtraFilter:
                    `${scopeEntityFilter}[PrimaryScopeRecordID] IN (${graphInClause}) ` +
                    `AND [Status] IN ('Approved', 'Applied', 'Rejected')`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            viewerUser,
        ),
    ]);

    if (!decisionClassesRes.Success) {
        throw new Error(`BuildCanonFleetView failed loading decision classes: ${decisionClassesRes.ErrorMessage}`);
    }
    if (!proposalsRes.Success) {
        throw new Error(`BuildCanonFleetView failed loading settled proposal stats: ${proposalsRes.ErrorMessage}`);
    }

    const classesByGraph = new UUIDMap<DecisionClassRow[]>();
    for (const row of decisionClassesRes.Results ?? []) {
        if (!readableGraphIds.Has(row.GraphID)) continue;
        const list = classesByGraph.Get(row.GraphID) ?? [];
        list.push(row);
        classesByGraph.Set(row.GraphID, list);
    }

    const proposalsByGraph = new UUIDMap<SettledProposalStatRow[]>();
    for (const proposal of proposalsRes.Results ?? []) {
        const graphId = proposal.PrimaryScopeRecordID?.trim() ?? '';
        if (graphId.length === 0 || !readableGraphIds.Has(graphId)) continue;
        const list = proposalsByGraph.Get(graphId) ?? [];
        list.push(proposal);
        proposalsByGraph.Set(graphId, list);
    }

    const graphSummaries: CanonFleetGraphSummary[] = [];
    const allRows: CanonFleetDecisionClassRow[] = [];
    for (const entry of readableGraphs) {
        const rows = buildFleetRowsForGraph(
            entry.Graph,
            classesByGraph.Get(entry.Graph.ID) ?? [],
            proposalsByGraph.Get(entry.Graph.ID) ?? [],
        );
        graphSummaries.push({
            GraphID: entry.Graph.ID,
            GraphName: entry.Graph.Name,
            GraphType: entry.Graph.GraphType ?? 'Custom',
            IsCanon: (entry.Graph.GraphType ?? '').toLowerCase() === 'canon',
            CanApprove: entry.CanApprove,
            TotalDecisions: rows.reduce((sum, r) => sum + r.DecisionCount, 0),
            Classes: rows,
        });
        allRows.push(...rows);
    }

    return { ViewerUserID: viewerUser.ID, GeneratedAt: generatedAt, Graphs: graphSummaries, Rows: allRows };
}

function buildFleetRowsForGraph(
    graph: Pick<MJGraphEntity, 'ID' | 'Name'>,
    configuredClasses: readonly DecisionClassRow[],
    settledProposals: readonly SettledProposalStatRow[],
): CanonFleetDecisionClassRow[] {
    const classConfigByKey = new Map<string, DecisionClassRow>();
    const statsByClass = new Map<
        string,
        { DecisionCount: number; AgreedWithAICount: number; OverruledAICount: number; OverruleCategories: Map<string, number> }
    >();

    for (const dc of configuredClasses) {
        classConfigByKey.set(dc.DecisionClass, dc);
        statsByClass.set(dc.DecisionClass, { DecisionCount: 0, AgreedWithAICount: 0, OverruledAICount: 0, OverruleCategories: new Map() });
    }

    for (const proposal of settledProposals) {
        const decisionClass = proposal.ProposalType;
        let bucket = statsByClass.get(decisionClass);
        if (!bucket) {
            bucket = { DecisionCount: 0, AgreedWithAICount: 0, OverruledAICount: 0, OverruleCategories: new Map() };
            statsByClass.set(decisionClass, bucket);
        }
        bucket.DecisionCount++;
        const alignment = classifyAIAlignment(proposal);
        if (alignment === 'agreed') {
            bucket.AgreedWithAICount++;
        } else if (alignment === 'overruled') {
            bucket.OverruledAICount++;
            const category = CategorizeOverruleReason(proposal.HumanOverruleReason);
            bucket.OverruleCategories.set(category, (bucket.OverruleCategories.get(category) ?? 0) + 1);
        }
    }

    return [...statsByClass.keys()].sort((a, b) => a.localeCompare(b)).map((decisionClass) => {
        const config = classConfigByKey.get(decisionClass);
        const stats = statsByClass.get(decisionClass)!;
        const mode: MJGraphDecisionClassEntity['Mode'] = config?.Mode ?? DEFAULT_DECISION_CLASS_MODE;
        const comparedCount = stats.AgreedWithAICount + stats.OverruledAICount;
        const agreementRate = comparedCount > 0 ? stats.AgreedWithAICount / comparedCount : null;
        const autonomySuggestion =
            stats.DecisionCount >= MIN_DECISIONS_FOR_AUTONOMY_SUGGESTION &&
            agreementRate !== null &&
            agreementRate > MIN_AGREEMENT_RATE_FOR_AUTONOMY_SUGGESTION &&
            mode !== 'Auto';

        const overruleReasonCounts: CanonFleetOverruleReasonCount[] = [...stats.OverruleCategories.entries()]
            .map(([Category, Count]) => ({ Category, Count }))
            .sort((a, b) => b.Count - a.Count || a.Category.localeCompare(b.Category));

        return {
            GraphID: graph.ID,
            GraphName: graph.Name,
            DecisionClassID: config?.ID ?? null,
            DecisionClass: decisionClass,
            Mode: mode,
            LastChangedByUserID: config?.LastChangedByUserID ?? null,
            LastChangedByUser: config?.LastChangedByUser ?? null,
            LastChangedAt: config?.LastChangedAt ?? null,
            DecisionCount: stats.DecisionCount,
            AgreedWithAICount: stats.AgreedWithAICount,
            OverruledAICount: stats.OverruledAICount,
            AgreementRate: agreementRate,
            OverruleReasonCounts: overruleReasonCounts,
            AutonomySuggestion: autonomySuggestion,
            AutonomySuggestionNote: autonomySuggestion
                ? `${Math.round((agreementRate ?? 0) * 1000) / 10}% agreement over ${stats.DecisionCount} decisions — eligible for steward review of autonomy mode`
                : null,
        };
    });
}

function classifyAIAlignment(proposal: SettledProposalStatRow): 'agreed' | 'overruled' | 'uncompared' {
    const humanApproved = proposal.Status === 'Approved' || proposal.Status === 'Applied';
    const humanRejected = proposal.Status === 'Rejected';
    if (!humanApproved && !humanRejected) return 'uncompared';

    switch (proposal.AIReviewerDecision) {
        case 'Approve': return humanApproved ? 'agreed' : 'overruled';
        case 'Reject': return humanRejected ? 'agreed' : 'overruled';
        case 'Needs Revision': return (proposal.HumanOverruleReason?.trim().length ?? 0) > 0 ? 'overruled' : 'uncompared';
        default: return 'uncompared';
    }
}

/**
 * Normalizes a free-text `HumanOverruleReason` into a fixed counts-only category label so the
 * D41 Fleet View never surfaces raw proposal or steward text.
 */
export function CategorizeOverruleReason(rawReason: string | null | undefined): string {
    const text = rawReason?.trim().toLowerCase() ?? '';
    if (text.length === 0) return 'Unspecified';
    if (text.includes('withdraw')) return 'Withdrawn';
    if (text.includes('policy') || text.includes('authority') || text.includes('conflict') || text.includes('bylaw')) return 'Authority / Policy Conflict';
    if (text.includes('evidence') || text.includes('source') || text.includes('citation') || text.includes('unverified')) return 'Insufficient Evidence';
    if (text.includes('scope') || text.includes('narrow') || text.includes('broad') || text.includes('specific')) return 'Scope / Specificity';
    if (text.includes('duplicate') || text.includes('redundant') || text.includes('already exists')) return 'Duplicate / Redundant';
    if (text.includes('incorrect') || text.includes('inaccurate') || text.includes('wrong') || text.includes('hallucinat')) return 'Factual / Accuracy';
    if (text.includes('stale') || text.includes('supersed') || text.includes('outdated') || text.includes('expired')) return 'Timing / Superseded';
    return 'Other';
}

// ============================================================================
// 5. D43 Interactive Pre-Delete Sole-Source Warning
// ============================================================================

/**
 * Checks whether deleting `(documentEntityName, documentRecordId)` removes the **ONLY** remaining
 * `SourcedFrom` source for any `Approved` concept across graphs (D43 interactive pre-delete warning).
 */
export async function CheckDocumentSoleSourceApprovedConcepts(
    documentRecordId: string,
    documentEntityName: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<DocumentSoleSourceWarningResult> {
    const trimmedRecordId = documentRecordId.trim();
    const trimmedEntityName = documentEntityName.trim();
    const emptyResult: DocumentSoleSourceWarningResult = {
        DocumentEntityName: trimmedEntityName,
        DocumentRecordID: trimmedRecordId,
        HasWarnings: false,
        AffectedConcepts: [],
        SummaryMessage: null,
    };
    if (trimmedRecordId.length === 0 || trimmedEntityName.length === 0) return emptyResult;

    const md = provider ?? Metadata.Provider;
    const rv = RunView.FromMetadataProvider(md);
    const docEntityId = md.EntityByName?.(trimmedEntityName)?.ID ?? null;
    const conceptEntityId = md.EntityByName?.(GRAPH_CONCEPTS_ENTITY_NAME)?.ID ?? null;
    const targetEntityClause = docEntityId
        ? ` AND [TargetEntityID] = '${EscapeSQLString(docEntityId)}'`
        : ` AND [TargetEntity] = '${EscapeSQLString(trimmedEntityName)}'`;
    const sourceEntityClause = conceptEntityId
        ? ` AND [SourceEntityID] = '${EscapeSQLString(conceptEntityId)}'`
        : ` AND [SourceEntity] = '${EscapeSQLString(GRAPH_CONCEPTS_ENTITY_NAME)}'`;

    const matchingEdgesRes = await rv.RunView<SourcedFromEdgeRow>(
        {
            EntityName: GRAPH_EDGES_ENTITY_NAME,
            Fields: ['ID', 'GraphID', 'EdgeType', 'SourceEntityID', 'SourceEntity', 'SourceRecordID', 'TargetEntityID', 'TargetEntity', 'TargetRecordID', 'Status'],
            ExtraFilter:
                `[EdgeType] = '${SOURCED_FROM_EDGE_TYPE}' AND [Status] <> 'Rejected'` +
                ` AND [TargetRecordID] = '${EscapeSQLString(trimmedRecordId)}'${targetEntityClause}${sourceEntityClause}`,
            ResultType: 'simple',
            IgnoreMaxRows: true,
        },
        contextUser,
    );
    if (!matchingEdgesRes.Success) {
        throw new Error(`CheckDocumentSoleSourceApprovedConcepts failed loading SourcedFrom edges: ${matchingEdgesRes.ErrorMessage}`);
    }

    const candidateConceptIds: string[] = [];
    const seenCandidateIds = new UUIDSet();
    for (const edge of matchingEdgesRes.Results ?? []) {
        if (edge.Status === 'Rejected' || edge.EdgeType !== SOURCED_FROM_EDGE_TYPE) continue;
        if (!matchesDocumentEndpoint(edge, trimmedEntityName, docEntityId, trimmedRecordId)) continue;
        const conceptId = edge.SourceRecordID?.trim() ?? '';
        if (conceptId.length > 0 && !seenCandidateIds.Has(conceptId)) {
            seenCandidateIds.Add(conceptId);
            candidateConceptIds.push(conceptId);
        }
    }
    if (candidateConceptIds.length === 0) return emptyResult;

    const conceptInClause = candidateConceptIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const [conceptsRes, allSourcesRes] = await Promise.all([
        rv.RunView<ApprovedConceptRow>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                Fields: ['ID', 'Name', 'GraphID', 'Graph', 'Status', 'ApprovalMode'],
                ExtraFilter: `[ID] IN (${conceptInClause}) AND [Status] = 'Approved'`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            contextUser,
        ),
        rv.RunView<SourcedFromEdgeRow>(
            {
                EntityName: GRAPH_EDGES_ENTITY_NAME,
                Fields: ['ID', 'GraphID', 'EdgeType', 'SourceEntityID', 'SourceEntity', 'SourceRecordID', 'TargetEntityID', 'TargetEntity', 'TargetRecordID', 'Status'],
                ExtraFilter:
                    `[EdgeType] = '${SOURCED_FROM_EDGE_TYPE}' AND [Status] <> 'Rejected'` +
                    ` AND [SourceRecordID] IN (${conceptInClause})${sourceEntityClause}`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            contextUser,
        ),
    ]);

    if (!conceptsRes.Success) {
        throw new Error(`CheckDocumentSoleSourceApprovedConcepts failed loading Approved concepts: ${conceptsRes.ErrorMessage}`);
    }
    if (!allSourcesRes.Success) {
        throw new Error(`CheckDocumentSoleSourceApprovedConcepts failed loading remaining SourcedFrom edges: ${allSourcesRes.ErrorMessage}`);
    }

    return buildSoleSourceWarningResult(
        trimmedEntityName,
        trimmedRecordId,
        docEntityId,
        conceptsRes.Results ?? [],
        allSourcesRes.Results ?? [],
    );
}

function buildSoleSourceWarningResult(
    documentEntityName: string,
    documentRecordId: string,
    docEntityId: string | null,
    approvedConcepts: readonly ApprovedConceptRow[],
    allSourcedFromEdges: readonly SourcedFromEdgeRow[],
): DocumentSoleSourceWarningResult {
    const activeEdgesByConcept = new UUIDMap<SourcedFromEdgeRow[]>();
    for (const edge of allSourcedFromEdges) {
        if (edge.Status === 'Rejected' || edge.EdgeType !== SOURCED_FROM_EDGE_TYPE) continue;
        const list = activeEdgesByConcept.Get(edge.SourceRecordID) ?? [];
        list.push(edge);
        activeEdgesByConcept.Set(edge.SourceRecordID, list);
    }

    const warnings: SoleSourceApprovedConceptWarning[] = [];
    for (const concept of approvedConcepts) {
        if (concept.Status !== 'Approved') continue;
        const edgesForConcept = activeEdgesByConcept.Get(concept.ID) ?? [];
        const hasAnotherSource = edgesForConcept.some(
            (edge) => !matchesDocumentEndpoint(edge, documentEntityName, docEntityId, documentRecordId),
        );
        if (hasAnotherSource) continue;

        const graphName = concept.Graph?.trim() || concept.GraphID;
        const nonHumanNote =
            concept.ApprovalMode === 'Policy' || concept.ApprovalMode === 'AI Reviewer'
                ? ' Because this concept was not approved by a person, it will be hidden from non-approvers until a steward resolves it.'
                : '';

        warnings.push({
            ConceptID: concept.ID,
            ConceptName: concept.Name,
            GraphID: concept.GraphID,
            GraphName: graphName,
            ApprovalMode: concept.ApprovalMode,
            WarningMessage:
                `"${concept.Name}" in graph "${graphName}" has no other SourcedFrom source. ` +
                `Deleting this document will keep the concept and queue a steward review to attach a replacement source or deprecate it.${nonHumanNote}`,
        });
    }

    warnings.sort((a, b) => a.GraphName.localeCompare(b.GraphName) || a.ConceptName.localeCompare(b.ConceptName));

    return {
        DocumentEntityName: documentEntityName,
        DocumentRecordID: documentRecordId,
        HasWarnings: warnings.length > 0,
        AffectedConcepts: warnings,
        SummaryMessage:
            warnings.length > 0
                ? `This document is the sole remaining source for ${warnings.length} approved ${warnings.length === 1 ? 'concept' : 'concepts'}. Deletion is allowed; affected concepts will be kept and sent to stewards for review.`
                : null,
    };
}

function matchesDocumentEndpoint(
    edge: SourcedFromEdgeRow,
    documentEntityName: string,
    documentEntityId: string | null,
    documentRecordId: string,
): boolean {
    const recordMatches =
        IsValidUUID(edge.TargetRecordID) && IsValidUUID(documentRecordId)
            ? UUIDsEqual(edge.TargetRecordID, documentRecordId)
            : edge.TargetRecordID.trim().toLowerCase() === documentRecordId.trim().toLowerCase();
    if (!recordMatches) return false;
    if (documentEntityId && edge.TargetEntityID) {
        return UUIDsEqual(edge.TargetEntityID, documentEntityId);
    }
    if (edge.TargetEntity) {
        return edge.TargetEntity.trim().toLowerCase() === documentEntityName.trim().toLowerCase();
    }
    return true;
}
