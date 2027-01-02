/**
 * @fileoverview Frozen Test #11 (D32 hard floors for concepts AND edges) and D61 / D28 / D54
 * real-DB verification helpers for Canon Wave 5 check `W5P2`
 * (Findings 587, 590, 591, 634, 635, 636, 637, 640, 641, 642, 643).
 *
 * Every refusal uses the identical positive-control trusted source setup (varying ONLY the single
 * fact under test) and asserts the exact refusal reason in both `Route.Reasons` and
 * `LatestResult.CompleteMessage`.
 *
 * @module @memberjunction/integration-test-suite
 */

import { CompositeKey, RunView, ServerOperationScopeManager, type UserInfo } from '@memberjunction/core';
import {
    ApplyAutomaticProposalPromotion,
    FindProposalsForGraphConcept,
    FormatNeutralProposalReviewRequestText,
    GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS,
    GraphEngine,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
    SettleCanonProposal,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentNoteEntity,
    type MJAIAgentRequestEntity,
    type MJGraphConceptEntity,
    type MJGraphDecisionClassEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';
import {
    CreateWave5Concept,
    CreateWave5Edge,
    CreateWave5ThrowawayAgentAndNote,
    CreateWave5User,
    GrantWave5GraphPermission,
    RecordConceptProposalWithRequest,
    SaveDecisionClassRow,
    type Wave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';
import {
    AttemptRawConceptAutoApprovalSave,
    AttemptRawEdgeAutoApprovalSave,
    CreateAIReviewedConceptProposal,
    CreateAIReviewedEdgeProposal,
    CreateW5P2SourceChunk,
    type W5P2SharedControlSource,
} from './canon-wave5-promotion-w5p2.helpers';
import {
    VerifyFinding657LiveLocks,
    VerifyFinding658ProcessDocumentationProvisionalFirst,
    VerifyFinding662D32MatrixAndSourceKinds,
} from './canon-wave5-promotion-w5p2-matrix.helpers';

async function assertConceptD32Blocked(
    ctx: IntegrationCheckContext,
    conceptID: string,
    proposal: MJAIAgentLearningCycleProposalEntity,
    proposer: UserInfo,
    expectedPattern: RegExp,
    label: string,
): Promise<void> {
    const promo = await ApplyAutomaticProposalPromotion({ Proposal: proposal }, proposer, ctx.Provider);
    AssertEqual(promo.Promoted, false, `${label}: router MUST refuse auto-promotion`);
    const routeMsg = promo.Route.Reasons.join(' ');
    Assert(
        expectedPattern.test(routeMsg),
        `${label}: router refusal reason must match ${expectedPattern} (got: ${routeMsg})`,
    );
    const raw = await AttemptRawConceptAutoApprovalSave(ctx, conceptID, proposal.ID, proposer.ID);
    AssertEqual(raw.Saved, false, `${label}: raw MJGraphConceptEntityServer frame MUST refuse`);
    Assert(
        expectedPattern.test(raw.Message),
        `${label}: entity-server refusal message must match ${expectedPattern} (got: ${raw.Message})`,
    );
}

async function assertEdgeD32Blocked(
    ctx: IntegrationCheckContext,
    edgeID: string,
    proposal: MJAIAgentLearningCycleProposalEntity,
    proposer: UserInfo,
    expectedPattern: RegExp,
    label: string,
): Promise<void> {
    const promo = await ApplyAutomaticProposalPromotion({ Proposal: proposal }, proposer, ctx.Provider);
    AssertEqual(promo.Promoted, false, `${label}: router MUST refuse edge auto-promotion`);
    const routeMsg = promo.Route.Reasons.join(' ');
    Assert(
        expectedPattern.test(routeMsg),
        `${label}: router edge refusal reason must match ${expectedPattern} (got: ${routeMsg})`,
    );
    const raw = await AttemptRawEdgeAutoApprovalSave(ctx, edgeID, proposal.ID, proposer.ID);
    AssertEqual(raw.Saved, false, `${label}: raw MJGraphEdgeEntityServer frame MUST refuse`);
    Assert(
        expectedPattern.test(raw.Message),
        `${label}: edge entity-server refusal message must match ${expectedPattern} (got: ${raw.Message})`,
    );
}

/**
 * Verifies Frozen Test #11 (all 4 D32 hard floors on BOTH concepts AND edges + A43 Deprecated
 * target), using the identical trusted backing chunk as the positive control and varying only
 * one fact per case (Findings 587, 590, 634, 635, 637, 640, 641).
 */
export async function VerifyW5P2FrozenTest11D32Blocks(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    extOptInRow: MJGraphDecisionClassEntity,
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
        Assert(res.Saved, `FT #11 setup: steward setting Auto on '${decisionClass}' must succeed`);
    }

    // 1. Policy & Process concepts under Mode=Auto -> refused with exact concept-type D32 reason
    const policyConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.PolicyConceptTypeID,
            Name: `W5P2 D32 Policy ${suffix}`,
            Description: 'Policy concept blocked by D32.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const { Proposal: policyProp } = await CreateAIReviewedConceptProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: policyConcept.ID,
        Title: policyConcept.Name,
        Claim: 'Policy claim blocked by D32.',
        ProblemKey: `w5p2:d32:policy:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    await assertConceptD32Blocked(
        ctx,
        policyConcept.ID,
        policyProp,
        proposer,
        /D32 hard floor: concept type 'Policy'/i,
        'FT #11(1) Policy',
    );

    const processConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.ProcessConceptTypeID,
            Name: `W5P2 D32 Process ${suffix}`,
            Description: 'Process concept blocked by D32.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const { Proposal: processProp } = await CreateAIReviewedConceptProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: processConcept.ID,
        Title: processConcept.Name,
        Claim: 'Process claim blocked by D32.',
        ProblemKey: `w5p2:d32:process:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    await assertConceptD32Blocked(
        ctx,
        processConcept.ID,
        processProp,
        proposer,
        /D32 hard floor: concept type 'Process'/i,
        'FT #11(2) Process',
    );

    // 2. Real stored Untrusted External Content Source (Findings 634, 640 & 657) -> blocks BOTH concept AND edge!
    const untrustedRef = await verifyD32UntrustedStoredSource(ctx, lookups, graph, proposer, suffix, tracker);

    // 3. Real DB Contradicts AND Supersedes edges (including mixed-case UUIDs, Findings 635, 640 & 659) -> blocks concepts AND edges!
    const conflictRefs = await verifyD32ContradictsAndSupersedes(ctx, lookups, graph, trustedSource, proposer, suffix, tracker);

    // 4. External-audience fail-closed (missing row & Review) on BOTH concept AND edge + steward opt-in Auto (Findings 637, 640 & 662)!
    await verifyD32ExternalAudienceFailClosedAndOptIn(ctx, lookups, graph, trustedSource, extOptInRow, proposer, steward, suffix, tracker);

    // 5. Findings 662, 680, 686 & 696 matrix: ALL 5 D32 floors (Policy, Process, ResolveContradiction,
    //    stored Contradicts concept, stored Supersedes concept, stored Contradicts edge, Untrusted,
    //    ExternalAudience) across Policy approval mode, Auto With Audit, and PublishNonHumanApprovals=true
    //    (router + raw entity-server save), plus all 4 untrusted source kinds and live Use-permission refusal!
    await VerifyFinding662D32MatrixAndSourceKinds(
        ctx,
        lookups,
        graph,
        trustedSource,
        {
            Policy: { ConceptID: policyConcept.ID, Proposal: policyProp },
            Process: { ConceptID: processConcept.ID, Proposal: processProp },
            ContradictsConcept: conflictRefs.ContradictsConcept,
            SupersedesConcept: conflictRefs.SupersedesConcept,
            ContradictsEdge: conflictRefs.ContradictsEdge,
            Untrusted: untrustedRef,
        },
        proposer,
        steward,
        suffix,
        tracker,
    );

    // 6. Finding 590 (A43): Deprecated target concept MUST refuse auto-promotion
    await verifyA43DeprecatedRefused(ctx, lookups, graph, trustedSource, proposer, suffix, tracker);
}

async function verifyD32UntrustedStoredSource(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    proposer: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<{ readonly ConceptID: string; readonly Proposal: MJAIAgentLearningCycleProposalEntity }> {
    const untrustedSource = await CreateW5P2SourceChunk(
        ctx,
        lookups,
        `untrusted-${suffix}`,
        { Enabled: true, SourceTrustTier: 'Untrusted External' },
        tracker,
        [proposer],
    );
    // Finding 657: pass caller-forged TrustTier='Approved Canon' — server MUST derive & persist 'Untrusted External'!
    const forgedUntrustedInput = { ...untrustedSource.SourceInput, TrustTier: 'Approved Canon' as const };
    const untrustedConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D32 Untrusted ${suffix}`,
            Description: 'Backed by real stored Untrusted External Content Source.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const untrustedPeer = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D32 Untrusted Peer ${suffix}`,
            Description: 'Endpoint for untrusted edge.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const untrustedEdge = await CreateWave5Edge(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            EdgeTypeID: lookups.RelatedToEdgeTypeID,
            SourceConceptID: untrustedConcept.ID,
            TargetConceptID: untrustedPeer.ID,
            Status: 'Proposed',
        },
        tracker,
    );
    const { Proposal: untrustedProp } = await CreateAIReviewedConceptProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: untrustedConcept.ID,
        Title: untrustedConcept.Name,
        Claim: 'Claim from real stored Untrusted External source.',
        ProblemKey: `w5p2:d32:untrusted:${suffix}`,
        Sources: [forgedUntrustedInput],
        ProposerUser: proposer,
    });
    AssertEqual(untrustedProp.SourceTrustCeiling, 'Untrusted External', 'Finding 634: server must derive Untrusted External from stored Content Source');
    const srcRv = RunView.FromMetadataProvider(ctx.Provider);
    const storedSrcRes = await srcRv.RunView<{ TrustTierAtSnapshot: string | null }>(
        {
            EntityName: 'MJ: AI Agent Learning Cycle Proposal Sources',
            Fields: ['TrustTierAtSnapshot'],
            ExtraFilter: `[ProposalID] = '${untrustedProp.ID}'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User,
    );
    Assert(storedSrcRes.Success && storedSrcRes.Results.length === 1, 'Finding 657: stored proposal source row must load');
    AssertEqual(
        storedSrcRes.Results[0].TrustTierAtSnapshot,
        'Untrusted External',
        'Finding 657: TrustTierAtSnapshot must store server-derived Untrusted External (ignoring forged Approved Canon)',
    );
    await assertConceptD32Blocked(ctx, untrustedConcept.ID, untrustedProp, proposer, /Untrusted External/i, 'FT #11(3) Untrusted concept');

    const { Proposal: untrustedEdgeProp } = await CreateAIReviewedEdgeProposal(ctx, lookups, {
        GraphID: graph.ID,
        EdgeID: untrustedEdge.ID,
        Title: `Untrusted Edge ${suffix}`,
        Claim: 'Edge from real stored Untrusted External source.',
        ProblemKey: `w5p2:d32:untrusted-edge:${suffix}`,
        Sources: [forgedUntrustedInput],
        ProposerUser: proposer,
    });
    await assertEdgeD32Blocked(ctx, untrustedEdge.ID, untrustedEdgeProp, proposer, /Untrusted External/i, 'FT #11(3) Untrusted edge');
    return { ConceptID: untrustedConcept.ID, Proposal: untrustedProp };
}

async function verifyD32ContradictsAndSupersedes(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<{
    readonly ContradictsConcept: { readonly ConceptID: string; readonly Proposal: MJAIAgentLearningCycleProposalEntity };
    readonly SupersedesConcept: { readonly ConceptID: string; readonly Proposal: MJAIAgentLearningCycleProposalEntity };
    readonly ContradictsEdge: { readonly EdgeID: string; readonly Proposal: MJAIAgentLearningCycleProposalEntity };
}> {
    const approvedConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 Approved Baseline ${suffix}`,
            Description: 'Approved baseline for Contradicts & Supersedes checks.',
            Status: 'Approved',
            Origin: 'Declared',
        },
        tracker,
    );

    // Contradicts (concept AND edge)
    const contraConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D32 Contradicting ${suffix}`,
            Description: 'Contradicts Approved baseline via real DB edge.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    // Finding 659: store opposite-cased UUID strings in polymorphic SourceRecordID / TargetRecordID
    // to prove PG case-sensitive string comparisons cannot miss Contradicts edges!
    const contraEdge = await CreateWave5Edge(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            EdgeTypeID: lookups.ContradictsEdgeTypeID,
            SourceConceptID: contraConcept.ID.toUpperCase(),
            TargetConceptID: approvedConcept.ID.toLowerCase(),
            Status: 'Proposed',
        },
        tracker,
    );
    const { Proposal: contraProp } = await CreateAIReviewedConceptProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: contraConcept.ID,
        Title: contraConcept.Name,
        Claim: 'Contradicting approved concept.',
        ProblemKey: `w5p2:d32:contra:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    await assertConceptD32Blocked(ctx, contraConcept.ID, contraProp, proposer, /contradicting or superseding/i, 'FT #11(4a) Contradicts concept');

    const { Proposal: contraEdgeProp } = await CreateAIReviewedEdgeProposal(ctx, lookups, {
        GraphID: graph.ID,
        EdgeID: contraEdge.ID,
        Title: `Contradicts Edge ${suffix}`,
        Claim: 'Contradicts edge touching approved concept.',
        ProblemKey: `w5p2:d32:contra-edge:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    await assertEdgeD32Blocked(ctx, contraEdge.ID, contraEdgeProp, proposer, /contradicting or superseding/i, 'FT #11(4b) Contradicts edge');

    // Supersedes (Finding 635 & 640 — concept AND edge)
    const supConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D32 Superseding ${suffix}`,
            Description: 'Supersedes Approved baseline via real DB Supersedes edge.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const supEdge = await CreateWave5Edge(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            EdgeTypeID: lookups.SupersedesEdgeTypeID,
            SourceConceptID: supConcept.ID,
            TargetConceptID: approvedConcept.ID,
            Status: 'Proposed',
        },
        tracker,
    );
    const { Proposal: supProp } = await CreateAIReviewedConceptProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: supConcept.ID,
        Title: supConcept.Name,
        Claim: 'Supersedes approved concept via Supersedes edge.',
        ProblemKey: `w5p2:d32:supersedes:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    await assertConceptD32Blocked(ctx, supConcept.ID, supProp, proposer, /contradicting or superseding/i, 'FT #11(4c) Supersedes concept');

    const { Proposal: supEdgeProp } = await CreateAIReviewedEdgeProposal(ctx, lookups, {
        GraphID: graph.ID,
        EdgeID: supEdge.ID,
        Title: `Supersedes Edge ${suffix}`,
        Claim: 'Supersedes edge touching approved concept.',
        ProblemKey: `w5p2:d32:supersedes-edge:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    await assertEdgeD32Blocked(ctx, supEdge.ID, supEdgeProp, proposer, /contradicting or superseding/i, 'FT #11(4d) Supersedes edge');
    return {
        ContradictsConcept: { ConceptID: contraConcept.ID, Proposal: contraProp },
        SupersedesConcept: { ConceptID: supConcept.ID, Proposal: supProp },
        ContradictsEdge: { EdgeID: contraEdge.ID, Proposal: contraEdgeProp },
    };
}

