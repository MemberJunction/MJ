/**
 * @fileoverview Canon Steward Review Queue clustering, impact ordering, individual-row batch
 * settlement, D41 counts-only Fleet View, and D43 interactive pre-delete sole-source warning.
 *
 * Single canonical server implementation for Wave 5 Slice 5.4 (Findings 598–601, 617–618):
 * - D67: Groups similar review requests via {@link ClusteringEngine.RunPipeline} over content-aware
 *   feature vectors (or precomputed concept embeddings) with configurable Knowledge Hub settings.
 * - Batch settlement enforces a direct human client CRUD boundary (`IsInDirectClientCrud`),
 *   persisting EACH `MJ: AI Agent Requests` row singly so every settlement gets its own audit trail.
 * - D41 Fleet View: strictly excludes unreadable graphs via `GraphEngine.Instance.CanUserReadGraph`,
 *   returns counts-only statistics (ZERO proposal text), keys decision classes via
 *   `FormatDecisionClassKey`, counts ONLY human-settled rows via `EvaluateHumanAIAgreement`, and
 *   delegates suggestions to `ComputeDecisionClassAutonomySuggestionsFromSettings` (D32 floor).
 * - D43 Interactive Pre-Delete Warning: identifies `Approved` concepts across readable graphs for
 *   which a Content Source, Content Item, or Chunk being deleted is the sole remaining `SourcedFrom`
 *   source (warning without blocking).
 *
 * @module @memberjunction/clustering-engine
 */

import {
    IMetadataProvider,
    Metadata,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
} from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    GraphEngine,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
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
    ClusterResult,
    DefaultClusterConfig,
} from '../types';
import {
    BuildFleetRowsForGraph,
    BuildReviewRequestInputVectors,
    CANON_REVIEW_CLUSTER_SETTING_KEYS,
    CategorizeOverruleReason,
    DEFAULT_CANON_CLUSTER_EPSILON,
    DEFAULT_CANON_CLUSTER_MIN_POINTS,
    DEFAULT_FLEET_HISTORY_CAP_PER_GRAPH,
    ExpandDocumentDeletionEndpoints,
    ExtractConceptTypeFromPayload,
    LoadHumanSettledRequestIds,
    LoadRatificationRequestIds,
    MapDecisionToRequestStatus,
    MapDecisionToResponseDataValue,
    MatchesAnyDocumentEndpoint,
    ReadCanonFleetHistoryCapPerGraph,
    ReadCanonReviewClusterSettings,
    ResolveConceptTypeMap,
    RunChunkedInView,
    SettleSingleReviewRequest,
    type FleetDecisionClassConfigRow,
    type FleetSettledProposalStatRow,
} from './CanonReviewRequestClustererHelpers';

export { CANON_REVIEW_CLUSTER_SETTING_KEYS, CategorizeOverruleReason };

const GRAPH_ENTITY_NAME = 'MJ: Graphs';
const GRAPH_CONCEPTS_ENTITY_NAME = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY_NAME = 'MJ: Graph Edges';
const GRAPH_DECISION_CLASSES_ENTITY_NAME = 'MJ: Graph Decision Classes';
const SOURCED_FROM_EDGE_TYPE = 'SourcedFrom';
const DEFAULT_KMEANS_CLUSTERS = 3; // Fallback K value when caller selects KMeans without explicit K
const DEFAULT_CLUSTER_COLOR_TOKEN = 'var(--mj-brand-primary)'; // Design token fallback (Finding 617: no raw hex)

/** Refusal message when `BatchSettleReviewRequests` is invoked outside a direct human client CRUD boundary (Finding 601). */
export const BATCH_SETTLE_CLIENT_BOUNDARY_REQUIRED_MESSAGE =
    'BatchSettleReviewRequests requires a direct human client CRUD boundary; agent runs and server-only scopes are refused.';

