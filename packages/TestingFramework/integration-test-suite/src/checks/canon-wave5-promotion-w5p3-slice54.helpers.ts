/**
 * @fileoverview Real-database Slice 5.4 integration checks (Findings 598–601, 606, 617,
 * 977, 984, 1041–1043, 1045, 1048, 1050, 1111–1114, 1118) for `'canon-wave5-promotion'` (`IT218`),
 * running on BOTH SQL Server and PostgreSQL through the actual production `CanonStewardResolver`
 * (backed by `@memberjunction/clustering-engine`).
 */

import { CompositeKey, DatabaseProviderBase, RunInEntityTransaction, ServerOperationScopeManager, type UserInfo } from '@memberjunction/core';
import {
    ApplyAutomaticProposalPromotion,
    BuildBlindReviewHoldoutJSON,
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
    GraphEngine,
    InsertBlindReviewInTx,
    PROPOSAL_LEDGER_ENTITY,
    ProcessExpiredProvisionalProposals,
    RedactUnsettledBlindReviewBrief,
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

interface BatchRecordRef {
    readonly ConceptID: string;
    readonly ProposalID: string;
    readonly RequestID: string;
}

interface Slice54Actors {
    readonly steward: UserInfo;
    readonly stewardCtx: AppContext;
    readonly fleetReaderCtx: AppContext;
    readonly proposer: UserInfo;
    readonly proposerCtx: AppContext;
    readonly graphBOnlyCtx: AppContext;
}

/** Runs real-server Slice 5.4 checks (batch-20 + negative controls + A54, Fleet View + Graph B leak proof, CI uniqueness, D43). */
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

    // Finding 1113: grant proposer Approve on Graph A so self-approval refusal is strictly due to proposer rule, not missing Approve!
    await GrantWave5GraphPermission(ctx, graphA.ID, proposer.ID, 'Approve', tracker);
    await GrantWave5GraphPermission(ctx, graphB.ID, proposer.ID, 'Use', tracker);
    await GrantWave5GraphPermission(ctx, graphA.ID, steward.ID, 'Approve', tracker);
    await GrantWave5GraphPermission(ctx, graphB.ID, steward.ID, 'Approve', tracker);
    await GrantWave5GraphPermission(ctx, graphA.ID, fleetReader.ID, 'Read', tracker);
    await GrantWave5GraphPermission(ctx, graphB.ID, graphBOnlySteward.ID, 'Approve', tracker);
    await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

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
    const actors: Slice54Actors = {
        steward,
        stewardCtx: buildResolverContext(ctx, steward),
        fleetReaderCtx: buildResolverContext(ctx, fleetReader),
        proposer,
        proposerCtx: buildResolverContext(ctx, proposer),
        graphBOnlyCtx: buildResolverContext(ctx, graphBOnlySteward),
    };

    const batchRecords = await seedBatch20Proposals(ctx, lookups, actors.proposer, graphA, trustedSource, suffix, tracker);
    const batchGroup = await verifyQueueIsolationAndServerClustering(
        ctx,
        lookups,
        resolver,
        actors,
        graphA,
        trustedSource,
        suffix,
        tracker,
    );
    await verifyBatchCallerControlsAndA54Refusals(
        ctx,
        lookups,
        resolver,
        actors,
        graphA,
        trustedSource,
        batchRecords,
        suffix,
        tracker,
    );
    await verifyBatch20OneActionSettlementAndReload(ctx, resolver, actors, batchGroup, batchRecords, suffix);
    await verifyRealServerFleetViewAndCaseInsensitiveUniqueness(
        ctx,
        lookups,
        resolver,
        actors,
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
        actors.stewardCtx,
        actors.graphBOnlyCtx,
        graphA,
        trustedSource,
        backupSource,
        suffix,
        tracker,
    );
    await verifyFinding773BlindCaseWithholdingAndReveal(ctx, lookups, resolver, actors, graphA, trustedSource, suffix, tracker);
    await verifyFinding841ProvisionalExtensionCapAndGroupSettle(ctx, lookups, resolver, actors, graphA, trustedSource, suffix, tracker);

    return { GraphA: graphA, Proposer: proposer, Steward: steward, TrustedSource: trustedSource };
}

