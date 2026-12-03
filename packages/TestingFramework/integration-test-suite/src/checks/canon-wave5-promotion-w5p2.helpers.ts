/**
 * @fileoverview Modular verification helpers for Canon Wave 5 check `W5P2`
 * (Slice 5.3 + Frozen Tests #9, #10, #11, #12 + D28, D54, D61 + Findings 586–593).
 *
 * Every Frozen Test (#9–#12) exercises real persisted DB rows and real entity-server guards
 * (including raw non-router `GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION` frame attacks).
 *
 * @module @memberjunction/integration-test-suite
 */

import { CompositeKey, RunView, ServerOperationScopeManager, type UserInfo } from '@memberjunction/core';
import {
    ApplyAutomaticProposalPromotion,
    FindProposalsForGraphConcept,
    FormatAutoPromotionOperationToken,
    FormatDecisionClassKey,
    FormatNeutralProposalReviewRequestText,
    GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS,
    GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
    GraphEngine,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
    ResolveGraphDecisionClassMode,
    SettleCanonProposal,
    type CanonProposalSourceInput,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentNoteEntity,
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
import { DeleteRecordChangesForEntityRecord } from './canon-wave2-security.fixtures';
import { CreateArtifactWithChunk, CreateWave3ContentSource } from './canon-wave3-access-control.fixtures';
import {
    CreateWave5Concept,
    CreateWave5ThrowawayAgentAndNote,
    RecordConceptProposalWithRequest,
    SaveDecisionClassRow,
    type Wave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';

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

/**
 * Finding 587/593 attack helper: opens a raw `GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION` frame
 * directly (bypassing `ApplyAutomaticProposalPromotion`) and attempts `MJGraphConceptEntityServer.Save()`.
 */
async function attemptRawConceptAutoApprovalSave(
    ctx: IntegrationCheckContext,
    conceptID: string,
    proposalID: string,
    actingUserID: string,
): Promise<boolean> {
    const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(
        await concept.InnerLoad(CompositeKey.FromID(conceptID)), // first-pk-ok: MJ: Graph Concepts single PK ID
        `W5P2 raw-frame check: failed loading concept '${conceptID}'`,
    );
    concept.Status = 'Approved';
    return ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
            source: 'ServerEngine',
            allowedEntities: ['MJ: Graph Concepts'],
            userId: ctx.User.ID,
            targetRecordId: conceptID,
            operationToken: FormatAutoPromotionOperationToken(proposalID, actingUserID),
        },
        () => concept.Save(),
    );
}

async function createAIReviewedProposal(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    opts: {
        readonly GraphID: string;
        readonly ConceptID: string;
        readonly ProposalType?: MJAIAgentLearningCycleProposalEntity['ProposalType'];
        readonly Title: string;
        readonly Claim: string;
        readonly ProblemKey: string;
        readonly SourceTrustCeiling: MJAIAgentLearningCycleProposalEntity['SourceTrustCeiling'];
        readonly Sources?: readonly CanonProposalSourceInput[];
        readonly ProposerUser: UserInfo;
        readonly AutoPromoteAfterReview?: boolean;
    },
): Promise<{ readonly Proposal: MJAIAgentLearningCycleProposalEntity; readonly ApprovalRequestID: string | null; readonly AutoPromoted: boolean }> {
    const recorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: opts.GraphID,
        ConceptID: opts.ConceptID,
        ProposalType: opts.ProposalType,
        Title: opts.Title,
        Claim: opts.Claim,
        ProblemKey: opts.ProblemKey,
        ProposingModelID: lookups.ModelAID,
        SourceTrustCeiling: opts.SourceTrustCeiling,
        Sources: opts.Sources,
        ProposerUser: opts.ProposerUser,
    });
    const proposal = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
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
        AutoPromoteAfterReview: opts.AutoPromoteAfterReview ?? false,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
    });
    return {
        Proposal: proposal,
        ApprovalRequestID: recorded.ApprovalRequestID,
        AutoPromoted: Boolean(review.AutoPromotionResult?.Promoted),
    };
}

