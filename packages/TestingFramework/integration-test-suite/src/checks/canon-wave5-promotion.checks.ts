/**
 * @fileoverview Integration check bundle `'canon-wave5-promotion'` (`IT218`) — Real-database
 * deterministic verification for Canon Factory Run Wave 5 Slices 5.1–5.6 and Frozen Tests
 * #9, #10, #11, #12 on BOTH SQL Server and PostgreSQL:
 *
 * - `W5P1` (Slices 5.1 & 5.2 — D29, D33, D41): Real-path `RecordCanonProposal` automatic D29
 *   Impact/Confidence stamping (`Term` vs `Policy` impact ordering, deterministic score replay,
 *   Draft rescore preserving asserted `ExtractionConfidence`, server-only score tamper refusal),
 *   strict AI Reviewer model separation (`AIReviewerModelID !== ProposingModelID`) using 2 real
 *   active `MJ: AI Models` rows, structured `ReviewBrief` JSON persistence, D41 blind-recommendation
 *   sampling guard, `RecordHumanOverrule`, and `LoadOverruleCalibrationContext` (local few-shot
 *   overrules + counts-only cross-graph stats with zero proposal text leak).
 * - `W5P2` (Slice 5.3 + Frozen Tests #9, #10, #11, #12 — D28, D30, D31, D32, D41, D42, D54, D61):
 *   Default `'Review'` mode refusal (FT #9), `MJGraphDecisionClassEntityServer` direct-human +
 *   per-graph `Approve` enforcement and audit stamps (FT #12), all 4 D32 hard-floor auto-approval
 *   blocks (FT #11), governed `AI Reviewer` auto-promotion keeping D31 source-permission binding
 *   when `PublishNonHumanApprovals = false` (FT #10), plus D61 (`OrganizingPolicy` /
 *   `EmployeeStatement`), D28 (`Provisional` + `ReviewByDate`), and D54 (`Promote To Canon` on
 *   `MJ: AI Agent Notes`).
 * - `W5P3` (Slices 5.4, 5.5, 5.6 — D67, D41, D43, D34, D37, D63): Batch steward settlement of 5
 *   low-impact proposals recorded singly, D41 Fleet View graph readability isolation,
 *   `VerifyProposalByReplay` AB/BA order-swapped cross-vendor judging with position-bias tie
 *   detection, `ApplyRandomHoldout` default-OFF & D34 Policy protection, and
 *   `RunCanonContradictionSweep` top-K vector neighbor selection writing `Proposed` `Contradicts`
 *   edge + ledger proposal + human review request.
 *
 * @module @memberjunction/integration-test-suite
 */