async function seedBatch20Proposals(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    proposer: UserInfo,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<BatchRecordRef[]> {
    const batchRecords: BatchRecordRef[] = [];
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
    return batchRecords;
}

async function verifyQueueIsolationAndServerClustering(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    resolver: CanonStewardResolver,
    actors: Slice54Actors,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<ParsedServerGroup> {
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

    // Real server ClusteringEngine grouping via CanonStewardResolver.CanonReviewQueueGroups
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
        'Slice 5.4 (598): unrelated Policy proposal MUST NOT be grouped with low-impact billing Terms',
    );
    return batchGroup!;
}

async function stampProposalServerFields(
    ctx: IntegrationCheckContext,
    proposalId: string,
    operationKey: string,
    mutate: (proposal: MJAIAgentLearningCycleProposalEntity) => void,
): Promise<void> {
    await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey,
            source: 'ServerEngine',
            allowedEntities: [PROPOSAL_LEDGER_ENTITY],
            userId: ctx.User.ID,
            targetRecordId: proposalId,
        },
        async () => {
            const prop = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
            Assert(await prop.InnerLoad(CompositeKey.FromID(proposalId)), `Slice 5.4 setup: proposal '${proposalId}' must load`); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
            mutate(prop);
            Assert(await prop.Save(), `Slice 5.4 setup: proposal stamp failed: ${prop.LatestResult?.CompleteMessage ?? ''}`);
        },
    );
}

async function assertRequestStillOpen(ctx: IntegrationCheckContext, requestId: string, label: string): Promise<void> {
    const req = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
    Assert(await req.InnerLoad(CompositeKey.FromID(requestId)), `${label}: request '${requestId}' must reload`); // first-pk-ok: MJ: AI Agent Requests single PK ID
    AssertEqual(req.Status, 'Requested', `${label}: refused request must remain Status='Requested'`);
}

