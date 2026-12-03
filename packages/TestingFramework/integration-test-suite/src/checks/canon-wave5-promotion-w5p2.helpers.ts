/**
 * @fileoverview Core verification helpers for Canon Wave 5 check `W5P2`
 * (Frozen Tests #9, #10, #12 + shared positive-control helpers; Findings 586–593, 634, 637, 640, 641, 643).
 *
 * Every function is kept concise with normal multi-line formatting. All refusals assert exact
 * refusal messages (`LatestResult.CompleteMessage` / `Route.Reasons`) beside an identical
 * positive-control source setup.
 *
 * @module @memberjunction/integration-test-suite
 */

import { CompositeKey, ProviderBase, RunView, ServerOperationScopeManager, type UserInfo } from '@memberjunction/core';
import {
    ApplyAutomaticProposalPromotion,
    FormatAutoPromotionOperationToken,
    FormatDecisionClassKey,
    GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS,
    GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
    GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION,
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    ResolveGraphDecisionClassMode,
    type CanonNonHumanApprovalMode,
    type CanonProposalSourceInput,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentRequestEntity,
    type MJGraphConceptEntity,
    type MJGraphDecisionClassEntity,
    type MJGraphEdgeEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { MJGraphDecisionClassEntityServer } from '@memberjunction/core-entities-server';
import { ReviewCanonProposalWithAI, type ICanonAIReviewerModel } from '@memberjunction/ai-agents';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';
import { CreateArtifactWithChunk, ShareArtifactWithUser } from './canon-wave3-access-control.fixtures';
import {
    CreateWave5Concept,
    CreateWave5ContentSource,
    CreateWave5Edge,
    RecordConceptProposalWithRequest,
    RecordEdgeProposalWithRequest,
    SaveDecisionClassRow,
    type Wave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';

export interface RawAutoApprovalAttemptResult {
    readonly Saved: boolean;
    readonly Message: string;
}

export interface W5P2SharedControlSource {
    readonly ContentSourceID: string;
    readonly ChunkID: string;
    readonly SourceInput: CanonProposalSourceInput;
}

export function CreateDeterministicReviewerModel(modelID: string, rationale: string): ICanonAIReviewerModel {
    return {
        Review: async () => ({
            Decision: 'Approve',
            Rationale: rationale,
            Confidence: 0.9,
            CaseFor: ['Backed by authoritative canonical source'],
            CaseAgainst: ['Requires regional scope confirmation'],
            ActualModelID: modelID,
        }),
    };
}

/** Creates a real stored Content Source + Chunk fixture used identically by positive controls and D32/FT9 tests. */
export async function CreateW5P2SourceChunk(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    label: string,
    graphOverlay: Readonly<Record<string, unknown>>,
    tracker: Wave5TeardownTracker,
    readableByUsers: readonly UserInfo[] = [],
): Promise<W5P2SharedControlSource> {
    const contentSourceID = await CreateWave5ContentSource(ctx, lookups, label, graphOverlay, tracker);
    const artifact = await CreateArtifactWithChunk(
        ctx,
        lookups.Wave3Seeds,
        contentSourceID,
        `W5P2 Source Doc ${label}`,
        tracker.Cleanups,
    );
    for (const u of readableByUsers) {
        await ShareArtifactWithUser(ctx, artifact.Artifact.ID, u.ID, tracker.Cleanups);
    }
    return {
        ContentSourceID: contentSourceID,
        ChunkID: artifact.ChunkID,
        SourceInput: {
            Kind: 'Record',
            EntityID: lookups.ChunksEntityID,
            RecordID: artifact.ChunkID,
            Role: 'Other',
            TrustTier: 'Verified Active',
        },
    };
}

/**
 * Finding 587/593/641/663 attack helper: opens a raw auto-approval frame directly against
 * `MJGraphConceptEntityServer.Save()` and returns BOTH `Saved` and `CompleteMessage`.
 */
export async function AttemptRawConceptAutoApprovalSave(
    ctx: IntegrationCheckContext,
    conceptID: string,
    proposalID: string,
    actingUserID: string,
    mode: CanonNonHumanApprovalMode = 'AI Reviewer',
    overrideFrameUserID?: string,
): Promise<RawAutoApprovalAttemptResult> {
    const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(
        await concept.InnerLoad(CompositeKey.FromID(conceptID)), // first-pk-ok: MJ: Graph Concepts single PK ID
        `W5P2 raw-frame check: failed loading concept '${conceptID}'`,
    );
    concept.Status = 'Approved';
    const operationKey =
        mode === 'Policy'
            ? GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION
            : GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION;
    const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey,
            source: 'ServerEngine',
            allowedEntities: ['MJ: Graph Concepts'],
            userId: overrideFrameUserID ?? actingUserID,
            targetRecordId: conceptID,
            operationToken: FormatAutoPromotionOperationToken(proposalID, actingUserID),
        },
        () => concept.Save(),
    );
    return { Saved: saved, Message: concept.LatestResult?.CompleteMessage ?? '' };
}

