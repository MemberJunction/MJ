/**
 * @fileoverview Real-database Slice 5.4 integration checks (Findings 598–601, 606, 617,
 * 977, 984, 1041, 1042, 1043, 1045, 1048, 1050) for `'canon-wave5-promotion'` (`IT218`),
 * running on BOTH SQL Server and PostgreSQL through the actual production `CanonStewardResolver`
 * (backed by `@memberjunction/clustering-engine`).
 */

import { CompositeKey, DatabaseProviderBase, type UserInfo } from '@memberjunction/core';
import {
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentRequestEntity,
    type MJContentItemChunkEntity,
    type MJGraphConceptEntity,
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
    if (!(ctx.Provider instanceof DatabaseProviderBase)) {
        throw new Error('W5P3 Slice 5.4 checks require a DatabaseProviderBase integration provider.');
    }
    return {
        userPayload: {
            userRecord: user,
            email: user.Email,
            sessionId: `w5p3-${user.ID}`,
        },
        providers: [
            {
                provider: ctx.Provider,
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

interface ParsedBatchItemResult {
    readonly RequestID: string;
    readonly Succeeded: boolean;
    readonly ErrorMessage: string | null;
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

/** Runs real-server Slice 5.4 checks (batch-20 + negative controls, Fleet View + Graph B leak proof, CI uniqueness, D43). */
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
    const graphBOnlySteward = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'W5P3 GraphBSteward', suffix, tracker);

    await GrantWave5GraphPermission(ctx, graphA.ID, proposer.ID, 'Use', tracker);
    await GrantWave5GraphPermission(ctx, graphB.ID, proposer.ID, 'Use', tracker);
    await GrantWave5GraphPermission(ctx, graphA.ID, steward.ID, 'Approve', tracker);
    await GrantWave5GraphPermission(ctx, graphB.ID, steward.ID, 'Approve', tracker);
    await GrantWave5GraphPermission(ctx, graphA.ID, fleetReader.ID, 'Read', tracker);
    await GrantWave5GraphPermission(ctx, graphB.ID, graphBOnlySteward.ID, 'Approve', tracker);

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
    const proposerCtx = buildResolverContext(ctx, proposer);
    const graphBOnlyCtx = buildResolverContext(ctx, graphBOnlySteward);

    await verifyBatch20AndNegativeControls(
        ctx,
        lookups,
        resolver,
        { steward, stewardCtx, fleetReaderCtx, proposer, proposerCtx, graphBOnlyCtx },
        graphA,
        trustedSource,
        suffix,
        tracker,
    );
    await verifyRealServerFleetViewAndCaseInsensitiveUniqueness(
        ctx,
        lookups,
        resolver,
        { steward, stewardCtx, fleetReaderCtx, proposer },
        graphA,
        graphB,
        trustedSource,
        suffix,
        tracker,
    );
    await verifyRealServerD43SoleSourceWarning(
        ctx,
        lookups,
        resolver,
        stewardCtx,
        graphBOnlyCtx,
        graphA,
        trustedSource,
        backupSource,
        suffix,
        tracker,
    );

    return { GraphA: graphA, Proposer: proposer, Steward: steward, TrustedSource: trustedSource };
}

async function verifyBatch20AndNegativeControls(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    resolver: CanonStewardResolver,
    actors: {
        readonly steward: UserInfo;
        readonly stewardCtx: AppContext;
        readonly fleetReaderCtx: AppContext;
        readonly proposer: UserInfo;
        readonly proposerCtx: AppContext;
        readonly graphBOnlyCtx: AppContext;
    },
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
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
            ProposerUser: actors.proposer,
        });
        Assert(Boolean(recorded.ApprovalRequestID), `Slice 5.4: batch item ${i + 1} must have ApprovalRequestID`);
        batchRecords.push({ ConceptID: concept.ID, ProposalID: recorded.ProposalID, RequestID: recorded.ApprovalRequestID! });
    }

    // Seed 1 unrelated High/Critical Policy proposal on Graph A as clustering & A54 negative control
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
        ProposerUser: actors.proposer,
    });

    // Finding 1045: unreadable-graph caller MUST see 0 items and 0 groups for Graph A!
    const unreadableQueueRes = await resolver.CanonReviewQueueGroups({ GraphID: graphA.ID, ImpactFilter: 'All' }, actors.graphBOnlyCtx);
    Assert(unreadableQueueRes.Success, `Finding 1045: unreadable CanonReviewQueueGroups failed: ${unreadableQueueRes.ErrorMessage ?? ''}`);
    AssertEqual((JSON.parse(unreadableQueueRes.ItemsJSON) as unknown[]).length, 0, 'Finding 1045: caller without Read on Graph A must receive 0 queue items');
    AssertEqual((JSON.parse(unreadableQueueRes.GroupsJSON) as unknown[]).length, 0, 'Finding 1045: caller without Read on Graph A must receive 0 groups');

    // 1. Real server ClusteringEngine grouping via CanonStewardResolver.CanonReviewQueueGroups
    const groupRes = await resolver.CanonReviewQueueGroups({ GraphID: graphA.ID, ImpactFilter: 'All' }, actors.stewardCtx);
    Assert(groupRes.Success && groupRes.IsSuggestionOnly, `Slice 5.4 (598): CanonReviewQueueGroups failed: ${groupRes.ErrorMessage ?? ''}`);
    AssertEqual(groupRes.GroupingBasis, 'wording', 'A53: server must disclose GroupingBasis = wording');
    Assert(groupRes.EffectiveEpsilon > 0 && groupRes.EffectiveMinPoints >= 2, 'A53: server must return effective clustering parameters');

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

    // 2. Finding 1041: negative controls on CanonBatchSettleReviewRequests before legitimate steward settles!
    const sampleTwoIds = [batchRecords[0].RequestID, batchRecords[1].RequestID];
    const readerAttempt = await resolver.CanonBatchSettleReviewRequests({ RequestIDs: sampleTwoIds, Decision: 'Approved' }, actors.fleetReaderCtx);
    Assert(!readerAttempt.Success && readerAttempt.SucceededCount === 0, 'Finding 1041: reader without Approve MUST be refused on batch settle');

    const proposerAttempt = await resolver.CanonBatchSettleReviewRequests({ RequestIDs: sampleTwoIds, Decision: 'Approved' }, actors.proposerCtx);
    Assert(!proposerAttempt.Success && proposerAttempt.SucceededCount === 0, 'Finding 1041: proposer MUST be refused on batch settle');

    const otherGraphApproverAttempt = await resolver.CanonBatchSettleReviewRequests({ RequestIDs: sampleTwoIds, Decision: 'Approved' }, actors.graphBOnlyCtx);
    Assert(!otherGraphApproverAttempt.Success && otherGraphApproverAttempt.SucceededCount === 0, 'Finding 1041: approver of Graph B ONLY MUST be refused settling Graph A requests');

    // 3. Finding 1041 & A54: mixed batch (1 valid Low-impact Term + 1 refused Policy + 1 invalid UUID) -> partial failure!
    const mixedTermConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P3 Mixed Batch Valid Term ${suffix}`,
            Description: 'Single valid low-impact term in mixed batch test',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const mixedTermRecorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graphA.ID,
        ConceptID: mixedTermConcept.ID,
        Title: mixedTermConcept.Name,
        Claim: 'Valid low-impact term for mixed batch partial-failure check.',
        ProblemKey: `w5p3:mixed-valid:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        Sources: [trustedSource.SourceInput],
        ProposerUser: actors.proposer,
    });
    const mixedRes = await resolver.CanonBatchSettleReviewRequests(
        {
            RequestIDs: [mixedTermRecorded.ApprovalRequestID!, policyRecorded.ApprovalRequestID!, 'not-a-valid-uuid'],
            Decision: 'Approved',
        },
        actors.stewardCtx,
    );
    Assert(
        !mixedRes.Success && mixedRes.SucceededCount === 1 && mixedRes.FailedCount === 2,
        `Finding 1041 / A54: mixed batch must settle 1 valid Term and refuse Policy + invalid UUID, got Succeeded=${mixedRes.SucceededCount} Failed=${mixedRes.FailedCount} Error='${mixedRes.ErrorMessage ?? ''}'`,
    );
    const mixedItems = JSON.parse(mixedRes.ResultsJSON) as ParsedBatchItemResult[];
    Assert(
        mixedItems.some((r) => UUIDsEqual(r.RequestID, policyRecorded.ApprovalRequestID) && !r.Succeeded),
        'Finding 1041 / A54: Policy proposal must be refused per-item in mixed batch',
    );
    Assert(
        mixedItems.some((r) => r.RequestID === 'not-a-valid-uuid' && !r.Succeeded && (r.ErrorMessage ?? '').includes('valid UUID')),
        'Finding 1041 / A54: invalid UUID must be refused per-item in mixed batch',
    );

    // 4. Clear all 20 requests in ONE server batch action (persisting EACH MJ: AI Agent Requests row singly!)
    const settleRes = await resolver.CanonBatchSettleReviewRequests(
        {
            RequestIDs: batchGroup!.Items.map((i) => i.RequestID),
            Decision: 'Approved',
            ResponseText: `Batch-20 steward approval ${suffix}`,
        },
        actors.stewardCtx,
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
        Assert(UUIDsEqual(req.ResponseByUserID, actors.steward.ID), 'Slice 5.4: every settled request must record ResponseByUserID = steward.ID');

        // Finding 1048: reload every applied concept and assert Status = Approved and ApprovalMode = Person!
        const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
        Assert(await concept.InnerLoad(CompositeKey.FromID(item.ConceptID)), `Finding 1048: applied concept '${item.ConceptID}' must reload`); // first-pk-ok: MJ: Graph Concepts single PK ID
        AssertEqual(concept.Status, 'Approved', 'Finding 1048: every batch-20 applied concept must be Approved');
        AssertEqual(concept.ApprovalMode, 'Person', 'Finding 1048: every batch-20 applied concept must have ApprovalMode = Person');
    }
}

