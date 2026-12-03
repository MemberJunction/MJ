/**
 * @fileoverview Real-database Slice 5.4 integration checks (Findings 598–601, 606, 617) for
 * `'canon-wave5-promotion'` (`IT218`), running on BOTH SQL Server and PostgreSQL through the
 * actual production `CanonStewardResolver` (backed by `@memberjunction/clustering-engine`):
 *
 * 1. D67 clustering + single-row batch settlement of 20 similar low-impact requests in one action
 *    via `CanonStewardResolver.CanonReviewQueueGroups` + `CanonBatchSettleReviewRequests`.
 * 2. D41 Fleet View via `CanonStewardResolver.CanonFleetView` called directly as a restricted
 *    reader (zero pre-filtering in the test), proving unreadable graph exclusion, `FormatDecisionClassKey`,
 *    human-only counting, and zero raw proposal text leakage.
 * 3. Finding 617 case-insensitive `(GraphID, DecisionClass)` duplicate refusal on save.
 * 4. D43 pre-delete warning via `CanonStewardResolver.CanonCheckDocumentSoleSourceApprovedConcepts`
 *    for both `MJ: Content Items` (item + chunks) and `MJ: Content Sources` (source + items + chunks),
 *    distinguishing sole-source vs multi-source Approved concepts.
 */

