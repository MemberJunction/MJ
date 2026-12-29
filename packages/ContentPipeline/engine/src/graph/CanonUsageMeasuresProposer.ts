/**
 * @fileoverview Usage-Driven `Measures` Edge Proposer (Wave 6 / Slice 6.4, D2; Slice 2 graph
 * `Use` enforcement, keyset-paged reads, and fail-closed read error handling).
 *
 * Reads frequent query runs from `MJ: Audit Logs` (`AuditLogType = 'Run Query'`, `Status = 'Success'`)
 * and/or caller telemetry observations, plus approved queries (`MJ: Queries` where
 * `Status = 'Approved'`, including Skip's approved queries) linked to entities via
 * `MJ: Query Entities`, matches those entities to visible `Approved` concepts in a Canon graph,
 * and proposes `Measures` edges in canonical D2 `artifact -> concept` direction
 * (`MJ: Queries` -> `MJ: Graph Concepts`) through {@link RecordCanonProposal}.
 *
 * **Usage telemetry source choice (Slice 2):**
 * `MJ: Query Execution Logs` does NOT exist as a table or entity in MJ's database schema.
 * `GenericDatabaseProvider.auditQueryExecution()` is MJ's sole query execution logger, writing
 * `'Run Query'` rows to `MJ: Audit Logs` whenever `Query.AuditQueryRuns = true` or
 * `RunQueryParams.ForceAuditLog = true`. Consequently, this proposer reads `MJ: Audit Logs` and
 * operators enable `AuditQueryRuns = true` on queries they want tracked for `Measures` proposals.
 *
 * **Graph permission rule (Slice 2):**
 * Creating a `Proposed` `MJ: Graph Edges` row (`MJGraphEdgeEntityServer` / `CheckGraphUseAuthorization`)
 * and recording a ledger proposal (`RecordCanonProposal`) both require per-graph **`Use`** (`'Execute'`)
 * permission, not merely `Read`. This service enforces `CanUserUseGraph` whenever `DryRun` is false
 * (and `CanUserReadGraph` on `DryRun: true`).
 *
 * @module @memberjunction/content-pipeline
 */