/** Review queue item representing a pending Canon proposal approval request. */
export interface CanonReviewQueueItem {
    readonly RequestID: string;
    readonly ProposalID: string;
    readonly GraphID: string | null;
    readonly GraphName?: string | null;
    readonly Title: string;
    readonly Claim?: string | null;
    readonly Rationale?: string | null;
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

/** Options for {@link LoadAndGroupCanonReviewQueue}. */
export interface LoadAndGroupCanonReviewQueueOptions extends GroupSimilarReviewRequestsOptions {
    readonly GraphID?: string | null;
    readonly ImpactFilter?: MJAIAgentLearningCycleProposalEntity['ImpactLevel'] | 'All';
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
    readonly BlindDecisionCount: number;
    readonly AgreedWithAICount: number;
    readonly OverruledAICount: number;
    readonly AgreementRate: number | null;
    readonly OverallAgreedWithAICount: number;
    readonly OverallOverruledAICount: number;
    readonly OverallAgreementRate: number | null;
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
    readonly HistoryTruncated: boolean;
    readonly TotalDecisions: number;
    readonly Classes: CanonFleetDecisionClassRow[];
}

/** Full D41 Fleet View payload: readable graphs only, counts-only, strictly read-only. */
export interface CanonFleetViewResult {
    readonly ViewerUserID: string;
    readonly GeneratedAt: Date;
    readonly HistoryLimitPerGraph: number;
    readonly HistoryTruncated: boolean;
    readonly TruncatedGraphNames: string[];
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

type SourcedFromEdgeRow = Pick<
    MJGraphEdgeEntity,
    'ID' | 'GraphID' | 'EdgeType' | 'SourceEntityID' | 'SourceEntity' | 'SourceRecordID' | 'TargetEntityID' | 'TargetEntity' | 'TargetRecordID' | 'Status'
>;
type ApprovedConceptRow = Pick<
    MJGraphConceptEntity,
    'ID' | 'Name' | 'GraphID' | 'Graph' | 'Status' | 'ApprovalMode'
>;
type OpenReviewRequestRow = Pick<MJAIAgentRequestEntity, 'ID' | 'RequestedAt'>;
type OpenLinkedProposalRow = Pick<
    MJAIAgentLearningCycleProposalEntity,
    | 'ID'
    | 'ApprovalRequestID'
    | 'PrimaryScopeRecordID'
    | 'Title'
    | 'Claim'
    | 'Rationale'
    | 'ProposalType'
    | 'AppliedGraphConceptID'
    | 'ProposedPayload'
    | 'ImpactLevel'
    | 'ConfidenceScore'
    | 'PromotionRoute'
    | 'ReviewByDate'
    | 'AIReviewerDecision'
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
    const minPoints = Math.max(2, options?.MinPoints ?? DEFAULT_CANON_CLUSTER_MIN_POINTS);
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
        Epsilon: options?.Epsilon ?? DEFAULT_CANON_CLUSTER_EPSILON,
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