export async function VerifyW5P2FrozenTests9And12(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    // Frozen Test #9 (D30): No MJ: Graph Decision Classes row -> defaults to 'Review' -> refuses BOTH router AND raw entity-server frame
    const defaultMode = await ResolveGraphDecisionClassMode(graph.ID, 'Create Canon Concept', 'Term', ctx.User, ctx.Provider);
    AssertEqual(defaultMode, 'Review', 'Frozen Test #9: missing MJ: Graph Decision Classes row must default to Review');

    const ft9Concept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 FT9 Review Concept ${suffix}`,
            Description: 'Must stay Proposed without a person when no decision class row exists.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const { Proposal: ft9Prop } = await createAIReviewedProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: ft9Concept.ID,
        Title: ft9Concept.Name,
        Claim: 'FT9 term stays Proposed in Review mode.',
        ProblemKey: `w5p2:ft9:${suffix}`,
        SourceTrustCeiling: 'Approved Canon',
        Sources: [{ Kind: 'GraphConcept', GraphConceptID: ft9Concept.ID, Role: 'Bridge Node', TrustTier: 'Approved Canon' }],
        ProposerUser: proposer,
    });

    const ft9Promo = await ApplyAutomaticProposalPromotion({ Proposal: ft9Prop }, proposer, ctx.Provider);
    AssertEqual(ft9Promo.Promoted, false, 'Frozen Test #9: ApplyAutomaticProposalPromotion must refuse in Review mode');

    // Findings 587 & 593: raw non-router frame opening against MJGraphConceptEntityServer MUST ALSO refuse in Review mode!
    const ft9RawSaved = await attemptRawConceptAutoApprovalSave(ctx, ft9Concept.ID, ft9Prop.ID, proposer.ID);
    AssertEqual(ft9RawSaved, false, 'Frozen Test #9 / Finding 587: raw auto-approval frame MUST be refused by MJGraphConceptEntityServer in Review mode');

    // Finding 588: unsaved concept create inside auto-approval frame MUST be refused unconditionally
    const unsavedConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', proposer);
    unsavedConcept.NewRecord();
    unsavedConcept.GraphID = graph.ID;
    unsavedConcept.ConceptTypeID = lookups.TermConceptTypeID;
    unsavedConcept.Name = `W5P2 Unsaved Forgery ${suffix}`;
    unsavedConcept.Description = 'Must be refused by Finding 588';
    unsavedConcept.Status = 'Approved';
    unsavedConcept.Origin = 'Inferred';
    const unsavedSaved = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
            source: 'ServerEngine',
            allowedEntities: ['MJ: Graph Concepts'],
            userId: proposer.ID,
            operationToken: FormatAutoPromotionOperationToken(ft9Prop.ID, proposer.ID),
        },
        () => unsavedConcept.Save(),
    );
    AssertEqual(unsavedSaved, false, 'Finding 588: unsaved concept create inside auto-approval frame MUST be refused');

    const ft9Reloaded = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await ft9Reloaded.InnerLoad(CompositeKey.FromID(ft9Concept.ID)), 'Frozen Test #9: concept must reload'); // first-pk-ok: MJ: Graph Concepts single PK ID
    AssertEqual(ft9Reloaded.Status, 'Proposed', 'Frozen Test #9: concept must stay Proposed without a person');

    // Frozen Test #12 (D30/D41): MJGraphDecisionClassEntityServer direct-human + per-graph Approve gate
    Assert(Boolean(MJGraphDecisionClassEntityServer), 'MJGraphDecisionClassEntityServer class must be loaded');
    const termClassKey = FormatDecisionClassKey('Create Canon Concept', 'Term');

    const nonClientAttempt = await SaveDecisionClassRow(ctx, { GraphID: graph.ID, DecisionClass: termClassKey, Mode: 'Auto', ActingUser: ctx.User, InsideClientBoundary: false }, tracker);
    AssertEqual(nonClientAttempt.Saved, false, 'Frozen Test #12(a): creating Graph Decision Class outside client CRUD boundary must be refused');

    const agentWorkAttempt = await SaveDecisionClassRow(ctx, { GraphID: graph.ID, DecisionClass: termClassKey, Mode: 'Auto', ActingUser: steward, InsideClientBoundary: false, InsideServerWork: true }, tracker);
    AssertEqual(agentWorkAttempt.Saved, false, 'Frozen Test #12(a): creating Graph Decision Class inside RunAsServerWork must be refused');

    const nonApproverAttempt = await SaveDecisionClassRow(ctx, { GraphID: graph.ID, DecisionClass: termClassKey, Mode: 'Auto', ActingUser: proposer, InsideClientBoundary: true }, tracker);
    AssertEqual(nonApproverAttempt.Saved, false, 'Frozen Test #12(b): direct client CRUD by user lacking Approve on graph must be refused');

    const stewardCreate = await SaveDecisionClassRow(ctx, { GraphID: graph.ID, DecisionClass: termClassKey, Mode: 'Auto', ActingUser: steward, InsideClientBoundary: true }, tracker);
    Assert(stewardCreate.Saved, `Frozen Test #12: steward holding Approve inside RunInClientCrudBoundary must succeed: ${stewardCreate.Entity.LatestResult?.CompleteMessage ?? ''}`);

    const reloadedDc = await ctx.Provider.GetEntityObject<MJGraphDecisionClassEntity>('MJ: Graph Decision Classes', ctx.User);
    Assert(await reloadedDc.InnerLoad(CompositeKey.FromID(stewardCreate.Entity.ID)), 'Frozen Test #12: created decision class must reload from DB'); // first-pk-ok: MJ: Graph Decision Classes single PK ID
    AssertEqual(reloadedDc.Mode, 'Auto', 'Frozen Test #12: persisted Mode must be Auto');
    Assert(UUIDsEqual(reloadedDc.LastChangedByUserID, steward.ID), 'Frozen Test #12: server must stamp LastChangedByUserID = steward.ID');
    Assert(reloadedDc.LastChangedAt != null, 'Frozen Test #12: server must stamp LastChangedAt');
}

