/**
 * @fileoverview Server-authoritative Canon D41 counts-only Fleet View and D43 interactive
 * pre-delete sole-source warning (Wave 5 Slice 5.4, Findings 599, 600, 979, 980, 981, 984, 987,
 * 1054, 1056, 1057).
 *
 * Delegates canonical settled-history loading, human-settlement verification, concept-type
 * resolution, Knowledge Hub server-authority settings reads, and per-graph agreement aggregation
 * to `@memberjunction/core-entities` (`CanonAgreementStats`) so Fleet View and the AI review
 * batch advisor always read identical history, caps, and thresholds.
 *
 * @module @memberjunction/clustering-engine
 */

import {
    IMetadataProvider,
    LogError,
    Metadata,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    AggregatePerGraphDecisionClassAgreement,
    DEFAULT_CANON_FLEET_HISTORY_CAP_PER_GRAPH,
    GraphEngine,
    LoadCanonSettledAgreementHistory,
    MIN_AGREEMENT_RATE_FOR_AUTONOMY_SUGGESTION,
    MIN_DECISION_COUNT_FOR_AUTONOMY_SUGGESTION,
    MJGraphConceptEntity,
    MJGraphDecisionClassEntity,
    MJGraphEdgeEntity,
    MJGraphEntity,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    UUIDMap,
    UUIDSet,
} from '@memberjunction/global';
import {
    ExpandDocumentDeletionEndpoints,
    MatchesAnyDocumentEndpoint,
    RunChunkedInView,
    type DocumentEndpointTarget,
} from './CanonReviewRequestClustererHelpers';

const GRAPH_ENTITY_NAME = 'MJ: Graphs';
const GRAPH_CONCEPTS_ENTITY_NAME = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY_NAME = 'MJ: Graph Edges';
const SOURCED_FROM_EDGE_TYPE = 'SourcedFrom';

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

/** Active D41 autonomy-suggestion thresholds returned in the Fleet View payload (Finding 1056). */
export interface CanonFleetAutonomyThresholds {
    readonly MinDecisionCount: number;
    readonly MinAgreementRate: number;
}

