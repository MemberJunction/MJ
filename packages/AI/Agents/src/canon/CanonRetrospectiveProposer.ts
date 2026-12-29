/**
 * @fileoverview Canon Retrospective Proposals Generator (Wave 7 Slice 7.2 / Decisions D36, D68, A36, A65, Frozen Test #8).
 *
 * Implements all three D36 usage-driven retrospective proposal cases through the shared
 * {@link RecordCanonProposal} ledger (writing `Proposed` rows only — never `Approved`):
 *   1. **Retrieved but never cited** -> ONE `'Revise Concept'` rewrite proposal per concept with a review brief.
 *   2. **Cited and then corrected** -> ONE `'Revise Concept'` revision proposal per concept with a review brief
 *      (recording run/context IDs only — never raw private conversation text per A65).
 *   3. **Clusters of unanswered question gap alerts** -> ONE `'Create Canon Concept'` proposal per term cluster
 *      with a review brief linking the gap-alert audit log IDs.
 *
 * **Ships switched OFF:** checks `canon.retrospective.enabled` (`false` by default) via
 * {@link ResolveCanonContextConfig} and writes ZERO rows when disabled.
 *
 * @module @memberjunction/ai-agents
 */

import { LogWarning, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    ComputeCanonProposalClaimHash,
    GraphEngine,
    HasRejectedProposalWithClaimHash,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
    type MJAIAgentLearningCycleProposalEntity,
    type MJGraphConceptEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, SafeJSONParse, UUIDSet } from '@memberjunction/global';
import { ResolveCanonContextConfig } from './CanonContextConfig';
import { CANON_GAP_NO_MATCH_AUDIT_TYPE } from './CanonContextTelemetry';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const CONTEXT_ITEMS_ENTITY = 'MJ: AI Agent Context Items';
const AUDIT_LOGS_ENTITY = 'MJ: Audit Logs';
const AUDIT_LOG_TYPES_ENTITY = 'MJ: Audit Log Types';
const CANON_GAP_AMBIGUOUS_AUDIT_TYPE = 'Graph Context Ambiguous Concept';

const DEFAULT_WINDOW_DAYS = 30; // Default rolling lookback window (days) for D36 retrospective usage sampling when caller omits WindowDays.
const DEFAULT_MIN_RETRIEVED_WITHOUT_CITATION = 3; // Minimum uncited retrievals before proposing a D36 clarity revision so one-off queries do not create steward noise.
const DEFAULT_MIN_CORRECTION_SIGNALS = 1; // A single verified post-citation correction signal warrants steward review under D36.
const DEFAULT_MIN_GAP_CLUSTER_SIZE = 2; // Minimum repeated gap-alert events for a normalized term before proposing a new concept under D36.

/** Caller-supplied or telemetry-derived signal that a cited concept was corrected in a run (A65: IDs only, no raw private chat text). */
export interface CitedConceptCorrectionSignal {
    readonly ConceptID: string;
    readonly AgentRunID: string;
    readonly ContextItemID?: string | null;
    /** Sanitized, non-PII reason category (e.g. `'Outdated threshold'`, `'Ambiguous scope'`). */
    readonly CorrectionCategory?: string | null;
}

/** Input to {@link RunCanonRetrospectiveProposals}. */
export interface RunCanonRetrospectiveProposalsInput {
    readonly GraphID: string;
    readonly WindowDays?: number;
    /** Minimum `Injected`/`Retrieved` exposures with 0 `Cited` rows to propose a rewrite (default `3`). */
    readonly MinRetrievedWithoutCitation?: number;
    /** Minimum cited-and-corrected signals to propose a revision (default `1`). */
    readonly MinCorrectionSignals?: number;
    /** Minimum gap-alert occurrences sharing a normalized term cluster to propose a new concept (default `2`). */
    readonly MinGapClusterSize?: number;
    /** Optional explicit cited-and-corrected signals (supplementing telemetry rows). */
    readonly CorrectionSignals?: readonly CitedConceptCorrectionSignal[];
    /** When `true`, computes candidate proposals and briefs without writing to the ledger (default `false`). */
    readonly DryRun?: boolean;
    /** Optional explicit override to bypass disabled flag ONLY when caller explicitly sets `true` AND host config is enabled; never overrides a disabled host setting unless `AllowWhenHostDisabledForTest` is explicitly false. */
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}