async function verifyBatchCallerControlsAndA54Refusals(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    resolver: CanonStewardResolver,
    actors: Slice54Actors,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    batchRecords: readonly BatchRecordRef[],
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    // Findings 1041, 1113 & 1114: assert BOTH failure AND exact refusal reason on all 3 caller negative controls!
    const sampleTwoIds = [batchRecords[0].RequestID, batchRecords[1].RequestID];

    const readerAttempt = await resolver.CanonBatchSettleReviewRequests({ RequestIDs: sampleTwoIds, Decision: 'Approved' }, actors.fleetReaderCtx);
    Assert(
        !readerAttempt.Success && readerAttempt.SucceededCount === 0 && /Approve permission|not authorized|cannot be loaded|permission/i.test(readerAttempt.ErrorMessage ?? ''),
        `Findings 1041/1114: reader without Approve must be refused with authorization reason, got '${readerAttempt.ErrorMessage ?? ''}'`,
    );

    // Finding 1113: proposer HOLDS Approve on Graph A, so refusal MUST be specifically the self-approval rule!
    const proposerAttempt = await resolver.CanonBatchSettleReviewRequests({ RequestIDs: sampleTwoIds, Decision: 'Approved' }, actors.proposerCtx);
    Assert(
        !proposerAttempt.Success && proposerAttempt.SucceededCount === 0 && (proposerAttempt.ErrorMessage ?? '').includes('cannot be settled by the user who proposed it'),
        `Finding 1113: proposer holding Approve must be refused specifically for self-approval, got '${proposerAttempt.ErrorMessage ?? ''}'`,
    );

    const otherGraphAttempt = await resolver.CanonBatchSettleReviewRequests({ RequestIDs: sampleTwoIds, Decision: 'Approved' }, actors.graphBOnlyCtx);
    Assert(
        !otherGraphAttempt.Success && otherGraphAttempt.SucceededCount === 0 && /Approve permission|not authorized|readable Canon proposal|cannot be loaded|permission/i.test(otherGraphAttempt.ErrorMessage ?? ''),
        `Findings 1041/1114: Graph B-only approver must be refused on Graph A with scope/auth reason, got '${otherGraphAttempt.ErrorMessage ?? ''}'`,
    );

    // Finding 1114 (A54): prove EVERY A54 per-item refusal category on a real DB (1 valid Low Term + 1 non-Low Term + 1 Low D32 Policy + 1 Low Blind Term + 1 invalid UUID)!
    const seedControlProposal = async (conceptTypeId: string, name: string, key: string): Promise<{ ProposalID: string; RequestID: string }> => {
        const c = await CreateWave5Concept(ctx, lookups, { GraphID: graphA.ID, ConceptTypeID: conceptTypeId, Name: name, Description: name, Status: 'Proposed', Origin: 'Declared' }, tracker);
        const rec = await RecordConceptProposalWithRequest(ctx, {
            GraphID: graphA.ID,
            ConceptID: c.ID,
            Title: c.Name,
            Claim: `${name} claim`,
            ProblemKey: `${key}:${suffix}`,
            ProposingModelID: lookups.ModelAID,
            Sources: [trustedSource.SourceInput],
            ProposerUser: actors.proposer,
        });
        return { ProposalID: rec.ProposalID, RequestID: rec.ApprovalRequestID! };
    };

    const validLowTerm = await seedControlProposal(lookups.TermConceptTypeID, `W5P3 A54 Valid Low Term ${suffix}`, 'w5p3:a54-valid');
    const highImpactTerm = await seedControlProposal(lookups.TermConceptTypeID, `W5P3 A54 High Impact Term ${suffix}`, 'w5p3:a54-high');
    const lowD32Policy = await seedControlProposal(lookups.PolicyConceptTypeID, `W5P3 A54 Low D32 Policy ${suffix}`, 'w5p3:a54-d32');
    const blindLowTerm = await seedControlProposal(lookups.TermConceptTypeID, `W5P3 A54 Blind Low Term ${suffix}`, 'w5p3:a54-blind');

    await stampProposalServerFields(ctx, highImpactTerm.ProposalID, GRAPH_PROPOSAL_SCORE_STAMP_OPERATION, (p) => { p.ImpactLevel = 'High'; });
    await stampProposalServerFields(ctx, lowD32Policy.ProposalID, GRAPH_PROPOSAL_SCORE_STAMP_OPERATION, (p) => { p.ImpactLevel = 'Low'; });
    await stampProposalServerFields(ctx, blindLowTerm.ProposalID, GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION, (p) => {
        p.ReviewBrief = JSON.stringify({ IsRecommendationHidden: true });
    });

    const mixedRes = await resolver.CanonBatchSettleReviewRequests(
        {
            RequestIDs: [validLowTerm.RequestID, highImpactTerm.RequestID, lowD32Policy.RequestID, blindLowTerm.RequestID, 'not-a-valid-uuid'],
            Decision: 'Approved',
        },
        actors.stewardCtx,
    );
    Assert(
        !mixedRes.Success && mixedRes.SucceededCount === 1 && mixedRes.FailedCount === 4,
        `Finding 1114 / A54: expected Succeeded=1 Failed=4, got Succeeded=${mixedRes.SucceededCount} Failed=${mixedRes.FailedCount} Error='${mixedRes.ErrorMessage ?? ''}'`,
    );
    const mixedItems = JSON.parse(mixedRes.ResultsJSON) as ParsedBatchItemResult[];
    const findItem = (id: string): ParsedBatchItemResult | undefined =>
        mixedItems.find((r) => (id === 'not-a-valid-uuid' ? r.RequestID === id : UUIDsEqual(r.RequestID, id)));

    Assert(findItem(validLowTerm.RequestID)?.Succeeded === true, 'Finding 1114: valid Low Term must succeed in mixed batch');
    Assert((findItem(highImpactTerm.RequestID)?.ErrorMessage ?? '').includes('only Low-impact'), `Finding 1114: non-Low refusal reason mismatch: '${findItem(highImpactTerm.RequestID)?.ErrorMessage ?? ''}'`);
    Assert((findItem(lowD32Policy.RequestID)?.ErrorMessage ?? '').includes('D32 hard-floor'), `Finding 1114: D32 hard-floor refusal reason mismatch: '${findItem(lowD32Policy.RequestID)?.ErrorMessage ?? ''}'`);
    Assert((findItem(blindLowTerm.RequestID)?.ErrorMessage ?? '').includes('blind calibration sample'), `Finding 1114: blind-sample refusal reason mismatch: '${findItem(blindLowTerm.RequestID)?.ErrorMessage ?? ''}'`);
    Assert((findItem('not-a-valid-uuid')?.ErrorMessage ?? '').includes('valid UUID'), `Finding 1114: invalid UUID refusal reason mismatch: '${findItem('not-a-valid-uuid')?.ErrorMessage ?? ''}'`);

    await assertRequestStillOpen(ctx, highImpactTerm.RequestID, 'Finding 1114 non-Low');
    await assertRequestStillOpen(ctx, lowD32Policy.RequestID, 'Finding 1114 D32 hard-floor');
    await assertRequestStillOpen(ctx, blindLowTerm.RequestID, 'Finding 1114 blind sample');
}