/**
 * Finding 587/640/641/663 attack helper: opens a raw auto-approval frame directly against
 * `MJGraphEdgeEntityServer.Save()` and returns BOTH `Saved` and `CompleteMessage`.
 */
export async function AttemptRawEdgeAutoApprovalSave(
    ctx: IntegrationCheckContext,
    edgeID: string,
    proposalID: string,
    actingUserID: string,
    mode: CanonNonHumanApprovalMode = 'AI Reviewer',
    overrideFrameUserID?: string,
): Promise<RawAutoApprovalAttemptResult> {
    const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    Assert(
        await edge.InnerLoad(CompositeKey.FromID(edgeID)), // first-pk-ok: MJ: Graph Edges single PK ID
        `W5P2 raw-frame check: failed loading edge '${edgeID}'`,
    );
    edge.Status = 'Approved';
    const operationKey =
        mode === 'Policy'
            ? GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION
            : GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION;
    const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey,
            source: 'ServerEngine',
            allowedEntities: ['MJ: Graph Edges'],
            userId: overrideFrameUserID ?? actingUserID,
            targetRecordId: edgeID,
            operationToken: FormatAutoPromotionOperationToken(proposalID, actingUserID),
        },
        () => edge.Save(),
    );
    return { Saved: saved, Message: edge.LatestResult?.CompleteMessage ?? '' };
}

