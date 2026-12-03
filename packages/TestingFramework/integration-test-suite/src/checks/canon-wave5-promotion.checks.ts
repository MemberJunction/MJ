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
 *   sampling guard, settlement-only `HumanOverruleReason` enforcement, and `LoadOverruleCalibrationContext` (local few-shot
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
import { BaseEntity, CompositeKey, RunQuery, RunView, ServerOperationScopeManager, type IRunQueryProvider, type UserInfo } from '@memberjunction/core';
import { ActionEngineServer } from '@memberjunction/actions';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import type { AIPromptParams, AIPromptRunResult } from '@memberjunction/ai-core-plus';
import {
    CANON_AUDIT_REQUEST_TYPE_ID,
    CANON_REVIEWER_AGENT_ID,
    GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION,
    GraphEngine,
    LoadGraphEdgeProviders,
    PROPOSAL_BLIND_REVIEW_ENTITY,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    RecordCanonProposal,
    ResolveCanonProposalScoringInput,
    SettleCanonProposal,
    StampProposalImpactAndConfidence,
    VerifyStoredProposalScoreDeterminism,
    WithdrawCanonGovernanceRequest,
    type CanonProposalBlindReviewRecord,
    type MJActionEntity,
    type MJActionParamEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentProposalBlindReviewEntity,
    type MJAIAgentRequestEntity,
    type MJAIConfigurationEntity,
    type MJAIPromptEntity,
    type MJAIPromptModelEntity,
    type MJGraphConceptEntity,
    type MJGraphDecisionClassEntity,
    type MJGraphEdgeEntity,
    type MJGraphEntity,
    type MJQueryEntity,
    type ProposalScoringTarget,
} from '@memberjunction/core-entities';
import {
    ApplyRandomHoldout,
    BuildCanonReviewBrief,
    CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME,
    CANON_PROPOSAL_REVIEWER_CONFIG_NAME,
    DEFAULT_RANDOM_HOLDOUT_ENABLED,
    DEFAULT_RANDOM_HOLDOUT_RATE,
    LoadOverruleCalibrationContext,
    RenderCanonReviewBriefMarkdown,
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
    IsPostgresProvider,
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

    // Finding 728: re-reviewing an already AI-reviewed proposal MUST be refused
    let reReviewRefused = false;
    try {
        await ReviewCanonProposalWithAI({
            Proposal: reloadedReviewed,
            GraphID: graphA.ID,
            ReviewerModelID: lookups.ModelBID,
            TargetSummary: `${graphA.Name} -> ${conceptA.Name}`,
            ReviewerModel: CreateDeterministicReviewerModel(lookups.ModelBID, `Re-review must fail ${suffix}`),
            BlindSampleRate: 1.0,
            SaveProposal: false,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
        });
    } catch (err: unknown) {
        reReviewRefused = String(err).includes('already AI-reviewed');
    }
    Assert(reReviewRefused, 'Finding 728: ReviewCanonProposalWithAI MUST refuse re-reviewing an already AI-reviewed proposal');

    // D41 blind-recommendation guard at rate 1.0 hides DisplayedRecommendation and omits secret rationale from markdown
    const blindBrief = BuildCanonReviewBrief({
        ProposalID: reloadedReviewed.ID,
        ProposalType: reloadedReviewed.ProposalType,
        Title: reloadedReviewed.Title ?? 'Canon Concept Proposal',
        Claim: reloadedReviewed.Rationale ?? '',
        TargetSummary: `${graphA.Name} -> ${conceptA.Name}`,
        ImpactLevel: reloadedReviewed.ImpactLevel,
        ConfidenceScore: reloadedReviewed.ConfidenceScore,
        Recommendation: {
            Decision: 'Approve',
            Rationale: `Secret blind rationale ${suffix}`,
            Confidence: 0.9,
            ReviewerModelID: lookups.ModelBID,
            CalibratedConfidence: visibleReview.CalibratedConfidence,
        },
        BlindSampleRate: 1.0,
    });
    const blindMarkdown = RenderCanonReviewBriefMarkdown(blindBrief);
    AssertEqual(blindBrief.IsRecommendationHidden, true, 'D41: BlindSampleRate 1.0 must set IsRecommendationHidden = true');
    AssertEqual(blindBrief.DisplayedRecommendation, null, 'D41: BlindSampleRate 1.0 must null DisplayedRecommendation');
    Assert(blindBrief.Recommendation != null, 'D41: underlying Recommendation must remain preserved');
    Assert(!blindMarkdown.includes(`Secret blind rationale ${suffix}`), 'D41: blind markdown must omit AI rationale');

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

    // Finding 745: isolate settlement overrule stamping — settle proposalA strictly through a real
    // MJ: AI Agent Requests save (NO prior RecordHumanOverrule call!), then reload and assert!
    const localOverruleReason = `W5P1 local overrule requires CFO sign-off ${suffix}`;
    const propAReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', steward);
    Assert(
        await propAReq.InnerLoad(CompositeKey.FromID(proposalA.ApprovalRequestID!)), // first-pk-ok: MJ: AI Agent Requests single PK ID
        'Finding 745: proposalA review request must load',
    );
    propAReq.Status = 'Rejected';
    propAReq.Response = 'Rejected by steward during review';
    propAReq.ResponseData = JSON.stringify({ decision: 'rejected', humanOverruleReason: localOverruleReason });
    Assert(
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => propAReq.Save()),
        `Finding 745: settling proposalA request with humanOverruleReason failed: ${propAReq.LatestResult?.CompleteMessage ?? ''}`,
    );
    const reloadedPropA = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(
        await reloadedPropA.InnerLoad(CompositeKey.FromID(proposalA.ID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        'Finding 745: reloaded proposalA must load after request settlement',
    );
    AssertEqual(reloadedPropA.Status, 'Rejected', 'Finding 745: proposalA must settle to Rejected via request save');
    AssertEqual(
        reloadedPropA.HumanOverruleReason,
        localOverruleReason,
        'Finding 745: request settlement alone must stamp HumanOverruleReason onto stored proposal row',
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

    // Finding 840: Term proposals belong strictly to 'Create Canon Concept:Term' (untyped 'Create Canon Concept' excludes them!)
    const calibration = await LoadOverruleCalibrationContext(graphA.ID, 'Create Canon Concept:Term', ctx.User, ctx.Provider);
    const untypedCal = await LoadOverruleCalibrationContext(graphA.ID, 'Create Canon Concept', ctx.User, ctx.Provider);
    Assert(
        !untypedCal.FewShotExamples.some((ex) => UUIDsEqual(ex.ProposalID, proposalA.ID)),
        'Finding 840: untyped Create Canon Concept calibration MUST NOT include typed Create Canon Concept:Term rows',
    );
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

async function seedAndVerifyW5P1RecordChangesAndDatasets(
    ctx: IntegrationCheckContext,
    graphA: MJGraphEntity,
    blindEntityId: string,
    graphsEntityId: string,
    blindRowId: string,
    steward: UserInfo,
    ownerProbe: UserInfo,
    suffix: string,
): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const blindRcId = randomUUID();
    const graphRcId = randomUUID();
    const datasetId = randomUUID();
    const blindItemId = randomUUID();
    const graphItemId = randomUUID();
    const datasetName = `W5P1_BlindProbe_DS_${suffix}`;
    const rcTable = QuoteTable(ctx, 'RecordChange');
    const dsTable = QuoteTable(ctx, 'Dataset');
    const dsiTable = QuoteTable(ctx, 'DatasetItem');

    let savedRcQueryId: string | null = null;
    let primaryError: unknown = null;
    try {
        // Finding 863: seed a REAL blind-review RecordChange row + positive-control Graph RecordChange row!
        const insertRcCols = `${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'EntityID')}, ${QuoteIdent(ctx, 'RecordID')}, ${QuoteIdent(ctx, 'UserID')}, ${QuoteIdent(ctx, 'Type')}, ${QuoteIdent(ctx, 'Source')}, ${QuoteIdent(ctx, 'ChangesJSON')}, ${QuoteIdent(ctx, 'ChangesDescription')}, ${QuoteIdent(ctx, 'FullRecordJSON')}, ${QuoteIdent(ctx, 'Status')}`;
        await ExecDialectSQL(
            ctx,
            `INSERT INTO ${rcTable} (${insertRcCols}) VALUES ('${EscapeSQLString(blindRcId)}', '${EscapeSQLString(blindEntityId)}', '${EscapeSQLString(blindRowId)}', '${EscapeSQLString(ctx.User.ID)}', 'Create', 'Internal', '{"AIReviewerDecision":"SECRET_RC_VERDICT"}', 'Seeded blind audit probe', '{}', 'Complete')`,
        );
        await ExecDialectSQL(
            ctx,
            `INSERT INTO ${rcTable} (${insertRcCols}) VALUES ('${EscapeSQLString(graphRcId)}', '${EscapeSQLString(graphsEntityId)}', '${EscapeSQLString(graphA.ID)}', '${EscapeSQLString(ctx.User.ID)}', 'Update', 'Internal', '{"Name":"ok"}', 'Seeded positive-control graph audit probe', '{}', 'Complete')`,
        );

        // Finding 937: system-user positive control proving the seeded blind RecordChange row IS visible to ctx.User
        // so non-system stripping/refusal below cannot pass vacuously on an empty table!
        const sysRcControl = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Record Changes',
                Fields: ['ID'],
                ExtraFilter: `[ID] = '${EscapeSQLString(blindRcId)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User,
        );
        Assert(
            sysRcControl.Success && sysRcControl.Results.some((r) => UUIDsEqual(r.ID, blindRcId)),
            `Finding 937: system-user positive control must see seeded blind RecordChange row '${blindRcId}', got Success=${String(sysRcControl.Success)} Count=${String(sysRcControl.Results.length)}`,
        );

        // Finding 801 & 864: seed a real Dataset containing BOTH a blind-store item and a positive-control Graphs item
        await ExecDialectSQL(
            ctx,
            `INSERT INTO ${dsTable} (${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'Name')}, ${QuoteIdent(ctx, 'Description')}) VALUES ('${EscapeSQLString(datasetId)}', '${EscapeSQLString(datasetName)}', 'Temp Wave 5 blind isolation dataset probe')`,
        );
        const dsiCols = `${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'Code')}, ${QuoteIdent(ctx, 'DatasetID')}, ${QuoteIdent(ctx, 'EntityID')}, ${QuoteIdent(ctx, 'Sequence')}, ${QuoteIdent(ctx, 'DateFieldToCheck')}, ${QuoteIdent(ctx, 'WhereClause')}`;
        await ExecDialectSQL(
            ctx,
            `INSERT INTO ${dsiTable} (${dsiCols}) VALUES ('${EscapeSQLString(blindItemId)}', 'BlindItem', '${EscapeSQLString(datasetId)}', '${EscapeSQLString(blindEntityId)}', 1, '__mj_UpdatedAt', NULL)`,
        );
        const graphItemWhere = `${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(graphA.ID)}'`;
        await ExecDialectSQL(
            ctx,
            `INSERT INTO ${dsiTable} (${dsiCols}) VALUES ('${EscapeSQLString(graphItemId)}', 'GraphItem', '${EscapeSQLString(datasetId)}', '${EscapeSQLString(graphsEntityId)}', 2, '__mj_UpdatedAt', '${EscapeSQLString(graphItemWhere)}')`,
        );

        for (const [label, probeUser] of [
            ['steward', steward],
            ['owner', ownerProbe],
        ] as const) {
            // Finding 863: direct Record Changes probe on blindEntity.ID returns clean Success: false with Decision A50 (zero rows!)
            for (const resultType of ['count_only', 'simple'] as const) {
                const rcProbe = await rv.RunView(
                    {
                        EntityName: 'MJ: Record Changes',
                        ExtraFilter: `[EntityID] = '${EscapeSQLString(blindEntityId)}'`,
                        ResultType: resultType,
                        BypassCache: true,
                    },
                    probeUser,
                );
                Assert(
                    !rcProbe.Success &&
                        rcProbe.Results.length === 0 &&
                        rcProbe.TotalRowCount === 0 &&
                        Boolean(rcProbe.ErrorMessage?.includes('Decision A50')),
                    `Finding 863 (${label}/${resultType}): Record Changes probe on seeded blind row must fail with Decision A50 and 0 rows, got Success=${String(rcProbe.Success)} Count=${String(rcProbe.TotalRowCount)} Error='${rcProbe.ErrorMessage}'`,
                );
            }

            // Positive control + row stripping: querying BOTH IDs returns ONLY the readable Graph RecordChange row!
            const mixedRc = await rv.RunView<{ ID: string; EntityID: string }>(
                {
                    EntityName: 'MJ: Record Changes',
                    Fields: ['ID', 'EntityID'],
                    ExtraFilter: `[ID] IN ('${EscapeSQLString(blindRcId)}', '${EscapeSQLString(graphRcId)}')`,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                probeUser,
            );
            Assert(mixedRc.Success, `Finding 863 (${label}): mixed Record Changes positive control failed: ${mixedRc.ErrorMessage}`);
            const mixedRcIds = new UUIDSet(mixedRc.Results.map((r) => r.ID));
            Assert(
                !mixedRcIds.Has(blindRcId),
                `Finding 863 (${label}): mixed Record Changes query MUST strip seeded blind row`,
            );
            Assert(
                mixedRcIds.Has(graphRcId),
                `Finding 863 (${label}): mixed Record Changes positive control MUST return readable Graph row`,
            );

            // Finding 801 & 864: live Dataset read refuses BlindItem with Decision A50 even for Owner!
            const dsRes = await ctx.Provider.GetDatasetByName(datasetName, undefined, probeUser, ctx.Provider, true);
            const blindDsItem = dsRes.Results.find((r) => r.Code === 'BlindItem');
            Assert(
                Boolean(blindDsItem && !blindDsItem.Success && blindDsItem.Status?.includes('Decision A50')),
                `Finding 801/864 (${label}): Dataset item on blind store must fail with Decision A50, got Status='${blindDsItem?.Status ?? dsRes.Status}'`,
            );
            if (label === 'owner') {
                const graphDsItem = dsRes.Results.find((r) => r.Code === 'GraphItem');
                Assert(
                    Boolean(graphDsItem && graphDsItem.Success && graphDsItem.Results.length === 1),
                    `Finding 864 (owner): Dataset positive control GraphItem must return 1 row, got Status='${graphDsItem?.Status ?? ''}'`,
                );
            }
        }

        // Finding 811 & 939: Owner ad-hoc SQL on vwRecordChanges is refused by AssertAdhocReadAllowed (PostRunView-protected).
        const rq = new RunQuery(ctx.Provider as unknown as IRunQueryProvider);
        const ownerRcSql = await rq.RunQuery(
            {
                SQL:
                    `SELECT ${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'EntityID')} FROM ${QuoteTable(ctx, 'vwRecordChanges')} ` +
                    `WHERE ${QuoteIdent(ctx, 'ID')} IN ('${EscapeSQLString(blindRcId)}', '${EscapeSQLString(graphRcId)}')`,
            },
            ownerProbe,
        );
        Assert(
            !ownerRcSql.Success && Boolean(ownerRcSql.ErrorMessage?.includes('MJ: Record Changes')),
            `Finding 811/939 (owner): ad-hoc SQL on vwRecordChanges must be refused by AssertAdhocReadAllowed, got Success=${String(ownerRcSql.Success)} Error='${ownerRcSql.ErrorMessage}'`,
        );

        // Finding 965 (811/939): live Approved saved query on vwRecordChanges as Owner reaches
        // filterRecordChangeQueryRowsIfNeeded, strips seeded blindRcId, and preserves readable graphRcId!
        const rcSavedQuery = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
        rcSavedQuery.NewRecord();
        rcSavedQuery.Name = `W5P1_OwnerRC_SavedQuery_${suffix}`;
        rcSavedQuery.Status = 'Approved';
        rcSavedQuery.SQL =
            `SELECT ${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'EntityID')} FROM ${QuoteTable(ctx, 'vwRecordChanges')} ` +
            `WHERE ${QuoteIdent(ctx, 'ID')} IN ('${EscapeSQLString(blindRcId)}', '${EscapeSQLString(graphRcId)}')`;
        Assert(
            await rcSavedQuery.Save(),
            `Finding 965: failed seeding temp Approved vwRecordChanges query: ${rcSavedQuery.LatestResult?.CompleteMessage ?? ''}`,
        );
        savedRcQueryId = rcSavedQuery.ID;

        const ownerSavedQueryRes = await rq.RunQuery({ QueryID: rcSavedQuery.ID }, ownerProbe);
        Assert(
            ownerSavedQueryRes.Success,
            `Finding 965 (owner): Approved saved query on vwRecordChanges failed: ${ownerSavedQueryRes.ErrorMessage}`,
        );
        const savedQueryIds = new UUIDSet(
            ((ownerSavedQueryRes.Results ?? []) as Array<{ ID?: string }>)
                .map((r) => r.ID)
                .filter((id): id is string => Boolean(id)),
        );
        Assert(
            !savedQueryIds.Has(blindRcId),
            'Finding 965 (owner): Approved saved query on vwRecordChanges MUST strip seeded blind review row',
        );
        Assert(
            savedQueryIds.Has(graphRcId),
            'Finding 965 (owner): Approved saved query on vwRecordChanges positive control MUST return readable Graph row',
        );
    } catch (err: unknown) {
        primaryError = err;
        throw err;
    } finally {
        // Finding 936: never swallow seeded-fixture cleanup errors!
        const cleanupErrors: string[] = [];
        if (savedRcQueryId) {
            try {
                const delQ = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
                if (await delQ.InnerLoad(CompositeKey.FromID(savedRcQueryId))) { // first-pk-ok: MJ: Queries single PK ID
                    if (!(await delQ.Delete())) {
                        throw new Error(delQ.LatestResult?.CompleteMessage ?? 'Delete() returned false');
                    }
                }
            } catch (cleanupErr: unknown) {
                const msg = `Query cleanup failed: ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`;
                cleanupErrors.push(msg);
                console.error(`W5P1 seeded-fixture cleanup error: ${msg}`);
            }
        }
        for (const [stepName, sql] of [
            ['DatasetItem', `DELETE FROM ${dsiTable} WHERE ${QuoteIdent(ctx, 'DatasetID')} = '${EscapeSQLString(datasetId)}'`],
            ['Dataset', `DELETE FROM ${dsTable} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(datasetId)}'`],
            ['RecordChange', `DELETE FROM ${rcTable} WHERE ${QuoteIdent(ctx, 'ID')} IN ('${EscapeSQLString(blindRcId)}', '${EscapeSQLString(graphRcId)}')`],
        ] as const) {
            try {
                await ExecDialectSQL(ctx, sql);
            } catch (cleanupErr: unknown) {
                const msg = `${stepName} cleanup failed: ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`;
                cleanupErrors.push(msg);
                console.error(`W5P1 seeded-fixture cleanup error: ${msg}`);
            }
        }
        if (cleanupErrors.length > 0 && !primaryError) {
            throw new Error(`W5P1 seeded-fixture cleanup failed: ${cleanupErrors.join('; ')}`);
        }
    }
}

async function verifyW5P1BlindVaultIsolationProbes(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graphA: MJGraphEntity,
    blindProposalId: string,
    blindRowId: string,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    // Findings 771, 786, 801, 809, 811, 863 & 864: prove EVERY non-system read path refuses
    // MJ: AI Agent Proposal Blind Reviews for BOTH steward AND Owner with explicit Decision A50 refusal
    // plus a positive control per path!
    const ownerProbe = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'W5P1 OwnerProbe', suffix, tracker);
    ownerProbe.Type = 'Owner';
    await GrantWave5GraphPermission(ctx, graphA.ID, ownerProbe.ID, 'Read', tracker);
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const blindEntity = ctx.Provider.EntityByName(PROPOSAL_BLIND_REVIEW_ENTITY);
    const graphsEntity = ctx.Provider.EntityByName('MJ: Graphs');
    Assert(Boolean(blindEntity), 'Decision A50: MJ: AI Agent Proposal Blind Reviews entity metadata must exist');
    Assert(Boolean(graphsEntity), 'Decision A50: MJ: Graphs entity metadata must exist');

    const clauseScreener = ctx.Provider as unknown as {
        ScreenClientClause: (clause: string | null | undefined, label: string, contextUser?: UserInfo, entityInfo?: unknown) => void;
        ValidateQueryForExecution: (
            query: {
                ID?: string;
                Name?: string;
                Status?: string;
                SQL?: string;
                GetPlatformSQL?: (platform: string) => string;
                UserCanRun?: (user: UserInfo) => { canRun: boolean; deniedEntities: string[] };
                UserHasRunPermissions?: (user: UserInfo) => boolean;
            },
            user: UserInfo,
        ) => Promise<void> | void;
    };
    Assert(typeof clauseScreener.ScreenClientClause === 'function', 'Finding 864: provider must expose ScreenClientClause');
    Assert(typeof clauseScreener.ValidateQueryForExecution === 'function', 'Finding 864: provider must expose ValidateQueryForExecution');

    const dynamicSqlProbe = IsPostgresProvider(ctx)
        ? `DO $$ BEGIN PERFORM 1; END $$`
        : `EXEC('SELECT * FROM vwAIAgentProposal' + 'BlindReviews')`;

    for (const [label, probeUser] of [
        ['steward', steward],
        ['owner', ownerProbe],
    ] as const) {
        // Path 1: Direct RunView (negative blind store + positive control on MJ: Graphs)
        const blindRv = await rv.RunView<Pick<CanonProposalBlindReviewRecord, 'ID' | 'AIReviewerDecision'>>(
            {
                EntityName: PROPOSAL_BLIND_REVIEW_ENTITY,
                Fields: ['ID', 'AIReviewerDecision'],
                ExtraFilter: `[ProposalID] = '${EscapeSQLString(blindProposalId)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            probeUser,
        );
        Assert(
            !blindRv.Success && blindRv.Results.length === 0 && Boolean(blindRv.ErrorMessage?.includes('Decision A50')),
            `Finding 864 (${label}): RunView on blind store must fail with Decision A50, got Success=${String(blindRv.Success)} Error='${blindRv.ErrorMessage}'`,
        );
        const graphControlRv = await rv.RunView<{ ID: string }>(
            { EntityName: 'MJ: Graphs', Fields: ['ID'], ExtraFilter: `[ID] = '${EscapeSQLString(graphA.ID)}'`, ResultType: 'simple', BypassCache: true },
            probeUser,
        );
        Assert(graphControlRv.Success && graphControlRv.Results.length === 1, `Finding 864 (${label}): positive control RunView on MJ: Graphs must return 1 row`);

        // Path 2: Direct InnerLoad (negative blind store asserting Decision A50 refusal [938/967] + system-user control + positive control on MJ: Graphs)
        const blindObj = await ctx.Provider.GetEntityObject<BaseEntity>(PROPOSAL_BLIND_REVIEW_ENTITY, probeUser);
        AssertEqual(
            await blindObj.InnerLoad(CompositeKey.FromID(blindRowId)), // first-pk-ok: MJ: AI Agent Proposal Blind Reviews single PK ID
            false,
            `Finding 864 (${label}): InnerLoad on blind store must return false`,
        );
        Assert(
            Boolean(blindObj.LatestResult?.CompleteMessage?.includes('Decision A50')),
            `Finding 938 (${label}): InnerLoad refusal on blind store must cite Decision A50, got '${blindObj.LatestResult?.CompleteMessage ?? ''}'`,
        );
        if (label === 'owner') {
            // Finding 967: system-user control proves MJAIAgentProposalBlindReviewEntityServer allows ctx.User
            // past the Decision A50 guard (does NOT record Decision A50 refusal) and reaches EntityPermission (0 role grants).
            const sysBlindObj = await ctx.Provider.GetEntityObject<MJAIAgentProposalBlindReviewEntity>(PROPOSAL_BLIND_REVIEW_ENTITY, ctx.User);
            let sysLoadErr = '';
            try {
                await sysBlindObj.InnerLoad(CompositeKey.FromID(blindRowId)); // first-pk-ok: MJ: AI Agent Proposal Blind Reviews single PK ID
            } catch (e: unknown) {
                sysLoadErr = e instanceof Error ? e.message : String(e);
            }
            Assert(
                !sysLoadErr.includes('Decision A50') && !(sysBlindObj.LatestResult?.CompleteMessage ?? '').includes('Decision A50'),
                `Finding 967: system user must pass Decision A50 InnerLoad guard (not be blocked by Decision A50), got '${sysLoadErr}'`,
            );
            Assert(
                sysLoadErr.includes('Does NOT have permission to Read') || UUIDsEqual(sysBlindObj.ID, blindRowId),
                `Finding 967: system user InnerLoad must reach EntityPermission / base load, got '${sysLoadErr}'`,
            );
        }
        const graphObj = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', probeUser);
        AssertEqual(
            await graphObj.InnerLoad(CompositeKey.FromID(graphA.ID)), // first-pk-ok: MJ: Graphs single PK ID
            true,
            `Finding 864 (${label}): positive control InnerLoad on MJ: Graphs must return true`,
        );

        // Path 3: ClientClauseScreen (ExtraFilter view/table, OrderBy view + positive control)
        for (const [clauseLabel, clauseSql] of [
            ['ExtraFilter(view)', `[ID] = '${EscapeSQLString(graphA.ID)}' AND EXISTS (SELECT 1 FROM ${QuoteTable(ctx, 'vwAIAgentProposalBlindReviews')} WHERE ${QuoteIdent(ctx, 'ProposalID')} = '${EscapeSQLString(blindProposalId)}')`],
            ['ExtraFilter(table)', `[ID] = '${EscapeSQLString(graphA.ID)}' AND EXISTS (SELECT 1 FROM ${QuoteTable(ctx, 'AIAgentProposalBlindReview')} WHERE ${QuoteIdent(ctx, 'ProposalID')} = '${EscapeSQLString(blindProposalId)}')`],
            ['OrderBy(view)', `(SELECT MAX(${QuoteIdent(ctx, 'AIReviewerDecision')}) FROM ${QuoteTable(ctx, 'vwAIAgentProposalBlindReviews')})`],
        ] as const) {
            let screenErr = '';
            try {
                clauseScreener.ScreenClientClause(clauseSql, clauseLabel, probeUser, graphsEntity);
            } catch (e) {
                screenErr = e instanceof Error ? e.message : String(e);
            }
            // Finding 964: require the actual base-view / Decision A50 screen refusal reason (never a generic error echoing the table name).
            const isValidRefusal =
                clauseLabel === 'ExtraFilter(table)'
                    ? Boolean(
                          screenErr.includes('Decision A50') ||
                              screenErr.includes('server-only') ||
                              screenErr.includes('entity base view') ||
                              screenErr.includes('not allow-listed'),
                      )
                    : Boolean(screenErr.includes('Decision A50') || screenErr.includes('server-only'));
            Assert(
                isValidRefusal,
                `Finding 864/938/964 (${label}): ScreenClientClause ${clauseLabel} must throw base-view/Decision A50 refusal, got '${screenErr}'`,
            );
        }
        clauseScreener.ScreenClientClause(`[ID] = '${EscapeSQLString(graphA.ID)}'`, 'ExtraFilter(control)', probeUser, graphsEntity);

        // Path 4: Saved query ValidateQueryForExecution (blind view + dynamic SQL EXEC/DO + Owner positive control)
        const blindQuerySql = `SELECT ${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'AIReviewerDecision')} FROM ${QuoteTable(ctx, 'vwAIAgentProposalBlindReviews')}`;
        for (const [qLabel, qSql] of [
            ['BlindView', blindQuerySql],
            ['DynamicSQL', dynamicSqlProbe],
        ] as const) {
            let qErr = '';
            try {
                await clauseScreener.ValidateQueryForExecution(
                    {
                        ID: `blind-probe-${label}-${qLabel}`,
                        Name: `BlindProbe_${label}_${qLabel}`,
                        Status: 'Approved',
                        SQL: qSql,
                        GetPlatformSQL: () => qSql,
                        UserCanRun: () => ({ canRun: true, deniedEntities: [] }),
                        UserHasRunPermissions: () => true,
                    },
                    probeUser,
                );
            } catch (e) {
                qErr = e instanceof Error ? e.message : String(e);
            }
            Assert(
                Boolean(qErr.includes('Decision A50') || qErr.includes('server-only') || qErr.includes('does not exist or you do not have permission')),
                `Finding 809/864 (${label}/${qLabel}): Approved ValidateQueryForExecution must throw refusal, got '${qErr}'`,
            );
        }
        if (label === 'owner') {
            const okSql = `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'vwGraphs')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(graphA.ID)}'`;
            await clauseScreener.ValidateQueryForExecution(
                {
                    ID: 'ok-probe-owner',
                    Name: 'OkProbeOwner',
                    Status: 'Approved',
                    SQL: okSql,
                    GetPlatformSQL: () => okSql,
                    UserCanRun: () => ({ canRun: true, deniedEntities: [] }),
                    UserHasRunPermissions: () => true,
                },
                probeUser,
            );
        }

        // Path 5: Live Ad-hoc SQL (negative blind store + positive control on vwGraphs)
        const rq = new RunQuery(ctx.Provider as unknown as IRunQueryProvider);
        const adhocBlind = await rq.RunQuery({ SQL: blindQuerySql }, probeUser);
        Assert(
            !adhocBlind.Success && Boolean(adhocBlind.ErrorMessage?.includes('Decision A50') || adhocBlind.ErrorMessage?.includes('server-only')),
            `Finding 864 (${label}): Ad-hoc SQL against vwAIAgentProposalBlindReviews must fail with Decision A50/server-only, got Success=${String(adhocBlind.Success)} Error='${adhocBlind.ErrorMessage}'`,
        );
        if (label === 'owner') {
            const adhocControl = await rq.RunQuery(
                { SQL: `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'vwApplications')}` },
                probeUser,
            );
            Assert(adhocControl.Success && adhocControl.Results.length >= 1, `Finding 864 (owner): positive control Ad-hoc SQL on vwApplications must return >= 1 row`);
        }
    }

    // Paths 6 & 7: Seeded RecordChange rows + Datasets + Owner ad-hoc vwRecordChanges (Findings 801, 811, 863, 864)
    await seedAndVerifyW5P1RecordChangesAndDatasets(ctx, graphA, blindEntity!.ID, graphsEntity!.ID, blindRowId, steward, ownerProbe, suffix);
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
    // Findings 877 & 969: snapshot blind-store Record Changes before insert, then prove BOTH blind insert AND
    // settlement reveal create 0 new Record Changes rows (TrackRecordChanges=false) as system user.
    // Comparing against rcBaselineCount keeps the check deterministic on shared/long-lived dev databases
    // (on a fresh CI database rcBaselineCount is 0), while countBlindRecordChanges(rawBlindBefore[0].ID)
    // asserts strictly 0 rows for the newly created blind record itself.
    const blindEntityMeta = ctx.Provider.EntityByName(PROPOSAL_BLIND_REVIEW_ENTITY);
    Assert(Boolean(blindEntityMeta), 'Finding 877: blind review entity metadata must exist');
    AssertEqual(
        blindEntityMeta!.TrackRecordChanges,
        false,
        'Finding 877: MJ: AI Agent Proposal Blind Reviews must have TrackRecordChanges=false',
    );
    const rvSys = RunView.FromMetadataProvider(ctx.Provider);
    const countBlindRecordChanges = async (recordIdNeedle?: string): Promise<number> => {
        const extraFilter = recordIdNeedle
            ? `[EntityID] = '${EscapeSQLString(blindEntityMeta!.ID)}' AND [RecordID] LIKE '%${EscapeSQLString(recordIdNeedle)}%'`
            : `[EntityID] = '${EscapeSQLString(blindEntityMeta!.ID)}'`;
        const res = await rvSys.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Record Changes',
                Fields: ['ID'],
                ExtraFilter: extraFilter,
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User,
        );
        Assert(res.Success, `Finding 877: system-user Record Changes query failed: ${res.ErrorMessage}`);
        return res.Results.length;
    };
    const rcBaselineCount = await countBlindRecordChanges();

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

    const stewardLoaded = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, steward);
    Assert(await stewardLoaded.InnerLoad(CompositeKey.FromID(blindRecorded.ProposalID)), 'Finding 752: steward InnerLoad must succeed'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    Assert(UUIDsEqual(stewardLoaded.AIReviewerModelID, lookups.ModelBID), 'Decision A50: AIReviewerModelID must remain visible on the ledger row');
    AssertEqual(stewardLoaded.AIReviewerDecision, null, 'Decision A50: ledger AIReviewerDecision must stay NULL while blind sample is unsettled');
    AssertEqual(stewardLoaded.AIReviewerRationale, null, 'Decision A50: ledger AIReviewerRationale must stay NULL while blind sample is unsettled');
    AssertEqual(stewardLoaded.AIReviewerConfidence, null, 'Decision A50: ledger AIReviewerConfidence must stay NULL while blind sample is unsettled');
    const redactedBrief = JSON.parse(stewardLoaded.ReviewBrief ?? '{}') as Record<string, unknown>;
    AssertEqual(redactedBrief['IsRecommendationHidden'], true, 'Decision A50: ReviewBrief must keep IsRecommendationHidden=true');
    AssertEqual(redactedBrief['Recommendation'], null, 'Decision A50: ledger ReviewBrief.Recommendation must be null while unsettled');

    const rawLedgerBefore = await ExecDialectSQL<{ AIReviewerDecision: string | null; AIReviewerRationale: string | null; AIReviewerConfidence: number | null }>(
        ctx,
        `SELECT ${QuoteIdent(ctx, 'AIReviewerDecision')}, ${QuoteIdent(ctx, 'AIReviewerRationale')}, ${QuoteIdent(ctx, 'AIReviewerConfidence')} ` +
            `FROM ${QuoteTable(ctx, 'AIAgentLearningCycleProposal')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(blindRecorded.ProposalID)}'`,
    );
    AssertEqual(rawLedgerBefore.length, 1, 'Finding 786: raw DB ledger row must exist before settlement');
    AssertEqual(rawLedgerBefore[0].AIReviewerDecision, null, 'Finding 786: raw DB ledger AIReviewerDecision must be NULL before settlement');
    AssertEqual(rawLedgerBefore[0].AIReviewerRationale, null, 'Finding 786: raw DB ledger AIReviewerRationale must be NULL before settlement');
    AssertEqual(rawLedgerBefore[0].AIReviewerConfidence, null, 'Finding 786: raw DB ledger AIReviewerConfidence must be NULL before settlement');

    const rawBlindBefore = await ExecDialectSQL<{ ID: string; AIReviewerDecision: string | null; RevealedAt: Date | string | null }>(
        ctx,
        `SELECT ${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'AIReviewerDecision')}, ${QuoteIdent(ctx, 'RevealedAt')} ` +
            `FROM ${QuoteTable(ctx, 'AIAgentProposalBlindReview')} WHERE ${QuoteIdent(ctx, 'ProposalID')} = '${EscapeSQLString(blindRecorded.ProposalID)}'`,
    );
    AssertEqual(rawBlindBefore.length, 1, 'Decision A50: blind vault table must contain 1 row before settlement');
    AssertEqual(rawBlindBefore[0].AIReviewerDecision, 'Approve', 'Decision A50: blind vault row must hold hidden AIReviewerDecision');
    AssertEqual(rawBlindBefore[0].RevealedAt, null, 'Decision A50: blind vault row RevealedAt must be NULL before settlement');

    // Finding 877: prove the blind store wrote 0 Record Changes rows on insert (queried as system user)!
    AssertEqual(
        await countBlindRecordChanges(rawBlindBefore[0].ID),
        0,
        'Finding 877: blind review insert must create 0 Record Changes rows for the new blind row',
    );
    AssertEqual(
        await countBlindRecordChanges(),
        rcBaselineCount,
        'Finding 877: blind review insert must add 0 total Record Changes rows for blind store entity',
    );

    await verifyW5P1BlindVaultIsolationProbes(ctx, lookups, graphA, blindRecorded.ProposalID, rawBlindBefore[0].ID, steward, suffix, tracker);

    // Settle blind proposal as Approved (agreeing) -> reveals verdict atomically, never stamps HumanOverruleReason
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
    Assert(await postSettle.InnerLoad(CompositeKey.FromID(blindRecorded.ProposalID)), 'Decision A50: settled blind proposal must load'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    AssertEqual(postSettle.AIReviewerDecision, 'Approve', 'Decision A50: settlement must reveal AIReviewerDecision onto ledger row');
    AssertEqual(postSettle.HumanOverruleReason, null, 'Finding 596: agreement MUST NOT stamp HumanOverruleReason from request.Response');
    const postBrief = JSON.parse(postSettle.ReviewBrief ?? '{}') as Record<string, unknown>;
    Assert(postBrief['Recommendation'] != null, 'Decision A50: settlement must splice revealed Recommendation into ReviewBrief');
    const rawBlindAfter = await ExecDialectSQL<{ ID: string; RevealedAt: Date | string | null }>(
        ctx,
        `SELECT ${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'RevealedAt')} ` +
            `FROM ${QuoteTable(ctx, 'AIAgentProposalBlindReview')} WHERE ${QuoteIdent(ctx, 'ProposalID')} = '${EscapeSQLString(blindRecorded.ProposalID)}'`,
    );
    Assert(rawBlindAfter.length === 1 && rawBlindAfter[0].RevealedAt != null, 'Decision A50: blind vault row must stamp RevealedAt on settlement');

    // Finding 877: prove settlement reveal also leaves 0 Record Changes rows for the blind store (queried as system user)!
    AssertEqual(
        await countBlindRecordChanges(rawBlindBefore[0].ID),
        0,
        'Finding 877: blind review settlement reveal must leave 0 Record Changes rows for the blind row',
    );
    AssertEqual(
        await countBlindRecordChanges(),
        rcBaselineCount,
        'Finding 877: blind review settlement reveal must add 0 total Record Changes rows for blind store entity',
    );

    await verifyW5P1ProductionReviewActionAndExpiry(ctx, lookups, graphA, trustedSource, proposer, steward, suffix, tracker);
}

async function ensureW5P1ActionAndReviewerConfig(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    tempEntities: Array<{ Delete(): Promise<boolean> }>,
): Promise<MJActionEntity> {
    await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
    let reviewAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Review Canon Proposals');
    if (!reviewAction) {
        const act = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', ctx.User);
        act.NewRecord();
        act.Name = 'Review Canon Proposals';
        act.DriverClass = 'Review Canon Proposals';
        act.Type = 'Custom';
        act.Status = 'Active';
        Assert(await act.Save(), `Finding 744: failed seeding temp Review Canon Proposals action: ${act.LatestResult?.CompleteMessage ?? ''}`);
        tempEntities.push(act);
        for (const pName of ['GraphName', 'MaxProposals', 'AutoPromote', 'RunAIReview', 'RunProvisionalExpiry']) {
            const param = await ctx.Provider.GetEntityObject<MJActionParamEntity>('MJ: Action Params', ctx.User);
            param.NewRecord();
            param.ActionID = act.ID;
            param.Name = pName;
            param.Type = 'Input';
            param.ValueType = 'Scalar';
            Assert(await param.Save(), `Finding 744: failed seeding temp action param ${pName}`);
            tempEntities.push(param);
        }
        await ActionEngineServer.Instance.Config(true, ctx.User, ctx.Provider);
        reviewAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Review Canon Proposals');
    }
    Assert(Boolean(reviewAction), 'Finding 744: Review Canon Proposals action must be registered in ActionEngineServer');

    await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
    let reviewerConfig = AIEngine.Instance.Configurations.find(
        (c) => c.Name.trim().toLowerCase() === CANON_PROPOSAL_REVIEWER_CONFIG_NAME.toLowerCase(),
    );
    if (!reviewerConfig) {
        const cfg = await ctx.Provider.GetEntityObject<MJAIConfigurationEntity>('MJ: AI Configurations', ctx.User);
        cfg.NewRecord();
        cfg.Name = CANON_PROPOSAL_REVIEWER_CONFIG_NAME;
        cfg.Description = 'Temp Wave 5 integration test configuration';
        Assert(await cfg.Save(), `Finding 744: failed seeding temp reviewer config: ${cfg.LatestResult?.CompleteMessage ?? ''}`);
        tempEntities.push(cfg);
        reviewerConfig = cfg;
    }
    const existingPrompt = AIEngine.Instance.Prompts.find(
        (p) => p.Name.trim().toLowerCase() === CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME.toLowerCase(),
    );
    let reviewPromptId: string | null = existingPrompt?.ID ?? null;
    const promptModelsExist =
        reviewPromptId != null &&
        AIEngine.Instance.PromptModels.some(
            (pm) =>
                UUIDsEqual(pm.PromptID, reviewPromptId!) &&
                pm.Status === 'Active' &&
                (!pm.ConfigurationID || UUIDsEqual(pm.ConfigurationID, reviewerConfig!.ID)) &&
                !UUIDsEqual(pm.ModelID, lookups.ModelAID),
        );
    if (!promptModelsExist) {
        if (!reviewPromptId) {
            const ptRes = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string }>(
                { EntityName: 'MJ: AI Prompt Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
                ctx.User,
            );
            Assert(
                ptRes.Success && ptRes.Results.length > 0,
                `Finding 765: MJ: AI Prompt Types lookup failed: ${ptRes.ErrorMessage ?? 'empty result'}`,
            );
            const tmplRes = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string }>(
                { EntityName: 'MJ: Templates', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
                ctx.User,
            );
            Assert(
                tmplRes.Success && tmplRes.Results.length > 0,
                `Finding 765: MJ: Templates lookup failed: ${tmplRes.ErrorMessage ?? 'empty result'}`,
            );
            const p = await ctx.Provider.GetEntityObject<MJAIPromptEntity>('MJ: AI Prompts', ctx.User);
            p.NewRecord();
            p.Name = CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME;
            p.TypeID = ptRes.Results[0].ID;
            p.TemplateID = tmplRes.Results[0].ID;
            p.Status = 'Active';
            Assert(await p.Save(), `Finding 744: failed seeding temp review prompt: ${p.LatestResult?.CompleteMessage ?? ''}`);
            tempEntities.push(p);
            reviewPromptId = p.ID;
        }
        const pm = await ctx.Provider.GetEntityObject<MJAIPromptModelEntity>('MJ: AI Prompt Models', ctx.User);
        pm.NewRecord();
        pm.PromptID = reviewPromptId;
        pm.ModelID = lookups.ModelBID;
        pm.ConfigurationID = reviewerConfig.ID;
        pm.Priority = 100;
        pm.Status = 'Active';
        Assert(await pm.Save(), `Finding 744: failed seeding temp prompt model: ${pm.LatestResult?.CompleteMessage ?? ''}`);
        tempEntities.push(pm);
        await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
    }
    return reviewAction!;
}

async function seedW5P1ActionScanFixtures(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<{ readonly BatchProposalID: string; readonly ExpiredConceptID: string }> {
    const batchConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P1 Action Scan Term ${suffix}`,
            Description: 'Verifies production Review Canon Proposals action scan path.',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const dependentConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P1 Dependent Term ${suffix}`,
            Description: 'Depends on batchConcept so ReviewBrief.Dependents is populated.',
            Status: 'Approved',
            Origin: 'Declared',
        },
        tracker,
    );
    const depEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    depEdge.NewRecord();
    depEdge.GraphID = graphA.ID;
    depEdge.EdgeTypeID = lookups.RelatedToEdgeTypeID;
    depEdge.SourceEntityID = lookups.ConceptsEntityID;
    depEdge.SourceRecordID = dependentConcept.ID;
    depEdge.TargetEntityID = lookups.ConceptsEntityID;
    depEdge.TargetRecordID = batchConcept.ID;
    depEdge.Status = 'Approved';
    depEdge.Origin = 'Declared';
    Assert(await depEdge.Save(), `Finding 765: failed seeding dependent edge: ${depEdge.LatestResult?.CompleteMessage ?? ''}`);
    tracker.EdgeIDs.push(depEdge.ID);

    const batchRecorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graphA.ID,
        ConceptID: batchConcept.ID,
        Title: batchConcept.Name,
        Claim: 'Production action scan review claim for Finding 744.',
        ProblemKey: `w5p1:action744:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });

    const expiredConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P1 Expired Provisional ${suffix}`,
            Description: 'Expired Provisional target for D28 ratification scan.',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const expiredRecorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graphA.ID,
        ConceptID: expiredConcept.ID,
        Title: expiredConcept.Name,
        Claim: 'Provisional claim whose review window expired.',
        ProblemKey: `w5p1:exp744:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    const expProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(await expProp.InnerLoad(CompositeKey.FromID(expiredRecorded.ProposalID)), 'Finding 744: expired seed proposal must load'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
        SettleCanonProposal(expProp, 'Provisional', steward, ctx.Provider),
    );
    await ExecDialectSQL(
        ctx,
        `UPDATE ${QuoteTable(ctx, 'AIAgentLearningCycleProposal')} SET ${QuoteIdent(ctx, 'ReviewByDate')} = '2025-01-01T00:00:00Z' WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(expiredRecorded.ProposalID)}'`,
    );
    return { BatchProposalID: batchRecorded.ProposalID, ExpiredConceptID: expiredConcept.ID };
}