async function verifyD32ExternalAudienceFailClosedAndOptIn(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    extOptInRow: MJGraphDecisionClassEntity,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const extConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D32 External ${suffix}`,
            Description: 'Tests Graph:ExternalAudience fail-closed missing/Review and steward opt-in Auto.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const { Proposal: extProp } = await CreateAIReviewedConceptProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: extConcept.ID,
        Title: extConcept.Name,
        Claim: 'External-audience claim.',
        ProblemKey: `w5p2:d32:external:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });

    const extPeer = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D32 External Peer ${suffix}`,
            Description: 'Endpoint for external-audience Edge check (Finding 662).',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const extEdge = await CreateWave5Edge(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            EdgeTypeID: lookups.RelatedToEdgeTypeID,
            SourceConceptID: extConcept.ID,
            TargetConceptID: extPeer.ID,
            Status: 'Proposed',
        },
        tracker,
    );
    const { Proposal: extEdgeProp } = await CreateAIReviewedEdgeProposal(ctx, lookups, {
        GraphID: graph.ID,
        EdgeID: extEdge.ID,
        Title: `W5P2 D32 External Edge ${suffix}`,
        Claim: 'External-audience edge claim.',
        ProblemKey: `w5p2:d32:external-edge:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });

    // (a) Mode = 'Review' -> blocked with external-audience reason on BOTH concept AND edge (Finding 662)
    const rowHandle = await ctx.Provider.GetEntityObject<MJGraphDecisionClassEntity>('MJ: Graph Decision Classes', steward);
    Assert(await rowHandle.InnerLoad(CompositeKey.FromID(extOptInRow.ID)), 'FT #11(5): Graph:ExternalAudience must reload'); // first-pk-ok: MJ: Graph Decision Classes single PK ID
    rowHandle.Mode = 'Review';
    Assert(
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => rowHandle.Save()),
        'FT #11(5): steward switching Graph:ExternalAudience to Review must succeed',
    );
    await assertConceptD32Blocked(ctx, extConcept.ID, extProp, proposer, /external-audience/i, 'FT #11(5a) ExternalAudience=Review concept');
    await assertEdgeD32Blocked(ctx, extEdge.ID, extEdgeProp, proposer, /external-audience/i, 'FT #11(5a) ExternalAudience=Review edge');

    // (b) Missing Graph:ExternalAudience row -> STILL blocked (fail closed per A44 / Finding 637 & 662!)
    Assert(
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => rowHandle.Delete()),
        'FT #11(5): steward deleting Graph:ExternalAudience row must succeed',
    );
    await assertConceptD32Blocked(ctx, extConcept.ID, extProp, proposer, /external-audience/i, 'FT #11(5b) Missing ExternalAudience concept');
    await assertEdgeD32Blocked(ctx, extEdge.ID, extEdgeProp, proposer, /external-audience/i, 'FT #11(5b) Missing ExternalAudience edge');

    // (c) Steward re-adds Graph:ExternalAudience = 'Auto' -> SAME concept & edge NOW SUCCEED (proves opt-in unlocks!)
    const reOptIn = await SaveDecisionClassRow(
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
    Assert(reOptIn.Saved, 'FT #11(5c): steward saving Graph:ExternalAudience=Auto must succeed on both PG and SQL Server');
    const unlocked = await ApplyAutomaticProposalPromotion({ Proposal: extProp }, proposer, ctx.Provider);
    AssertEqual(unlocked.Promoted, true, 'FT #11(5c): steward opt-in Graph:ExternalAudience=Auto MUST unlock the same concept');
    const unlockedEdge = await ApplyAutomaticProposalPromotion({ Proposal: extEdgeProp }, proposer, ctx.Provider);
    AssertEqual(unlockedEdge.Promoted, true, 'FT #11(5c): steward opt-in Graph:ExternalAudience=Auto MUST unlock the same edge');
}