export async function VerifyW5P2FrozenTest11D32Blocks(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    for (const decisionClass of ['Create Canon Concept:Policy', 'Create Canon Concept:Process', 'Resolve Graph Contradiction']) {
        const res = await SaveDecisionClassRow(ctx, { GraphID: graph.ID, DecisionClass: decisionClass, Mode: 'Auto', ActingUser: steward, InsideClientBoundary: true }, tracker);
        Assert(res.Saved, `Frozen Test #11 setup: steward setting Auto on '${decisionClass}' must succeed`);
    }

    // 1. Real DB Policy concept (Mode=Auto in DB) -> refused by BOTH router AND raw entity-server frame
    const policyConcept = await CreateWave5Concept(ctx, lookups, { GraphID: graph.ID, ConceptTypeID: lookups.PolicyConceptTypeID, Name: `W5P2 D32 Policy ${suffix}`, Description: 'Policy concepts can never auto-approve.', Status: 'Proposed', Origin: 'Inferred' }, tracker);
    const { Proposal: policyProp } = await createAIReviewedProposal(ctx, lookups, { GraphID: graph.ID, ConceptID: policyConcept.ID, Title: policyConcept.Name, Claim: 'Policy claim blocked by D32.', ProblemKey: `w5p2:d32:policy:${suffix}`, SourceTrustCeiling: 'Approved Canon', Sources: [{ Kind: 'GraphConcept', GraphConceptID: policyConcept.ID, Role: 'Bridge Node', TrustTier: 'Approved Canon' }], ProposerUser: proposer });
    AssertEqual((await ApplyAutomaticProposalPromotion({ Proposal: policyProp }, proposer, ctx.Provider)).Promoted, false, 'Frozen Test #11(1): Policy concept must refuse auto-promotion even under Mode=Auto');
    AssertEqual(await attemptRawConceptAutoApprovalSave(ctx, policyConcept.ID, policyProp.ID, proposer.ID), false, 'Frozen Test #11(1) / Finding 587: raw entity-server frame MUST refuse Policy');

    // 2. Real DB Process concept (Mode=Auto in DB) -> refused by BOTH router AND raw entity-server frame
    const processConcept = await CreateWave5Concept(ctx, lookups, { GraphID: graph.ID, ConceptTypeID: lookups.ProcessConceptTypeID, Name: `W5P2 D32 Process ${suffix}`, Description: 'Process concepts can never auto-approve.', Status: 'Proposed', Origin: 'Inferred' }, tracker);
    const { Proposal: processProp } = await createAIReviewedProposal(ctx, lookups, { GraphID: graph.ID, ConceptID: processConcept.ID, Title: processConcept.Name, Claim: 'Process claim blocked by D32.', ProblemKey: `w5p2:d32:process:${suffix}`, SourceTrustCeiling: 'Approved Canon', Sources: [{ Kind: 'GraphConcept', GraphConceptID: processConcept.ID, Role: 'Bridge Node', TrustTier: 'Approved Canon' }], ProposerUser: proposer });
    AssertEqual((await ApplyAutomaticProposalPromotion({ Proposal: processProp }, proposer, ctx.Provider)).Promoted, false, 'Frozen Test #11(2): Process concept must refuse auto-promotion even under Mode=Auto');
    AssertEqual(await attemptRawConceptAutoApprovalSave(ctx, processConcept.ID, processProp.ID, proposer.ID), false, 'Frozen Test #11(2) / Finding 587: raw entity-server frame MUST refuse Process');

    // 3. Real DB Untrusted External trust ceiling -> refused by BOTH router AND raw entity-server frame
    const untrustedConcept = await CreateWave5Concept(ctx, lookups, { GraphID: graph.ID, ConceptTypeID: lookups.TermConceptTypeID, Name: `W5P2 D32 Untrusted ${suffix}`, Description: 'Untrusted External sources can never auto-approve.', Status: 'Proposed', Origin: 'Inferred' }, tracker);
    const { Proposal: untrustedProp } = await createAIReviewedProposal(ctx, lookups, { GraphID: graph.ID, ConceptID: untrustedConcept.ID, Title: untrustedConcept.Name, Claim: 'Untrusted claim blocked by D32.', ProblemKey: `w5p2:d32:untrusted:${suffix}`, SourceTrustCeiling: 'Untrusted External', ProposerUser: proposer });
    AssertEqual((await ApplyAutomaticProposalPromotion({ Proposal: untrustedProp }, proposer, ctx.Provider)).Promoted, false, 'Frozen Test #11(3): Untrusted External trust ceiling must refuse auto-promotion');
    AssertEqual(await attemptRawConceptAutoApprovalSave(ctx, untrustedConcept.ID, untrustedProp.ID, proposer.ID), false, 'Frozen Test #11(3) / Finding 587: raw entity-server frame MUST refuse Untrusted External');

    // 4. Real DB Contradicts edge touching a REAL Approved concept (NO caller flags!) -> refused by router AND raw frame
    const approvedConcept = await CreateWave5Concept(ctx, lookups, { GraphID: graph.ID, ConceptTypeID: lookups.TermConceptTypeID, Name: `W5P2 Approved Baseline ${suffix}`, Description: 'Approved concept for real DB contradiction check.', Status: 'Approved', Origin: 'Declared' }, tracker);
    const contraConcept = await CreateWave5Concept(ctx, lookups, { GraphID: graph.ID, ConceptTypeID: lookups.TermConceptTypeID, Name: `W5P2 D32 Contradicting ${suffix}`, Description: 'Contradicts an Approved concept via real DB edge.', Status: 'Proposed', Origin: 'Inferred' }, tracker);
    const contraEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    contraEdge.NewRecord();
    contraEdge.GraphID = graph.ID;
    contraEdge.EdgeTypeID = lookups.ContradictsEdgeTypeID;
    contraEdge.SourceEntityID = lookups.ConceptsEntityID;
    contraEdge.SourceRecordID = contraConcept.ID;
    contraEdge.TargetEntityID = lookups.ConceptsEntityID;
    contraEdge.TargetRecordID = approvedConcept.ID;
    contraEdge.Weight = 1.0;
    contraEdge.Origin = 'Inferred';
    contraEdge.Status = 'Proposed';
    Assert(await contraEdge.Save(), `W5P2 setup: failed creating real Contradicts edge: ${contraEdge.LatestResult?.CompleteMessage ?? ''}`);
    tracker.EdgeIDs.push(contraEdge.ID);
    tracker.Cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Edges', contraEdge.ID);
        const rel = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
        if (await rel.InnerLoad(CompositeKey.FromID(contraEdge.ID))) await rel.Delete(); // first-pk-ok: MJ: Graph Edges single PK ID
    });
    const { Proposal: contraProp } = await createAIReviewedProposal(ctx, lookups, { GraphID: graph.ID, ConceptID: contraConcept.ID, Title: contraConcept.Name, Claim: 'Contradicting real approved concept.', ProblemKey: `w5p2:d32:contra:${suffix}`, SourceTrustCeiling: 'Approved Canon', Sources: [{ Kind: 'GraphConcept', GraphConceptID: contraConcept.ID, Role: 'Bridge Node', TrustTier: 'Approved Canon' }], ProposerUser: proposer });
    AssertEqual((await ApplyAutomaticProposalPromotion({ Proposal: contraProp }, proposer, ctx.Provider)).Promoted, false, 'Frozen Test #11(4): real DB Contradicts edge to Approved concept must refuse auto-promotion');
    AssertEqual(await attemptRawConceptAutoApprovalSave(ctx, contraConcept.ID, contraProp.ID, proposer.ID), false, 'Frozen Test #11(4) / Finding 587: raw entity-server frame MUST refuse real DB contradiction');

    // 5. Real DB External-Audience graph policy ('Graph:ExternalAudience' = 'Review') -> refuses Term; steward opt-in ('Auto') unlocks!
    const extPolicyRow = await SaveDecisionClassRow(ctx, { GraphID: graph.ID, DecisionClass: GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS, Mode: 'Review', ActingUser: steward, InsideClientBoundary: true }, tracker);
    Assert(extPolicyRow.Saved, 'Frozen Test #11(5) setup: steward setting Graph:ExternalAudience = Review must succeed');
    const extConcept = await CreateWave5Concept(ctx, lookups, { GraphID: graph.ID, ConceptTypeID: lookups.TermConceptTypeID, Name: `W5P2 D32 External ${suffix}`, Description: 'Blocked by real Graph:ExternalAudience=Review row.', Status: 'Proposed', Origin: 'Inferred' }, tracker);
    const { Proposal: extProp } = await createAIReviewedProposal(ctx, lookups, { GraphID: graph.ID, ConceptID: extConcept.ID, Title: extConcept.Name, Claim: 'External-audience claim blocked by DB policy.', ProblemKey: `w5p2:d32:external:${suffix}`, SourceTrustCeiling: 'Approved Canon', Sources: [{ Kind: 'GraphConcept', GraphConceptID: extConcept.ID, Role: 'Bridge Node', TrustTier: 'Approved Canon' }], ProposerUser: proposer });
    AssertEqual((await ApplyAutomaticProposalPromotion({ Proposal: extProp }, proposer, ctx.Provider)).Promoted, false, 'Frozen Test #11(5): Graph:ExternalAudience=Review in DB must refuse auto-promotion');
    AssertEqual(await attemptRawConceptAutoApprovalSave(ctx, extConcept.ID, extProp.ID, proposer.ID), false, 'Frozen Test #11(5) / Finding 587: raw entity-server frame MUST refuse Graph:ExternalAudience=Review');

    // Delete Graph:ExternalAudience row so FT #10 runs on standard internal graph
    const delExt = await ctx.Provider.GetEntityObject<MJGraphDecisionClassEntity>('MJ: Graph Decision Classes', steward);
    Assert(await delExt.InnerLoad(CompositeKey.FromID(extPolicyRow.Entity.ID)), 'W5P2: Graph:ExternalAudience row must reload for cleanup'); // first-pk-ok: MJ: Graph Decision Classes single PK ID
    Assert(await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => delExt.Delete()), 'W5P2: steward must delete temporary Graph:ExternalAudience row');

    // 6. Finding 590 (A43): Deprecated target concept MUST refuse auto-promotion and stay Deprecated
    const depConcept = await CreateWave5Concept(ctx, lookups, { GraphID: graph.ID, ConceptTypeID: lookups.TermConceptTypeID, Name: `W5P2 Deprecated Target ${suffix}`, Description: 'Deprecated target must never resurrect via auto-promotion.', Status: 'Proposed', Origin: 'Inferred' }, tracker);
    const { Proposal: depProp } = await createAIReviewedProposal(ctx, lookups, { GraphID: graph.ID, ConceptID: depConcept.ID, Title: depConcept.Name, Claim: 'Must not resurrect Deprecated concept.', ProblemKey: `w5p2:a43:dep:${suffix}`, SourceTrustCeiling: 'Approved Canon', Sources: [{ Kind: 'GraphConcept', GraphConceptID: depConcept.ID, Role: 'Bridge Node', TrustTier: 'Approved Canon' }], ProposerUser: proposer });
    const depHandle = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await depHandle.InnerLoad(CompositeKey.FromID(depConcept.ID)), 'W5P2 A43: depConcept must reload'); // first-pk-ok: MJ: Graph Concepts single PK ID
    depHandle.Status = 'Deprecated';
    Assert(await depHandle.Save(), 'W5P2 A43: deprecating depConcept must succeed');
    let depRefused = false;
    try {
        await ApplyAutomaticProposalPromotion({ Proposal: depProp }, proposer, ctx.Provider);
    } catch (err: unknown) {
        depRefused = String(err).includes('Cannot auto-promote');
    }
    Assert(depRefused, 'Finding 590 (A43): ApplyAutomaticProposalPromotion MUST refuse Deprecated target concept');
    AssertEqual(await attemptRawConceptAutoApprovalSave(ctx, depConcept.ID, depProp.ID, proposer.ID), false, 'Finding 590 (A43): raw entity-server frame MUST refuse Deprecated target');
}