    const vectors = BuildReviewRequestInputVectors(clusterable);
    const clusterResult = await engine.RunPipeline(config, new InMemoryVectorSource(vectors));
    return assembleReviewRequestGroups(clusterable, excluded, clusterResult, minPoints, eligibleLevels);
}

/**
 * Server-authoritative loader + clusterer for the Steward Review Queue (Finding 598):
 * Loads pending Canon requests readable by `viewerUser`, resolves real `ConceptTypeName` from
 * `MJ: Graph Concepts` / `ProposedPayload`, reads Knowledge Hub `canon.reviewQueue.*` thresholds,
 * and groups similar requests via {@link ClusteringEngine.RunPipeline}.
 */
export async function LoadAndGroupCanonReviewQueue(
    viewerUser: UserInfo,
    provider?: IMetadataProvider,
    options?: LoadAndGroupCanonReviewQueueOptions,
): Promise<CanonReviewRequestGroupingResult<CanonReviewQueueItem>> {
    const md = provider ?? Metadata.Provider;
    const rv = RunView.FromMetadataProvider(md);
    const requestTypeFilter =
        `[RequestTypeID] IN ('${EscapeSQLString(LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID)}', '${EscapeSQLString(CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID)}')`;
    const reqRes = await rv.RunView<OpenReviewRequestRow>(
        {
            EntityName: AGENT_REQUESTS_ENTITY,
            Fields: ['ID', 'RequestedAt'],
            ExtraFilter: `[Status] = 'Requested' AND ${requestTypeFilter}`,
            OrderBy: 'Priority DESC, RequestedAt ASC',
            ResultType: 'simple',
            IgnoreMaxRows: true,
            BypassCache: true,
        },
        viewerUser,
    );
    if (!reqRes.Success) {
        throw new Error(`LoadAndGroupCanonReviewQueue failed loading open requests: ${reqRes.ErrorMessage}`);
    }
    const openReqs = reqRes.Results ?? [];
    if (openReqs.length === 0) {
        return GroupSimilarReviewRequests([], options);
    }

    const proposals = await RunChunkedInView<OpenLinkedProposalRow>(
        rv,
        PROPOSAL_LEDGER_ENTITY,
        [
            'ID',
            'ApprovalRequestID',
            'PrimaryScopeRecordID',
            'Title',
            'Claim',
            'Rationale',
            'ProposalType',
            'AppliedGraphConceptID',
            'ProposedPayload',
            'ImpactLevel',
            'ConfidenceScore',
            'PromotionRoute',
            'ReviewByDate',
            'AIReviewerDecision',
        ],
        'ApprovalRequestID',
        openReqs.map((r) => r.ID),
        '',
        viewerUser,
    );
    const proposalByReqId = new UUIDMap<OpenLinkedProposalRow>();
    const conceptIds: string[] = [];
    for (const p of proposals) {
        if (p.ApprovalRequestID) proposalByReqId.Set(p.ApprovalRequestID, p);
        if (p.AppliedGraphConceptID) conceptIds.push(p.AppliedGraphConceptID);
    }

    const [conceptTypeById, settings] = await Promise.all([
        ResolveConceptTypeMap(rv, conceptIds, viewerUser),
        ReadCanonReviewClusterSettings(viewerUser, md),
    ]);

    const readableCache = new UUIDMap<boolean>();
    const items: CanonReviewQueueItem[] = [];
    for (const req of openReqs) {
        const prop = proposalByReqId.Get(req.ID);
        if (!prop) continue;
        const graphId = prop.PrimaryScopeRecordID?.trim() || null;
        if (options?.GraphID && (!graphId || !UUIDsEqual(graphId, options.GraphID))) continue;
        if (options?.ImpactFilter && options.ImpactFilter !== 'All' && prop.ImpactLevel !== options.ImpactFilter) continue;
        if (graphId) {
            let canRead = readableCache.Get(graphId);
            if (canRead === undefined) {
                canRead = await GraphEngine.Instance.CanUserReadGraph(viewerUser, graphId, md);
                readableCache.Set(graphId, canRead);
            }
            if (!canRead) continue;
        }
        const conceptTypeName =
            (prop.AppliedGraphConceptID ? conceptTypeById.Get(prop.AppliedGraphConceptID) ?? null : null) ??
            ExtractConceptTypeFromPayload(prop.ProposedPayload);
        items.push({
            RequestID: req.ID,
            ProposalID: prop.ID,
            GraphID: graphId,
            Title: prop.Title,
            Claim: prop.Claim,
            Rationale: prop.Rationale,
            ProposalType: prop.ProposalType,
            ConceptTypeName: conceptTypeName,
            ImpactLevel: prop.ImpactLevel,
            ConfidenceScore: prop.ConfidenceScore,
            PromotionRoute: prop.PromotionRoute,
            ReviewByDate: prop.ReviewByDate,
            RequestedAt: req.RequestedAt,
            AIReviewerDecision: prop.AIReviewerDecision,
        });
    }

    return GroupSimilarReviewRequests(items, {
        ...options,
        Epsilon: options?.Epsilon ?? settings.Epsilon,
        MinPoints: options?.MinPoints ?? settings.MinPoints,
    });
}

function assembleReviewRequestGroups<T extends CanonReviewQueueItem>(
    clusterable: readonly T[],
    excluded: readonly T[],
    clusterResult: ClusterResult,
    minPoints: number,
    eligibleLevels: ReadonlySet<NonNullable<MJAIAgentLearningCycleProposalEntity['ImpactLevel']>>,
): CanonReviewRequestGroupingResult<T> {
    const itemByKey = new UUIDMap<T>();
    for (const item of clusterable) itemByKey.Set(item.RequestID, item);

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
            Color: info?.Color || DEFAULT_CLUSTER_COLOR_TOKEN,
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
// 3. Single-Row Persisted Batch Settlement (Direct Client Boundary Required)
// ============================================================================

/**
 * Clears N similar review requests in one steward action while **persisting EACH
 * `MJ: AI Agent Requests` row singly** via its own `InnerLoad` + `Save()` call so every
 * settled request gets its own audit trail and ledger row (Finding 601).
 *
 * Requires an active direct human client CRUD boundary (`ServerOperationScopeManager.IsInDirectClientCrud`);
 * refuses server-only / agent scopes cleanly before touching any request.
 */
export async function BatchSettleReviewRequests(
    requestIds: readonly string[],
    decision: ProposalSettlementDecision,
    stewardUser: UserInfo,
    provider?: IMetadataProvider,
    options?: BatchSettleReviewRequestOptions,
): Promise<BatchReviewRequestSettlementResult> {
    if (!ServerOperationScopeManager.Instance.IsInDirectClientCrud()) {
        throw new Error(BATCH_SETTLE_CLIENT_BOUNDARY_REQUIRED_MESSAGE);
    }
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

    // Group settlement cannot extend a Provisional ratification window (Finding 841 policy preserved).
    const isBatchMulti = dedupedIds.length > 1;
    const hasExtensionField = Boolean(options?.AdditionalResponseData && 'extensionReason' in options.AdditionalResponseData);
    if (isBatchMulti && (hasExtensionField || decision === 'Provisional')) {
        const linkedRatifications = await LoadRatificationRequestIds(dedupedIds, stewardUser, md);
        if (hasExtensionField || linkedRatifications.Size > 0) {
            throw new Error(
                'Extending a Provisional ratification window is not permitted in group settlement; settle Ratify Provisional Item requests individually.',
            );
        }
    }

    const targetStatus = MapDecisionToRequestStatus(decision);
    const responseDecisionValue = MapDecisionToResponseDataValue(decision);
    const overruleReason = options?.HumanOverruleReason?.trim() || '';
    const responseText = options?.ResponseText?.trim() || overruleReason || `Steward batch ${decision.toLowerCase()}`;
    const responseSource: MJAIAgentRequestEntity['ResponseSource'] = options?.ResponseSource ?? 'Dashboard';

    const results: BatchReviewRequestSettlementItem[] = [];
    let succeededCount = 0;

    for (const requestId of dedupedIds) {
        const outcome = await SettleSingleReviewRequest(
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

// ============================================================================
// 4. D41 Fleet View (Readable Graphs Only, Counts Only, Read-Only)
// ============================================================================

/**
 * Builds the canonical D41 Fleet View across every active graph the `viewerUser` can read (Finding 600).
 * Excludes unreadable graphs completely, returns counts-only statistics with ZERO raw proposal text,
 * keys decision classes via `FormatDecisionClassKey`, counts ONLY human-settled rows via
 * `EvaluateHumanAIAgreement`, and delegates autonomy suggestions to
 * `ComputeDecisionClassAutonomySuggestionsFromSettings` (D32 floor + host thresholds).
 */
export async function BuildCanonFleetView(
    viewerUser: UserInfo | null | undefined,
    provider?: IMetadataProvider,
): Promise<CanonFleetViewResult> {
    const generatedAt = new Date();
    const md = provider ?? Metadata.Provider;
    const empty: CanonFleetViewResult = {
        ViewerUserID: viewerUser?.ID ?? '',
        GeneratedAt: generatedAt,
        HistoryLimitPerGraph: DEFAULT_FLEET_HISTORY_CAP_PER_GRAPH,
        HistoryTruncated: false,
        TruncatedGraphNames: [],
        Graphs: [],
        Rows: [],
    };
    if (!viewerUser || !md) return empty;

    const rv = RunView.FromMetadataProvider(md);
    const graphsRes = await rv.RunView<Pick<MJGraphEntity, 'ID' | 'Name' | 'GraphType' | 'Status'>>(
        {
            EntityName: GRAPH_ENTITY_NAME,
            Fields: ['ID', 'Name', 'GraphType', 'Status'],
            ExtraFilter: `[Status] = 'Active'`,
            OrderBy: 'Name ASC',
            ResultType: 'simple',
            IgnoreMaxRows: true,
            BypassCache: true,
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
    if (readableGraphs.length === 0) return empty;

    const historyLimit = await ReadCanonFleetHistoryCapPerGraph(viewerUser, md);
    const readableGraphIds = new UUIDSet(readableGraphs.map((g) => g.Graph.ID));
    const graphInClause = readableGraphs.map((g) => `'${EscapeSQLString(g.Graph.ID)}'`).join(', ');
    const graphsEntityId = md.EntityByName?.(GRAPH_ENTITY_NAME)?.ID ?? null;
    const scopeFilter = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';

    const decisionClassesPromise = rv.RunView<FleetDecisionClassConfigRow>(
        {
            EntityName: GRAPH_DECISION_CLASSES_ENTITY_NAME,
            Fields: ['ID', 'GraphID', 'DecisionClass', 'Mode', 'LastChangedByUserID', 'LastChangedByUser', 'LastChangedAt'],
            ExtraFilter: `[GraphID] IN (${graphInClause})`,
            OrderBy: 'DecisionClass ASC',
            ResultType: 'simple',
            IgnoreMaxRows: true,
            BypassCache: true,
        },
        viewerUser,
    );

    const perGraphProposalQueries = readableGraphs.map((g) => ({
        EntityName: PROPOSAL_LEDGER_ENTITY,
        // Strictly statistical columns — never pull Title, Claim, Rationale, or ProposedPayload.
        Fields: [
            'ID',
            'PrimaryScopeRecordID',
            'ProposalType',
            'AppliedGraphConceptID',
            'ApprovalRequestID',
            'PromotionRoute',
            'Status',
            'AIReviewerDecision',
            'HumanOverruleReason',
            'ReviewBrief',
        ],
        ExtraFilter:
            `${scopeFilter}LOWER([PrimaryScopeRecordID]) = '${EscapeSQLString(g.Graph.ID.toLowerCase())}' ` +
            `AND [Status] IN ('Approved', 'Applied', 'Rejected')`,
        OrderBy: '__mj_UpdatedAt DESC',
        MaxRows: historyLimit + 1,
        ResultType: 'simple' as const,
        BypassCache: true,
    }));

    const [decisionClassesRes, perGraphResults] = await Promise.all([
        decisionClassesPromise,
        rv.RunViews<FleetSettledProposalStatRow>(perGraphProposalQueries, viewerUser),
    ]);
    if (!decisionClassesRes.Success) {
        throw new Error(`BuildCanonFleetView failed loading decision classes: ${decisionClassesRes.ErrorMessage}`);
    }

    const classesByGraph = new UUIDMap<FleetDecisionClassConfigRow[]>();
    for (const row of decisionClassesRes.Results ?? []) {
        if (!readableGraphIds.Has(row.GraphID)) continue;
        const list = classesByGraph.Get(row.GraphID) ?? [];
        list.push(row);
        classesByGraph.Set(row.GraphID, list);
    }

    const proposalsByGraph = new UUIDMap<FleetSettledProposalStatRow[]>();
    const truncatedGraphIds = new UUIDSet();
    const allRequestIds: string[] = [];
    const allConceptIds: string[] = [];

    for (let i = 0; i < readableGraphs.length; i++) {
        const graphId = readableGraphs[i].Graph.ID;
        const normalizedGraphId = NormalizeUUID(graphId);
        const res = perGraphResults[i];
        if (!res?.Success) {
            throw new Error(`BuildCanonFleetView failed loading settled proposal stats: ${res?.ErrorMessage ?? 'unknown error'}`);
        }
        const rawRows = (res.Results ?? []).filter((p) => {
            const pGraph = p.PrimaryScopeRecordID?.trim() ?? '';
            return pGraph.length > 0 && NormalizeUUID(pGraph) === normalizedGraphId;
        });
        if (rawRows.length > historyLimit) {
            truncatedGraphIds.Add(graphId);
        }
        const bounded = rawRows.slice(0, historyLimit);
        proposalsByGraph.Set(graphId, bounded);
        for (const p of bounded) {
            if (p.ApprovalRequestID) allRequestIds.push(p.ApprovalRequestID);
            if (p.AppliedGraphConceptID) allConceptIds.push(p.AppliedGraphConceptID);
        }
    }

    const [humanSettledRequestIds, conceptTypeById] = await Promise.all([
        LoadHumanSettledRequestIds(rv, allRequestIds, viewerUser, md),
        ResolveConceptTypeMap(rv, allConceptIds, viewerUser),
    ]);

    const graphSummaries: CanonFleetGraphSummary[] = [];
    const allRows: CanonFleetDecisionClassRow[] = [];
    for (const entry of readableGraphs) {
        const rows = await BuildFleetRowsForGraph(
            entry.Graph,
            classesByGraph.Get(entry.Graph.ID) ?? [],
            proposalsByGraph.Get(entry.Graph.ID) ?? [],
            humanSettledRequestIds,
            conceptTypeById,
            viewerUser,
            md,
        );
        graphSummaries.push({
            GraphID: entry.Graph.ID,
            GraphName: entry.Graph.Name,
            GraphType: entry.Graph.GraphType ?? 'Custom',
            IsCanon: (entry.Graph.GraphType ?? '').toLowerCase() === 'canon',
            CanApprove: entry.CanApprove,
            HistoryTruncated: truncatedGraphIds.Has(entry.Graph.ID),
            TotalDecisions: rows.reduce((sum, r) => sum + r.DecisionCount, 0),
            Classes: rows,
        });
        allRows.push(...rows);
    }

    const truncatedNames = readableGraphs.filter((g) => truncatedGraphIds.Has(g.Graph.ID)).map((g) => g.Graph.Name);
    return {
        ViewerUserID: viewerUser.ID,
        GeneratedAt: generatedAt,
        HistoryLimitPerGraph: historyLimit,
        HistoryTruncated: truncatedNames.length > 0,
        TruncatedGraphNames: truncatedNames,
        Graphs: graphSummaries,
        Rows: allRows,
    };
}

// ============================================================================
// 5. D43 Interactive Pre-Delete Sole-Source Warning
// ============================================================================

/**
 * Checks whether deleting `(documentEntityName, documentRecordId)` (including a Content Source's
 * child Content Items & Chunks, or a Content Item's child Chunks) removes the **ONLY** remaining
 * `SourcedFrom` source for any `Approved` concept in graphs `contextUser` can read (Finding 599).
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
    const deletedTargets = await ExpandDocumentDeletionEndpoints(trimmedEntityName, trimmedRecordId, contextUser, md);
    const conceptEntityId = md.EntityByName?.(GRAPH_CONCEPTS_ENTITY_NAME)?.ID ?? null;
    const sourceEntityClause = conceptEntityId
        ? ` AND [SourceEntityID] = '${EscapeSQLString(conceptEntityId)}'`
        : ` AND [SourceEntity] = '${EscapeSQLString(GRAPH_CONCEPTS_ENTITY_NAME)}'`;

    const uniqueTargetRecordIds = [...new UUIDSet(deletedTargets.map((t) => t.RecordID))];
    const matchingEdges = await RunChunkedInView<SourcedFromEdgeRow>(
        rv,
        GRAPH_EDGES_ENTITY_NAME,
        ['ID', 'GraphID', 'EdgeType', 'SourceEntityID', 'SourceEntity', 'SourceRecordID', 'TargetEntityID', 'TargetEntity', 'TargetRecordID', 'Status'],
        'TargetRecordID',
        uniqueTargetRecordIds,
        `[EdgeType] = '${SOURCED_FROM_EDGE_TYPE}' AND [Status] <> 'Rejected'${sourceEntityClause}`,
        contextUser,
        true,
    );

    const candidateConceptIds: string[] = [];
    const seenCandidateIds = new UUIDSet();
    for (const edge of matchingEdges) {
        if (edge.Status === 'Rejected' || edge.EdgeType !== SOURCED_FROM_EDGE_TYPE) continue;
        if (!MatchesAnyDocumentEndpoint(edge, deletedTargets)) continue;
        const conceptId = edge.SourceRecordID?.trim() ?? '';
        if (conceptId.length > 0 && !seenCandidateIds.Has(conceptId)) {
            seenCandidateIds.Add(conceptId);
            candidateConceptIds.push(conceptId);
        }
    }
    if (candidateConceptIds.length === 0) return emptyResult;

    const [concepts, allSources] = await Promise.all([
        RunChunkedInView<ApprovedConceptRow>(
            rv,
            GRAPH_CONCEPTS_ENTITY_NAME,
            ['ID', 'Name', 'GraphID', 'Graph', 'Status', 'ApprovalMode'],
            'ID',
            candidateConceptIds,
            `[Status] = 'Approved'`,
            contextUser,
        ),
        RunChunkedInView<SourcedFromEdgeRow>(
            rv,
            GRAPH_EDGES_ENTITY_NAME,
            ['ID', 'GraphID', 'EdgeType', 'SourceEntityID', 'SourceEntity', 'SourceRecordID', 'TargetEntityID', 'TargetEntity', 'TargetRecordID', 'Status'],
            'SourceRecordID',
            candidateConceptIds,
            `[EdgeType] = '${SOURCED_FROM_EDGE_TYPE}' AND [Status] <> 'Rejected'${sourceEntityClause}`,
            contextUser,
            true,
        ),
    ]);

    // Filter concepts to readable graphs so pre-delete warnings never leak unreadable concept names.
    const readableGraphCache = new UUIDMap<boolean>();
    const readableConcepts: ApprovedConceptRow[] = [];
    for (const concept of concepts) {
        if (concept.Status !== 'Approved') continue;
        let canRead = readableGraphCache.Get(concept.GraphID);
        if (canRead === undefined) {
            canRead = await GraphEngine.Instance.CanUserReadGraph(contextUser, concept.GraphID, md);
            readableGraphCache.Set(concept.GraphID, canRead);
        }
        if (canRead) readableConcepts.push(concept);
    }

    const activeEdgesByConcept = new UUIDMap<SourcedFromEdgeRow[]>();
    for (const edge of allSources) {
        if (edge.Status === 'Rejected' || edge.EdgeType !== SOURCED_FROM_EDGE_TYPE) continue;
        const list = activeEdgesByConcept.Get(edge.SourceRecordID) ?? [];
        list.push(edge);
        activeEdgesByConcept.Set(edge.SourceRecordID, list);
    }

    const warnings: SoleSourceApprovedConceptWarning[] = [];
    for (const concept of readableConcepts) {
        const edgesForConcept = activeEdgesByConcept.Get(concept.ID) ?? [];
        const hasAnotherSource = edgesForConcept.some((edge) => !MatchesAnyDocumentEndpoint(edge, deletedTargets));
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
        DocumentEntityName: trimmedEntityName,
        DocumentRecordID: trimmedRecordId,
        HasWarnings: warnings.length > 0,
        AffectedConcepts: warnings,
        SummaryMessage:
            warnings.length > 0
                ? `This document is the sole remaining source for ${warnings.length} approved ${warnings.length === 1 ? 'concept' : 'concepts'}. Deletion is allowed; affected concepts will be kept and sent to stewards for review.`
                : null,
    };
}