/** One candidate or persisted D36 retrospective proposal summary. */
export interface RetrospectiveProposalOutcome {
    readonly CaseKind: 'RetrievedNeverCited' | 'CitedThenCorrected' | 'UnansweredGapCluster';
    readonly ProposalType: Extract<
        MJAIAgentLearningCycleProposalEntity['ProposalType'],
        'Revise Concept' | 'Create Canon Concept'
    >;
    readonly Title: string;
    readonly ProblemKey: string;
    readonly TargetConceptID: string | null;
    readonly ReviewBriefSummary: string;
    readonly ProposalID: string | null;
    readonly SkippedReason: string | null;
}

/** Result returned by {@link RunCanonRetrospectiveProposals}. */
export interface RunCanonRetrospectiveProposalsResult {
    readonly Enabled: boolean;
    readonly GraphID: string;
    readonly DryRun: boolean;
    readonly SkippedReason: string | null;
    readonly ProposedCount: number;
    readonly SkippedCount: number;
    /** Number of batched `MJ: AI Agent Context Items` queries that failed and were skipped (0 when complete). */
    readonly SkippedContextItemBatchCount: number;
    readonly Outcomes: readonly RetrospectiveProposalOutcome[];
}

function normalizeGapTerm(term: string): string {
    return term
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function toTitleCase(phrase: string): string {
    return phrase
        .split(/\s+/)
        .filter((w) => w.length > 0)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
}

function extractGapTermFromAuditLog(details: string | null | undefined, description: string | null | undefined): string | null {
    if (details && details.trim().length > 0) {
        const parsed = SafeJSONParse<Record<string, unknown>>(details);
        const term = parsed?.['term'] ?? parsed?.['Term'] ?? parsed?.['unknownTerm'];
        if (typeof term === 'string' && term.trim().length > 0) {
            return term.trim();
        }
    }
    if (description && description.trim().length > 0) {
        const quoted = description.match(/for term "([^"]+)"/i);
        if (quoted?.[1]?.trim()) {
            return quoted[1].trim();
        }
    }
    return null;
}

async function hasOpenProposalForProblemKey(
    graphId: string,
    problemKey: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    const graphsEntityId = provider.EntityByName('MJ: Graphs')?.ID;
    if (!graphsEntityId || !provider.EntityByName(PROPOSAL_LEDGER_ENTITY)) {
        return false;
    }
    const res = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            ExtraFilter: `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND [PrimaryScopeRecordID] = '${EscapeSQLString(graphId)}' AND [ProblemKey] = '${EscapeSQLString(problemKey)}' AND [Status] IN ('Draft', 'Awaiting Approval', 'Verifying')`,
            ResultType: 'count_only',
        },
        contextUser,
    );
    return Boolean(res.Success && (res.TotalRowCount ?? 0) > 0);
}

/**
 * Generates D36 retrospective Canon proposals for a single graph through {@link RecordCanonProposal}.
 * Ships OFF by default (`canon.retrospective.enabled = false`).
 */