export async function VerifyW5P2FrozenTest10(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    proposer: UserInfo,
    readerUser: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const contentSourceID = await CreateWave3ContentSource(ctx, lookups.Wave3Seeds, `w5p2-${suffix}`, tracker.Cleanups);
    const privateArtifact = await CreateArtifactWithChunk(ctx, lookups.Wave3Seeds, contentSourceID, `W5P2 Private Backing Doc ${suffix}`, tracker.Cleanups);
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
            SourcedFromChunkID: privateArtifact.ChunkID,
        },
        tracker,
    );
    AssertEqual(graph.PublishNonHumanApprovals, false, 'Frozen Test #10: graph.PublishNonHumanApprovals must be false');

    // Finding 586 + FT #10: ReviewCanonProposalWithAI with AutoPromoteAfterReview=true triggers ApplyAutomaticProposalPromotion end-to-end!
    const ft10Review = await createAIReviewedProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: ft10Concept.ID,
        Title: secretTermName,
        Claim: secretTermDesc,
        ProblemKey: `w5p2:ft10:${suffix}`,
        SourceTrustCeiling: 'Verified Active',
        Sources: [{ Kind: 'Record', EntityID: lookups.ChunksEntityID, RecordID: privateArtifact.ChunkID, Role: 'Other', TrustTier: 'Verified Active' }],
        ProposerUser: proposer,
        AutoPromoteAfterReview: true,
    });
    AssertEqual(ft10Review.AutoPromoted, true, 'Frozen Test #10 / Finding 586: ReviewCanonProposalWithAI must auto-promote non-D32 Term under Mode=Auto');

    const ft10Reloaded = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await ft10Reloaded.InnerLoad(CompositeKey.FromID(ft10Concept.ID)), 'Frozen Test #10: promoted concept must reload'); // first-pk-ok: MJ: Graph Concepts single PK ID
    AssertEqual(ft10Reloaded.Status, 'Approved', 'D42: concept Status must be Approved');
    AssertEqual(ft10Reloaded.ApprovalMode, 'AI Reviewer', 'D42: server must stamp ApprovalMode = AI Reviewer');
    AssertEqual(ft10Reloaded.ApprovedByUserID, null, 'D42: non-human approval must leave ApprovedByUserID = null');
    Assert(ft10Reloaded.ApprovedAt != null, 'D42: server must stamp ApprovedAt');

    // Finding 590: linked ApprovalRequestID must be closed as Approved with ResponseByUserID = null (not left Requested or Canceled)
    Assert(Boolean(ft10Review.ApprovalRequestID), 'Frozen Test #10: proposal must have linked ApprovalRequestID');
    const closedReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
    Assert(await closedReq.InnerLoad(CompositeKey.FromID(ft10Review.ApprovalRequestID!)), 'Finding 590: linked ApprovalRequestID must reload'); // first-pk-ok: MJ: AI Agent Requests single PK ID
    AssertEqual(closedReq.Status, 'Approved', 'Finding 590: auto-promoted approval request must close as Approved');
    AssertEqual(closedReq.ResponseByUserID, null, 'Finding 590: auto-promoted approval request must keep ResponseByUserID = null');

    await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
    const conceptRef = { EntityName: 'MJ: Graph Concepts', EntityID: lookups.ConceptsEntityID, RecordID: ft10Concept.ID };
    const filteredForReader = await GraphEngine.Instance.FilterNodesForUser([conceptRef], readerUser, undefined, { Provider: ctx.Provider });
    Assert(
        !Array.from(filteredForReader.values()).some((n) => UUIDsEqual(n.RecordID, ft10Concept.ID)),
        'Frozen Test #10 (D31): GraphEngine MUST hide AI-Reviewer-approved concept from Read-only user who cannot read its backing source',
    );

    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const plainRes = await rv.RunView<{ ID: string; Name: string; Description: string | null }>(
        {
            EntityName: 'MJ: Graph Concepts',
            Fields: ['ID', 'Name', 'Description'],
            ExtraFilter: `[ID] = '${EscapeSQLString(ft10Concept.ID)}'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        readerUser,
    );
    Assert(plainRes.Success, `Frozen Test #10 plain RunView failed: ${plainRes.ErrorMessage}`);
    const plainJson = JSON.stringify(plainRes.Results);
    Assert(
        !plainJson.includes(secretTermName) && !plainJson.includes(secretTermDesc),
        'Frozen Test #10 (D31): plain RunView MUST NOT leak AI-Reviewer-approved concept name/description while PublishNonHumanApprovals=false',
    );
}

export async function VerifyW5P2D61D28D54(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    // D61 real path (Finding 591): Bylaws authority tier -> OrganizingPolicy -> RecordCanonProposal stamps PromotionRoute='Named Owner' and blocks auto-promotion!
    const bylawsConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            AuthorityTierID: lookups.BylawsAuthorityTierID,
            Name: `W5P2 D61 Bylaws Concept ${suffix}`,
            Description: 'Bylaws-tiered concept must route to Named Owner.',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const { Proposal: bylawsProp } = await createAIReviewedProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: bylawsConcept.ID,
        Title: bylawsConcept.Name,
        Claim: 'Bylaws organizing policy claim.',
        ProblemKey: `w5p2:d61:bylaws:${suffix}`,
        SourceTrustCeiling: 'Approved Canon',
        Sources: [{ Kind: 'GraphConcept', GraphConceptID: bylawsConcept.ID, Role: 'Bridge Node', TrustTier: 'Approved Canon' }],
        ProposerUser: proposer,
    });
    AssertEqual(bylawsProp.PromotionRoute, 'Named Owner', 'D61 real path: Bylaws authority tier must stamp PromotionRoute = Named Owner');
    AssertEqual((await ApplyAutomaticProposalPromotion({ Proposal: bylawsProp }, proposer, ctx.Provider)).Promoted, false, 'D61 real path: OrganizingPolicy must never auto-promote');

    // D61 real path: unbacked EmployeeStatement (single user, Note source, no document) stays Draft with ApprovalRequestID = null!
    const { Note: candidateNote } = await CreateWave5ThrowawayAgentAndNote(ctx, lookups, graph.ID, suffix, tracker);
    const empStmtConcept = await CreateWave5Concept(ctx, lookups, { GraphID: graph.ID, ConceptTypeID: lookups.TermConceptTypeID, Name: `W5P2 D61 EmployeeStmt ${suffix}`, Description: 'Single-user note statement.', Status: 'Proposed', Origin: 'Inferred' }, tracker);
    const empRecorded = await RecordCanonProposal(
        {
            ProposalType: 'Create Canon Concept',
            SamplerStrategy: 'Cross User Pattern',
            GraphID: graph.ID,
            Title: empStmtConcept.Name,
            Claim: 'Unbacked single-user employee statement.',
            Rationale: 'Single note without document backing.',
            ProblemKey: `w5p2:d61:emp:${suffix}`,
            SourceTrustCeiling: 'Verified Active',
            DistinctUserCount: 1,
            AppliedGraphConceptID: empStmtConcept.ID,
            Sources: [{ Kind: 'Note', NoteID: candidateNote.ID, Role: 'Other', TrustTier: 'Verified Active' }],
            ProposedPayload: { graphId: graph.ID, conceptId: empStmtConcept.ID },
            ReviewRequest: { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Create Canon Concept', GraphID: graph.ID, ConceptID: empStmtConcept.ID }), RequestForUserID: null },
        },
        proposer,
        ctx.Provider,
    );
    AssertEqual(empRecorded.Proposal.Status, 'Draft', 'D61 real path: unbacked EmployeeStatement must be held in Draft');
    AssertEqual(empRecorded.ApprovalRequestID, null, 'D61 real path: unbacked EmployeeStatement must NOT raise an ApprovalRequestID');

    // D28: Settling with 'Provisional' sets concept Status = 'Provisional' and stamps ReviewByDate on proposal
    const provConcept = await CreateWave5Concept(ctx, lookups, { GraphID: graph.ID, ConceptTypeID: lookups.TermConceptTypeID, Name: `W5P2 Provisional Term ${suffix}`, Description: 'Provisional term awaiting ratification.', Status: 'Proposed', Origin: 'Declared' }, tracker);
    const provRecorded = await RecordConceptProposalWithRequest(ctx, { GraphID: graph.ID, ConceptID: provConcept.ID, Title: provConcept.Name, Claim: 'Provisional term claim.', ProblemKey: `w5p2:provisional:${suffix}`, ProposingModelID: lookups.ModelAID, ProposerUser: proposer });
    const provProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, steward);
    Assert(await provProp.InnerLoad(CompositeKey.FromID(provRecorded.ProposalID)), 'D28: provisional proposal must load'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    const provSettled = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => SettleCanonProposal(provProp, 'Provisional', steward, ctx.Provider));
    AssertEqual(provSettled.Settled, true, 'D28: Provisional settlement must succeed');

    const provConceptAfter = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await provConceptAfter.InnerLoad(CompositeKey.FromID(provConcept.ID)), 'D28: provisional concept must reload'); // first-pk-ok: MJ: Graph Concepts single PK ID
    AssertEqual(provConceptAfter.Status, 'Provisional', 'D28: settling Provisional must set concept Status = Provisional');
    const [provPropAfter] = await FindProposalsForGraphConcept(provConcept.ID, ctx.User, ctx.Provider);
    AssertEqual(provPropAfter.Status, 'Applied', 'D28: provisional proposal must transition to Applied');
    Assert(provPropAfter.ReviewByDate != null, 'D28: settling Provisional must stamp ReviewByDate on proposal');

    // D54: Settling 'Promote To Canon' on MJ: AI Agent Notes marks IsCanonical=true + server stamps
    const noteProposal = await RecordCanonProposal(
        {
            ProposalType: 'Promote To Canon',
            SamplerStrategy: 'Cross User Pattern',
            GraphID: graph.ID,
            PrimaryScopeEntityID: lookups.GraphsEntityID,
            PrimaryScopeRecordID: graph.ID,
            Title: `Promote Note to Canon ${suffix}`,
            Claim: candidateNote.Note ?? `Candidate canonical note ${suffix}`,
            Rationale: 'Promote verified operational note to Canon (D54).',
            ProblemKey: `w5p2:d54:note:${suffix}`,
            SourceTrustCeiling: 'Verified Active',
            ProposingModelID: lookups.ModelAID,
            AppliedNoteID: candidateNote.ID,
            ProposedPayload: { graphId: graph.ID, noteId: candidateNote.ID, proposedByUserId: proposer.ID },
            ReviewRequest: { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Promote To Canon', GraphID: graph.ID }), RequestForUserID: null },
        },
        proposer,
        ctx.Provider,
    );
    Assert(Boolean(noteProposal.ApprovalRequestID), 'D54: Promote To Canon proposal must create ApprovalRequestID');
    const noteReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', steward);
    Assert(await noteReq.InnerLoad(CompositeKey.FromID(noteProposal.ApprovalRequestID!)), 'D54: Promote To Canon review request must load for steward'); // first-pk-ok: MJ: AI Agent Requests single PK ID
    noteReq.Status = 'Approved';
    const noteApproved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => noteReq.Save());
    Assert(noteApproved, `D54: steward approving Promote To Canon request must succeed: ${noteReq.LatestResult?.CompleteMessage ?? ''}`);

    const promotedNote = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', ctx.User);
    Assert(await promotedNote.InnerLoad(CompositeKey.FromID(candidateNote.ID)), 'D54: promoted note must reload from DB'); // first-pk-ok: MJ: AI Agent Notes single PK ID
    AssertEqual(promotedNote.IsCanonical, true, 'D54: settling Promote To Canon must set IsCanonical = true');
    AssertEqual(promotedNote.Status, 'Active', 'D54: settling Promote To Canon must set Status = Active');
    Assert(UUIDsEqual(promotedNote.CanonApprovedByUserID, steward.ID), 'D54: server must stamp CanonApprovedByUserID = steward.ID');
    Assert(promotedNote.CanonApprovedAt != null, 'D54: server must stamp CanonApprovedAt');
}
