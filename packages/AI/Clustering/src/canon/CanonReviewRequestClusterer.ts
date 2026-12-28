/**
 * @fileoverview Canon Steward Review Queue clustering, impact ordering, and single-row persisted
 * batch settlement (Wave 5 Slice 5.4, Decisions A53 & A54, Findings 598, 601, 617–618, 978–987, 1013–1014).
 *
 * D41 Fleet View and D43 Pre-Delete Sole-Source checks live in sibling `./CanonStewardGovernance.ts`.
 *
 * @module @memberjunction/clustering-engine
 */

import {
    IMetadataProvider,
    LogWarning,
    Metadata,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
} from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    BuildCaseInsensitiveUUIDInValues,
    BuildProvisionalTargetKey,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    ClassifyReviewBriefBlindSample,
    CountStoredProvisionalExtensionsBatch,
    DEFAULT_MAX_PROVISIONAL_EXTENSIONS,
    EvaluateAuthorizationChecks,
    FormatDecisionClassKey,
    FormatProvisionalExtensionCapError,
    GraphEngine,
    IsDecisionClassBlockedFromAutonomySuggestion,
    IsUserProposerOfProposal,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    LoadConceptTypesById,
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentRequestEntity,
    MJGraphEntity,
    PROPOSAL_LEDGER_ENTITY,
    ProposalSettlementDecision,
    RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
    ReadProvisionalMaxExtensions,
    RedactUnsettledBlindReviewBrief,
    ResolveProposalConceptTypeName,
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
    ClusterResult,
    DefaultClusterConfig,
} from '../types';
import {
    BuildReviewRequestInputVectors,
    CANON_REVIEW_CLUSTER_SETTING_KEYS,
    ComputeOverruleRequiredDecisions,
    DEFAULT_CANON_CLUSTER_EPSILON,
    DEFAULT_CANON_CLUSTER_MIN_POINTS,
    DoesDecisionOverruleVisibleAI,
    LoadProposalsForSettlement,
    MapDecisionToRequestStatus,
    MapDecisionToResponseDataValue,
    ReadCanonMaxBatchSettleSize,
    ReadCanonReviewClusterSettings,
    ResolvePerItemOverruleReason,
    RunChunkedInView,
    SettleSingleReviewRequest,
    ValidateBatchItemEligibility,
} from './CanonReviewRequestClustererHelpers';

export { CANON_REVIEW_CLUSTER_SETTING_KEYS };

const GRAPH_ENTITY_NAME = 'MJ: Graphs';
const DEFAULT_KMEANS_CLUSTERS = 3; // Fallback K value when caller selects KMeans without explicit K
const DEFAULT_CLUSTER_COLOR_TOKEN = 'var(--mj-brand-primary)'; // Design token fallback (Finding 617)

/** Refusal message when `BatchSettleReviewRequests` is invoked outside a direct human client CRUD boundary (Finding 601). */
export const BATCH_SETTLE_CLIENT_BOUNDARY_REQUIRED_MESSAGE =
    'BatchSettleReviewRequests requires a direct human client CRUD boundary; agent runs and server-only scopes are refused.';

/** Review queue item representing a pending Canon proposal approval request (server-assembled). */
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
    readonly IsProvisional?: boolean;
    readonly ReviewByDate?: Date | string | null;
    readonly RequestedAt: Date | string;
    readonly IsBlindSample?: boolean;
    readonly ReviewBrief?: string | null;
    readonly AIReviewerDecision?: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
    readonly AIReviewerRationale?: string | null;
    readonly AIReviewerConfidence?: number | null;
    readonly AIReviewerModelID?: string | null;
    readonly AIReviewState?: MJAIAgentLearningCycleProposalEntity['AIReviewState'];
    readonly AIReviewAttemptCount?: number | null;
    readonly AIReviewLastError?: string | null;
    /** Server-computed settlement decisions that overrule a visible AI recommendation and require a written reason (Finding 1081). */
    readonly OverruleRequiredForDecisions?: ProposalSettlementDecision[];
    readonly CanApprove?: boolean;
    /** Stored prior Provisional extensions used for this item (`Ratify Provisional Item`, Finding 1157 / 841). */
    readonly ProvisionalExtensionsUsed?: number | null;
    /** Remaining Provisional extensions before `canon.provisional.maxExtensions` is reached (Finding 1157 / 841). */
    readonly ProvisionalExtensionsRemaining?: number | null;
    /** Effective configured `canon.provisional.maxExtensions` cap (Finding 1157 / 841). */
    readonly MaxProvisionalExtensions?: number | null;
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