export async function RunCanonRetrospectiveProposals(
    input: RunCanonRetrospectiveProposalsInput,
): Promise<RunCanonRetrospectiveProposalsResult> {
    const { ContextUser: contextUser, Provider: provider } = input;
    const dryRun = Boolean(input.DryRun);

    // 1. Check "ships switched off" feature gate (D36)
    const config = await ResolveCanonContextConfig(contextUser, provider);
    if (!config.RetrospectiveProposalsEnabled) {
        return {
            Enabled: false,
            GraphID: input.GraphID,
            DryRun: dryRun,
            SkippedReason: 'Canon retrospective proposals are disabled (set Knowledge Hub setting canon.retrospective.enabled = true to enable).',
            ProposedCount: 0,
            SkippedCount: 0,
            SkippedContextItemBatchCount: 0,
            Outcomes: [],
        };
    }

    // 2. Enforce graph existence + Use ('Execute') permission (A36)
    await GraphEngine.Instance.Config(false, contextUser, provider);
    const graph = await GraphEngine.Instance.GetGraphForUser(input.GraphID, contextUser, undefined, provider, 'Execute');
    if (!graph) {
        throw new Error(`Graph '${input.GraphID}' does not exist or you do not hold Use permission on it (A36).`);
    }

    const windowDays =
        typeof input.WindowDays === 'number' && input.WindowDays >= 1 ? Math.floor(input.WindowDays) : DEFAULT_WINDOW_DAYS;
    const minRetrieved =
        typeof input.MinRetrievedWithoutCitation === 'number' && input.MinRetrievedWithoutCitation >= 1
            ? Math.floor(input.MinRetrievedWithoutCitation)
            : DEFAULT_MIN_RETRIEVED_WITHOUT_CITATION;
    const minCorrections =
        typeof input.MinCorrectionSignals === 'number' && input.MinCorrectionSignals >= 1
            ? Math.floor(input.MinCorrectionSignals)
            : DEFAULT_MIN_CORRECTION_SIGNALS;
    const minGapCluster =
        typeof input.MinGapClusterSize === 'number' && input.MinGapClusterSize >= 1
            ? Math.floor(input.MinGapClusterSize)
            : DEFAULT_MIN_GAP_CLUSTER_SIZE;

    const cutoffIso = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();
    const rv = RunView.FromMetadataProvider(provider);

    // Load active (Approved/Provisional) concepts in this graph
    const conceptsRes = await rv.RunView<{
        ID: string;
        Name: string;
        Status: MJGraphConceptEntity['Status'];
        Description: string | null;
    }>(
        {
            EntityName: GRAPH_CONCEPTS_ENTITY,
            ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [Status] IN ('Approved', 'Provisional')`,
            Fields: ['ID', 'Name', 'Status', 'Description'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
        },
        contextUser,
    );
    const concepts = (conceptsRes.Success && Array.isArray(conceptsRes.Results) ? conceptsRes.Results : []).filter(
        (c) => typeof c.ID === 'string' && c.ID.trim().length > 0,
    );
    const conceptById = new Map(concepts.map((c) => [c.ID.trim().toLowerCase(), c]));
    const conceptIds = new UUIDSet();
    const allConceptIds: string[] = [];
    for (const c of concepts) {
        const trimmed = c.ID.trim();
        if (!conceptIds.Has(trimmed)) {
            conceptIds.Add(trimmed);
            allConceptIds.push(trimmed);
        }
    }

    // Load context items in window for Cases 1 & 2
    interface ContextExposureStats {
        RetrievedOrInjectedCount: number;
        CitedCount: number;
        AgentRunIDs: Set<string>;
        ContextItemIDs: string[];
    }
    const exposureByConcept = new Map<string, ContextExposureStats>();
    let skippedContextItemBatchCount = 0;
    if (provider.EntityByName(CONTEXT_ITEMS_ENTITY) && allConceptIds.length > 0) {
        // Chunk SQL IN clauses to keep query plans bounded and avoid scanning context items across other graphs/tenants.
        const CONCEPT_IN_BATCH_SIZE = 200; // Fits well under SQL Server/PG IN-clause limits while minimizing round-trips.
        const batchParams = [];
        for (let i = 0; i < allConceptIds.length; i += CONCEPT_IN_BATCH_SIZE) {
            const chunk = allConceptIds.slice(i, i + CONCEPT_IN_BATCH_SIZE);
            const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            batchParams.push({
                EntityName: CONTEXT_ITEMS_ENTITY,
                ExtraFilter: `[GraphConceptID] IN (${inList}) AND [__mj_CreatedAt] >= '${EscapeSQLString(cutoffIso)}'`,
                Fields: ['ID', 'AgentRunID', 'GraphConceptID', 'EventType'],
                ResultType: 'simple' as const,
                IgnoreMaxRows: true,
            });
        }
        const ctxBatches =
            batchParams.length === 0
                ? []
                : batchParams.length === 1
                  ? [await rv.RunView<{
                        ID: string;
                        AgentRunID: string | null;
                        GraphConceptID: string | null;
                        EventType: string | null;
                    }>(batchParams[0], contextUser)]
                  : await rv.RunViews<{
                        ID: string;
                        AgentRunID: string | null;
                        GraphConceptID: string | null;
                        EventType: string | null;
                    }>(batchParams, contextUser);
        for (const ctxRes of ctxBatches) {
            if (!ctxRes.Success || !Array.isArray(ctxRes.Results)) {
                skippedContextItemBatchCount += 1;
                LogWarning(
                    `CanonRetrospectiveProposer: failed loading ${CONTEXT_ITEMS_ENTITY} batch for graph '${graph.ID}': ${ctxRes.ErrorMessage || 'unknown error'}`,
                );
                continue;
            }
            for (const row of ctxRes.Results) {
                if (!row.GraphConceptID || !conceptIds.Has(row.GraphConceptID)) {
                    continue;
                }
                const key = row.GraphConceptID.toLowerCase();
                let stats = exposureByConcept.get(key);
                if (!stats) {
                    stats = { RetrievedOrInjectedCount: 0, CitedCount: 0, AgentRunIDs: new Set<string>(), ContextItemIDs: [] };
                    exposureByConcept.set(key, stats);
                }
                if (row.EventType === 'Retrieved' || row.EventType === 'Injected') {
                    stats.RetrievedOrInjectedCount += 1;
                } else if (row.EventType === 'Cited') {
                    stats.CitedCount += 1;
                }
                if (row.AgentRunID) {
                    stats.AgentRunIDs.add(row.AgentRunID);
                }
                if (stats.ContextItemIDs.length < 25) {
                    stats.ContextItemIDs.push(row.ID);
                }
            }
        }
    }

    const outcomes: RetrospectiveProposalOutcome[] = [];
    let proposedCount = 0;
    let skippedCount = 0;

    const recordOrSkipCandidate = async (candidate: {
        readonly CaseKind: RetrospectiveProposalOutcome['CaseKind'];
        readonly ProposalType: RetrospectiveProposalOutcome['ProposalType'];
        readonly Title: string;
        readonly Claim: string;
        readonly Rationale: string;
        readonly ProblemKey: string;
        readonly TargetConceptID: string | null;
        readonly ReviewBriefSummary: string;
        readonly Payload: Record<string, string | number | boolean | null | string[]>;
    }): Promise<void> => {
        const claimHash = await ComputeCanonProposalClaimHash(
            candidate.ProposalType,
            graph.ID,
            `${candidate.ProblemKey}|${candidate.Claim}`,
        );
        if (await HasRejectedProposalWithClaimHash(claimHash, contextUser, provider)) {
            skippedCount += 1;
            outcomes.push({
                CaseKind: candidate.CaseKind,
                ProposalType: candidate.ProposalType,
                Title: candidate.Title,
                ProblemKey: candidate.ProblemKey,
                TargetConceptID: candidate.TargetConceptID,
                ReviewBriefSummary: candidate.ReviewBriefSummary,
                ProposalID: null,
                SkippedReason: 'Previously rejected (D68 suppression).',
            });
            return;
        }
        if (await hasOpenProposalForProblemKey(graph.ID, candidate.ProblemKey, contextUser, provider)) {
            skippedCount += 1;
            outcomes.push({
                CaseKind: candidate.CaseKind,
                ProposalType: candidate.ProposalType,
                Title: candidate.Title,
                ProblemKey: candidate.ProblemKey,
                TargetConceptID: candidate.TargetConceptID,
                ReviewBriefSummary: candidate.ReviewBriefSummary,
                ProposalID: null,
                SkippedReason: 'An open retrospective proposal already exists for this ProblemKey.',
            });
            return;
        }

        if (dryRun) {
            outcomes.push({
                CaseKind: candidate.CaseKind,
                ProposalType: candidate.ProposalType,
                Title: candidate.Title,
                ProblemKey: candidate.ProblemKey,
                TargetConceptID: candidate.TargetConceptID,
                ReviewBriefSummary: candidate.ReviewBriefSummary,
                ProposalID: null,
                SkippedReason: 'DryRun=true (no rows written).',
            });
            return;
        }

        const recorded = await RecordCanonProposal(
            {
                ProposalType: candidate.ProposalType,
                SamplerStrategy: 'Usage Retrospective',
                GraphID: graph.ID,
                AppliedGraphConceptID: candidate.TargetConceptID,
                Title: candidate.Title,
                Claim: candidate.Claim,
                Rationale: candidate.Rationale,
                ProblemKey: candidate.ProblemKey,
                ProblemSummary: candidate.ReviewBriefSummary,
                ProposedPayload: {
                    retrospectiveCase: candidate.CaseKind,
                    reviewBrief: candidate.ReviewBriefSummary,
                    ...candidate.Payload,
                },
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: candidate.ReviewBriefSummary,
                },
            },
            contextUser,
            provider,
        );
        proposedCount += 1;
        outcomes.push({
            CaseKind: candidate.CaseKind,
            ProposalType: candidate.ProposalType,
            Title: candidate.Title,
            ProblemKey: candidate.ProblemKey,
            TargetConceptID: candidate.TargetConceptID,
            ReviewBriefSummary: candidate.ReviewBriefSummary,
            ProposalID: recorded.Proposal.ID,
            SkippedReason: null,
        });
    };

    // CASE 1 (D36): Retrieved/Injected >= minRetrieved times with 0 citations -> rewrite proposal
    for (const [conceptKey, stats] of exposureByConcept) {
        if (stats.RetrievedOrInjectedCount < minRetrieved || stats.CitedCount > 0) {
            continue;
        }
        const concept = conceptById.get(conceptKey);
        if (!concept) continue;

        const runIds = Array.from(stats.AgentRunIDs).slice(0, 20);
        const brief =
            `D36 Retrospective (Retrieved Never Cited): Concept "${concept.Name}" was retrieved/injected ${stats.RetrievedOrInjectedCount} time(s) across ${runIds.length} run(s) over the past ${windowDays} days with 0 citations. ` +
            `Case for: rewriting or clarifying the concept definition and synonyms can improve agent utility. ` +
            `Case against: the concept may be accurate background context that did not need explicit citation. ` +
            `Evidence IDs: ${stats.ContextItemIDs.slice(0, 10).join(', ')}.`;

        await recordOrSkipCandidate({
            CaseKind: 'RetrievedNeverCited',
            ProposalType: 'Revise Concept',
            Title: `Rewrite unused concept "${concept.Name}" (retrieved ${stats.RetrievedOrInjectedCount}x, cited 0x)`,
            Claim: `Concept "${concept.Name}" (${concept.ID}) was retrieved ${stats.RetrievedOrInjectedCount} times without citation in ${windowDays}d and should be rewritten for clarity.`,
            Rationale: brief,
            ProblemKey: `retrospective:retrieved-never-cited:${concept.ID.toLowerCase()}`,
            TargetConceptID: concept.ID,
            ReviewBriefSummary: brief,
            Payload: {
                conceptId: concept.ID,
                conceptName: concept.Name,
                retrievedCount: stats.RetrievedOrInjectedCount,
                citedCount: 0,
                agentRunIds: runIds,
                contextItemIds: stats.ContextItemIDs,
            },
        });
    }

    // CASE 2 (D36): Cited and then corrected -> revision proposal (A65: IDs & categories only, no raw private chat text)
    const correctionsByConcept = new Map<string, CitedConceptCorrectionSignal[]>();
    for (const sig of input.CorrectionSignals ?? []) {
        const key = sig.ConceptID.trim().toLowerCase();
        if (!conceptById.has(key)) continue;
        const list = correctionsByConcept.get(key) ?? [];
        list.push(sig);
        correctionsByConcept.set(key, list);
    }

    for (const [conceptKey, signals] of correctionsByConcept) {
        const concept = conceptById.get(conceptKey);
        if (!concept) continue;
        const stats = exposureByConcept.get(conceptKey);
        const citedCount = stats?.CitedCount ?? 0;
        // Require either observed Cited telemetry OR explicit cited-correction signal with run ID
        if (signals.length < minCorrections) continue;
        if (citedCount === 0 && !signals.some((s) => Boolean(s.ContextItemID || s.AgentRunID))) continue;

        const runIds = Array.from(new Set(signals.map((s) => s.AgentRunID).filter(Boolean))).slice(0, 20);
        const categories = Array.from(
            new Set(signals.map((s) => s.CorrectionCategory?.trim()).filter((v): v is string => Boolean(v))),
        );
        const brief =
            `D36 Retrospective (Cited Then Corrected): Concept "${concept.Name}" was cited and subsequently corrected ${signals.length} time(s) across ${runIds.length} run(s)` +
            `${categories.length > 0 ? ` (categories: ${categories.join(', ')})` : ''}. ` +
            `Case for: revising the concept definition prevents recurring agent errors. ` +
            `Case against: corrections may reflect one-off edge cases rather than an error in the concept. ` +
            `Source Run IDs (no private conversation text stored per A65): ${runIds.join(', ')}.`;

        await recordOrSkipCandidate({
            CaseKind: 'CitedThenCorrected',
            ProposalType: 'Revise Concept',
            Title: `Revise corrected concept "${concept.Name}" (${signals.length} post-citation correction(s))`,
            Claim: `Concept "${concept.Name}" (${concept.ID}) was cited and corrected ${signals.length} time(s); revise its definition.`,
            Rationale: brief,
            ProblemKey: `retrospective:cited-then-corrected:${concept.ID.toLowerCase()}`,
            TargetConceptID: concept.ID,
            ReviewBriefSummary: brief,
            Payload: {
                conceptId: concept.ID,
                conceptName: concept.Name,
                correctionCount: signals.length,
                citedCount,
                agentRunIds: runIds,
                correctionCategories: categories,
            },
        });
    }

    // CASE 3 (D36): Clusters of unanswered question gap alerts -> new concept proposal
    if (provider.EntityByName(AUDIT_LOG_TYPES_ENTITY) && provider.EntityByName(AUDIT_LOGS_ENTITY)) {
        const typesRes = await rv.RunView<{ ID: string; Name: string }>(
            {
                EntityName: AUDIT_LOG_TYPES_ENTITY,
                ExtraFilter: `[Name] IN ('${EscapeSQLString(CANON_GAP_NO_MATCH_AUDIT_TYPE)}', '${EscapeSQLString(CANON_GAP_AMBIGUOUS_AUDIT_TYPE)}')`,
                Fields: ['ID', 'Name'],
                ResultType: 'simple',
            },
            contextUser,
        );
        const gapTypeIds = (typesRes.Success && Array.isArray(typesRes.Results) ? typesRes.Results : []).map((r) => r.ID);
        if (gapTypeIds.length > 0) {
            const gapLogsRes = await rv.RunView<{
                ID: string;
                Description: string | null;
                Details: string | null;
            }>(
                {
                    EntityName: AUDIT_LOGS_ENTITY,
                    ExtraFilter: `[AuditLogTypeID] IN (${gapTypeIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')}) AND [RecordID] = '${EscapeSQLString(graph.ID)}' AND [__mj_CreatedAt] >= '${EscapeSQLString(cutoffIso)}'`,
                    Fields: ['ID', 'Description', 'Details'],
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                },
                contextUser,
            );
            const clusters = new Map<string, { DisplayTerm: string; AuditLogIDs: string[] }>();
            for (const row of gapLogsRes.Success && Array.isArray(gapLogsRes.Results) ? gapLogsRes.Results : []) {
                const rawTerm = extractGapTermFromAuditLog(row.Details, row.Description);
                if (!rawTerm) continue;
                const normalized = normalizeGapTerm(rawTerm);
                if (normalized.length < 2) continue;
                let bucket = clusters.get(normalized);
                if (!bucket) {
                    bucket = { DisplayTerm: toTitleCase(normalized), AuditLogIDs: [] };
                    clusters.set(normalized, bucket);
                }
                bucket.AuditLogIDs.push(row.ID);
            }

            for (const [normalizedTerm, cluster] of clusters) {
                if (cluster.AuditLogIDs.length < minGapCluster) {
                    continue;
                }
                const brief =
                    `D36 Retrospective (Unanswered Gap Cluster): Unresolved term "${cluster.DisplayTerm}" appeared in ${cluster.AuditLogIDs.length} gap alert(s) on graph "${graph.Name}" over the past ${windowDays} days. ` +
                    `Case for: adding a Canon concept (or synonym) resolves recurring unanswered questions. ` +
                    `Case against: the term may be out-of-scope for this graph or better added as a synonym to an existing concept. ` +
                    `Gap Alert Audit Log IDs: ${cluster.AuditLogIDs.slice(0, 15).join(', ')}.`;

                try {
                    await recordOrSkipCandidate({
                        CaseKind: 'UnansweredGapCluster',
                        ProposalType: 'Create Canon Concept',
                        Title: `Propose new concept "${cluster.DisplayTerm}" (${cluster.AuditLogIDs.length} gap alerts)`,
                        Claim: `Add Canon concept "${cluster.DisplayTerm}" to graph "${graph.Name}" to cover ${cluster.AuditLogIDs.length} recurring unanswered gap alerts.`,
                        Rationale: brief,
                        ProblemKey: `retrospective:gap-cluster:${graph.ID.toLowerCase()}:${normalizedTerm}`,
                        TargetConceptID: null,
                        ReviewBriefSummary: brief,
                        Payload: {
                            proposedName: cluster.DisplayTerm,
                            normalizedTerm,
                            gapAlertCount: cluster.AuditLogIDs.length,
                            gapAlertAuditLogIds: cluster.AuditLogIDs.slice(0, 25),
                        },
                    });
                } catch (err: unknown) {
                    const msg = err instanceof Error ? err.message : String(err);
                    LogWarning(`CanonRetrospectiveProposer: skipped gap cluster '${normalizedTerm}': ${msg}`);
                    skippedCount += 1;
                    outcomes.push({
                        CaseKind: 'UnansweredGapCluster',
                        ProposalType: 'Create Canon Concept',
                        Title: `Propose new concept "${cluster.DisplayTerm}"`,
                        ProblemKey: `retrospective:gap-cluster:${graph.ID.toLowerCase()}:${normalizedTerm}`,
                        TargetConceptID: null,
                        ReviewBriefSummary: brief,
                        ProposalID: null,
                        SkippedReason: msg,
                    });
                }
            }
        }
    }

    return {
        Enabled: true,
        GraphID: graph.ID,
        DryRun: dryRun,
        SkippedReason: null,
        ProposedCount: proposedCount,
        SkippedCount: skippedCount,
        SkippedContextItemBatchCount: skippedContextItemBatchCount,
        Outcomes: outcomes,
    };
}