export async function CreateAIReviewedConceptProposal(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    opts: {
        readonly GraphID: string;
        readonly ConceptID: string;
        readonly ProposalType?: MJAIAgentLearningCycleProposalEntity['ProposalType'];
        readonly Title: string;
        readonly Claim: string;
        readonly ProblemKey: string;
        readonly Sources: readonly CanonProposalSourceInput[];
        readonly ProposerUser: UserInfo;
        readonly AutoPromoteAfterReview?: boolean;
    },
): Promise<{
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly ApprovalRequestID: string | null;
    readonly AutoPromoted: boolean;
}> {
    const recorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: opts.GraphID,
        ConceptID: opts.ConceptID,
        ProposalType: opts.ProposalType,
        Title: opts.Title,
        Claim: opts.Claim,
        ProblemKey: opts.ProblemKey,
        ProposingModelID: lookups.ModelAID,
        Sources: opts.Sources,
        ProposerUser: opts.ProposerUser,
    });
    const proposal = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        PROPOSAL_LEDGER_ENTITY,
        ctx.User,
    );
    Assert(
        await proposal.InnerLoad(CompositeKey.FromID(recorded.ProposalID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        `W5P2: failed loading recorded proposal '${recorded.ProposalID}'`,
    );
    const review = await ReviewCanonProposalWithAI({
        Proposal: proposal,
        GraphID: opts.GraphID,
        ReviewerModelID: lookups.ModelBID,
        TargetSummary: opts.Title,
        ReviewerModel: CreateDeterministicReviewerModel(lookups.ModelBID, 'Independent AI reviewer approves'),
        BlindSampleRate: 0.0,
        AutoPromoteAfterReview: opts.AutoPromoteAfterReview === true,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
    });
    return {
        Proposal: proposal,
        ApprovalRequestID: recorded.ApprovalRequestID,
        AutoPromoted: Boolean(review.AutoPromotionResult?.Promoted),
    };
}

export async function CreateAIReviewedEdgeProposal(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    opts: {
        readonly GraphID: string;
        readonly EdgeID: string;
        readonly Title: string;
        readonly Claim: string;
        readonly ProblemKey: string;
        readonly Sources: readonly CanonProposalSourceInput[];
        readonly ProposerUser: UserInfo;
    },
): Promise<{ readonly Proposal: MJAIAgentLearningCycleProposalEntity; readonly ApprovalRequestID: string | null }> {
    const recorded = await RecordEdgeProposalWithRequest(ctx, {
        GraphID: opts.GraphID,
        EdgeID: opts.EdgeID,
        Title: opts.Title,
        Claim: opts.Claim,
        ProblemKey: opts.ProblemKey,
        ProposingModelID: lookups.ModelAID,
        Sources: opts.Sources,
        ProposerUser: opts.ProposerUser,
    });
    const proposal = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        PROPOSAL_LEDGER_ENTITY,
        ctx.User,
    );
    Assert(
        await proposal.InnerLoad(CompositeKey.FromID(recorded.ProposalID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        `W5P2: failed loading recorded edge proposal '${recorded.ProposalID}'`,
    );
    await ReviewCanonProposalWithAI({
        Proposal: proposal,
        GraphID: opts.GraphID,
        ReviewerModelID: lookups.ModelBID,
        TargetSummary: opts.Title,
        ReviewerModel: CreateDeterministicReviewerModel(lookups.ModelBID, 'Independent AI reviewer approves edge'),
        BlindSampleRate: 0.0,
        AutoPromoteAfterReview: false,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
    });
    return { Proposal: proposal, ApprovalRequestID: recorded.ApprovalRequestID };
}

/**
 * Verifies Frozen Test #9 (concepts AND edges in default `Review` mode), Finding 588 (unsaved
 * forgery), and Frozen Test #12 (direct-human + per-graph `Approve` gate + positive controls).
 */
export async function VerifyW5P2FrozenTests9And12(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<MJGraphDecisionClassEntity> {
    // Set Graph:ExternalAudience = Auto so FT #9 isolates ONLY D30 Review mode (same control as positive case!)
    const extOptInRow = await SaveDecisionClassRow(
        ctx,
        {
            GraphID: graph.ID,
            DecisionClass: GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS,
            Mode: 'Auto',
            ActingUser: steward,
            InsideClientBoundary: true,
        },
        tracker,
    );
    Assert(extOptInRow.Saved, 'FT #9 setup: steward opting graph in via Graph:ExternalAudience=Auto must succeed');

    const defaultMode = await ResolveGraphDecisionClassMode(
        graph.ID,
        'Create Canon Concept',
        'Term',
        ctx.User,
        ctx.Provider,
    );
    AssertEqual(defaultMode, 'Review', 'Frozen Test #9: missing decision class row must default to Review');

    const ft9Concept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 FT9 Review Concept ${suffix}`,
            Description: 'Must stay Proposed without a person in default Review mode.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const ft9PeerConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 FT9 Peer Concept ${suffix}`,
            Description: 'Endpoint for FT9 edge check.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const ft9Edge = await CreateWave5Edge(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            EdgeTypeID: lookups.RelatedToEdgeTypeID,
            SourceConceptID: ft9Concept.ID,
            TargetConceptID: ft9PeerConcept.ID,
            Status: 'Proposed',
        },
        tracker,
    );

    const { Proposal: ft9ConceptProp } = await CreateAIReviewedConceptProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: ft9Concept.ID,
        Title: ft9Concept.Name,
        Claim: 'FT9 term stays Proposed in Review mode.',
        ProblemKey: `w5p2:ft9:concept:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    const { Proposal: ft9EdgeProp } = await CreateAIReviewedEdgeProposal(ctx, lookups, {
        GraphID: graph.ID,
        EdgeID: ft9Edge.ID,
        Title: `FT9 Review Edge ${suffix}`,
        Claim: 'FT9 edge stays Proposed in Review mode.',
        ProblemKey: `w5p2:ft9:edge:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });

    // Concept FT #9: router + raw entity server refuse with exact D30 Review mode reason (Finding 660)
    const reviewModePhrase = 'D30 Review mode: no concept or edge may become Approved or Provisional without a person';
    const conceptPromo = await ApplyAutomaticProposalPromotion({ Proposal: ft9ConceptProp }, proposer, ctx.Provider);
    AssertEqual(conceptPromo.Promoted, false, 'FT #9 concept: router must refuse in Review mode');
    Assert(
        conceptPromo.Route.Reasons.join(' ').includes(reviewModePhrase),
        `FT #9 concept: router refusal must name exact Review mode (got: ${conceptPromo.Route.Reasons.join(' ')})`,
    );
    const conceptRaw = await AttemptRawConceptAutoApprovalSave(ctx, ft9Concept.ID, ft9ConceptProp.ID, proposer.ID);
    AssertEqual(conceptRaw.Saved, false, 'FT #9 concept: raw entity-server frame must refuse in Review mode');
    Assert(
        conceptRaw.Message.includes(reviewModePhrase),
        `FT #9 concept: entity-server message must name exact Review mode (got: ${conceptRaw.Message})`,
    );

    // Edge FT #9 (Findings 640 & 660): router + raw MJGraphEdgeEntityServer refuse with exact D30 Review mode reason
    const edgePromo = await ApplyAutomaticProposalPromotion({ Proposal: ft9EdgeProp }, proposer, ctx.Provider);
    AssertEqual(edgePromo.Promoted, false, 'FT #9 edge: router must refuse in Review mode');
    Assert(
        edgePromo.Route.Reasons.join(' ').includes(reviewModePhrase),
        `FT #9 edge: router refusal must name exact Review mode (got: ${edgePromo.Route.Reasons.join(' ')})`,
    );
    const edgeRaw = await AttemptRawEdgeAutoApprovalSave(ctx, ft9Edge.ID, ft9EdgeProp.ID, proposer.ID);
    AssertEqual(edgeRaw.Saved, false, 'FT #9 edge: raw MJGraphEdgeEntityServer frame must refuse in Review mode');
    Assert(
        edgeRaw.Message.includes(reviewModePhrase),
        `FT #9 edge: entity-server message must name exact Review mode (got: ${edgeRaw.Message})`,
    );

    // Finding 588: unsaved concept create inside auto-approval frame MUST be refused unconditionally
    await verifyUnsavedForgeryRefused(ctx, lookups, graph, ft9ConceptProp.ID, proposer, suffix);

    // Frozen Test #12: direct-human + per-graph Approve gate on MJGraphDecisionClassEntityServer
    await verifyFrozenTest12DecisionClassGate(ctx, graph, proposer, steward, ft9ConceptProp, ft9EdgeProp, tracker);

    return extOptInRow.Entity;
}