import { randomUUID } from 'node:crypto';
import { CompositeKey, RunView, ServerOperationScopeManager, type UserInfo } from '@memberjunction/core';
import {
    CANON_AUDIT_REQUEST_TYPE_ID,
    CANON_REVIEWER_AGENT_ID,
    GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION,
    GraphEngine,
    LoadGraphEdgeProviders,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
    ResolveCanonProposalScoringInput,
    SettleCanonProposal,
    StampProposalImpactAndConfidence,
    VerifyStoredProposalScoreDeterminism,
    WithdrawCanonGovernanceRequest,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentRequestEntity,
    type MJGraphConceptEntity,
    type MJGraphDecisionClassEntity,
    type MJGraphEdgeEntity,
    type MJGraphEntity,
    type ProposalScoringTarget,
} from '@memberjunction/core-entities';
import {
    ApplyRandomHoldout,
    DEFAULT_RANDOM_HOLDOUT_ENABLED,
    DEFAULT_RANDOM_HOLDOUT_RATE,
    LoadOverruleCalibrationContext,
    RecordHumanOverrule,
    ReviewCanonProposalWithAI,
    RunCanonProposalReviewBatch,
    VerifyProposalByReplay,
    type CanonReplayVerificationEvidence,
    type CanonReviewBrief,
    type ICanonReplayJudge,
    type ICanonReplayResponder,
} from '@memberjunction/ai-agents';
import {
    RunCanonContradictionSweep,
    type ICanonContradictionJudge,
    type ICanonContradictionNeighborFinder,
} from '@memberjunction/content-pipeline';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    CreateRestrictedRoleAndUser,
    DeleteRecordChangesForEntityRecord,
    ExecDialectSQL,
    QuoteIdent,
    QuoteTable,
} from './canon-wave2-security.fixtures';
import { InstallWave3SecurityHooks, W3_STANDARD_READ_ENTITIES } from './canon-wave3-access-control.fixtures';
import {
    CleanupWave5Fixtures,
    CreateWave5Concept,
    CreateWave5Graph,
    CreateWave5TeardownTracker,
    CreateWave5User,
    GrantWave5GraphPermission,
    RecordConceptProposalWithRequest,
    ResolveWave5Lookups,
    SaveDecisionClassRow,
    type Wave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';
import {
    CreateDeterministicReviewerModel,
    CreateW5P2SourceChunk,
    VerifyW5P2FrozenTest10,
    VerifyW5P2FrozenTests9And12,
    type W5P2SharedControlSource,
} from './canon-wave5-promotion-w5p2.helpers';
import {
    VerifyW5P2D61D28D54,
    VerifyW5P2FrozenTest11D32Blocks,
} from './canon-wave5-promotion-w5p2-d32-d61.helpers';

export const CANON_WAVE5_PROMOTION_BUNDLE = 'canon-wave5-promotion';

const BATCH_SETTLEMENT_PROPOSAL_COUNT = 5; // W5P3 Slice 5.4 batch-settlement count matching prompt spec
const SWEEP_UNRELATED_CONCEPT_COUNT = 4; // 4 unrelated + 2 conflicting = 6 Approved concepts (15 all-pairs)
const SWEEP_TOP_K = 2; // Top-K neighbor cap proving O(N*K) << O(N^2) in W5P3 Slice 5.6

// =============================================================================
// W5P1: Slices 5.1 & 5.2 (D29, D33, D41)
// =============================================================================

async function verifyW5P1AutoScoringAndDeterminism(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposalID: string,
    proposer: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<{
    readonly proposalA: MJAIAgentLearningCycleProposalEntity;
    readonly policyProposalID: string;
}> {
    const reloadedScored = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        PROPOSAL_LEDGER_ENTITY,
        ctx.User,
    );
    Assert(
        await reloadedScored.InnerLoad(CompositeKey.FromID(proposalID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        'W5P1: proposal A must load after RecordCanonProposal',
    );
    AssertEqual(reloadedScored.ImpactLevel, 'Low', 'D29 real path: Term concept proposal backed by trusted source must auto-score Low');
    Assert(
        reloadedScored.ConfidenceScore != null && Number(reloadedScored.ConfidenceScore) >= 0 && Number(reloadedScored.ConfidenceScore) <= 1,
        'D29 real path: ConfidenceScore must be auto-stamped in [0, 1]',
    );
    Assert(Boolean(reloadedScored.ImpactInputs?.includes('"ConceptTypeName":"Term"')), 'D29: ImpactInputs must capture ConceptTypeName=Term');
    Assert(Boolean(reloadedScored.ConfidenceInputs?.includes('"SourceTrustCeiling":"Verified Active"')), 'D29: ConfidenceInputs must capture DB-derived SourceTrustCeiling');

    // Findings 626 & 651: verify stored determinism AND fresh DB resolution byte-identical equality
    const determinism = VerifyStoredProposalScoreDeterminism(reloadedScored);
    Assert(determinism.Matches, `D29 Finding 626: stored score must be byte-identical on replay (${determinism.Reason ?? 'mismatch'})`);
    const freshScoringInput = await ResolveCanonProposalScoringInput(
        {
            ProposalID: reloadedScored.ID,
            ProposalType: reloadedScored.ProposalType,
            GraphID: graphA.ID,
            AppliedGraphConceptID: reloadedScored.AppliedGraphConceptID,
            AppliedGraphEdgeID: reloadedScored.AppliedGraphEdgeID,
            ProposedPayload: reloadedScored.ProposedPayload,
            ScoringSignals: { ExtractionConfidence: 0.91 },
        },
        ctx.User,
        ctx.Provider,
    );
    const recomputedTarget: ProposalScoringTarget = {
        ImpactLevel: null,
        ImpactInputs: null,
        ConfidenceScore: null,
        ConfidenceInputs: null,
    };
    StampProposalImpactAndConfidence(recomputedTarget, freshScoringInput.ScoringInput);
    AssertEqual(recomputedTarget.ImpactLevel, reloadedScored.ImpactLevel, 'D29 Finding 651: fresh ImpactLevel must match stored');
    AssertEqual(recomputedTarget.ImpactInputs, reloadedScored.ImpactInputs, 'D29 Finding 651: fresh ImpactInputs JSON must be byte-identical');
    AssertEqual(Number(recomputedTarget.ConfidenceScore), Number(reloadedScored.ConfidenceScore), 'D29 Finding 651: fresh ConfidenceScore must match stored');
    Assert(Boolean(reloadedScored.ConfidenceInputs?.includes('"ExtractionConfidence":0.91')), 'D29 Finding 626: ExtractionConfidence=0.91 must persist');

    // Policy concept proposal through real RecordCanonProposal path must score higher (High) than Term (Low)
    const policyConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.PolicyConceptTypeID,
            Name: `W5P1 Auto-Scored Policy ${suffix}`,
            Description: 'Policy concept verifying automatic High impact scoring.',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const recordedPolicy = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graphA.ID,
        ConceptID: policyConcept.ID,
        Title: policyConcept.Name,
        Claim: 'All releases require security sign-off.',
        ProblemKey: `w5p1:policy:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    const policyProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        PROPOSAL_LEDGER_ENTITY,
        ctx.User,
    );
    Assert(
        await policyProp.InnerLoad(CompositeKey.FromID(recordedPolicy.ProposalID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        'W5P1: policy proposal must load after RecordCanonProposal',
    );
    AssertEqual(policyProp.ImpactLevel, 'High', 'D29 real path: Policy concept proposal must auto-score High');
    Assert(Boolean(policyProp.ImpactInputs?.includes('"ConceptTypeName":"Policy"')), 'D29: Policy ImpactInputs must capture ConceptTypeName=Policy');
    return { proposalA: reloadedScored, policyProposalID: recordedPolicy.ProposalID };
}

async function verifyW5P1DirectDraftAndTamper(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graphA: MJGraphEntity,
    conceptA: MJGraphConceptEntity,
    trustedSource: W5P2SharedControlSource,
    policyProposalID: string,
    proposer: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    // Findings 622, 623 & 639: Draft created with ExtractionConfidence=0.91 retains 0.91 when mutated & submitted!
    const approvedPolicy = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.PolicyConceptTypeID,
            Name: `W5P1 Approved Policy ${suffix}`,
            Description: 'Approved policy target for Finding 623.',
            Status: 'Approved',
            Origin: 'Declared',
        },
        tracker,
    );
    const recordedDraft = await RecordCanonProposal(
        {
            ProposalType: 'Add Synonym',
            SamplerStrategy: 'Document Extraction',
            InitialStatus: 'Draft',
            GraphID: graphA.ID,
            Title: `W5P1 Draft Preserves Signal ${suffix}`,
            Claim: `Draft synonym claim ${suffix}`,
            Rationale: 'Testing Findings 622, 623 & 639.',
            ProblemKey: `w5p1:draft639:${suffix}`,
            AppliedGraphConceptID: conceptA.ID,
            Sources: [trustedSource.SourceInput],
            ScoringSignals: { ExtractionConfidence: 0.91 },
            ProposedPayload: { graphId: graphA.ID, conceptId: conceptA.ID, synonym: 'QP' },
        },
        proposer,
        ctx.Provider,
    );
    const draftHandle = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        PROPOSAL_LEDGER_ENTITY,
        proposer,
    );
    Assert(await draftHandle.InnerLoad(CompositeKey.FromID(recordedDraft.ProposalID)), 'Finding 639: Draft must reload'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    AssertEqual(draftHandle.ImpactLevel, 'Low', 'Finding 622: Draft Add Synonym on Term must score Low');
    draftHandle.ProposalType = 'Deprecate Concept';
    draftHandle.AppliedGraphConceptID = approvedPolicy.ID;
    draftHandle.Status = 'Awaiting Approval';
    Assert(
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => draftHandle.Save()),
        `Finding 623/639: Draft escalation submit failed: ${draftHandle.LatestResult?.CompleteMessage ?? ''}`,
    );
    Assert(
        draftHandle.ImpactLevel === 'High' || draftHandle.ImpactLevel === 'Critical',
        `Finding 623: mutated Draft must rescore to High/Critical (got ${String(draftHandle.ImpactLevel)})`,
    );
    Assert(
        Boolean(draftHandle.ConfidenceInputs?.includes('"ExtractionConfidence":0.91')),
        `Finding 639: Draft rescore MUST preserve asserted ExtractionConfidence=0.91 (got: ${draftHandle.ConfidenceInputs ?? ''})`,
    );

    // Finding 589: direct client write tampering with ImpactLevel/ConfidenceScore must be refused
    const tamperProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        PROPOSAL_LEDGER_ENTITY,
        proposer,
    );
    Assert(await tamperProp.InnerLoad(CompositeKey.FromID(policyProposalID)), 'W5P1: tamper proposal must load'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    tamperProp.ImpactLevel = 'Low';
    tamperProp.ConfidenceScore = 0.9999;
    const tamperSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => tamperProp.Save());
    AssertEqual(tamperSaved, false, 'Finding 589: direct client write to ImpactLevel/ConfidenceScore MUST be refused');
    Assert(
        (tamperProp.LatestResult?.CompleteMessage ?? '').includes('server-computed'),
        `Finding 589: refusal must explain field is server-computed (got: ${tamperProp.LatestResult?.CompleteMessage ?? ''})`,
    );
}

async function verifyW5P1AIReviewAndBlindSample(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graphA: MJGraphEntity,
    conceptA: MJGraphConceptEntity,
    proposalA: MJAIAgentLearningCycleProposalEntity,
    suffix: string,
): Promise<MJAIAgentLearningCycleProposalEntity> {
    // D33/A7: AIReviewerModelID === ProposingModelID must throw/refuse
    let sameModelRefused = false;
    try {
        await ReviewCanonProposalWithAI({
            Proposal: proposalA,
            GraphID: graphA.ID,
            ReviewerModelID: lookups.ModelAID,
            TargetSummary: `${graphA.Name} -> ${conceptA.Name}`,
            ReviewerModel: CreateDeterministicReviewerModel(lookups.ModelAID, 'Must be refused'),
            ContextUser: ctx.User,
            Provider: ctx.Provider,
        });
    } catch (err: unknown) {
        sameModelRefused = String(err).includes('must not equal ProposingModelID');
    }
    Assert(sameModelRefused, 'D33/A7: ReviewCanonProposalWithAI MUST refuse when AIReviewerModelID === ProposingModelID');

    // Distinct active model ID succeeds & persists AIReviewer* + structured ReviewBrief JSON
    const visibleReview = await ReviewCanonProposalWithAI({
        Proposal: proposalA,
        GraphID: graphA.ID,
        ReviewerModelID: lookups.ModelBID,
        TargetSummary: `${graphA.Name} -> ${conceptA.Name}`,
        ReviewerModel: CreateDeterministicReviewerModel(lookups.ModelBID, `Distinct reviewer rationale ${suffix}`),
        BlindSampleRate: 0.0,
        ReviewedAt: new Date(),
        ContextUser: ctx.User,
        Provider: ctx.Provider,
    });
    AssertEqual(visibleReview.Brief.IsRecommendationHidden, false, 'D41: BlindSampleRate 0.0 must show recommendation');
    AssertEqual(visibleReview.Brief.DisplayedRecommendation?.Decision, 'Approve', 'D41: DisplayedRecommendation Decision must match');

    const reloadedReviewed = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        PROPOSAL_LEDGER_ENTITY,
        ctx.User,
    );
    Assert(await reloadedReviewed.InnerLoad(CompositeKey.FromID(proposalA.ID)), 'W5P1: reviewed proposal must reload'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    Assert(UUIDsEqual(reloadedReviewed.AIReviewerModelID, lookups.ModelBID), 'D33: AIReviewerModelID must match ModelB');
    AssertEqual(reloadedReviewed.AIReviewerDecision, 'Approve', 'D33: AIReviewerDecision must be Approve');
    AssertEqual(reloadedReviewed.AIReviewerRationale, `Distinct reviewer rationale ${suffix}`, 'D33: AIReviewerRationale must match');
    AssertEqual(Number(reloadedReviewed.AIReviewerConfidence), Number(visibleReview.CalibratedConfidence), 'D33: AIReviewerConfidence must match');
    Assert(reloadedReviewed.AIReviewedAt != null, 'D33: AIReviewedAt must be non-null');
    const persistedBrief = JSON.parse(reloadedReviewed.ReviewBrief ?? '{}') as CanonReviewBrief;
    AssertEqual(persistedBrief.WhatIsProposed.ProposalID, proposalA.ID, 'D33: persisted ReviewBrief must carry ProposalID');
    AssertEqual(persistedBrief.IsRecommendationHidden, false, 'D41: persisted ReviewBrief must reflect blind flag');

    // D41 blind-recommendation guard at rate 1.0 hides DisplayedRecommendation
    const blindReview = await ReviewCanonProposalWithAI({
        Proposal: reloadedReviewed,
        GraphID: graphA.ID,
        ReviewerModelID: lookups.ModelBID,
        TargetSummary: `${graphA.Name} -> ${conceptA.Name}`,
        ReviewerModel: CreateDeterministicReviewerModel(lookups.ModelBID, `Secret blind rationale ${suffix}`),
        BlindSampleRate: 1.0,
        SaveProposal: false,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
    });
    AssertEqual(blindReview.Brief.IsRecommendationHidden, true, 'D41: BlindSampleRate 1.0 must set IsRecommendationHidden = true');
    AssertEqual(blindReview.Brief.DisplayedRecommendation, null, 'D41: BlindSampleRate 1.0 must null DisplayedRecommendation');
    Assert(blindReview.Brief.Recommendation != null, 'D41: underlying Recommendation must remain preserved');
    Assert(!blindReview.MarkdownBrief.includes(`Secret blind rationale ${suffix}`), 'D41: blind markdown must omit AI rationale');

    return reloadedReviewed;
}

async function verifyW5P1OverruleAndCalibration(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graphA: MJGraphEntity,
    graphB: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposalA: MJAIAgentLearningCycleProposalEntity,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    // Finding 596: server MUST refuse visible overrule without explicit humanOverruleReason!
    let missingReasonRefused = false;
    try {
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            SettleCanonProposal(proposalA, 'Rejected', steward, ctx.Provider),
        );
    } catch (err: unknown) {
        missingReasonRefused = String(err).includes('humanOverruleReason is required');
    }
    Assert(
        missingReasonRefused,
        'Finding 596: server MUST refuse overruling a visible AI Approve recommendation without an explicit humanOverruleReason',
    );

    const localOverruleReason = `W5P1 local overrule requires CFO sign-off ${suffix}`;
    const overruleRes = await RecordHumanOverrule(proposalA, 'Reject', localOverruleReason, steward);
    AssertEqual(overruleRes.IsOverrule, true, 'D41: rejecting an AI Approve recommendation must be flagged as an overrule');
    AssertEqual(overruleRes.Saved, true, 'D41: RecordHumanOverrule must save HumanOverruleReason');

    await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
        SettleCanonProposal(proposalA, 'Rejected', steward, ctx.Provider, { HumanOverruleReason: localOverruleReason }),
    );

    // Findings 595, 596 & 633: prove server-side blind-sample withholding until settled + agreement
    // never stamps HumanOverruleReason + production RunCanonProposalReviewBatch end-to-end.
    await verifyW5P1BlindWithholdingAndBatchRunner(ctx, lookups, graphA, trustedSource, proposer, steward, suffix, tracker);

    const secretGraphBToken = `SECRET_GRAPHB_TEXT_${suffix}`;
    const conceptB = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphB.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P1 GraphB ${secretGraphBToken}`,
            Description: `Confidential claim ${secretGraphBToken}`,
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const recordedB = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graphB.ID,
        ConceptID: conceptB.ID,
        Title: `Secret Title ${secretGraphBToken}`,
        Claim: `Secret Claim ${secretGraphBToken}`,
        ProblemKey: `w5p1:b:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        SourceTrustCeiling: 'Verified Active',
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    const propB = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(
        await propB.InnerLoad(CompositeKey.FromID(recordedB.ProposalID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        'W5P1: proposal B must load',
    );
    await ReviewCanonProposalWithAI({
        Proposal: propB,
        GraphID: graphB.ID,
        ReviewerModelID: lookups.ModelBID,
        TargetSummary: `${graphB.Name} -> ${conceptB.Name}`,
        ReviewerModel: CreateDeterministicReviewerModel(lookups.ModelBID, 'Graph B rationale'),
        BlindSampleRate: 0.0,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
    });
    await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
        SettleCanonProposal(propB, 'Rejected', steward, ctx.Provider, { HumanOverruleReason: `Overrule ${secretGraphBToken}` }),
    );

    const calibration = await LoadOverruleCalibrationContext(graphA.ID, 'Create Canon Concept', ctx.User, ctx.Provider);
    Assert(
        calibration.FewShotExamples.some(
            (ex) => UUIDsEqual(ex.ProposalID, proposalA.ID) && ex.HumanOverruleReason === localOverruleReason,
        ),
        'D41: LoadOverruleCalibrationContext must load local graph overrule example with HumanOverruleReason',
    );
    Assert(calibration.GraphStats.TotalDecided >= 1 && calibration.GraphStats.OverruledCount >= 1, 'D41: local GraphStats must count decided overruled proposal');
    Assert(calibration.CrossGraphStats.TotalDecided >= 1, 'D41: CrossGraphStats must include counts-only decisions from other graphs');
    Assert(
        !JSON.stringify(calibration).includes(secretGraphBToken),
        'D41 zero-text-leak: LoadOverruleCalibrationContext MUST NOT include any proposal text from other graphs',
    );
    Assert(
        calibration.BlindSampleStats.TotalDecided >= 1,
        'Finding 595: LoadOverruleCalibrationContext.BlindSampleStats must track settled blind-sampled proposals',
    );
}

async function verifyW5P1BlindWithholdingAndBatchRunner(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    // 1. Finding 595: persisted blind-sampled proposal MUST withhold AI recommendation on the server
    // for human callers (including Owner) while unsettled, then reveal after settlement.
    const blindConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P1 Blind Sample Term ${suffix}`,
            Description: 'Verifies server-side D41 blind-sample withholding until settled.',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const blindRecorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graphA.ID,
        ConceptID: blindConcept.ID,
        Title: blindConcept.Name,
        Claim: 'Blind sample claim for Finding 595.',
        ProblemKey: `w5p1:blind595:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    const blindProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(await blindProp.InnerLoad(CompositeKey.FromID(blindRecorded.ProposalID)), 'Finding 595: blind proposal must load'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    await ReviewCanonProposalWithAI({
        Proposal: blindProp,
        GraphID: graphA.ID,
        ReviewerModelID: lookups.ModelBID,
        TargetSummary: `${graphA.Name} -> ${blindConcept.Name}`,
        ReviewerModel: CreateDeterministicReviewerModel(lookups.ModelBID, `Hidden blind rationale ${suffix}`),
        BlindSampleRate: 1.0,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
    });

    // Reload as steward via BOTH InnerLoad and RunView while unsettled — server MUST withhold AI recommendation!
    const stewardLoaded = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, steward);
    Assert(await stewardLoaded.InnerLoad(CompositeKey.FromID(blindRecorded.ProposalID)), 'Finding 595: steward InnerLoad must succeed'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    AssertEqual(stewardLoaded.AIReviewerDecision, null, 'Finding 595: server MUST withhold AIReviewerDecision on unsettled blind sample (InnerLoad)');
    AssertEqual(stewardLoaded.AIReviewerRationale, null, 'Finding 595: server MUST withhold AIReviewerRationale on unsettled blind sample (InnerLoad)');
    const redactedBrief = JSON.parse(stewardLoaded.ReviewBrief ?? '{}') as Record<string, unknown>;
    AssertEqual(redactedBrief['IsRecommendationHidden'], true, 'Finding 595: ReviewBrief must keep IsRecommendationHidden=true');
    AssertEqual(redactedBrief['Recommendation'], null, 'Finding 595: server MUST strip ReviewBrief.Recommendation while unsettled');

    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const rvRes = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'AIReviewerDecision' | 'AIReviewerRationale'>>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ID', 'AIReviewerDecision', 'AIReviewerRationale'],
            ExtraFilter: `[ID] = '${EscapeSQLString(blindRecorded.ProposalID)}'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        steward,
    );
    Assert(rvRes.Success && rvRes.Results.length === 1, 'Finding 595: steward RunView must return blind proposal');
    AssertEqual(rvRes.Results[0].AIReviewerDecision, null, 'Finding 595: server MUST withhold AIReviewerDecision on narrow RunView while unsettled');

    // Settle blind proposal as Approved (agreeing) via real MJ: AI Agent Requests save with normal Response text ->
    // Finding 596: MUST NOT stamp HumanOverruleReason on agreement!
    const blindReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', steward);
    Assert(await blindReq.InnerLoad(CompositeKey.FromID(blindRecorded.ApprovalRequestID!)), 'Finding 595/596: blind request must load'); // first-pk-ok: MJ: AI Agent Requests single PK ID
    blindReq.Status = 'Approved';
    blindReq.Response = 'Steward approved in Graph Explorer';
    blindReq.ResponseData = JSON.stringify({ decision: 'approved' });
    Assert(
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => blindReq.Save()),
        `Finding 595/596: settling blind request failed: ${blindReq.LatestResult?.CompleteMessage ?? ''}`,
    );

    const postSettle = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, steward);
    Assert(await postSettle.InnerLoad(CompositeKey.FromID(blindRecorded.ProposalID)), 'Finding 595: settled blind proposal must load'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    AssertEqual(postSettle.AIReviewerDecision, 'Approve', 'Finding 595: settled blind proposal must reveal AIReviewerDecision for audit');
    AssertEqual(postSettle.HumanOverruleReason, null, 'Finding 596: agreement MUST NOT stamp HumanOverruleReason from request.Response');

    // 2. Finding 633: exercise production RunCanonProposalReviewBatch on a real unreviewed proposal on graphA.
    const batchConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P1 Batch Reviewed Term ${suffix}`,
            Description: 'Verifies production RunCanonProposalReviewBatch wiring.',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const batchRecorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graphA.ID,
        ConceptID: batchConcept.ID,
        Title: batchConcept.Name,
        Claim: 'Production batch review claim for Finding 633.',
        ProblemKey: `w5p1:batch633:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    const batchResult = await RunCanonProposalReviewBatch({
        GraphIDs: [graphA.ID],
        ProposalID: batchRecorded.ProposalID,
        ReviewerModelID: lookups.ModelBID,
        ReviewerModel: CreateDeterministicReviewerModel(lookups.ModelBID, `Batch runner rationale ${suffix}`),
        AutoPromote: false,
        ContextUser: proposer,
        Provider: ctx.Provider,
    });
    AssertEqual(batchResult.ReviewedCount, 1, 'Finding 633: RunCanonProposalReviewBatch must review 1 proposal');
    AssertEqual(batchResult.FailedCount, 0, 'Finding 633: RunCanonProposalReviewBatch must have 0 failures');
}

/**
 * Verifies pre-A42 D69 audit request withdrawal on both SQL Server and PostgreSQL:
 * strips `serverCreated`/`raisedByUserId` from an audit request so authorization MUST resolve the
 * creator strictly via `MJ: Record Changes` (`Type = 'Create'`, including PG `LOWER([RecordID])`),
 * refusing an assignee-only user while permitting the original raiser to withdraw.
 */
async function verifyW5P1PreA42AuditWithdrawal(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    raiser: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const assignee = await CreateWave5User(ctx, lookups.UIRoleID, 'UI', 'W5P1 AuditAssignee', suffix, tracker);
    const req = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', raiser);
    req.NewRecord();
    req.AgentID = CANON_REVIEWER_AGENT_ID;
    req.RequestTypeID = CANON_AUDIT_REQUEST_TYPE_ID;
    req.Status = 'Requested';
    req.RequestedAt = new Date();
    req.Request = `Legacy pre-A42 D69 audit request ${suffix}`;
    req.RequestForUserID = null;
    req.ResponseSchema = JSON.stringify({ auditRunId: `legacy-${suffix}` });
    const created = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION,
            source: 'ServerEngine',
            allowedEntities: ['MJ: AI Agent Requests'],
            userId: raiser.ID,
        },
        () => req.Save(),
    );
    Assert(created, `Pre-A42 audit setup failed: ${req.LatestResult?.CompleteMessage ?? ''}`);
    tracker.Cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: AI Agent Requests', req.ID);
        const reloaded = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
        if (await reloaded.InnerLoad(CompositeKey.FromID(req.ID))) { // first-pk-ok: MJ: AI Agent Requests single PK ID
            if (reloaded.Status === 'Requested') {
                await WithdrawCanonGovernanceRequest(req.ID, ctx.User, ctx.Provider);
                await reloaded.InnerLoad(CompositeKey.FromID(req.ID)); // first-pk-ok: MJ: AI Agent Requests single PK ID
            }
            await reloaded.Delete();
        }
    });

    // Simulate a pre-A42 request (no serverCreated/raisedByUserId in ResponseSchema) assigned to `assignee`
    await ExecDialectSQL(
        ctx,
        `UPDATE ${QuoteTable(ctx, 'AIAgentRequest')} SET ${QuoteIdent(ctx, 'ResponseSchema')} = '{"legacyPreA42":true}', ${QuoteIdent(ctx, 'RequestForUserID')} = '${EscapeSQLString(assignee.ID)}' WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(req.ID)}'`,
    );

    let assigneeErrorMessage = '';
    try {
        await WithdrawCanonGovernanceRequest(req.ID, assignee, ctx.Provider);
    } catch (err: unknown) {
        assigneeErrorMessage = err instanceof Error ? err.message : String(err);
    }
    Assert(
        assigneeErrorMessage.includes('not authorized to withdraw Canon governance request') &&
            assigneeErrorMessage.includes('assignee status alone never authorizes withdrawal'),
        `Pre-A42 D69 audit withdrawal MUST refuse assignee-only caller with authorization error (got: ${assigneeErrorMessage})`,
    );

    const withdrawn = await WithdrawCanonGovernanceRequest(req.ID, raiser, ctx.Provider);
    AssertEqual(withdrawn, true, 'Pre-A42 D69 audit withdrawal MUST succeed for RecordChanges Create raiser on both SQL Server and PostgreSQL');

    const after = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
    Assert(await after.InnerLoad(CompositeKey.FromID(req.ID)), 'Withdrawn pre-A42 audit request must reload'); // first-pk-ok: MJ: AI Agent Requests single PK ID
    AssertEqual(after.Status, 'Canceled', 'Withdrawn pre-A42 audit request must be Canceled');
}