async function verifyA43DeprecatedRefused(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const depConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 Deprecated Target ${suffix}`,
            Description: 'Deprecated target must never resurrect via auto-promotion.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const { Proposal: depProp } = await CreateAIReviewedConceptProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: depConcept.ID,
        Title: depConcept.Name,
        Claim: 'Must not resurrect Deprecated concept.',
        ProblemKey: `w5p2:a43:dep:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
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
    const depRaw = await AttemptRawConceptAutoApprovalSave(ctx, depConcept.ID, depProp.ID, proposer.ID);
    AssertEqual(depRaw.Saved, false, 'Finding 590 (A43): raw entity-server frame MUST refuse Deprecated target');
    Assert(depRaw.Message.includes('Deprecated'), `Finding 590 (A43): raw refusal must mention Deprecated (got: ${depRaw.Message})`);
}

/**
 * Verifies real D61 "done when" clauses (Findings 636 & 642), D28 Provisional + ReviewByDate,
 * and D54 Promote To Canon on `MJ: AI Agent Notes`.
 */
export async function VerifyW5P2D61D28D54(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    await verifyD61OrganizingPolicyDesignatedApprover(ctx, lookups, graph, proposer, steward, suffix, tracker);
    await VerifyFinding658ProcessDocumentationProvisionalFirst(ctx, lookups, graph, proposer, steward, suffix, tracker);
    const { Note: candidateNote, HeldDraftProposalID } = await verifyD61EmployeeStatementHoldAndCounterCases(
        ctx,
        lookups,
        graph,
        trustedSource,
        proposer,
        suffix,
        tracker,
    );
    await VerifyFinding657LiveLocks(ctx, lookups, graph, HeldDraftProposalID, proposer, steward, suffix, tracker);
    await verifyD28ProvisionalAndD54NotePromotion(ctx, lookups, graph, trustedSource, candidateNote, proposer, steward, suffix, tracker);
}