async function verifyRealServerFleetViewAndCaseInsensitiveUniqueness(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    resolver: CanonStewardResolver,
    actors: {
        readonly steward: UserInfo;
        readonly stewardCtx: AppContext;
        readonly fleetReaderCtx: AppContext;
        readonly proposer: UserInfo;
    },
    graphA: MJGraphEntity,
    graphB: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const dcA = await SaveDecisionClassRow(
        ctx,
        { GraphID: graphA.ID, DecisionClass: 'Create Canon Concept:Term', Mode: 'Auto With Audit', ActingUser: actors.steward, InsideClientBoundary: true },
        tracker,
    );
    const dcB = await SaveDecisionClassRow(
        ctx,
        { GraphID: graphB.ID, DecisionClass: 'Create Canon Concept:Term', Mode: 'Auto', ActingUser: actors.steward, InsideClientBoundary: true },
        tracker,
    );
    Assert(dcA.Saved && dcB.Saved, 'D41 Fleet View setup: steward must create decision classes on Graph A and Graph B');

    // Finding 617: case-insensitive duplicate DecisionClass on Graph A MUST be refused on BOTH SQL Server and PostgreSQL!
    const dupRes = await SaveDecisionClassRow(
        ctx,
        { GraphID: graphA.ID, DecisionClass: 'create canon concept:term', Mode: 'Review', ActingUser: actors.steward, InsideClientBoundary: true },
        tracker,
    );
    const dupMsg = dupRes.Entity.LatestResult?.CompleteMessage ?? '';
    Assert(
        !dupRes.Saved && dupMsg.includes('case-insensitive match'),
        `Finding 617: case-insensitive duplicate DecisionClass must be refused, got Saved=${String(dupRes.Saved)} Error='${dupMsg}'`,
    );

    // Finding 1042: settle a real proposal on Graph B with a distinctive overrule reason so unreadability proof is non-vacuous!
    const secretOverruleToken = `W5P3-SECRET-GRAPHB-OVERRULE-${suffix}`;
    const conceptB = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphB.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P3 Confidential Graph B Term ${suffix}`,
            Description: 'Confidential term on unreadable Graph B',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const recordedB = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graphB.ID,
        ConceptID: conceptB.ID,
        Title: conceptB.Name,
        Claim: 'Confidential Graph B claim for Fleet View isolation check.',
        ProblemKey: `w5p3:graphb-secret:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        Sources: [trustedSource.SourceInput],
        ProposerUser: actors.proposer,
    });
    const settleB = await resolver.CanonBatchSettleReviewRequests(
        {
            RequestIDs: [recordedB.ApprovalRequestID!],
            Decision: 'Rejected',
            ResponseText: secretOverruleToken,
        },
        actors.stewardCtx,
    );
    Assert(settleB.Success && settleB.SucceededCount === 1, `Finding 1042 setup: Graph B settlement failed: ${settleB.ErrorMessage ?? ''}`);

    // Finding 1043: seed an auto-promoted ('Approved by Policy') row on Graph A and verify Fleet View excludes it from human DecisionCount!
    const autoProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    autoProp.NewRecord();
    autoProp.PrimaryScopeEntityID = lookups.GraphsEntityID;
    autoProp.PrimaryScopeRecordID = graphA.ID;
    autoProp.ProposalType = 'Create Canon Concept';
    autoProp.Title = `W5P3 Auto Promoted Control ${suffix}`;
    autoProp.Claim = 'Auto promoted row must not count as human settled';
    autoProp.Rationale = 'Policy auto promotion control';
    autoProp.ProposedPayload = JSON.stringify({ conceptType: 'Term' });
    autoProp.ImpactLevel = 'Low';
    autoProp.Status = 'Applied';
    autoProp.PromotionRoute = 'Approved by Policy';
    autoProp.AIReviewerDecision = 'Approve';
    Assert(await autoProp.Save(), `Finding 1043 setup: auto-promoted control save failed: ${autoProp.LatestResult?.CompleteMessage ?? ''}`);
    tracker.ProposalIDs.push(autoProp.ID);

    await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

    // Call REAL server BuildCanonFleetView via CanonStewardResolver.CanonFleetView as fleetReader (can read A, NOT B!)
    const fleetRes = await resolver.CanonFleetView(actors.fleetReaderCtx);
    Assert(fleetRes.Success, `Slice 5.4 (600/606): CanonFleetView failed: ${fleetRes.ErrorMessage ?? ''}`);
    Assert(!fleetRes.FleetViewJSON.includes(graphB.Name), 'D41 Fleet (1042): unreadable Graph B name MUST NOT appear in FleetView JSON');
    Assert(!fleetRes.FleetViewJSON.includes(secretOverruleToken), 'D41 Fleet (1042): Graph B overrule text MUST NOT appear in FleetView JSON');
    Assert(!fleetRes.FleetViewJSON.includes('Recurring Subscription Billing Invoice Term'), 'D41 Fleet: raw proposal text MUST NOT appear in FleetView JSON');

    const fleet = JSON.parse(fleetRes.FleetViewJSON) as ParsedServerFleetView;
    Assert(fleet.Graphs.some((g) => UUIDsEqual(g.GraphID, graphA.ID)), 'D41 Fleet: readable Graph A must be included');
    Assert(!fleet.Graphs.some((g) => UUIDsEqual(g.GraphID, graphB.ID)), 'D41 Fleet (1042): unreadable Graph B MUST be excluded by server');
    Assert(!fleet.Rows.some((r) => UUIDsEqual(r.GraphID, graphB.ID)), 'D41 Fleet (1042): no FleetView row may carry unreadable Graph B ID');

    // Graph A has 20 batch-settled + 1 mixed-batch valid Term = 21 human-settled Term proposals (auto-promoted control EXCLUDED!)
    const rowA = fleet.Rows.find((r) => UUIDsEqual(r.GraphID, graphA.ID) && r.DecisionClass === 'Create Canon Concept:Term');
    Assert(Boolean(rowA), `D41 Fleet (600): expected canonical FormatDecisionClassKey row 'Create Canon Concept:Term' on Graph A`);
    AssertEqual(rowA!.Mode, 'Auto With Audit', 'D41 Fleet: Graph A row must reflect configured Mode');
    AssertEqual(rowA!.DecisionCount, SLICE54_BATCH_PROPOSAL_COUNT + 1, 'D41 Fleet (600/1043): Graph A must count exactly 21 human-settled proposals (auto-promoted control excluded)');

    // Finding 1042 positive control: steward (who CAN read B) DOES see Graph B with its 1 rejected human-settled proposal!
    const stewardFleetRes = await resolver.CanonFleetView(actors.stewardCtx);
    Assert(stewardFleetRes.Success, `Finding 1042: steward CanonFleetView failed: ${stewardFleetRes.ErrorMessage ?? ''}`);
    const stewardFleet = JSON.parse(stewardFleetRes.FleetViewJSON) as ParsedServerFleetView;
    Assert(stewardFleet.Graphs.some((g) => UUIDsEqual(g.GraphID, graphB.ID)), 'Finding 1042: steward must see readable Graph B in FleetView');
    const rowB = stewardFleet.Rows.find((r) => UUIDsEqual(r.GraphID, graphB.ID) && r.DecisionClass === 'Create Canon Concept:Term');
    Assert(Boolean(rowB) && rowB!.DecisionCount === 1, `Finding 1042: steward must see Graph B's 1 rejected proposal in 'Create Canon Concept:Term'`);
}