async function runW5P1Check(ctx: IntegrationCheckContext): Promise<void> {
    LoadGraphEdgeProviders();
    await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
    const lookups = await ResolveWave5Lookups(ctx);
    const suffix = randomUUID().slice(0, 8);
    const tracker = CreateWave5TeardownTracker();
    let failed = false;

    try {
        const graphA = await CreateWave5Graph(ctx, lookups, `W5P1 Graph A ${suffix}`, tracker);
        const graphB = await CreateWave5Graph(ctx, lookups, `W5P1 Graph B ${suffix}`, tracker);

        const proposer = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'W5P1 Proposer', suffix, tracker);
        const steward = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'W5P1 Steward', suffix, tracker);
        await GrantWave5GraphPermission(ctx, graphA.ID, proposer.ID, 'Use', tracker);
        await GrantWave5GraphPermission(ctx, graphA.ID, steward.ID, 'Approve', tracker);
        await GrantWave5GraphPermission(ctx, graphB.ID, proposer.ID, 'Use', tracker);
        await GrantWave5GraphPermission(ctx, graphB.ID, steward.ID, 'Approve', tracker);

        const w5p1TrustedSource = await CreateW5P2SourceChunk(
            ctx,
            lookups,
            `w5p1-trusted-${suffix}`,
            { Enabled: true, SourceTrustTier: 'Verified Active' },
            tracker,
            [proposer],
        );
        const conceptA = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `W5P1 Qualified Pipeline ${suffix}`,
                Description: 'Stage 2+ opportunities with verified budget.',
                Status: 'Proposed',
                Origin: 'Declared',
            },
            tracker,
        );
        const recordedA = await RecordConceptProposalWithRequest(ctx, {
            GraphID: graphA.ID,
            ConceptID: conceptA.ID,
            Title: conceptA.Name,
            Claim: 'Qualified Pipeline requires Stage 2+ and verified budget.',
            ProblemKey: `w5p1:a:${suffix}`,
            ProposingModelID: lookups.ModelAID,
            Sources: [w5p1TrustedSource.SourceInput],
            ScoringSignals: { ExtractionConfidence: 0.91 },
            ProposerUser: proposer,
        });

        const { proposalA, policyProposalID } = await verifyW5P1AutoScoringAndDeterminism(
            ctx,
            lookups,
            graphA,
            w5p1TrustedSource,
            recordedA.ProposalID,
            proposer,
            suffix,
            tracker,
        );
        await verifyW5P1DirectDraftAndTamper(
            ctx,
            lookups,
            graphA,
            conceptA,
            w5p1TrustedSource,
            policyProposalID,
            proposer,
            suffix,
            tracker,
        );
        const reviewedProposalA = await verifyW5P1AIReviewAndBlindSample(
            ctx,
            lookups,
            graphA,
            conceptA,
            proposalA,
            suffix,
        );
        await verifyW5P1OverruleAndCalibration(ctx, lookups, graphA, graphB, w5p1TrustedSource, reviewedProposalA, proposer, steward, suffix, tracker);
        await verifyW5P1PreA42AuditWithdrawal(ctx, lookups, proposer, suffix, tracker);
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(CANON_WAVE5_PROMOTION_BUNDLE, ctx, tracker, failed);
    }
}