async function verifyUnsavedForgeryRefused(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    proposalID: string,
    proposer: UserInfo,
    suffix: string,
): Promise<void> {
    const unsaved = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', proposer);
    unsaved.NewRecord();
    unsaved.GraphID = graph.ID;
    unsaved.ConceptTypeID = lookups.TermConceptTypeID;
    unsaved.Name = `W5P2 Unsaved Forgery ${suffix}`;
    unsaved.Description = 'Must be refused by Finding 588';
    unsaved.Status = 'Approved';
    unsaved.Origin = 'Inferred';
    const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
            source: 'ServerEngine',
            allowedEntities: ['MJ: Graph Concepts'],
            userId: proposer.ID,
            operationToken: FormatAutoPromotionOperationToken(proposalID, proposer.ID),
        },
        () => unsaved.Save(),
    );
    AssertEqual(saved, false, 'Finding 588: unsaved concept create inside auto-approval frame MUST be refused');
}

async function verifyFrozenTest12DecisionClassGate(
    ctx: IntegrationCheckContext,
    graph: MJGraphEntity,
    proposer: UserInfo,
    steward: UserInfo,
    ft9ConceptProp: MJAIAgentLearningCycleProposalEntity,
    ft9EdgeProp: MJAIAgentLearningCycleProposalEntity,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    Assert(Boolean(MJGraphDecisionClassEntityServer), 'MJGraphDecisionClassEntityServer class must be loaded');
    const termClassKey = FormatDecisionClassKey('Create Canon Concept', 'Term');

    // Finding 660: FT #12(a) uses the EXACT same steward user as the positive control, varying ONLY InsideClientBoundary
    const nonClient = await SaveDecisionClassRow(
        ctx,
        { GraphID: graph.ID, DecisionClass: termClassKey, Mode: 'Auto', ActingUser: steward, InsideClientBoundary: false },
        tracker,
    );
    AssertEqual(nonClient.Saved, false, 'FT #12(a): creating Graph Decision Class outside client boundary must be refused');
    Assert(
        /direct person request|Approve permission/i.test(nonClient.Entity.LatestResult?.CompleteMessage ?? ''),
        `FT #12(a) nonClient refusal must explain human Approve gate (got: ${nonClient.Entity.LatestResult?.CompleteMessage ?? ''})`,
    );

    const serverWork = await SaveDecisionClassRow(
        ctx,
        { GraphID: graph.ID, DecisionClass: termClassKey, Mode: 'Auto', ActingUser: steward, InsideClientBoundary: false, InsideServerWork: true },
        tracker,
    );
    AssertEqual(serverWork.Saved, false, 'FT #12(a): creating Graph Decision Class inside RunAsServerWork must be refused');
    Assert(
        /direct person request|Approve permission/i.test(serverWork.Entity.LatestResult?.CompleteMessage ?? ''),
        `FT #12(a) serverWork refusal must explain human Approve gate (got: ${serverWork.Entity.LatestResult?.CompleteMessage ?? ''})`,
    );

    const nonApprover = await SaveDecisionClassRow(
        ctx,
        { GraphID: graph.ID, DecisionClass: termClassKey, Mode: 'Auto', ActingUser: proposer, InsideClientBoundary: true },
        tracker,
    );
    AssertEqual(nonApprover.Saved, false, 'FT #12(b): user lacking Approve on graph must be refused');
    Assert(
        /direct person request|Approve permission/i.test(nonApprover.Entity.LatestResult?.CompleteMessage ?? ''),
        `FT #12(b) nonApprover refusal must explain human Approve gate (got: ${nonApprover.Entity.LatestResult?.CompleteMessage ?? ''})`,
    );

    // Positive control (Finding 641): once steward sets Auto on Term & Edge, the EXACT SAME proposals now succeed!
    const stewardTerm = await SaveDecisionClassRow(
        ctx,
        { GraphID: graph.ID, DecisionClass: termClassKey, Mode: 'Auto', ActingUser: steward, InsideClientBoundary: true },
        tracker,
    );
    Assert(stewardTerm.Saved, `FT #12: steward saving Term=Auto failed: ${stewardTerm.Entity.LatestResult?.CompleteMessage ?? ''}`);
    const stewardEdge = await SaveDecisionClassRow(
        ctx,
        { GraphID: graph.ID, DecisionClass: 'Create Graph Edge', Mode: 'Auto', ActingUser: steward, InsideClientBoundary: true },
        tracker,
    );
    Assert(stewardEdge.Saved, `FT #12: steward saving Edge=Auto failed: ${stewardEdge.Entity.LatestResult?.CompleteMessage ?? ''}`);

    const reloadedDc = await ctx.Provider.GetEntityObject<MJGraphDecisionClassEntity>('MJ: Graph Decision Classes', ctx.User);
    Assert(await reloadedDc.InnerLoad(CompositeKey.FromID(stewardTerm.Entity.ID)), 'FT #12: decision class must reload'); // first-pk-ok: MJ: Graph Decision Classes single PK ID
    AssertEqual(reloadedDc.Mode, 'Auto', 'FT #12: persisted Mode must be Auto');
    Assert(UUIDsEqual(reloadedDc.LastChangedByUserID, steward.ID), 'FT #12: server must stamp LastChangedByUserID');
    Assert(reloadedDc.LastChangedAt != null, 'FT #12: server must stamp LastChangedAt');

    // Finding 663: raw frame with Owner frame.userId !== token actingUserID MUST be refused even under Mode=Auto!
    const ownerFrameMismatch = await AttemptRawConceptAutoApprovalSave(
        ctx,
        ft9ConceptProp.AppliedGraphConceptID!,
        ft9ConceptProp.ID,
        proposer.ID,
        'AI Reviewer',
        ctx.User.ID,
    );
    AssertEqual(ownerFrameMismatch.Saved, false, 'Finding 663: Owner frame.userId mismatch MUST be refused');
    Assert(
        /does not match token acting user/i.test(ownerFrameMismatch.Message),
        `Finding 663: refusal must cite frame user mismatch (got: ${ownerFrameMismatch.Message})`,
    );

    const ctrlConcept = await ApplyAutomaticProposalPromotion({ Proposal: ft9ConceptProp }, proposer, ctx.Provider);
    AssertEqual(ctrlConcept.Promoted, true, 'FT #9 positive control: identical Term proposal MUST succeed under Mode=Auto');
    const ctrlEdge = await ApplyAutomaticProposalPromotion({ Proposal: ft9EdgeProp }, proposer, ctx.Provider);
    AssertEqual(ctrlEdge.Promoted, true, 'FT #9 edge positive control: identical Edge proposal MUST succeed under Mode=Auto');
}

