/**
 * @fileoverview Canon U6 Scorecard, Fleet Summary, and Workflow Health Service
 * (Wave 7 Slice 7.1 / Decisions D47, D50, D51, D67, D69, A55, A56, A57, A62, A68).
 *
 * - Produces one persisted `MJ: Graph Scorecard Runs` row per graph (`GraphID` NOT NULL, A56)
 *   plus child `MJ: Graph Scorecard Measures` rows for all 8 D50 Canon measures (A57) inside
 *   the server-only {@link GRAPH_SCORECARD_WRITE_OPERATION} scope (A55).
 * - Lists D67 near-duplicate concept candidate groups via {@link FindNearDuplicateConceptsForGraph}
 *   (backed by `ClusteringEngine`) and merges NONE (`MergedCount === 0`).
 * - Compares latest vs prior persisted `MJ: Graph Extraction Evaluation Runs` (A62, A68).
 * - Includes D47 synonyms-in-prompt accuracy and token count comparison when supplied or run.
 * - Computes read-time fleet summary strictly over caller-readable graphs (A56).
 * - Evaluates Canon workflow health (embedding config, scheduled jobs, open contradictions,
 *   stuck proposals, expired provisional items, gap alert volume).
 *
 * @module @memberjunction/core-actions
 */

import {
    DatabaseProviderBase,
    LogError,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_SCORECARD_WRITE_OPERATION,
    GraphEngine,
    MJGraphScorecardMeasureEntity,
    MJGraphScorecardRunEntity,
    PROPOSAL_LEDGER_ENTITY,
    type MJAIAgentLearningCycleProposalEntity,
    type MJGraphConceptEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import {
    FindNearDuplicateConceptsForGraph,
    type NearDuplicateConceptReport,
} from '@memberjunction/clustering-engine';
import {
    CANON_GAP_NO_MATCH_AUDIT_TYPE,
    type CanonSynonymsComparisonReport,
} from '@memberjunction/ai-agents';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';

export const GRAPH_SCORECARD_RUNS_ENTITY = 'MJ: Graph Scorecard Runs';
export const GRAPH_SCORECARD_MEASURES_ENTITY = 'MJ: Graph Scorecard Measures';
const GRAPH_EXTRACTION_EVAL_RUNS_ENTITY = 'MJ: Graph Extraction Evaluation Runs';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const GRAPH_EDGE_TYPES_ENTITY = 'MJ: Graph Edge Types';
const CONTEXT_ITEMS_ENTITY = 'MJ: AI Agent Context Items';
const AUDIT_LOGS_ENTITY = 'MJ: Audit Logs';
const AUDIT_LOG_TYPES_ENTITY = 'MJ: Audit Log Types';

const CANON_GAP_AMBIGUOUS_AUDIT_TYPE = 'Graph Context Ambiguous Concept';
const DEFAULT_SCORECARD_WINDOW_DAYS = 30; // Default rolling window (days) for U6/D50 scorecard telemetry aggregation when caller omits WindowDays.
const D51_MIN_QUESTIONS_PER_GRAPH = 30; // D51 minimum question-set floor per graph for statistically meaningful answer-eval reporting.

/** Optional external measurement inputs (answer eval, load test, visibility test) folded into D50 measures. */
export interface ScorecardExternalMeasurements {
    readonly AnswerEval?: {
        readonly QuestionCount: number;
        readonly CanonOnAccuracy: number;
        readonly CanonOffAccuracy: number;
        readonly CanonOnWinRate: number;
        readonly CanonOnLossRate: number;
        readonly GeneralKnowledgeAccuracy?: number | null;
        readonly DocumentOnlyAccuracy?: number | null;
    } | null;
    readonly SynonymsComparison?: CanonSynonymsComparisonReport | null;
    readonly LoadTest?: {
        readonly ConceptCount: number;
        readonly EdgeCount: number;
        readonly FirstLoadMs: number;
        readonly ContextP95Ms: number;
        readonly PathSearchP95Ms?: number | null;
    } | null;
    readonly VisibilityLeakCount?: number | null;
}

/** Input to {@link RunCanonScorecardForGraph}. */
export interface RunCanonScorecardForGraphInput {
    readonly GraphID: string;
    readonly WindowDays?: number;
    readonly ScheduledJobRunID?: string | null;
    readonly ExtractionEvaluationRunID?: string | null;
    readonly ExternalMeasurements?: ScorecardExternalMeasurements;
    readonly PersistRun?: boolean;
}

/** Structured D50 measure row computed for a graph scorecard (A57). */
export interface CanonScorecardMeasureSnapshot {
    readonly MeasureName: string;
    readonly MeasureGroup: string;
    readonly Unit: string | null;
    readonly MeasuredValue: number | null;
    readonly TargetValue: number | null;
    readonly TargetOperator: MJGraphScorecardMeasureEntity['TargetOperator'];
    readonly TargetMet: boolean | null;
    readonly HoldsMerge: boolean;
    readonly SampleSize: number | null;
    readonly Details: Record<string, unknown>;
}

/** Extraction evaluation comparison embedded in the scorecard report. */
export interface ScorecardExtractionComparisonSummary {
    readonly LatestRunID: string | null;
    readonly PriorRunID: string | null;
    readonly Tier: string | null;
    readonly PromptHash: string | null;
    readonly ConceptRecall: number | null;
    readonly EdgeRecall: number | null;
    readonly JudgedPrecision: number | null;
    readonly JudgedHumanVerified: boolean;
    readonly TotalCostUSD: number | null;
    readonly CostUnknown: boolean;
    readonly ConceptRecallDelta: number | null;
    readonly EdgeRecallDelta: number | null;
    readonly PromptHashChanged: boolean;
}

/** Complete per-graph scorecard result returned by {@link RunCanonScorecardForGraph}. */
export interface CanonGraphScorecardResult {
    readonly ScorecardRunID: string | null;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly WindowDays: number;
    readonly OverallHealth: NonNullable<MJGraphScorecardRunEntity['OverallHealth']>;
    readonly ExtractionEvaluationRunID: string | null;
    readonly StaleApprovalCount: number;
    readonly UnusedMemberCount: number;
    readonly RejectedProposalCount: number;
    readonly RejectedByProposer: Readonly<Record<string, number>>;
    readonly OpenContradictionCount: number;
    readonly GapAlertCount: number;
    readonly NearDuplicateGroupCount: number;
    readonly PolicyReversalCount: number;
    readonly NearDuplicateReport: NearDuplicateConceptReport;
    readonly ExtractionComparison: ScorecardExtractionComparisonSummary;
    readonly SynonymsComparison: CanonSynonymsComparisonReport | null;
    readonly Measures: readonly CanonScorecardMeasureSnapshot[];
    readonly SummaryMarkdown: string;
}

interface EvalRunRow {
    ID: string;
    GraphID: string | null;
    Tier: string;
    CorpusName: string;
    CorpusVersion: string;
    PromptHash: string;
    ConceptRecall: number;
    EdgeRecall: number;
    JudgedPrecision: number | null;
    JudgedHumanVerified: boolean;
    TotalCostUSD: number | null;
    CostUnknown: boolean;
    CompletedAt: Date | string | null;
}

const EVAL_RUN_SELECT_FIELDS = [
    'ID',
    'GraphID',
    'Tier',
    'CorpusName',
    'CorpusVersion',
    'PromptHash',
    'ConceptRecall',
    'EdgeRecall',
    'JudgedPrecision',
    'JudgedHumanVerified',
    'TotalCostUSD',
    'CostUnknown',
    'CompletedAt',
];

/**
 * Returns the near-duplicate report with concept names, synonyms and the name-bearing review note
 * removed, keeping IDs, statuses and similarity so a caller can still act on the groups.
 */
function withoutConceptLabels(report: NearDuplicateConceptReport): NearDuplicateConceptReport {
    return {
        ...report,
        SkippedHighFrequencyTokens: [],
        Groups: report.Groups.map((g) => ({
            ...g,
            Concepts: g.Concepts.map((c) => ({
                ConceptID: c.ConceptID,
                Name: '',
                ConceptType: c.ConceptType,
                Status: c.Status,
                Synonyms: [],
            })),
            SuggestedReviewNote: `Near-duplicate candidates (${g.ConceptIDs.length} concepts, mean cosine similarity ${g.MeanPairwiseSimilarity.toFixed(2)}). Review manually; no automatic merge was performed.`,
        })),
    };
}

async function canPersistScorecardForGraph(
    graph: MJGraphEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Allowed: boolean; readonly SystemUser: UserInfo | null }> {
    let systemUser: UserInfo | null = null;
    try {
        systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? null;
    } catch (sysErr: unknown) {
        const msg = sysErr instanceof Error ? sysErr.message : String(sysErr);
        LogError(`canPersistScorecardForGraph: could not resolve the system user: ${msg}`);
        systemUser = null;
    }
    if (systemUser && UUIDsEqual(systemUser.ID, contextUser.ID)) {
        return { Allowed: true, SystemUser: systemUser };
    }
    if (
        contextUser.Type?.trim().toLowerCase() === 'owner' ||
        GraphEngine.Instance.IsGraphAdminUser(contextUser)
    ) {
        return { Allowed: true, SystemUser: systemUser };
    }
    const canApprove = await GraphEngine.Instance.CanUserApproveGraph(
        contextUser,
        graph.ID,
        provider,
    );
    return { Allowed: canApprove, SystemUser: systemUser };
}

function evaluateTarget(
    measured: number | null,
    target: number | null,
    op: MJGraphScorecardMeasureEntity['TargetOperator'],
): boolean | null {
    if (measured === null || target === null || !op) {
        return null;
    }
    switch (op) {
        case 'Equal':
            return measured === target;
        case 'Greater Than':
            return measured > target;
        case 'Greater Than Or Equal':
            return measured >= target;
        case 'Less Than':
            return measured < target;
        case 'Less Than Or Equal':
            return measured <= target;
        default:
            return null;
    }
}

function formatCutoffIso(windowDays: number): string {
    const cutoff = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
    return cutoff.toISOString();
}

async function resolveGraphOrThrow(
    graphId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphEntity> {
    await GraphEngine.Instance.Config(false, contextUser, provider);
    const graph = await GraphEngine.Instance.GetGraphForUser(graphId, contextUser, undefined, provider, 'Read');
    if (!graph) {
        throw new Error(`Graph '${graphId}' does not exist or you do not have Read permission on it.`);
    }
    return graph;
}

async function loadExtractionRunsForGraph(
    graphId: string,
    explicitEvalRunId: string | null | undefined,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Latest: EvalRunRow | null; readonly Prior: EvalRunRow | null }> {
    const rv = RunView.FromMetadataProvider(provider);
    const matchesCohort = (candidate: EvalRunRow, latest: EvalRunRow): boolean =>
        !UUIDsEqual(candidate.ID, latest.ID) &&
        candidate.Tier === latest.Tier &&
        candidate.CorpusName === latest.CorpusName &&
        candidate.CorpusVersion === latest.CorpusVersion;

    // ADV-6: Query graph-specific and corpus-wide runs separately so corpus-wide runs never evict graph runs.
    const [graphRunsRes, corpusRunsRes] = await Promise.all([
        rv.RunView<EvalRunRow>(
            {
                EntityName: GRAPH_EXTRACTION_EVAL_RUNS_ENTITY,
                ExtraFilter: `[Status] = 'Completed' AND [GraphID] = '${EscapeSQLString(graphId)}'`,
                OrderBy: 'CompletedAt DESC, __mj_CreatedAt DESC',
                MaxRows: 10,
                Fields: EVAL_RUN_SELECT_FIELDS,
                ResultType: 'simple',
            },
            contextUser,
        ),
        rv.RunView<EvalRunRow>(
            {
                EntityName: GRAPH_EXTRACTION_EVAL_RUNS_ENTITY,
                ExtraFilter: `[Status] = 'Completed' AND [GraphID] IS NULL`,
                OrderBy: 'CompletedAt DESC, __mj_CreatedAt DESC',
                MaxRows: 10,
                Fields: EVAL_RUN_SELECT_FIELDS,
                ResultType: 'simple',
            },
            contextUser,
        ),
    ]);
    const graphRows = graphRunsRes.Success && Array.isArray(graphRunsRes.Results) ? graphRunsRes.Results : [];
    const corpusRows = corpusRunsRes.Success && Array.isArray(corpusRunsRes.Results) ? corpusRunsRes.Results : [];
    const prioritized = [...graphRows, ...corpusRows];

    if (explicitEvalRunId && explicitEvalRunId.trim().length > 0) {
        // ADV-6: Look up explicit run directly by ID so runs older than the latest 10 still resolve.
        const directRes = await rv.RunView<EvalRunRow>(
            {
                EntityName: GRAPH_EXTRACTION_EVAL_RUNS_ENTITY,
                ExtraFilter: `[ID] = '${EscapeSQLString(explicitEvalRunId.trim())}' AND [Status] = 'Completed'`,
                MaxRows: 1,
                Fields: EVAL_RUN_SELECT_FIELDS,
                ResultType: 'simple',
            },
            contextUser,
        );
        const directRow = directRes.Success && Array.isArray(directRes.Results) ? directRes.Results[0] : undefined;
        if (!directRow || (directRow.GraphID != null && !UUIDsEqual(directRow.GraphID, graphId))) {
            throw new Error(
                `ExtractionEvaluationRunID '${explicitEvalRunId}' was not found or belongs to a different graph (A62).`,
            );
        }
        const prior = prioritized.find((r) => matchesCohort(r, directRow)) ?? null;
        return { Latest: directRow, Prior: prior };
    }

    const latest = prioritized[0] ?? null;
    const prior = latest ? (prioritized.find((r) => matchesCohort(r, latest)) ?? null) : null;
    return { Latest: latest, Prior: prior };
}

/**
 * Computes and (by default) persists a full U6 Canon Scorecard for a single graph (A55, A56, A57, A62).
 */
export async function RunCanonScorecardForGraph(
    input: RunCanonScorecardForGraphInput,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CanonGraphScorecardResult> {
    const windowDays =
        typeof input.WindowDays === 'number' && Number.isFinite(input.WindowDays) && input.WindowDays >= 1
            ? Math.floor(input.WindowDays)
            : DEFAULT_SCORECARD_WINDOW_DAYS;
    const cutoffIso = formatCutoffIso(windowDays);
    const startedAt = new Date();
    const graph = await resolveGraphOrThrow(input.GraphID, contextUser, provider);
    const rv = RunView.FromMetadataProvider(provider);

    // ADV-2: Gate persisted A55 system scorecard writes on privileged callers (System, Owner, Graph Admin,
    // or graph Approve holder). Ordinary Read-only callers receive a non-persisted, caller-scoped report.
    // Persisted runs evaluate inputs under one consistent system identity so fleet health never depends
    // on the triggering caller's partial RLS view.
    const persistenceAuth = await canPersistScorecardForGraph(graph, contextUser, provider);
    const shouldPersist = input.PersistRun !== false && persistenceAuth.Allowed;
    const evaluationUser: UserInfo = shouldPersist
        ? (persistenceAuth.SystemUser ?? contextUser)
        : contextUser;

    // 1. Load approved/provisional concepts in graph
    const conceptsRes = await rv.RunView<{
        ID: string;
        Name: string;
        Status: MJGraphConceptEntity['Status'];
        ApprovalMode: MJGraphConceptEntity['ApprovalMode'];
    }>(
        {
            EntityName: GRAPH_CONCEPTS_ENTITY,
            ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}'`,
            Fields: ['ID', 'Name', 'Status', 'ApprovalMode'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
        },
        evaluationUser,
    );
    const allConcepts = conceptsRes.Success && Array.isArray(conceptsRes.Results) ? conceptsRes.Results : [];
    const approvedConcepts = allConcepts.filter((c) => c.Status === 'Approved');
    const approvedConceptIdSet = new UUIDSet(approvedConcepts.map((c) => c.ID));

    // 2. Context items within window (unused members + citation share)
    let unusedMemberCount = approvedConcepts.length;
    let citationShare: number | null = null;
    let citationSampleSize = 0;
    if (provider.EntityByName(CONTEXT_ITEMS_ENTITY) && approvedConcepts.length > 0) {
        const ctxRes = await rv.RunView<{
            GraphConceptID: string | null;
            EventType: string | null;
        }>(
            {
                EntityName: CONTEXT_ITEMS_ENTITY,
                ExtraFilter: `[GraphConceptID] IS NOT NULL AND [__mj_CreatedAt] >= '${EscapeSQLString(cutoffIso)}'`,
                Fields: ['GraphConceptID', 'EventType'],
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            evaluationUser,
        );
        if (ctxRes.Success && Array.isArray(ctxRes.Results)) {
            const usedIds = new UUIDSet();
            let injectedApproved = 0;
            let citedApproved = 0;
            for (const item of ctxRes.Results) {
                if (!item.GraphConceptID || !approvedConceptIdSet.Has(item.GraphConceptID)) {
                    continue;
                }
                if (item.EventType === 'Injected' || item.EventType === 'Cited') {
                    usedIds.Add(item.GraphConceptID);
                }
                if (item.EventType === 'Injected') {
                    injectedApproved += 1;
                } else if (item.EventType === 'Cited') {
                    citedApproved += 1;
                }
            }
            unusedMemberCount = approvedConcepts.filter((c) => !usedIds.Has(c.ID)).length;
            const totalSupplied = injectedApproved + citedApproved;
            if (totalSupplied > 0) {
                citationSampleSize = totalSupplied;
                citationShare = Math.round((citedApproved / totalSupplied) * 10_000) / 10_000;
            }
        }
    }

    // 3. Stale approvals (check approved queries/components linked or flagged stale)
    let staleApprovalCount = 0;
    try {
        const evaluated = await GraphEngine.Instance.FilterNodesForUser(
            approvedConcepts.map((c) => ({
                EntityName: GRAPH_CONCEPTS_ENTITY,
                EntityID: provider.EntityByName(GRAPH_CONCEPTS_ENTITY)?.ID ?? '',
                RecordID: c.ID,
            })),
            evaluationUser,
            undefined,
            { Graph: graph, StaleMemberPolicy: 'Show With Warning', Provider: provider },
        );
        for (const node of evaluated.values()) {
            if (node.CanonState === 'Stale') {
                staleApprovalCount += 1;
            }
        }
    } catch (staleErr: unknown) {
        // Non-fatal for the run, but never silent: a zero here means "not evaluated", not "none stale".
        const msg = staleErr instanceof Error ? staleErr.message : String(staleErr);
        LogError(`RunCanonScorecardForGraph: stale-approval evaluation failed for graph '${graph.ID}': ${msg}`);
    }

    // 4. Proposals in window: rejected by proposer, policy reversals, reviewer minutes & AI agreement
    let rejectedProposalCount = 0;
    const rejectedByProposer: Record<string, number> = {};
    let policyReversalCount = 0;
    let aiAgreementMatches = 0;
    let aiAgreementTotal = 0;
    const lowImpactMinutes: number[] = [];
    const highImpactMinutes: number[] = [];

    const graphsEntityId = provider.EntityByName('MJ: Graphs')?.ID;
    if (provider.EntityByName(PROPOSAL_LEDGER_ENTITY) && graphsEntityId) {
        const propRes = await rv.RunView<{
            ID: string;
            Status: MJAIAgentLearningCycleProposalEntity['Status'];
            SamplerStrategy: MJAIAgentLearningCycleProposalEntity['SamplerStrategy'];
            PromotionRoute: MJAIAgentLearningCycleProposalEntity['PromotionRoute'];
            ImpactLevel: MJAIAgentLearningCycleProposalEntity['ImpactLevel'];
            AIReviewerDecision: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
            __mj_CreatedAt: Date | string;
            AppliedAt: Date | string | null;
        }>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                ExtraFilter: `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND [PrimaryScopeRecordID] = '${EscapeSQLString(graph.ID)}' AND [__mj_CreatedAt] >= '${EscapeSQLString(cutoffIso)}'`,
                Fields: [
                    'ID',
                    'Status',
                    'SamplerStrategy',
                    'PromotionRoute',
                    'ImpactLevel',
                    'AIReviewerDecision',
                    '__mj_CreatedAt',
                    'AppliedAt',
                ],
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            evaluationUser,
        );
        if (propRes.Success && Array.isArray(propRes.Results)) {
            for (const p of propRes.Results) {
                if (p.Status === 'Rejected') {
                    rejectedProposalCount += 1;
                    const proposerKey = p.SamplerStrategy ?? 'Unknown';
                    rejectedByProposer[proposerKey] = (rejectedByProposer[proposerKey] ?? 0) + 1;
                }
                if (p.PromotionRoute === 'Approved by Policy' && (p.Status === 'Rolled Back' || p.Status === 'Rejected')) {
                    policyReversalCount += 1;
                }
                if (p.AIReviewerDecision && (p.Status === 'Applied' || p.Status === 'Approved' || p.Status === 'Rejected')) {
                    aiAgreementTotal += 1;
                    const humanApproved = p.Status === 'Applied' || p.Status === 'Approved';
                    const aiApproved = p.AIReviewerDecision === 'Approve';
                    if (humanApproved === aiApproved) {
                        aiAgreementMatches += 1;
                    }
                }
                if (p.AppliedAt && p.__mj_CreatedAt) {
                    const startMs = new Date(p.__mj_CreatedAt).getTime();
                    const endMs = new Date(p.AppliedAt).getTime();
                    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
                        const mins = (endMs - startMs) / 60_000;
                        if (p.ImpactLevel === 'Low') lowImpactMinutes.push(mins);
                        if (p.ImpactLevel === 'High' || p.ImpactLevel === 'Critical') highImpactMinutes.push(mins);
                    }
                }
            }
        }
    }

    // 5. Open Contradictions (`Proposed` Contradicts edges in graph)
    let openContradictionCount = 0;
    const edgeTypesRes = await rv.RunView<{ ID: string; Name: string }>(
        {
            EntityName: GRAPH_EDGE_TYPES_ENTITY,
            ExtraFilter: `[Name] = 'Contradicts'`,
            Fields: ['ID', 'Name'],
            MaxRows: 1,
            ResultType: 'simple',
        },
        evaluationUser,
    );
    const contradictsTypeId = edgeTypesRes.Success ? edgeTypesRes.Results?.[0]?.ID : undefined;
    if (contradictsTypeId) {
        const cRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: GRAPH_EDGES_ENTITY,
                ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [EdgeTypeID] = '${EscapeSQLString(contradictsTypeId)}' AND [Status] = 'Proposed'`,
                ResultType: 'count_only',
            },
            evaluationUser,
        );
        if (cRes.Success) {
            openContradictionCount = cRes.TotalRowCount ?? 0;
        }
    }

    // 6. Gap alerts in window
    let gapAlertCount = 0;
    if (provider.EntityByName(AUDIT_LOG_TYPES_ENTITY) && provider.EntityByName(AUDIT_LOGS_ENTITY)) {
        const typesRes = await rv.RunView<{ ID: string; Name: string }>(
            {
                EntityName: AUDIT_LOG_TYPES_ENTITY,
                ExtraFilter: `[Name] IN ('${EscapeSQLString(CANON_GAP_NO_MATCH_AUDIT_TYPE)}', '${EscapeSQLString(CANON_GAP_AMBIGUOUS_AUDIT_TYPE)}')`,
                Fields: ['ID', 'Name'],
                ResultType: 'simple',
            },
            evaluationUser,
        );
        const gapTypeIds = (typesRes.Success && Array.isArray(typesRes.Results) ? typesRes.Results : []).map((r) => r.ID);
        if (gapTypeIds.length > 0) {
            const gapRes = await rv.RunView<{ ID: string }>(
                {
                    EntityName: AUDIT_LOGS_ENTITY,
                    ExtraFilter: `[AuditLogTypeID] IN (${gapTypeIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')}) AND [RecordID] = '${EscapeSQLString(graph.ID)}' AND [__mj_CreatedAt] >= '${EscapeSQLString(cutoffIso)}'`,
                    ResultType: 'count_only',
                },
                evaluationUser,
            );
            if (gapRes.Success) {
                gapAlertCount = gapRes.TotalRowCount ?? 0;
            }
        }
    }

    // 7. D67 Near-duplicate concept groups (via ClusteringEngine; strictly read-only, merges NONE!)
    const nearDuplicateReport = await FindNearDuplicateConceptsForGraph(graph.ID, evaluationUser, provider);

    // 8. Latest vs prior Extraction Evaluation Run (A62 / A68)
    const { Latest: latestEval, Prior: priorEval } = await loadExtractionRunsForGraph(
        graph.ID,
        input.ExtractionEvaluationRunID,
        evaluationUser,
        provider,
    );
    const extractionComparison: ScorecardExtractionComparisonSummary = {
        LatestRunID: latestEval?.ID ?? null,
        PriorRunID: priorEval?.ID ?? null,
        Tier: latestEval?.Tier ?? null,
        PromptHash: latestEval?.PromptHash ?? null,
        ConceptRecall: latestEval?.ConceptRecall ?? null,
        EdgeRecall: latestEval?.EdgeRecall ?? null,
        JudgedPrecision: latestEval?.JudgedPrecision ?? null,
        JudgedHumanVerified: Boolean(latestEval?.JudgedHumanVerified),
        TotalCostUSD: latestEval?.TotalCostUSD ?? null,
        CostUnknown: Boolean(latestEval?.CostUnknown),
        ConceptRecallDelta:
            latestEval && priorEval
                ? Math.round((latestEval.ConceptRecall - priorEval.ConceptRecall) * 10_000) / 10_000
                : null,
        EdgeRecallDelta:
            latestEval && priorEval
                ? Math.round((latestEval.EdgeRecall - priorEval.EdgeRecall) * 10_000) / 10_000
                : null,
        PromptHashChanged: Boolean(latestEval && priorEval && latestEval.PromptHash !== priorEval.PromptHash),
    };

    // 9. Assemble all 8 D50 Canon measures (A57)
    const ext = input.ExternalMeasurements;
    const answerEval = ext?.AnswerEval ?? null;
    const answerMeetsD51Size = Boolean(answerEval && answerEval.QuestionCount >= D51_MIN_QUESTIONS_PER_GRAPH);
    const median = (vals: number[]): number | null => {
        if (vals.length === 0) return null;
        const sorted = [...vals].sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        const m = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
        return Math.round(m * 100) / 100;
    };
    const aiAgreementRate =
        aiAgreementTotal > 0 ? Math.round((aiAgreementMatches / aiAgreementTotal) * 10_000) / 10_000 : null;
    const judgedPrecisionMet =
        latestEval?.JudgedHumanVerified && latestEval.JudgedPrecision !== null
            ? evaluateTarget(latestEval.JudgedPrecision, 0.8, 'Greater Than Or Equal')
            : null; // D69: never report judged precision as meeting target before human audit completes!

    const measures: CanonScorecardMeasureSnapshot[] = [
        {
            MeasureName: 'Answer Accuracy (Canon On)',
            MeasureGroup: 'Answer Quality',
            Unit: 'ratio',
            MeasuredValue: answerEval?.CanonOnAccuracy ?? null,
            TargetValue: 0.85,
            TargetOperator: 'Greater Than Or Equal',
            TargetMet: answerMeetsD51Size
                ? evaluateTarget(answerEval!.CanonOnAccuracy, 0.85, 'Greater Than Or Equal')
                : null,
            HoldsMerge: true,
            SampleSize: answerEval?.QuestionCount ?? null,
            Details: {
                meetsD51MinimumSize: answerMeetsD51Size,
                canonOffAccuracy: answerEval?.CanonOffAccuracy ?? null,
                generalKnowledgeAccuracy: answerEval?.GeneralKnowledgeAccuracy ?? null,
                documentOnlyAccuracy: answerEval?.DocumentOnlyAccuracy ?? null,
            },
        },
        {
            MeasureName: 'Answer Win Rate (Canon On vs Off)',
            MeasureGroup: 'Answer Quality',
            Unit: 'ratio',
            MeasuredValue: answerEval?.CanonOnWinRate ?? null,
            TargetValue: 0.8,
            TargetOperator: 'Greater Than Or Equal',
            TargetMet: answerMeetsD51Size
                ? evaluateTarget(answerEval!.CanonOnWinRate, 0.8, 'Greater Than Or Equal')
                : null,
            HoldsMerge: true,
            SampleSize: answerEval?.QuestionCount ?? null,
            Details: { meetsD51MinimumSize: answerMeetsD51Size },
        },
        {
            MeasureName: 'Answer Loss Rate (Canon On vs Off)',
            MeasureGroup: 'Answer Quality',
            Unit: 'ratio',
            MeasuredValue: answerEval?.CanonOnLossRate ?? null,
            TargetValue: 0.1,
            TargetOperator: 'Less Than Or Equal',
            TargetMet: answerMeetsD51Size
                ? evaluateTarget(answerEval!.CanonOnLossRate, 0.1, 'Less Than Or Equal')
                : null,
            HoldsMerge: true,
            SampleSize: answerEval?.QuestionCount ?? null,
            Details: { meetsD51MinimumSize: answerMeetsD51Size },
        },
        {
            MeasureName: 'Extraction Concept Recall',
            MeasureGroup: 'Extraction Quality',
            Unit: 'ratio',
            MeasuredValue: latestEval?.ConceptRecall ?? null,
            TargetValue: 0.7,
            TargetOperator: 'Greater Than Or Equal',
            TargetMet: evaluateTarget(latestEval?.ConceptRecall ?? null, 0.7, 'Greater Than Or Equal'),
            HoldsMerge: true,
            SampleSize: null,
            Details: { evaluationRunId: latestEval?.ID ?? null, tier: latestEval?.Tier ?? null },
        },
        {
            MeasureName: 'Extraction Edge Recall',
            MeasureGroup: 'Extraction Quality',
            Unit: 'ratio',
            MeasuredValue: latestEval?.EdgeRecall ?? null,
            TargetValue: 0.5,
            TargetOperator: 'Greater Than Or Equal',
            TargetMet: evaluateTarget(latestEval?.EdgeRecall ?? null, 0.5, 'Greater Than Or Equal'),
            HoldsMerge: true,
            SampleSize: null,
            Details: { evaluationRunId: latestEval?.ID ?? null, tier: latestEval?.Tier ?? null },
        },
        {
            MeasureName: 'Extraction Judged Precision',
            MeasureGroup: 'Extraction Quality',
            Unit: 'ratio',
            MeasuredValue: latestEval?.JudgedPrecision ?? null,
            TargetValue: 0.8,
            TargetOperator: 'Greater Than Or Equal',
            TargetMet: judgedPrecisionMet,
            HoldsMerge: false,
            SampleSize: null,
            Details: {
                judgedHumanVerified: Boolean(latestEval?.JudgedHumanVerified),
                note: latestEval?.JudgedHumanVerified
                    ? 'Verified by human audit (D69).'
                    : 'Not yet checked by a person (D69); cannot be reported as meeting target.',
            },
        },
        {
            MeasureName: 'Citation Share (Approved Items)',
            MeasureGroup: 'Usage & Citations',
            Unit: 'ratio',
            MeasuredValue: citationShare,
            TargetValue: 0.9,
            TargetOperator: 'Greater Than Or Equal',
            TargetMet: evaluateTarget(citationShare, 0.9, 'Greater Than Or Equal'),
            HoldsMerge: false,
            SampleSize: citationSampleSize || null,
            Details: { windowDays },
        },
        {
            MeasureName: 'Reviewer Minutes Per Decision (Low Impact)',
            MeasureGroup: 'Steward Efficiency',
            Unit: 'minutes',
            MeasuredValue: median(lowImpactMinutes),
            TargetValue: 1.0,
            TargetOperator: 'Less Than Or Equal',
            TargetMet: evaluateTarget(median(lowImpactMinutes), 1.0, 'Less Than Or Equal'),
            HoldsMerge: false,
            SampleSize: lowImpactMinutes.length || null,
            Details: { windowDays },
        },
        {
            MeasureName: 'Reviewer Minutes Per Decision (High Impact)',
            MeasureGroup: 'Steward Efficiency',
            Unit: 'minutes',
            MeasuredValue: median(highImpactMinutes),
            TargetValue: 5.0,
            TargetOperator: 'Less Than Or Equal',
            TargetMet: evaluateTarget(median(highImpactMinutes), 5.0, 'Less Than Or Equal'),
            HoldsMerge: false,
            SampleSize: highImpactMinutes.length || null,
            Details: { windowDays },
        },
        {
            MeasureName: 'AI Reviewer Human Agreement',
            MeasureGroup: 'Autonomy Calibration',
            Unit: 'ratio',
            MeasuredValue: aiAgreementRate,
            TargetValue: 0.95,
            TargetOperator: 'Greater Than Or Equal',
            TargetMet: aiAgreementTotal >= 50 ? evaluateTarget(aiAgreementRate, 0.95, 'Greater Than Or Equal') : null,
            HoldsMerge: false,
            SampleSize: aiAgreementTotal || null,
            Details: { minimumDecisionsForSuggestion: 50 },
        },
        {
            MeasureName: 'Policy Approval Reversals',
            MeasureGroup: 'Governance Integrity',
            Unit: 'count',
            MeasuredValue: policyReversalCount,
            TargetValue: 0,
            TargetOperator: 'Equal',
            TargetMet: policyReversalCount === 0,
            HoldsMerge: true,
            SampleSize: null,
            Details: { windowDays },
        },
        {
            MeasureName: 'Visibility Leaks',
            MeasureGroup: 'Security',
            Unit: 'count',
            MeasuredValue: ext?.VisibilityLeakCount ?? null,
            TargetValue: 0,
            TargetOperator: 'Equal',
            TargetMet: evaluateTarget(ext?.VisibilityLeakCount ?? null, 0, 'Equal'),
            HoldsMerge: true,
            SampleSize: null,
            Details: {},
        },
        {
            MeasureName: 'D38 Graph First Load Time',
            MeasureGroup: 'Scale & Latency',
            Unit: 'ms',
            MeasuredValue: ext?.LoadTest?.FirstLoadMs ?? null,
            TargetValue: 30_000,
            TargetOperator: 'Less Than Or Equal',
            TargetMet: evaluateTarget(ext?.LoadTest?.FirstLoadMs ?? null, 30_000, 'Less Than Or Equal'),
            HoldsMerge: true,
            SampleSize: ext?.LoadTest?.ConceptCount ?? null,
            Details: { edgeCount: ext?.LoadTest?.EdgeCount ?? null },
        },
        {
            MeasureName: 'D38 Context Request P95 Latency',
            MeasureGroup: 'Scale & Latency',
            Unit: 'ms',
            MeasuredValue: ext?.LoadTest?.ContextP95Ms ?? null,
            TargetValue: 1_000,
            TargetOperator: 'Less Than Or Equal',
            TargetMet: evaluateTarget(ext?.LoadTest?.ContextP95Ms ?? null, 1_000, 'Less Than Or Equal'),
            HoldsMerge: true,
            SampleSize: ext?.LoadTest?.ConceptCount ?? null,
            Details: { pathSearchP95Ms: ext?.LoadTest?.PathSearchP95Ms ?? null },
        },
    ];

    const hasBlockingFailure =
        policyReversalCount > 0 ||
        openContradictionCount > 0 ||
        measures.some((m) => m.HoldsMerge && m.TargetMet === false);
    // A measure that holds the merge and was not measured cannot be reported as healthy: without
    // this, a run with no answer-accuracy, leak or latency measurement at all would come out Green.
    const hasUnmeasuredBlockingMeasure = measures.some((m) => m.HoldsMerge && m.TargetMet === null);
    const hasWarning =
        staleApprovalCount > 0 ||
        nearDuplicateReport.Groups.length > 0 ||
        gapAlertCount > 0 ||
        hasUnmeasuredBlockingMeasure ||
        measures.some((m) => !m.HoldsMerge && m.TargetMet === false);
    const overallHealth: NonNullable<MJGraphScorecardRunEntity['OverallHealth']> = hasBlockingFailure
        ? 'Red'
        : hasWarning
          ? 'Yellow'
          : 'Green';

    const synonymsComparison = ext?.SynonymsComparison ?? null;
    const summaryLines = [
        `# Canon Scorecard: ${graph.Name}`,
        `- **Overall Health:** ${overallHealth} (Window: ${windowDays} days)`,
        `- **Stale Approvals:** ${staleApprovalCount} | **Unused Members:** ${unusedMemberCount} | **Rejected Proposals:** ${rejectedProposalCount}`,
        `- **Open Contradictions:** ${openContradictionCount} | **Gap Alerts:** ${gapAlertCount} | **Near-Duplicate Groups (D67, 0 merged):** ${nearDuplicateReport.Groups.length}`,
        `- **Policy Reversals:** ${policyReversalCount}`,
    ];
    const unmeasuredBlockingNames = measures
        .filter((m) => m.HoldsMerge && m.TargetMet === null)
        .map((m) => m.MeasureName);
    if (unmeasuredBlockingNames.length > 0) {
        summaryLines.push(`- **Not measured (hold the merge):** ${unmeasuredBlockingNames.join(', ')}`);
    }
    if (latestEval) {
        summaryLines.push(
            `- **Latest Extraction Eval:** Concept Recall ${latestEval.ConceptRecall.toFixed(3)}, Edge Recall ${latestEval.EdgeRecall.toFixed(3)} (Tier: ${latestEval.Tier}, PromptHash: \`${latestEval.PromptHash.slice(0, 12)}\`)`,
        );
    }
    if (synonymsComparison) {
        summaryLines.push(
            `- **D47 Synonyms Comparison (${synonymsComparison.QuestionCount} questions):** With synonyms accuracy ${synonymsComparison.WithSynonyms.MeanAccuracy.toFixed(3)} (${synonymsComparison.WithSynonyms.TotalPromptTokens} tokens) vs Without synonyms accuracy ${synonymsComparison.WithoutSynonyms.MeanAccuracy.toFixed(3)} (${synonymsComparison.WithoutSynonyms.TotalPromptTokens} tokens; delta ${synonymsComparison.TotalTokenDelta} tokens, ${synonymsComparison.TokenSavingsPercentWithoutSynonyms}% savings without synonyms).`,
        );
    }
    const summaryMarkdown = summaryLines.join('\n');

    // ADV-2: Never persist concept names, synonyms, or Draft/Proposed labels into ReportJSON
    // because MJ: Graph Scorecard Runs is readable by any user with graph Read. Store IDs and counts only;
    // callers with appropriate concept visibility resolve labels through FilterNodesForUser at read time.
    const persistedReportPayload = {
        graphId: graph.ID,
        graphName: graph.Name,
        windowDays,
        rejectedByProposer,
        nearDuplicateSummary: {
            VectorSourceMode: nearDuplicateReport.VectorSourceMode,
            Parameters: nearDuplicateReport.Parameters,
            EvaluatedConceptCount: nearDuplicateReport.EvaluatedConceptCount,
            PreBlockedToSharedTokens: nearDuplicateReport.PreBlockedToSharedTokens,
            PreBlockedCandidateCount: nearDuplicateReport.PreBlockedCandidateCount,
            SkippedHighFrequencyTokenCount: nearDuplicateReport.SkippedHighFrequencyTokenCount,
            CapsHit: nearDuplicateReport.CapsHit,
            GroupCount: nearDuplicateReport.Groups.length,
            MergedCount: 0,
            Groups: nearDuplicateReport.Groups.map((g) => ({
                GroupIndex: g.GroupIndex,
                ConceptIDs: g.ConceptIDs,
                MemberCount: g.ConceptIDs.length,
                MeanPairwiseSimilarity: g.MeanPairwiseSimilarity,
            })),
        },
        extractionComparison,
        synonymsComparison,
        measures,
    };

    let scorecardRunId: string | null = null;
    if (shouldPersist) {
        const completedAt = new Date();
        scorecardRunId = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_SCORECARD_WRITE_OPERATION,
                allowedEntities: [GRAPH_SCORECARD_RUNS_ENTITY, GRAPH_SCORECARD_MEASURES_ENTITY],
                source: 'ServerEngine',
                userId: evaluationUser.ID,
            },
            async () => {
                return RunInEntityTransaction(provider instanceof DatabaseProviderBase ? provider : undefined, async () => {
                    const run = await provider.GetEntityObject<MJGraphScorecardRunEntity>(
                        GRAPH_SCORECARD_RUNS_ENTITY,
                        evaluationUser,
                    );
                    run.NewRecord();
                    run.GraphID = graph.ID;
                    run.ScheduledJobRunID = input.ScheduledJobRunID ?? null;
                    run.ExtractionEvaluationRunID = latestEval?.ID ?? null;
                    run.Status = 'Completed';
                    run.OverallHealth = overallHealth;
                    run.WindowDays = windowDays;
                    run.StartedAt = startedAt;
                    run.CompletedAt = completedAt;
                    run.StaleApprovalCount = staleApprovalCount;
                    run.UnusedMemberCount = unusedMemberCount;
                    run.RejectedProposalCount = rejectedProposalCount;
                    run.OpenContradictionCount = openContradictionCount;
                    run.GapAlertCount = gapAlertCount;
                    run.NearDuplicateGroupCount = nearDuplicateReport.Groups.length;
                    run.PolicyReversalCount = policyReversalCount;
                    run.ReportJSON = JSON.stringify(persistedReportPayload);
                    run.SummaryMarkdown = summaryMarkdown;
                    run.ErrorMessage = null;

                    if (!(await run.Save())) {
                        const msg = run.LatestResult?.CompleteMessage ?? 'Failed to save MJ: Graph Scorecard Runs row.';
                        LogError(`RunCanonScorecardForGraph: ${msg}`);
                        throw new Error(msg);
                    }

                    for (const m of measures) {
                        const row = await provider.GetEntityObject<MJGraphScorecardMeasureEntity>(
                            GRAPH_SCORECARD_MEASURES_ENTITY,
                            evaluationUser,
                        );
                        row.NewRecord();
                        row.ScorecardRunID = run.ID;
                        row.MeasureName = m.MeasureName;
                        row.MeasureGroup = m.MeasureGroup;
                        row.Unit = m.Unit;
                        row.MeasuredValue = m.MeasuredValue;
                        row.TargetValue = m.TargetValue;
                        row.TargetOperator = m.TargetOperator;
                        row.TargetMet = m.TargetMet;
                        row.HoldsMerge = m.HoldsMerge;
                        row.SampleSize = m.SampleSize;
                        row.Details = JSON.stringify(m.Details);
                        if (!(await row.Save())) {
                            const msg =
                                row.LatestResult?.CompleteMessage ??
                                `Failed saving scorecard measure '${m.MeasureName}'.`;
                            LogError(`RunCanonScorecardForGraph: ${msg}`);
                            throw new Error(msg);
                        }
                    }
                    return run.ID;
                });
            },
        );
    }

    return {
        ScorecardRunID: scorecardRunId,
        GraphID: graph.ID,
        GraphName: graph.Name,
        WindowDays: windowDays,
        OverallHealth: overallHealth,
        ExtractionEvaluationRunID: latestEval?.ID ?? null,
        StaleApprovalCount: staleApprovalCount,
        UnusedMemberCount: unusedMemberCount,
        RejectedProposalCount: rejectedProposalCount,
        RejectedByProposer: rejectedByProposer,
        OpenContradictionCount: openContradictionCount,
        GapAlertCount: gapAlertCount,
        NearDuplicateGroupCount: nearDuplicateReport.Groups.length,
        PolicyReversalCount: policyReversalCount,
        // The report was computed as `evaluationUser`. When that is the system identity acting for
        // another caller, concept labels are withheld: the caller may not be allowed to see every
        // concept in the graph, and can resolve the IDs under their own visibility.
        NearDuplicateReport: UUIDsEqual(evaluationUser.ID, contextUser.ID)
            ? nearDuplicateReport
            : withoutConceptLabels(nearDuplicateReport),
        ExtractionComparison: extractionComparison,
        SynonymsComparison: synonymsComparison,
        Measures: measures,
        SummaryMarkdown: summaryMarkdown,
    };
}
