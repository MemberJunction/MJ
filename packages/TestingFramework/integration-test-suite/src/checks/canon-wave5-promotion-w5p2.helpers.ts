/**
 * @fileoverview Modular verification helpers for Canon Wave 5 check `W5P2`
 * (Slice 5.3 + Frozen Tests #9, #10, #11, #12 + D28, D54, D61).
 *
 * Kept separate from `canon-wave5-promotion.checks.ts` so every file stays well under 1000 lines
 * and every function stays well under 180 lines.
 *
 * @module @memberjunction/integration-test-suite
 */

import { CompositeKey, RunView, ServerOperationScopeManager, type UserInfo } from '@memberjunction/core';
import {
    ApplyAutomaticProposalPromotion,
    EvaluateD32AutoApprovalBlock,
    EvaluatePromotionRoute,
    FindProposalsForGraphConcept,
    FormatDecisionClassKey,
    FormatNeutralProposalReviewRequestText,
    GraphEngine,
    IsProposalEligibleForApprovalOffering,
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
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { MJGraphDecisionClassEntityServer } from '@memberjunction/core-entities-server';
import { ReviewCanonProposalWithAI, type ICanonAIReviewerModel } from '@memberjunction/ai-agents';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';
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
    },
): Promise<MJAIAgentLearningCycleProposalEntity> {
    const recorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: opts.GraphID,
        ConceptID: opts.ConceptID,
        ProposalType: opts.ProposalType,
        Title: opts.Title,
        Claim: opts.Claim,
        ProblemKey: opts.ProblemKey,
        ProposingModelID: lookups.ModelA_ID,
        SourceTrustCeiling: opts.SourceTrustCeiling,
        Sources: opts.Sources,
        ProposerUser: opts.ProposerUser,
    });
    const proposal = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(
        await proposal.InnerLoad(CompositeKey.FromID(recorded.ProposalID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        `W5P2: failed loading recorded proposal '${recorded.ProposalID}'`,
    );
    await ReviewCanonProposalWithAI({
        Proposal: proposal,
        GraphID: opts.GraphID,
        ReviewerModelID: lookups.ModelB_ID,
        TargetSummary: opts.Title,
        ReviewerModel: CreateDeterministicReviewerModel(lookups.ModelB_ID, 'Independent AI reviewer approves'),
        BlindSampleRate: 0.0,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
    });
    return proposal;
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
    // Frozen Test #9 (D30): No MJ: Graph Decision Classes row -> defaults to 'Review' -> refuses auto-promotion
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
    const ft9Prop = await createAIReviewedProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: ft9Concept.ID,
        Title: ft9Concept.Name,
        Claim: 'FT9 term stays Proposed in Review mode.',
        ProblemKey: `w5p2:ft9:${suffix}`,
        SourceTrustCeiling: 'Approved Canon',
        ProposerUser: proposer,
    });
    const ft9Route = EvaluatePromotionRoute({
        ProposalType: ft9Prop.ProposalType,
        ConceptTypeName: 'Term',
        DecisionClassMode: defaultMode,
        SourceTrustCeiling: 'Approved Canon',
        ProposingModelID: lookups.ModelA_ID,
        AIReviewerModelID: lookups.ModelB_ID,
        AIReviewerDecision: 'Approve',
    });
    AssertEqual(ft9Route.CanAutoPromote, false, 'Frozen Test #9: EvaluatePromotionRoute must refuse auto-promote in Review mode');
    AssertEqual(ft9Route.PromotionRoute, 'Human', 'Frozen Test #9: Review mode must route to Human');

    const ft9Promo = await ApplyAutomaticProposalPromotion(
        { Proposal: ft9Prop, GraphID: graph.ID, ConceptTypeName: 'Term' },
        ctx.User,
        ctx.Provider,
    );
    AssertEqual(ft9Promo.Promoted, false, 'Frozen Test #9: ApplyAutomaticProposalPromotion must refuse in Review mode');
    const ft9Reloaded = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(
        await ft9Reloaded.InnerLoad(CompositeKey.FromID(ft9Concept.ID)), // first-pk-ok: MJ: Graph Concepts single PK ID
        'Frozen Test #9: concept must reload',
    );
    AssertEqual(ft9Reloaded.Status, 'Proposed', 'Frozen Test #9: concept must stay Proposed without a person');

    // Frozen Test #12 (D30/D41): MJGraphDecisionClassEntityServer direct-human + per-graph Approve gate
    Assert(Boolean(MJGraphDecisionClassEntityServer), 'MJGraphDecisionClassEntityServer class must be loaded');
    const termClassKey = FormatDecisionClassKey('Create Canon Concept', 'Term');

    const nonClientAttempt = await SaveDecisionClassRow(
        ctx,
        { GraphID: graph.ID, DecisionClass: termClassKey, Mode: 'Auto', ActingUser: ctx.User, InsideClientBoundary: false },
        tracker,
    );
    AssertEqual(nonClientAttempt.Saved, false, 'Frozen Test #12(a): creating Graph Decision Class outside client CRUD boundary must be refused');

    const agentWorkAttempt = await SaveDecisionClassRow(
        ctx,
        {
            GraphID: graph.ID,
            DecisionClass: termClassKey,
            Mode: 'Auto',
            ActingUser: steward,
            InsideClientBoundary: false,
            InsideServerWork: true,
        },
        tracker,
    );
    AssertEqual(agentWorkAttempt.Saved, false, 'Frozen Test #12(a): creating Graph Decision Class inside RunAsServerWork must be refused');

    const nonApproverAttempt = await SaveDecisionClassRow(
        ctx,
        { GraphID: graph.ID, DecisionClass: termClassKey, Mode: 'Auto', ActingUser: proposer, InsideClientBoundary: true },
        tracker,
    );
    AssertEqual(nonApproverAttempt.Saved, false, 'Frozen Test #12(b): direct client CRUD by user lacking Approve on graph must be refused');

    const stewardCreate = await SaveDecisionClassRow(
        ctx,
        { GraphID: graph.ID, DecisionClass: termClassKey, Mode: 'Auto', ActingUser: steward, InsideClientBoundary: true },
        tracker,
    );
    Assert(
        stewardCreate.Saved,
        `Frozen Test #12: steward holding Approve inside RunInClientCrudBoundary must succeed: ${stewardCreate.Entity.LatestResult?.CompleteMessage ?? ''}`,
    );

    const reloadedDc = await ctx.Provider.GetEntityObject<MJGraphDecisionClassEntity>('MJ: Graph Decision Classes', ctx.User);
    Assert(
        await reloadedDc.InnerLoad(CompositeKey.FromID(stewardCreate.Entity.ID)), // first-pk-ok: MJ: Graph Decision Classes single PK ID
        'Frozen Test #12: created decision class must reload from DB',
    );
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
        const res = await SaveDecisionClassRow(
            ctx,
            { GraphID: graph.ID, DecisionClass: decisionClass, Mode: 'Auto', ActingUser: steward, InsideClientBoundary: true },
            tracker,
        );
        Assert(res.Saved, `Frozen Test #11 setup: steward setting Auto on '${decisionClass}' must succeed`);
    }

    // 1. Policy concept
    const policyConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.PolicyConceptTypeID,
            Name: `W5P2 D32 Policy ${suffix}`,
            Description: 'Policy concepts can never auto-approve.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const policyProp = await createAIReviewedProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: policyConcept.ID,
        Title: policyConcept.Name,
        Claim: 'Policy claim blocked by D32.',
        ProblemKey: `w5p2:d32:policy:${suffix}`,
        SourceTrustCeiling: 'Approved Canon',
        ProposerUser: proposer,
    });
    AssertEqual(EvaluateD32AutoApprovalBlock({ ProposalType: 'Create Canon Concept', ConceptTypeName: 'Policy' }).Blocked, true, 'D32: Policy must block');
    const policyAuto = await ApplyAutomaticProposalPromotion(
        { Proposal: policyProp, GraphID: graph.ID, ConceptTypeName: 'Policy' },
        ctx.User,
        ctx.Provider,
    );
    AssertEqual(policyAuto.Promoted, false, 'Frozen Test #11(1): Policy concept must refuse auto-promotion even under Mode=Auto');

    // 2. Process concept
    const processConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.ProcessConceptTypeID,
            Name: `W5P2 D32 Process ${suffix}`,
            Description: 'Process concepts can never auto-approve.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const processProp = await createAIReviewedProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: processConcept.ID,
        Title: processConcept.Name,
        Claim: 'Process claim blocked by D32.',
        ProblemKey: `w5p2:d32:process:${suffix}`,
        SourceTrustCeiling: 'Approved Canon',
        ProposerUser: proposer,
    });
    AssertEqual(EvaluateD32AutoApprovalBlock({ ProposalType: 'Create Canon Concept', ConceptTypeName: 'Process' }).Blocked, true, 'D32: Process must block');
    const processAuto = await ApplyAutomaticProposalPromotion(
        { Proposal: processProp, GraphID: graph.ID, ConceptTypeName: 'Process' },
        ctx.User,
        ctx.Provider,
    );
    AssertEqual(processAuto.Promoted, false, 'Frozen Test #11(2): Process concept must refuse auto-promotion even under Mode=Auto');

    // 3. Untrusted External trust ceiling
    const untrustedConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D32 Untrusted ${suffix}`,
            Description: 'Untrusted External sources can never auto-approve.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const untrustedProp = await createAIReviewedProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: untrustedConcept.ID,
        Title: untrustedConcept.Name,
        Claim: 'Untrusted claim blocked by D32.',
        ProblemKey: `w5p2:d32:untrusted:${suffix}`,
        SourceTrustCeiling: 'Untrusted External',
        ProposerUser: proposer,
    });
    AssertEqual(
        EvaluateD32AutoApprovalBlock({ ProposalType: 'Create Canon Concept', ConceptTypeName: 'Term', SourceTrustCeiling: 'Untrusted External' }).Blocked,
        true,
        'D32: Untrusted External must block',
    );
    const untrustedAuto = await ApplyAutomaticProposalPromotion(
        { Proposal: untrustedProp, GraphID: graph.ID, ConceptTypeName: 'Term' },
        ctx.User,
        ctx.Provider,
    );
    AssertEqual(untrustedAuto.Promoted, false, 'Frozen Test #11(3): Untrusted External trust ceiling must refuse auto-promotion');

    // 4. External-audience graph not opted in + contradiction of approved concept
    const extConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D32 External ${suffix}`,
            Description: 'External-audience graph without opt-in and contradictions cannot auto-approve.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const extProp = await createAIReviewedProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: extConcept.ID,
        Title: extConcept.Name,
        Claim: 'External-audience claim blocked by D32.',
        ProblemKey: `w5p2:d32:external:${suffix}`,
        SourceTrustCeiling: 'Approved Canon',
        ProposerUser: proposer,
    });
    AssertEqual(
        EvaluateD32AutoApprovalBlock({
            ProposalType: 'Create Canon Concept',
            ConceptTypeName: 'Term',
            ExternalAudienceGraph: true,
            AllowAutoApprovalForExternalAudience: false,
        }).Blocked,
        true,
        'D32: ExternalAudienceGraph without opt-in must block',
    );
    const extAuto = await ApplyAutomaticProposalPromotion(
        {
            Proposal: extProp,
            GraphID: graph.ID,
            ConceptTypeName: 'Term',
            ExternalAudienceGraph: true,
            AllowAutoApprovalForExternalAudience: false,
        },
        ctx.User,
        ctx.Provider,
    );
    AssertEqual(extAuto.Promoted, false, 'Frozen Test #11(4): external-audience graph not opted in must refuse auto-promotion');

    AssertEqual(
        EvaluateD32AutoApprovalBlock({ ProposalType: 'Resolve Graph Contradiction', ContradictsApproved: true }).Blocked,
        true,
        'D32: contradiction of approved concept must block',
    );
    const contraAuto = await ApplyAutomaticProposalPromotion(
        { Proposal: extProp, GraphID: graph.ID, ConceptTypeName: 'Term', ContradictsApproved: true },
        ctx.User,
        ctx.Provider,
    );
    AssertEqual(contraAuto.Promoted, false, 'Frozen Test #11: contradicting an Approved concept must refuse auto-promotion');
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
    const privateArtifact = await CreateArtifactWithChunk(
        ctx,
        lookups.Wave3Seeds,
        contentSourceID,
        `W5P2 Private Backing Doc ${suffix}`,
        tracker.Cleanups,
    );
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
    const ft10Prop = await createAIReviewedProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: ft10Concept.ID,
        Title: secretTermName,
        Claim: secretTermDesc,
        ProblemKey: `w5p2:ft10:${suffix}`,
        SourceTrustCeiling: 'Verified Active',
        Sources: [
            {
                Kind: 'Record',
                EntityID: lookups.ChunksEntityID,
                RecordID: privateArtifact.ChunkID,
                Role: 'Other',
                TrustTier: 'Verified Active',
            },
        ],
        ProposerUser: proposer,
    });
    AssertEqual(graph.PublishNonHumanApprovals, false, 'Frozen Test #10: graph.PublishNonHumanApprovals must be false');

    const ft10Promo = await ApplyAutomaticProposalPromotion(
        { Proposal: ft10Prop, GraphID: graph.ID, ConceptTypeName: 'Term', PreferredNonHumanApprovalMode: 'AI Reviewer' },
        ctx.User,
        ctx.Provider,
    );
    AssertEqual(
        ft10Promo.Promoted,
        true,
        `Frozen Test #10: non-D32 Term under Mode=Auto must auto-promote (reasons=${JSON.stringify(ft10Promo.Route.Reasons)}, mode=${ft10Promo.Route.PromotionRoute}, reviewDecision=${String(ft10Prop.AIReviewerDecision)}, proposingModel=${String(ft10Prop.ProposingModelID)}, reviewerModel=${String(ft10Prop.AIReviewerModelID)})`,
    );
    AssertEqual(ft10Promo.TargetStatus, 'Approved', 'Frozen Test #10: target status must be Approved');
    AssertEqual(ft10Promo.ApprovalMode, 'AI Reviewer', 'Frozen Test #10: ApprovalMode must be AI Reviewer');

    const ft10Reloaded = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(
        await ft10Reloaded.InnerLoad(CompositeKey.FromID(ft10Concept.ID)), // first-pk-ok: MJ: Graph Concepts single PK ID
        'Frozen Test #10: promoted concept must reload',
    );
    AssertEqual(ft10Reloaded.Status, 'Approved', 'D42: concept Status must be Approved');
    AssertEqual(ft10Reloaded.ApprovalMode, 'AI Reviewer', 'D42: server must stamp ApprovalMode = AI Reviewer');
    AssertEqual(ft10Reloaded.ApprovedByUserID, null, 'D42: non-human approval must leave ApprovedByUserID = null');
    Assert(ft10Reloaded.ApprovedAt != null, 'D42: server must stamp ApprovedAt');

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
    // D61: OrganizingPolicy routes to Named Owner (stays Proposed) & EmployeeStatement backing gate
    const orgPolicyRoute = EvaluatePromotionRoute({
        ProposalType: 'Create Canon Concept',
        ConceptTypeName: 'Term',
        DecisionClassMode: 'Auto',
        SourceKind: 'OrganizingPolicy',
        SourceTrustCeiling: 'Approved Canon',
        ProposingModelID: lookups.ModelA_ID,
        AIReviewerModelID: lookups.ModelB_ID,
        AIReviewerDecision: 'Approve',
    });
    AssertEqual(orgPolicyRoute.CanAutoPromote, false, 'D61: OrganizingPolicy must never auto-promote');
    AssertEqual(orgPolicyRoute.PromotionRoute, 'Named Owner', 'D61: OrganizingPolicy must route to Named Owner');
    AssertEqual(orgPolicyRoute.TargetStatus, 'Proposed', 'D61: OrganizingPolicy must remain Proposed until designated approver signs off');

    AssertEqual(
        IsProposalEligibleForApprovalOffering({ SourceKind: 'EmployeeStatement', HasDocumentSource: false, DistinctUserCount: 1 }).Eligible,
        false,
        'D61: EmployeeStatement without document or >=2 distinct users must fail eligibility',
    );
    AssertEqual(
        IsProposalEligibleForApprovalOffering({ SourceKind: 'EmployeeStatement', HasDocumentSource: true, DistinctUserCount: 1 }).Eligible,
        true,
        'D61: EmployeeStatement with document source must be eligible',
    );
    AssertEqual(
        IsProposalEligibleForApprovalOffering({ SourceKind: 'EmployeeStatement', HasDocumentSource: false, DistinctUserCount: 2 }).Eligible,
        true,
        'D61: EmployeeStatement with DistinctUserCount >= 2 must be eligible',
    );

    // D28: Settling with 'Provisional' sets concept Status = 'Provisional' and stamps ReviewByDate on proposal
    const provConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 Provisional Term ${suffix}`,
            Description: 'Provisional term awaiting ratification.',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const provRecorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graph.ID,
        ConceptID: provConcept.ID,
        Title: provConcept.Name,
        Claim: 'Provisional term claim.',
        ProblemKey: `w5p2:provisional:${suffix}`,
        ProposingModelID: lookups.ModelA_ID,
        ProposerUser: proposer,
    });
    const provProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, steward);
    Assert(
        await provProp.InnerLoad(CompositeKey.FromID(provRecorded.ProposalID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        'D28: provisional proposal must load',
    );
    const provSettled = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
        SettleCanonProposal(provProp, 'Provisional', steward, ctx.Provider),
    );
    AssertEqual(provSettled.Settled, true, 'D28: Provisional settlement must succeed');

    const provConceptAfter = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(
        await provConceptAfter.InnerLoad(CompositeKey.FromID(provConcept.ID)), // first-pk-ok: MJ: Graph Concepts single PK ID
        'D28: provisional concept must reload',
    );
    AssertEqual(provConceptAfter.Status, 'Provisional', 'D28: settling Provisional must set concept Status = Provisional');
    const [provPropAfter] = await FindProposalsForGraphConcept(provConcept.ID, ctx.User, ctx.Provider);
    AssertEqual(provPropAfter.Status, 'Applied', 'D28: provisional proposal must transition to Applied');
    Assert(provPropAfter.ReviewByDate != null, 'D28: settling Provisional must stamp ReviewByDate on proposal');

    // D54: Settling 'Promote To Canon' on MJ: AI Agent Notes marks IsCanonical=true + server stamps
    const { Note: candidateNote } = await CreateWave5ThrowawayAgentAndNote(ctx, lookups, graph.ID, suffix, tracker);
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
            ProposingModelID: lookups.ModelA_ID,
            AppliedNoteID: candidateNote.ID,
            ProposedPayload: { graphId: graph.ID, noteId: candidateNote.ID, proposedByUserId: proposer.ID },
            ReviewRequest: {
                RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Promote To Canon', GraphID: graph.ID }),
                RequestForUserID: null,
            },
        },
        proposer,
        ctx.Provider,
    );
    Assert(Boolean(noteProposal.ApprovalRequestID), 'D54: Promote To Canon proposal must create ApprovalRequestID');
    const noteReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', steward);
    Assert(
        await noteReq.InnerLoad(CompositeKey.FromID(noteProposal.ApprovalRequestID!)), // first-pk-ok: MJ: AI Agent Requests single PK ID
        'D54: Promote To Canon review request must load for steward',
    );
    noteReq.Status = 'Approved';
    const noteApproved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => noteReq.Save());
    Assert(noteApproved, `D54: steward approving Promote To Canon request must succeed: ${noteReq.LatestResult?.CompleteMessage ?? ''}`);

    const promotedNote = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', ctx.User);
    Assert(
        await promotedNote.InnerLoad(CompositeKey.FromID(candidateNote.ID)), // first-pk-ok: MJ: AI Agent Notes single PK ID
        'D54: promoted note must reload from DB',
    );
    AssertEqual(promotedNote.IsCanonical, true, 'D54: settling Promote To Canon must set IsCanonical = true');
    AssertEqual(promotedNote.Status, 'Active', 'D54: settling Promote To Canon must set Status = Active');
    Assert(UUIDsEqual(promotedNote.CanonApprovedByUserID, steward.ID), 'D54: server must stamp CanonApprovedByUserID = steward.ID');
    Assert(promotedNote.CanonApprovedAt != null, 'D54: server must stamp CanonApprovedAt');
}