async function verifyD61OrganizingPolicyDesignatedApprover(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const designatedApprover = await CreateWave5User(
        ctx,
        lookups.DeveloperRoleID,
        'Developer',
        'W5P2 DesignatedApprover',
        suffix,
        tracker,
    );
    await GrantWave5GraphPermission(ctx, graph.ID, designatedApprover.ID, 'Approve', tracker);

    // 1. OrganizingPolicy Content Source WITH configured SourceApproverUserID -> refuses other Approve steward, succeeds for designated approver!
    const orgSource = await CreateW5P2SourceChunk(
        ctx,
        lookups,
        `org-policy-${suffix}`,
        {
            Enabled: true,
            SourceKind: 'OrganizingPolicy',
            SourceTrustTier: 'Approved Canon',
            SourceApproverUserID: designatedApprover.ID,
        },
        tracker,
        [proposer],
    );
    const orgConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D61 OrgPolicy Concept ${suffix}`,
            Description: 'Governed by OrganizingPolicy Content Source with designated approver.',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const { Proposal: orgProp } = await CreateAIReviewedConceptProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: orgConcept.ID,
        Title: orgConcept.Name,
        Claim: 'OrganizingPolicy claim requiring designated approver.',
        ProblemKey: `w5p2:d61:org:${suffix}`,
        Sources: [orgSource.SourceInput],
        ProposerUser: proposer,
    });
    AssertEqual(orgProp.PromotionRoute, 'Named Owner', 'D61: OrganizingPolicy Content Source must stamp PromotionRoute = Named Owner');
    const orgPromo = await ApplyAutomaticProposalPromotion({ Proposal: orgProp }, proposer, ctx.Provider);
    AssertEqual(orgPromo.Promoted, false, 'D61: OrganizingPolicy must never auto-promote');
    Assert(
        /OrganizingPolicy|Named Owner/i.test(orgPromo.Route.Reasons.join(' ')),
        `D61 Finding 660: OrganizingPolicy auto-promotion refusal must cite OrganizingPolicy/Named Owner (got: ${orgPromo.Route.Reasons.join(' ')})`,
    );

    // Non-designated steward (who DOES hold Approve on graph!) MUST be refused
    let nonDesignatedErr = '';
    try {
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            SettleCanonProposal(orgProp, 'Approved', steward, ctx.Provider),
        );
    } catch (err: unknown) {
        nonDesignatedErr = err instanceof Error ? err.message : String(err);
    }
    Assert(
        nonDesignatedErr.includes('not a designated source approver'),
        `D61 Finding 642: non-designated Approve steward MUST be refused (got: ${nonDesignatedErr})`,
    );

    // Designated approver MUST succeed!
    const settledByDesignated = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
        SettleCanonProposal(orgProp, 'Approved', designatedApprover, ctx.Provider),
    );
    AssertEqual(settledByDesignated.Settled, true, 'D61 Finding 642: designated source approver MUST settle OrganizingPolicy proposal');

    // 2. OrganizingPolicy Content Source with NO approver configured -> refused with steward guidance (Finding 636)!
    const unsetApproverSource = await CreateW5P2SourceChunk(
        ctx,
        lookups,
        `org-unset-${suffix}`,
        { Enabled: true, SourceKind: 'OrganizingPolicy', SourceTrustTier: 'Approved Canon' },
        tracker,
        [proposer],
    );
    const unsetConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D61 UnsetApprover ${suffix}`,
            Description: 'OrganizingPolicy without configured approver.',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const { Proposal: unsetProp } = await CreateAIReviewedConceptProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: unsetConcept.ID,
        Title: unsetConcept.Name,
        Claim: 'OrganizingPolicy without approver must refuse until configured.',
        ProblemKey: `w5p2:d61:org-unset:${suffix}`,
        Sources: [unsetApproverSource.SourceInput],
        ProposerUser: proposer,
    });
    let unsetErr = '';
    try {
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            SettleCanonProposal(unsetProp, 'Approved', steward, ctx.Provider),
        );
    } catch (err: unknown) {
        unsetErr = err instanceof Error ? err.message : String(err);
    }
    Assert(
        unsetErr.includes('SourceApproverUserID') && unsetErr.includes('SourceApproverRoleID'),
        `D61 Finding 636: unset OrganizingPolicy approver MUST refuse with config instructions (got: ${unsetErr})`,
    );
}