/** Output of {@link GroupSimilarReviewRequests} & {@link LoadAndGroupCanonReviewQueue}; strictly suggestion-only (D67 / A53). */
export interface CanonReviewRequestGroupingResult<T extends CanonReviewQueueItem = CanonReviewQueueItem> {
    readonly Items: T[];
    readonly Groups: CanonReviewRequestGroup<T>[];
    readonly UngroupedItems: T[];
    readonly ClusterResult: ClusterResult;
    readonly EffectiveEpsilon: number;
    readonly EffectiveMinPoints: number;
    readonly GroupingBasis: 'wording';
    readonly IsSuggestionOnly: true;
}

/** Options for {@link LoadAndGroupCanonReviewQueue}. */
export interface LoadAndGroupCanonReviewQueueOptions extends GroupSimilarReviewRequestsOptions {
    readonly GraphID?: string | null;
    readonly ImpactFilter?: MJAIAgentLearningCycleProposalEntity['ImpactLevel'] | 'All';
}

/** Options for {@link BatchSettleReviewRequests} (A54 / Finding 1014). */
export interface BatchSettleReviewRequestOptions {
    /** Single-item overrule reason (ignored for agreeing items; for multi-item batches prefer `ItemOverruleReasons`). */
    readonly HumanOverruleReason?: string | null;
    /** Per-request overrule reasons keyed by `RequestID` — applied ONLY to items overruling a visible AI recommendation (Finding 1014). */
    readonly ItemOverruleReasons?: Readonly<Record<string, string>>;
    /** Written extension reason for single-item `Ratify Provisional Item` window extensions (D28 / Finding 785). */
    readonly ExtensionReason?: string | null;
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

/** Aggregate result of {@link BatchSettleReviewRequests}, with one outcome entry per request (A54). */
export interface BatchReviewRequestSettlementResult {
    readonly TotalRequested: number;
    readonly SucceededCount: number;
    readonly FailedCount: number;
    readonly MaxBatchSize: number;
    readonly BatchSizeLimitReached: boolean;
    readonly Results: BatchReviewRequestSettlementItem[];
}

type OpenReviewRequestRow = Pick<MJAIAgentRequestEntity, 'ID' | 'RequestedAt' | 'RequestTypeID' | 'Status'>;
type OpenLinkedProposalRow = Pick<
    MJAIAgentLearningCycleProposalEntity,
    | 'ID'
    | 'UserID'
    | 'ApprovalRequestID'
    | 'PrimaryScopeEntityID'
    | 'PrimaryScopeRecordID'
    | 'Title'
    | 'Claim'
    | 'Rationale'
    | 'ProposalType'
    | 'AppliedGraphConceptID'
    | 'AppliedGraphEdgeID'
    | 'AppliedNoteID'
    | 'ProposedPayload'
    | 'ImpactLevel'
    | 'ConfidenceScore'
    | 'PromotionRoute'
    | 'ReviewByDate'
    | 'ReviewBrief'
    | 'AIReviewerDecision'
    | 'AIReviewerRationale'
    | 'AIReviewerConfidence'
    | 'AIReviewerModelID'
    | 'AIReviewState'
    | 'AIReviewAttemptCount'
    | 'AIReviewLastError'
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
// 2. D67 Similar-Request Grouping via ClusteringEngine (A53 / 980 / 987 / 1013)
// ============================================================================

/**
 * Groups similar review requests into actionable steward batches using MJ's {@link ClusteringEngine}.
 * Strictly returns wording-based suggestions for a human steward (`IsSuggestionOnly: true`);
 * blind samples, non-Low impact items, and D32 hard-floor classes are never batch-eligible (A54 / 1013).
 */
export async function GroupSimilarReviewRequests<T extends CanonReviewQueueItem>(
    items: readonly T[],
    options?: GroupSimilarReviewRequestsOptions,
): Promise<CanonReviewRequestGroupingResult<T>> {
    const ordered = OrderReviewQueueByImpact(items);
    const algorithm: ClusterAlgorithm = options?.Algorithm ?? 'dbscan';
    const effectiveEpsilon = options?.Epsilon ?? DEFAULT_CANON_CLUSTER_EPSILON;
    const minPoints = Math.max(2, options?.MinPoints ?? DEFAULT_CANON_CLUSTER_MIN_POINTS);
    const eligibleLevels = new Set<NonNullable<MJAIAgentLearningCycleProposalEntity['ImpactLevel']>>(
        options?.BatchEligibleImpactLevels ?? ['Low'],
    );
    const onlyBatchEligible = options?.OnlyBatchEligible ?? false;
    const engine = options?.Engine ?? new ClusteringEngine();

    const clusterable: T[] = [];
    const excluded: T[] = [];
    for (const item of ordered) {
        if (!onlyBatchEligible || isItemBatchEligible(item, eligibleLevels)) {
            clusterable.push(item);
        } else {
            excluded.push(item);
        }
    }

    const config: ClusterConfig = {
        ...DefaultClusterConfig(),
        EntityName: AGENT_REQUESTS_ENTITY,
        Algorithm: algorithm,
        Epsilon: effectiveEpsilon,
        MinPoints: minPoints,
        K: algorithm === 'kmeans'
            ? Math.min(Math.max(1, options?.K ?? DEFAULT_KMEANS_CLUSTERS), Math.max(1, clusterable.length))
            : DEFAULT_KMEANS_CLUSTERS,
        DistanceMetric: options?.DistanceMetric ?? 'cosine',
        MaxRecords: Math.max(clusterable.length, 1),
        NameClusters: false,
        Dimensions: 2,
        SkipProjection: true, // Finding 987: review queue clustering never uses 2D scatter coordinates
    };

    if (clusterable.length < minPoints) {
        const emptyResult = await engine.RunPipeline(config, new InMemoryVectorSource([]));
        return {
            Items: ordered,
            Groups: [],
            UngroupedItems: ordered,
            ClusterResult: emptyResult,
            EffectiveEpsilon: effectiveEpsilon,
            EffectiveMinPoints: minPoints,
            GroupingBasis: 'wording',
            IsSuggestionOnly: true,
        };
    }

    const vectors = BuildReviewRequestInputVectors(clusterable);
    const clusterResult = await engine.RunPipeline(config, new InMemoryVectorSource(vectors));
    return assembleReviewRequestGroups(ordered, clusterable, excluded, clusterResult, effectiveEpsilon, minPoints, eligibleLevels);
}

/**
 * Server-authoritative loader + clusterer for the Steward Review Queue (A53 / Findings 598, 980, 987):
 * Filters `GraphID` and `ImpactFilter` in SQL, loads matching open `MJ: AI Agent Requests`,
 * enforces `CanUserReadGraph` and computes `CanApprove`, resolves `ConceptTypeName` and `GraphName`,
 * strips AI recommendation fields on blind samples, and clusters via {@link ClusteringEngine.RunPipeline}.
 */
export async function LoadAndGroupCanonReviewQueue(
    viewerUser: UserInfo,
    provider?: IMetadataProvider,
    options?: LoadAndGroupCanonReviewQueueOptions,
): Promise<CanonReviewRequestGroupingResult<CanonReviewQueueItem>> {
    const md = provider ?? Metadata.Provider;
    const rv = RunView.FromMetadataProvider(md);
    const [settings, filteredProposals] = await Promise.all([
        ReadCanonReviewClusterSettings(viewerUser, md),
        loadFilteredAwaitingProposals(rv, viewerUser, options),
    ]);
    const effectiveEpsilon = options?.Epsilon ?? settings.Epsilon;
    const effectiveMinPoints = options?.MinPoints ?? settings.MinPoints;

    if (filteredProposals.length === 0) {
        return GroupSimilarReviewRequests([], { ...options, Epsilon: effectiveEpsilon, MinPoints: effectiveMinPoints });
    }

    const openReqById = await loadOpenCanonRequestsByIds(rv, filteredProposals, viewerUser);
    if (openReqById.Size === 0) {
        return GroupSimilarReviewRequests([], { ...options, Epsilon: effectiveEpsilon, MinPoints: effectiveMinPoints });
    }

    const items = await assembleReadableQueueItems(filteredProposals, openReqById, viewerUser, md);
    return GroupSimilarReviewRequests(items, {
        ...options,
        Epsilon: effectiveEpsilon,
        MinPoints: effectiveMinPoints,
    });
}

async function loadFilteredAwaitingProposals(
    rv: RunView,
    viewerUser: UserInfo,
    options?: LoadAndGroupCanonReviewQueueOptions,
): Promise<OpenLinkedProposalRow[]> {
    // Finding 987: push GraphID and ImpactFilter predicates directly into SQL instead of loading all open requests.
    const predicates: string[] = [`[Status] = 'Awaiting Approval'`, `[ApprovalRequestID] IS NOT NULL`];
    if (options?.GraphID?.trim()) {
        const graphIn = BuildCaseInsensitiveUUIDInValues([options.GraphID.trim()])
            .map((v) => `'${EscapeSQLString(v)}'`)
            .join(', ');
        predicates.push(`[PrimaryScopeRecordID] IN (${graphIn})`);
    }
    if (options?.ImpactFilter && options.ImpactFilter !== 'All') {
        predicates.push(`[ImpactLevel] = '${EscapeSQLString(options.ImpactFilter)}'`);
    }
    const res = await rv.RunView<OpenLinkedProposalRow>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: [
                'ID', 'UserID', 'ApprovalRequestID', 'PrimaryScopeEntityID', 'PrimaryScopeRecordID', 'Title', 'Claim', 'Rationale',
                'ProposalType', 'AppliedGraphConceptID', 'AppliedGraphEdgeID', 'AppliedNoteID', 'ProposedPayload', 'ImpactLevel',
                'ConfidenceScore', 'PromotionRoute', 'ReviewByDate', 'ReviewBrief',
                'AIReviewerDecision', 'AIReviewerRationale', 'AIReviewerConfidence',
                'AIReviewerModelID', 'AIReviewState', 'AIReviewAttemptCount', 'AIReviewLastError',
            ],
            ExtraFilter: predicates.join(' AND '),
            ResultType: 'simple',
            IgnoreMaxRows: true,
            BypassCache: true,
        },
        viewerUser,
    );
    if (!res.Success) {
        throw new Error(`LoadAndGroupCanonReviewQueue failed loading awaiting proposals: ${res.ErrorMessage}`);
    }
    return res.Results ?? [];
}