import { CompositeKey, type UserInfo } from '@memberjunction/core';
import {
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentRequestEntity,
    type MJContentItemChunkEntity,
    type MJGraphEdgeEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { CanonStewardResolver, type AppContext } from '@memberjunction/server';
import { UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';
import {
    CreateWave5Concept,
    CreateWave5Graph,
    CreateWave5User,
    GrantWave5GraphPermission,
    RecordConceptProposalWithRequest,
    SaveDecisionClassRow,
    type Wave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';
import { CreateW5P2SourceChunk, type W5P2SharedControlSource } from './canon-wave5-promotion-w5p2.helpers';

const SLICE54_BATCH_PROPOSAL_COUNT = 20; // Done-when spec: 20 similar low-impact requests grouped & cleared in one action

function buildResolverContext(ctx: IntegrationCheckContext, user: UserInfo): AppContext {
    return {
        userPayload: {
            userRecord: user,
            email: user.Email,
            sessionId: `w5p3-${user.ID}`,
        },
        providers: [
            {
                provider: ctx.Provider as unknown as AppContext['providers'][number]['provider'],
                type: 'Read-Write',
            },
        ],
    } as AppContext;
}

interface ParsedServerGroup {
    readonly GroupID: string;
    readonly BatchEligible: boolean;
    readonly Items: Array<{ readonly RequestID: string; readonly ConceptTypeName?: string | null }>;
}

interface ParsedServerFleetView {
    readonly Graphs: Array<{ readonly GraphID: string; readonly GraphName: string; readonly TotalDecisions: number }>;
    readonly Rows: Array<{
        readonly GraphID: string;
        readonly DecisionClass: string;
        readonly Mode: string;
        readonly DecisionCount: number;
    }>;
}

interface ParsedSoleSourceWarning {
    readonly ConceptID: string;
    readonly ConceptName: string;
    readonly WarningMessage: string;
}

/** Runs real-server Slice 5.4 checks (batch-20 clustering/settlement, Fleet View, CI uniqueness, D43 sole-source). */
export async function VerifyW5P3Slice54RealServerChecks(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<{
    readonly GraphA: MJGraphEntity;
    readonly Proposer: UserInfo;
    readonly Steward: UserInfo;
    readonly TrustedSource: W5P2SharedControlSource;
}> {
    const graphA = await CreateWave5Graph(ctx, lookups, `W5P3 Fleet Graph A ${suffix}`, tracker);
    const graphB = await CreateWave5Graph(ctx, lookups, `W5P3 Fleet Graph B ${suffix}`, tracker);

    const proposer = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'W5P3 Proposer', suffix, tracker);
    const steward = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'W5P3 Steward', suffix, tracker);
    const fleetReader = await CreateWave5User(ctx, lookups.UIRoleID, 'UI', 'W5P3 FleetReader', suffix, tracker);

    await GrantWave5GraphPermission(ctx, graphA.ID, proposer.ID, 'Use', tracker);
    await GrantWave5GraphPermission(ctx, graphA.ID, steward.ID, 'Approve', tracker);
    await GrantWave5GraphPermission(ctx, graphB.ID, steward.ID, 'Approve', tracker);
    await GrantWave5GraphPermission(ctx, graphA.ID, fleetReader.ID, 'Read', tracker);

    const trustedSource = await CreateW5P2SourceChunk(
        ctx,
        lookups,
        `w5p3-trusted-${suffix}`,
        { Enabled: true, SourceTrustTier: 'Verified Active' },
        tracker,
        [proposer],
    );
    const backupSource = await CreateW5P2SourceChunk(
        ctx,
        lookups,
        `w5p3-backup-${suffix}`,
        { Enabled: true, SourceTrustTier: 'Verified Active' },
        tracker,
        [proposer],
    );

    const resolver = new CanonStewardResolver();
    const stewardCtx = buildResolverContext(ctx, steward);
    const fleetReaderCtx = buildResolverContext(ctx, fleetReader);

    await verifyBatch20ClusteringAndSettlement(ctx, lookups, resolver, stewardCtx, graphA, trustedSource, proposer, steward, suffix, tracker);
    await verifyRealServerFleetViewAndCaseInsensitiveUniqueness(ctx, resolver, fleetReaderCtx, graphA, graphB, steward, suffix, tracker);
    await verifyRealServerD43SoleSourceWarning(ctx, lookups, resolver, stewardCtx, graphA, trustedSource, backupSource, suffix, tracker);

    return { GraphA: graphA, Proposer: proposer, Steward: steward, TrustedSource: trustedSource };
}

async function verifyBatch20ClusteringAndSettlement(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    resolver: CanonStewardResolver,
    stewardCtx: AppContext,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const batchRecords: Array<{ readonly ConceptID: string; readonly ProposalID: string; readonly RequestID: string }> = [];
    for (let i = 0; i < SLICE54_BATCH_PROPOSAL_COUNT; i++) {
        const concept = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `W5P3 Recurring Subscription Billing Invoice Term ${i + 1} ${suffix}`,
                Description: `Standard billing invoice glossary definition ${i + 1}`,
                Status: 'Proposed',
                Origin: 'Declared',
            },
            tracker,
        );
        const recorded = await RecordConceptProposalWithRequest(ctx, {
            GraphID: graphA.ID,
            ConceptID: concept.ID,
            Title: concept.Name,
            Claim: `Standard subscription billing invoice glossary term definition for recurring charge #${i + 1}.`,
            ProblemKey: `w5p3:batch:${i}:${suffix}`,
            ProposingModelID: lookups.ModelAID,
            Sources: [trustedSource.SourceInput],
            ProposerUser: proposer,
        });
        Assert(Boolean(recorded.ApprovalRequestID), `Slice 5.4: batch item ${i + 1} must have ApprovalRequestID`);
        batchRecords.push({ ConceptID: concept.ID, ProposalID: recorded.ProposalID, RequestID: recorded.ApprovalRequestID! });
    }

    // Seed 1 unrelated Critical/High Policy proposal on the same graph as a negative clustering control
    const policyConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.PolicyConceptTypeID,
            Name: `W5P3 Hardware Security Enclave Attestation Policy ${suffix}`,
            Description: 'Cryptographic hardware module key revocation policy',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const policyRecorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graphA.ID,
        ConceptID: policyConcept.ID,
        Title: policyConcept.Name,
        Claim: 'Cryptographic hardware attestation key rotation policy requires board sign-off.',
        ProblemKey: `w5p3:policy-control:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });

    // 1. Real server ClusteringEngine grouping via CanonStewardResolver.CanonReviewQueueGroups
    const groupRes = await resolver.CanonReviewQueueGroups({ GraphID: graphA.ID, ImpactFilter: 'All' }, stewardCtx);
    Assert(groupRes.Success && groupRes.IsSuggestionOnly, `Slice 5.4 (598): CanonReviewQueueGroups failed: ${groupRes.ErrorMessage ?? ''}`);
    const groups = JSON.parse(groupRes.GroupsJSON) as ParsedServerGroup[];
    const batchGroup = groups.find((g) => g.BatchEligible && g.Items.length === SLICE54_BATCH_PROPOSAL_COUNT);
    Assert(
        Boolean(batchGroup),
        `Slice 5.4 (598/606): expected 1 batch-eligible server cluster of ${SLICE54_BATCH_PROPOSAL_COUNT} similar low-impact requests, got ${JSON.stringify(groups.map((g) => ({ count: g.Items.length, eligible: g.BatchEligible })))}`,
    );
    Assert(
        batchGroup!.Items.every((item) => item.ConceptTypeName === 'Term'),
        'Slice 5.4 (598): server clusterer must resolve real ConceptTypeName = Term (never null)',
    );
    Assert(
        !batchGroup!.Items.some((item) => UUIDsEqual(item.RequestID, policyRecorded.ApprovalRequestID)),
        'Slice 5.4 (598): unrelated high-impact Policy proposal MUST NOT be grouped with low-impact billing Terms',
    );

    // 2. Clear all 20 requests in ONE server batch action (persisting EACH MJ: AI Agent Requests row singly!)
    const settleRes = await resolver.CanonBatchSettleReviewRequests(
        {
            RequestIDs: batchGroup!.Items.map((i) => i.RequestID),
            Decision: 'Approved',
            ResponseText: `Batch-20 steward approval ${suffix}`,
        },
        stewardCtx,
    );
    Assert(
        settleRes.Success && settleRes.SucceededCount === SLICE54_BATCH_PROPOSAL_COUNT && settleRes.FailedCount === 0,
        `Slice 5.4 (601/606): CanonBatchSettleReviewRequests must settle all ${SLICE54_BATCH_PROPOSAL_COUNT} requests, got Succeeded=${settleRes.SucceededCount} Failed=${settleRes.FailedCount} Error='${settleRes.ErrorMessage ?? ''}'`,
    );

    for (const item of batchRecords) {
        const prop = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
        Assert(await prop.InnerLoad(CompositeKey.FromID(item.ProposalID)), `Slice 5.4: settled proposal '${item.ProposalID}' must reload`); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        AssertEqual(prop.Status, 'Applied', 'Slice 5.4: every batch-20 settled proposal must be Applied');

        const req = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
        Assert(await req.InnerLoad(CompositeKey.FromID(item.RequestID)), `Slice 5.4: settled request '${item.RequestID}' must reload`); // first-pk-ok: MJ: AI Agent Requests single PK ID
        AssertEqual(req.Status, 'Approved', 'Slice 5.4: every batch-20 settled request must be Approved');
        Assert(UUIDsEqual(req.ResponseByUserID, steward.ID), 'Slice 5.4: every settled request must record ResponseByUserID = steward.ID');
    }
}

async function verifyRealServerFleetViewAndCaseInsensitiveUniqueness(
    ctx: IntegrationCheckContext,
    resolver: CanonStewardResolver,
    fleetReaderCtx: AppContext,
    graphA: MJGraphEntity,
    graphB: MJGraphEntity,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const dcA = await SaveDecisionClassRow(
        ctx,
        { GraphID: graphA.ID, DecisionClass: 'Create Canon Concept:Term', Mode: 'Auto With Audit', ActingUser: steward, InsideClientBoundary: true },
        tracker,
    );
    const dcB = await SaveDecisionClassRow(
        ctx,
        { GraphID: graphB.ID, DecisionClass: 'Create Canon Concept:Term', Mode: 'Auto', ActingUser: steward, InsideClientBoundary: true },
        tracker,
    );
    Assert(dcA.Saved && dcB.Saved, 'D41 Fleet View setup: steward must create decision classes on Graph A and Graph B');

    // Finding 617: case-insensitive duplicate DecisionClass on Graph A MUST be refused on BOTH SQL Server and PostgreSQL!
    const dupRes = await SaveDecisionClassRow(
        ctx,
        { GraphID: graphA.ID, DecisionClass: 'create canon concept:term', Mode: 'Review', ActingUser: steward, InsideClientBoundary: true },
        tracker,
    );
    const dupMsg = dupRes.Entity.LatestResult?.CompleteMessage ?? '';
    Assert(
        !dupRes.Saved && dupMsg.includes('case-insensitive match'),
        `Finding 617: case-insensitive duplicate DecisionClass must be refused, got Saved=${String(dupRes.Saved)} Error='${dupMsg}'`,
    );

    await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

    // Call REAL server BuildCanonFleetView via CanonStewardResolver.CanonFleetView as fleetReader (NO pre-filtering!)
    const fleetRes = await resolver.CanonFleetView(fleetReaderCtx);
    Assert(fleetRes.Success, `Slice 5.4 (600/606): CanonFleetView failed: ${fleetRes.ErrorMessage ?? ''}`);
    Assert(!fleetRes.FleetViewJSON.includes(graphB.Name), 'D41 Fleet: unreadable Graph B name MUST NOT appear in FleetView JSON');
    Assert(!fleetRes.FleetViewJSON.includes('Recurring Subscription Billing Invoice Term'), 'D41 Fleet: raw proposal text MUST NOT appear in FleetView JSON');

    const fleet = JSON.parse(fleetRes.FleetViewJSON) as ParsedServerFleetView;
    Assert(fleet.Graphs.some((g) => UUIDsEqual(g.GraphID, graphA.ID)), 'D41 Fleet: readable Graph A must be included');
    Assert(!fleet.Graphs.some((g) => UUIDsEqual(g.GraphID, graphB.ID)), 'D41 Fleet: unreadable Graph B MUST be excluded by server');
    const rowA = fleet.Rows.find((r) => UUIDsEqual(r.GraphID, graphA.ID) && r.DecisionClass === 'Create Canon Concept:Term');
    Assert(Boolean(rowA), `D41 Fleet (600): expected canonical FormatDecisionClassKey row 'Create Canon Concept:Term' on Graph A (suffix=${suffix})`);
    AssertEqual(rowA!.Mode, 'Auto With Audit', 'D41 Fleet: Graph A row must reflect configured Mode');
    AssertEqual(rowA!.DecisionCount, SLICE54_BATCH_PROPOSAL_COUNT, `D41 Fleet (600): Graph A must count all ${SLICE54_BATCH_PROPOSAL_COUNT} human-settled Term proposals`);
}

async function verifyRealServerD43SoleSourceWarning(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    resolver: CanonStewardResolver,
    stewardCtx: AppContext,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    backupSource: W5P2SharedControlSource,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const soleConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P3 D43 Sole Source Term ${suffix}`,
            Description: 'Approved concept backed only by trustedSource chunk',
            Status: 'Approved',
            Origin: 'Declared',
        },
        tracker,
    );
    const multiConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P3 D43 Multi Source Term ${suffix}`,
            Description: 'Approved concept backed by two independent chunks',
            Status: 'Approved',
            Origin: 'Declared',
        },
        tracker,
    );

    const chunksEntity = ctx.Provider.EntityByName('MJ: Content Item Chunks');
    Assert(Boolean(chunksEntity), 'D43 setup: MJ: Content Item Chunks entity metadata must exist');
    const trustedChunk = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
    Assert(await trustedChunk.InnerLoad(CompositeKey.FromID(trustedSource.ChunkID)), 'D43 setup: trusted chunk must load'); // first-pk-ok: MJ: Content Item Chunks single PK ID

    const linkSourceEdge = async (conceptId: string, chunkId: string): Promise<void> => {
        const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
        edge.NewRecord();
        edge.GraphID = graphA.ID;
        edge.EdgeTypeID = lookups.SourcedFromEdgeTypeID;
        edge.SourceEntityID = lookups.ConceptsEntityID;
        edge.SourceRecordID = conceptId;
        edge.TargetEntityID = chunksEntity!.ID;
        edge.TargetRecordID = chunkId;
        edge.Status = 'Approved';
        edge.Origin = 'Declared';
        Assert(await edge.Save(), `D43 setup: SourcedFrom edge save failed: ${edge.LatestResult?.CompleteMessage ?? ''}`);
        tracker.EdgeIDs.push(edge.ID);
    };

    await linkSourceEdge(soleConcept.ID, trustedSource.ChunkID);
    await linkSourceEdge(multiConcept.ID, trustedSource.ChunkID);
    await linkSourceEdge(multiConcept.ID, backupSource.ChunkID);

    // Check deleting the parent Content Item -> flags soleConcept, skips multiConcept!
    const itemWarnRes = await resolver.CanonCheckDocumentSoleSourceApprovedConcepts('MJ: Content Items', trustedChunk.ContentItemID, stewardCtx);
    Assert(itemWarnRes.Success && itemWarnRes.HasWarnings, `D43 (599): Content Item sole-source check must warn, got Error='${itemWarnRes.ErrorMessage ?? ''}'`);
    const itemWarnings = JSON.parse(itemWarnRes.AffectedConceptsJSON) as ParsedSoleSourceWarning[];
    Assert(itemWarnings.some((w) => UUIDsEqual(w.ConceptID, soleConcept.ID)), 'D43 (599): Content Item check must flag soleConcept');
    Assert(!itemWarnings.some((w) => UUIDsEqual(w.ConceptID, multiConcept.ID)), 'D43 (599): Content Item check must NOT flag multiConcept');

    // Check deleting the parent Content Source -> also expands to items/chunks and flags soleConcept!
    const sourceWarnRes = await resolver.CanonCheckDocumentSoleSourceApprovedConcepts('MJ: Content Sources', trustedSource.ContentSourceID, stewardCtx);
    Assert(sourceWarnRes.Success && sourceWarnRes.HasWarnings, `D43 (599): Content Source sole-source check must warn, got Error='${sourceWarnRes.ErrorMessage ?? ''}'`);
    const sourceWarnings = JSON.parse(sourceWarnRes.AffectedConceptsJSON) as ParsedSoleSourceWarning[];
    Assert(sourceWarnings.some((w) => UUIDsEqual(w.ConceptID, soleConcept.ID)), 'D43 (599): Content Source check must flag soleConcept');
    Assert(!sourceWarnings.some((w) => UUIDsEqual(w.ConceptID, multiConcept.ID)), 'D43 (599): Content Source check must NOT flag multiConcept');

    // Negative control: backupSource is NOT sole source for any Approved concept -> HasWarnings === false
    const backupWarnRes = await resolver.CanonCheckDocumentSoleSourceApprovedConcepts('MJ: Content Sources', backupSource.ContentSourceID, stewardCtx);
    Assert(backupWarnRes.Success && !backupWarnRes.HasWarnings, 'D43 (599): backupSource must return HasWarnings=false when concept has another source');
}
