/**
 * @fileoverview {@link GraphEvidenceRetractor} — removing what the Graph stage inferred from content
 * items and chunks that are being deleted.
 *
 * The Graph stage writes `Inferred` edges with pipeline records as endpoints: `SourcedFrom` from a
 * concept to a chunk, `Mentions` from a content item to a concept, `Contradicts` between chunks. When a
 * document is deleted or re-indexed, its item and chunks are deleted and those edges lose their
 * evidence. Left in place they point at records that no longer exist, and the concepts they supported
 * keep claiming a source they no longer have.
 *
 * Retraction removes only what the pipeline itself inferred:
 * - `Inferred` edges touching a retracted item or chunk. A `Declared` edge was placed by a person and stays.
 * - a concept left with no `SourcedFrom` edge, when it is `Inferred`, has no child concepts and no
 *   `Declared` edge, and is not `Approved` in a Canon graph. A steward approving a Canon concept
 *   publishes it, so that one stays (the provenance policy keeps it visible). In any other graph,
 *   `Approved` is the source's `GraphOverlay` policy (`auto-grow`), not a person's decision, and a
 *   concept with no source left says nothing anyone can check, so it goes.
 *
 * Deleting an `Approved` edge or concept is otherwise a review decision (`Graph: Approve Edges`).
 * Edges and `Inferred` orphaned concepts are deleted inside
 * {@link GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION}, which `MJGraphEdgeEntityServer` and
 * `MJGraphConceptEntityServer` honour for `Inferred` records only. Before deleting any remaining
 * edges of an orphaned concept, {@link GraphEvidenceRetractor} validates concept deletability and
 * wraps retraction in {@link RunInEntityTransaction} so a failed concept deletion rolls back edge
 * removal rather than leaving an edgeless approved concept behind.
 *
 * @module @memberjunction/content-pipeline
 */

import {
    CompositeKey,
    EntityPermissionType,
    IMetadataProvider,
    LogError,
    LogWarning,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION,
    GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    HasProposalLedgerEntity,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentLearningCycleProposalSourceEntity,
    type MJAIAgentRequestEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    RaiseCanonSourceRetractionReviews,
} from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';

const CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const ITEMS_ENTITY = 'MJ: Content Items';
const CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const EDGES_ENTITY = 'MJ: Graph Edges';
const SOURCED_FROM = 'SourcedFrom';

/** What one retraction removed and which D43 Canon source-retraction review requests were raised. */
export interface GraphEvidenceRetractionResult {
    /** `Inferred` edges deleted: the retracted records' edges and the edges of removed concepts together. */
    EdgesRemoved: number;
    /** Synthesized concepts deleted because no source was left. */
    ConceptsRemoved: number;
    /** D43 review requests raised in the same transaction for `Approved` Canon concepts that lost their last source. */
    ReviewRequestsRaised: number;
}

/** Retracts graph evidence derived from content items and chunks. Holds no state between calls. */
export class GraphEvidenceRetractor {
    constructor(
        private readonly provider: IMetadataProvider,
        private readonly contextUser: UserInfo,
    ) {}

    /**
     * Remove the `Inferred` edges touching these chunks, then any concept that lost its last source
     * and is safe to remove. Idempotent: a second call finds nothing. Throws when a read or delete
     * fails, so the caller can leave the chunk pending and try again.
     */
    public async RetractChunks(chunkIDs: readonly string[]): Promise<GraphEvidenceRetractionResult> {
        return this.retract(CHUNKS_ENTITY, chunkIDs);
    }

    /** {@link RetractChunks} for content items (the `Mentions` edges an item carries). */
    public async RetractContentItems(itemIDs: readonly string[]): Promise<GraphEvidenceRetractionResult> {
        return this.retract(ITEMS_ENTITY, itemIDs);
    }