async function verifyBatch20OneActionSettlementAndReload(
    ctx: IntegrationCheckContext,
    resolver: CanonStewardResolver,
    actors: Slice54Actors,
    batchGroup: ParsedServerGroup,
    batchRecords: readonly BatchRecordRef[],
    suffix: string,
): Promise<void> {
    const settleRes = await resolver.CanonBatchSettleReviewRequests(
        {
            RequestIDs: batchGroup.Items.map((i) => i.RequestID),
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
    actors: Slice54Actors,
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
    const dcExtA = await SaveDecisionClassRow(
        ctx,
        { GraphID: graphA.ID, DecisionClass: 'Graph:ExternalAudience', Mode: 'Auto With Audit', ActingUser: actors.steward, InsideClientBoundary: true },
        tracker,
    );
    const dcB = await SaveDecisionClassRow(
        ctx,
        { GraphID: graphB.ID, DecisionClass: 'Create Canon Concept:Term', Mode: 'Auto', ActingUser: actors.steward, InsideClientBoundary: true },
        tracker,
    );
    Assert(dcA.Saved && dcExtA.Saved && dcB.Saved, 'D41 Fleet View setup: steward must create decision classes on Graph A and Graph B');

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

    // Finding 1112: give Graph B a visible AI recommendation, settle with ItemOverruleReasonsJSON,
    // verify HumanOverruleReason holds secretOverruleToken in DB, then prove it is absent from Fleet View!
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
    await stampProposalServerFields(ctx, recordedB.ProposalID, GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION, (p) => {
        p.AIReviewerModelID = lookups.ModelBID;
        p.AIReviewerDecision = 'Approve';
        p.AIReviewerRationale = 'Visible AI recommendation for Graph B isolation check';
        p.AIReviewerConfidence = 0.88;
        p.AIReviewedAt = new Date();
        p.ReviewBrief = JSON.stringify({
            IsRecommendationHidden: false,
            Recommendation: { Decision: 'Approve', Rationale: 'Visible AI recommendation', Confidence: 0.88 },
        });
    });
    const settleB = await resolver.CanonBatchSettleReviewRequests(
        {
            RequestIDs: [recordedB.ApprovalRequestID!],
            Decision: 'Rejected',
            ItemOverruleReasonsJSON: JSON.stringify({ [recordedB.ApprovalRequestID!]: secretOverruleToken }),
        },
        actors.stewardCtx,
    );
    Assert(settleB.Success && settleB.SucceededCount === 1, `Finding 1112 setup: Graph B settlement failed: ${settleB.ErrorMessage ?? ''}`);

    const reloadedB = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(await reloadedB.InnerLoad(CompositeKey.FromID(recordedB.ProposalID)), 'Finding 1112: Graph B proposal must reload'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    AssertEqual(reloadedB.HumanOverruleReason, secretOverruleToken, 'Finding 1112: HumanOverruleReason must persist the secret overrule token in DB');

    // Finding 1043 & 1111: create a real auto-promoted ('Approved by Policy') row on Graph A via
    // ApplyAutomaticProposalPromotion (Graph A has Mode='Auto With Audit' for Create Canon Concept:Term)
    // and assert Fleet View excludes it from human DecisionCount!
    const autoConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P3 Auto Promoted Control Term ${suffix}`,
            Description: 'Auto-promoted control term excluded from human DecisionCount',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const autoRecorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graphA.ID,
        ConceptID: autoConcept.ID,
        Title: autoConcept.Name,
        Claim: 'Auto-promoted control term claim for Finding 1043.',
        ProblemKey: `w5p3:auto-control:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        Sources: [trustedSource.SourceInput],
        ProposerUser: actors.proposer,
    });
    await stampProposalServerFields(ctx, autoRecorded.ProposalID, GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION, (p) => {
        p.AIReviewerModelID = lookups.ModelBID;
        p.AIReviewerDecision = 'Approve';
        p.AIReviewerRationale = 'Auto-promotion control approval';
        p.AIReviewerConfidence = 0.96;
        p.AIReviewedAt = new Date();
        p.ReviewBrief = JSON.stringify({ IsRecommendationHidden: false });
    });
    const autoProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(await autoProp.InnerLoad(CompositeKey.FromID(autoRecorded.ProposalID)), 'Finding 1043 setup: auto-control proposal must load'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    const autoPromoRes = await ApplyAutomaticProposalPromotion({ Proposal: autoProp }, ctx.User, ctx.Provider);
    Assert(
        autoPromoRes.Promoted,
        `Finding 1043 setup: expected auto-promotion on Graph A 'Auto With Audit' Term class, got reasons: ${autoPromoRes.Route.Reasons.join('; ')}`,
    );

    await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

    // Call REAL server BuildCanonFleetView via CanonStewardResolver.CanonFleetView as fleetReader (can read A, NOT B!)
    const fleetRes = await resolver.CanonFleetView(actors.fleetReaderCtx);
    Assert(fleetRes.Success, `Slice 5.4 (600/606): CanonFleetView failed: ${fleetRes.ErrorMessage ?? ''}`);
    Assert(!fleetRes.FleetViewJSON.includes(graphB.Name), 'D41 Fleet (1042): unreadable Graph B name MUST NOT appear in FleetView JSON');
    Assert(!fleetRes.FleetViewJSON.includes(secretOverruleToken), 'D41 Fleet (1112): persisted Graph B HumanOverruleReason token MUST NOT appear for unreadable reader');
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

    // Finding 1042 positive control: steward (who CAN read B) DOES see Graph B with its 1 rejected proposal, still counts-only (no raw token)!
    const stewardFleetRes = await resolver.CanonFleetView(actors.stewardCtx);
    Assert(stewardFleetRes.Success, `Finding 1042: steward CanonFleetView failed: ${stewardFleetRes.ErrorMessage ?? ''}`);
    Assert(!stewardFleetRes.FleetViewJSON.includes(secretOverruleToken), 'D41 Fleet (1112): counts-only Fleet View must never leak raw HumanOverruleReason text even to readable stewards');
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

/**
 * Finding 773 real-DB check: proves `CaseFor` and `CaseAgainst` are ABSENT from the
 * `CanonReviewQueueGroups` payload for an unsettled blind-sample item and PRESENT on the
 * persisted proposal `ReviewBrief` immediately after steward settlement.
 */
async function verifyFinding773BlindCaseWithholdingAndReveal(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    resolver: CanonStewardResolver,
    actors: Slice54Actors,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const blindConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P3 Finding 773 Blind Term ${suffix}`,
            Description: 'Blind-sample CaseFor/CaseAgainst withholding test concept',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const blindRecorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graphA.ID,
        ConceptID: blindConcept.ID,
        Title: blindConcept.Name,
        Claim: 'Finding 773 blind-sample withholding claim.',
        ProblemKey: `w5p3:f773-blind:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        Sources: [trustedSource.SourceInput],
        ProposerUser: actors.proposer,
    });
    const secretCaseFor = `F773-SECRET-CASE-FOR-${suffix}`;
    const secretCaseAgainst = `F773-SECRET-CASE-AGAINST-${suffix}`;
    const fullBriefJson = JSON.stringify({
        WhatIsProposed: { Title: blindConcept.Name, Claim: 'Finding 773 blind-sample withholding claim.' },
        CaseFor: [secretCaseFor],
        CaseAgainst: [secretCaseAgainst],
        IsRecommendationHidden: true,
        Recommendation: { Decision: 'Approve', Rationale: 'F773 blind rationale', Confidence: 0.91 },
        DisplayedRecommendation: null,
    });

    await RunInEntityTransaction(ctx.Provider as DatabaseProviderBase, async () => {
        await InsertBlindReviewInTx({
            ProposalID: blindRecorded.ProposalID,
            AIReviewerDecision: 'Approve',
            AIReviewerRationale: 'F773 blind rationale',
            AIReviewerConfidence: 0.91,
            RecommendationJSON: BuildBlindReviewHoldoutJSON(
                { Decision: 'Approve', Rationale: 'F773 blind rationale', Confidence: 0.91 },
                [secretCaseFor],
                [secretCaseAgainst],
            ),
            ContextUser: ctx.User,
            Provider: ctx.Provider,
        });
        await stampProposalServerFields(ctx, blindRecorded.ProposalID, GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION, (p) => {
            p.AIReviewerModelID = lookups.ModelBID;
            p.AIReviewerDecision = null;
            p.AIReviewerRationale = null;
            p.AIReviewerConfidence = null;
            p.AIReviewedAt = new Date();
            p.ReviewBrief = RedactUnsettledBlindReviewBrief(fullBriefJson);
            p.AIReviewState = 'Completed';
        });
    });

    // Before settlement: queue payload MUST omit CaseFor and CaseAgainst completely
    const queueBefore = await resolver.CanonReviewQueueGroups({ GraphID: graphA.ID, ImpactFilter: 'All' }, actors.stewardCtx);
    Assert(queueBefore.Success, `Finding 773: CanonReviewQueueGroups failed: ${queueBefore.ErrorMessage ?? ''}`);
    Assert(!queueBefore.ItemsJSON.includes(secretCaseFor), 'Finding 773: secret CaseFor MUST NOT appear in queue payload before settlement');
    Assert(!queueBefore.ItemsJSON.includes(secretCaseAgainst), 'Finding 773: secret CaseAgainst MUST NOT appear in queue payload before settlement');
    const queueItems = JSON.parse(queueBefore.ItemsJSON) as Array<{ RequestID: string; IsBlindSample: boolean; ReviewBrief: string | null }>;
    const blindQueueItem = queueItems.find((i) => UUIDsEqual(i.RequestID, blindRecorded.ApprovalRequestID!));
    Assert(Boolean(blindQueueItem) && blindQueueItem!.IsBlindSample === true, 'Finding 773: blind item must appear in queue as IsBlindSample=true');
    const parsedBefore = JSON.parse(blindQueueItem!.ReviewBrief ?? '{}') as Record<string, unknown>;
    Assert(!('CaseFor' in parsedBefore), 'Finding 773: CaseFor key must be absent from unsettled blind queue ReviewBrief');
    Assert(!('CaseAgainst' in parsedBefore), 'Finding 773: CaseAgainst key must be absent from unsettled blind queue ReviewBrief');

    // Settle blind item -> CaseFor, CaseAgainst, and Recommendation are revealed on persisted proposal
    const settledBlind = await resolver.CanonBatchSettleReviewRequests(
        { RequestIDs: [blindRecorded.ApprovalRequestID!], Decision: 'Approved' },
        actors.stewardCtx,
    );
    Assert(settledBlind.Success && settledBlind.SucceededCount === 1, `Finding 773: blind settlement failed: ${settledBlind.ErrorMessage ?? ''}`);

    const reloadedBlind = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(await reloadedBlind.InnerLoad(CompositeKey.FromID(blindRecorded.ProposalID)), 'Finding 773: settled blind proposal must reload'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    const parsedAfter = JSON.parse(reloadedBlind.ReviewBrief ?? '{}') as { CaseFor?: string[]; CaseAgainst?: string[]; Recommendation?: { Decision?: string } };
    AssertEqual(parsedAfter.CaseFor?.[0], secretCaseFor, 'Finding 773: CaseFor must be present after settlement');
    AssertEqual(parsedAfter.CaseAgainst?.[0], secretCaseAgainst, 'Finding 773: CaseAgainst must be present after settlement');
    AssertEqual(parsedAfter.Recommendation?.Decision, 'Approve', 'Finding 773: Recommendation must be revealed after settlement');
}

/**
 * Finding 841 real-DB check (amending A54): proves at most 2 extensions per Provisional item
 * (`canon.provisional.maxExtensions` = 2 counted from stored rows), group settlement MAY extend
 * Provisional items with per-item cap enforcement, and Approve still ratifies at-cap items.
 */
async function verifyFinding841ProvisionalExtensionCapAndGroupSettle(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    resolver: CanonStewardResolver,
    actors: Slice54Actors,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const createProvisionalConcept = async (label: string): Promise<MJGraphConceptEntity> => {
        const c = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `W5P3 F841 ${label} ${suffix}`,
                Description: `Finding 841 provisional cap test (${label})`,
                Status: 'Proposed',
                Origin: 'Declared',
            },
            tracker,
        );
        const rec = await RecordConceptProposalWithRequest(ctx, {
            GraphID: graphA.ID,
            ConceptID: c.ID,
            Title: c.Name,
            Claim: `Initial provisional claim for ${label}`,
            ProblemKey: `w5p3:f841-${label}:${suffix}`,
            ProposingModelID: lookups.ModelAID,
            Sources: [trustedSource.SourceInput],
            ProposerUser: actors.proposer,
        });
        const provSettle = await resolver.CanonBatchSettleReviewRequests(
            { RequestIDs: [rec.ApprovalRequestID!], Decision: 'Provisional' },
            actors.stewardCtx,
        );
        Assert(provSettle.Success && provSettle.SucceededCount === 1, `Finding 841 setup (${label}): initial Provisional settlement failed: ${provSettle.ErrorMessage ?? ''}`);
        return c;
    };

    const conceptAtCap = await createProvisionalConcept('AtCap');
    const conceptUnderCap = await createProvisionalConcept('UnderCap');
    const futureExpiryNow = new Date(Date.now() + 60 * 86_400_000);

    // Raise 1st expiry ratification requests for both concepts
    const scan1 = await ProcessExpiredProvisionalProposals(graphA.ID, ctx.User, ctx.Provider, { Now: futureExpiryNow });
    Assert(scan1.RaisedProposalIDs.length >= 2, `Finding 841: expected >=2 expiry ratifications raised, got ${scan1.RaisedProposalIDs.length}`);

    const findRaisedRequestForConcept = async (proposalIds: readonly string[], conceptId: string): Promise<string> => {
        for (const pid of proposalIds) {
            const p = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
            if ((await p.InnerLoad(CompositeKey.FromID(pid))) && UUIDsEqual(p.AppliedGraphConceptID, conceptId) && p.ApprovalRequestID) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
                return p.ApprovalRequestID;
            }
        }
        throw new Error(`Finding 841: could not locate raised ratification request for concept '${conceptId}'`);
    };

    const reqAtCap1 = await findRaisedRequestForConcept(scan1.RaisedProposalIDs, conceptAtCap.ID);
    const reqUnderCap1 = await findRaisedRequestForConcept(scan1.RaisedProposalIDs, conceptUnderCap.ID);

    // Extension #1 on conceptAtCap -> succeeds (1/2)
    const ext1 = await resolver.CanonBatchSettleReviewRequests(
        { RequestIDs: [reqAtCap1], Decision: 'Provisional', ExtensionReason: 'Finding 841 extension 1 of 2' },
        actors.stewardCtx,
    );
    Assert(ext1.Success && ext1.SucceededCount === 1, `Finding 841: extension 1/2 must succeed: ${ext1.ErrorMessage ?? ''}`);

    // Raise 2nd expiry ratification for conceptAtCap & extend -> succeeds (2/2)
    const scan2 = await ProcessExpiredProvisionalProposals(graphA.ID, ctx.User, ctx.Provider, { Now: futureExpiryNow });
    const reqAtCap2 = await findRaisedRequestForConcept(scan2.RaisedProposalIDs, conceptAtCap.ID);
    const ext2 = await resolver.CanonBatchSettleReviewRequests(
        { RequestIDs: [reqAtCap2], Decision: 'Provisional', ExtensionReason: 'Finding 841 extension 2 of 2' },
        actors.stewardCtx,
    );
    Assert(ext2.Success && ext2.SucceededCount === 1, `Finding 841: extension 2/2 must succeed: ${ext2.ErrorMessage ?? ''}`);

    // Raise 3rd expiry ratification for conceptAtCap (now 2/2 = AT CAP!) and submit WITH reqUnderCap1 (0/2 = UNDER CAP) in ONE group settlement!
    const scan3 = await ProcessExpiredProvisionalProposals(graphA.ID, ctx.User, ctx.Provider, { Now: futureExpiryNow });
    const reqAtCap3 = await findRaisedRequestForConcept(scan3.RaisedProposalIDs, conceptAtCap.ID);

    const groupExt = await resolver.CanonBatchSettleReviewRequests(
        {
            RequestIDs: [reqAtCap3, reqUnderCap1],
            Decision: 'Provisional',
            ExtensionReason: 'Finding 841 group extension test',
        },
        actors.stewardCtx,
    );
    Assert(
        !groupExt.Success && groupExt.SucceededCount === 1 && groupExt.FailedCount === 1,
        `Finding 841: group Provisional extension expected Succeeded=1 Failed=1, got Succeeded=${groupExt.SucceededCount} Failed=${groupExt.FailedCount} Error='${groupExt.ErrorMessage ?? ''}'`,
    );
    const groupItems = JSON.parse(groupExt.ResultsJSON) as ParsedBatchItemResult[];
    const underRes = groupItems.find((r) => UUIDsEqual(r.RequestID, reqUnderCap1));
    const atCapRes = groupItems.find((r) => UUIDsEqual(r.RequestID, reqAtCap3));
    Assert(underRes?.Succeeded === true, 'Finding 841: under-cap Provisional item MUST succeed in group extension (amending A54)');
    Assert(
        atCapRes?.Succeeded === false && (atCapRes.ErrorMessage ?? '').includes('reaching the maximum of 2 extensions'),
        `Finding 841: at-cap Provisional item must be refused with cap reason, got '${atCapRes?.ErrorMessage ?? ''}'`,
    );
    await assertRequestStillOpen(ctx, reqAtCap3, 'Finding 841 at-cap refused extension');

    // Ratifying at-cap item with Approved MUST still succeed!
    const ratifyAtCap = await resolver.CanonBatchSettleReviewRequests(
        { RequestIDs: [reqAtCap3], Decision: 'Approved' },
        actors.stewardCtx,
    );
    Assert(ratifyAtCap.Success && ratifyAtCap.SucceededCount === 1, `Finding 841: ratifying at-cap item as Approved must succeed: ${ratifyAtCap.ErrorMessage ?? ''}`);
    const reloadedAtCap = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await reloadedAtCap.InnerLoad(CompositeKey.FromID(conceptAtCap.ID)), 'Finding 841: ratified concept must reload'); // first-pk-ok: MJ: Graph Concepts single PK ID
    AssertEqual(reloadedAtCap.Status, 'Approved', 'Finding 841: ratified concept must transition to Approved');
}