// =============================================================================
// W5P2: Slice 5.3 + Frozen Tests #9, #10, #11, #12 + D28/D54/D61
// =============================================================================

async function runW5P2Check(ctx: IntegrationCheckContext): Promise<void> {
    InstallWave3SecurityHooks();
    await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
    const lookups = await ResolveWave5Lookups(ctx);
    const suffix = randomUUID().slice(0, 8);
    const tracker = CreateWave5TeardownTracker();
    let failed = false;

    try {
        const graph = await CreateWave5Graph(ctx, lookups, `W5P2 Promotion Graph ${suffix}`, tracker);
        const proposer = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'W5P2 Proposer', suffix, tracker);
        const steward = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'W5P2 Steward', suffix, tracker);
        await GrantWave5GraphPermission(ctx, graph.ID, proposer.ID, 'Use', tracker);
        await GrantWave5GraphPermission(ctx, graph.ID, steward.ID, 'Approve', tracker);

        const readerFixture = await CreateRestrictedRoleAndUser(ctx, tracker.Cleanups, {
            Tag: `w5p2_reader_${suffix}`,
            ReadEntities: W3_STANDARD_READ_ENTITIES,
            GraphGrantIDs: [graph.ID],
        });

        const trustedSource = await CreateW5P2SourceChunk(
            ctx,
            lookups,
            `w5p2-trusted-${suffix}`,
            { Enabled: true, SourceTrustTier: 'Verified Active' },
            tracker,
            [proposer],
        );
        const extOptInRow = await VerifyW5P2FrozenTests9And12(
            ctx,
            lookups,
            graph,
            trustedSource,
            proposer,
            steward,
            suffix,
            tracker,
        );
        await VerifyW5P2FrozenTest11D32Blocks(
            ctx,
            lookups,
            graph,
            trustedSource,
            extOptInRow,
            proposer,
            steward,
            suffix,
            tracker,
        );
        await VerifyW5P2FrozenTest10(
            ctx,
            lookups,
            graph,
            trustedSource,
            proposer,
            steward,
            readerFixture.User,
            suffix,
            tracker,
        );
        await VerifyW5P2D61D28D54(
            ctx,
            lookups,
            graph,
            trustedSource,
            proposer,
            steward,
            suffix,
            tracker,
        );
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(CANON_WAVE5_PROMOTION_BUNDLE, ctx, tracker, failed);
    }
}