    private async retract(entityName: string, recordIDs: readonly string[]): Promise<GraphEvidenceRetractionResult> {
        const entityID = this.provider.EntityByName(entityName)?.ID;
        const conceptEntityID = this.provider.EntityByName(CONCEPTS_ENTITY)?.ID;
        if (recordIDs.length === 0 || !entityID || !conceptEntityID) {
            // A provider without the graph entities holds no graph evidence to retract.
            return { EdgesRemoved: 0, ConceptsRemoved: 0, ReviewRequestsRaised: 0 };
        }
        const txProvider = isTransactionCapableProvider(this.provider) ? this.provider : undefined;
        if (!txProvider) {
            LogWarning('GraphEvidenceRetractor: provider does not support entity transactions; retracting graph evidence non-atomically.');
        }
        return RunInEntityTransaction(txProvider, async () => {
            const edges = await this.loadEdgesTouching(entityID, recordIDs, true);
            const affectedConcepts = this.conceptEndpoints(edges, conceptEntityID);
            const conceptsLosingSource = this.conceptEndpoints(
                edges.filter((e) => e.EdgeType === SOURCED_FROM),
                conceptEntityID,
            );
            await this.detachProposalLedgerReferencesForEdges(edges.map((e) => e.ID));
            let edgesRemoved = await this.deleteEdges(edges);

            const { Orphans: orphans, SourcelessApprovedCanon: sourcelessApprovedCanon } = await this.classifyOrphanedConcepts(
                affectedConcepts,
                conceptsLosingSource,
                conceptEntityID,
            );

            // D43 / Finding 426: In the same transaction, keep every Approved concept in a Canon graph
            // that lost its last SourcedFrom edge and raise human review requests in ONE batched check
            // to give each concept a new source or deprecate it. Never remove or deprecate automatically.
            let reviewRequestsRaised = 0;
            if (sourcelessApprovedCanon.length > 0 && HasProposalLedgerEntity(this.provider)) {
                const raisedList = await RaiseCanonSourceRetractionReviews(
                    sourcelessApprovedCanon.map((concept) => ({
                        GraphID: concept.GraphID,
                        ConceptID: concept.ID,
                        ConceptName: concept.Name,
                        RetractedEntityName: entityName,
                        RetractedRecordIDs: recordIDs,
                    })),
                    this.contextUser,
                    this.provider,
                );
                reviewRequestsRaised = raisedList.filter((r) => !r.AlreadyExisted).length;
            }

            if (orphans.length === 0) {
                return { EdgesRemoved: edgesRemoved, ConceptsRemoved: 0, ReviewRequestsRaised: reviewRequestsRaised };
            }

            const orphanIDs = orphans.map((c) => c.ID);
            const orphanEdges = await this.loadEdgesTouching(conceptEntityID, orphanIDs, false);
            const edgesByConcept = this.groupEdgesByConcept(orphanEdges, conceptEntityID, orphanIDs);
            const deletedEdgeIDs = new UUIDSet();

            let conceptsRemoved = 0;
            for (const concept of orphans) {
                const candidateEdges = (edgesByConcept.Get(concept.ID) ?? []).filter((e) => !deletedEdgeIDs.Has(e.ID));
                const removed = await this.removeConcept(concept, candidateEdges);
                if (removed !== null) {
                    for (const edge of candidateEdges) {
                        deletedEdgeIDs.Add(edge.ID);
                    }
                    edgesRemoved += removed;
                    conceptsRemoved++;
                }
            }
            return {
                EdgesRemoved: edgesRemoved,
                ConceptsRemoved: conceptsRemoved,
                ReviewRequestsRaised: reviewRequestsRaised,
            };
        });
    }

    /**
     * Formats an endpoint record-ID column comparison so SQL Server preserves index seeks
     * (case-insensitive collation by default) while PostgreSQL's case-sensitive VARCHAR matches
     * normalized lowercase UUID lists.
     */
    private endpointRecordColumnExpr(columnName: 'SourceRecordID' | 'TargetRecordID'): string {
        const platform = (this.provider as { PlatformKey?: string }).PlatformKey;
        return platform === 'postgresql' ? `LOWER([${columnName}])` : `[${columnName}]`;
    }