/** Full D41 Fleet View payload: readable graphs only, counts-only, strictly read-only. */
export interface CanonFleetViewResult {
    readonly ViewerUserID: string;
    readonly GeneratedAt: Date;
    readonly HistoryLimitPerGraph: number;
    readonly HistoryTruncated: boolean;
    readonly TruncatedGraphNames: string[];
    readonly AutonomySuggestionThresholds: CanonFleetAutonomyThresholds;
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

/** D43 interactive pre-delete check result for a document/source record (Findings 984 & 1057). */
export interface DocumentSoleSourceWarningResult {
    readonly DocumentEntityName: string;
    readonly DocumentRecordID: string;
    readonly HasWarnings: boolean;
    readonly AffectedConcepts: SoleSourceApprovedConceptWarning[];
    /** Integer count ONLY of affected sole-source Approved concepts in graphs the caller cannot read (zero names/IDs leaked). */
    readonly UnreadableAffectedConceptCount: number;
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
type ActiveGraphSummaryRow = Pick<MJGraphEntity, 'ID' | 'Name' | 'GraphType' | 'Status'>;

// ============================================================================
// 1. D41 Fleet View (Readable Graphs Only, Counts Only, Canonical Loader & Aggregator)
// ============================================================================

/**
 * Builds the canonical D41 Fleet View across every active graph `viewerUser` can read (Findings
 * 600, 979, 980, 981, 987, 1054 & 1056). Delegates settled-history loading, cap/threshold reads,
 * and per-graph agreement aggregation to `@memberjunction/core-entities` so Fleet View and the AI
 * review batch advisor always agree.
 */
export async function BuildCanonFleetView(
    viewerUser: UserInfo | null | undefined,
    provider?: IMetadataProvider,
): Promise<CanonFleetViewResult> {
    const generatedAt = new Date();
    const md = provider ?? Metadata.Provider;
    const defaultThresholds: CanonFleetAutonomyThresholds = {
        MinDecisionCount: MIN_DECISION_COUNT_FOR_AUTONOMY_SUGGESTION,
        MinAgreementRate: MIN_AGREEMENT_RATE_FOR_AUTONOMY_SUGGESTION,
    };
    const empty: CanonFleetViewResult = {
        ViewerUserID: viewerUser?.ID ?? '',
        GeneratedAt: generatedAt,
        HistoryLimitPerGraph: DEFAULT_CANON_FLEET_HISTORY_CAP_PER_GRAPH,
        HistoryTruncated: false,
        TruncatedGraphNames: [],
        AutonomySuggestionThresholds: defaultThresholds,
        Graphs: [],
        Rows: [],
    };
    if (!viewerUser || !md) return empty;

    const rv = RunView.FromMetadataProvider(md);
    const readableGraphs = await loadReadableActiveGraphs(rv, viewerUser, md);
    if (readableGraphs.length === 0) return empty;

    const history = await LoadCanonSettledAgreementHistory({
        GraphIDs: readableGraphs.map((g) => g.Graph.ID),
        ContextUser: viewerUser,
        Provider: md,
    });

    const graphSummaries: CanonFleetGraphSummary[] = [];
    const allRows: CanonFleetDecisionClassRow[] = [];
    for (const entry of readableGraphs) {
        const summaries = await AggregatePerGraphDecisionClassAgreement({
            GraphID: entry.Graph.ID,
            ConfiguredClasses: history.ClassesByGraph.Get(entry.Graph.ID) ?? [],
            SettledProposals: history.ProposalsByGraph.Get(entry.Graph.ID) ?? [],
            HumanSettledRequestIds: history.HumanSettledRequestIds,
            ConceptTypeById: history.ConceptTypeById,
            Thresholds: history.Thresholds,
            ContextUser: viewerUser,
            Provider: md,
        });
        const rows: CanonFleetDecisionClassRow[] = summaries.map((s) => ({
            GraphID: entry.Graph.ID,
            GraphName: entry.Graph.Name,
            DecisionClassID: s.DecisionClassID,
            DecisionClass: s.DecisionClass,
            Mode: s.Mode,
            LastChangedByUserID: s.LastChangedByUserID,
            LastChangedByUser: s.LastChangedByUser,
            LastChangedAt: s.LastChangedAt,
            DecisionCount: s.DecisionCount,
            BlindDecisionCount: s.BlindDecisionCount,
            AgreedWithAICount: s.BlindAgreedCount,
            OverruledAICount: s.BlindOverruledCount,
            AgreementRate: s.BlindAgreementRate,
            OverallAgreedWithAICount: s.OverallAgreedCount,
            OverallOverruledAICount: s.OverallOverruledCount,
            OverallAgreementRate: s.OverallAgreementRate,
            OverruleReasonCounts: [...s.OverruleReasonCounts],
            AutonomySuggestion: s.Suggestion?.ShouldSuggest === true,
            AutonomySuggestionNote: s.Suggestion?.ShouldSuggest === true ? s.Suggestion.Reason : null,
        }));
        graphSummaries.push({
            GraphID: entry.Graph.ID,
            GraphName: entry.Graph.Name,
            GraphType: entry.Graph.GraphType ?? 'Custom',
            IsCanon: (entry.Graph.GraphType ?? '').toLowerCase() === 'canon',
            CanApprove: entry.CanApprove,
            HistoryTruncated: history.TruncatedGraphIds.Has(entry.Graph.ID),
            TotalDecisions: rows.reduce((sum, r) => sum + r.DecisionCount, 0),
            Classes: rows,
        });
        allRows.push(...rows);
    }

    const truncatedNames = readableGraphs.filter((g) => history.TruncatedGraphIds.Has(g.Graph.ID)).map((g) => g.Graph.Name);
    return {
        ViewerUserID: viewerUser.ID,
        GeneratedAt: generatedAt,
        HistoryLimitPerGraph: history.HistoryLimitPerGraph,
        HistoryTruncated: truncatedNames.length > 0,
        TruncatedGraphNames: truncatedNames,
        AutonomySuggestionThresholds: history.Thresholds,
        Graphs: graphSummaries,
        Rows: allRows,
    };
}

async function loadReadableActiveGraphs(
    rv: RunView,
    viewerUser: UserInfo,
    provider: IMetadataProvider,
): Promise<Array<{ readonly Graph: ActiveGraphSummaryRow; readonly CanApprove: boolean }>> {
    const graphsRes = await rv.RunView<ActiveGraphSummaryRow>(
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
    const readable: Array<{ Graph: ActiveGraphSummaryRow; CanApprove: boolean }> = [];
    for (const graph of graphsRes.Results ?? []) {
        if (graph.Status !== 'Active') continue;
        if (!(await GraphEngine.Instance.CanUserReadGraph(viewerUser, graph.ID, provider))) continue;
        const canApprove = await GraphEngine.Instance.CanUserApproveGraph(viewerUser, graph.ID, provider);
        readable.push({ Graph: graph, CanApprove: canApprove });
    }
    return readable;
}

// ============================================================================
// 2. D43 Interactive Pre-Delete Sole-Source Warning (Findings 599, 984, 987, 1057)
// ============================================================================

/**
 * Checks whether deleting `(documentEntityName, documentRecordId)` removes the **ONLY** remaining
 * `Approved` `SourcedFrom` source for any `Approved` concept (Findings 599, 984 & 1057).
 * Returns concept details ONLY for graphs `contextUser` can read, plus an integer-only
 * `UnreadableAffectedConceptCount` for sole-source concepts in unreadable graphs (zero names leaked).
 *
 * Fails explicitly (throws so callers surface `CheckError`) if the MJ system user cannot be resolved
 * rather than silently reporting `UnreadableAffectedConceptCount: 0` (Finding 1057).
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
        UnreadableAffectedConceptCount: 0,
        SummaryMessage: null,
    };
    if (trimmedRecordId.length === 0 || trimmedEntityName.length === 0) return emptyResult;

    const md = provider ?? Metadata.Provider;
    const rv = RunView.FromMetadataProvider(md);
    // Finding 1057: never swallow GetSystemUser failure and silently report 0 unreadable concepts.
    let sysUser: UserInfo | null = null;
    try {
        sysUser = await WellKnownUserSource.Instance.GetSystemUser(md);
    } catch (err: unknown) {
        const msg = `Could not check Canon sole-source provenance fully because MJ system user resolution failed: ${err instanceof Error ? err.message : String(err)}`;
        LogError(`CheckDocumentSoleSourceApprovedConcepts: ${msg}`);
        throw new Error(msg);
    }
    if (!sysUser) {
        const msg = 'Could not check Canon sole-source provenance fully because the MJ system user is unavailable.';
        LogError(`CheckDocumentSoleSourceApprovedConcepts: ${msg}`);
        throw new Error(msg);
    }

    const deletedTargets = await ExpandDocumentDeletionEndpoints(trimmedEntityName, trimmedRecordId, sysUser, md);
    const conceptEntityId = md.EntityByName?.(GRAPH_CONCEPTS_ENTITY_NAME)?.ID ?? null;
    const sourceEntityClause = conceptEntityId
        ? ` AND [SourceEntityID] = '${EscapeSQLString(conceptEntityId)}'`
        : ` AND [SourceEntity] = '${EscapeSQLString(GRAPH_CONCEPTS_ENTITY_NAME)}'`;

    const candidateConceptIds = await findCandidateConceptIdsForDeletion(rv, deletedTargets, sourceEntityClause, sysUser);
    if (candidateConceptIds.length === 0) return emptyResult;

    const [readableConceptRows, allConceptStatuses, allSources] = await Promise.all([
        RunChunkedInView<ApprovedConceptRow>(
            rv,
            GRAPH_CONCEPTS_ENTITY_NAME,
            ['ID', 'Name', 'GraphID', 'Graph', 'Status', 'ApprovalMode'],
            'ID',
            candidateConceptIds,
            `[Status] = 'Approved'`,
            contextUser,
        ),
        RunChunkedInView<Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'Status'>>(
            rv,
            GRAPH_CONCEPTS_ENTITY_NAME,
            ['ID', 'GraphID', 'Status'],
            'ID',
            candidateConceptIds,
            `[Status] = 'Approved'`,
            sysUser,
        ),
        RunChunkedInView<SourcedFromEdgeRow>(
            rv,
            GRAPH_EDGES_ENTITY_NAME,
            ['ID', 'GraphID', 'EdgeType', 'SourceEntityID', 'SourceEntity', 'SourceRecordID', 'TargetEntityID', 'TargetEntity', 'TargetRecordID', 'Status'],
            'SourceRecordID',
            candidateConceptIds,
            `[EdgeType] = '${SOURCED_FROM_EDGE_TYPE}' AND [Status] = 'Approved'${sourceEntityClause}`,
            sysUser,
            true,
        ),
    ]);

    return buildSoleSourceWarningResult(
        trimmedEntityName,
        trimmedRecordId,
        readableConceptRows,
        allConceptStatuses,
        allSources,
        deletedTargets,
        contextUser,
        md,
    );
}

async function findCandidateConceptIdsForDeletion(
    rv: RunView,
    deletedTargets: readonly DocumentEndpointTarget[],
    sourceEntityClause: string,
    contextUser: UserInfo,
): Promise<string[]> {
    const uniqueTargetRecordIds = [...new UUIDSet(deletedTargets.map((t) => t.RecordID))];
    const matchingEdges = await RunChunkedInView<SourcedFromEdgeRow>(
        rv,
        GRAPH_EDGES_ENTITY_NAME,
        ['ID', 'GraphID', 'EdgeType', 'SourceEntityID', 'SourceEntity', 'SourceRecordID', 'TargetEntityID', 'TargetEntity', 'TargetRecordID', 'Status'],
        'TargetRecordID',
        uniqueTargetRecordIds,
        `[EdgeType] = '${SOURCED_FROM_EDGE_TYPE}' AND [Status] = 'Approved'${sourceEntityClause}`,
        contextUser,
        true,
    );
    const candidateConceptIds: string[] = [];
    const seen = new UUIDSet();
    for (const edge of matchingEdges) {
        if (edge.Status !== 'Approved' || edge.EdgeType !== SOURCED_FROM_EDGE_TYPE) continue;
        if (!MatchesAnyDocumentEndpoint(edge, deletedTargets)) continue;
        const conceptId = edge.SourceRecordID?.trim() ?? '';
        if (conceptId.length > 0 && !seen.Has(conceptId)) {
            seen.Add(conceptId);
            candidateConceptIds.push(conceptId);
        }
    }
    return candidateConceptIds;
}

async function buildSoleSourceWarningResult(
    documentEntityName: string,
    documentRecordId: string,
    readableConceptRows: readonly ApprovedConceptRow[],
    allConceptStatuses: readonly Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'Status'>[],
    allApprovedSources: readonly SourcedFromEdgeRow[],
    deletedTargets: readonly DocumentEndpointTarget[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<DocumentSoleSourceWarningResult> {
    // Finding 984: ONLY Approved SourcedFrom edges count as another live source.
    const approvedEdgesByConcept = new UUIDMap<SourcedFromEdgeRow[]>();
    for (const edge of allApprovedSources) {
        if (edge.Status !== 'Approved' || edge.EdgeType !== SOURCED_FROM_EDGE_TYPE) continue;
        const list = approvedEdgesByConcept.Get(edge.SourceRecordID) ?? [];
        list.push(edge);
        approvedEdgesByConcept.Set(edge.SourceRecordID, list);
    }

    const readableGraphCache = new UUIDMap<boolean>();
    const warnings: SoleSourceApprovedConceptWarning[] = [];
    const accountedConceptIds = new UUIDSet();
    let unreadableCount = 0;

    for (const concept of readableConceptRows) {
        if (concept.Status !== 'Approved') continue;
        const edgesForConcept = approvedEdgesByConcept.Get(concept.ID) ?? [];
        if (edgesForConcept.some((edge) => !MatchesAnyDocumentEndpoint(edge, deletedTargets))) continue;

        accountedConceptIds.Add(concept.ID);
        let canRead = readableGraphCache.Get(concept.GraphID);
        if (canRead === undefined) {
            canRead = await GraphEngine.Instance.CanUserReadGraph(contextUser, concept.GraphID, provider);
            readableGraphCache.Set(concept.GraphID, canRead);
        }
        if (!canRead) {
            unreadableCount++;
            continue;
        }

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
                `"${concept.Name}" in graph "${graphName}" has no other approved SourcedFrom source. ` +
                `Deleting this source will keep the concept and queue a steward review to attach a replacement source or deprecate it.${nonHumanNote}`,
        });
    }

    for (const hidden of allConceptStatuses) {
        if (hidden.Status !== 'Approved' || accountedConceptIds.Has(hidden.ID)) continue;
        const edgesForConcept = approvedEdgesByConcept.Get(hidden.ID) ?? [];
        if (edgesForConcept.some((edge) => !MatchesAnyDocumentEndpoint(edge, deletedTargets))) continue;
        accountedConceptIds.Add(hidden.ID);
        unreadableCount++;
    }

    warnings.sort((a, b) => a.GraphName.localeCompare(b.GraphName) || a.ConceptName.localeCompare(b.ConceptName));
    const totalAffected = warnings.length + unreadableCount;
    const unreadableSuffix =
        unreadableCount > 0
            ? ` (${unreadableCount} additional ${unreadableCount === 1 ? 'concept is' : 'concepts are'} in graphs you do not have access to view.)`
            : '';

    return {
        DocumentEntityName: documentEntityName,
        DocumentRecordID: documentRecordId,
        HasWarnings: totalAffected > 0,
        AffectedConcepts: warnings,
        UnreadableAffectedConceptCount: unreadableCount,
        SummaryMessage:
            totalAffected > 0
                ? `This item is the sole remaining approved source for ${totalAffected} approved ${totalAffected === 1 ? 'concept' : 'concepts'}.${unreadableSuffix} Deletion is allowed; affected concepts will be kept and sent to stewards for review.`
                : null,
    };
}