async function loadOpenCanonRequestsByIds(
    rv: RunView,
    proposals: readonly OpenLinkedProposalRow[],
    viewerUser: UserInfo,
): Promise<UUIDMap<OpenReviewRequestRow>> {
    const reqIds = proposals.map((p) => p.ApprovalRequestID).filter((id): id is string => Boolean(id));
    const uniqueReqIds = [...new UUIDSet(reqIds)];
    const openMap = new UUIDMap<OpenReviewRequestRow>();
    if (uniqueReqIds.length === 0) return openMap;

    const requestTypeFilter =
        `[Status] = 'Requested' AND [RequestTypeID] IN ('${EscapeSQLString(LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID)}', '${EscapeSQLString(CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID)}')`;
    const rows = await RunChunkedInView<OpenReviewRequestRow>(
        rv,
        AGENT_REQUESTS_ENTITY,
        ['ID', 'RequestedAt', 'RequestTypeID', 'Status'],
        'ID',
        uniqueReqIds,
        requestTypeFilter,
        viewerUser,
    );
    for (const r of rows) {
        if (r.Status === 'Requested') openMap.Set(r.ID, r);
    }
    return openMap;
}

async function assembleReadableQueueItems(
    proposals: readonly OpenLinkedProposalRow[],
    openReqById: UUIDMap<OpenReviewRequestRow>,
    viewerUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CanonReviewQueueItem[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const matchedProposals = proposals.filter((p) => p.ApprovalRequestID && openReqById.Has(p.ApprovalRequestID));
    const conceptIds = matchedProposals.map((p) => p.AppliedGraphConceptID).filter((id): id is string => Boolean(id));
    const graphsEntityId = provider.EntityByName?.(GRAPH_ENTITY_NAME)?.ID ?? null;
    const resolveProposalGraphId = (prop: OpenLinkedProposalRow): string | null => {
        const rawRecordId = prop.PrimaryScopeRecordID?.trim() || null;
        if (!rawRecordId) return null;
        const scopeEntityId = prop.PrimaryScopeEntityID?.trim() || null;
        // Astra R15-M9 / Opus R15-M13: Only treat PrimaryScopeRecordID as a GraphID when PrimaryScopeEntityID
        // names 'MJ: Graphs' (or is omitted on legacy graph concept/edge rows without AppliedNoteID).
        if (scopeEntityId) {
            return graphsEntityId && UUIDsEqual(scopeEntityId, graphsEntityId) ? rawRecordId : null;
        }
        return prop.AppliedNoteID && !prop.AppliedGraphConceptID && !prop.AppliedGraphEdgeID ? null : rawRecordId;
    };
    const graphIds = [...new UUIDSet(matchedProposals.map(resolveProposalGraphId).filter((id): id is string => Boolean(id)))];

    const ratifyProposals = matchedProposals.filter(
        (p) => p.ProposalType === RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
    );
    const [conceptTypeById, graphNameById, maxProvisionalExtensions, extensionCountsByTarget] = await Promise.all([
        LoadConceptTypesById(conceptIds, viewerUser, provider),
        loadGraphNamesById(rv, graphIds, viewerUser),
        ratifyProposals.length > 0 ? ReadProvisionalMaxExtensions(viewerUser, provider) : Promise.resolve<number | null>(null),
        ratifyProposals.length > 0
            ? CountStoredProvisionalExtensionsBatch(
                  ratifyProposals.map((p) => ({
                      AppliedGraphConceptID: p.AppliedGraphConceptID,
                      AppliedGraphEdgeID: p.AppliedGraphEdgeID,
                      AppliedNoteID: p.AppliedNoteID,
                      ExcludeProposalID: p.ID,
                  })),
                  viewerUser,
                  provider,
              )
            : Promise.resolve(new Map<string, number>()),
    ]);

    const readableCache = new UUIDMap<boolean>();
    const approvableCache = new UUIDMap<boolean>();
    const isOwner = (viewerUser.Type ?? '').toLowerCase() === 'owner';
    const [globalGraphApproveCheck] = EvaluateAuthorizationChecks(['Graph: Approve Edges'], viewerUser, provider.Authorizations ?? []);
    const isGlobalGraphApprover = isOwner || Boolean(globalGraphApproveCheck && !globalGraphApproveCheck.Unknown && globalGraphApproveCheck.Allowed);
    const items: CanonReviewQueueItem[] = [];

    for (const prop of matchedProposals) {
        const req = openReqById.Get(prop.ApprovalRequestID!);
        if (!req) continue;
        const graphId = resolveProposalGraphId(prop);
        let canApprove = isGlobalGraphApprover;
        if (graphId) {
            let canRead = readableCache.Get(graphId);
            if (canRead === undefined) {
                canRead = await GraphEngine.Instance.CanUserReadGraph(viewerUser, graphId, provider);
                readableCache.Set(graphId, canRead);
            }
            if (!canRead) continue;
            let cachedApprove = approvableCache.Get(graphId);
            if (cachedApprove === undefined) {
                cachedApprove = await GraphEngine.Instance.CanUserApproveGraph(viewerUser, graphId, provider);
                approvableCache.Set(graphId, cachedApprove);
            }
            canApprove = cachedApprove;
        }
        // Findings 1087 & 1129: shared proposer self-approval rule (no Owner exemption).
        if (canApprove && IsUserProposerOfProposal(prop, viewerUser.ID)) {
            canApprove = false;
        }
        const conceptTypeName = ResolveProposalConceptTypeName(prop, conceptTypeById);
        const blindKind = ClassifyReviewBriefBlindSample(prop.ReviewBrief);
        const isBlind = blindKind === 'blind' || blindKind === 'invalid';
        const isRatify = prop.ProposalType === RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE;
        const targetKey = isRatify ? BuildProvisionalTargetKey(prop.AppliedGraphConceptID, prop.AppliedGraphEdgeID, prop.AppliedNoteID) : null;
        const extCap = isRatify ? (maxProvisionalExtensions ?? DEFAULT_MAX_PROVISIONAL_EXTENSIONS) : null;
        const extUsed = isRatify ? (targetKey ? (extensionCountsByTarget.get(targetKey) ?? 0) : 0) : null;
        const extRemaining = isRatify && extCap !== null && extUsed !== null ? Math.max(0, extCap - extUsed) : null;
        items.push({
            RequestID: req.ID,
            ProposalID: prop.ID,
            GraphID: graphId,
            GraphName: graphId ? (graphNameById.Get(graphId) ?? graphId.slice(0, 8)) : 'Unscoped',
            Title: prop.Title,
            Claim: prop.Claim,
            Rationale: prop.Rationale,
            ProposalType: prop.ProposalType,
            ConceptTypeName: conceptTypeName,
            DecisionClass: FormatDecisionClassKey(prop.ProposalType, conceptTypeName),
            ImpactLevel: prop.ImpactLevel,
            ConfidenceScore: prop.ConfidenceScore,
            PromotionRoute: prop.PromotionRoute,
            IsProvisional: prop.PromotionRoute === 'Provisional' || prop.ReviewByDate != null || isRatify,
            ReviewByDate: prop.ReviewByDate,
            RequestedAt: req.RequestedAt,
            IsBlindSample: isBlind,
            // Finding 773: withhold CaseFor, CaseAgainst, and Recommendation server-side until settled.
            ReviewBrief: isBlind ? RedactUnsettledBlindReviewBrief(prop.ReviewBrief) : prop.ReviewBrief,
            AIReviewerDecision: isBlind ? null : prop.AIReviewerDecision,
            AIReviewerRationale: isBlind ? null : prop.AIReviewerRationale,
            AIReviewerConfidence: isBlind ? null : prop.AIReviewerConfidence,
            AIReviewerModelID: isBlind ? null : prop.AIReviewerModelID,
            AIReviewState: prop.AIReviewState ?? null,
            AIReviewAttemptCount: prop.AIReviewAttemptCount ?? 0,
            AIReviewLastError: prop.AIReviewLastError ?? null,
            OverruleRequiredForDecisions: isBlind ? [] : ComputeOverruleRequiredDecisions(prop),
            CanApprove: canApprove,
            ProvisionalExtensionsUsed: extUsed,
            ProvisionalExtensionsRemaining: extRemaining,
            MaxProvisionalExtensions: extCap,
        });
    }
    return items;
}

async function loadGraphNamesById(
    rv: RunView,
    graphIds: readonly string[],
    viewerUser: UserInfo,
): Promise<UUIDMap<string>> {
    const map = new UUIDMap<string>();
    if (graphIds.length === 0) return map;
    const rows = await RunChunkedInView<Pick<MJGraphEntity, 'ID' | 'Name'>>(
        rv,
        GRAPH_ENTITY_NAME,
        ['ID', 'Name'],
        'ID',
        graphIds,
        '',
        viewerUser,
    );
    for (const r of rows) {
        if (r.ID && r.Name) map.Set(r.ID, r.Name);
    }
    return map;
}

function isItemBatchEligible(
    item: CanonReviewQueueItem,
    eligibleLevels: ReadonlySet<NonNullable<MJAIAgentLearningCycleProposalEntity['ImpactLevel']>>,
): boolean {
    if (item.ImpactLevel === null || !eligibleLevels.has(item.ImpactLevel)) return false;
    if (item.IsBlindSample === true || ClassifyReviewBriefBlindSample(item.ReviewBrief) === 'blind') return false;
    const decisionClass = item.DecisionClass || FormatDecisionClassKey(item.ProposalType, item.ConceptTypeName ?? null);
    if (IsDecisionClassBlockedFromAutonomySuggestion(decisionClass)) return false;
    // Finding 1082: groups containing any item where Approve overrules a visible AI recommendation
    // must be settled individually with an item-specific written overrule reason (never Approve All).
    if (DoesDecisionOverruleVisibleAI({ AIReviewerDecision: item.AIReviewerDecision ?? null, ReviewBrief: item.ReviewBrief ?? null }, 'Approved')) {
        return false;
    }
    return true;
}

function assembleReviewRequestGroups<T extends CanonReviewQueueItem>(
    ordered: T[],
    clusterable: readonly T[],
    excluded: readonly T[],
    clusterResult: ClusterResult,
    effectiveEpsilon: number,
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
            BatchEligible: sortedMembers.every((m) => isItemBatchEligible(m, eligibleLevels)),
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

    return {
        Items: ordered,
        Groups: groups,
        UngroupedItems: OrderReviewQueueByImpact(ungrouped),
        ClusterResult: clusterResult,
        EffectiveEpsilon: effectiveEpsilon,
        EffectiveMinPoints: minPoints,
        GroupingBasis: 'wording',
        IsSuggestionOnly: true,
    };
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
// 3. Single-Row Persisted Batch Settlement (Direct Client Boundary + A54 + 1014)
// ============================================================================

/**
 * Clears 1 or N similar review requests in one steward action while **persisting EACH
 * `MJ: AI Agent Requests` row singly** via `InnerLoad` + `Save()` (Decision A54, Findings 601 & 1014).
 *
 * Enforces on the server:
 * - Active direct human client CRUD boundary (`IsInDirectClientCrud`).
 * - UUID validation on every request ID.
 * - Configurable max batch size (`canon.reviewQueue.maxBatchSettleSize`, recorded when reached).
 * - For multi-item batches (Decision A54 as amended by Finding 841): refuses per item any blind-sampled
 *   item (A51); allows `Ratify Provisional Item` extensions (`Decision: 'Provisional'`) subject to
 *   `extensionReason` and the per-item stored-row cap (`canon.provisional.maxExtensions`); refuses
 *   non-Low impact items and D32 hard-floor classes for all other batch settlements.
 * - Per-item overrule reason: stamped ONLY on items disagreeing with a visible AI recommendation
 *   (any reason supplied for a non-overruling item is preserved as `ResponseText`, Finding 1126).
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
    const maxBatchSize = await ReadCanonMaxBatchSettleSize(stewardUser, md);
    const { ValidIds, InvalidResults } = partitionValidUUIDs(requestIds);
    const batchSizeLimitReached = ValidIds.length > maxBatchSize;
    if (batchSizeLimitReached) {
        // Finding 1062: log whenever a batch settlement hits the configured size cap.
        LogWarning(
            `BatchSettleReviewRequests: batch size cap (${maxBatchSize}) reached for steward '${stewardUser.ID}' ` +
                `(${ValidIds.length} valid request IDs submitted; refusing ${ValidIds.length - maxBatchSize} overflow items).`,
        );
    }
    const withinCapIds = ValidIds.slice(0, maxBatchSize);
    const overflowResults: BatchReviewRequestSettlementItem[] = ValidIds.slice(maxBatchSize).map((id) => ({
        RequestID: id,
        Succeeded: false,
        ErrorMessage: `Batch size limit (${maxBatchSize}) reached; settle remaining requests in a subsequent batch (Decision A54).`,
        RecordedStatus: null,
    }));

    const isBatchMulti = ValidIds.length > 1;
    const rawAdditionalExt = options?.AdditionalResponseData?.['extensionReason'];
    const extensionReason =
        options?.ExtensionReason?.trim() ||
        (typeof rawAdditionalExt === 'string' ? rawAdditionalExt.trim() : '') ||
        null;
    const { ProposalByRequestId, ConceptTypeById } = await LoadProposalsForSettlement(withinCapIds, stewardUser, md);
    const provisionalRatifyProposals =
        decision === 'Provisional'
            ? withinCapIds
                  .map((id) => ProposalByRequestId.Get(id))
                  .filter(
                      (p): p is NonNullable<typeof p> =>
                          Boolean(p) && p!.ProposalType === RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
                  )
            : [];
    // Findings 841, 1124 & 1158: batch-load stored extension counts ONCE before the settlement loop
    // (never trusting client input; transactional enforcement inside LearningCycleProposalMaterializer remains active).
    const [maxProvisionalExtensions, storedExtensionsByTarget] =
        provisionalRatifyProposals.length > 0
            ? await Promise.all([
                  ReadProvisionalMaxExtensions(stewardUser, md),
                  CountStoredProvisionalExtensionsBatch(
                      provisionalRatifyProposals.map((p) => ({
                          AppliedGraphConceptID: p.AppliedGraphConceptID,
                          AppliedGraphEdgeID: p.AppliedGraphEdgeID,
                          ExcludeProposalID: p.ID,
                      })),
                      stewardUser,
                      md,
                  ),
              ])
            : [null, new Map<string, number>()];
    const inBatchExtensionsByTarget = new Map<string, number>();

    const targetStatus = MapDecisionToRequestStatus(decision);
    const responseDecisionValue = MapDecisionToResponseDataValue(decision);
    const explicitResponseText = options?.ResponseText?.trim() || null;
    const responseSource: MJAIAgentRequestEntity['ResponseSource'] = options?.ResponseSource ?? 'Dashboard';

    const results: BatchReviewRequestSettlementItem[] = [...InvalidResults];
    let succeededCount = 0;

    for (const requestId of withinCapIds) {
        const proposal = ProposalByRequestId.Get(requestId);
        if (isBatchMulti) {
            const refusal = ValidateBatchItemEligibility(requestId, proposal, ConceptTypeById, decision);
            if (refusal) {
                results.push({ RequestID: requestId, Succeeded: false, ErrorMessage: refusal, RecordedStatus: null });
                continue;
            }
        }
        const isProvisionalExtension =
            decision === 'Provisional' && proposal?.ProposalType === RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE;
        let extensionTargetKey: string | null = null;
        if (isProvisionalExtension && proposal) {
            if (!extensionReason) {
                results.push({
                    RequestID: requestId,
                    Succeeded: false,
                    ErrorMessage: `Extending Provisional ratification proposal '${proposal.ID}' requires a non-empty written 'extensionReason' (Findings 764 & 785).`,
                    RecordedStatus: null,
                });
                continue;
            }
            extensionTargetKey = BuildProvisionalTargetKey(
                proposal.AppliedGraphConceptID,
                proposal.AppliedGraphEdgeID,
            );
            const storedPrior = extensionTargetKey ? (storedExtensionsByTarget.get(extensionTargetKey) ?? 0) : 0;
            const inBatchPrior = extensionTargetKey ? (inBatchExtensionsByTarget.get(extensionTargetKey) ?? 0) : 0;
            const totalPrior = storedPrior + inBatchPrior;
            const cap = maxProvisionalExtensions ?? DEFAULT_MAX_PROVISIONAL_EXTENSIONS;
            if (totalPrior >= cap) {
                results.push({
                    RequestID: requestId,
                    Succeeded: false,
                    ErrorMessage: FormatProvisionalExtensionCapError(proposal.ID, totalPrior, cap),
                    RecordedStatus: null,
                });
                continue;
            }
        }
        const overruleCheck = ResolvePerItemOverruleReason(requestId, proposal, decision, isBatchMulti, options);
        if (overruleCheck.Error) {
            results.push({ RequestID: requestId, Succeeded: false, ErrorMessage: overruleCheck.Error, RecordedStatus: null });
            continue;
        }
        const outcome = await SettleSingleReviewRequest({
            RequestID: requestId,
            TargetStatus: targetStatus,
            ResponseDecisionValue: responseDecisionValue,
            ResponseText: explicitResponseText ?? overruleCheck.FallbackResponseText,
            OverruleReason: overruleCheck.OverruleReason,
            ExtensionReason: isProvisionalExtension ? extensionReason : null,
            ResponseSource: responseSource,
            AdditionalData: options?.AdditionalResponseData,
            StewardUser: stewardUser,
            Provider: md,
        });
        if (outcome.Succeeded) {
            succeededCount++;
            if (isProvisionalExtension && extensionTargetKey) {
                inBatchExtensionsByTarget.set(
                    extensionTargetKey,
                    (inBatchExtensionsByTarget.get(extensionTargetKey) ?? 0) + 1,
                );
            }
        }
        results.push(outcome);
    }

    results.push(...overflowResults);
    const totalRequested = results.length;
    return {
        TotalRequested: totalRequested,
        SucceededCount: succeededCount,
        FailedCount: totalRequested - succeededCount,
        MaxBatchSize: maxBatchSize,
        BatchSizeLimitReached: batchSizeLimitReached,
        Results: results,
    };
}

function partitionValidUUIDs(requestIds: readonly string[]): {
    readonly ValidIds: string[];
    readonly InvalidResults: BatchReviewRequestSettlementItem[];
} {
    const validIds: string[] = [];
    const invalidResults: BatchReviewRequestSettlementItem[] = [];
    const seen = new UUIDSet();
    for (const rawId of requestIds) {
        const trimmed = typeof rawId === 'string' ? rawId.trim() : '';
        if (trimmed.length === 0) continue;
        if (!IsValidUUID(trimmed)) {
            invalidResults.push({
                RequestID: trimmed,
                Succeeded: false,
                ErrorMessage: `Invalid RequestID '${trimmed}': expected a valid UUID (Decision A54).`,
                RecordedStatus: null,
            });
            continue;
        }
        if (!seen.Has(trimmed)) {
            seen.Add(trimmed);
            validIds.push(trimmed);
        }
    }
    return { ValidIds: validIds, InvalidResults: invalidResults };
}