// =============================================================================
// W5P3: Slices 5.4, 5.5, 5.6 (D67, D41, D43, D34, D37, D63)
// =============================================================================

async function verifyW5P3Slice54BatchAndFleet(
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

    // 1. Create 5 low-impact proposals + approval requests in Graph A (backed by trusted source), then settle all 5 singly
    const w5p3TrustedSource = await CreateW5P2SourceChunk(
        ctx,
        lookups,
        `w5p3-trusted-${suffix}`,
        { Enabled: true, SourceTrustTier: 'Verified Active' },
        tracker,
        [proposer],
    );
    const batchRecords: Array<{ readonly ConceptID: string; readonly ProposalID: string; readonly RequestID: string }> = [];
    for (let i = 0; i < BATCH_SETTLEMENT_PROPOSAL_COUNT; i++) {
        const concept = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `W5P3 Batch Term ${i + 1} ${suffix}`,
                Description: `Low-impact glossary term ${i + 1}`,
                Status: 'Proposed',
                Origin: 'Declared',
            },
            tracker,
        );
        const recorded = await RecordConceptProposalWithRequest(ctx, {
            GraphID: graphA.ID,
            ConceptID: concept.ID,
            Title: concept.Name,
            Claim: `Low-impact definition ${i + 1}.`,
            ProblemKey: `w5p3:batch:${i}:${suffix}`,
            ProposingModelID: lookups.ModelAID,
            Sources: [w5p3TrustedSource.SourceInput],
            ProposerUser: proposer,
        });
        Assert(Boolean(recorded.ApprovalRequestID), `Slice 5.4: batch item ${i + 1} must have ApprovalRequestID`);
        const pHandle = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
        Assert(
            await pHandle.InnerLoad(CompositeKey.FromID(recorded.ProposalID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
            `Slice 5.4: batch proposal ${i + 1} must load`,
        );
        AssertEqual(pHandle.ImpactLevel, 'Low', `Slice 5.4: batch proposal ${i + 1} must auto-score as Low impact`);
        batchRecords.push({ ConceptID: concept.ID, ProposalID: recorded.ProposalID, RequestID: recorded.ApprovalRequestID! });
    }

    for (const item of batchRecords) {
        const req = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', steward);
        Assert(
            await req.InnerLoad(CompositeKey.FromID(item.RequestID)), // first-pk-ok: MJ: AI Agent Requests single PK ID
            `Slice 5.4: batch request '${item.RequestID}' must load`,
        );
        req.Status = 'Approved';
        const saved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => req.Save());
        Assert(saved, `Slice 5.4: individual request Save() failed for '${item.RequestID}': ${req.LatestResult?.CompleteMessage ?? ''}`);
    }

    for (const item of batchRecords) {
        const prop = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
        Assert(
            await prop.InnerLoad(CompositeKey.FromID(item.ProposalID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
            `Slice 5.4: settled proposal '${item.ProposalID}' must reload`,
        );
        AssertEqual(prop.Status, 'Applied', 'Slice 5.4: every batch-settled proposal must be Applied');

        const req = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
        Assert(
            await req.InnerLoad(CompositeKey.FromID(item.RequestID)), // first-pk-ok: MJ: AI Agent Requests single PK ID
            `Slice 5.4: settled request '${item.RequestID}' must reload`,
        );
        AssertEqual(req.Status, 'Approved', 'Slice 5.4: every batch-settled request must be Approved');
        Assert(UUIDsEqual(req.ResponseByUserID, steward.ID), 'Slice 5.4: every settled request must record ResponseByUserID = steward.ID');
    }

    // 2. D41 Fleet View visibility: restricted reader sees Graph A's decision classes, NOT unreadable Graph B's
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

    await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
    AssertEqual(await GraphEngine.Instance.CanUserReadGraph(fleetReader, graphA.ID, ctx.Provider), true, 'D41 Fleet: reader can read Graph A');
    AssertEqual(await GraphEngine.Instance.CanUserReadGraph(fleetReader, graphB.ID, ctx.Provider), false, 'D41 Fleet: reader cannot read Graph B');

    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const readerGraphsRes = await rv.RunView<Pick<MJGraphEntity, 'ID' | 'Name'>>(
        {
            EntityName: 'MJ: Graphs',
            Fields: ['ID', 'Name'],
            ExtraFilter: `[ID] IN ('${EscapeSQLString(graphA.ID)}', '${EscapeSQLString(graphB.ID)}')`,
            ResultType: 'simple',
            BypassCache: true,
        },
        fleetReader,
    );
    Assert(readerGraphsRes.Success, `D41 Fleet: reader MJ: Graphs query failed: ${readerGraphsRes.ErrorMessage}`);
    const readableGraphIDs: string[] = [];
    for (const g of readerGraphsRes.Results ?? []) {
        if (await GraphEngine.Instance.CanUserReadGraph(fleetReader, g.ID, ctx.Provider)) {
            readableGraphIDs.push(g.ID);
        }
    }
    Assert(readableGraphIDs.some((id) => UUIDsEqual(id, graphA.ID)), 'D41 Fleet: reader must see Graph A');
    Assert(!readableGraphIDs.some((id) => UUIDsEqual(id, graphB.ID)), 'D41 Fleet: reader MUST NOT see unreadable Graph B');

    const fleetClassesRes = await rv.RunView<Pick<MJGraphDecisionClassEntity, 'ID' | 'GraphID' | 'DecisionClass' | 'Mode'>>(
        {
            EntityName: 'MJ: Graph Decision Classes',
            Fields: ['ID', 'GraphID', 'DecisionClass', 'Mode'],
            ExtraFilter: `[GraphID] IN (${readableGraphIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
            ResultType: 'simple',
            BypassCache: true,
        },
        fleetReader,
    );
    Assert(fleetClassesRes.Success, `D41 Fleet: decision classes query failed: ${fleetClassesRes.ErrorMessage}`);
    Assert(
        (fleetClassesRes.Results ?? []).some((r) => UUIDsEqual(r.GraphID, graphA.ID) && r.Mode === 'Auto With Audit'),
        'D41 Fleet: reader must see Graph A decision class',
    );
    Assert(
        !(fleetClassesRes.Results ?? []).some((r) => UUIDsEqual(r.GraphID, graphB.ID)),
        'D41 Fleet: reader MUST NOT see unreadable Graph B decision class',
    );

    return { GraphA: graphA, Proposer: proposer, Steward: steward, TrustedSource: w5p3TrustedSource };
}

async function verifyW5P3Slice55ReplayAndHoldout(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const replayConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P3 Replay Metric ${suffix}`,
            Description: 'Net Dollar Retention excludes one-time services fees.',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const replayRecorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graphA.ID,
        ConceptID: replayConcept.ID,
        Title: replayConcept.Name,
        Claim: 'NDR excludes one-time services fees.',
        ProblemKey: `w5p3:replay:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        SourceTrustCeiling: 'Verified Active',
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    const replayProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(
        await replayProp.InnerLoad(CompositeKey.FromID(replayRecorded.ProposalID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        'Slice 5.5: replay proposal must load',
    );

    const responder: ICanonReplayResponder = {
        ProduceAnswer: async (input) => ({
            Answer: input.IncludeCandidate
                ? `WITH_CONCEPT(${input.Trial.TrialID}): ${input.CandidateConceptText}`
                : `WITHOUT_CONCEPT(${input.Trial.TrialID}): generic baseline`,
            ModelID: lookups.ModelAID,
            Vendor: 'OpenAI',
        }),
    };
    const crossVendorJudge: ICanonReplayJudge = {
        JudgePair: async (input) => {
            if (input.Trial.TrialID === 'trial-3-position-bias') {
                return {
                    Winner: 'A',
                    Rationale: 'Position-biased judge always picks first answer',
                    JudgeModelID: lookups.ModelBID,
                    JudgeVendor: 'Anthropic',
                };
            }
            const winner = input.Order === 'AB' ? 'A' : 'B';
            return {
                Winner: winner,
                Rationale: 'Consistent with-concept victory across AB/BA swap',
                JudgeModelID: lookups.ModelBID,
                JudgeVendor: 'Anthropic',
            };
        },
    };

    const replayResult = await VerifyProposalByReplay({
        Proposal: replayProp,
        CandidateConceptText: 'Net Dollar Retention excludes one-time services fees.',
        Trials: [
            { TrialID: 'trial-1-win', Question: 'Does NDR include onboarding fees?' },
            { TrialID: 'trial-2-win', Question: 'How are one-time services treated in NDR?' },
            { TrialID: 'trial-3-position-bias', Question: 'What is our standard NDR formula?' },
        ],
        Responder: responder,
        Judge: crossVendorJudge,
        ProposingModelVendor: 'OpenAI',
        ContextUser: ctx.User,
    });
    AssertEqual(replayResult.ReplayTrialsCount, 3, 'Slice 5.5: must run 3 trials');
    AssertEqual(replayResult.ReplayWinsCount, 2, 'Slice 5.5: 2 order-consistent wins');
    AssertEqual(replayResult.ReplayLossesCount, 0, 'Slice 5.5: 0 losses');
    AssertEqual(replayResult.ReplayTiesCount, 1, 'Slice 5.5: position-flipped trial must count as tie');
    AssertEqual(replayResult.ReplayWinDelta, 0.6667, 'Slice 5.5: ReplayWinDelta must equal (2-0)/3 rounded to 4 decimals');

    const reloadedReplay = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(
        await reloadedReplay.InnerLoad(CompositeKey.FromID(replayRecorded.ProposalID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        'Slice 5.5: verified proposal must reload from DB',
    );
    AssertEqual(reloadedReplay.VerificationMethod, 'Counterfactual Replay', 'D34: VerificationMethod must persist as Counterfactual Replay');
    AssertEqual(reloadedReplay.ReplayTrialsCount, 3, 'D34: persisted ReplayTrialsCount must be 3');
    AssertEqual(reloadedReplay.ReplayWinsCount, 2, 'D34: persisted ReplayWinsCount must be 2');
    AssertEqual(reloadedReplay.ReplayLossesCount, 0, 'D34: persisted ReplayLossesCount must be 0');
    AssertEqual(Number(reloadedReplay.ReplayWinDelta), 0.6667, 'D34: persisted ReplayWinDelta must be 0.6667');
    const persistedEvidence = JSON.parse(reloadedReplay.VerificationEvidence ?? '{}') as CanonReplayVerificationEvidence;
    AssertEqual(persistedEvidence.PositionBiasCount, 1, 'D34: VerificationEvidence must record 1 position-bias tie');
    AssertEqual(persistedEvidence.Trials[2]?.Outcome, 'tie', 'D34: trial 3 position flip must be recorded as tie');
    AssertEqual(persistedEvidence.Trials[2]?.PositionBiasDetected, true, 'D34: trial 3 must flag PositionBiasDetected = true');

    // D34 ApplyRandomHoldout: OFF by default & NEVER withholds human-approved Policy concept even at HoldoutRate = 1.0
    AssertEqual(DEFAULT_RANDOM_HOLDOUT_ENABLED, false, 'D34: random holdout must ship OFF by default');
    AssertEqual(DEFAULT_RANDOM_HOLDOUT_RATE, 0.0, 'D34: default holdout rate must be 0.0');

    const holdoutCandidates = [
        { ConceptID: '10000000-0000-4000-8000-000000000011', ConceptType: 'Policy', Status: 'Approved' as const, ApprovalMode: 'Person' as const },
        { ConceptID: '10000000-0000-4000-8000-000000000012', ConceptType: 'Term', Status: 'Approved' as const, ApprovalMode: 'Person' as const },
    ];
    const disabledHoldout = ApplyRandomHoldout(holdoutCandidates, {
        Enabled: DEFAULT_RANDOM_HOLDOUT_ENABLED,
        HoldoutRate: 1.0,
        RunID: `w5p3-run-${suffix}`,
        DecisionClass: 'Create Canon Concept:Term',
    });
    AssertEqual(disabledHoldout.HoldoutApplied, false, 'D34: disabled holdout must never withhold concepts');
    AssertEqual(disabledHoldout.KeptConcepts.length, 2, 'D34: disabled holdout must keep all concepts');

    const fullHoldout = ApplyRandomHoldout(holdoutCandidates, {
        Enabled: true,
        HoldoutRate: 1.0,
        RunID: `w5p3-run-${suffix}`,
        DecisionClass: 'Create Canon Concept:Term',
    });
    AssertEqual(fullHoldout.HoldoutApplied, true, 'D34: enabled holdout at rate 1.0 must fire');
    AssertEqual(fullHoldout.KeptConcepts.length, 1, 'D34: only the protected Policy concept stays kept at 100% holdout');
    Assert(
        UUIDsEqual(fullHoldout.KeptConcepts[0].ConceptID, holdoutCandidates[0].ConceptID),
        'D34: human-approved Policy concept must NEVER be withheld even at HoldoutRate = 1.0',
    );
    Assert(
        fullHoldout.ProtectedFromHoldoutIDs.some((id) => UUIDsEqual(id, holdoutCandidates[0].ConceptID)),
        'D34: ProtectedFromHoldoutIDs must include the human-approved Policy concept',
    );
    Assert(
        fullHoldout.WithheldConceptIDs.some((id) => UUIDsEqual(id, holdoutCandidates[1].ConceptID)),
        'D34: non-Policy Term concept should be withheld at HoldoutRate = 1.0',
    );
}

async function verifyW5P3Slice56ContradictionSweep(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const sweepGraph = await CreateWave5Graph(ctx, lookups, `W5P3 Sweep Graph ${suffix}`, tracker);
    const conflictA = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: sweepGraph.ID,
            ConceptTypeID: lookups.PolicyConceptTypeID,
            Name: `W5P3 Refund Window 14d ${suffix}`,
            Description: 'Standard refunds are permitted within 14 calendar days.',
            Status: 'Approved',
            Origin: 'Declared',
        },
        tracker,
    );
    const conflictB = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: sweepGraph.ID,
            ConceptTypeID: lookups.PolicyConceptTypeID,
            Name: `W5P3 Refund Window 60d ${suffix}`,
            Description: 'Standard refunds are permitted up to 60 calendar days.',
            Status: 'Approved',
            Origin: 'Declared',
        },
        tracker,
    );
    const unrelatedConcepts: MJGraphConceptEntity[] = [];
    for (let i = 0; i < SWEEP_UNRELATED_CONCEPT_COUNT; i++) {
        unrelatedConcepts.push(
            await CreateWave5Concept(
                ctx,
                lookups,
                {
                    GraphID: sweepGraph.ID,
                    ConceptTypeID: lookups.TermConceptTypeID,
                    Name: `W5P3 Unrelated Term ${i + 1} ${suffix}`,
                    Description: `Unrelated operational term ${i + 1}.`,
                    Status: 'Approved',
                    Origin: 'Declared',
                },
                tracker,
            ),
        );
    }

    const conflictIds = new UUIDSet([conflictA.ID, conflictB.ID]);
    const neighborFinder: ICanonContradictionNeighborFinder = {
        FindNearestNeighbors: async (query) => {
            if (UUIDsEqual(query.Concept.ID, conflictA.ID)) {
                return [{ ConceptID: conflictB.ID, Similarity: 0.91 }];
            }
            if (UUIDsEqual(query.Concept.ID, conflictB.ID)) {
                return [{ ConceptID: conflictA.ID, Similarity: 0.91 }];
            }
            if (UUIDsEqual(query.Concept.ID, unrelatedConcepts[0].ID)) {
                return [{ ConceptID: unrelatedConcepts[1].ID, Similarity: 0.55 }];
            }
            if (UUIDsEqual(query.Concept.ID, unrelatedConcepts[2].ID)) {
                return [{ ConceptID: unrelatedConcepts[3].ID, Similarity: 0.52 }];
            }
            return [];
        },
    };
    const judge: ICanonContradictionJudge = {
        JudgePair: async (req) => {
            const isConflictingPair = conflictIds.Has(req.ConceptA.ID) && conflictIds.Has(req.ConceptB.ID);
            return {
                RawPayload: isConflictingPair
                    ? {
                          verdict: 'contradicts',
                          confidence: 0.94,
                          reason: 'Refund window specifies 14 days in one policy and 60 days in the other.',
                      }
                    : { verdict: 'unrelated', confidence: 0.9, reason: 'Unrelated operational terms.' },
                CostUSD: 0.001,
                PromptRunID: null,
            };
        },
    };

    const sweepResult = await RunCanonContradictionSweep({
        GraphID: sweepGraph.ID,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        TopK: SWEEP_TOP_K,
        NeighborFinder: neighborFinder,
        Judge: judge,
    });

    AssertEqual(sweepResult.ApprovedConceptCount, 6, 'Slice 5.6: sweep must load all 6 Approved concepts');
    AssertEqual(sweepResult.AllPairsCount, 15, 'Slice 5.6: 6 Approved concepts have 15 total unordered pairs');
    Assert(
        sweepResult.CandidatePairsEvaluated > 0 && sweepResult.CandidatePairsEvaluated < sweepResult.AllPairsCount,
        `D63: CandidatePairsEvaluated (${sweepResult.CandidatePairsEvaluated}) must be strictly less than AllPairsCount (${sweepResult.AllPairsCount})`,
    );
    AssertEqual(sweepResult.ContradictionsFound, 1, 'D37: sweep must detect exactly 1 contradiction');
    AssertEqual(sweepResult.Matches.length, 1, 'D37: sweep must return 1 persisted contradiction match');

    const match = sweepResult.Matches[0];
    tracker.EdgeIDs.push(match.EdgeID);

    const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    Assert(
        await edge.InnerLoad(CompositeKey.FromID(match.EdgeID)), // first-pk-ok: MJ: Graph Edges single PK ID
        'D37: proposed Contradicts edge must exist in DB',
    );
    AssertEqual(edge.Status, 'Proposed', 'D37/FT#8: contradiction sweep edge must be Proposed');
    Assert(UUIDsEqual(edge.EdgeTypeID, lookups.ContradictsEdgeTypeID), 'D37: edge must use Contradicts edge type');

    const proposal = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(
        await proposal.InnerLoad(CompositeKey.FromID(match.ProposalID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        'D37: Resolve Graph Contradiction proposal must exist in DB',
    );
    AssertEqual(proposal.ProposalType, 'Resolve Graph Contradiction', 'D37: ProposalType must be Resolve Graph Contradiction');
    AssertEqual(proposal.SamplerStrategy, 'Contradiction Sweep', 'D37: SamplerStrategy must be Contradiction Sweep');
    AssertEqual(proposal.Status, 'Awaiting Approval', 'D37: contradiction proposal must be Awaiting Approval');
    Assert(UUIDsEqual(proposal.AppliedGraphEdgeID, match.EdgeID), 'D37: proposal must link AppliedGraphEdgeID');
    Assert(UUIDsEqual(proposal.ApprovalRequestID, match.ApprovalRequestID), 'D37: proposal must link ApprovalRequestID');

    const reviewReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
    Assert(
        await reviewReq.InnerLoad(CompositeKey.FromID(match.ApprovalRequestID)), // first-pk-ok: MJ: AI Agent Requests single PK ID
        'D37: human review request must exist in DB',
    );
    AssertEqual(reviewReq.Status, 'Requested', 'D37: human review request must start in Requested status');
    AssertEqual(reviewReq.RequestForUserID, null, 'D37: contradiction review request must be unassigned');
}

async function runW5P3Check(ctx: IntegrationCheckContext): Promise<void> {
    LoadGraphEdgeProviders();
    await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
    const lookups = await ResolveWave5Lookups(ctx);
    const suffix = randomUUID().slice(0, 8);
    const tracker = CreateWave5TeardownTracker();
    let failed = false;

    try {
        const { GraphA, Proposer, TrustedSource } = await verifyW5P3Slice54BatchAndFleet(ctx, lookups, suffix, tracker);
        await verifyW5P3Slice55ReplayAndHoldout(ctx, lookups, GraphA, TrustedSource, Proposer, suffix, tracker);
        await verifyW5P3Slice56ContradictionSweep(ctx, lookups, suffix, tracker);
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(CANON_WAVE5_PROMOTION_BUNDLE, ctx, tracker, failed);
    }
}

export const CanonWave5PromotionChecks: NamedCheck[] = [
    {
        Id: `${CANON_WAVE5_PROMOTION_BUNDLE}.W5P1`,
        Name: 'W5P1: Slices 5.1 & 5.2 (D29, D33, D41) — deterministic Impact/Confidence stamping, strict AI Reviewer model separation, structured ReviewBrief with blind-sample guard, human overrule recording, and zero-text-leak cross-graph calibration',
        Fn: runW5P1Check,
    },
    {
        Id: `${CANON_WAVE5_PROMOTION_BUNDLE}.W5P2`,
        Name:
            'W5P2: Slice 5.3 + Frozen Tests #9–#12 (D28, D30, D31, D32, D41, D42, D54, D61) — ' +
            'Review default, Approve gate, D32 hard floors, D31 source-bound promotion, D61 source kinds, and D28/D54',
        Fn: runW5P2Check,
    },
    {
        Id: `${CANON_WAVE5_PROMOTION_BUNDLE}.W5P3`,
        Name: 'W5P3: Slices 5.4, 5.5, 5.6 (D67, D41, D43, D34, D37, D63) — individual-row batch settlement, D41 Fleet View visibility, AB/BA cross-vendor replay verification, D34 Policy-protected random holdout, and top-K vector contradiction sweep',
        Fn: runW5P3Check,
    },
];

for (const check of CanonWave5PromotionChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