import {
    CompositeKey,
    FormatVisibilityNodeKey,
    ResolveVisibility,
    RunInEntityTransaction,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    ComputeCanonProposalClaimHash,
    GraphEngine,
    HasRejectedProposalWithClaimHash,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
    type CanonProposalSourceInput,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAuditLogEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type MJGraphEdgeTypeEntity,
    type MJQueryEntity,
    type MJQueryEntityEntity,
} from '@memberjunction/core-entities';
import {
    ComputeContentHashAsync,
    EscapeSQLString,
    NormalizeUUID,
    SafeJSONParse,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';

const QUERIES_ENTITY = 'MJ: Queries';
const QUERY_ENTITIES_ENTITY = 'MJ: Query Entities';
const AUDIT_LOGS_ENTITY = 'MJ: Audit Logs';
/** `AuditLogType` name the data provider writes for an audited query run. */
const RUN_QUERY_AUDIT_LOG_TYPE = 'Run Query';
const CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const EDGES_ENTITY = 'MJ: Graph Edges';
const EDGE_TYPES_ENTITY = 'MJ: Graph Edge Types';
const ENTITIES_ENTITY = 'MJ: Entities';

const MEASURES_EDGE_TYPE_NAME = 'Measures';
const DEFAULT_MIN_QUERY_RUNS = 3; // Minimum executions before a non-approved/frequent query is proposed as Measures
const DEFAULT_LOOKBACK_DAYS = 30; // Default usage retrospective window in days
const DEFAULT_MEASURES_WEIGHT = 0.7; // Default edge weight for usage-inferred Measures proposals
const AUDIT_LOG_PAGE_SIZE = 1000; // Keyset-paged RunView batch size for MJ: Audit Logs
const QUERY_PAGE_SIZE = 500; // Keyset-paged RunView batch size for MJ: Queries
const CONCEPT_PAGE_SIZE = 500; // Keyset-paged RunView batch size for MJ: Graph Concepts
const EDGE_PAGE_SIZE = 1000; // Keyset-paged RunView batch size for MJ: Graph Edges
const QUERY_ENTITY_PAGE_SIZE = 1000; // Keyset-paged RunView batch size for MJ: Query Entities
const IN_CLAUSE_BATCH_SIZE = 200; // Bounded SQL IN (...) batch size for batched ID lookups

const ENTITY_TO_CONCEPT_EDGE_TYPES: ReadonlySet<string> = new Set([
    'describes',
    'defines',
    'implements',
    'governs',
]);

/** Direct query-run usage observation passed by callers or telemetry collectors. */
export interface QueryRunUsageObservation {
    readonly QueryID: string;
    readonly UserID?: string | null;
    readonly ExecutedAt?: Date | string | null;
}

/** Input to {@link CanonUsageMeasuresProposer.ProposeMeasuresEdges}. */
export interface ProposeUsageMeasuresInput {
    readonly GraphID: string;
    /** Minimum runs required for a query to qualify from run telemetry (default 3). */
    readonly MinRunCount?: number;
    /** Lookback window in days when scanning `MJ: Audit Logs` (default 30). */
    readonly LookbackDays?: number;
    /** Include approved queries (`MJ: Queries.Status = 'Approved'`, e.g., Skip approved queries) even without audit-log run counts (default true). */
    readonly IncludeApprovedQueries?: boolean;
    /** Read query execution counts from `MJ: Audit Logs` (default true). */
    readonly IncludeAuditLogRuns?: boolean;
    /** Optional additional query-run observations (e.g., from live telemetry or fixtures). */
    readonly ObservedQueryRuns?: readonly QueryRunUsageObservation[];
    /** Optional audience readers for visibility intersection. */
    readonly AudienceReaders?: readonly UserInfo[];
    /** Optional target reviewer user ID for raised review requests (null = steward inbox). */
    readonly RequestForUserID?: string | null;
    /** When true, computes candidates and dedup results without writing edges or ledger proposals. */
    readonly DryRun?: boolean;
}

/** Per-(Query, Concept) outcome returned by {@link CanonUsageMeasuresProposer.ProposeMeasuresEdges}. */
export interface UsageMeasuresProposalOutcome {
    readonly QueryID: string;
    readonly QueryName: string;
    readonly ConceptID: string;
    readonly ConceptName: string;
    readonly RunCount: number;
    readonly DistinctUserCount: number;
    readonly SourceKind: 'QueryRuns' | 'ApprovedQuery' | 'QueryRunsAndApprovedQuery';
    readonly EdgeID: string | null;
    readonly ProposalID: string | null;
    readonly ApprovalRequestID: string | null;
    readonly Status: 'Proposed' | 'DryRun' | 'SkippedExistingEdge' | 'SkippedExistingProposal';
}

/** Aggregate result returned by {@link CanonUsageMeasuresProposer.ProposeMeasuresEdges}. */
export interface ProposeUsageMeasuresResult {
    readonly GraphID: string;
    readonly EvaluatedPairs: number;
    readonly CreatedProposals: number;
    readonly SkippedExistingEdges: number;
    readonly SkippedExistingProposals: number;
    readonly Outcomes: readonly UsageMeasuresProposalOutcome[];
}

interface AggregatedQueryUsage {
    readonly QueryID: string;
    RunCount: number;
    readonly UserIDs: UUIDSet;
    LastRunAt: string | null;
    IsApprovedQuery: boolean;
}

type QueryRow = Pick<MJQueryEntity, 'ID' | 'Name' | 'Description' | 'Status'>;
type QueryEntityRow = Pick<MJQueryEntityEntity, 'ID' | 'QueryID' | 'EntityID'>;
type ConceptRow = Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'Name' | 'Status'>;
type EdgeRow = Pick<
    MJGraphEdgeEntity,
    'ID' | 'GraphID' | 'EdgeType' | 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID' | 'Status'
>;
type AuditLogRow = Pick<
    MJAuditLogEntity,
    'ID' | 'UserID' | 'EntityID' | 'RecordID' | 'AuditLogType' | 'Details' | '__mj_CreatedAt'
>;
type TransactableProvider = Parameters<typeof RunInEntityTransaction>[0];

/** Builds the deterministic, run-count-independent problem key for a usage `Measures` proposal. */
export function BuildUsageMeasuresProblemKey(graphId: string, queryId: string, conceptId: string): string {
    return `usage-measures:${NormalizeUUID(graphId)}:${NormalizeUUID(queryId)}:${NormalizeUUID(conceptId)}`;
}

/** Builds the deterministic, run-count-independent `ClaimHash` for a usage `Measures` proposal. */
export async function ComputeUsageMeasuresClaimHash(
    graphId: string,
    queryId: string,
    conceptId: string,
): Promise<string> {
    return ComputeContentHashAsync({
        kind: 'Create Graph Edge',
        edgeType: 'Measures',
        graphId: NormalizeUUID(graphId),
        queryId: NormalizeUUID(queryId),
        conceptId: NormalizeUUID(conceptId),
    });
}

function extractQueryIdFromAuditLog(row: AuditLogRow, queriesEntityId: string | undefined): string | null {
    // Only count genuine 'Run Query' audit events; never count unrelated audit types (e.g. 'Record Cloned')
    // even when their EntityID points at MJ: Queries.
    if (
        !row.AuditLogType ||
        row.AuditLogType.trim().toLowerCase() !== RUN_QUERY_AUDIT_LOG_TYPE.toLowerCase()
    ) {
        return null;
    }
    if (queriesEntityId && row.EntityID && UUIDsEqual(row.EntityID, queriesEntityId) && row.RecordID?.trim()) {
        return row.RecordID.trim();
    }
    if (row.Details && row.Details.trim().startsWith('{')) {
        const parsed = SafeJSONParse<Record<string, unknown>>(row.Details);
        if (parsed && typeof parsed === 'object') {
            const candidate = parsed['queryId'] ?? parsed['QueryID'] ?? parsed['queryID'];
            if (typeof candidate === 'string' && candidate.trim().length > 0) {
                return candidate.trim();
            }
        }
    }
    if (row.RecordID?.trim()) {
        return row.RecordID.trim();
    }
    return null;
}

async function runKeysetPagedSimpleView<T extends { readonly ID: string }>(
    rv: RunView,
    params: {
        readonly EntityName: string;
        readonly Fields: string[];
        readonly ExtraFilter: string;
        readonly PageSize: number;
    },
    contextUser: UserInfo,
    errorPrefix: string,
): Promise<T[]> {
    const rows: T[] = [];
    const seen = new UUIDSet();
    let lastKey: CompositeKey | undefined;

    while (true) {
        const res = await rv.RunView<T>(
            {
                EntityName: params.EntityName,
                Fields: params.Fields,
                ExtraFilter: params.ExtraFilter,
                OrderBy: 'ID ASC',
                AfterKey: lastKey,
                MaxRows: params.PageSize,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(`${errorPrefix}: ${res.ErrorMessage ?? 'unknown error'}`);
        }
        const page = res.Results ?? [];
        let addedInPage = 0;
        for (const row of page) {
            if (!row.ID || seen.Has(row.ID)) continue;
            seen.Add(row.ID);
            rows.push(row);
            addedInPage++;
        }
        if (page.length < params.PageSize || addedInPage === 0) {
            break;
        }
        const tail = page[page.length - 1];
        lastKey = CompositeKey.FromID(tail.ID); // first-pk-ok: only invoked for single-PK MJ core entities
    }

    return rows;
}

/**
 * Service implementing Slice 6.4: aggregates frequent query runs and approved queries (including
 * Skip's approved queries) into deduplicated `Proposed` `Measures` edge proposals through
 * `CanonProposalLedger`.
 */
export class CanonUsageMeasuresProposer {
    public async ProposeMeasuresEdges(
        input: ProposeUsageMeasuresInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ProposeUsageMeasuresResult> {
        // Slice 2: creating a Proposed MJ: Graph Edges row & ledger proposal requires per-graph Use
        // permission (MJGraphEdgeEntityServer / CheckGraphUseAuthorization + RecordCanonProposal).
        // DryRun only reads graph data so Read is sufficient there.
        const hasPermission = input.DryRun
            ? await GraphEngine.Instance.CanUserReadGraph(contextUser, input.GraphID, provider)
            : await GraphEngine.Instance.CanUserUseGraph(contextUser, input.GraphID, provider);
        if (!hasPermission) {
            const needed = input.DryRun ? 'Read' : 'Use';
            throw new Error(
                `User '${contextUser.Name || contextUser.ID}' lacks ${needed} permission on graph '${input.GraphID}'.`,
            );
        }

        const minRunCount = Math.max(1, Math.floor(input.MinRunCount ?? DEFAULT_MIN_QUERY_RUNS));
        const lookbackDays = Math.max(1, Math.floor(input.LookbackDays ?? DEFAULT_LOOKBACK_DAYS));
        const includeApproved = input.IncludeApprovedQueries !== false;
        const includeAuditLogs = input.IncludeAuditLogRuns !== false;
        const principals = buildPrincipalsWithCaller(contextUser, input.AudienceReaders);

        const queriesEntityID = provider.EntityByName?.(QUERIES_ENTITY)?.ID;
        const conceptsEntityID = provider.EntityByName?.(CONCEPTS_ENTITY)?.ID;
        const entitiesEntityID = provider.EntityByName?.(ENTITIES_ENTITY)?.ID;
        if (!queriesEntityID || !conceptsEntityID || !entitiesEntityID) {
            throw new Error(
                'CanonUsageMeasuresProposer requires MJ: Queries, MJ: Graph Concepts, and MJ: Entities metadata.',
            );
        }

        // Step 1: Aggregate usage observations + audit-log query runs + approved queries by QueryID.
        const usageByQueryId = new UUIDMap<AggregatedQueryUsage>();
        const recordRun = (queryId: string, userId?: string | null, executedAt?: Date | string | null): void => {
            const trimmed = queryId.trim();
            if (!trimmed) return;
            let agg = usageByQueryId.Get(trimmed);
            if (!agg) {
                agg = {
                    QueryID: trimmed,
                    RunCount: 0,
                    UserIDs: new UUIDSet(),
                    LastRunAt: null,
                    IsApprovedQuery: false,
                };
                usageByQueryId.Set(trimmed, agg);
            }
            agg.RunCount++;
            if (userId?.trim()) {
                agg.UserIDs.Add(userId.trim());
            }
            if (executedAt) {
                const iso = executedAt instanceof Date ? executedAt.toISOString() : String(executedAt);
                if (!agg.LastRunAt || iso > agg.LastRunAt) {
                    agg.LastRunAt = iso;
                }
            }
        };

        for (const obs of input.ObservedQueryRuns ?? []) {
            recordRun(obs.QueryID, obs.UserID, obs.ExecutedAt);
        }

        if (includeAuditLogs) {
            await this.collectAuditLogQueryRuns(queriesEntityID, lookbackDays, recordRun, contextUser, provider);
        }

        const approvedQueries = includeApproved ? await this.loadApprovedQueries(contextUser, provider) : [];
        for (const q of approvedQueries) {
            let agg = usageByQueryId.Get(q.ID);
            if (!agg) {
                agg = {
                    QueryID: q.ID,
                    RunCount: 0,
                    UserIDs: new UUIDSet(),
                    LastRunAt: null,
                    IsApprovedQuery: true,
                };
                usageByQueryId.Set(q.ID, agg);
            } else {
                agg.IsApprovedQuery = true;
            }
        }

        // Keep only queries that either meet MinRunCount OR are Approved queries.
        const qualifyingUsages = Array.from(usageByQueryId.Values()).filter(
            (u) => u.RunCount >= minRunCount || u.IsApprovedQuery,
        );
        if (qualifyingUsages.length === 0) {
            return {
                GraphID: input.GraphID,
                EvaluatedPairs: 0,
                CreatedProposals: 0,
                SkippedExistingEdges: 0,
                SkippedExistingProposals: 0,
                Outcomes: [],
            };
        }

        // Step 2: Load query metadata & verify query visibility.
        const queryRows = await this.loadVisibleQueriesByIds(
            qualifyingUsages.map((u) => u.QueryID),
            principals,
            contextUser,
            provider,
        );
        if (queryRows.Size === 0) {
            return {
                GraphID: input.GraphID,
                EvaluatedPairs: 0,
                CreatedProposals: 0,
                SkippedExistingEdges: 0,
                SkippedExistingProposals: 0,
                Outcomes: [],
            };
        }

        // Step 3: Resolve Query -> Entity links via MJ: Query Entities.
        const entitiesByQueryId = await this.loadQueryEntities(
            Array.from(queryRows.Keys()),
            contextUser,
            provider,
        );

        // Step 4: Resolve Entity -> visible Approved Concepts in this graph using keyset-paged reads.
        const {
            ConceptsById: visibleConceptsById,
            ConceptsByEntityId: conceptsByEntityId,
            ExistingMeasuresPairs: existingMeasuresPairs,
        } = await this.loadGraphEntityConceptMap(
            input.GraphID,
            entitiesEntityID,
            conceptsEntityID,
            queriesEntityID,
            principals,
            contextUser,
            provider,
        );

        // Step 5: Deduplicate candidate (QueryID, ConceptID) pairs strictly once per pair.
        const measuresEdgeTypeId = await this.resolveMeasuresEdgeTypeId(contextUser, provider);
        const seenPairKeys = new Set<string>();
        const outcomes: UsageMeasuresProposalOutcome[] = [];
        let createdProposals = 0;
        let skippedExistingEdges = 0;
        let skippedExistingProposals = 0;

        for (const usage of qualifyingUsages) {
            const query = queryRows.Get(usage.QueryID);
            if (!query) continue;
            const entityIds = entitiesByQueryId.Get(query.ID);
            if (!entityIds || entityIds.Size === 0) continue;

            const candidateConceptIds = new UUIDSet();
            for (const eid of Array.from(entityIds)) {
                const linkedConcepts = conceptsByEntityId.Get(eid);
                if (linkedConcepts) {
                    for (const cid of Array.from(linkedConcepts)) {
                        candidateConceptIds.Add(cid);
                    }
                }
            }

            const sourceKind: UsageMeasuresProposalOutcome['SourceKind'] =
                usage.RunCount >= minRunCount && usage.IsApprovedQuery
                    ? 'QueryRunsAndApprovedQuery'
                    : usage.RunCount >= minRunCount
                      ? 'QueryRuns'
                      : 'ApprovedQuery';
            const distinctUsers = Math.max(1, usage.UserIDs.Size);

            for (const conceptId of Array.from(candidateConceptIds)) {
                const concept = visibleConceptsById.Get(conceptId);
                if (!concept) continue;

                const pairKey = `${NormalizeUUID(query.ID)}->${NormalizeUUID(concept.ID)}`;
                if (seenPairKeys.has(pairKey)) {
                    continue;
                }
                seenPairKeys.add(pairKey);

                if (existingMeasuresPairs.has(pairKey)) {
                    skippedExistingEdges++;
                    outcomes.push({
                        QueryID: query.ID,
                        QueryName: query.Name,
                        ConceptID: concept.ID,
                        ConceptName: concept.Name,
                        RunCount: usage.RunCount,
                        DistinctUserCount: distinctUsers,
                        SourceKind: sourceKind,
                        EdgeID: null,
                        ProposalID: null,
                        ApprovalRequestID: null,
                        Status: 'SkippedExistingEdge',
                    });
                    continue;
                }

                const problemKey = BuildUsageMeasuresProblemKey(input.GraphID, query.ID, concept.ID);
                const stableClaim = buildStableUsageMeasuresClaim(query, concept);
                const claimHash = await ComputeCanonProposalClaimHash(
                    'Create Graph Edge',
                    input.GraphID,
                    `${problemKey}|${stableClaim}`,
                );

                const [existingProposal, rejectedProposal] = await Promise.all([
                    this.hasExistingMeasuresProposal(problemKey, claimHash, contextUser, provider),
                    HasRejectedProposalWithClaimHash(claimHash, contextUser, provider),
                ]);
                if (existingProposal || rejectedProposal) {
                    skippedExistingProposals++;
                    outcomes.push({
                        QueryID: query.ID,
                        QueryName: query.Name,
                        ConceptID: concept.ID,
                        ConceptName: concept.Name,
                        RunCount: usage.RunCount,
                        DistinctUserCount: distinctUsers,
                        SourceKind: sourceKind,
                        EdgeID: null,
                        ProposalID: null,
                        ApprovalRequestID: null,
                        Status: 'SkippedExistingProposal',
                    });
                    continue;
                }

                if (input.DryRun) {
                    outcomes.push({
                        QueryID: query.ID,
                        QueryName: query.Name,
                        ConceptID: concept.ID,
                        ConceptName: concept.Name,
                        RunCount: usage.RunCount,
                        DistinctUserCount: distinctUsers,
                        SourceKind: sourceKind,
                        EdgeID: null,
                        ProposalID: null,
                        ApprovalRequestID: null,
                        Status: 'DryRun',
                    });
                    continue;
                }

                let created: {
                    readonly EdgeID: string;
                    readonly ProposalID: string;
                    readonly ApprovalRequestID: string | null;
                };
                try {
                    created = await this.createProposedMeasuresEdgeAndLedgerRow(
                        {
                            GraphID: input.GraphID,
                            MeasuresEdgeTypeID: measuresEdgeTypeId,
                            QueriesEntityID: queriesEntityID,
                            ConceptsEntityID: conceptsEntityID,
                            Query: query,
                            Concept: concept,
                            Usage: usage,
                            DistinctUsers: distinctUsers,
                            SourceKind: sourceKind,
                            ProblemKey: problemKey,
                            StableClaim: stableClaim,
                            ClaimHash: claimHash,
                            RequestForUserID: input.RequestForUserID ?? null,
                        },
                        contextUser,
                        provider,
                    );
                } catch (err: unknown) {
                    const msg = err instanceof Error ? err.message : String(err);
                    if (msg.includes('D68 duplicate rejection')) {
                        skippedExistingProposals++;
                        outcomes.push({
                            QueryID: query.ID,
                            QueryName: query.Name,
                            ConceptID: concept.ID,
                            ConceptName: concept.Name,
                            RunCount: usage.RunCount,
                            DistinctUserCount: distinctUsers,
                            SourceKind: sourceKind,
                            EdgeID: null,
                            ProposalID: null,
                            ApprovalRequestID: null,
                            Status: 'SkippedExistingProposal',
                        });
                        continue;
                    }
                    throw err;
                }

                createdProposals++;
                outcomes.push({
                    QueryID: query.ID,
                    QueryName: query.Name,
                    ConceptID: concept.ID,
                    ConceptName: concept.Name,
                    RunCount: usage.RunCount,
                    DistinctUserCount: distinctUsers,
                    SourceKind: sourceKind,
                    EdgeID: created.EdgeID,
                    ProposalID: created.ProposalID,
                    ApprovalRequestID: created.ApprovalRequestID,
                    Status: 'Proposed',
                });
            }
        }

        return {
            GraphID: input.GraphID,
            EvaluatedPairs: outcomes.length,
            CreatedProposals: createdProposals,
            SkippedExistingEdges: skippedExistingEdges,
            SkippedExistingProposals: skippedExistingProposals,
            Outcomes: outcomes,
        };
    }

    /**
     * Reads audited query executions from `MJ: Audit Logs` (`AuditLogType = 'Run Query'`,
     * `Status = 'Success'`) using keyset pagination. `MJ: Query Execution Logs` does not exist
     * in MJ's schema; `GenericDatabaseProvider.auditQueryExecution()` writes `'Run Query'` rows
     * to `MJ: Audit Logs` for queries with `AuditQueryRuns = true` (or `ForceAuditLog = true`).
     */
    private async collectAuditLogQueryRuns(
        queriesEntityID: string,
        lookbackDays: number,
        recordRun: (queryId: string, userId?: string | null, executedAt?: Date | string | null) => void,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        const rv = RunView.FromMetadataProvider(provider);
        const cutoffIso = new Date(Date.now() - lookbackDays * 86_400_000).toISOString();
        const rows = await runKeysetPagedSimpleView<AuditLogRow>(
            rv,
            {
                EntityName: AUDIT_LOGS_ENTITY,
                Fields: ['ID', 'UserID', 'EntityID', 'RecordID', 'AuditLogType', 'Details', '__mj_CreatedAt'],
                ExtraFilter:
                    `[AuditLogType] = '${EscapeSQLString(RUN_QUERY_AUDIT_LOG_TYPE)}'` +
                    ` AND ([EntityID] = '${EscapeSQLString(queriesEntityID)}' OR [EntityID] IS NULL)` +
                    ` AND [Status] = 'Success'` +
                    ` AND [__mj_CreatedAt] >= '${EscapeSQLString(cutoffIso)}'`,
                PageSize: AUDIT_LOG_PAGE_SIZE,
            },
            contextUser,
            `CanonUsageMeasuresProposer: failed querying ${AUDIT_LOGS_ENTITY}`,
        );
        for (const row of rows) {
            const qid = extractQueryIdFromAuditLog(row, queriesEntityID);
            if (qid) {
                recordRun(qid, row.UserID, row.__mj_CreatedAt);
            }
        }
    }

    private async loadApprovedQueries(
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<QueryRow[]> {
        const rv = RunView.FromMetadataProvider(provider);
        return runKeysetPagedSimpleView<QueryRow>(
            rv,
            {
                EntityName: QUERIES_ENTITY,
                Fields: ['ID', 'Name', 'Description', 'Status'],
                ExtraFilter: `[Status] = 'Approved'`,
                PageSize: QUERY_PAGE_SIZE,
            },
            contextUser,
            `CanonUsageMeasuresProposer: failed loading approved queries from ${QUERIES_ENTITY}`,
        );
    }

    private async loadVisibleQueriesByIds(
        queryIds: readonly string[],
        principals: readonly UserInfo[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<UUIDMap<QueryRow>> {
        const out = new UUIDMap<QueryRow>();
        if (queryIds.length === 0) return out;

        const vis = await ResolveVisibility(
            queryIds.map((id) => ({ EntityName: QUERIES_ENTITY, RecordID: id })),
            principals,
            { Provider: provider, Caller: 'CanonUsageMeasuresProposer.LoadQueries' },
        );
        const allowedIds = queryIds.filter(
            (id) =>
                vis.get(FormatVisibilityNodeKey({ EntityName: QUERIES_ENTITY, RecordID: id }, provider))?.Outcome ===
                'Allowed',
        );
        if (allowedIds.length === 0) return out;

        const rv = RunView.FromMetadataProvider(provider);
        for (let i = 0; i < allowedIds.length; i += IN_CLAUSE_BATCH_SIZE) {
            const batch = allowedIds.slice(i, i + IN_CLAUSE_BATCH_SIZE);
            const inClause = batch.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const res = await rv.RunView<QueryRow>(
                {
                    EntityName: QUERIES_ENTITY,
                    Fields: ['ID', 'Name', 'Description', 'Status'],
                    ExtraFilter: `[ID] IN (${inClause})`,
                    MaxRows: IN_CLAUSE_BATCH_SIZE,
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (!res.Success) {
                throw new Error(
                    `CanonUsageMeasuresProposer: failed reading ${QUERIES_ENTITY}: ${res.ErrorMessage ?? 'unknown error'}`,
                );
            }
            for (const q of res.Results ?? []) {
                out.Set(q.ID, q);
            }
        }
        return out;
    }

    private async loadQueryEntities(
        queryIds: readonly string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<UUIDMap<UUIDSet>> {
        const out = new UUIDMap<UUIDSet>();
        if (queryIds.length === 0) return out;

        const rv = RunView.FromMetadataProvider(provider);
        for (let i = 0; i < queryIds.length; i += IN_CLAUSE_BATCH_SIZE) {
            const batch = queryIds.slice(i, i + IN_CLAUSE_BATCH_SIZE);
            const inClause = batch.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const rows = await runKeysetPagedSimpleView<QueryEntityRow>(
                rv,
                {
                    EntityName: QUERY_ENTITIES_ENTITY,
                    Fields: ['ID', 'QueryID', 'EntityID'],
                    ExtraFilter: `[QueryID] IN (${inClause})`,
                    PageSize: QUERY_ENTITY_PAGE_SIZE,
                },
                contextUser,
                `CanonUsageMeasuresProposer: failed reading ${QUERY_ENTITIES_ENTITY}`,
            );
            for (const row of rows) {
                if (!row.QueryID || !row.EntityID) continue;
                let set = out.Get(row.QueryID);
                if (!set) {
                    set = new UUIDSet();
                    out.Set(row.QueryID, set);
                }
                set.Add(row.EntityID);
            }
        }
        return out;
    }

    private async loadGraphEntityConceptMap(
        graphId: string,
        entitiesEntityID: string,
        conceptsEntityID: string,
        queriesEntityID: string,
        principals: readonly UserInfo[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{
        readonly ConceptsById: UUIDMap<ConceptRow>;
        readonly ConceptsByEntityId: UUIDMap<UUIDSet>;
        readonly ExistingMeasuresPairs: Set<string>;
    }> {
        const rv = RunView.FromMetadataProvider(provider);
        const rawConcepts = await runKeysetPagedSimpleView<ConceptRow>(
            rv,
            {
                EntityName: CONCEPTS_ENTITY,
                Fields: ['ID', 'GraphID', 'Name', 'Status'],
                ExtraFilter: `[GraphID] = '${EscapeSQLString(graphId)}' AND [Status] = 'Approved'`,
                PageSize: CONCEPT_PAGE_SIZE,
            },
            contextUser,
            `CanonUsageMeasuresProposer: failed reading ${CONCEPTS_ENTITY} for graph '${graphId}'`,
        );

        const vis = await ResolveVisibility(
            rawConcepts.map((c) => ({ EntityName: CONCEPTS_ENTITY, RecordID: c.ID })),
            principals,
            { Provider: provider, Caller: 'CanonUsageMeasuresProposer.LoadConcepts' },
        );
        const conceptsById = new UUIDMap<ConceptRow>();
        for (const c of rawConcepts) {
            if (
                vis.get(FormatVisibilityNodeKey({ EntityName: CONCEPTS_ENTITY, RecordID: c.ID }, provider))
                    ?.Outcome === 'Allowed'
            ) {
                conceptsById.Set(c.ID, c);
            }
        }

        const edges = await runKeysetPagedSimpleView<EdgeRow>(
            rv,
            {
                EntityName: EDGES_ENTITY,
                Fields: [
                    'ID',
                    'GraphID',
                    'EdgeType',
                    'SourceEntityID',
                    'SourceRecordID',
                    'TargetEntityID',
                    'TargetRecordID',
                    'Status',
                ],
                ExtraFilter: `[GraphID] = '${EscapeSQLString(graphId)}' AND [Status] NOT IN ('Rejected', 'Deprecated')`,
                PageSize: EDGE_PAGE_SIZE,
            },
            contextUser,
            `CanonUsageMeasuresProposer: failed reading ${EDGES_ENTITY} for graph '${graphId}'`,
        );

        const conceptsByEntityId = new UUIDMap<UUIDSet>();
        const existingMeasuresPairs = new Set<string>();
        const linkEntityToConcept = (entityId: string, conceptId: string): void => {
            if (!conceptsById.Has(conceptId)) return;
            let set = conceptsByEntityId.Get(entityId);
            if (!set) {
                set = new UUIDSet();
                conceptsByEntityId.Set(entityId, set);
            }
            set.Add(conceptId);
        };

        for (const e of edges) {
            const typeLower = (e.EdgeType ?? '').trim().toLowerCase();
            if (
                typeLower === MEASURES_EDGE_TYPE_NAME.toLowerCase() &&
                UUIDsEqual(e.SourceEntityID, queriesEntityID) &&
                UUIDsEqual(e.TargetEntityID, conceptsEntityID) &&
                e.SourceRecordID &&
                e.TargetRecordID
            ) {
                existingMeasuresPairs.add(`${NormalizeUUID(e.SourceRecordID)}->${NormalizeUUID(e.TargetRecordID)}`);
                continue;
            }
            if (!ENTITY_TO_CONCEPT_EDGE_TYPES.has(typeLower)) {
                continue;
            }
            if (
                UUIDsEqual(e.SourceEntityID, entitiesEntityID) &&
                UUIDsEqual(e.TargetEntityID, conceptsEntityID) &&
                e.SourceRecordID &&
                e.TargetRecordID
            ) {
                linkEntityToConcept(e.SourceRecordID, e.TargetRecordID);
            } else if (
                UUIDsEqual(e.SourceEntityID, conceptsEntityID) &&
                UUIDsEqual(e.TargetEntityID, entitiesEntityID) &&
                e.SourceRecordID &&
                e.TargetRecordID
            ) {
                linkEntityToConcept(e.TargetRecordID, e.SourceRecordID);
            }
        }

        return {
            ConceptsById: conceptsById,
            ConceptsByEntityId: conceptsByEntityId,
            ExistingMeasuresPairs: existingMeasuresPairs,
        };
    }

    private async resolveMeasuresEdgeTypeId(
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string> {
        const cached = GraphEngine.Instance.EdgeTypes?.find(
            (et) => et.Name.trim().toLowerCase() === MEASURES_EDGE_TYPE_NAME.toLowerCase(),
        );
        if (cached) {
            return cached.ID;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Pick<MJGraphEdgeTypeEntity, 'ID' | 'Name'>>(
            {
                EntityName: EDGE_TYPES_ENTITY,
                Fields: ['ID', 'Name'],
                ExtraFilter: `[Name] = '${MEASURES_EDGE_TYPE_NAME}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(
                `CanonUsageMeasuresProposer: failed resolving '${MEASURES_EDGE_TYPE_NAME}' edge type: ${res.ErrorMessage ?? 'unknown error'}`,
            );
        }
        const found = res.Results?.[0];
        if (!found) {
            throw new Error(`Graph Edge Type '${MEASURES_EDGE_TYPE_NAME}' not found.`);
        }
        return found.ID;
    }

    private async hasExistingMeasuresProposal(
        problemKey: string,
        claimHash: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID'>>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                Fields: ['ID'],
                ExtraFilter:
                    `[ProposalType] = 'Create Graph Edge'` +
                    ` AND ([ClaimHash] = '${EscapeSQLString(claimHash)}' OR [ProblemKey] = '${EscapeSQLString(problemKey)}')` +
                    ` AND [Status] IN ('Draft', 'Verifying', 'Awaiting Approval', 'Approved', 'Applied', 'Rejected')`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(
                `CanonUsageMeasuresProposer: failed checking existing Measures proposals: ${res.ErrorMessage ?? 'unknown error'}`,
            );
        }
        return Boolean(res.Results && res.Results.length > 0);
    }

    private async createProposedMeasuresEdgeAndLedgerRow(
        params: {
            readonly GraphID: string;
            readonly MeasuresEdgeTypeID: string;
            readonly QueriesEntityID: string;
            readonly ConceptsEntityID: string;
            readonly Query: QueryRow;
            readonly Concept: ConceptRow;
            readonly Usage: AggregatedQueryUsage;
            readonly DistinctUsers: number;
            readonly SourceKind: UsageMeasuresProposalOutcome['SourceKind'];
            readonly ProblemKey: string;
            readonly StableClaim: string;
            readonly ClaimHash: string;
            readonly RequestForUserID: string | null;
        },
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{ readonly EdgeID: string; readonly ProposalID: string; readonly ApprovalRequestID: string | null }> {
        const txProvider =
            'SupportsEntityTransactions' in provider &&
            (provider as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
            'BeginEntityTransaction' in provider
                ? (provider as TransactableProvider)
                : undefined;

        return RunInEntityTransaction(txProvider, async () => {
            const edge = await provider.GetEntityObject<MJGraphEdgeEntity>(EDGES_ENTITY, contextUser);
            edge.NewRecord();
            edge.GraphID = params.GraphID;
            edge.EdgeTypeID = params.MeasuresEdgeTypeID;
            // D2 canonical direction: artifact (Query) -> concept (Graph Concept)
            edge.SourceEntityID = params.QueriesEntityID;
            edge.SourceRecordID = params.Query.ID;
            edge.TargetEntityID = params.ConceptsEntityID;
            edge.TargetRecordID = params.Concept.ID;
            edge.Status = 'Proposed';
            edge.Weight = DEFAULT_MEASURES_WEIGHT;
            edge.Attributes = JSON.stringify({
                usageSourceKind: params.SourceKind,
                runCount: params.Usage.RunCount,
                distinctUserCount: params.DistinctUsers,
                lastRunAt: params.Usage.LastRunAt,
            });
            edge.Description = `Usage-derived Measures link: query '${params.Query.Name}' measures concept '${params.Concept.Name}' (${params.Usage.RunCount} run(s)).`;
            if (!(await edge.Save())) {
                throw new Error(
                    `Failed saving proposed Measures edge for query '${params.Query.ID}' -> concept '${params.Concept.ID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }

            const sources: CanonProposalSourceInput[] = [
                {
                    Kind: 'Record',
                    EntityID: params.QueriesEntityID,
                    RecordID: params.Query.ID,
                    Role: 'Exemplar Run',
                    TrustTier: params.Usage.IsApprovedQuery ? 'Approved Canon' : 'Verified Active',
                },
                {
                    Kind: 'GraphConcept',
                    GraphConceptID: params.Concept.ID,
                    Role: 'Supporting Note',
                    TrustTier: 'Approved Canon',
                },
            ];

            const recorded = await RecordCanonProposal(
                {
                    ProposalType: 'Create Graph Edge',
                    SamplerStrategy: 'Usage Retrospective',
                    Title: `Propose Measures edge: ${params.Query.Name} -> ${params.Concept.Name}`,
                    Claim: params.StableClaim,
                    Rationale: `Aggregated usage telemetry (${params.SourceKind}: ${params.Usage.RunCount} run(s), ${params.DistinctUsers} user(s)) and query-entity links indicate '${params.Query.Name}' repeatedly queries entities grounding '${params.Concept.Name}'. Deduplicated to one Measures proposal per (graph, query, concept).`,
                    ProblemKey: params.ProblemKey,
                    ClaimHash: params.ClaimHash,
                    GraphID: params.GraphID,
                    AppliedGraphEdgeID: edge.ID,
                    DistinctUserCount: params.DistinctUsers,
                    GeneratorMetadata: {
                        service: 'CanonUsageMeasuresProposer',
                        usageSource: AUDIT_LOGS_ENTITY,
                        runCount: params.Usage.RunCount,
                        distinctUserCount: params.DistinctUsers,
                        sourceKind: params.SourceKind,
                        promptRunIds: [],
                    },
                    ProposedPayload: {
                        graphId: params.GraphID,
                        edgeTypeId: params.MeasuresEdgeTypeID,
                        sourceEntityId: params.QueriesEntityID,
                        sourceRecordId: params.Query.ID,
                        targetEntityId: params.ConceptsEntityID,
                        targetRecordId: params.Concept.ID,
                        weight: DEFAULT_MEASURES_WEIGHT,
                        attributes: {
                            usageSourceKind: params.SourceKind,
                            runCount: params.Usage.RunCount,
                            distinctUserCount: params.DistinctUsers,
                            lastRunAt: params.Usage.LastRunAt,
                        },
                    },
                    Sources: sources,
                    ReviewRequest: {
                        RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                        RequestText: `Review usage-derived Measures edge proposal '${edge.ID}' linking query '${params.Query.ID}' to concept '${params.Concept.ID}'.`,
                        RequestForUserID: params.RequestForUserID,
                    },
                },
                contextUser,
                provider,
            );

            return {
                EdgeID: edge.ID,
                ProposalID: recorded.ProposalID,
                ApprovalRequestID: recorded.ApprovalRequestID,
            };
        });
    }
}

function buildStableUsageMeasuresClaim(query: QueryRow, concept: ConceptRow): string {
    return `Query '${query.Name}' (${NormalizeUUID(query.ID)}) measures Approved concept '${concept.Name}' (${NormalizeUUID(concept.ID)}).`;
}

function buildPrincipalsWithCaller(
    contextUser: UserInfo,
    audienceReaders?: readonly UserInfo[],
): readonly UserInfo[] {
    if (!audienceReaders?.length) {
        return [contextUser];
    }
    const seen = new UUIDSet();
    const result: UserInfo[] = [];
    for (const principal of [contextUser, ...audienceReaders]) {
        if (!principal?.ID || !seen.Has(principal.ID)) {
            if (principal?.ID) seen.Add(principal.ID);
            result.push(principal);
        }
    }
    return result;
}