/**
 * Verifies Frozen Test #10 (D31 source-permission binding for non-human approvals, `AI Reviewer`,
 * `Policy` mode, `Auto With Audit`, AND positive `PublishNonHumanApprovals = true` visibility toggle;
 * Finding 640).
 */
export async function VerifyW5P2FrozenTest10(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    steward: UserInfo,
    readerUser: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const secretTermName = `W5P2_FT10_SecretTerm_${suffix}`;
    const secretTermDesc = `Confidential auto-approved description ${suffix}`;
    const ft10Concept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: secretTermName,
            Description: secretTermDesc,
            Status: 'Proposed',
            Origin: 'Inferred',
            SourcedFromChunkID: trustedSource.ChunkID,
        },
        tracker,
    );
    AssertEqual(graph.PublishNonHumanApprovals, false, 'FT #10: graph.PublishNonHumanApprovals must start false');

    // 1. AI Reviewer auto-promotion via ReviewCanonProposalWithAI (AutoPromoteAfterReview: true)
    const ft10Review = await CreateAIReviewedConceptProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: ft10Concept.ID,
        Title: secretTermName,
        Claim: secretTermDesc,
        ProblemKey: `w5p2:ft10:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
        AutoPromoteAfterReview: true,
    });
    AssertEqual(ft10Review.AutoPromoted, true, 'FT #10: ReviewCanonProposalWithAI with AutoPromoteAfterReview=true must promote Term');

    const ft10Reloaded = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await ft10Reloaded.InnerLoad(CompositeKey.FromID(ft10Concept.ID)), 'FT #10: promoted concept must reload'); // first-pk-ok: MJ: Graph Concepts single PK ID
    AssertEqual(ft10Reloaded.Status, 'Approved', 'D42: concept Status must be Approved');
    AssertEqual(ft10Reloaded.ApprovalMode, 'AI Reviewer', 'D42: ApprovalMode must be AI Reviewer');
    AssertEqual(ft10Reloaded.ApprovedByUserID, null, 'D42: non-human approval must leave ApprovedByUserID = null');
    Assert(ft10Reloaded.ApprovedAt != null, 'D42: ApprovedAt must be stamped');

    const closedReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
    Assert(await closedReq.InnerLoad(CompositeKey.FromID(ft10Review.ApprovalRequestID!)), 'FT #10: linked request must reload'); // first-pk-ok: MJ: AI Agent Requests single PK ID
    AssertEqual(closedReq.Status, 'Approved', 'Finding 590: auto-promoted approval request must close as Approved');
    AssertEqual(closedReq.ResponseByUserID, null, 'Finding 590: auto-promoted approval request must keep ResponseByUserID = null');

    // 2. D31 check while PublishNonHumanApprovals = false -> reader WITHOUT source access CANNOT see concept
    await assertReaderConceptVisibility(ctx, lookups, ft10Concept.ID, secretTermName, secretTermDesc, readerUser, false);

    // 3. Finding 640: Toggle PublishNonHumanApprovals = true (direct human Owner CRUD) -> SAME reader CAN now see it!
    const graphHandle = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
    Assert(await graphHandle.InnerLoad(CompositeKey.FromID(graph.ID)), 'FT #10: graph must reload'); // first-pk-ok: MJ: Graphs single PK ID
    graphHandle.PublishNonHumanApprovals = true;
    const enabledPublish = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => graphHandle.Save());
    Assert(enabledPublish, `FT #10: toggling PublishNonHumanApprovals = true must succeed: ${graphHandle.LatestResult?.CompleteMessage ?? ''}`);
    try {
        await assertReaderConceptVisibility(ctx, lookups, ft10Concept.ID, secretTermName, secretTermDesc, readerUser, true);
    } finally {
        graphHandle.PublishNonHumanApprovals = false;
        const restored = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => graphHandle.Save());
        Assert(restored, `FT #10 (Finding 672): restoring PublishNonHumanApprovals=false failed: ${graphHandle.LatestResult?.CompleteMessage ?? ''}`);
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
    }

    // 4. Finding 640: Policy approval mode AND Auto With Audit (RequiresAuditSample = true)
    await verifyPolicyModeAndAutoWithAudit(ctx, lookups, graph, trustedSource, proposer, steward, suffix, tracker);
}