    /** Edges with any of `recordIDs` (of the entity `entityID`) as an endpoint; `inferredOnly` limits to `Inferred` `SourcedFrom`/`Mentions` evidence edges (including `Proposed`, Finding 419 / W1B_M4). */
    private async loadEdgesTouching(entityID: string, recordIDs: readonly string[], inferredOnly: boolean): Promise<MJGraphEdgeEntity[]> {
        const entity = `'${EscapeSQLString(entityID)}'`;
        const ids = inList(recordIDs);
        const srcExpr = this.endpointRecordColumnExpr('SourceRecordID');
        const tgtExpr = this.endpointRecordColumnExpr('TargetRecordID');
        const filter =
            `(([SourceEntityID] = ${entity} AND ${srcExpr} IN (${ids})) OR ([TargetEntityID] = ${entity} AND ${tgtExpr} IN (${ids})))` +
            (inferredOnly ? ` AND [Origin] = 'Inferred' AND [EdgeType] IN ('SourcedFrom', 'Mentions')` : '');
        const result = await RunView.FromMetadataProvider(this.provider).RunView<MJGraphEdgeEntity>(
            { EntityName: EDGES_ENTITY, ExtraFilter: filter, ResultType: 'entity_object', IgnoreMaxRows: true, BypassCache: true },
            this.contextUser,
        );
        if (!result.Success) {
            throw new Error(`GraphEvidenceRetractor: reading graph edges failed: ${result.ErrorMessage}`);
        }
        return result.Results ?? [];
    }