async function verifyD61EmployeeStatementHoldAndCounterCases(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<{ readonly Note: MJAIAgentNoteEntity; readonly HeldDraftProposalID: string }> {
    // Non-approver control: verify the shared Use-only proposer (`Type = 'User'`) strictly lacks
    // graph Approve authority while serving as the first ordinary-user note author below.
    AssertEqual(
        await GraphEngine.Instance.CanUserApproveGraph(proposer, graph.ID, ctx.Provider),
        false,
        'W5P2 precondition: Use-only proposer must NOT hold graph Approve authority',
    );

    const secondEmployee = await CreateWave5User(
        ctx,
        lookups.DeveloperRoleID,
        'Developer',
        'W5P2 SecondEmployee',
        suffix,
        tracker,
    );
    // F-03 (UI: Accessible AI Agent Notes) restricts cross-user reads of personal notes to
    // Owner/System. Reuse the existing `ctx.User` (System) as the cross-user synthesizer caller
    // (avoiding creating any temporary Owner account that last-Owner delete guards could block),
    // while keeping ordinary `Type = 'User'` accounts (`proposer` and `secondEmployee`) as the
    // distinct stored note authors and `proposer` as the verified non-approver settlement control.
    const { Note: noteUser1 } = await CreateWave5ThrowawayAgentAndNote(
        ctx,
        lookups,
        graph.ID,
        `${suffix}-u1`,
        tracker,
        proposer.ID,
        'Pending',
        proposer,
    );
    // Finding 658: Note created by SAME proposer with spoofed UserID = secondEmployee.ID MUST still count as 1 creator!
    const { Note: noteSpoofedScope } = await CreateWave5ThrowawayAgentAndNote(
        ctx,
        lookups,
        graph.ID,
        `${suffix}-spoof`,
        tracker,
        secondEmployee.ID,
        'Active',
        proposer,
    );
    // Real second note created by secondEmployee (recorded in MJ: Record Changes as secondEmployee.ID!)
    const { Note: noteUser2 } = await CreateWave5ThrowawayAgentAndNote(
        ctx,
        lookups,
        graph.ID,
        `${suffix}-u2`,
        tracker,
        secondEmployee.ID,
        'Active',
        secondEmployee,
    );

    const empConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D61 EmployeeStmt ${suffix}`,
            Description: 'Single-user note statement.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );

    // (a) Two notes created by SAME user (second has spoofed note.UserID!) + spoofed DistinctUserCount: 5 -> STILL DistinctUserCount=1 & Draft!
    const empHeld = await RecordCanonProposal(
        {
            ProposalType: 'Create Canon Concept',
            SamplerStrategy: 'Cross User Pattern',
            GraphID: graph.ID,
            Title: empConcept.Name,
            Claim: 'Unbacked single-user employee statement.',
            Rationale: 'Single creator with spoofed note.UserID scope.',
            ProblemKey: `w5p2:d61:emp-held:${suffix}`,
            SourceTrustCeiling: 'Approved Canon',
            DistinctUserCount: 5, // Spoofed — server MUST count real MJ: Record Changes Create UserIDs (= 1)
            AppliedGraphConceptID: empConcept.ID,
            Sources: [
                { Kind: 'Note', NoteID: noteUser1.ID, Role: 'Other', TrustTier: 'Verified Active' },
                { Kind: 'Note', NoteID: noteSpoofedScope.ID, Role: 'Other', TrustTier: 'Verified Active' },
            ],
            ProposedPayload: { graphId: graph.ID, conceptId: empConcept.ID },
            ReviewRequest: {
                RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                RequestText: FormatNeutralProposalReviewRequestText({
                    ProposalType: 'Create Canon Concept',
                    GraphID: graph.ID,
                    ConceptID: empConcept.ID,
                }),
                RequestForUserID: null,
            },
        },
        ctx.User,
        ctx.Provider,
    );
    AssertEqual(empHeld.Proposal.Status, 'Draft', 'D61 Finding 658: spoofed note.UserID by single creator MUST stay held in Draft');
    AssertEqual(empHeld.Proposal.DistinctUserCount, 1, 'D61 Finding 658: server must derive real DistinctUserCount=1 from RecordChanges Create UserID');
    AssertEqual(empHeld.ApprovalRequestID, null, 'D61: held EmployeeStatement must NOT raise an ApprovalRequestID');

    // Client attempting Draft -> Awaiting Approval on held EmployeeStatement MUST be refused by entity server!
    const heldRow = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(await heldRow.InnerLoad(CompositeKey.FromID(empHeld.ProposalID)), 'D61: held Draft must reload'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    heldRow.Status = 'Awaiting Approval';
    const bypassSubmit = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => heldRow.Save());
    AssertEqual(bypassSubmit, false, 'D61 Finding 636: client submitting unbacked EmployeeStatement Draft -> Awaiting Approval MUST be refused');
    Assert(
        /distinct users|document backing|D61/i.test(heldRow.LatestResult?.CompleteMessage ?? ''),
        `D61 Finding 636: refusal must explain D61 offering hold (got: ${heldRow.LatestResult?.CompleteMessage ?? ''})`,
    );

    // (b) Counter-case 1 (Finding 642): same Note + real document chunk -> OFFERED!
    const empWithDoc = await RecordCanonProposal(
        {
            ProposalType: 'Create Canon Concept',
            SamplerStrategy: 'Cross User Pattern',
            GraphID: graph.ID,
            Title: `${empConcept.Name} WithDoc`,
            Claim: 'Employee statement backed by real document chunk.',
            Rationale: 'Backed by Content Item Chunk.',
            ProblemKey: `w5p2:d61:emp-doc:${suffix}`,
            SourceTrustCeiling: 'Verified Active',
            AppliedGraphConceptID: empConcept.ID,
            Sources: [
                { Kind: 'Note', NoteID: noteUser1.ID, Role: 'Other', TrustTier: 'Verified Active' },
                trustedSource.SourceInput,
            ],
            ProposedPayload: { graphId: graph.ID, conceptId: empConcept.ID },
            ReviewRequest: {
                RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                RequestText: FormatNeutralProposalReviewRequestText({
                    ProposalType: 'Create Canon Concept',
                    GraphID: graph.ID,
                    ConceptID: empConcept.ID,
                }),
                RequestForUserID: null,
            },
        },
        ctx.User,
        ctx.Provider,
    );
    AssertEqual(empWithDoc.Proposal.Status, 'Awaiting Approval', 'D61 Finding 642: Note + document chunk MUST be offered');
    Assert(Boolean(empWithDoc.ApprovalRequestID), 'D61 Finding 642: document-backed EmployeeStatement MUST create ApprovalRequestID');

    // (c) Counter-case 2 (Finding 642): 2 Notes from 2 REAL distinct users -> OFFERED!
    const empTwoUsers = await RecordCanonProposal(
        {
            ProposalType: 'Create Canon Concept',
            SamplerStrategy: 'Cross User Pattern',
            GraphID: graph.ID,
            Title: `${empConcept.Name} TwoUsers`,
            Claim: 'Employee statement corroborated by 2 real distinct users.',
            Rationale: 'Corroborated by 2 users.',
            ProblemKey: `w5p2:d61:emp-2u:${suffix}`,
            SourceTrustCeiling: 'Verified Active',
            AppliedGraphConceptID: empConcept.ID,
            Sources: [
                { Kind: 'Note', NoteID: noteUser1.ID, Role: 'Other', TrustTier: 'Verified Active' },
                { Kind: 'Note', NoteID: noteUser2.ID, Role: 'Other', TrustTier: 'Verified Active' },
            ],
            ProposedPayload: { graphId: graph.ID, conceptId: empConcept.ID },
            ReviewRequest: {
                RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                RequestText: FormatNeutralProposalReviewRequestText({
                    ProposalType: 'Create Canon Concept',
                    GraphID: graph.ID,
                    ConceptID: empConcept.ID,
                }),
                RequestForUserID: null,
            },
        },
        ctx.User,
        ctx.Provider,
    );
    AssertEqual(empTwoUsers.Proposal.Status, 'Awaiting Approval', 'D61 Finding 642: 2 real distinct users MUST offer EmployeeStatement');
    AssertEqual(empTwoUsers.Proposal.DistinctUserCount, 2, 'D61 Finding 642: server must count DistinctUserCount=2 from 2 stored Notes');
    Assert(Boolean(empTwoUsers.ApprovalRequestID), 'D61 Finding 642: 2-user EmployeeStatement MUST create ApprovalRequestID');

    // Non-approver control MUST be refused settling the offered cross-user proposal with the exact
    // missing-Approve refusal, leaving the persisted proposal untouched in 'Awaiting Approval'.
    let nonApproverSettleErr = '';
    try {
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            SettleCanonProposal(empTwoUsers.Proposal, 'Approved', proposer, ctx.Provider),
        );
    } catch (err: unknown) {
        nonApproverSettleErr = err instanceof Error ? err.message : String(err);
    }
    Assert(
        /lacks Approve permission on graph/i.test(nonApproverSettleErr),
        `W5P2 non-approver control: Use-only proposer MUST be refused approving with missing-Approve error (got: '${nonApproverSettleErr}')`,
    );
    const reloadedUnsettled = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        PROPOSAL_LEDGER_ENTITY,
        ctx.User,
    );
    Assert(
        await reloadedUnsettled.InnerLoad(CompositeKey.FromID(empTwoUsers.ProposalID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        'W5P2 non-approver control: failed reloading persisted cross-user proposal after refusal',
    );
    AssertEqual(
        reloadedUnsettled.Status,
        'Awaiting Approval',
        'W5P2 non-approver control: refused settlement MUST leave persisted proposal in Awaiting Approval',
    );

    return { Note: noteUser1, HeldDraftProposalID: empHeld.ProposalID };
}

async function verifyD28ProvisionalAndD54NotePromotion(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    candidateNote: MJAIAgentNoteEntity,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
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
        ProposingModelID: lookups.ModelAID,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    const provProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        PROPOSAL_LEDGER_ENTITY,
        steward,
    );
    Assert(await provProp.InnerLoad(CompositeKey.FromID(provRecorded.ProposalID)), 'D28: provisional proposal must load'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    const provSettled = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
        SettleCanonProposal(provProp, 'Provisional', steward, ctx.Provider),
    );
    AssertEqual(provSettled.Settled, true, 'D28: Provisional settlement must succeed');

    const provConceptAfter = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await provConceptAfter.InnerLoad(CompositeKey.FromID(provConcept.ID)), 'D28: provisional concept must reload'); // first-pk-ok: MJ: Graph Concepts single PK ID
    AssertEqual(provConceptAfter.Status, 'Provisional', 'D28: settling Provisional must set concept Status = Provisional');
    const [provPropAfter] = await FindProposalsForGraphConcept(provConcept.ID, ctx.User, ctx.Provider);
    AssertEqual(provPropAfter.Status, 'Applied', 'D28: provisional proposal must transition to Applied');
    Assert(provPropAfter.ReviewByDate != null, 'D28: settling Provisional must stamp ReviewByDate');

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
            Sources: [trustedSource.SourceInput],
            ProposedPayload: { graphId: graph.ID, noteId: candidateNote.ID, proposedByUserId: proposer.ID },
            ReviewRequest: {
                RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                RequestText: FormatNeutralProposalReviewRequestText({
                    ProposalType: 'Promote To Canon',
                    GraphID: graph.ID,
                }),
                RequestForUserID: null,
            },
        },
        proposer,
        ctx.Provider,
    );
    Assert(Boolean(noteProposal.ApprovalRequestID), 'D54: Promote To Canon proposal must create ApprovalRequestID');
    const noteReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', steward);
    Assert(await noteReq.InnerLoad(CompositeKey.FromID(noteProposal.ApprovalRequestID!)), 'D54: review request must load'); // first-pk-ok: MJ: AI Agent Requests single PK ID
    noteReq.Status = 'Approved';
    const noteApproved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => noteReq.Save());
    Assert(noteApproved, `D54: steward approving Promote To Canon request must succeed: ${noteReq.LatestResult?.CompleteMessage ?? ''}`);

    const promotedNote = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', ctx.User);
    Assert(await promotedNote.InnerLoad(CompositeKey.FromID(candidateNote.ID)), 'D54: promoted note must reload'); // first-pk-ok: MJ: AI Agent Notes single PK ID
    AssertEqual(promotedNote.IsCanonical, true, 'D54: settling Promote To Canon must set IsCanonical = true');
    AssertEqual(promotedNote.Status, 'Active', 'D54: settling Promote To Canon must set Status = Active');
    Assert(UUIDsEqual(promotedNote.CanonApprovedByUserID, steward.ID), 'D54: server must stamp CanonApprovedByUserID');
    Assert(promotedNote.CanonApprovedAt != null, 'D54: server must stamp CanonApprovedAt');
}