async function assertReaderConceptVisibility(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    conceptID: string,
    secretName: string,
    secretDesc: string,
    readerUser: UserInfo,
    expectedVisible: boolean,
): Promise<void> {
    // Finding 656: isolate FT #10's immediate GraphEngine.Config(true) + visibility + RunView re-query
    // from ProviderBase's separate DedupLingerMs cache window without modifying @memberjunction/core in Wave 5.
    const prevLingerMs = ProviderBase.DedupLingerMs;
    ProviderBase.DedupLingerMs = 0;
    try {
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
        const conceptRef = { EntityName: 'MJ: Graph Concepts', EntityID: lookups.ConceptsEntityID, RecordID: conceptID };
        const filtered = await GraphEngine.Instance.FilterNodesForUser([conceptRef], readerUser, undefined, {
            Provider: ctx.Provider,
        });
        const inFiltered = Array.from(filtered.values()).some((n) => UUIDsEqual(n.RecordID, conceptID));
        AssertEqual(
            inFiltered,
            expectedVisible,
            `FT #10 (D31): GraphEngine visibility must be ${String(expectedVisible)} when PublishNonHumanApprovals=${String(expectedVisible)}`,
        );

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const plainRes = await rv.RunView<{ ID: string; Name: string; Description: string | null }>(
            {
                EntityName: 'MJ: Graph Concepts',
                Fields: ['ID', 'Name', 'Description'],
                ExtraFilter: `[ID] = '${EscapeSQLString(conceptID)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            readerUser,
        );
        Assert(plainRes.Success, `FT #10 plain RunView failed: ${plainRes.ErrorMessage}`);
        const plainJson = JSON.stringify(plainRes.Results);
        // Finding 661: when hidden, assert BOTH 0 rows AND neither secretName nor secretDesc leaked!
        if (expectedVisible) {
            AssertEqual(plainRes.Results.length, 1, 'FT #10 (D31): expected 1 visible row when PublishNonHumanApprovals=true');
            Assert(
                plainJson.includes(secretName) && plainJson.includes(secretDesc),
                'FT #10 (D31): visible row must contain both Name and Description',
            );
        } else {
            AssertEqual(plainRes.Results.length, 0, 'FT #10 (D31): expected 0 visible rows when PublishNonHumanApprovals=false');
            Assert(
                !plainJson.includes(secretName) && !plainJson.includes(secretDesc),
                'FT #10 (D31 / Finding 661): hidden concept must leak neither Name nor Description',
            );
        }
    } finally {
        ProviderBase.DedupLingerMs = prevLingerMs;
    }
}

async function verifyPolicyModeAndAutoWithAudit(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    // Switch Create Canon Concept:Term to Auto With Audit via direct human steward update
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const dcRes = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Graph Decision Classes',
            Fields: ['ID'],
            ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [DecisionClass] = 'Create Canon Concept:Term'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        ctx.User,
    );
    Assert(dcRes.Success && dcRes.Results.length === 1, 'Finding 640: Term decision class row must exist');
    const dcRow = await ctx.Provider.GetEntityObject<MJGraphDecisionClassEntity>('MJ: Graph Decision Classes', steward);
    Assert(await dcRow.InnerLoad(CompositeKey.FromID(dcRes.Results[0].ID)), 'Finding 640: Term decision class must reload'); // first-pk-ok: MJ: Graph Decision Classes single PK ID
    dcRow.Mode = 'Auto With Audit';
    Assert(
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => dcRow.Save()),
        `Finding 640: steward updating Term to Auto With Audit failed: ${dcRow.LatestResult?.CompleteMessage ?? ''}`,
    );

    const policyModeConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 PolicyMode Term ${suffix}`,
            Description: 'Promoted under Policy mode + Auto With Audit.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const { Proposal: policyModeProp } = await CreateAIReviewedConceptProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: policyModeConcept.ID,
        Title: policyModeConcept.Name,
        Claim: 'Policy approval mode with Auto With Audit.',
        ProblemKey: `w5p2:policy-audit:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    const promo = await ApplyAutomaticProposalPromotion(
        { Proposal: policyModeProp, PreferredNonHumanApprovalMode: 'Policy' },
        proposer,
        ctx.Provider,
    );
    AssertEqual(promo.Promoted, true, 'Finding 640: Policy approval mode under Auto With Audit must succeed');
    AssertEqual(promo.ApprovalMode, 'Policy', 'Finding 640: ApprovalMode must be Policy');
    AssertEqual(promo.RequiresAuditSample, true, 'Finding 640: Auto With Audit must set RequiresAuditSample = true');

    const reloaded = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await reloaded.InnerLoad(CompositeKey.FromID(policyModeConcept.ID)), 'Finding 640: Policy-approved concept must reload'); // first-pk-ok: MJ: Graph Concepts single PK ID
    AssertEqual(reloaded.ApprovalMode, 'Policy', 'Finding 640: persisted ApprovalMode must be Policy');
    AssertEqual(reloaded.ApprovedByUserID, null, 'Finding 640: Policy approval must keep ApprovedByUserID = null');
}