    private async resolveSystemUser(): Promise<UserInfo | null> {
        try {
            return (await WellKnownUserSource.Instance.GetSystemUser(this.provider)) ?? null;
        } catch (err: unknown) {
            // Finding 459: never swallow errors silently in a bare catch.
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`GraphEvidenceRetractor.resolveSystemUser failed: ${msg}`);
            return null;
        }
    }

    /**
     * Finding 460: when evidence retraction rolls an open proposal back to `'Rolled Back'`, also
     * close its open `ApprovalRequestID` review request (`Status = 'Canceled'`) inside the SAME
     * transaction under {@link GRAPH_PROPOSAL_WITHDRAW_OPERATION} so no orphaned open request stays
     * in the steward inbox.
     */
    private async closeOpenProposalReviewRequest(
        proposal: MJAIAgentLearningCycleProposalEntity,
        adminUser: UserInfo,
    ): Promise<void> {
        const requestId = proposal.ApprovalRequestID?.trim();
        if (!requestId || typeof this.provider.GetEntityObject !== 'function') {
            return;
        }
        const request = await this.provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, adminUser);
        if (!(await request.InnerLoad(CompositeKey.FromID(requestId)))) { // first-pk-ok: MJ: AI Agent Requests single PK ID
            return;
        }
        if (request.Status !== 'Requested') {
            return;
        }
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_WITHDRAW_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [AGENT_REQUESTS_ENTITY],
                userId: adminUser.ID,
                targetRecordId: request.ID,
            },
            async () => {
                request.Status = 'Canceled';
                if (!(await request.Save())) {
                    throw new Error(
                        `GraphEvidenceRetractor: failed closing open review request '${request.ID}' for rolled-back proposal '${proposal.ID}': ${request.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            },
        );
    }

    /**
     * Detaches a `ProposalSource` row from a deleted `GraphConcept` or `GraphEdge` by converting
     * the hard FK to its polymorphic soft reference (`SourceEntityID` + `SourceRecordID`), preserving
     * audit history and satisfying `CK_ProposalSource_OneTarget` (Finding 494: throws a clear error
     * when entity metadata is unavailable instead of attempting an unconditionally refused `Delete()`).
     */
    private async detachProposalSourceRow(
        src: MJAIAgentLearningCycleProposalSourceEntity,
        kind: 'Concept' | 'Edge',
        targetEntityID: string | null,
        contextLabel: string,
    ): Promise<void> {
        const recordID = kind === 'Concept' ? src.SourceGraphConceptID : src.SourceGraphEdgeID;
        if (!targetEntityID || !recordID || typeof src.Save !== 'function') {
            throw new Error(
                `GraphEvidenceRetractor: cannot detach proposal source '${src.ID}' for ${contextLabel}: target entity metadata or source record ID is unavailable.`,
            );
        }
        if (!src.ProposalID || src.ProposalID.trim().length === 0) {
            throw new Error(
                `GraphEvidenceRetractor: cannot detach proposal source '${src.ID}' for ${contextLabel}: ProposalID is missing.`,
            );
        }
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_SOURCE_ENTITY],
                userId: this.contextUser.ID,
                targetRecordId: src.ProposalID,
            },
            async () => {
                if (kind === 'Concept') {
                    src.SourceGraphConceptID = null;
                } else {
                    src.SourceGraphEdgeID = null;
                }
                src.SourceEntityID = targetEntityID;
                src.SourceRecordID = recordID;
                if (!(await src.Save())) {
                    throw new Error(
                        `GraphEvidenceRetractor: failed detaching proposal source for ${contextLabel}: ${src.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            },
        );
    }

    /**
     * Detaches proposal-ledger FK references (`AppliedGraphEdgeID` and `SourceGraphEdgeID`) before
     * deleting retracted `Inferred` edges so `FK_AIAgentProposal_AppliedEdge` never blocks retraction,
     * rolling back open proposals and closing their open review requests in the same tx (Finding 460).
     */
    private async detachProposalLedgerReferencesForEdges(edgeIDs: readonly string[]): Promise<void> {
        if (edgeIDs.length === 0 || !HasProposalLedgerEntity(this.provider)) {
            return;
        }
        const adminUser = (await this.resolveSystemUser()) ?? this.contextUser;
        const edgesEntityID = this.provider.EntityByName?.(EDGES_ENTITY)?.ID ?? null;
        const rv = RunView.FromMetadataProvider(this.provider);
        const list = inList(edgeIDs);
        const [sourcesRes, proposalsRes] = await rv.RunViews(
            [
                {
                    EntityName: PROPOSAL_SOURCE_ENTITY,
                    ExtraFilter: `[SourceGraphEdgeID] IN (${list})`,
                    ResultType: 'entity_object',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                },
                {
                    EntityName: PROPOSAL_LEDGER_ENTITY,
                    ExtraFilter: `[AppliedGraphEdgeID] IN (${list})`,
                    ResultType: 'entity_object',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                },
            ],
            adminUser,
        );
        if (sourcesRes?.Success) {
            for (const src of (sourcesRes.Results ?? []) as MJAIAgentLearningCycleProposalSourceEntity[]) {
                await this.detachProposalSourceRow(src, 'Edge', edgesEntityID, 'retracted edge');
            }
        }
        if (proposalsRes?.Success) {
            for (const proposal of (proposalsRes.Results ?? []) as MJAIAgentLearningCycleProposalEntity[]) {
                if (typeof proposal.Save !== 'function') {
                    continue;
                }
                const shouldRollBack = proposal.Status === 'Draft' || proposal.Status === 'Awaiting Approval';
                await ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: shouldRollBack ? GRAPH_PROPOSAL_WITHDRAW_OPERATION : GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
                        source: 'ServerEngine',
                        allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                        userId: adminUser.ID,
                        targetRecordId: proposal.ID,
                    },
                    async () => {
                        proposal.AppliedGraphEdgeID = null;
                        if (shouldRollBack) {
                            proposal.Status = 'Rolled Back';
                        }
                        if (!(await proposal.Save())) {
                            throw new Error(
                                `GraphEvidenceRetractor: failed detaching proposal '${proposal.ID}' from retracted edge: ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                            );
                        }
                    },
                );
                if (shouldRollBack) {
                    await this.closeOpenProposalReviewRequest(proposal, adminUser);
                }
            }
        }
    }

    /**
     * Detaches proposal-ledger FK references (`AppliedGraphConceptID` and `SourceGraphConceptID`)
     * before deleting an orphaned `Inferred` concept (e.g., `Proposed` concept in `W1B_M4`),
     * rolling back open proposals and closing their open review requests in the same tx (Finding 460).
     */
    private async detachProposalLedgerReferencesForConcept(conceptID: string): Promise<void> {
        if (!HasProposalLedgerEntity(this.provider)) {
            return;
        }
        const adminUser = (await this.resolveSystemUser()) ?? this.contextUser;
        const conceptsEntityID = this.provider.EntityByName?.(CONCEPTS_ENTITY)?.ID ?? null;
        const rv = RunView.FromMetadataProvider(this.provider);
        const escaped = `'${EscapeSQLString(conceptID)}'`;
        const [sourcesRes, proposalsRes] = await rv.RunViews(
            [
                {
                    EntityName: PROPOSAL_SOURCE_ENTITY,
                    ExtraFilter: `[SourceGraphConceptID] = ${escaped}`,
                    ResultType: 'entity_object',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                },
                {
                    EntityName: PROPOSAL_LEDGER_ENTITY,
                    ExtraFilter: `[AppliedGraphConceptID] = ${escaped}`,
                    ResultType: 'entity_object',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                },
            ],
            adminUser,
        );
        if (sourcesRes?.Success) {
            for (const src of (sourcesRes.Results ?? []) as MJAIAgentLearningCycleProposalSourceEntity[]) {
                await this.detachProposalSourceRow(src, 'Concept', conceptsEntityID, `orphaned concept '${conceptID}'`);
            }
        }
        if (proposalsRes?.Success) {
            for (const proposal of (proposalsRes.Results ?? []) as MJAIAgentLearningCycleProposalEntity[]) {
                if (typeof proposal.Save !== 'function') {
                    continue;
                }
                const shouldRollBack = proposal.Status === 'Draft' || proposal.Status === 'Awaiting Approval';
                await ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: shouldRollBack ? GRAPH_PROPOSAL_WITHDRAW_OPERATION : GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
                        source: 'ServerEngine',
                        allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                        userId: adminUser.ID,
                        targetRecordId: proposal.ID,
                    },
                    async () => {
                        proposal.AppliedGraphConceptID = null;
                        if (shouldRollBack) {
                            proposal.Status = 'Rolled Back';
                        }
                        if (!(await proposal.Save())) {
                            throw new Error(
                                `GraphEvidenceRetractor: failed detaching proposal '${proposal.ID}' from orphaned concept '${conceptID}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                            );
                        }
                    },
                );
                if (shouldRollBack) {
                    await this.closeOpenProposalReviewRequest(proposal, adminUser);
                }
            }
        }
    }

    /** Concepts at either end of these edges. */
    private conceptEndpoints(edges: readonly MJGraphEdgeEntity[], conceptEntityID: string): UUIDSet {
        const concepts = new UUIDSet();
        for (const edge of edges) {
            if (UUIDsEqual(edge.SourceEntityID, conceptEntityID)) {
                concepts.Add(edge.SourceRecordID);
            }
            if (UUIDsEqual(edge.TargetEntityID, conceptEntityID)) {
                concepts.Add(edge.TargetRecordID);
            }
        }
        return concepts;
    }

    /** Delete edges inside the retraction scope; throws on the first refusal. */
    private async deleteEdges(edges: readonly MJGraphEdgeEntity[]): Promise<number> {
        let removed = 0;
        for (const edge of edges) {
            const deleted = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [EDGES_ENTITY],
                    userId: this.contextUser.ID,
                },
                () => edge.Delete(),
            );
            if (!deleted) {
                throw new Error(`GraphEvidenceRetractor: could not delete graph edge '${edge.ID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            removed++;
        }
        return removed;
    }

    /**
     * Classifies `conceptIDs` into:
     * - `Orphans`: `Inferred` concepts with no `SourcedFrom` edge left and no child concept,
     *   except ones `Approved` in a Canon graph.
     * - `SourcelessApprovedCanon`: `Approved` concepts in a Canon graph that lost a `SourcedFrom`
     *   edge in this retraction and now have zero `SourcedFrom` edges left (D43).
     */
    private async classifyOrphanedConcepts(
        conceptIDs: UUIDSet,
        conceptsLosingSource: UUIDSet,
        conceptEntityID: string,
    ): Promise<{ Orphans: MJGraphConceptEntity[]; SourcelessApprovedCanon: MJGraphConceptEntity[] }> {
        const ids = Array.from(conceptIDs);
        if (ids.length === 0) {
            return { Orphans: [], SourcelessApprovedCanon: [] };
        }
        const list = inList(ids);
        const rv = RunView.FromMetadataProvider(this.provider);
        const [sources, children, candidates] = await rv.RunViews(
            [
                {
                    EntityName: EDGES_ENTITY,
                    Fields: ['ID', 'SourceRecordID'],
                    ExtraFilter: `[SourceEntityID] = '${EscapeSQLString(conceptEntityID)}' AND [EdgeType] = '${SOURCED_FROM}' AND ${this.endpointRecordColumnExpr('SourceRecordID')} IN (${list})`,
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                },
                { EntityName: CONCEPTS_ENTITY, Fields: ['ID', 'ParentID'], ExtraFilter: `[ParentID] IN (${list})`, ResultType: 'simple', IgnoreMaxRows: true, BypassCache: true },
                {
                    EntityName: CONCEPTS_ENTITY,
                    ExtraFilter: `[ID] IN (${list}) AND ([Origin] = 'Inferred' OR [Status] = 'Approved')`,
                    ResultType: 'entity_object',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                },
            ],
            this.contextUser,
        );
        for (const [label, result] of [['sources', sources], ['children', children], ['candidates', candidates]] as const) {
            if (!result.Success) {
                throw new Error(`GraphEvidenceRetractor: reading concept ${label} failed: ${result.ErrorMessage}`);
            }
        }
        const stillSourced = new UUIDSet((sources.Results as Array<{ SourceRecordID: string }>).map((r) => r.SourceRecordID));
        const parents = new UUIDSet((children.Results as Array<{ ParentID: string }>).map((r) => r.ParentID));
        const allCandidates = candidates.Results as MJGraphConceptEntity[];
        const sourceless = allCandidates.filter((c) => !stillSourced.Has(c.ID));
        const canonGraphs = await this.canonGraphIDs(sourceless.filter((c) => c.Status === 'Approved').map((c) => c.GraphID));

        const sourcelessApprovedCanon = sourceless.filter(
            (c) => c.Status === 'Approved' && canonGraphs.Has(c.GraphID) && conceptsLosingSource.Has(c.ID),
        );
        const orphans = sourceless.filter(
            (c) => c.Origin === 'Inferred' && !parents.Has(c.ID) && !(c.Status === 'Approved' && canonGraphs.Has(c.GraphID)),
        );
        return { Orphans: orphans, SourcelessApprovedCanon: sourcelessApprovedCanon };
    }

    /** Of `graphIDs`, the graphs whose type is a Canon type. */
    private async canonGraphIDs(graphIDs: string[]): Promise<UUIDSet> {
        const canon = new UUIDSet();
        if (graphIDs.length === 0) {
            return canon;
        }
        const rv = RunView.FromMetadataProvider(this.provider);
        const graphs = await rv.RunView<{ ID: string; GraphTypeID: string }>(
            { EntityName: 'MJ: Graphs', Fields: ['ID', 'GraphTypeID'], ExtraFilter: `[ID] IN (${inList(graphIDs)})`, ResultType: 'simple', IgnoreMaxRows: true },
            this.contextUser,
        );
        if (!graphs.Success) {
            throw new Error(`GraphEvidenceRetractor: reading graphs failed: ${graphs.ErrorMessage}`);
        }
        const typeIDs = graphs.Results.map((g) => g.GraphTypeID).filter((id): id is string => !!id);
        if (typeIDs.length === 0) {
            return canon; // The graphs are gone or untyped; `IN ()` is not valid SQL.
        }
        const types = await rv.RunView<{ ID: string; IsCanon: boolean }>(
            { EntityName: 'MJ: Graph Types', Fields: ['ID', 'IsCanon'], ExtraFilter: `[ID] IN (${inList(typeIDs)})`, ResultType: 'simple', IgnoreMaxRows: true },
            this.contextUser,
        );
        if (!types.Success) {
            throw new Error(`GraphEvidenceRetractor: reading graph types failed: ${types.ErrorMessage}`);
        }
        const canonTypes = new UUIDSet(types.Results.filter((t) => t.IsCanon).map((t) => t.ID));
        for (const graph of graphs.Results) {
            if (canonTypes.Has(graph.GraphTypeID)) {
                canon.Add(graph.ID);
            }
        }
        return canon;
    }

    /**
     * Partition `edges` by which of `conceptIDs` they touch (without N+1 queries or duplicate edge entries).
     */
    private groupEdgesByConcept(
        edges: readonly MJGraphEdgeEntity[],
        conceptEntityID: string,
        conceptIDs: readonly string[],
    ): UUIDMap<MJGraphEdgeEntity[]> {
        const wanted = new UUIDSet(conceptIDs);
        const byConcept = new UUIDMap<MJGraphEdgeEntity[]>();
        const seenByConcept = new UUIDMap<UUIDSet>();
        const append = (conceptID: string, edge: MJGraphEdgeEntity): void => {
            if (!wanted.Has(conceptID)) {
                return;
            }
            let seen = seenByConcept.Get(conceptID);
            if (!seen) {
                seen = new UUIDSet();
                seenByConcept.Set(conceptID, seen);
            }
            if (seen.Has(edge.ID)) {
                return;
            }
            seen.Add(edge.ID);
            const existing = byConcept.Get(conceptID);
            if (existing) {
                existing.push(edge);
            } else {
                byConcept.Set(conceptID, [edge]);
            }
        };
        for (const edge of edges) {
            if (UUIDsEqual(edge.SourceEntityID, conceptEntityID)) {
                append(edge.SourceRecordID, edge);
            }
            if (UUIDsEqual(edge.TargetEntityID, conceptEntityID)) {
                append(edge.TargetRecordID, edge);
            }
        }
        return byConcept;
    }

    /**
     * Pre-validate whether an orphaned concept can be deleted inside the active
     * {@link GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION} scope before removing any of its remaining edges.
     * Preserves `'Deprecated'` and `'Rejected'` tombstones (D68) so rejected/deprecated concepts are never purged.
     */
    private canDeleteConcept(concept: MJGraphConceptEntity): boolean {
        if (concept.Origin !== 'Inferred' || concept.Status === 'Deprecated' || concept.Status === 'Rejected') {
            return false;
        }
        const probe: ConceptDeletePrevalidationProbe = concept;
        if (typeof probe.CheckDeleteRefusal === 'function') {
            const refusal = probe.CheckDeleteRefusal();
            if (refusal) {
                LogError(`GraphEvidenceRetractor: concept '${concept.Name}' (${concept.ID}) is not deletable: ${refusal}`);
                return false;
            }
        }
        if (typeof probe.CheckPermissions === 'function' && !probe.CheckPermissions(EntityPermissionType.Delete, false)) {
            throw new Error(`GraphEvidenceRetractor: caller lacks Delete permission on concept '${concept.Name}' (${concept.ID}).`);
        }
        return true;
    }

    /**
     * Validate deletability before deleting any remaining `Inferred` edges, then delete the
     * orphaned concept inside {@link GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION}. Returns the
     * number of edges removed, or `null` when the concept is preserved (a `Declared` edge or a
     * non-deletable concept). Throws if `concept.Delete()` unexpectedly fails after pre-validation
     * so {@link RunInEntityTransaction} rolls back edge removal.
     */
    private async removeConcept(concept: MJGraphConceptEntity, edges: readonly MJGraphEdgeEntity[]): Promise<number | null> {
        if (edges.some((e) => e.Origin !== 'Inferred')) {
            return null;
        }
        return ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [EDGES_ENTITY, CONCEPTS_ENTITY],
                userId: this.contextUser.ID,
            },
            async () => {
                if (!this.canDeleteConcept(concept)) {
                    return null;
                }
                await this.detachProposalLedgerReferencesForEdges(edges.map((e) => e.ID));
                const removed = await this.deleteEdges(edges);
                await this.detachProposalLedgerReferencesForConcept(concept.ID);
                if (!(await concept.Delete())) {
                    const message = `GraphEvidenceRetractor: could not delete orphaned concept '${concept.Name}' (${concept.ID}): ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`;
                    LogError(message);
                    throw new Error(message);
                }
                return removed;
            },
        );
    }
}

interface ConceptDeletePrevalidationProbe {
    CheckDeleteRefusal?: () => string | null;
    CheckPermissions?: (type: EntityPermissionType, throwError: boolean) => boolean;
}

type EntityTransactionProvider = NonNullable<Parameters<typeof RunInEntityTransaction>[0]>;

function isTransactionCapableProvider(
    provider: IMetadataProvider,
): provider is IMetadataProvider & EntityTransactionProvider {
    return 'SupportsEntityTransactions' in provider && 'BeginEntityTransaction' in provider;
}

/** `'a', 'b', ...` over escaped IDs, sorted and deduplicated. */
function inList(ids: readonly string[]): string {
    return Array.from(new Set(ids.map((id) => NormalizeUUID(id))))
        .sort()
        .map((id) => `'${EscapeSQLString(id)}'`)
        .join(', ');
}