async function verifyRealServerD43SoleSourceWarning(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    resolver: CanonStewardResolver,
    stewardCtx: AppContext,
    unreadableGraphCtx: AppContext,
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

    // Finding 1045 / 984: caller who CANNOT read Graph A gets 0 concept names leaked + UnreadableAffectedConceptCount >= 1!
    const unreadableWarnRes = await resolver.CanonCheckDocumentSoleSourceApprovedConcepts('MJ: Content Items', trustedChunk.ContentItemID, unreadableGraphCtx);
    Assert(unreadableWarnRes.Success && unreadableWarnRes.HasWarnings, 'Finding 1045 / 984: unreadable-graph D43 check must report HasWarnings=true via count');
    Assert(!unreadableWarnRes.AffectedConceptsJSON.includes(soleConcept.Name), 'Finding 1045: unreadable-graph D43 check MUST NOT leak concept names');
    AssertEqual((JSON.parse(unreadableWarnRes.AffectedConceptsJSON) as unknown[]).length, 0, 'Finding 1045: unreadable-graph D43 check must return 0 visible concepts');
    Assert(unreadableWarnRes.UnreadableAffectedConceptCount >= 1, `Finding 984 / 1045: expected UnreadableAffectedConceptCount >= 1, got ${unreadableWarnRes.UnreadableAffectedConceptCount}`);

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