async function verifyW5P1ProductionReviewActionAndExpiry(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const { BatchProposalID, ExpiredConceptID } = await seedW5P1ActionScanFixtures(
        ctx,
        lookups,
        graphA,
        trustedSource,
        proposer,
        steward,
        suffix,
        tracker,
    );

    const tempEntities: Array<{ Delete(): Promise<boolean> }> = [];
    const origExecutePrompt = AIPromptRunner.prototype.ExecutePrompt;
    let primaryError: unknown = null;
    try {
        const reviewAction = await ensureW5P1ActionAndReviewerConfig(ctx, lookups, tempEntities);
        let observedBlindRedactionFlag: boolean | undefined;
        AIPromptRunner.prototype.ExecutePrompt = async function <T>(promptParams: AIPromptParams): Promise<AIPromptRunResult<T>> {
            observedBlindRedactionFlag = promptParams.OmitResultAndMessagesInRunLog;
            const chosenModelId = promptParams.override?.modelId ?? lookups.ModelBID;
            return {
                success: true,
                result: {
                    Decision: 'Approve',
                    Confidence: 0.86,
                    Rationale: `Action scan path independent review ${suffix}`,
                    CaseFor: ['Grounded in verified source chunk'],
                    CaseAgainst: ['Narrow term scope'],
                } as unknown as T,
                modelInfo: { modelId: chosenModelId },
            } as unknown as AIPromptRunResult<T>;
        };

        const actionRes = await ActionEngineServer.Instance.RunAction({
            Action: reviewAction,
            ContextUser: proposer,
            Filters: [],
            Params: [
                { Name: 'GraphName', Type: 'Input', Value: graphA.Name },
                { Name: 'AutoPromote', Type: 'Input', Value: true },
                { Name: 'RunAIReview', Type: 'Input', Value: true },
                { Name: 'RunProvisionalExpiry', Type: 'Input', Value: true },
            ],
        });
        Assert(actionRes.Success, `Finding 744: Review Canon Proposals action scan run must succeed: ${actionRes.Message}`);

        const reloadedScanned = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
        Assert(
            await reloadedScanned.InnerLoad(CompositeKey.FromID(BatchProposalID)), // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
            'Finding 744: scanned proposal must reload from DB',
        );
        Assert(reloadedScanned.AIReviewedAt != null, 'Finding 744: scanned proposal must persist AIReviewedAt');
        Assert(
            UUIDsEqual(reloadedScanned.ProposingModelID, lookups.ModelAID),
            `Finding 765: stored ProposingModelID ('${reloadedScanned.ProposingModelID}') must equal ModelAID ('${lookups.ModelAID}')`,
        );
        Assert(
            Boolean(reloadedScanned.AIReviewerModelID && !UUIDsEqual(reloadedScanned.AIReviewerModelID, lookups.ModelAID)),
            `Finding 765: AIReviewerModelID ('${reloadedScanned.AIReviewerModelID}') must be a configured model distinct from ProposingModelID ('${lookups.ModelAID}')`,
        );
        const parsedBrief = JSON.parse(reloadedScanned.ReviewBrief ?? '{}') as CanonReviewBrief;
        AssertEqual(parsedBrief.WhatIsProposed?.ProposalID, BatchProposalID, 'Finding 744: ReviewBrief must include WhatIsProposed');
        Assert(Array.isArray(parsedBrief.EvidenceLinks) && parsedBrief.EvidenceLinks.length >= 1, 'Finding 744: ReviewBrief must include EvidenceLinks');
        Assert(Array.isArray(parsedBrief.Dependents) && parsedBrief.Dependents.length >= 1, 'Finding 765: ReviewBrief must include non-empty Dependents');
        Assert(Array.isArray(parsedBrief.CaseFor) && parsedBrief.CaseFor.length >= 1, 'Finding 744: ReviewBrief must include CaseFor');
        Assert(Array.isArray(parsedBrief.CaseAgainst) && parsedBrief.CaseAgainst.length >= 1, 'Finding 744: ReviewBrief must include CaseAgainst');
        AssertEqual(
            observedBlindRedactionFlag,
            parsedBrief.IsRecommendationHidden === true,
            'Finding 772: AIPromptParams.OmitResultAndMessagesInRunLog must match blind-sample flag',
        );
        if (parsedBrief.IsRecommendationHidden) {
            AssertEqual(parsedBrief.Recommendation, null, 'Decision A50: blind-sampled ledger ReviewBrief must keep Recommendation=null until settlement');
            const vaultRows = await ExecDialectSQL<{ ID: string; AIReviewerDecision: string | null }>(
                ctx,
                `SELECT ${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'AIReviewerDecision')} ` +
                    `FROM ${QuoteTable(ctx, 'AIAgentProposalBlindReview')} WHERE ${QuoteIdent(ctx, 'ProposalID')} = '${EscapeSQLString(BatchProposalID)}'`,
            );
            AssertEqual(vaultRows.length, 1, 'Decision A50: blind-sampled scanned proposal must persist secret verdict in blind review vault');
        } else {
            Assert(parsedBrief.Recommendation != null, 'Finding 744: non-blind ReviewBrief must include Recommendation');
        }
        Assert(typeof parsedBrief.BlindSampleRate === 'number', 'Finding 739: ReviewBrief must record BlindSampleRate');

        let reReviewRefused = false;
        try {
            await RunCanonProposalReviewBatch({
                GraphIDs: [graphA.ID],
                ProposalID: BatchProposalID,
                ContextUser: proposer,
                Provider: ctx.Provider,
            });
        } catch (err: unknown) {
            reReviewRefused = String(err).includes('already AI-reviewed');
        }
        Assert(reReviewRefused, 'Finding 728: re-reviewing an already AI-reviewed proposal must be refused');

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const ratRes = await rv.RunView<MJAIAgentLearningCycleProposalEntity>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                ExtraFilter: `[PrimaryScopeRecordID] = '${EscapeSQLString(graphA.ID)}' AND [ProblemKey] LIKE 'canon:provisional-expiry:concept:%' AND [AppliedGraphConceptID] = '${EscapeSQLString(ExpiredConceptID)}'`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            ctx.User,
        );
        Assert(ratRes.Success && ratRes.Results.length === 1, 'Finding 744: Review Canon Proposals must raise 1 ratification proposal for expired Provisional concept');
        const ratProp = ratRes.Results[0];
        AssertEqual(ratProp.ProposalType, 'Ratify Provisional Item', 'Findings 761/762: expiry ratification must use Ratify Provisional Item proposal type');
        AssertEqual(ratProp.SamplerStrategy, 'Provisional Expiry', 'Finding 763: expiry ratification must use dedicated Provisional Expiry sampler strategy');
        Assert(Boolean(ratProp.ApprovalRequestID), 'Finding 744: expiry ratification must link an ApprovalRequestID');

        const ratReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', steward);
        Assert(await ratReq.InnerLoad(CompositeKey.FromID(ratProp.ApprovalRequestID!)), 'Finding 742: ratification request must load'); // first-pk-ok: MJ: AI Agent Requests single PK ID
        ratReq.Status = 'Rejected';
        ratReq.ResponseData = JSON.stringify({ decision: 'rejected' });
        Assert(
            await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => ratReq.Save()),
            `Finding 742: rejecting ratification request failed: ${ratReq.LatestResult?.CompleteMessage ?? ''}`,
        );
        const retiredConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
        Assert(await retiredConcept.InnerLoad(CompositeKey.FromID(ExpiredConceptID)), 'Finding 742: retired concept must load'); // first-pk-ok: MJ: Graph Concepts single PK ID
        AssertEqual(retiredConcept.Status, 'Deprecated', 'Finding 742: rejecting an expired Provisional ratification must retire the concept to Deprecated');
    } catch (err: unknown) {
        primaryError = err;
        throw err;
    } finally {
        AIPromptRunner.prototype.ExecutePrompt = origExecutePrompt;
        const cleanupErrors: string[] = [];
        for (let i = tempEntities.length - 1; i >= 0; i--) {
            try {
                const deleted = await tempEntities[i].Delete();
                if (!deleted) {
                    cleanupErrors.push(`temp entity #${i} Delete() returned false`);
                }
            } catch (cleanupErr: unknown) {
                cleanupErrors.push(`temp entity #${i}: ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`);
            }
        }
        try {
            await ActionEngineServer.Instance.Config(true, ctx.User, ctx.Provider);
            await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
        } catch (reloadErr: unknown) {
            cleanupErrors.push(`engine reload: ${reloadErr instanceof Error ? reloadErr.message : String(reloadErr)}`);
        }
        // Findings 794 & 872: always log cleanup errors even when a primary failure occurred; throw only when no primary error exists.
        if (cleanupErrors.length > 0) {
            const msg = `Finding 765: W5P1 temp entity cleanup failed: ${cleanupErrors.join('; ')}`;
            console.error(msg);
            if (!primaryError) {
                throw new Error(msg);
            }
        }
    }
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
                ModelID: lookups.ModelAID,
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
    Assert(UUIDsEqual(proposal.ProposingModelID, lookups.ModelAID), 'Finding 756: contradiction proposal must persist ProposingModelID');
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
